import { pending, markDeployment, updateApp, getApp } from './db';
import { enabled, applyRevision, inspectRevision } from './kubernetes';
import type { Deployment } from '../model';
import { reconcileSelfUpdates } from './self-update';
import { reconcileChanges } from './workload';
import { notifySlack } from './slack';

export type Driver = { apply: (d: Deployment) => Promise<void>; inspect: typeof inspectRevision };
export async function reconcile(
	driver: Driver = { apply: applyRevision, inspect: inspectRevision },
	notify = notifySlack
) {
	const notifications: Promise<void>[] = [];
	for (const revision of pending()) {
		const expired = () => Date.now() - Date.parse(revision.createdAt) > 10 * 60_000;
		let state: Pick<Deployment, 'status' | 'message'>;
		try {
			// Apply is idempotent, including after a process restart between apply and the DB update.
			if (revision.status === 'queued') {
				await driver.apply(revision);
				markDeployment(revision.id, 'deploying', 'Waiting for replicas');
			}
			state = await driver.inspect(revision);
			if (state.status === 'deploying' && expired()) {
				state = {
					status: 'failed',
					message: 'Rollout timed out after 10 minutes. Inspect pod logs and retry or roll back.'
				};
			}
		} catch (error) {
			// Retry transport errors for a bounded time. Keep the durable job through restarts.
			const message = error instanceof Error ? error.message : 'Kubernetes request failed';
			state = expired()
				? { status: 'failed', message: message.slice(0, 1000) }
				: { status: revision.status, message: `Retrying: ${message.slice(0, 800)}` };
		}
		if (!markDeployment(revision.id, state.status, state.message)) continue;
		if (state.status === 'succeeded' && revision.rollbackOf && getApp(revision.appId))
			updateApp(revision.appId, revision.config);
		if (state.status === 'succeeded' || state.status === 'failed')
			notifications.push(notify(revision, state.status));
	}
	await Promise.all(notifications);
}
const globalController = globalThis as typeof globalThis & {
	launchpadWorker?: ReturnType<typeof setInterval>;
	launchpadBusy?: boolean;
};
export async function tick() {
	if (!enabled()) return;
	if (globalController.launchpadBusy) return;
	globalController.launchpadBusy = true;
	try {
		await reconcileChanges();
		await reconcile();
		await reconcileSelfUpdates();
	} catch (e) {
		console.error('Controller reconciliation failed', e);
	} finally {
		globalController.launchpadBusy = false;
	}
}
export function startController() {
	if (!enabled() || globalController.launchpadWorker) return;
	globalController.launchpadWorker = setInterval(tick, 3000);
	globalController.launchpadWorker.unref();
	void tick();
}
