import { describe, expect, test } from 'bun:test';
import type { CoreV1Api, V1Secret } from '@kubernetes/client-node';
import { defaults, type AppRecord } from '../src/lib/model';
import { saveRegistryCredentials, registrySecretName } from '../src/lib/server/registry';
const app: AppRecord = {
	id: '1234567890abcdef1234',
	config: { ...defaults, name: 'registry-test', image: 'ghcr.io/example/app' },
	createdAt: '',
	updatedAt: ''
};
const token = 'ghp_' + 'testonly'.repeat(5);
const input = { username: 'octocat', token };
function fake(existing?: V1Secret, failure?: Error) {
	const writes: V1Secret[] = [];
	const client = {
		async readNamespacedSecret() {
			if (failure) throw failure;
			if (!existing) throw { code: 404 };
			return existing;
		},
		async createNamespacedSecret({ body }: { body: V1Secret }) {
			writes.push(body);
			return body;
		},
		async replaceNamespacedSecret({ body }: { body: V1Secret }) {
			writes.push(body);
			return body;
		}
	} as unknown as Pick<
		CoreV1Api,
		'readNamespacedSecret' | 'createNamespacedSecret' | 'replaceNamespacedSecret'
	>;
	return { client, writes };
}
describe('private registry credentials', () => {
	test('creates a Docker config secret and returns only its name', async () => {
		const { client, writes } = fake();
		const result = await saveRegistryCredentials(app, input, client);
		expect(result).toBe(registrySecretName(app.id));
		expect(writes).toHaveLength(1);
		const secret = writes[0];
		expect(secret.type).toBe('kubernetes.io/dockerconfigjson');
		const config = JSON.parse(Buffer.from(secret.data!['.dockerconfigjson'], 'base64').toString());
		expect(Object.keys(config.auths)).toEqual(['ghcr.io']);
		expect(config.auths['ghcr.io'].username).toBe('octocat');
		expect(Buffer.from(config.auths['ghcr.io'].auth, 'base64').toString()).toBe(`octocat:${token}`);
		expect(result).not.toContain(token);
	});
	test('rotation checks ownership and carries the resource version', async () => {
		const first = fake();
		await saveRegistryCredentials(app, input, first.client);
		const existing = {
			...first.writes[0],
			metadata: { ...first.writes[0].metadata, resourceVersion: '42' }
		};
		const second = fake(existing);
		await saveRegistryCredentials(
			app,
			{ ...input, token: 'ghp_' + 'replacement'.repeat(4) },
			second.client
		);
		expect(second.writes[0].metadata?.resourceVersion).toBe('42');
		expect(second.writes[0].data).not.toEqual(existing.data);
	});
	test('refuses to adopt a secret owned by another app', async () => {
		const { client, writes } = fake({
			type: 'kubernetes.io/dockerconfigjson',
			metadata: {
				labels: { 'launchpad/app-id': 'other', 'app.kubernetes.io/managed-by': 'launchpad' }
			}
		});
		await expect(saveRegistryCredentials(app, input, client)).rejects.toThrow(
			'not owned by this app'
		);
		expect(writes).toHaveLength(0);
	});
	test('refuses a wrong secret type even with matching ownership', async () => {
		const { client, writes } = fake({
			type: 'Opaque',
			metadata: {
				labels: { 'launchpad/app-id': app.id, 'app.kubernetes.io/managed-by': 'launchpad' }
			}
		});
		await expect(saveRegistryCredentials(app, input, client)).rejects.toThrow(
			'not owned by this app'
		);
		expect(writes).toHaveLength(0);
	});
	test('never surfaces a Kubernetes error body that might contain the token', async () => {
		const { client, writes } = fake(undefined, new Error(`secret data: ${token}`));
		let message = '';
		try {
			await saveRegistryCredentials(app, input, client);
		} catch (e) {
			message = (e as Error).message;
		}
		expect(message).toContain('Could not save');
		expect(message).not.toContain(token);
		expect(writes).toHaveLength(0);
	});
	test('rejects invalid credentials and non-GHCR repositories without writing', async () => {
		const { client, writes } = fake();
		await expect(saveRegistryCredentials(app, { username: '', token }, client)).rejects.toThrow(
			'GitHub username'
		);
		await expect(
			saveRegistryCredentials(
				{ ...app, config: { ...app.config, image: 'registry.example.com/app' } },
				input,
				client
			)
		).rejects.toThrow('ghcr.io');
		expect(writes).toHaveLength(0);
	});
	test('cannot save without a connected cluster', async () => {
		const previous = process.env.KUBERNETES_ENABLED;
		process.env.KUBERNETES_ENABLED = 'false';
		try {
			await expect(saveRegistryCredentials(app, input)).rejects.toThrow('Connect Kubernetes');
		} finally {
			if (previous === undefined) delete process.env.KUBERNETES_ENABLED;
			else process.env.KUBERNETES_ENABLED = previous;
		}
	});
});
