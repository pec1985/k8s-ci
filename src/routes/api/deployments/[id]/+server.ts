import { error, json } from '@sveltejs/kit';
import { getDeployment, verifyToken } from '#lib/server/db.js';
import type { RequestHandler } from './$types';
export const GET: RequestHandler = ({ params, request, locals }) => {
	const d = getDeployment(params.id);
	const token = request.headers.get('authorization')?.replace(/^Bearer /, '') || '';
	if (!d || (!locals.admin && !verifyToken(d.appId, token))) error(404, 'Deployment not found');
	return json({
		id: d.id,
		status: d.status,
		message: d.message,
		image: d.image,
		createdAt: d.createdAt,
		finishedAt: d.finishedAt
	});
};
