import type { CoreV1Api, V1Secret } from '@kubernetes/client-node';
import type { AppRecord } from '../model';

type Owner = Pick<AppRecord, 'id' | 'config'>;
export type SecretClient = Pick<
	CoreV1Api,
	'readNamespacedSecret' | 'createNamespacedSecret' | 'replaceNamespacedSecret'
>;

export class SecretOwnershipError extends Error {}

export async function readCredential(api: SecretClient, app: Owner, name: string, type: string) {
	let secret: V1Secret;
	try {
		secret = await api.readNamespacedSecret({ name, namespace: app.config.namespace });
	} catch (error) {
		if ((error as { code?: number }).code === 404) return;
		throw error;
	}
	if (
		secret.metadata?.labels?.['launchpad/app-id'] !== app.id ||
		secret.metadata?.labels?.['app.kubernetes.io/managed-by'] !== 'launchpad' ||
		secret.type !== type
	)
		throw new SecretOwnershipError('The secret already exists and is not owned by this app.');
	return secret;
}

export async function saveCredential(
	api: SecretClient,
	app: Owner,
	name: string,
	type: string,
	data: Record<string, string>
) {
	const namespace = app.config.namespace;
	const existing = await readCredential(api, app, name, type);
	const body: V1Secret = {
		apiVersion: 'v1',
		kind: 'Secret',
		type,
		metadata: {
			name,
			namespace,
			labels: { 'app.kubernetes.io/managed-by': 'launchpad', 'launchpad/app-id': app.id }
		},
		data
	};
	if (existing) {
		body.metadata!.resourceVersion = existing.metadata?.resourceVersion;
		await api.replaceNamespacedSecret({ name, namespace, body });
	} else {
		await api.createNamespacedSecret({ namespace, body });
	}
}
