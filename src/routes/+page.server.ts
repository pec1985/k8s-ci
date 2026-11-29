import { listApps, history } from '#lib/server/db.js';
export function load() {
	return { apps: listApps().map((app) => ({ ...app, latest: history(app.id)[0] || null })) };
}
