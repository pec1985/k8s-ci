import type { Database } from 'bun:sqlite';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
	configSchema,
	deployableAppImage,
	immutableImage,
	type AppConfig,
	type AppRecord,
	type Deployment
} from '../model';

export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const token = () => randomBytes(32).toString('base64url');
export function equal(a: string, b: string) {
	return timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));
}
let database: Database;
export function db() {
	if (database) return database;
	const path = process.env.DATABASE_PATH || './data/ci.sqlite';
	if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
	const { Database: SQLite } = require('bun:sqlite') as typeof import('bun:sqlite');
	database = new SQLite(path, { create: true });
	database.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS apps (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, domain TEXT NOT NULL, config TEXT NOT NULL, token_hash TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
 CREATE UNIQUE INDEX IF NOT EXISTS unique_domain ON apps(domain) WHERE domain != '';
 CREATE TABLE IF NOT EXISTS deployments (id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id), image TEXT NOT NULL, config TEXT NOT NULL, commit_sha TEXT NOT NULL, status TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL, finished_at TEXT, rollback_of TEXT);
 CREATE UNIQUE INDEX IF NOT EXISTS one_active_deployment ON deployments(app_id) WHERE status IN ('queued','deploying');
 CREATE TABLE IF NOT EXISTS app_deletions (app_id TEXT PRIMARY KEY REFERENCES apps(id));
 CREATE TABLE IF NOT EXISTS workload_changes (
   app_id TEXT PRIMARY KEY REFERENCES apps(id) ON DELETE CASCADE,
   id TEXT NOT NULL, kind TEXT NOT NULL, replicas INTEGER NOT NULL,
   status TEXT NOT NULL, message TEXT NOT NULL, started INTEGER NOT NULL, baseline TEXT
 );
 CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL, password_hash TEXT NOT NULL);`);
	// One-time migration: existing apps and snapshots must keep their Kubernetes
	// identity, including PVC references. New records use the UI name by default.
	database.exec(`CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY);`);
	database.transaction(() => {
		if (database.query("SELECT name FROM migrations WHERE name='ui-resource-names'").get()) return;
		for (const table of ['apps', 'deployments'])
			database.exec(
				`UPDATE ${table} SET config=json_set(config, '$.legacyResourceName', json('true'))`
			);
		database.exec("INSERT INTO migrations VALUES ('ui-resource-names')");
	})();
	// Backfill configs written before namespace pinning. Persist once, never derive on reads.
	const managedNamespace = process.env.K8S_NAMESPACE || 'launchpad-apps';
	database.transaction(() => {
		for (const table of ['apps', 'deployments']) {
			for (const [key, value] of [
				['storageGi', 0],
				['mountPath', '/data'],
				['storageClass', ''],
				['workerCommand', '']
			] as const)
				database
					.query(
						`UPDATE ${table} SET config=json_set(config, ?, ?) WHERE json_extract(config, ?) IS NULL`
					)
					.run(`$.${key}`, value, `$.${key}`);
			database
				.query(
					`UPDATE ${table} SET config=json_set(config, '$.namespace', ?) WHERE json_extract(config, '$.namespace') IS NULL`
				)
				.run(managedNamespace);
			database
				.query(
					`UPDATE ${table} SET config=json_set(config, '$.envSecret', '') WHERE json_extract(config, '$.envSecret') IS NULL`
				)
				.run();
		}
	})();
	return database;
}
type AppRow = {
	id: string;
	config: string;
	created_at: string;
	updated_at: string;
	token_hash: string;
};
type DeployRow = {
	id: string;
	app_id: string;
	image: string;
	config: string;
	commit_sha: string;
	status: Deployment['status'];
	message: string;
	created_at: string;
	finished_at: string | null;
	rollback_of: string | null;
};
function appRow(r: AppRow): AppRecord {
	return {
		id: r.id,
		...(db().query('SELECT app_id FROM app_deletions WHERE app_id=?').get(r.id)
			? { deleting: true as const }
			: {}),
		config: JSON.parse(r.config),
		createdAt: r.created_at,
		updatedAt: r.updated_at
	};
}
function deploymentRow(r: DeployRow): Deployment {
	return {
		id: r.id,
		appId: r.app_id,
		image: r.image,
		config: JSON.parse(r.config),
		commitSha: r.commit_sha,
		status: r.status,
		message: r.message,
		createdAt: r.created_at,
		finishedAt: r.finished_at,
		rollbackOf: r.rollback_of
	};
}
export function listApps() {
	return db().query<AppRow, []>('SELECT * FROM apps ORDER BY name').all().map(appRow);
}
export function getApp(id: string) {
	const r = db().query<AppRow, [string]>('SELECT * FROM apps WHERE id=?').get(id);
	return r ? appRow(r) : null;
}
function assertAvailable(config: AppConfig, id = '') {
	for (const app of listApps()) {
		if (
			app.id !== id &&
			(app.config.name === config.name || (config.domain && app.config.domain === config.domain))
		)
			throw new Error('UNIQUE app name or domain');
	}
	for (const revision of pending()) {
		if (
			revision.appId !== id &&
			(revision.config.name === config.name ||
				(config.domain && revision.config.domain === config.domain))
		)
			throw new Error('UNIQUE name or domain reserved by rollout');
	}
}
export class ImmutableAppError extends Error {}
export type WorkloadChange = {
	app_id: string;
	id: string;
	kind: 'detach' | 'scale';
	replicas: number;
	status: Deployment['status'];
	message: string;
	started: number;
	baseline: string | null;
};
export function workloadChange(id: string) {
	return db()
		.query<WorkloadChange, [string]>('SELECT * FROM workload_changes WHERE app_id=?')
		.get(id);
}
export function workloadBusy(id: string) {
	const change = workloadChange(id);
	return (
		!!change &&
		(change.status === 'queued' ||
			change.status === 'deploying' ||
			(change.status === 'failed' && !!change.baseline))
	);
}
export function appBusy(id: string) {
	return (
		workloadBusy(id) ||
		!!db()
			.query("SELECT id FROM deployments WHERE app_id=? AND status IN ('queued','deploying')")
			.get(id)
	);
}
export function queueChange(
	appId: string,
	kind: 'detach' | 'scale',
	replicas: number,
	confirmed = false
) {
	return db()
		.transaction(() => {
			const app = getApp(appId);
			if (!app || app.deleting || app.config.controller || !hasDeployments(appId))
				throw new ImmutableAppError('Choose an existing ordinary app with a deployment.');
			if (kind === 'detach') {
				if (!confirmed)
					throw new ImmutableAppError(
						'Confirm that the app will lose access to its mounted files.'
					);
				if (!app.config.storageGi || app.config.replicas !== 1)
					throw new ImmutableAppError('Detaching requires an attached disk and one replica.');
				replicas = 1;
			} else {
				if (!Number.isInteger(replicas) || replicas < 1 || replicas > 50)
					throw new ImmutableAppError('Enter a whole number from 1 to 50.');
				if (app.config.storageGi) throw new ImmutableAppError('Detach the disk before scaling.');
			}
			const previous = workloadChange(appId);
			if (
				previous &&
				workloadBusy(appId) &&
				previous.kind === kind &&
				previous.replicas === replicas
			) {
				if (previous.status === 'failed')
					db()
						.query(
							"UPDATE workload_changes SET status='queued', message='Checking live Deployment', started=? WHERE id=?"
						)
						.run(Date.now(), previous.id);
				return previous.id;
			}
			if (appBusy(appId))
				throw new ImmutableAppError('Finish the current rollout or workload change first.');
			const id = randomBytes(12).toString('hex');
			db()
				.query(
					"INSERT OR REPLACE INTO workload_changes VALUES (?,?,?,?, 'queued', 'Checking live Deployment', ?, NULL)"
				)
				.run(appId, id, kind, replicas, Date.now());
			return id;
		})
		.immediate();
}

// Commit the verified result and release the rollout lock together. Keep the
// current saved settings separate from the configuration of the live revision.
export function finishChange(
	change: WorkloadChange,
	live: { image: string; revision: string } | null
) {
	return db()
		.transaction(() => {
			const current = workloadChange(change.app_id);
			const recovering = change.status === 'failed';
			if (
				current?.id !== change.id ||
				current.started !== change.started ||
				current.status !== (recovering ? 'failed' : 'deploying') ||
				(recovering && current.baseline !== change.baseline)
			)
				return false;
			// A verified replacement can still have the original settings.
			if (!live) {
				if (!recovering) return false;
				db()
					.query('UPDATE workload_changes SET message=?, baseline=NULL WHERE id=?')
					.run('Replacement verified. The saved settings are in effect.', change.id);
				return true;
			}
			const app = getApp(change.app_id)!;
			const config = { ...app.config, replicas: change.replicas };
			const now = new Date().toISOString();
			let message = `All ${change.replicas} replicas are available.`;
			if (change.kind === 'detach') {
				const source = getDeployment(live.revision)!;
				config.storageGi = 0;
				message = 'Disk detached. The PVC and its data are retained.';
				db()
					.query("INSERT INTO deployments VALUES (?,?,?,?,?,'succeeded',?,?,?,NULL)")
					.run(
						change.id,
						app.id,
						live.image,
						JSON.stringify({ ...source.config, storageGi: 0 }),
						'',
						message,
						now,
						now
					);
			}
			db()
				.query('UPDATE apps SET config=?, updated_at=? WHERE id=?')
				.run(JSON.stringify(config), now, app.id);
			db()
				.query(
					"UPDATE workload_changes SET status='succeeded', message=?, baseline=NULL WHERE id=?"
				)
				.run(message, change.id);
			return true;
		})
		.immediate();
}
export function hasDeployments(id: string) {
	return !!db()
		.query<{ id: string }, [string]>('SELECT id FROM deployments WHERE app_id=? LIMIT 1')
		.get(id);
}
export function controllerApp() {
	return listApps().find((app) => app.config.controller === true);
}
function assertIdentity(id: string, config: AppConfig) {
	const current = getApp(id);
	if (!current) throw new Error('App not found');
	if (current.deleting)
		throw new ImmutableAppError('App deletion is in progress. Retry deletion to finish.');
	if (current.config.controller)
		throw new ImmutableAppError('Use the dedicated controller self-update endpoint.');
	if (workloadBusy(id)) throw new ImmutableAppError('Finish the disk or replica change first.');
	if (config.storageGi > 0 && config.replicas !== 1)
		throw new ImmutableAppError('Apps with persistent storage require one replica.');
	if (
		hasDeployments(id) &&
		(config.storageGi !== current.config.storageGi ||
			config.mountPath !== current.config.mountPath ||
			config.storageClass !== current.config.storageClass)
	)
		throw new ImmutableAppError(
			'Persistent storage settings are locked after the first deployment.'
		);
	if (hasDeployments(id) && config.namespace !== current.config.namespace)
		throw new ImmutableAppError(
			'Namespace cannot be changed after the first deployment is queued.'
		);
	if (
		hasDeployments(id) &&
		(config.name !== current.config.name || config.image !== current.config.image)
	)
		throw new ImmutableAppError(
			'App name is locked after the first deployment. Change the image repository in Deployments.'
		);
}
export function createApp(config: AppConfig) {
	if (config.controller) throw new Error('Register the controller through the bootstrap script.');
	// Resource naming is internal and cannot be selected by callers.
	const { legacyResourceName: _legacy, ...newConfig } = config;
	config = newConfig;
	assertAvailable(config);
	const id = randomBytes(10).toString('hex'),
		secret = token(),
		now = new Date().toISOString();
	db()
		.query('INSERT INTO apps VALUES (?, ?, ?, ?, ?, ?, ?)')
		.run(id, config.name, config.domain, JSON.stringify(config), hash(secret), now, now);
	return { id, secret };
}
export function updateApp(id: string, config: AppConfig) {
	assertIdentity(id, config);
	const { legacyResourceName: _legacy, ...editable } = config;
	config = getApp(id)!.config.legacyResourceName
		? { ...editable, legacyResourceName: true }
		: editable;
	if (getApp(id)?.config.namespace !== config.namespace)
		config = { ...config, pullSecret: '', envSecret: '' };
	assertAvailable(config, id);
	db()
		.query('UPDATE apps SET name=?, domain=?, config=?, updated_at=? WHERE id=?')
		.run(config.name, config.domain, JSON.stringify(config), new Date().toISOString(), id);
}
// Keep ordinary configuration saves and historical snapshots subject to assertIdentity.
export function changeRepository(id: string, expected: string, repository: string) {
	const image = configSchema.shape.image.parse(repository);
	return db()
		.transaction(() => {
			const app = getApp(id);
			if (!app) throw new ImmutableAppError('App not found.');
			assertIdentity(id, app.config);
			if (app.config.image !== expected)
				throw new ImmutableAppError('The repository changed. Reload and try again.');
			if (appBusy(id))
				throw new ImmutableAppError('Wait for the current rollout before changing the repository.');
			const registryChanged = image.split('/')[0] !== expected.split('/')[0];
			const config = {
				...app.config,
				image,
				pullSecret: registryChanged ? '' : app.config.pullSecret
			};
			db()
				.query('UPDATE apps SET config=?, updated_at=? WHERE id=?')
				.run(JSON.stringify(config), new Date().toISOString(), id);
			return { clearedPullSecret: registryChanged && !!app.config.pullSecret };
		})
		.immediate();
}

export function rotateToken(id: string) {
	if (getApp(id)?.deleting) throw new ImmutableAppError('App deletion is in progress.');
	const secret = token();
	db().query('UPDATE apps SET token_hash=? WHERE id=?').run(hash(secret), id);
	return secret;
}
export function verifyToken(id: string, secret: string) {
	const row = db()
		.query<{ token_hash: string }, [string]>('SELECT token_hash FROM apps WHERE id=?')
		.get(id);
	return !!row && !getApp(id)?.deleting && equal(row.token_hash, hash(secret));
}
export function history(id: string) {
	return db()
		.query<DeployRow, [string]>(
			'SELECT * FROM deployments WHERE app_id=? ORDER BY created_at DESC, rowid DESC LIMIT 100'
		)
		.all(id)
		.map(deploymentRow);
}
export function getDeployment(id: string) {
	const r = db().query<DeployRow, [string]>('SELECT * FROM deployments WHERE id=?').get(id);
	return r ? deploymentRow(r) : null;
}
export function pending() {
	return db()
		.query<DeployRow, []>(
			"SELECT * FROM deployments WHERE status IN ('queued','deploying') ORDER BY created_at"
		)
		.all()
		.map(deploymentRow);
}
export function enqueue(app: AppRecord, image: string, commitSha = '', rollback?: Deployment) {
	return db()
		.transaction(() => {
			const current = getApp(app.id);
			if (!current || !isDeepStrictEqual(current.config, app.config))
				throw new ImmutableAppError('App configuration changed. Reload and try again.');
			if (rollback) {
				const stored = getDeployment(rollback.id);
				if (
					!stored ||
					stored.appId !== app.id ||
					stored.status !== 'succeeded' ||
					image !== stored.image
				)
					throw new ImmutableAppError('Choose a successful digest revision of this app.');
				rollback = stored;
			}
			assertIdentity(app.id, rollback?.config || app.config);
			if (rollback && !immutableImage(current.config.image, image))
				throw new ImmutableAppError('Rollback requires a digest from the current repository.');
			assertAvailable(rollback?.config || app.config, app.id);
			const id = randomBytes(12).toString('hex');
			db()
				.query('INSERT INTO deployments VALUES (?,?,?,?,?,?,?,?,?,?)')
				.run(
					id,
					app.id,
					image,
					JSON.stringify(rollback?.config || app.config),
					commitSha,
					'queued',
					'Waiting for controller',
					new Date().toISOString(),
					null,
					rollback?.id || null
				);
			return getDeployment(id)!;
		})
		.immediate();
}
export function markDeployment(id: string, status: Deployment['status'], message: string) {
	return (
		db()
			.query(
				"UPDATE deployments SET status=?, message=?, finished_at=? WHERE id=? AND status IN ('queued','deploying')"
			)
			.run(
				status,
				message,
				['failed', 'succeeded'].includes(status) ? new Date().toISOString() : null,
				id
			).changes === 1
	);
}

export function saveEnvironmentAndRedeploy(app: AppRecord, envSecret: string) {
	return db().transaction(() => {
		const current = getApp(app.id);
		if (!current || !isDeepStrictEqual(current.config, app.config))
			throw new ImmutableAppError('App configuration changed. Reload and try again.');
		if (appBusy(app.id)) throw new ImmutableAppError('Wait for the current rollout before saving.');
		const previous = db()
			.query<DeployRow, [string, string]>(
				`SELECT * FROM deployments WHERE app_id=? AND json_extract(config, '$.image')=?
				 ORDER BY (status='succeeded') DESC, created_at DESC, rowid DESC LIMIT 1`
			)
			.get(app.id, current.config.image);
		const config = { ...current.config, envSecret };
		updateApp(app.id, config);
		if (!previous) return null;
		if (!deployableAppImage(config.image, previous.image))
			throw new ImmutableAppError(
				'The previous deployment must use a supported image from this repository.'
			);
		return enqueue({ ...current, config }, previous.image, previous.commit_sha);
	})();
}

// Explicit bootstrap registration; never called by the public create-app form.
export function registerController(
	config: AppConfig,
	image: string,
	commitSha: string,
	secret: string
) {
	const parsed = configSchema.parse(config);
	if (
		!immutableImage(parsed.image, image) ||
		!/^[a-f0-9]{7,40}$/.test(commitSha) ||
		!/^[A-Za-z0-9_-]{43}$/.test(secret)
	)
		throw new Error('Provide an immutable image, commit SHA, and a 32-byte base64url token.');
	if (parsed.replicas !== 1 || parsed.storageGi < 1)
		throw new Error('Controller requires one replica and persistent storage.');
	return db().transaction(() => {
		if (controllerApp()) throw new Error('Controller is already registered.');
		assertAvailable(parsed);
		const id = randomBytes(10).toString('hex'),
			now = new Date().toISOString();
		const snapshot = JSON.stringify({ ...parsed, controller: true });
		db()
			.query('INSERT INTO apps VALUES (?,?,?,?,?,?,?)')
			.run(id, parsed.name, parsed.domain, snapshot, hash(secret), now, now);
		db()
			.query('INSERT INTO deployments VALUES (?,?,?,?,?,?,?,?,?,?)')
			.run(
				randomBytes(12).toString('hex'),
				id,
				image,
				snapshot,
				commitSha,
				'succeeded',
				'Registered existing controller deployment; no Kubernetes resources recreated.',
				now,
				now,
				null
			);
		return id;
	})();
}

// Reserve identity durably before any Kubernetes I/O; failed cleanups can be retried.
export function beginAppDeletion(id: string, name: string, confirmed: boolean) {
	return db()
		.transaction(() => {
			const app = getApp(id);
			if (!app) throw new ImmutableAppError('App not found.');
			if (app.config.controller)
				throw new ImmutableAppError('The controller cannot be deleted here.');
			if (name !== app.config.name || !confirmed)
				throw new ImmutableAppError('Type the exact app name and confirm deletion.');
			if (appBusy(id))
				throw new ImmutableAppError('Wait for the current rollout before deleting this app.');
			db().query('INSERT OR IGNORE INTO app_deletions VALUES (?)').run(id);
			return getApp(id)!;
		})
		.immediate();
}
export function finishAppDeletion(id: string) {
	db().transaction(() => {
		if (!getApp(id)?.deleting) throw new ImmutableAppError('Deletion has not been confirmed.');
		db().query('DELETE FROM deployments WHERE app_id=?').run(id);
		db().query('DELETE FROM app_deletions WHERE app_id=?').run(id);
		db().query('DELETE FROM apps WHERE id=?').run(id);
	})();
}
