import { z } from 'zod';
import { saveCredential, SecretOwnershipError, type SecretClient } from './credentials';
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
	const name = registrySecretName(app.id);
	const { username, token } = parsed.data;
	const dockerConfig = {
		auths: {
			'ghcr.io': {
				username,
				password: token,
				auth: Buffer.from(`${username}:${token}`).toString('base64')
			}
		}
	};
	try {
		await saveCredential(client || clients().core, app, name, 'kubernetes.io/dockerconfigjson', {
			'.dockerconfigjson': Buffer.from(JSON.stringify(dockerConfig)).toString('base64')
		});
	} catch (e) {
		if (e instanceof SecretOwnershipError) throw new RegistryError(e.message);
		throw new RegistryError(
			'Could not save the registry secret. Check Kubernetes connectivity and Secret permissions, then retry.'
		);
	}
	return name;
}
