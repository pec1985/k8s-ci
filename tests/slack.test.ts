import { expect, test } from 'bun:test';
import type { V1Secret } from '@kubernetes/client-node';
import { defaults, type Deployment } from '../src/lib/model';
import type { SecretClient } from '../src/lib/server/credentials';
import { notifySlack, saveSlackWebhook, slackStatus, validWebhook } from '../src/lib/server/slack';

const app = {
	id: '1234567890abcdef1234',
	config: { ...defaults, name: 'demo', image: 'ghcr.io/example/demo' },
	createdAt: '',
	updatedAt: ''
};
const revision: Deployment = {
	id: 'revision-id',
	appId: app.id,
	config: app.config,
	image: app.config.image + ':latest',
	commitSha: 'abc1234',
	status: 'queued',
	message: '',
	createdAt: '',
	finishedAt: null,
	rollbackOf: null
};
const url = 'https://hooks.slack.com/services/TTEST/BTEST/dummy';

function fake() {
	let secret: V1Secret | undefined;
	const requests: { url: string; init?: RequestInit }[] = [];
	const api = {
		async readNamespacedSecret() {
			if (!secret) throw { code: 404 };
			return secret;
		},
		async createNamespacedSecret({ body }: { body: V1Secret }) {
			secret = body;
			secret.metadata!.resourceVersion = '1';
			return secret;
		},
		async replaceNamespacedSecret({ body }: { body: V1Secret }) {
			expect(body.metadata?.resourceVersion).toBe('1');
			secret = body;
			return secret;
		}
	} as SecretClient;
	const post = (async (url: string, init?: RequestInit) => {
		requests.push({ url, init });
		return new Response('ok');
	}) as typeof fetch;
	return { api, post, requests };
}

test('accepts only Slack incoming webhook URLs', () => {
	expect(validWebhook(url)).toBe(true);
	for (const invalid of [
		url.replace('https:', 'http:'),
		url.replace('slack.com', 'slack.com.example.org'),
		url.replace('hooks.slack.com', 'hooks.slack.com@localhost'),
		url + '?redirect=example.org',
		url.replace('services', 'api'),
		'https://localhost/services/T/B/dummy'
	])
		expect(validWebhook(invalid)).toBe(false);
});

test('sends outcomes to the current webhook and clears it on disable', async () => {
	const { api, post, requests } = fake();
	expect(await slackStatus(app, api)).toBe('disabled');
	await notifySlack(revision, 'succeeded', api, post);
	await saveSlackWebhook(app, url, api);
	expect(await slackStatus(app, api)).toBe('enabled');
	await notifySlack(revision, 'succeeded', api, post);
	const replacement = url + '2';
	await saveSlackWebhook(app, replacement, api);
	await notifySlack({ ...revision, rollbackOf: 'previous' }, 'failed', api, post);
	await saveSlackWebhook(app, null, api);
	expect(await slackStatus(app, api)).toBe('disabled');
	await notifySlack(revision, 'failed', api, post);
	expect(requests.map((request) => request.url)).toEqual([url, replacement]);
	expect(requests[0].init?.redirect).toBe('error');
	const { text } = JSON.parse(String(requests[0].init?.body));
	expect(text).toContain('Deployment succeeded for demo in launchpad-apps');
	expect(text).toContain(revision.image);
	expect(text).toContain(revision.commitSha);
	expect(text).not.toContain(url);
	expect(String(requests[1].init?.body)).toContain('Rollback failed');
});

test('rejects foreign Secrets and isolates failed delivery', async () => {
	const { api, requests, post } = fake();
	await saveSlackWebhook(app, url, api);
	const foreign = { ...app, id: 'foreign' };
	await expect(saveSlackWebhook(foreign, null, api)).rejects.toThrow('not owned');
	expect(await slackStatus(foreign, api)).toBe('unavailable');
	await notifySlack({ ...revision, appId: foreign.id }, 'failed', api, post);
	expect(requests).toHaveLength(0);
	const rejected = (async () => new Response('invalid', { status: 400 })) as typeof fetch;
	await notifySlack(revision, 'succeeded', api, rejected);
});
