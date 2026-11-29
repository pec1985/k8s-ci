import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { PatchStrategy, type V1Deployment } from '@kubernetes/client-node';
import { db, equal, controllerApp, verifyToken } from './db';
import { clients, enabled } from './kubernetes';
import { immutableImage } from '../model';

type Target = { namespace: string; name: string; container: string };
export type SelfUpdate = {
	id: string;
	request_key: string;
	image: string;
	commit_sha: string;
	status: 'queued' | 'deploying' | 'succeeded' | 'failed';
	message: string;
	created_at: string;
	target: string;
	previous_image: string | null;
};
export class SelfUpdateError extends Error {}
export function verifySelfToken(value: string) {
	const registered = controllerApp();
	if (registered) return verifyToken(registered.id, value);
	const expected = process.env.SELF_DEPLOY_TOKEN || '';
	return expected.length >= 32 && equal(expected, value);
}
function table() {
	const database = db();
	database.exec(`CREATE TABLE IF NOT EXISTS self_updates (id TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE, image TEXT NOT NULL, commit_sha TEXT NOT NULL, status TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL, target TEXT NOT NULL, previous_image TEXT);
 CREATE UNIQUE INDEX IF NOT EXISTS one_active_self_update ON self_updates((1)) WHERE status IN ('queued','deploying');`);
	return database;
}
export function getSelfUpdate(id: string) {
	return table().query<SelfUpdate, [string]>('SELECT * FROM self_updates WHERE id=?').get(id);
}
export function enqueueSelfUpdate(image: string, requestKey: string, commitSha: string) {
	if (!enabled() || !process.env.SELF_IMAGE_REPOSITORY || !process.env.POD_NAMESPACE)
		throw new SelfUpdateError('Self-updates are not configured.');
	if (!immutableImage(process.env.SELF_IMAGE_REPOSITORY, image))
		throw new SelfUpdateError(
			'Use the configured controller repository and an immutable sha256 digest.'
		);
	const existing = table()
		.query<SelfUpdate, [string]>('SELECT * FROM self_updates WHERE request_key=?')
		.get(requestKey);
	if (existing) {
		if (existing.image !== image || existing.commit_sha !== commitSha)
			throw new SelfUpdateError('This request key was already used for a different release.');
		return existing;
	}
	const target: Target = {
		namespace: process.env.POD_NAMESPACE,
		name: process.env.SELF_DEPLOYMENT_NAME || 'launchpad',
		container: process.env.SELF_CONTAINER_NAME || 'launchpad'
	};
	const id = randomBytes(12).toString('hex');
	try {
		table()
			.query('INSERT INTO self_updates VALUES (?,?,?,?,?,?,?,?,?)')
			.run(
				id,
				requestKey,
				image,
				commitSha,
				'queued',
				'Waiting for controller update',
				new Date().toISOString(),
				JSON.stringify(target),
				null
			);
	} catch {
		throw new SelfUpdateError('Another controller update is already in progress.');
	}
	return getSelfUpdate(id)!;
}
export function selfUpdatePatch(deployment: V1Deployment, job: SelfUpdate) {
	const target: Target = JSON.parse(job.target);
	const spec = deployment.spec;
	if ((spec?.replicas ?? 1) !== 1 || spec?.strategy?.type !== 'Recreate')
		throw new SelfUpdateError(
			'Self-updates require one controller replica and the Recreate strategy.'
		);
	const container = spec.template.spec?.containers.find((c) => c.name === target.container);
	if (!container) throw new SelfUpdateError('Configured controller container was not found.');
	const databasePath = resolve(process.env.DATABASE_PATH || './data/ci.sqlite');
	const persistent = container.volumeMounts?.some((m) => {
		const mount = resolve(m.mountPath);
		return (
			!m.readOnly &&
			!m.subPath &&
			!m.subPathExpr &&
			databasePath.startsWith(mount + '/') &&
			spec.template.spec?.volumes?.some((v) => v.name === m.name && v.persistentVolumeClaim)
		);
	});
	if (!persistent)
		throw new SelfUpdateError('Self-updates require the SQLite database on a persistent volume.');
	return {
		apiVersion: 'apps/v1',
		kind: 'Deployment',
		metadata: {
			name: target.name,
			namespace: target.namespace,
			resourceVersion: deployment.metadata?.resourceVersion
		},
		spec: {
			template: {
				metadata: { annotations: { 'launchpad/self-revision': job.id } },
				spec: { containers: [{ name: target.container, image: job.image }] }
			}
		}
	};
}
export function selfUpdateState(deployment: V1Deployment, job: SelfUpdate): SelfUpdate['status'] {
	if (deployment.spec?.template.metadata?.annotations?.['launchpad/self-revision'] !== job.id)
		return 'failed';
	const s = deployment.status;
	if (!s || (s.observedGeneration || 0) < (deployment.metadata?.generation || 1))
		return 'deploying';
	if (s.conditions?.some((c) => c.type === 'Progressing' && c.status === 'False')) return 'failed';
	return s.updatedReplicas === 1 && s.availableReplicas === 1 && s.replicas === 1
		? 'succeeded'
		: 'deploying';
}
const driver = {
	async apply(job: SelfUpdate) {
		const target: Target = JSON.parse(job.target);
		const api = clients();
		const deployment = await api.apps.readNamespacedDeployment({
			name: target.name,
			namespace: target.namespace
		});
		const patch = selfUpdatePatch(deployment, job);
		table()
			.query('UPDATE self_updates SET previous_image=COALESCE(previous_image,?) WHERE id=?')
			.run(
				deployment.spec!.template.spec!.containers.find((c) => c.name === target.container)!
					.image || '',
				job.id
			);
		await api.objects.patch(
			patch,
			undefined,
			undefined,
			'launchpad-self-update',
			undefined,
			PatchStrategy.StrategicMergePatch
		);
	},
	async inspect(job: SelfUpdate) {
		const target: Target = JSON.parse(job.target);
		return selfUpdateState(
			await clients().apps.readNamespacedDeployment({
				name: target.name,
				namespace: target.namespace
			}),
			job
		);
	}
};
export async function reconcileSelfUpdates(api: typeof driver = driver) {
	const jobs = table()
		.query<SelfUpdate, []>("SELECT * FROM self_updates WHERE status IN ('queued','deploying')")
		.all();
	const mark = (id: string, status: SelfUpdate['status'], message: string) =>
		table().query('UPDATE self_updates SET status=?,message=? WHERE id=?').run(status, message, id);
	for (const job of jobs) {
		try {
			if (job.status === 'queued') {
				await api.apply(job);
				mark(job.id, 'deploying', 'Controller is restarting');
			}
			const status = await api.inspect(job);
			if (Date.now() - Date.parse(job.created_at) > 600_000 && status === 'deploying')
				mark(job.id, 'failed', 'Controller rollout timed out');
			else
				mark(
					job.id,
					status,
					status === 'succeeded'
						? 'Controller update completed'
						: status === 'failed'
							? 'Controller rollout failed or was changed externally'
							: 'Waiting for the updated controller'
				);
		} catch (e) {
			if (e instanceof SelfUpdateError || Date.now() - Date.parse(job.created_at) > 600_000)
				mark(
					job.id,
					'failed',
					e instanceof SelfUpdateError
						? e.message
						: 'Controller update failed. Check Kubernetes connectivity and permissions.'
				);
			else mark(job.id, job.status, 'Retrying the controller update');
		}
	}
}

export function selfUpdateHistory() {
	return table()
		.query<SelfUpdate, []>('SELECT * FROM self_updates ORDER BY created_at DESC LIMIT 100')
		.all();
}
