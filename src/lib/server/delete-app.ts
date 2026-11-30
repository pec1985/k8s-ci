import type { KubernetesObjectApi } from '@kubernetes/client-node';
import type { AppRecord } from '../model';
import { beginAppDeletion, finishAppDeletion, hasDeployments } from './db';
import { clients, enabled, resourceName } from './kubernetes';

type ObjectClient = Pick<KubernetesObjectApi, 'read' | 'delete'>;
const code = (error: unknown) =>
	(error as { code?: number; statusCode?: number }).code ||
	(error as { statusCode?: number }).statusCode;

// Keep PVCs, certificates and credential Secrets for deliberate operator cleanup.
export async function removeAppWorkloads(app: AppRecord, objects: ObjectClient) {
	if (app.config.controller) throw new Error('The controller cannot be deleted here.');
	const metadata = { name: resourceName(app.id, app.config), namespace: app.config.namespace };
	for (const [apiVersion, kind] of [
		['networking.k8s.io/v1', 'Ingress'],
		['v1', 'Service'],
		['apps/v1', 'Deployment']
	]) {
		const resource = { apiVersion, kind, metadata };
		try {
			const existing = await objects.read(resource);
			if (
				existing.metadata?.labels?.['launchpad/app-id'] !== app.id ||
				existing.metadata?.labels?.['app.kubernetes.io/managed-by'] !== 'launchpad'
			)
				throw new Error('A resource is not owned by this app.');
			if (!existing.metadata.uid || !existing.metadata.resourceVersion)
				throw new Error('Resource identity is missing.');
			await objects.delete(resource, undefined, undefined, undefined, undefined, 'Foreground', {
				preconditions: {
					uid: existing.metadata.uid,
					resourceVersion: existing.metadata.resourceVersion
				}
			});
		} catch (error) {
			if (code(error) !== 404) throw error;
		}
	}
}
export async function deleteApp(id: string, name: string, confirmed: boolean) {
	// Without cluster access only untouched drafts can be deleted. Names may already
	// have workloads after a failed rollout, even if none succeeded.
	if (!enabled() && hasDeployments(id))
		throw new Error('Connect Kubernetes before deleting a deployed app.');
	const app = beginAppDeletion(id, name, confirmed);
	if (enabled()) await removeAppWorkloads(app, clients().objects);
	finishAppDeletion(id);
}
