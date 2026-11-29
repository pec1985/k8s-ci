import { error } from '@sveltejs/kit';
import { getApp, history, ImmutableAppError } from './db';
export function requireApp(id: string) {
	const app = getApp(id);
	if (!app) error(404, 'App not found');
	return app;
}
export function activeDeployment(id: string) {
	return history(id).some((d) => d.status === 'queued' || d.status === 'deploying');
}
export function mutationError(e: unknown) {
	if (e instanceof ImmutableAppError) return e.message;
	return e instanceof Error && e.message.includes('UNIQUE')
		? 'An app with this name or domain already exists, or a rollout is already active.'
		: 'Could not save the change. Check the server logs.';
}
