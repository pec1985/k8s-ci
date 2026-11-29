import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('legacy namespace and environment references are backfilled once across restarts', () => {
	const directory = mkdtempSync(join(tmpdir(), 'launchpad-migration-'));
	const modulePath = JSON.stringify(resolve('src/lib/server/db.ts'));
	const run = (code: string, namespace: string) =>
		Bun.spawnSync([process.execPath, '--eval', code], {
			env: {
				...process.env,
				DATABASE_PATH: join(directory, 'legacy.sqlite'),
				K8S_NAMESPACE: namespace
			},
			stdout: 'pipe',
			stderr: 'pipe'
		});
	try {
		const seeded = run(
			`import {db} from ${modulePath}; const d=db(); const config=JSON.stringify({name:'legacy',image:'ghcr.io/example/legacy'}); d.query('INSERT INTO apps VALUES (?,?,?,?,?,?,?)').run('legacy','legacy','',config,'hash','now','now'); d.query('INSERT INTO deployments VALUES (?,?,?,?,?,?,?,?,?,?)').run('revision','legacy','digest',config,'','succeeded','done','now','now',null);`,
			'legacy-ns'
		);
		expect(seeded.exitCode).toBe(0);
		const read = `import {getApp,getDeployment} from ${modulePath}; console.log(JSON.stringify([getApp('legacy').config,getDeployment('revision').config]));`;
		const migrated = run(read, 'legacy-ns');
		expect(migrated.exitCode).toBe(0);
		for (const config of JSON.parse(migrated.stdout.toString()))
			expect(config).toMatchObject({ namespace: 'legacy-ns', envSecret: '' });
		const restarted = run(read, 'new-default');
		expect(restarted.exitCode).toBe(0);
		for (const config of JSON.parse(restarted.stdout.toString()))
			expect(config.namespace).toBe('legacy-ns');
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});
