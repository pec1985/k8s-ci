import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { enqueueSelfUpdate, verifySelfToken, SelfUpdateError } from '#lib/server/self-update.js';
import type { RequestHandler } from './$types';
export const POST: RequestHandler = async ({ request }) => {
	if (!verifySelfToken(request.headers.get('authorization')?.replace(/^Bearer /, '') || ''))
		error(401, 'Invalid self-deployment token');
	const key = request.headers.get('idempotency-key') || '';
	if (!/^[A-Za-z0-9_-]{1,100}$/.test(key)) error(400, 'Provide an Idempotency-Key header.');
	const raw = await request.text();
	if (raw.length > 4096) error(413, 'Payload too large');
	let payload: unknown;
	try {
		payload = JSON.parse(raw);
	} catch {
		error(400, 'Invalid JSON');
	}
	const parsed = z
		.object({ image: z.string().max(400), commitSha: z.string().regex(/^[a-f0-9]{7,40}$/) })
		.safeParse(payload);
	if (!parsed.success) error(400, 'Provide an immutable image and hexadecimal commitSha.');
	try {
		const job = enqueueSelfUpdate(parsed.data.image, key, parsed.data.commitSha);
		return json(
			{ id: job.id, status: job.status, statusUrl: `/api/self/deployments/${job.id}` },
			{ status: 202 }
		);
	} catch (e) {
		error(409, e instanceof SelfUpdateError ? e.message : 'Could not queue the self-update.');
	}
};
