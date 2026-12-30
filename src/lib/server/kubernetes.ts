import * as k8s from '@kubernetes/client-node';
import type { AppConfig, AppRecord, Deployment } from '../model';

export const enabled = () => process.env.KUBERNETES_ENABLED === 'true';
export const namespace = () => process.env.K8S_NAMESPACE || 'launchpad-apps';
// Credential Secrets keep their ID-based names. Workloads use the UI name unless
// their persisted snapshot predates name-based resources.
export const resourceName = (id: string, config?: AppConfig) =>
	config && !config.legacyResourceName
		? /^[a-z]/.test(config.name)
			? config.name
			: `app-${config.name}`
		: `app-${id}`;
export function clients() {
	if (!enabled())
		throw new Error('Kubernetes is disabled. Set KUBERNETES_ENABLED=true to enable deployments.');
	const config = new k8s.KubeConfig();
	if (process.env.KUBERNETES_SERVICE_HOST) config.loadFromCluster();
	else if (process.env.K8S_KUBECONFIG) config.loadFromFile(process.env.K8S_KUBECONFIG);
	else throw new Error('Set K8S_KUBECONFIG explicitly when running outside Kubernetes.');
	return {
		config,
		objects: k8s.KubernetesObjectApi.makeApiClient(config),
		apps: config.makeApiClient(k8s.AppsV1Api),
		core: config.makeApiClient(k8s.CoreV1Api)
	};
}
function ingressAnnotations(config: AppConfig) {
	const annotations: Record<string, string> = {
		'cert-manager.io/cluster-issuer': process.env.K8S_CLUSTER_ISSUER || 'letsencrypt-prod',
		'nginx.ingress.kubernetes.io/ssl-redirect': 'true'
	};
	const overrides = {
		'proxy-body-size': config.maxBodySizeMiB && `${config.maxBodySizeMiB}m`,
		'proxy-connect-timeout': config.proxyConnectTimeoutSeconds,
		'proxy-send-timeout': config.proxySendTimeoutSeconds,
		'proxy-read-timeout': config.proxyReadTimeoutSeconds,
		'proxy-request-buffering': config.requestBuffering,
		'proxy-buffering': config.responseBuffering,
		'limit-rps': config.requestsPerSecondPerIp,
		'limit-connections': config.connectionsPerIp
	};
	for (const [key, value] of Object.entries(overrides)) {
		if (value) annotations[`nginx.ingress.kubernetes.io/${key}`] = String(value);
	}
	return annotations;
}

export function manifests(revision: Deployment): k8s.KubernetesObject[] {
	const c = revision.config,
		name = resourceName(revision.appId, revision.config);
	if (c.controller || (c.storageGi > 0 && c.replicas !== 1))
		throw new Error(
			'Ordinary persistent workloads require one replica. Use self-update for the controller.'
		);
	const labels = {
		'app.kubernetes.io/managed-by': 'launchpad',
		'launchpad/app-id': revision.appId
	};
	const metadata = { name, namespace: revision.config.namespace, labels };
	const probe = c.healthPath
		? { httpGet: { path: c.healthPath, port: c.port } }
		: { tcpSocket: { port: c.port } };
	const containerDefaults = {
		image: revision.image,
		imagePullPolicy: 'Always',
		...(c.envSecret ? { envFrom: [{ secretRef: { name: c.envSecret } }] } : {}),
		resources: {
			requests: { cpu: `${c.cpuRequest}m`, memory: `${c.memoryRequest}Mi` },
			limits: { cpu: `${c.cpuLimit}m`, memory: `${c.memoryLimit}Mi` }
		},
		securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } }
	};
	const deployment: k8s.V1Deployment = {
		apiVersion: 'apps/v1',
		kind: 'Deployment',
		metadata,
		spec: {
			replicas: c.replicas,
			revisionHistoryLimit: 10,
			progressDeadlineSeconds: 300,
			// Give ingress time to route to a stable replacement before retiring the old pod.
			minReadySeconds: c.storageGi > 0 ? 0 : 10,
			strategy:
				c.storageGi > 0
					? { type: 'Recreate' }
					: { type: 'RollingUpdate', rollingUpdate: { maxSurge: 1, maxUnavailable: 0 } },
			selector: { matchLabels: { 'launchpad/app-id': revision.appId } },
			template: {
				metadata: { labels, annotations: { 'launchpad/revision': revision.id } },
				spec: {
					automountServiceAccountToken: false,
					...(c.storageGi > 0
						? {
								securityContext: { fsGroup: 1000 },
								volumes: [{ name: 'data', persistentVolumeClaim: { claimName: `${name}-data` } }]
							}
						: {}),
					...(c.pullSecret ? { imagePullSecrets: [{ name: c.pullSecret }] } : {}),
					containers: [
						{
							name: 'app',
							...(c.storageGi > 0
								? { volumeMounts: [{ name: 'data', mountPath: c.mountPath }] }
								: {}),
							...containerDefaults,
							ports: [{ name: 'http', containerPort: c.port }],
							// Keep serving while ingress removes the terminating endpoint.
							...(c.storageGi === 0 ? { lifecycle: { preStop: { sleep: { seconds: 5 } } } } : {}),
							readinessProbe: { ...probe, periodSeconds: 5, failureThreshold: 3 },
							startupProbe: { ...probe, periodSeconds: 5, failureThreshold: 60 }
						},
						...(c.workerCommand
							? [{ ...containerDefaults, name: 'worker', command: c.workerCommand.split('\n') }]
							: [])
					]
				}
			}
		}
	};
	const service: k8s.V1Service = {
		apiVersion: 'v1',
		kind: 'Service',
		metadata,
		spec: {
			selector: { 'launchpad/app-id': revision.appId },
			ports: [{ name: 'http', port: 80, targetPort: 'http' }],
			type: 'ClusterIP'
		}
	};
	const resources: k8s.KubernetesObject[] = [];
	if (c.storageGi > 0)
		resources.push({
			apiVersion: 'v1',
			kind: 'PersistentVolumeClaim',
			metadata: { ...metadata, name: `${name}-data` },
			spec: {
				accessModes: ['ReadWriteOnce'],
				resources: { requests: { storage: `${c.storageGi}Gi` } },
				...(c.storageClass ? { storageClassName: c.storageClass } : {})
			}
		} as k8s.V1PersistentVolumeClaim);
	resources.push(deployment, service);
	if (c.domain)
		resources.push({
			apiVersion: 'networking.k8s.io/v1',
			kind: 'Ingress',
			metadata: {
				...metadata,
				annotations: ingressAnnotations(c)
			},
			spec: {
				ingressClassName: process.env.K8S_INGRESS_CLASS || 'nginx',
				tls: [{ hosts: [c.domain], secretName: `${name}-tls` }],
				rules: [
					{
						host: c.domain,
						http: {
							paths: [
								{
									path: '/',
									pathType: 'Prefix',
									backend: { service: { name, port: { number: 80 } } }
								}
							]
						}
					}
				]
			}
		} as k8s.V1Ingress);
	return resources;
}
function statusCode(error: unknown) {
	return (
		(error as { code?: number; statusCode?: number }).code ||
		(error as { statusCode?: number }).statusCode
	);
}
export async function applyRevision(revision: Deployment) {
	const { objects } = clients();
	for (const resource of manifests(revision)) {
		try {
			const existing = await objects.read(resource as Parameters<typeof objects.read>[0]);
			if (
				existing.metadata?.labels?.['launchpad/app-id'] !== revision.appId ||
				existing.metadata?.labels?.['app.kubernetes.io/managed-by'] !== 'launchpad'
			)
				throw new Error('Resource already exists and is not owned by this app.');
		} catch (error) {
			if (statusCode(error) !== 404) throw error;
		}
		await objects.patch(
			resource,
			undefined,
			undefined,
			'launchpad',
			false,
			k8s.PatchStrategy.ServerSideApply
		);
	}
	if (!revision.config.domain) {
		const ingress = {
			apiVersion: 'networking.k8s.io/v1',
			kind: 'Ingress',
			metadata: {
				name: resourceName(revision.appId, revision.config),
				namespace: revision.config.namespace
			}
		};
		try {
			const existing = await objects.read(ingress);
			if (
				existing.metadata?.labels?.['launchpad/app-id'] === revision.appId &&
				existing.metadata?.labels?.['app.kubernetes.io/managed-by'] === 'launchpad'
			)
				await objects.delete(ingress);
		} catch (error) {
			if (statusCode(error) !== 404) throw error;
		}
	}
}
export function rolloutState(
	d: k8s.V1Deployment,
	revision: Deployment
): { status: 'deploying' | 'succeeded' | 'failed'; message: string } {
	if (d.spec?.template.metadata?.annotations?.['launchpad/revision'] !== revision.id)
		return { status: 'failed', message: 'Deployment changed outside this rollout.' };
	const s = d.status;
	if (!s || (s.observedGeneration || 0) < (d.metadata?.generation || 1))
		return { status: 'deploying', message: 'Waiting for Kubernetes to observe the rollout' };
	if (s.conditions?.some((c) => c.type === 'Progressing' && c.status === 'False'))
		return {
			status: 'failed',
			message: s.conditions.find((c) => c.type === 'Progressing')?.message || 'Rollout failed'
		};
	const desired = revision.config.replicas;
	if (s.updatedReplicas === desired && s.availableReplicas === desired && s.replicas === desired)
		return { status: 'succeeded', message: `All ${desired} replicas are available` };
	return {
		status: 'deploying',
		message: `${s.availableReplicas || 0}/${desired} replicas available`
	};
}
export async function inspectRevision(revision: Deployment) {
	return rolloutState(
		await clients().apps.readNamespacedDeployment({
			name: resourceName(revision.appId, revision.config),
			namespace: revision.config.namespace
		}),
		revision
	);
}
export async function appPods(app: AppRecord) {
	if (!enabled()) return [];
	const result = await clients().core.listNamespacedPod({
		namespace: app.config.namespace,
		labelSelector: app.config.controller
			? `app=${process.env.SELF_DEPLOYMENT_NAME || 'launchpad'}`
			: `launchpad/app-id=${app.id}`
	});
	return result.items.map((p) => ({
		name: p.metadata!.name!,
		hasWorker: !app.config.controller && !!p.spec?.containers.some((c) => c.name === 'worker'),
		phase: p.status?.phase || 'Unknown',
		ready: p.status?.conditions?.some((c) => c.type === 'Ready' && c.status === 'True') || false,
		restarts: p.status?.containerStatuses?.reduce((n, c) => n + c.restartCount, 0) || 0
	}));
}
