import { db, hash, equal, token } from './db';
export function passwordConfigured() {
	return (process.env.ADMIN_PASSWORD || '').length >= 16;
}
export function validPassword(password: string) {
	return passwordConfigured() && equal(password, process.env.ADMIN_PASSWORD!);
}
export function sessionValid(value: string | undefined) {
	if (!value || !passwordConfigured()) return false;
	const row = db()
		.query<{ password_hash: string }, [string, number]>(
			'SELECT password_hash FROM sessions WHERE hash=? AND expires>?'
		)
		.get(hash(value), Date.now());
	return !!row && equal(row.password_hash, hash(process.env.ADMIN_PASSWORD!));
}
export function createSession() {
	const value = token();
	db().query('DELETE FROM sessions WHERE expires < ?').run(Date.now());
	db()
		.query('INSERT INTO sessions VALUES (?, ?, ?)')
		.run(hash(value), Date.now() + 86400_000, hash(process.env.ADMIN_PASSWORD!));
	return value;
}
export function deleteSession(value: string | undefined) {
	if (value) db().query('DELETE FROM sessions WHERE hash=?').run(hash(value));
}
const attempts = new Map<string, { count: number; reset: number }>();
export function rateLimited(key: string) {
	const now = Date.now();
	for (const [k, v] of attempts) if (v.reset < now) attempts.delete(k);
	const entry = attempts.get(key) || { count: 0, reset: now + 15 * 60_000 };
	entry.count++;
	attempts.set(key, entry);
	return entry.count > 15;
}
