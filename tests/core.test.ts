import { beforeEach, describe, expect, test } from 'bun:test';
process.env.DATABASE_PATH = ':memory:';
import {
	configSchema,
	defaults,
	deployableAppImage,
	immutableImage,
	trafficMax
} from '../src/lib/model';
import {
	createApp,
	changeRepository,
	getApp,
	verifyToken,
	rotateToken,
	enqueue,
	db,
	history,
	markDeployment,
	getDeployment,
	updateApp,
	saveEnvironmentAndRedeploy
} from '../src/lib/server/db';
import { manifests, rolloutState } from '../src/lib/server/kubernetes';
import { reconcile } from '../src/lib/server/controller';
import { createSession, sessionValid, validPassword } from '../src/lib/server/auth';
const config = { ...defaults, name: 'test-app', image: 'ghcr.io/example/app' };
const digest = `${config.image}@sha256:${'a'.repeat(64)}`;
beforeEach(() => {
	db().exec('DELETE FROM deployments; DELETE FROM apps; DELETE FROM sessions;');
});
function fixture() {
	const created = createApp(config);
	return { ...created, app: getApp(created.id)! };
}
describe('validation and access control', () => {
	test('requires valid quantities, domain and repository', () => {
		expect(configSchema.safeParse(config).success).toBe(true);
		for (const patch of [
			{ cpuRequest: 900 },
			{ memoryLimit: 64 },
			{ replicas: 0 },
			{ domain: 'https://example.com' },
			{ image: 'ghcr.io/example/app:latest' },
			{ name: '../escape' }
		])
			expect(configSchema.safeParse({ ...config, ...patch }).success).toBe(false);
	});
	test('accepts only the exact repository and immutable digest', () => {
		expect(immutableImage(config.image, digest)).toBe(true);
		for (const image of [
			config.image + ':latest',
			digest.replace('/app@', '/app-other@'),
			digest.slice(0, -1),
			digest + 'x'
		])
			expect(immutableImage(config.image, image)).toBe(false);
	});
	test('app tokens are isolated, hashed and revocable', () => {
		const a = fixture();
		const b = createApp({ ...config, name: 'other' });
		expect(verifyToken(a.id, a.secret)).toBe(true);
		expect(verifyToken(b.id, a.secret)).toBe(false);
		expect(JSON.stringify(db().query('SELECT * FROM apps').all())).not.toContain(a.secret);
		const replacement = rotateToken(a.id);
		expect(verifyToken(a.id, a.secret)).toBe(false);
		expect(verifyToken(a.id, replacement)).toBe(true);
	});
	test('admin sessions expire and are invalidated by password changes', () => {
		process.env.ADMIN_PASSWORD = 'a-long-test-password-123';
		expect(validPassword('bad')).toBe(false);
		const session = createSession();
		expect(sessionValid(session)).toBe(true);
		process.env.ADMIN_PASSWORD = 'a-new-test-password-456';
		expect(sessionValid(session)).toBe(false);
		const next = createSession();
		db().exec('UPDATE sessions SET expires=0');
		expect(sessionValid(next)).toBe(false);
	});
});
describe('durable rollout and rollback', () => {
	test('environment saves redeploy the successful image with new settings and preserve rollback', () => {
		const { app } = fixture();
		const original = enqueue(app, digest, 'abcdef0');
		markDeployment(original.id, 'succeeded', 'Ready');
		const failed = enqueue(app, `${config.image}@sha256:${'b'.repeat(64)}`);
		markDeployment(failed.id, 'failed', 'Failed');
		updateApp(app.id, { ...config, cpuLimit: 1000 });
		const added = saveEnvironmentAndRedeploy(getApp(app.id)!, 'env-first')!;
		expect(added).toMatchObject({ image: digest, commitSha: 'abcdef0', status: 'queued' });
		expect(added.config).toMatchObject({ envSecret: 'env-first', cpuLimit: 1000 });
		expect(getDeployment(original.id)?.config.envSecret).toBe('');
		markDeployment(added.id, 'succeeded', 'Ready');
		const edited = saveEnvironmentAndRedeploy(getApp(app.id)!, 'env-second')!;
		expect(edited.config.envSecret).toBe('env-second');
		markDeployment(edited.id, 'succeeded', 'Ready');
		const removed = saveEnvironmentAndRedeploy(getApp(app.id)!, '')!;
		expect(removed.config.envSecret).toBe('');
		expect(getDeployment(added.id)?.config.envSecret).toBe('env-first');
	});
	test('environment edits redeploy migrated apps with their original workload name', () => {
		const { app } = fixture();
		const original = enqueue(app, digest);
		markDeployment(original.id, 'succeeded', 'Ready');
		// New config fields are backfilled after the legacy naming flag on older apps.
		db()
			.query(
				"UPDATE apps SET config=json_set(json_remove(config, '$.workerCommand'), '$.legacyResourceName', json('true'), '$.workerCommand', '') WHERE id=?"
			)
			.run(app.id);
		const next = saveEnvironmentAndRedeploy(getApp(app.id)!, 'env-edited')!;
		expect(next.config).toEqual(getApp(app.id)!.config);
		expect(next.config.envSecret).toBe('env-edited');
		expect(manifests(next)[0].metadata?.name).toBe(`app-${app.id}`);
	});
	test('redeploys latest with a new pod template and a registry check', () => {
		const { app } = fixture();
		const image = config.image + ':latest';
		expect(deployableAppImage(config.image, image)).toBe(true);
		expect(deployableAppImage(config.image, config.image + ':other')).toBe(false);
		expect(deployableAppImage(config.image, config.image + '-other:latest')).toBe(false);
		const first = enqueue(app, image);
		markDeployment(first.id, 'succeeded', 'Ready');
		const next = saveEnvironmentAndRedeploy(app, 'env-new')!;
		expect(next.id).not.toBe(first.id);
		expect(manifests(next)[0]).toMatchObject({
			spec: {
				template: {
					metadata: { annotations: { 'launchpad/revision': next.id } },
					spec: { containers: [{ image, imagePullPolicy: 'Always' }] }
				}
			}
		});
	});
	test('environment saves support drafts and retry the first failed image', () => {
		const { app } = fixture();
		expect(saveEnvironmentAndRedeploy(app, 'env-draft')).toBeNull();
		expect(history(app.id)).toHaveLength(0);
		const job = enqueue(getApp(app.id)!, digest);
		markDeployment(job.id, 'failed', 'Failed');
		expect(saveEnvironmentAndRedeploy(getApp(app.id)!, 'env-fixed')?.image).toBe(digest);
	});
	test('environment saves reject stale configurations and active rollouts without linking', () => {
		const { app } = fixture();
		saveEnvironmentAndRedeploy(app, 'env-first');
		expect(() => saveEnvironmentAndRedeploy(app, 'env-stale')).toThrow('changed');
		const current = getApp(app.id)!;
		enqueue(current, digest);
		expect(() => saveEnvironmentAndRedeploy(current, 'env-busy')).toThrow('rollout');
		expect(getApp(app.id)?.config.envSecret).toBe('env-first');
		expect(history(app.id)).toHaveLength(1);
	});
	test('environment linking rolls back if an existing image cannot be redeployed', () => {
		const { app } = fixture();
		const job = enqueue(app, 'invalid');
		markDeployment(job.id, 'failed', 'Failed');
		expect(() => saveEnvironmentAndRedeploy(app, 'env-new')).toThrow('supported image');
		expect(getApp(app.id)?.config.envSecret).toBe('');
		expect(history(app.id)).toHaveLength(1);
	});
	test('prevents competing rollouts and snapshots configuration', () => {
		const { app } = fixture();
		const job = enqueue(app, digest);
		expect(() => enqueue(app, digest)).toThrow();
		updateApp(app.id, { ...config, cpuLimit: 1000 });
		expect(getDeployment(job.id)?.config.cpuLimit).toBe(500);
	});
	test('notifies once for a terminal rollout even with overlapping reconciliation', async () => {
		const { app } = fixture();
		const job = enqueue(app, digest);
		const results: string[] = [];
		const driver = {
			apply: async () => {},
			inspect: async () => ({ status: 'succeeded' as const, message: 'Ready' })
		};
		const notify = async (revision: typeof job, status: string) => {
			results.push(`${revision.id} ${status}`);
		};
		await Promise.all([reconcile(driver, notify), reconcile(driver, notify)]);
		await reconcile(driver, notify);
		expect(results).toEqual([`${job.id} succeeded`]);
	});
	test('resumes queued and in-progress deployments after restart', async () => {
		const { app } = fixture();
		const job = enqueue(app, digest);
		let applies = 0;
		await reconcile({
			apply: async () => {
				applies++;
			},
			inspect: async () => ({ status: 'deploying', message: 'Starting' })
		});
		expect(getDeployment(job.id)?.status).toBe('deploying');
		await reconcile({
			apply: async () => {
				applies++;
			},
			inspect: async () => ({ status: 'succeeded', message: 'Ready' })
		});
		expect(applies).toBe(1);
		expect(getDeployment(job.id)?.status).toBe('succeeded');
	});
	test('records failed rollout and permits rollback with previous full configuration', async () => {
		const { app } = fixture();
		const old = enqueue(app, digest);
		markDeployment(old.id, 'succeeded', 'Ready');
		updateApp(app.id, { ...config, cpuLimit: 1000, domain: 'example.com' });
		const failed = enqueue(getApp(app.id)!, digest);
		await reconcile({
			apply: async () => {},
			inspect: async () => ({ status: 'failed', message: 'Deadline exceeded' })
		});
		expect(getDeployment(failed.id)?.status).toBe('failed');
		const rollback = enqueue(getApp(app.id)!, old.image, '', getDeployment(old.id)!);
		await reconcile({
			apply: async () => {},
			inspect: async () => ({ status: 'succeeded', message: 'Restored' })
		});
		expect(getApp(app.id)?.config).toEqual(config);
		expect(getDeployment(rollback.id)?.rollbackOf).toBe(old.id);
		expect(history(app.id)).toHaveLength(3);
	});
	test('times out transport failures without losing the job', async () => {
		const { app } = fixture();
		const job = enqueue(app, digest);
		const notifications: string[] = [];
		const notify = async (_revision: typeof job, status: string) => {
			notifications.push(status);
		};
		const driver = {
			apply: async () => {
				throw new Error('Offline');
			},
			inspect: async () => ({ status: 'deploying' as const, message: 'pending' })
		};
		await reconcile(driver, notify);
		expect(getDeployment(job.id)?.status).toBe('queued');
		expect(notifications).toEqual([]);
		db()
			.query('UPDATE deployments SET created_at=?')
			.run(new Date(Date.now() - 700_000).toISOString());
		await reconcile(driver, notify);
		expect(getDeployment(job.id)?.status).toBe('failed');
		expect(notifications).toEqual(['failed']);
	});
	test('creates scoped manifests with resource limits and a single ingress-managed certificate', () => {
		const { app } = fixture();
		updateApp(app.id, { ...config, domain: 'app.example.com', pullSecret: 'registry' });
		const job = enqueue(getApp(app.id)!, digest);
		const resources = manifests(job);
		expect(resources.map((r) => r.kind)).toEqual(['Deployment', 'Service', 'Ingress']);
		const d = resources[0] as any;
		const ingress = resources[2] as any;
		expect(d.spec.template.spec.containers[0].resources.limits).toEqual({
			cpu: '500m',
			memory: '512Mi'
		});
		expect(d.spec.template.spec.automountServiceAccountToken).toBe(false);
		expect(ingress.spec.ingressClassName).toBe('nginx');
		expect(ingress.metadata.annotations['cert-manager.io/cluster-issuer']).toBe('letsencrypt-prod');
		expect(manifests({ ...job, config }).map((r) => r.kind)).toEqual(['Deployment', 'Service']);
	});
	test('keeps the previous stateless pod serving through readiness and ingress handoff', () => {
		const { app } = fixture();
		const job = enqueue(app, digest);
		const [deployment, service] = manifests({
			...job,
			config: { ...job.config, replicas: 1, healthPath: '/ready', port: 8081 }
		});
		expect(deployment).toMatchObject({
			spec: {
				replicas: 1,
				strategy: { type: 'RollingUpdate', rollingUpdate: { maxSurge: 1, maxUnavailable: 0 } },
				minReadySeconds: 10,
				template: {
					spec: {
						containers: [
							{
								name: 'app',
								ports: [{ name: 'http', containerPort: 8081 }],
								readinessProbe: { httpGet: { path: '/ready', port: 8081 } },
								lifecycle: { preStop: { sleep: { seconds: 5 } } }
							}
						]
					}
				}
			}
		});
		expect(service).toMatchObject({ spec: { ports: [{ port: 80, targetPort: 'http' }] } });
	});
	test('does not call a rollout successful before its generation is observed', () => {
		const { app } = fixture();
		const job = enqueue(app, digest);
		const d: any = manifests(job)[0];
		d.metadata.generation = 2;
		d.status = { observedGeneration: 1, updatedReplicas: 1, availableReplicas: 1, replicas: 1 };
		expect(rolloutState(d, job).status).toBe('deploying');
		d.status.observedGeneration = 2;
		expect(rolloutState(d, job).status).toBe('succeeded');
		d.spec.template.metadata.annotations['launchpad/revision'] = 'different';
		expect(rolloutState(d, job).status).toBe('failed');
	});
});

describe('traffic and uploads', () => {
	const domain = 'api.example.com';
	const settings = {
		maxBodySizeMiB: '128',
		proxyConnectTimeoutSeconds: '5',
		proxySendTimeoutSeconds: '90',
		proxyReadTimeoutSeconds: '300',
		requestBuffering: 'off',
		responseBuffering: 'on',
		requestsPerSecondPerIp: '15',
		connectionsPerIp: '8'
	};
	const inherited = {
		'cert-manager.io/cluster-issuer': 'letsencrypt-prod',
		'nginx.ingress.kubernetes.io/ssl-redirect': 'true'
	};

	test('accepts only positive whole numbers within bounds and explicit buffering choices', () => {
		for (const [field, max] of Object.entries(trafficMax)) {
			for (const value of ['1', max, String(max)])
				expect(
					configSchema.parse({ ...config, [field]: value })[field as keyof typeof trafficMax]
				).toBe(Number(value));
			for (const value of [0, '0', -1, max + 1, '1.5', '12m', '1e2', ' ', true, null])
				expect(configSchema.safeParse({ ...config, [field]: value }).success).toBe(false);
		}
		for (const field of ['requestBuffering', 'responseBuffering']) {
			for (const value of ['on', 'off', ''])
				expect(configSchema.safeParse({ ...config, [field]: value }).success).toBe(true);
			for (const value of ['yes', false, 'off\ncustom-directive'])
				expect(configSchema.safeParse({ ...config, [field]: value }).success).toBe(false);
		}
	});

	test('emits only selected annotations on an ingress and leaves internal traffic alone', () => {
		const { app } = fixture();
		const original = enqueue(app, digest);
		const configured = configSchema.parse({
			...config,
			domain,
			...settings,
			'nginx.ingress.kubernetes.io/configuration-snippet': 'untrusted'
		});
		const resources = manifests({ ...original, config: configured });
		expect(resources.slice(0, 2)).toEqual(manifests(original));
		expect(manifests({ ...original, config: { ...configured, domain: '' } })).toEqual(
			manifests(original)
		);
		expect(resources[2].metadata?.annotations).toEqual({
			...inherited,
			'nginx.ingress.kubernetes.io/proxy-body-size': '128m',
			'nginx.ingress.kubernetes.io/proxy-connect-timeout': '5',
			'nginx.ingress.kubernetes.io/proxy-send-timeout': '90',
			'nginx.ingress.kubernetes.io/proxy-read-timeout': '300',
			'nginx.ingress.kubernetes.io/proxy-request-buffering': 'off',
			'nginx.ingress.kubernetes.io/proxy-buffering': 'on',
			'nginx.ingress.kubernetes.io/limit-rps': '15',
			'nginx.ingress.kubernetes.io/limit-connections': '8'
		});
		expect(
			manifests({ ...original, config: { ...config, domain, maxBodySizeMiB: 10 } })[2].metadata
				?.annotations
		).toEqual({
			...inherited,
			'nginx.ingress.kubernetes.io/proxy-body-size': '10m'
		});
	});

	test('clearing, environment redeploys and rollback respect the selected snapshot', async () => {
		const { app } = fixture();
		updateApp(app.id, { ...config, domain });
		const legacy = enqueue(getApp(app.id)!, digest);
		expect(manifests(legacy)[2].metadata?.annotations).toEqual(inherited);
		markDeployment(legacy.id, 'succeeded', 'Ready');
		const custom = configSchema.parse({ ...config, domain, ...settings });
		updateApp(app.id, custom);
		const next = saveEnvironmentAndRedeploy(getApp(app.id)!, 'env-first')!;
		expect(next.config).toEqual({ ...custom, envSecret: 'env-first' });
		markDeployment(next.id, 'succeeded', 'Ready');
		const cleared = Object.fromEntries(Object.keys(settings).map((field) => [field, '']));
		updateApp(app.id, configSchema.parse({ ...next.config, ...cleared }));
		const reset = enqueue(getApp(app.id)!, digest);
		expect(manifests(reset)[2].metadata?.annotations).toEqual(inherited);
		markDeployment(reset.id, 'succeeded', 'Ready');
		for (const snapshot of [next, legacy]) {
			enqueue(getApp(app.id)!, digest, '', snapshot);
			const applied: unknown[] = [];
			await reconcile({
				apply: async (job) => {
					applied.push(manifests(job)[2]);
				},
				inspect: async () => ({ status: 'succeeded', message: 'Ready' })
			});
			expect(applied).toEqual([manifests(snapshot)[2]]);
			expect(getApp(app.id)?.config).toEqual(snapshot.config);
		}
	});
});

describe('repository changes', () => {
	test('retains the app, token, secrets and history across an owner rename', () => {
		const settings = { ...config, pullSecret: 'pull', envSecret: 'env', storageGi: 2 };
		const { id, secret } = createApp(settings);
		const original = getApp(id)!;
		const job = enqueue(original, digest);
		const next = 'ghcr.io/renamed/app';
		const change = () => changeRepository(id, config.image, next);
		expect(change).toThrow('rollout');
		markDeployment(job.id, 'deploying', 'Starting');
		expect(change).toThrow('rollout');
		markDeployment(job.id, 'succeeded', 'Ready');
		const snapshot = getDeployment(job.id)!;
		change();
		const updated = getApp(id)!;
		expect(updated.config).toEqual({ ...settings, image: next });
		expect(verifyToken(id, secret)).toBe(true);
		expect(history(id)).toEqual([snapshot]);
		expect(change).toThrow('changed');
		expect(() => enqueue(original, digest)).toThrow('changed');
		expect(() => enqueue(updated, digest, '', snapshot)).toThrow('locked');
		expect(saveEnvironmentAndRedeploy(updated, 'env-new')).toBeNull();
		const release = enqueue(getApp(id)!, next + '@sha256:' + 'b'.repeat(64));
		markDeployment(release.id, 'succeeded', 'Ready');
		expect(saveEnvironmentAndRedeploy(getApp(id)!, 'env-next')?.image).toBe(release.image);
	});
	test('validates paths and unlinks only registry credentials when moving hosts', () => {
		const { id } = createApp({ ...config, pullSecret: 'pull', envSecret: 'env' });
		expect(() => changeRepository(id, config.image, 'ghcr.io/example/app:latest')).toThrow();
		expect(
			changeRepository(id, config.image, 'registry.example.org/org/app').clearedPullSecret
		).toBe(true);
		expect(getApp(id)?.config).toMatchObject({ pullSecret: '', envSecret: 'env' });
	});
});

describe('app identity', () => {
	test('allows draft identity edits but locks name and repository after any deployment', () => {
		const { app } = fixture();
		updateApp(app.id, { ...config, name: 'renamed', image: 'ghcr.io/example/renamed' });
		const current = getApp(app.id)!;
		const job = enqueue(current, current.config.image + '@sha256:' + 'a'.repeat(64));
		markDeployment(job.id, 'failed', 'Test rollout failure');
		expect(() => updateApp(app.id, { ...current.config, name: 'changed' })).toThrow('locked');
		expect(() => updateApp(app.id, { ...current.config, image: config.image })).toThrow('locked');
		updateApp(app.id, {
			...current.config,
			replicas: 2,
			cpuLimit: 1000,
			domain: 'app.example.com'
		});
		expect(getApp(app.id)?.config.replicas).toBe(2);
	});
	test('pins the namespace even if controller configuration changes', () => {
		const { app } = fixture();
		const job = enqueue(app, digest);
		expect(() => updateApp(app.id, { ...config, namespace: 'other' })).toThrow('Namespace cannot');
		const previous = process.env.K8S_NAMESPACE;
		process.env.K8S_NAMESPACE = 'new-namespace';
		try {
			expect(manifests(job).every((m) => m.metadata?.namespace === 'launchpad-apps')).toBe(true);
		} finally {
			if (previous === undefined) delete process.env.K8S_NAMESPACE;
			else process.env.K8S_NAMESPACE = previous;
		}
	});
});

test('draft namespaces are editable and clear namespace-scoped credentials', () => {
	const { app } = fixture();
	updateApp(app.id, { ...config, pullSecret: 'registry', envSecret: 'environment' });
	updateApp(app.id, { ...getApp(app.id)!.config, namespace: 'team-preview' });
	expect(getApp(app.id)?.config).toMatchObject({
		namespace: 'team-preview',
		pullSecret: '',
		envSecret: ''
	});
	const job = enqueue(getApp(app.id)!, digest);
	expect(manifests(job)[0].metadata?.namespace).toBe('team-preview');
	expect(() => updateApp(app.id, { ...config, namespace: 'another' })).toThrow('Namespace cannot');
});

test('persistent disk creates a retained PVC and uses a single-writer rollout', () => {
	const { app } = fixture();
	const persistent = { ...config, storageGi: 5, mountPath: '/data', storageClass: '' };
	expect(configSchema.safeParse({ ...persistent, replicas: 2 }).success).toBe(false);
	updateApp(app.id, persistent);
	const job = enqueue(getApp(app.id)!, digest);
	const resources = manifests(job);
	expect(resources.map((r) => r.kind)).toEqual(['PersistentVolumeClaim', 'Deployment', 'Service']);
	const pvc: any = resources[0];
	const deployment: any = resources[1];
	expect(pvc.spec.resources.requests.storage).toBe('5Gi');
	expect(pvc.metadata.ownerReferences).toBeUndefined();
	expect(deployment.spec.strategy).toEqual({ type: 'Recreate' });
	expect(deployment.spec.minReadySeconds).toBe(0);
	expect(deployment.spec.template.spec.containers[0].lifecycle).toBeUndefined();
	expect(deployment.spec.template.spec.containers[0].volumeMounts[0].mountPath).toBe('/data');
	expect(() => updateApp(app.id, { ...persistent, storageGi: 10 })).toThrow(
		'Persistent storage settings are locked'
	);
	expect(() => updateApp(app.id, { ...persistent, mountPath: '/other' })).toThrow(
		'Persistent storage settings are locked'
	);
});

test('UI names identify workloads and their disk and ingress references', () => {
	const { app } = fixture();
	updateApp(app.id, { ...config, storageGi: 1, domain: 'app.example.com' });
	const job = enqueue(getApp(app.id)!, digest);
	const [pvc, deployment, service, ingress] = manifests(job) as any[];
	expect(pvc.metadata.name).toBe('test-app-data');
	for (const resource of [deployment, service, ingress])
		expect(resource.metadata.name).toBe('test-app');
	expect(deployment.spec.template.spec.volumes[0].persistentVolumeClaim.claimName).toBe(
		pvc.metadata.name
	);
	expect(ingress.spec.rules[0].http.paths[0].backend.service.name).toBe(service.metadata.name);
	expect(ingress.spec.tls[0].secretName).toBe('test-app-tls');
	expect(deployment.spec.selector.matchLabels['launchpad/app-id']).toBe(app.id);
});

test('legacy identity survives config edits, rollouts and rollback snapshots', () => {
	const { app } = fixture();
	db()
		.query(
			"UPDATE apps SET config=json_set(config, '$.legacyResourceName', json('true')) WHERE id=?"
		)
		.run(app.id);
	updateApp(app.id, { ...config, storageGi: 1 });
	const job = enqueue(getApp(app.id)!, digest);
	expect(job.config.legacyResourceName).toBe(true);
	const resources = manifests(job);
	expect(resources[0].metadata?.name).toBe(`app-${app.id}-data`);
	expect(resources[1].metadata?.name).toBe(`app-${app.id}`);
	markDeployment(job.id, 'succeeded', 'Ready');
	const rollback = enqueue(getApp(app.id)!, digest, '', job);
	expect(manifests(rollback)[0].metadata?.name).toBe(`app-${app.id}-data`);
});

test('numeric-leading UI names use a Service-compatible prefix', () => {
	const { app } = fixture();
	updateApp(app.id, { ...config, name: '123-api' });
	const job = enqueue(getApp(app.id)!, digest);
	expect(manifests(job).every((r) => r.metadata?.name === 'app-123-api')).toBe(true);
});

test('worker snapshots render the same image and environment with web-only networking and disk', () => {
	const { app } = fixture();
	const settings = configSchema.parse({
		...config,
		storageGi: 1,
		envSecret: 'env-v1',
		workerCommand: 'bun\r\nscripts/jobs with spaces.ts\r\n'
	});
	updateApp(app.id, settings);
	const job = enqueue(getApp(app.id)!, digest);
	const [, deployment] = manifests(job) as any[];
	const [web, worker] = deployment.spec.template.spec.containers;
	expect(worker).toEqual({
		name: 'worker',
		command: ['bun', 'scripts/jobs with spaces.ts'],
		image: digest,
		imagePullPolicy: 'Always',
		envFrom: [{ secretRef: { name: 'env-v1' } }],
		resources: web.resources,
		securityContext: web.securityContext
	});
	markDeployment(job.id, 'succeeded', 'Ready');
	updateApp(app.id, { ...settings, workerCommand: '' });
	const cleared = enqueue(getApp(app.id)!, digest);
	expect((manifests(cleared)[1] as any).spec.template.spec.containers).toHaveLength(1);
	markDeployment(cleared.id, 'succeeded', 'Ready');
	const restored = enqueue(getApp(app.id)!, digest, '', job);
	expect((manifests(restored)[1] as any).spec.template.spec.containers[1]).toEqual(worker);
	expect(configSchema.safeParse({ ...settings, workerCommand: 'bun\n\nworker.ts' }).success).toBe(
		false
	);
});
