import { afterEach, expect, test } from 'bun:test';
import type { V1Deployment, V1Pod } from '@kubernetes/client-node';
import { defaults } from '../src/lib/model';
import {
	appBusy,
	beginAppDeletion,
	changeRepository,
	createApp,
	db,
	enqueue,
	getApp,
	getDeployment,
	history,
	markDeployment,
	queueChange,
	saveEnvironmentAndRedeploy,
	updateApp,
	verifyToken,
	workloadChange
} from '../src/lib/server/db';
import { manifests } from '../src/lib/server/kubernetes';
import { reconcileChanges, recoverReplacement } from '../src/lib/server/workload';

process.env.DATABASE_PATH = ':memory:';
afterEach(() => {
	db().exec('DELETE FROM deployments; DELETE FROM apps;');
});
const repository = 'ghcr.io/example/web';
const digest = repository + '@sha256:' + 'a'.repeat(64);
const latest = repository + ':latest';
type Patch = { op: string; path: string; value?: unknown };

function fixture(storageGi = 1) {
	const { id, secret } = createApp({
		...defaults,
		name: 'web-' + crypto.randomUUID(),
		image: repository,
		storageGi,
		pullSecret: 'registry',
		envSecret: 'env-one',
		workerCommand: 'bun\nworker.ts'
	});
	const app = getApp(id)!;
	const old = enqueue(app, digest);
	markDeployment(old.id, 'succeeded', 'Ready');
	const stale = enqueue(app, latest);
	markDeployment(stale.id, 'succeeded', 'Ready');
	const deployment = manifests(stale).find((r) => r.kind === 'Deployment') as V1Deployment;
	const spec = deployment.spec!;
	const pod = spec.template.spec!;
	for (const container of pod.containers) container.image = digest;
	Object.assign(deployment.metadata!, { uid: 'workload', resourceVersion: '10', generation: 4 });
	const patches: Patch[][] = [];
	const pods: V1Pod[] = [];
	function ready() {
		const count = spec.replicas!;
		deployment.status = {
			observedGeneration: deployment.metadata!.generation,
			replicas: count,
			availableReplicas: count,
			updatedReplicas: count,
			readyReplicas: count
		};
		pods.length = 0;
		for (let i = 0; i < count; i++) {
			pods.push({
				spec: structuredClone(pod),
				status: {
					phase: 'Running',
					conditions: [{ type: 'Ready', status: 'True' }],
					containerStatuses: pod.containers.map((c) => ({
						name: c.name,
						image: c.image!,
						imageID: 'docker-pullable://' + c.image,
						ready: true,
						restartCount: 0,
						state: { running: {} }
					}))
				}
			});
		}
	}
	ready();
	let lost = false;
	let conflict = false;
	const client = {
		apps: {
			readNamespacedDeployment: async () => structuredClone(deployment),
			patchNamespacedDeployment: async ({ body }: { body: Patch[] }) => {
				if (conflict) {
					conflict = false;
					deployment.metadata!.resourceVersion = '12';
					deployment.metadata!.generation!++;
					pod.containers[0].ports![0].containerPort = 8080;
					throw Object.assign(new Error('Resource version changed'), { code: 409 });
				}
				patches.push(body);
				for (const op of body) {
					const keys = op.path
						.slice(1)
						.split('/')
						.map((key) => key.replace('~1', '/'));
					const key = keys.pop()!;
					const parent = keys.reduce((obj, prop) => obj[prop], deployment as any);
					if (op.op === 'test') expect(parent[key]).toBe(op.value);
					else if (op.op === 'remove') parent.splice(Number(key), 1);
					else parent[key] = op.value;
				}
				deployment.metadata!.generation!++;
				deployment.metadata!.resourceVersion = '11';
				if (lost) throw new Error('Response lost');
				return deployment;
			}
		},
		core: { listNamespacedPod: async () => ({ items: pods }) }
	};
	return {
		id,
		app,
		old,
		stale,
		secret,
		deployment,
		spec,
		pod,
		pods,
		patches,
		ready,
		loseResponse: () => {
			lost = true;
		},
		compete: () => {
			conflict = true;
		},
		run: () => reconcileChanges(client),
		recover: (changeId: string) => recoverReplacement(id, changeId, client)
	};
}

test('detach uses the running digest after a direct image repair and preserves credentials and history', async () => {
	const f = fixture();
	const { id, app, spec, pod } = f;
	const before = history(id);
	updateApp(id, { ...app.config, cpuLimit: 1000 });
	expect(() => queueChange(id, 'detach', 1)).toThrow('Confirm');
	expect(() => queueChange(id, 'scale', 2)).toThrow('disk');
	expect(() => updateApp(id, { ...app.config, replicas: 2 })).toThrow('one replica');
	const change = queueChange(id, 'detach', 1, true);
	expect(queueChange(id, 'detach', 1, true)).toBe(change);
	expect(() => enqueue(getApp(id)!, digest)).toThrow('change');
	f.loseResponse();
	await f.run();
	expect(spec.strategy).toEqual({
		type: 'RollingUpdate',
		rollingUpdate: { maxSurge: 1, maxUnavailable: 0 }
	});
	expect(spec.replicas).toBe(1);
	expect(pod.volumes).toEqual([]);
	expect(pod.containers[0].volumeMounts).toEqual([]);
	expect(pod.containers.map((c) => c.image)).toEqual([digest, digest]);
	expect(pod.imagePullSecrets).toEqual([{ name: 'registry' }]);
	expect(pod.containers[0].resources?.limits?.cpu).toBe('500m');
	expect(getApp(id)?.config.storageGi).toBe(1);
	await f.run();
	expect(workloadChange(id)?.status).toBe('deploying');
	f.ready();
	await f.run();
	expect(f.patches).toHaveLength(1);
	expect(getApp(id)?.config).toEqual({ ...app.config, storageGi: 0, cpuLimit: 1000 });
	expect(verifyToken(id, f.secret)).toBe(true);
	expect(history(id).slice(1)).toEqual(before);
	expect(getDeployment(change)).toMatchObject({
		image: digest,
		status: 'succeeded',
		config: { storageGi: 0, cpuLimit: 500 }
	});
	expect(() => enqueue(getApp(id)!, digest, '', getDeployment(f.old.id)!)).toThrow('locked');
	expect(() => updateApp(id, app.config)).toThrow('locked');
	queueChange(id, 'scale', 2);
	await f.run();
	f.ready();
	await f.run();
	expect(getApp(id)?.config.replicas).toBe(2);
	expect(saveEnvironmentAndRedeploy(getApp(id)!, 'env-two')?.image).toBe(digest);
});

test('scale up and down patches only replicas and persists the count for CI', async () => {
	const f = fixture(0);
	const { id, app, spec } = f;
	const template = structuredClone(spec.template);
	updateApp(id, { ...app.config, port: 8080, envSecret: 'pending-env' });
	for (const count of [2, 1, 50]) {
		const version = f.deployment.metadata!.resourceVersion;
		queueChange(id, 'scale', count);
		expect(() => queueChange(id, 'scale', 3)).toThrow('current rollout');
		expect(() => beginAppDeletion(id, app.config.name, true)).toThrow('rollout');
		expect(() => changeRepository(id, repository, 'ghcr.io/example/new')).toThrow('change');
		expect(() => saveEnvironmentAndRedeploy(getApp(id)!, 'env-next')).toThrow('rollout');
		await f.run();
		expect(f.patches.at(-1)).toEqual([
			{ op: 'test', path: '/metadata/resourceVersion', value: version },
			{ op: 'replace', path: '/spec/replicas', value: count }
		]);
		expect(spec.template).toEqual(template);
		await f.run();
		expect(appBusy(id)).toBe(true);
		f.ready();
		await f.run();
		expect(getApp(id)?.config).toEqual({
			...app.config,
			port: 8080,
			envSecret: 'pending-env',
			replicas: count
		});
		expect(appBusy(id)).toBe(false);
	}
	expect(f.patches).toHaveLength(3);
	expect(history(id)).toHaveLength(2);
	expect(enqueue(getApp(id)!, digest).config.replicas).toBe(50);
	expect(() => queueChange(id, 'scale', 2)).toThrow('rollout');
});

test('unsafe live state stops before a write for both actions', async () => {
	for (const kind of ['detach', 'scale'] as const) {
		const f = fixture(kind === 'detach' ? 1 : 0);
		const run = async () => {
			queueChange(f.id, kind, 2, true);
			await f.run();
			expect(workloadChange(f.id)?.status).toBe('failed');
			expect(f.patches).toHaveLength(0);
			expect(appBusy(f.id)).toBe(false);
		};
		f.pod.containers[0].image = latest;
		await run();
		expect(workloadChange(f.id)?.message).toContain('Cannot verify');
		f.pod.containers[0].image = digest;
		f.pods[0].status!.containerStatuses![0].imageID = repository + '@sha256:' + 'b'.repeat(64);
		await run();
		f.ready();
		f.deployment.status!.observedGeneration = 3;
		await run();
		f.ready();
		f.deployment.metadata!.labels!['launchpad/app-id'] = 'other';
		await run();
		f.deployment.metadata!.labels!['launchpad/app-id'] = f.id;
		f.pod.volumes = [{ name: 'other', persistentVolumeClaim: { claimName: 'other' } }];
		await run();
	}
});

test('bare runtime digests must match the requested image on every replica', async () => {
	const f = fixture(0);
	f.spec.replicas = 2;
	f.ready();
	for (const pod of f.pods)
		for (const status of pod.status!.containerStatuses!) status.imageID = digest.split('@')[1];
	const worker = f.pods[1].status!.containerStatuses![1];
	worker.imageID = 'sha256:' + 'b'.repeat(64);
	queueChange(f.id, 'scale', 3);
	await f.run();
	expect(workloadChange(f.id)?.message).toContain('Cannot verify');
	expect(f.patches).toHaveLength(0);
	worker.imageID = 'containerd://' + digest.split('@')[1];
	queueChange(f.id, 'scale', 3);
	await f.run();
	expect(f.patches).toHaveLength(1);
});

test('a replacement with saved settings requires explicit verification before unlocking', async () => {
	const f = fixture(0);
	const id = queueChange(f.id, 'scale', 2);
	await f.run();
	f.spec.replicas = 1;
	Object.assign(f.deployment.metadata!, { uid: 'replacement', resourceVersion: '20' });
	f.ready();
	await f.run();
	expect(workloadChange(f.id)?.message).toContain('replaced');
	queueChange(f.id, 'scale', 2);
	await f.run();
	expect(f.patches).toHaveLength(1);
	await expect(f.recover('stale')).rejects.toThrow('Reload');
	f.deployment.metadata!.labels!['launchpad/app-id'] = 'other';
	await expect(f.recover(id)).rejects.toThrow('app-owned');
	f.deployment.metadata!.labels!['launchpad/app-id'] = f.id;
	f.spec.replicas = 3;
	f.ready();
	await expect(f.recover(id)).rejects.toThrow('replica count');
	f.spec.replicas = 1;
	f.ready();
	f.pods[0].status!.containerStatuses![0].imageID = 'sha256:' + 'b'.repeat(64);
	await expect(f.recover(id)).rejects.toThrow('Cannot verify');
	expect(appBusy(f.id)).toBe(true);
	f.ready();
	await f.recover(id);
	expect(appBusy(f.id)).toBe(false);
	expect(getApp(f.id)?.config).toEqual(f.app.config);
	expect(f.patches).toHaveLength(1);
	expect(queueChange(f.id, 'scale', 2)).not.toBe(id);
});

test('recovery commits a verified detached replacement without replaying the patch', async () => {
	const f = fixture();
	const id = queueChange(f.id, 'detach', 1, true);
	await f.run();
	f.ready();
	f.deployment.status!.conditions = [{ type: 'Progressing', status: 'False' }];
	f.deployment.status!.availableReplicas = 0;
	await f.run();
	await expect(f.recover(id)).rejects.toThrow('original Deployment');
	Object.assign(f.deployment.metadata!, { uid: 'replacement', resourceVersion: '20' });
	await expect(f.recover(id)).rejects.toThrow('rollout');
	f.ready();
	await f.recover(id);
	expect(f.patches).toHaveLength(1);
	expect(appBusy(f.id)).toBe(false);
	expect(getApp(f.id)?.config.storageGi).toBe(0);
	expect(getDeployment(id)?.config.storageGi).toBe(0);
});

test('a surviving mount prevents detach completion and a retry verifies without replay', async () => {
	const f = fixture();
	queueChange(f.id, 'detach', 1, true);
	await f.run();
	f.pod.containers[0].volumeMounts = [{ name: 'data', mountPath: '/data' }];
	f.ready();
	await f.run();
	expect(workloadChange(f.id)?.status).toBe('failed');
	expect(getApp(f.id)?.config.storageGi).toBe(1);
	expect(appBusy(f.id)).toBe(true);
	f.pod.containers[0].volumeMounts = [];
	f.ready();
	queueChange(f.id, 'detach', 1, true);
	await f.run();
	expect(getApp(f.id)?.config.storageGi).toBe(0);
	expect(f.patches).toHaveLength(1);
});

test('scale recovers a lost response after a timeout and rejects competing template changes', async () => {
	const f = fixture(0);
	f.loseResponse();
	const id = queueChange(f.id, 'scale', 2);
	await f.run();
	db()
		.query('UPDATE workload_changes SET started=? WHERE id=?')
		.run(Date.now() - 601_000, id);
	await f.run();
	expect(workloadChange(f.id)?.status).toBe('failed');
	expect(getApp(f.id)?.config.replicas).toBe(1);
	expect(queueChange(f.id, 'scale', 2)).toBe(id);
	f.ready();
	await f.run();
	expect(getApp(f.id)?.config.replicas).toBe(2);
	expect(f.patches).toHaveLength(1);
	queueChange(f.id, 'scale', 1);
	await f.run();
	for (const container of f.pod.containers)
		container.image = repository + '@sha256:' + 'c'.repeat(64);
	f.deployment.metadata!.generation!++;
	f.ready();
	await f.run();
	expect(workloadChange(f.id)?.message).toContain('changed');
	expect(getApp(f.id)?.config.replicas).toBe(2);
	expect(f.patches).toHaveLength(2);
	queueChange(f.id, 'scale', 1);
	await f.run();
	expect(getApp(f.id)?.config.replicas).toBe(1);
	expect(f.patches).toHaveLength(2);
});

test('a concurrent rollout during patch prevents an automatic replay against a new template', async () => {
	const f = fixture(0);
	f.compete();
	queueChange(f.id, 'scale', 2);
	await f.run();
	f.ready();
	await f.run();
	expect(workloadChange(f.id)?.status).toBe('failed');
	expect(f.patches).toHaveLength(0);
	expect(f.spec.replicas).toBe(1);
	expect(getApp(f.id)?.config.replicas).toBe(1);
	queueChange(f.id, 'scale', 2);
	await f.run();
	f.ready();
	await f.run();
	expect(f.patches).toHaveLength(1);
	expect(f.pod.containers[0].ports![0].containerPort).toBe(8080);
	expect(getApp(f.id)?.config.replicas).toBe(2);
});

test('rollback reads the stored snapshot and rejects a multi-writer disk revision', () => {
	const f = fixture();
	const revision = getDeployment(f.old.id)!;
	db()
		.query("UPDATE deployments SET config=json_set(config,'$.replicas',2) WHERE id=?")
		.run(revision.id);
	expect(() => enqueue(f.app, digest, '', revision)).toThrow('one replica');
	expect(() => manifests({ ...revision, config: { ...revision.config, replicas: 2 } })).toThrow(
		'one replica'
	);
});

test('rejects invalid counts, drafts and controller records', () => {
	const f = fixture(0);
	for (const count of [0, 1.2, 51, NaN])
		expect(() => queueChange(f.id, 'scale', count)).toThrow('1 to 50');
	const { id } = createApp({ ...f.app.config, name: 'draft' });
	expect(() => queueChange(id, 'scale', 2)).toThrow('ordinary');
	db()
		.query("UPDATE apps SET config=json_set(config,'$.controller',json('true')) WHERE id=?")
		.run(f.id);
	expect(() => queueChange(f.id, 'scale', 2)).toThrow('ordinary');
	expect(() => queueChange(f.id, 'detach', 1, true)).toThrow('ordinary');
});
