import { beforeEach, expect, test } from 'bun:test';
process.env.DATABASE_PATH = ':memory:';
import { defaults } from '../src/lib/model';
import {
	db,
	createApp,
	getApp,
	enqueue,
	updateApp,
	changeRepository,
	verifyToken,
	beginAppDeletion,
	finishAppDeletion,
	history
} from '../src/lib/server/db';
import { deleteApp, removeAppWorkloads } from '../src/lib/server/delete-app';

beforeEach(() => {
	db().exec('DELETE FROM app_deletions; DELETE FROM deployments; DELETE FROM apps;');
});
const config = { ...defaults, name: 'delete-me', image: 'ghcr.io/example/app' };
const image = `${config.image}@sha256:${'a'.repeat(64)}`;

test('requires both confirmations, blocks active rollouts and protects the controller', () => {
	const { id } = createApp(config);
	expect(() => beginAppDeletion(id, 'wrong', true)).toThrow('exact');
	expect(() => beginAppDeletion(id, config.name, false)).toThrow('confirm');
	enqueue(getApp(id)!, image);
	expect(() => beginAppDeletion(id, config.name, true)).toThrow('rollout');
	db()
		.query("UPDATE apps SET config=json_set(config, '$.controller', json('true')) WHERE id=?")
		.run(id);
	expect(() => beginAppDeletion(id, config.name, true)).toThrow('controller');
});

test('deletion reservation revokes tokens, blocks mutations and supports retry', () => {
	const { id, secret } = createApp(config);
	const app = getApp(id)!;
	beginAppDeletion(id, config.name, true);
	expect(verifyToken(id, secret)).toBe(false);
	expect(() => enqueue(app, image)).toThrow('deletion');
	expect(() => updateApp(id, config)).toThrow('deletion');
	expect(() => changeRepository(id, config.image, 'ghcr.io/renamed/app')).toThrow('deletion');
	expect(beginAppDeletion(id, config.name, true).deleting).toBe(true);
	finishAppDeletion(id);
	expect(getApp(id)).toBeNull();
	expect(history(id)).toEqual([]);
});

test('cleanup deletes only owned workloads with identity preconditions and retains storage and secrets', async () => {
	const { id } = createApp(config);
	const app = getApp(id)!;
	for (const legacy of [false, true]) {
		const removed: any[] = [];
		const api: any = {
			read: async (r: any) => ({
				...r,
				metadata: {
					...r.metadata,
					uid: 'uid',
					resourceVersion: '7',
					labels: { 'launchpad/app-id': id, 'app.kubernetes.io/managed-by': 'launchpad' }
				}
			}),
			delete: async (...args: any[]) => {
				removed.push(args);
			}
		};
		await removeAppWorkloads(
			{ ...app, config: { ...config, ...(legacy ? { legacyResourceName: true as const } : {}) } },
			api
		);
		expect(removed.map((r) => r[0].kind)).toEqual(['Ingress', 'Service', 'Deployment']);
		for (const args of removed) {
			expect(args[0].metadata).toEqual({
				name: legacy ? `app-${id}` : config.name,
				namespace: config.namespace
			});
			expect(args[6].preconditions).toEqual({ uid: 'uid', resourceVersion: '7' });
		}
	}
});

test('cleanup tolerates missing resources and refuses foreign resources or API failures', async () => {
	const { id } = createApp(config);
	const app = getApp(id)!;
	let deletes = 0;
	const api: any = {
		read: async () => {
			throw { code: 404 };
		},
		delete: async () => {
			deletes++;
		}
	};
	await removeAppWorkloads(app, api);
	expect(deletes).toBe(0);
	api.read = async () => ({ metadata: { labels: { 'launchpad/app-id': 'another-app' } } });
	await expect(removeAppWorkloads(app, api)).rejects.toThrow('owned');
	api.read = async () => {
		throw new Error('Forbidden');
	};
	await expect(removeAppWorkloads(app, api)).rejects.toThrow('Forbidden');
	expect(deletes).toBe(0);
});

test('disabled Kubernetes permits draft deletion but preserves deployed records', async () => {
	const previous = process.env.KUBERNETES_ENABLED;
	process.env.KUBERNETES_ENABLED = 'false';
	try {
		const draft = createApp(config);
		await deleteApp(draft.id, config.name, true);
		expect(getApp(draft.id)).toBeNull();
		const deployed = createApp(config);
		enqueue(getApp(deployed.id)!, image);
		await expect(deleteApp(deployed.id, config.name, true)).rejects.toThrow('Connect Kubernetes');
		expect(getApp(deployed.id)?.deleting).toBeUndefined();
	} finally {
		if (previous === undefined) delete process.env.KUBERNETES_ENABLED;
		else process.env.KUBERNETES_ENABLED = previous;
	}
});
