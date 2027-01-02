import { fail, redirect } from '@sveltejs/kit';
import { configSchema, deployableAppImage, immutableImage, validationMessage } from '#lib/model.js';
import {
	history,
	changeRepository,
	updateApp,
	rotateToken,
	enqueue,
	getDeployment,
	queueChange,
	workloadChange,
	workloadBusy,
	hasDeployments
} from '#lib/server/db.js';
import { tick } from '#lib/server/controller.js';
import { recoverReplacement } from '#lib/server/workload.js';
import { appPods, enabled } from '#lib/server/kubernetes.js';
import { requireApp, activeDeployment, mutationError } from '#lib/server/actions.js';
import type { Actions, PageServerLoad } from './$types';
import { deleteApp } from '#lib/server/delete-app.js';
import { saveRegistryCredentials, RegistryError } from '#lib/server/registry.js';
import { saveSlackWebhook, slackStatus, validWebhook } from '#lib/server/slack.js';
export const load: PageServerLoad = async ({ params, url }) => {
	const initial = requireApp(params.id);
	if (initial.config.controller) redirect(303, '/controller');
	let pods: Awaited<ReturnType<typeof appPods>> = [],
		clusterError = '';
	try {
		pods = await appPods(initial);
	} catch {
		clusterError = 'Unable to read pods. Check Kubernetes connectivity and permissions.';
	}
	const app = requireApp(params.id);
	const change = workloadChange(app.id);
	return {
		app,
		slack: await slackStatus(app),
		change: change && {
			id: change.id,
			kind: change.kind,
			replicas: change.replicas,
			status: change.status,
			message: change.message,
			locked: workloadBusy(app.id)
		},
		identityLocked: hasDeployments(app.id),
		history: history(app.id),
		pods,
		clusterError,
		created: url.searchParams.has('created'),
		origin: url.origin
	};
};
function changeWorkload(id: string, kind: 'scale' | 'detach', form: FormData) {
	if (!enabled()) return fail(503, { message: 'Connect Kubernetes before changing the workload.' });
	const count = form.get('replicas');
	try {
		queueChange(
			id,
			kind,
			typeof count === 'string' && /^\d+$/.test(count) ? Number(count) : NaN,
			form.get('confirmed') === 'yes'
		);
		void tick();
		return { workloadQueued: true };
	} catch (e) {
		return fail(409, { message: mutationError(e) });
	}
}
export const actions: Actions = {
	recover: async ({ params, request }) => {
		const app = requireApp(params.id);
		if (app.config.controller) redirect(303, '/controller');
		if (!enabled()) return fail(503, { message: 'Connect Kubernetes to verify the replacement.' });
		const form = await request.formData();
		if (form.get('confirmed') !== 'yes')
			return fail(400, { message: 'Confirm that you inspected the replacement Deployment.' });
		try {
			await recoverReplacement(app.id, String(form.get('changeId') || ''));
			return { success: 'Replacement verified. Workload changes are unlocked.' };
		} catch (error) {
			return fail(409, {
				message: error instanceof Error ? error.message : 'Verification failed.'
			});
		}
	},
	detach: async ({ params, request }) =>
		changeWorkload(params.id, 'detach', await request.formData()),
	scale: async ({ params, request }) =>
		changeWorkload(params.id, 'scale', await request.formData()),
	delete: async ({ params, request }) => {
		const form = await request.formData();
		try {
			await deleteApp(params.id, String(form.get('name') || ''), form.get('confirmed') === 'yes');
		} catch {
			return fail(409, {
				message:
					'Could not delete the app. Type its exact name and confirm deletion, wait for active rollouts, and check Kubernetes connectivity, ownership and delete permissions. If cleanup started, retry deletion to finish.'
			});
		}
		redirect(303, '/');
	},
	repository: async ({ params, request }) => {
		const form = await request.formData();
		const expected = form.get('currentRepository');
		const parsed = configSchema.shape.image.safeParse(form.get('repository'));
		if (!parsed.success || typeof expected !== 'string')
			return fail(400, {
				message: 'Enter a registry/repository path without a URL scheme, tag or digest.'
			});
		try {
			const { clearedPullSecret } = changeRepository(params.id, expected, parsed.data);
			return {
				success: clearedPullSecret
					? 'Repository saved. The previous registry secret was unlinked. Configure credentials if needed before deploying.'
					: 'Repository saved. Deploy an image from this repository to update the running app.'
			};
		} catch (e) {
			return fail(409, { message: mutationError(e) });
		}
	},
	slack: async ({ params, request }) => {
		const app = requireApp(params.id);
		if (!enabled()) return fail(503, { message: 'Connect Kubernetes to configure Slack.' });
		const form = await request.formData();
		if (form.get('namespace') !== app.config.namespace)
			return fail(409, { message: 'The namespace changed. Reload before configuring Slack.' });
		const input = form.get('webhook');
		const url =
			form.get('disable') === 'yes' ? null : typeof input === 'string' ? input.trim() : '';
		if (url !== null && !validWebhook(url))
			return fail(400, { message: 'Enter a valid Slack incoming webhook URL.' });
		try {
			await saveSlackWebhook(app, url);
		} catch {
			return fail(503, {
				message:
					'Could not update Slack notifications. Check Kubernetes connectivity and Secret permissions.'
			});
		}
		return { success: url ? 'Slack notifications enabled.' : 'Slack notifications disabled.' };
	},
	registry: async ({ params, request }) => {
		const app = requireApp(params.id);
		if (!enabled())
			return fail(503, { message: 'Connect Kubernetes before saving registry credentials.' });
		if (activeDeployment(app.id))
			return fail(409, {
				message: 'Wait for the current rollout before changing registry credentials.'
			});
		const form = await request.formData();
		let name: string;
		try {
			name = await saveRegistryCredentials(app, {
				username: form.get('username'),
				token: form.get('registryToken')
			});
		} catch (e) {
			return fail(400, {
				message:
					e instanceof RegistryError
						? e.message
						: 'Could not save registry credentials. Check your Kubernetes configuration.'
			});
		}
		// Read again after the network operation so concurrent configuration edits are preserved.
		const current = requireApp(app.id);
		if (
			activeDeployment(app.id) ||
			current.config.image !== app.config.image ||
			current.config.namespace !== app.config.namespace
		)
			return fail(409, {
				message: `Secret saved as ${name}, but configuration changed while saving. After the rollout finishes, select it in Image pull secret or save credentials again.`
			});
		try {
			updateApp(app.id, { ...current.config, pullSecret: name });
		} catch {
			return fail(409, {
				message: `Secret saved as ${name}. Select it in Image pull secret after resolving the configuration conflict.`
			});
		}
		return {
			success:
				'Registry credentials saved in Kubernetes and linked to this app. Deploy a version to use them. Package access will be checked when Kubernetes pulls the image.'
		};
	},
	save: async ({ params, request }) => {
		const app = requireApp(params.id);
		const values = Object.fromEntries(await request.formData());
		if (values.savedReplicas !== undefined && Number(values.savedReplicas) !== app.config.replicas)
			return fail(409, {
				message: 'The replica count changed. Reload before saving configuration.'
			});
		if (activeDeployment(app.id))
			return fail(409, { message: 'Wait for the current rollout before changing configuration.' });
		const parsed = configSchema.safeParse({ ...values, envSecret: app.config.envSecret });
		if (!parsed.success) return fail(400, { message: validationMessage(parsed.error), values });
		try {
			updateApp(app.id, parsed.data);
		} catch (e) {
			return fail(409, { message: mutationError(e), values });
		}
		return {
			success:
				parsed.data.namespace !== app.config.namespace
					? 'Namespace changed. Check registry credentials, environment variables and Slack notifications in the new namespace.'
					: 'Configuration saved. Deploy a version to apply these changes.'
		};
	},
	token: ({ params }) => ({
		secret: rotateToken(requireApp(params.id).id),
		success:
			'New token generated. Copy it now; it will not be shown again. The previous token is invalid.'
	}),
	deploy: async ({ params, request }) => {
		const app = requireApp(params.id);
		if (!enabled())
			return fail(503, {
				message: 'Kubernetes is disabled. Configure the controller before deploying.'
			});
		const form = await request.formData();
		const revision = form.has('revision') ? getDeployment(String(form.get('revision'))) : null;
		if (form.has('revision') && revision?.appId !== app.id)
			return fail(400, { message: 'Choose a deployment of this app.' });
		const reference = revision?.image ?? String(form.get('image') || '').trim();
		const image = reference === ':latest' ? app.config.image + reference : reference;
		if (!deployableAppImage(app.config.image, image))
			return fail(400, {
				message: 'Use :latest or the configured repository with a sha256 digest.'
			});
		try {
			enqueue(app, image, revision?.commitSha);
		} catch (e) {
			return fail(409, { message: mutationError(e) });
		}
		return { success: 'Deployment queued. Progress will update automatically.' };
	},
	rollback: async ({ params, request }) => {
		const app = requireApp(params.id);
		if (!enabled()) return fail(503, { message: 'Kubernetes is disabled.' });
		const previous = getDeployment(String((await request.formData()).get('revision')));
		if (!previous || previous.appId !== app.id || previous.status !== 'succeeded')
			return fail(400, { message: 'Choose a successful revision of this app.' });
		if (!immutableImage(app.config.image, previous.image))
			return fail(400, {
				message: 'Rollback requires a digest from the current image repository.'
			});
		if (previous.config.storageGi !== app.config.storageGi)
			return fail(409, { message: 'Rollback cannot change disk attachment.' });
		try {
			enqueue(app, previous.image, previous.commitSha, previous);
		} catch (e) {
			return fail(409, { message: mutationError(e) });
		}
		return { success: 'Rollback queued. The selected image and configuration will be restored.' };
	}
};
