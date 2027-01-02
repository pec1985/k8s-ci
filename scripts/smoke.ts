// Isolated HTTP integration check. Requires `bun run build`; never connects to Kubernetes.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { Database } from 'bun:sqlite';
const directory = mkdtempSync(join(tmpdir(), 'launchpad-smoke-'));
const password = randomBytes(24).toString('hex');
const selfToken = randomBytes(32).toString('hex');
const port = '15174';
const origin = `http://127.0.0.1:${port}`;
const child = Bun.spawn(['bun', './build/index.js'], {
	env: {
		...process.env,
		NODE_ENV: 'production',
		HOST: '127.0.0.1',
		PORT: port,
		ORIGIN: origin,
		ADMIN_PASSWORD: password,
		SELF_DEPLOY_TOKEN: selfToken,
		DATABASE_PATH: join(directory, 'smoke.sqlite'),
		KUBERNETES_ENABLED: 'false',
		DEV_AUTH_BYPASS: 'true'
	},
	stdout: 'ignore',
	stderr: 'pipe'
});
let cookie = '';
const get = (path: string) => fetch(origin + path, { redirect: 'manual', headers: { cookie } });
const post = (path: string, body: Record<string, string>, extra: Record<string, string> = {}) =>
	fetch(origin + path, {
		method: 'POST',
		redirect: 'manual',
		headers: { origin, cookie, accept: 'text/html', ...extra },
		body: new URLSearchParams(body)
	});
try {
	let ready = false;
	for (let i = 0; i < 50; i++) {
		try {
			const r = await get('/healthz');
			if (r.ok) {
				ready = true;
				break;
			}
		} catch {}
		await Bun.sleep(100);
	}
	assert(ready, 'production server must start');
	assert.equal((await get('/')).status, 303, 'production must ignore development auth bypass');
	assert.equal((await get('/api/apps/123/logs?pod=anything')).status, 401);
	assert.equal((await get('/api/apps/123/environment')).status, 401);
	assert.equal(
		(
			await fetch(origin + '/api/self/deploy', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' }
			})
		).status,
		401
	);
	const disabledSelf = await fetch(origin + '/api/self/deploy', {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${selfToken}`,
			'Idempotency-Key': 'smoke',
			'Content-Type': 'application/json'
		},
		body: JSON.stringify({
			image: 'ghcr.io/example/app@sha256:' + 'a'.repeat(64),
			commitSha: 'abc1234'
		})
	});
	assert.equal(disabledSelf.status, 409, 'self-updates remain disabled without Kubernetes');
	assert.equal((await post('/login', { password: 'wrong' })).status, 400);
	const login = await post('/login', { password });
	assert.equal(login.status, 303);
	cookie = login.headers
		.getSetCookie()
		.map((v) => v.split(';')[0])
		.join('; ');
	assert(cookie);
	assert.equal((await get('/')).status, 200);
	const fields = {
		name: 'smoke-app',
		namespace: 'launchpad-apps',
		image: 'ghcr.io/example/smoke',
		domain: '',
		port: '3000',
		replicas: '1',
		cpuRequest: '100',
		cpuLimit: '500',
		memoryRequest: '128',
		memoryLimit: '512',
		pullSecret: '',
		healthPath: '',
		workerCommand: 'bun\nscripts/jobs.ts'
	};
	assert.equal(
		(await post('/apps/new', fields, { origin: 'https://untrusted.example' })).status,
		403
	);
	const traffic = {
		domain: 'api.example.com',
		maxBodySizeMiB: '128',
		proxyReadTimeoutSeconds: '240',
		responseBuffering: 'off',
		requestsPerSecondPerIp: '10'
	};
	assert.equal(
		(await post('/apps/new', { ...fields, ...traffic, maxBodySizeMiB: '0' })).status,
		400
	);
	const created = await post('/apps/new', { ...fields, ...traffic });
	assert.equal(created.status, 303);
	const path = created.headers.get('location')!.split('?')[0];
	assert.match(path, /^\/apps\/[a-f0-9]+$/);
	const id = path.split('/').at(-1)!;
	const testDatabase = new Database(join(directory, 'smoke.sqlite'));
	const readConfig = () =>
		testDatabase.query<{ config: string }, [string]>('SELECT config FROM apps WHERE id=?').get(id)!
			.config;
	const initial = JSON.parse(readConfig());
	assert.equal(initial.maxBodySizeMiB, 128);
	assert.equal(initial.responseBuffering, 'off');
	assert.equal(initial.requestsPerSecondPerIp, 10);
	assert.equal((await get(path)).status, 200);
	assert.equal((await post('/apps/new', fields)).status, 409);
	const webhook = 'https://hooks.slack.com/services/TTEST/BTEST/dummy';
	const slack = await post(path + '?/slack', { namespace: fields.namespace, webhook });
	assert.equal(slack.status, 503, 'local mode must not write Slack secrets');
	assert(!(await slack.text()).includes(webhook), 'Slack webhook must never be echoed');
	const dummyRegistryToken = 'ghp_' + 'smoketest'.repeat(5);
	const registry = await post(path + '?/registry', {
		username: 'octocat',
		registryToken: dummyRegistryToken
	});
	assert.equal(registry.status, 503, 'local mode must not write registry secrets');
	assert(
		!(await registry.text()).includes(dummyRegistryToken),
		'registry tokens must never be echoed'
	);
	assert.equal((await post(path + '?/save', { ...fields, cpuLimit: '50' })).status, 400);
	assert.equal(
		(await post(path + '?/save', { ...fields, ...traffic, requestBuffering: 'invalid' })).status,
		400
	);
	assert.deepEqual(
		JSON.parse(readConfig()),
		initial,
		'invalid changes must not affect stored settings'
	);
	assert.equal(
		(await post(path + '?/save', { ...fields, ...traffic, cpuLimit: '750', maxBodySizeMiB: '64' }))
			.status,
		200
	);
	const environmentResponse = await get(`/api/apps/${id}/environment`);
	assert.equal(environmentResponse.status, 200);
	assert.deepEqual((await environmentResponse.json()).variables, []);
	assert.equal((await post(`/api/apps/${id}/environment`, {})).status, 503);
	// Seed only a failed history record in this test's temporary database; never contact Kubernetes.
	const stored = readConfig();
	assert.equal(JSON.parse(stored).workerCommand, fields.workerCommand);
	assert.equal(JSON.parse(stored).maxBodySizeMiB, 64);
	testDatabase
		.query('INSERT INTO deployments VALUES (?,?,?,?,?,?,?,?,?,?)')
		.run(
			'smoke-revision',
			id,
			fields.image + '@sha256:' + 'a'.repeat(64),
			stored,
			'',
			'failed',
			'Test-only failed deployment',
			new Date().toISOString(),
			new Date().toISOString(),
			null
		);
	for (const changed of [
		{ name: 'renamed' },
		{ image: 'ghcr.io/example/other' },
		{ namespace: 'other' }
	])
		assert.equal((await post(path + '?/save', { ...fields, ...changed })).status, 409);
	assert.equal((await post(path + '?/scale', { replicas: '2' })).status, 503);
	assert.equal((await post(path + '?/detach', { confirmed: 'yes' })).status, 503);
	assert.equal(
		(await post(path + '?/scale', { replicas: '2' }, { origin: 'https://untrusted.example' }))
			.status,
		403
	);
	assert.match(await (await get(path)).text(), /Scale replicas/);
	assert.equal(
		(
			await post(path + '?/save', {
				...fields,
				...traffic,
				replicas: '2',
				cpuLimit: '1000',
				maxBodySizeMiB: '',
				responseBuffering: ''
			})
		).status,
		200
	);
	const edited = JSON.parse(readConfig());
	assert.equal((await post(path + '?/save', { ...fields, savedReplicas: '1' })).status, 409);
	assert.equal(edited.maxBodySizeMiB, undefined);
	assert.equal(edited.responseBuffering, undefined);
	assert.equal(edited.proxyReadTimeoutSeconds, 240);
	const change = { currentRepository: fields.image, repository: 'ghcr.io/renamed/smoke' };
	assert.equal(
		(await post(path + '?/repository', { ...change, repository: 'https://invalid' })).status,
		400
	);
	assert.equal(
		(await post(path + '?/repository', change, { origin: 'https://untrusted.example' })).status,
		403
	);
	assert.equal((await post(path + '?/repository', { ...change, name: 'ignored' })).status, 200);
	assert.deepEqual(JSON.parse(readConfig()), { ...edited, image: change.repository });
	assert.equal((await post(path + '?/repository', change)).status, 409);
	testDatabase.close();
	const tokenResponse = await post(
		path + '?/token',
		{},
		{ accept: 'application/json', 'x-sveltekit-action': 'true' }
	);
	const payload = await tokenResponse.json();
	const secret = (JSON.parse(payload.data) as unknown[]).find(
		(v) => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v)
	) as string;
	assert(secret, 'token must be returned once');
	const deploy = (bearer: string) =>
		fetch(`${origin}/api/apps/${id}/deploy`, {
			method: 'POST',
			headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({ image: fields.image + '@sha256:' + 'a'.repeat(64) })
		});
	assert.equal((await deploy('invalid')).status, 401);
	assert.equal(
		(await deploy(secret)).status,
		503,
		'authenticated request must remain disabled in local mode'
	);
	await post(path + '?/token', {});
	assert.equal((await deploy(secret)).status, 401, 'rotated tokens must stop working');
	const draftResponse = await post('/apps/new', { ...fields, name: 'delete-draft' });
	assert.equal(draftResponse.status, 303);
	const draftPath = new URL(draftResponse.headers.get('location')!, origin).pathname;
	assert.equal(
		(await post(draftPath + '?/delete', { name: 'wrong', confirmed: 'yes' })).status,
		409
	);
	assert.equal((await post(draftPath + '?/delete', { name: 'delete-draft' })).status, 409);
	assert.equal(
		(
			await post(
				draftPath + '?/delete',
				{ name: 'delete-draft', confirmed: 'yes' },
				{ origin: 'https://untrusted.example' }
			)
		).status,
		403
	);
	assert.equal((await get(draftPath)).status, 200);
	assert.equal(
		(await post(draftPath + '?/delete', { name: 'delete-draft', confirmed: 'yes' })).status,
		303
	);
	assert.equal((await get(draftPath)).status, 404);
	assert.equal(
		(await post(path + '?/delete', { name: fields.name, confirmed: 'yes' })).status,
		409,
		'deployed apps require cluster access'
	);
	assert.equal((await post('/logout', {})).status, 303);
	assert.equal((await get('/')).status, 303, 'logout invalidates the session');
	console.log(
		'HTTP smoke checks passed: production auth, CSRF, app CRUD, validation, token rotation, deployment guard, logout.'
	);
} finally {
	child.kill();
	await child.exited;
	rmSync(directory, { recursive: true, force: true });
}
