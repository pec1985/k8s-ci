import { describe, expect, test } from 'bun:test';
import type { CoreV1Api, V1Secret } from '@kubernetes/client-node';
import { defaults, type AppRecord } from '../src/lib/model';
import { formatEnvironment, previewEnvironmentPaste } from '../src/lib/environment';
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
	test('bulk paste previews additions and updates without changing the open list', () => {
		const rows = [
			{ name: 'PORT', value: '3000' },
			{ name: 'KEEP', value: 'existing' },
			{ name: '', value: '' }
		];
		const pasted = [
			'  # sample configuration',
			'',
			' PORT =4000',
			'KEEP=existing',
			'URL=https://api.example.com/?lang=en&filter=x=y#fragment',
			'SPACES=  keep these  ',
			'EMPTY=',
			'TOKEN=abc==',
			'LITERAL=$PORT',
			''
		].join('\r\n');
		expect(previewEnvironmentPaste(pasted, rows)).toEqual({
			added: 5,
			updated: ['PORT'],
			variables: [
				{ name: 'PORT', value: '4000' },
				{ name: 'KEEP', value: 'existing' },
				{ name: 'URL', value: 'https://api.example.com/?lang=en&filter=x=y#fragment' },
				{ name: 'SPACES', value: '  keep these  ' },
				{ name: 'EMPTY', value: '' },
				{ name: 'TOKEN', value: 'abc==' },
				{ name: 'LITERAL', value: '$PORT' }
			]
		});
		expect(rows[0].value).toBe('3000');
		expect(rows).toHaveLength(3);
	});

	test('copy uses one line per key and round trips multiline and quoted values', () => {
		const rows = [
			{ name: 'A', value: 'plain=text' },
			{ name: 'EMPTY', value: '' },
			{ name: 'MESSAGE', value: 'line 1\r\nOTHER=two\n"three"\\' },
			{ name: 'QUOTED', value: '"quoted"' },
			{ name: 'PATH', value: 'one\\ntwo' },
			{ name: '__proto__', value: 'literal' }
		];
		const copied = formatEnvironment(rows);
		expect(copied.startsWith('A=plain=text\nEMPTY=\n')).toBe(true);
		expect(copied.split('\n')).toHaveLength(rows.length);
		expect(previewEnvironmentPaste(copied, []).variables).toEqual(rows);
		expect(previewEnvironmentPaste(copied, rows)).toEqual({
			variables: rows,
			added: 0,
			updated: []
		});
	});

	test('invalid pastes identify the line without exposing contents or applying partial changes', () => {
		const rows = [{ name: 'PORT', value: '3000' }];
		for (const bad of [
			'private',
			'=private',
			'1BAD=private',
			'PORT=private',
			'X="private',
			'X=private\0',
			'X=' + 'x'.repeat(8193)
		]) {
			const result = previewEnvironmentPaste('PORT=4000\n\n' + bad, rows);
			expect(result.error).toMatch(/line 3/i);
			expect(result.error).not.toContain('private');
			expect(result.variables).toBeUndefined();
			expect(rows[0].value).toBe('3000');
		}
		expect(previewEnvironmentPaste('  # empty\n', rows).error).toBeTruthy();
		expect(previewEnvironmentPaste('PORT=4000', [...rows, ...rows]).error).toBeTruthy();
		expect(
			previewEnvironmentPaste('PORT=4000', [{ name: '', value: 'unsaved' }]).error
		).toBeTruthy();
	});

	test('bulk validation counts the merged rows and their serialized UTF-8 bytes', () => {
		const full = Array.from({ length: 100 }, (_, i) => ({ name: 'VAR_' + i, value: '' }));
		expect(previewEnvironmentPaste('VAR_0=a', full).variables).toHaveLength(100);
		expect(previewEnvironmentPaste('ONE_MORE=a', full).error).toContain('100');
		const large = full.slice(0, 7).map((row) => ({ ...row, value: 'é'.repeat(4096) }));
		expect(previewEnvironmentPaste('ONE_MORE=' + 'x'.repeat(8192), large).error).toContain(
			'64 KiB'
		);
		expect(previewEnvironmentPaste('VAR_0=' + 'x'.repeat(8192), large).variables).toHaveLength(7);
	});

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
