import { describe, expect, test } from 'bun:test';
import type { CoreV1Api, V1Secret } from '@kubernetes/client-node';
import { defaults, type AppRecord } from '../src/lib/model';
import {
	environmentSchema,
	readEnvironment,
	writeEnvironment
} from '../src/lib/server/environment';
import { manifests } from '../src/lib/server/kubernetes';
const app: AppRecord = {
	id: '1234567890abcdef1234',
	config: {
		...defaults,
		name: 'env-test',
		namespace: 'team-preview',
		image: 'ghcr.io/example/app'
	},
	createdAt: '',
	updatedAt: ''
};
function fake(existing?: V1Secret, fail = false) {
	const writes: V1Secret[] = [];
	const client = {
		async createNamespacedSecret({ body }: { body: V1Secret }) {
			if (fail) throw new Error('sensitive value');
			writes.push(body);
			return body;
		},
		async readNamespacedSecret() {
			if (!existing) throw { code: 404 };
			return existing;
		}
	} as unknown as Pick<CoreV1Api, 'createNamespacedSecret' | 'readNamespacedSecret'>;
	return { client, writes };
}
describe('environment variables', () => {
	test('validates names, duplicate keys, null bytes and payload limits', () => {
		expect(environmentSchema.safeParse([{ name: 'DATABASE_URL', value: '' }]).success).toBe(true);
		for (const rows of [
			[{ name: '1INVALID', value: 'x' }],
			[
				{ name: 'X', value: 'a' },
				{ name: 'X', value: 'b' }
			],
			[{ name: 'X', value: '\0' }],
			[{ name: 'X', value: 'a'.repeat(8193) }]
		])
			expect(environmentSchema.safeParse(rows).success).toBe(false);
	});
	test('creates immutable versioned secrets in the selected namespace', async () => {
		const { client, writes } = fake();
		const vars = [
			{ name: 'GREETING', value: 'hello\nworld' },
			{ name: 'EMPTY', value: '' }
		];
		const first = await writeEnvironment(app, vars, client);
		const second = await writeEnvironment(app, [{ name: 'GREETING', value: 'updated' }], client);
		expect(first).not.toBe(second);
		expect(writes[0].immutable).toBe(true);
		expect(writes[0].metadata?.namespace).toBe('team-preview');
		const reader = fake(writes[0]);
		expect(
			await readEnvironment({ ...app, config: { ...app.config, envSecret: first } }, reader.client)
		).toEqual([
			{ name: 'EMPTY', value: '' },
			{ name: 'GREETING', value: 'hello\nworld' }
		]);
		const revision: any = {
			id: 'revision',
			appId: app.id,
			config: { ...app.config, envSecret: first },
			image: app.config.image + '@sha256:' + 'a'.repeat(64)
		};
		const deployment: any = manifests(revision)[0];
		expect(deployment.spec.template.spec.containers[0].envFrom).toEqual([
			{ secretRef: { name: first } }
		]);
	});
	test('removing all variables clears the reference without deleting rollback secrets', async () => {
		const { client, writes } = fake();
		expect(await writeEnvironment(app, [], client)).toBe('');
		expect(writes).toHaveLength(0);
	});
	test('rejects foreign secrets and redacts API error bodies', async () => {
		const name = `app-${app.id}-env-abc`;
		const foreign = fake({
			type: 'Opaque',
			metadata: { labels: { 'launchpad/app-id': 'other' } },
			data: { PASSWORD: Buffer.from('secret').toString('base64') }
		});
		await expect(
			readEnvironment({ ...app, config: { ...app.config, envSecret: name } }, foreign.client)
		).rejects.toThrow('not owned');
		const failure = fake(undefined, true);
		await expect(
			writeEnvironment(app, [{ name: 'TOKEN', value: 'sensitive value' }], failure.client)
		).rejects.toThrow(
			'Could not save environment variables. Check Kubernetes connectivity and Secret permissions.'
		);
	});
});
