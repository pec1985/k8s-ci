import { fail, redirect } from '@sveltejs/kit';
import { configSchema, validationMessage } from '#lib/model.js';
import { createApp } from '#lib/server/db.js';
import { mutationError } from '#lib/server/actions.js';
import type { Actions } from './$types';
export const actions: Actions = {
	default: async ({ request }) => {
		const values = Object.fromEntries(await request.formData());
		const parsed = configSchema.safeParse({ ...values, envSecret: '' });
		if (!parsed.success) return fail(400, { message: validationMessage(parsed.error), values });
		let id: string;
		try {
			id = createApp(parsed.data).id;
		} catch (e) {
			return fail(409, { message: mutationError(e), values });
		}
		redirect(303, `/apps/${id}?created=1`);
	}
};
