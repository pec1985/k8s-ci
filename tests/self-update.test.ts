import { beforeEach, afterEach, describe, expect, test } from 'bun:test';
process.env.DATABASE_PATH = ':memory:';
import { db } from '../src/lib/server/db';
import {
	enqueueSelfUpdate,
	getSelfUpdate,
	reconcileSelfUpdates,
	selfUpdatePatch,
	selfUpdateState,
	verifySelfToken
} from '../src/lib/server/self-update';
import { deploySelf } from '../scripts/deploy-self.mjs';
const image = 'ghcr.io/example/launchpad@sha256:' + 'a'.repeat(64);
const envKeys = [
	'KUBERNETES_ENABLED',
	'SELF_IMAGE_REPOSITORY',
	'POD_NAMESPACE',
	'SELF_DEPLOY_TOKEN',
	'DATABASE_PATH'
] as const;
const original = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
const fixture = () =>
	({
		metadata: { generation: 2, resourceVersion: '42' },
		spec: {
			replicas: 1,
			strategy: { type: 'Recreate' },
			template: {
				metadata: { annotations: {} },
				spec: {
					serviceAccountName: 'launchpad',
					containers: [
						{
							name: 'launchpad',
							image: 'old-image',
							env: [
								{
									name: 'ADMIN_PASSWORD',
									valueFrom: { secretKeyRef: { name: 'admin', key: 'password' } }
								}
							],
							volumeMounts: [{ name: 'data', mountPath: '/data' }]
						}
					],
					volumes: [{ name: 'data', persistentVolumeClaim: { claimName: 'database' } }]
				}
			}
		}
	}) as any;
describe('controller self-updates', () => {
	beforeEach(() => {
		getSelfUpdate('missing');
		db().exec('DELETE FROM self_updates');
		process.env.KUBERNETES_ENABLED = 'true';
		process.env.SELF_IMAGE_REPOSITORY = 'ghcr.io/example/launchpad';
		process.env.POD_NAMESPACE = 'launchpad';
		process.env.SELF_DEPLOY_TOKEN = 'test-only-token-'.repeat(4);
		process.env.DATABASE_PATH = '/data/ci.sqlite';
	});
	afterEach(() => {
		for (const key of envKeys) {
			if (original[key] === undefined) delete process.env[key];
			else process.env[key] = original[key];
		}
	});
	test('is authenticated, digest restricted, idempotent and serialized', () => {
		expect(verifySelfToken('wrong')).toBe(false);
		expect(verifySelfToken(process.env.SELF_DEPLOY_TOKEN!)).toBe(true);
		const job = enqueueSelfUpdate(image, 'request-1', 'abc1234');
		expect(enqueueSelfUpdate(image, 'request-1', 'abc1234').id).toBe(job.id);
		expect(() => enqueueSelfUpdate(image, 'request-2', 'abc1234')).toThrow('already in progress');
		expect(() =>
			enqueueSelfUpdate(image.replace('/launchpad@', '/other@'), 'request-3', 'abc1234')
		).toThrow('configured controller repository');
	});
	test('patch changes only the selected image and revision annotation', () => {
		const job = enqueueSelfUpdate(image, 'patch', 'abc1234');
		const deployment = fixture();
		const before = JSON.stringify(deployment);
		const patch = selfUpdatePatch(deployment, job);
		expect(JSON.stringify(deployment)).toBe(before);
		expect(patch.spec.template.spec).toEqual({ containers: [{ name: 'launchpad', image }] });
		expect(patch.metadata.resourceVersion).toBe('42');
		expect((patch.spec as any).strategy).toBeUndefined();
	});
	test('rejects overlapping replicas, rolling strategy, and nonpersistent database', () => {
		const job = enqueueSelfUpdate(image, 'safe', 'abc1234');
		const two = fixture();
		two.spec.replicas = 2;
		expect(() => selfUpdatePatch(two, job)).toThrow('one controller replica');
		const rolling = fixture();
		rolling.spec.strategy.type = 'RollingUpdate';
		expect(() => selfUpdatePatch(rolling, job)).toThrow('Recreate');
		const ephemeral = fixture();
		ephemeral.spec.template.spec.volumes = [];
		expect(() => selfUpdatePatch(ephemeral, job)).toThrow('persistent volume');
	});
	test('resumes deployment state after the old controller exits', async () => {
		const job = enqueueSelfUpdate(image, 'resume', 'abc1234');
		let applied = 0;
		await reconcileSelfUpdates({
			apply: async () => {
				applied++;
			},
			inspect: async () => 'deploying'
		});
		await reconcileSelfUpdates({
			apply: async () => {
				applied++;
			},
			inspect: async () => 'succeeded'
		});
		expect(applied).toBe(1);
		expect(getSelfUpdate(job.id)?.status).toBe('succeeded');
		const deployment = fixture();
		deployment.spec.template.metadata.annotations['launchpad/self-revision'] = job.id;
		deployment.status = {
			observedGeneration: 1,
			updatedReplicas: 1,
			availableReplicas: 1,
			replicas: 1
		};
		expect(selfUpdateState(deployment, job)).toBe('deploying');
		deployment.status.observedGeneration = 2;
		expect(selfUpdateState(deployment, job)).toBe('succeeded');
	});
});
describe('workflow deployment client', () => {
	const config = {
		url: 'ci.example.com',
		token: 'testtoken'.repeat(8),
		image,
		sha: 'abc1234',
		key: 'gha-1-1'
	};
	test('retries an uncertain POST with the same key and tolerates restart downtime', async () => {
		const requests: any[] = [];
		let count = 0;
		const id = 'a'.repeat(24);
		const fetcher = async (url: string, init: any) => {
			requests.push({ url, init });
			count++;
			if (count === 1 || count === 3) return new Response('', { status: 503 });
			return Response.json(count === 2 ? { id } : { status: 'succeeded' });
		};
		expect(
			await deploySelf(config, { fetch: fetcher, sleep: async () => {}, pollAttempts: 3 })
		).toBe(id);
		expect(requests[0].init.headers['Idempotency-Key']).toBe(
			requests[1].init.headers['Idempotency-Key']
		);
		expect(requests.every((r) => r.init.redirect === 'error')).toBe(true);
	});
	test('fails closed for HTTP URLs and rejected tokens', async () => {
		await expect(deploySelf({ ...config, url: 'http://ci.example.com' })).rejects.toThrow('HTTPS');
		await expect(
			deploySelf(config, {
				fetch: async () => new Response('', { status: 401 }),
				sleep: async () => {}
			})
		).rejects.toThrow('HTTP 401');
	});
});
