import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { verifyToken, enqueue } from '#lib/server/db.js';
import { requireApp, mutationError } from '#lib/server/actions.js';
import { enabled } from '#lib/server/kubernetes.js';
import { immutableImage } from '#lib/model.js';
import type { RequestHandler } from './$types';
export const POST: RequestHandler = async ({ params, request }) => {
	const bearer =
		request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1] || '';
	if (!verifyToken(params.id, bearer)) error(401, 'Invalid deployment token');
	if (!enabled()) error(503, 'Kubernetes is disabled');
	const text = await request.text();
	if (text.length > 4096) error(413, 'Payload too large');
	let payload: unknown;
	try {
		payload = JSON.parse(text);
	} catch {
		error(400, 'Invalid JSON');
	}
	const parsed = z
		.object({
			image: z.string().max(400),
			commitSha: z
				.string()
				.regex(/^[a-f0-9]{7,40}$/)
				.optional()
		})
		.safeParse(payload);
	if (!parsed.success) error(400, 'Provide image and an optional hexadecimal commitSha');
	const app = requireApp(params.id);
	if (!immutableImage(app.config.image, parsed.data.image))
		error(400, 'Image must match this app repository and use a sha256 digest');
	try {
		const deployment = enqueue(app, parsed.data.image, parsed.data.commitSha);
		return json(
			{
				id: deployment.id,
				status: deployment.status,
				statusUrl: `/api/deployments/${deployment.id}`
			},
			{ status: 202 }
		);
	} catch (e) {
		error(409, mutationError(e));
	}
};
