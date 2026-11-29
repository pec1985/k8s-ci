import { z } from 'zod';
import type { CoreV1Api, V1Secret } from '@kubernetes/client-node';
import { clients, enabled, resourceName } from './kubernetes';
import type { AppRecord } from '../model';

const credentialsSchema = z.object({
	username: z
		.string()
		.trim()
		.regex(/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i),
	token: z
		.string()
		.trim()
		.min(20)
		.max(512)
		.regex(/^[A-Za-z0-9_]+$/)
});
export class RegistryError extends Error {}
export const registrySecretName = (id: string) => `${resourceName(id)}-ghcr`;
type SecretClient = Pick<
	CoreV1Api,
	'readNamespacedSecret' | 'createNamespacedSecret' | 'replaceNamespacedSecret'
>;

// Never return a Kubernetes response or error body: these may include credentials.
export async function saveRegistryCredentials(
	app: AppRecord,
	input: unknown,
	client?: SecretClient
): Promise<string> {
	const parsed = credentialsSchema.safeParse(input);
	if (!parsed.success)
		throw new RegistryError(
			'Enter your GitHub username and a valid personal access token (classic).'
		);
	if (!app.config.image.startsWith('ghcr.io/'))
		throw new RegistryError(
			'Save a ghcr.io image repository before configuring GitHub registry credentials.'
		);
	if (!client && !enabled())
		throw new RegistryError('Connect Kubernetes before saving registry credentials.');
	const api = client || clients().core;
	const name = registrySecretName(app.id),
		ns = app.config.namespace;
	const { username, token } = parsed.data;
	const secret: V1Secret = {
		apiVersion: 'v1',
		kind: 'Secret',
		type: 'kubernetes.io/dockerconfigjson',
		metadata: {
			name,
			namespace: ns,
			labels: { 'app.kubernetes.io/managed-by': 'launchpad', 'launchpad/app-id': app.id }
		},
		data: {
			'.dockerconfigjson': Buffer.from(
				JSON.stringify({
					auths: {
						'ghcr.io': {
							username,
							password: token,
							auth: Buffer.from(`${username}:${token}`).toString('base64')
						}
					}
				})
			).toString('base64')
		}
	};
	try {
		let existing: V1Secret | undefined;
		try {
			existing = await api.readNamespacedSecret({ name, namespace: ns });
		} catch (e) {
			if ((e as { code?: number }).code !== 404) throw e;
		}
		if (existing) {
			if (
				existing.metadata?.labels?.['launchpad/app-id'] !== app.id ||
				existing.metadata?.labels?.['app.kubernetes.io/managed-by'] !== 'launchpad' ||
				existing.type !== secret.type
			)
				throw new RegistryError('The registry secret already exists and is not owned by this app.');
			secret.metadata!.resourceVersion = existing.metadata?.resourceVersion;
			await api.replaceNamespacedSecret({ name, namespace: ns, body: secret });
		} else {
			await api.createNamespacedSecret({ namespace: ns, body: secret });
		}
	} catch (e) {
		if (e instanceof RegistryError) throw e;
		throw new RegistryError(
			'Could not save the registry secret. Check Kubernetes connectivity and Secret permissions, then retry.'
		);
	}
	return name;
}
