import type { AppRecord, Deployment } from '../model';
import { clients, enabled, resourceName } from './kubernetes';
import { readCredential, saveCredential, type SecretClient } from './credentials';

const secretName = (id: string) => `${resourceName(id)}-slack`;
const webhookPattern =
	/^https:\/\/hooks\.slack(?:-gov)?\.com\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9_-]+$/;

export function validWebhook(value: unknown): value is string {
	return typeof value === 'string' && value.length <= 512 && webhookPattern.test(value);
}

export async function saveSlackWebhook(app: AppRecord, url: string | null, api?: SecretClient) {
	if (app.deleting || app.config.controller || (url !== null && !validWebhook(url)))
		throw new Error('Invalid Slack configuration.');
	// Clearing the data disables delivery with the existing get/create/update RBAC.
	await saveCredential(api || clients().core, app, secretName(app.id), 'Opaque', {
		webhook: Buffer.from(url ?? '').toString('base64')
	});
}

async function readWebhook(app: Pick<AppRecord, 'id' | 'config'>, api?: SecretClient) {
	const secret = await readCredential(api || clients().core, app, secretName(app.id), 'Opaque');
	const value = Buffer.from(secret?.data?.webhook ?? '', 'base64').toString();
	if (value && !validWebhook(value)) throw new Error('Invalid Slack webhook.');
	return value;
}

export async function slackStatus(app: AppRecord, api?: SecretClient) {
	if (!api && !enabled()) return 'unavailable';
	try {
		return (await readWebhook(app, api)) ? 'enabled' : 'disabled';
	} catch {
		return 'unavailable';
	}
}

export async function notifySlack(
	revision: Deployment,
	status: 'succeeded' | 'failed',
	api?: SecretClient,
	post: typeof fetch = fetch
) {
	if (!api && !enabled()) return;
	try {
		const { config, appId, image, commitSha, rollbackOf, id } = revision;
		const url = await readWebhook({ id: appId, config }, api);
		if (!url) return;
		const operation = rollbackOf ? 'Rollback' : 'Deployment';
		const text = [
			`${operation} ${status} for ${config.name} in ${config.namespace}`,
			`Image ${image}`,
			commitSha && `Commit ${commitSha}`,
			`Revision ${id}`
		]
			.filter(Boolean)
			.join('\n');
		const response = await post(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ text, mrkdwn: false, unfurl_links: false, unfurl_media: false }),
			redirect: 'error',
			signal: AbortSignal.timeout(5000)
		});
		if (!response.ok) throw new Error('Slack rejected the notification.');
	} catch {
		// Network and API errors can contain the webhook URL. Never log their contents.
		console.warn('Slack notification failed for deployment', revision.id);
	}
}
