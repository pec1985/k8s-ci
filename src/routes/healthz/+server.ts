import { json } from '@sveltejs/kit';
import { db } from '#lib/server/db.js';
export function GET() {
	db().query('SELECT 1').get();
	return json({ ok: true });
}
