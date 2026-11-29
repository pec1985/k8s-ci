import { fail, redirect } from '@sveltejs/kit';
import { createSession, passwordConfigured, rateLimited, validPassword } from '#lib/server/auth.js';
import type { Actions, PageServerLoad } from './$types';
export const load: PageServerLoad = ({ locals }) => {
	if (locals.admin) redirect(303, '/');
	return { configured: passwordConfigured() };
};
export const actions: Actions = {
	default: async ({ request, cookies, getClientAddress, url }) => {
		if (rateLimited(getClientAddress()))
			return fail(429, { message: 'Too many attempts. Try again in 15 minutes.' });
		const form = await request.formData();
		if (!validPassword(String(form.get('password') || '')))
			return fail(400, { message: 'Invalid admin password.' });
		cookies.set('session', createSession(), {
			path: '/',
			httpOnly: true,
			sameSite: 'strict',
			secure: url.protocol === 'https:',
			maxAge: 86400
		});
		redirect(303, '/');
	}
};
