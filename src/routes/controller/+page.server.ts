import { error } from '@sveltejs/kit';
import { controllerApp, history, rotateToken } from '#lib/server/db.js';
import { selfUpdateHistory } from '#lib/server/self-update.js';
import { appPods, clients, enabled } from '#lib/server/kubernetes.js';
import type { PageServerLoad, Actions } from './$types';
export const load: PageServerLoad = async ({ url }) => {
	const app = controllerApp();
	if (!app) error(404, 'Controller has not been registered.');
	let pods: Awaited<ReturnType<typeof appPods>> = [],
		image = '',
		ready = false,
		clusterError = '';
	try {
		if (enabled()) {
			const deployment = await clients().apps.readNamespacedDeployment({
				namespace: app.config.namespace,
				name: process.env.SELF_DEPLOYMENT_NAME || 'launchpad'
			});
			image =
				deployment.spec?.template.spec?.containers.find(
					(c) => c.name === (process.env.SELF_CONTAINER_NAME || 'launchpad')
				)?.image || '';
			ready = deployment.status?.availableReplicas === 1;
			pods = await appPods(app);
		}
	} catch {
		clusterError = 'Unable to read controller status or pods. Check Kubernetes permissions.';
	}
	return {
		app,
		pods,
		image,
		ready,
		clusterError,
		updates: selfUpdateHistory(),
		bootstrap: history(app.id),
		endpoint: `${url.origin}/api/self/deploy`
	};
};
export const actions: Actions = {
	token: () => {
		const app = controllerApp();
		if (!app) error(404, 'Controller has not been registered.');
		return { secret: rotateToken(app.id) };
	}
};
