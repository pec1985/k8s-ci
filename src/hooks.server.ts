import { building, dev } from '$app/env';
import { error, redirect } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { sessionValid } from '#lib/server/auth.js';
import { getApp } from '#lib/server/db.js';
import { startController } from '#lib/server/controller.js';

export const handle: Handle = async ({ event, resolve }) => {
	if (!building) startController();
	const localDevelopment =
		dev &&
		process.env.DEV_AUTH_BYPASS === 'true' &&
		['localhost', '127.0.0.1', '[::1]'].includes(event.url.hostname);
	event.locals.admin = localDevelopment || sessionValid(event.cookies.get('session'));
	const apiTokenRoute =
		/^\/api\/apps\/[a-f0-9]+\/deploy$/.test(event.url.pathname) ||
		/^\/api\/deployments\/[a-f0-9]+$/.test(event.url.pathname) ||
		/^\/api\/self\/(deploy|deployments\/[a-f0-9]+)$/.test(event.url.pathname);
	const publicRoute = ['/login', '/healthz'].includes(event.url.pathname) || apiTokenRoute;
	if (!event.locals.admin && !publicRoute) {
		if (event.url.pathname.startsWith('/api/')) error(401, 'Sign in required');
		redirect(303, '/login');
	}
	if (
		!['GET', 'HEAD', 'OPTIONS'].includes(event.request.method) &&
		!apiTokenRoute &&
		event.request.headers.get('origin') !== event.url.origin
	)
		error(403, 'Invalid request origin');
	// Registered controller records never enter normal app mutation paths.
	const appRoute = event.url.pathname.match(/^\/(?:api\/)?apps\/([a-f0-9]+)(?:\/|$)/);
	if (
		appRoute &&
		getApp(appRoute[1])?.config.controller &&
		(!['GET', 'HEAD', 'OPTIONS'].includes(event.request.method) ||
			event.url.pathname.endsWith('/environment'))
	)
		error(409, 'Use the controller page and dedicated self-update endpoint.');
	if (
		appRoute &&
		getApp(appRoute[1])?.deleting &&
		!['GET', 'HEAD', 'OPTIONS'].includes(event.request.method) &&
		!(event.url.pathname === `/apps/${appRoute[1]}` && event.url.searchParams.has('/delete'))
	)
		error(409, 'App deletion is in progress. Retry deletion to finish.');
	const response = await resolve(event);
	response.headers.set('Cache-Control', 'no-store');
	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('Referrer-Policy', 'same-origin');
	response.headers.set('X-Frame-Options', 'DENY');
	return response;
};
