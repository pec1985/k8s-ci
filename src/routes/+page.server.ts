import { listApps, history } from '#lib/server/db.js';
import { selfUpdateHistory } from '#lib/server/self-update.js';
export function load() {
	return {
		apps: listApps().map((app) => ({
			...app,
			latest: app.config.controller
				? selfUpdateHistory()[0] || history(app.id)[0] || null
				: history(app.id)[0] || null
		}))
	};
}
