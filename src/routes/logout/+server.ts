import { redirect } from '@sveltejs/kit';
import { deleteSession } from '#lib/server/auth.js';
import type { RequestHandler } from './$types';
export const POST: RequestHandler = ({ cookies }) => {
	deleteSession(cookies.get('session'));
	cookies.delete('session', { path: '/' });
	redirect(303, '/login');
};
