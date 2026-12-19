import { error, json } from '@sveltejs/kit';
import { requireApp, activeDeployment } from '#lib/server/actions.js';
import { ImmutableAppError, saveEnvironmentAndRedeploy } from '#lib/server/db.js';
import { enabled } from '#lib/server/kubernetes.js';
import {
	readEnvironment,
	writeEnvironment,
	EnvironmentError,
	environmentSchema
} from '#lib/server/environment.js';
import type { RequestHandler } from './$types';
export const GET: RequestHandler = async ({ params }) => {
	const app = requireApp(params.id);
	if (!enabled()) return json({ variables: [], version: app.config.envSecret, connected: false });
	try {
		return json({
			variables: await readEnvironment(app),
			version: app.config.envSecret,
			connected: true
		});
	} catch (e) {
		error(502, e instanceof EnvironmentError ? e.message : 'Could not load environment variables.');
	}
};
export const POST: RequestHandler = async ({ params, request }) => {
	const app = requireApp(params.id);
	if (!enabled()) error(503, 'Connect Kubernetes before saving environment variables.');
	if (activeDeployment(app.id))
		error(409, 'Wait for the current rollout before changing environment variables.');
	const text = await request.text();
	if (Buffer.byteLength(text) > 70000) error(413, 'Environment variables must fit within 64 KiB.');
	let body: { variables?: unknown; version?: unknown };
	try {
		body = JSON.parse(text);
	} catch {
		error(400, 'Invalid JSON.');
	}
	if (!body || typeof body !== 'object' || typeof body.version !== 'string')
		error(400, 'Provide the loaded environment version.');
	if (body.version !== app.config.envSecret)
		error(409, 'Environment variables changed. Close and reopen the dialog before saving.');
	const parsed = environmentSchema.safeParse(body.variables);
	if (!parsed.success)
		error(400, 'Use unique valid names, at most 100 variables, 8 KiB per value, and 64 KiB total.');
	let name: string;
	try {
		name = await writeEnvironment(app, parsed.data);
	} catch (e) {
		error(502, e instanceof EnvironmentError ? e.message : 'Could not save environment variables.');
	}
	const current = requireApp(app.id);
	if (
		activeDeployment(app.id) ||
		current.config.envSecret !== body.version ||
		current.config.image !== app.config.image ||
		current.config.namespace !== app.config.namespace
	)
		error(
			409,
			'Configuration changed while saving. Reopen the dialog and try again after the rollout finishes.'
		);
	try {
		const deployment = saveEnvironmentAndRedeploy(current, name);
		return json({
			message: deployment
				? 'Environment variables saved. Redeployment queued automatically.'
				: 'Environment variables saved. They will apply on the next deployment.',
			deploymentId: deployment?.id ?? null
		});
	} catch (e) {
		if (e instanceof ImmutableAppError) error(409, e.message);
		error(500, 'Could not save and queue environment changes.');
	}
};
