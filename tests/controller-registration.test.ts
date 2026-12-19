import { test, expect } from 'bun:test';
process.env.DATABASE_PATH = ':memory:';
import { defaults } from '../src/lib/model';
import {
	db,
	getApp,
	history,
	registerController,
	updateApp,
	changeRepository,
	enqueue,
	rotateToken,
	verifyToken
} from '../src/lib/server/db';
import { verifySelfToken } from '../src/lib/server/self-update';

test('registered controller uses hashed token, blocks normal mutations, and rotates self authentication', () => {
	const secret = 'a'.repeat(43);
	const config = {
		...defaults,
		name: 'controller-test',
		namespace: 'controller-test',
		image: 'ghcr.io/example/controller',
		storageGi: 1
	};
	const image = config.image + '@sha256:' + 'b'.repeat(64);
	const old = process.env.SELF_DEPLOY_TOKEN;
	process.env.SELF_DEPLOY_TOKEN = 'legacy-token-'.repeat(4);
	let id = '';
	try {
		id = registerController(config, image, 'abc1234', secret);
		const app = getApp(id)!;
		expect(app.config.controller).toBe(true);
		expect(history(id)[0].status).toBe('succeeded');
		expect(verifySelfToken(secret)).toBe(true);
		expect(verifySelfToken(process.env.SELF_DEPLOY_TOKEN)).toBe(false);
		expect(() => updateApp(id, config)).toThrow('dedicated');
		expect(() => changeRepository(id, config.image, 'ghcr.io/renamed/app')).toThrow('dedicated');
		expect(() => enqueue(app, image)).toThrow('dedicated');
		expect(() => registerController(config, image, 'abc1234', secret)).toThrow(
			'already registered'
		);
		const next = rotateToken(id);
		expect(verifySelfToken(secret)).toBe(false);
		expect(verifySelfToken(next)).toBe(true);
		expect(verifyToken(id, next)).toBe(true);
		const row = db().query('SELECT token_hash FROM apps WHERE id=?').get(id) as {
			token_hash: string;
		};
		expect(row.token_hash).not.toBe(next);
	} finally {
		if (id) {
			db().query('DELETE FROM deployments WHERE app_id=?').run(id);
			db().query('DELETE FROM apps WHERE id=?').run(id);
		}
		if (old === undefined) delete process.env.SELF_DEPLOY_TOKEN;
		else process.env.SELF_DEPLOY_TOKEN = old;
	}
});
