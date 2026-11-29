import { error, json } from '@sveltejs/kit';
import { getSelfUpdate, verifySelfToken } from '#lib/server/self-update.js';
import type { RequestHandler } from './$types';
export const GET: RequestHandler = ({ params, request }) => {
	if (!verifySelfToken(request.headers.get('authorization')?.replace(/^Bearer /, '') || ''))
		error(401, 'Invalid self-deployment token');
	const job = getSelfUpdate(params.id);
	if (!job) error(404, 'Update not found');
	return json({
		id: job.id,
		status: job.status,
		image: job.image,
		previousImage: job.previous_image,
		message: job.message
	});
};
