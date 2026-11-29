import { pathToFileURL } from 'node:url';

export async function deploySelf(config, options = {}) {
	const fetcher = options.fetch || fetch;
	const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
	let base;
	try {
		base = new URL(config.url.includes('://') ? config.url : `https://${config.url}`);
	} catch {
		throw new Error('DEPLOY_URL must be an HTTPS domain or origin.');
	}
	if (
		base.protocol !== 'https:' ||
		base.username ||
		base.password ||
		base.search ||
		base.hash ||
		!['', '/'].includes(base.pathname)
	)
		throw new Error('DEPLOY_URL must be an HTTPS origin without a path or credentials.');
	if (!config.token || config.token.length < 32)
		throw new Error('DEPLOY_TOKEN must contain the configured self-deployment token.');
	if (
		!/^ghcr\.io\/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$/.test(config.image) ||
		!/^[a-f0-9]{7,40}$/.test(config.sha) ||
		!/^[A-Za-z0-9_-]{1,100}$/.test(config.key)
	)
		throw new Error('Invalid release image, commit SHA, or idempotency key.');
	const request = async (path, method = 'GET') => {
		try {
			const response = await fetcher(base.origin + path, {
				method,
				redirect: 'error',
				signal: AbortSignal.timeout(20000),
				headers: {
					Authorization: `Bearer ${config.token}`,
					...(method === 'POST'
						? { 'Content-Type': 'application/json', 'Idempotency-Key': config.key }
						: {})
				},
				...(method === 'POST'
					? { body: JSON.stringify({ image: config.image, commitSha: config.sha }) }
					: {})
			});
			if (response.status === 429 || response.status >= 500) return null;
			if (!response.ok)
				throw new FatalResponse(
					`Deployment API rejected the request (HTTP ${response.status}). Check the secrets and controller configuration.`
				);
			return await response.json();
		} catch (e) {
			if (e instanceof FatalResponse) throw e;
			return null;
		}
	};
	let job;
	for (let attempt = 0; attempt < 5; attempt++) {
		job = await request('/api/self/deploy', 'POST');
		if (job) break;
		await sleep(3000);
	}
	if (!job || !/^[a-f0-9]{24}$/.test(job.id))
		throw new Error('Could not confirm the update request. Check the controller before retrying.');
	const deadline = Date.now() + 15 * 60_000;
	for (
		let attempt = 0;
		attempt < (options.pollAttempts || 180) && Date.now() < deadline;
		attempt++
	) {
		const status = await request(`/api/self/deployments/${job.id}`);
		if (status?.status === 'succeeded') return job.id;
		if (status?.status === 'failed')
			throw new Error(
				'Controller rollout failed. Inspect Kubernetes; restore the previous controller image if needed.'
			);
		await sleep(5000);
	}
	throw new Error(
		'Timed out waiting for the controller. Inspect Kubernetes and restore the previous image if the controller cannot start.'
	);
}
class FatalResponse extends Error {}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	try {
		await deploySelf({
			url: process.env.DEPLOY_URL || '',
			token: process.env.DEPLOY_TOKEN || '',
			image: process.env.IMAGE || '',
			sha: process.env.COMMIT_SHA || '',
			key: process.env.DEPLOY_REQUEST_KEY || ''
		});
		console.log('Controller deployment succeeded.');
	} catch (error) {
		console.error(error instanceof Error ? error.message : 'Deployment failed.');
		process.exitCode = 1;
	}
}
