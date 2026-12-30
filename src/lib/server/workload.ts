import type { AppsV1Api, CoreV1Api, V1Deployment, V1Pod } from '@kubernetes/client-node';
import { immutableImage, type AppRecord } from '../model';
import {
	db,
	finishChange,
	getApp,
	getDeployment,
	hash,
	workloadChange,
	type WorkloadChange
} from './db';
import { clients, resourceName } from './kubernetes';

type Client = {
	apps: Pick<AppsV1Api, 'readNamespacedDeployment' | 'patchNamespacedDeployment'>;
	core: Pick<CoreV1Api, 'listNamespacedPod'>;
};
type Baseline = {
	uid: string;
	generation: number;
	replicas: number;
	image: string;
	revision: string;
	specHash: string;
};
type Patch = { op: 'test' | 'replace' | 'add' | 'remove'; path: string; value?: unknown };
class UnsafeChange extends Error {}
const unverified =
	'Cannot verify the running image. Check that the Deployment and ready pods use the same SHA-256 digest from the configured repository.';
const changed =
	'The live Deployment changed during this operation. Inspect the workload before retrying.';

function owned(app: AppRecord, deployment: V1Deployment) {
	const meta = deployment.metadata;
	const spec = deployment.spec;
	if (
		!meta?.uid ||
		!meta.resourceVersion ||
		!meta.generation ||
		meta.deletionTimestamp ||
		meta.name !== resourceName(app.id, app.config) ||
		meta.namespace !== app.config.namespace ||
		meta.labels?.['app.kubernetes.io/managed-by'] !== 'launchpad' ||
		meta.labels?.['launchpad/app-id'] !== app.id ||
		spec?.selector.matchLabels?.['launchpad/app-id'] !== app.id ||
		spec.template.metadata?.labels?.['launchpad/app-id'] !== app.id ||
		!spec.template.spec ||
		spec.paused ||
		!spec.replicas ||
		spec.replicas < 1
	)
		throw new UnsafeChange('Expected an active, app-owned Deployment with a valid identity.');
	return { meta, spec, pod: spec.template.spec };
}

function checkDisk(app: AppRecord, deployment: V1Deployment, attached: boolean) {
	const { spec, pod } = owned(app, deployment);
	const containers = [
		...pod.containers,
		...(pod.initContainers || []),
		...(pod.ephemeralContainers || [])
	];
	const volumes = (pod.volumes || []).filter(
		(v) => v.name === 'data' || v.persistentVolumeClaim || v.ephemeral
	);
	const mounts = containers.flatMap((c) =>
		(c.volumeMounts || []).filter((m) => m.name === 'data' || m.mountPath === app.config.mountPath)
	);
	if (attached) {
		if (
			spec.replicas !== 1 ||
			spec.strategy?.type !== 'Recreate' ||
			volumes.length !== 1 ||
			volumes[0].name !== 'data' ||
			volumes[0].persistentVolumeClaim?.claimName !== resourceName(app.id, app.config) + '-data' ||
			mounts.length !== 1 ||
			mounts[0].name !== 'data' ||
			mounts[0].mountPath !== app.config.mountPath ||
			!pod.containers.find((c) => c.name === 'app')?.volumeMounts?.includes(mounts[0]) ||
			containers.some((c) => c.volumeDevices?.some((v) => v.name === 'data'))
		)
			throw new UnsafeChange('Expected one replica, Recreate and the original app disk and mount.');
	} else if (
		volumes.length ||
		mounts.length ||
		containers.some((c) => c.volumeDevices?.some((v) => v.name === 'data')) ||
		spec.strategy?.type !== 'RollingUpdate' ||
		spec.strategy.rollingUpdate?.maxUnavailable !== 0
	)
		throw new UnsafeChange(
			'The live Deployment must have no disk or data mount and use RollingUpdate with zero unavailable replicas.'
		);
}

function available(deployment: V1Deployment, replicas: number) {
	const status = deployment.status;
	return (
		!!status &&
		status.observedGeneration === deployment.metadata!.generation &&
		status.replicas === replicas &&
		status.updatedReplicas === replicas &&
		status.availableReplicas === replicas &&
		status.readyReplicas === replicas
	);
}

function verifyPods(pods: V1Pod[], deployment: V1Deployment, image: string, mountPath?: string) {
	const spec = deployment.spec!;
	const digest = image.slice(image.lastIndexOf('@') + 1);
	const live = pods.filter((p) => p.status?.phase !== 'Succeeded' && p.status?.phase !== 'Failed');
	if (live.length !== spec.replicas || live.some((p) => p.metadata?.deletionTimestamp))
		return false;
	for (const pod of live) {
		if (
			pod.status?.phase !== 'Running' ||
			!pod.status.conditions?.some((c) => c.type === 'Ready' && c.status === 'True')
		)
			return false;
		const disk = pod.spec?.volumes?.find((v) => v.name === 'data');
		const mount = pod.spec?.containers
			.find((c) => c.name === 'app')
			?.volumeMounts?.find((m) => m.name === 'data');
		if (
			mountPath &&
			(disk?.persistentVolumeClaim?.claimName !== deployment.metadata!.name + '-data' ||
				mount?.mountPath !== mountPath)
		)
			throw new UnsafeChange('The running pod does not have the expected disk and mount.');
		if (
			!mountPath &&
			(pod.spec?.volumes?.some(
				(v) => v.persistentVolumeClaim || v.name === 'data' || v.ephemeral
			) ||
				pod.spec?.containers.some((c) => c.volumeMounts?.some((m) => m.name === 'data')))
		)
			throw new UnsafeChange('A running pod still has a disk or data mount.');
		for (const container of spec.template.spec!.containers) {
			const actual = pod.spec?.containers.find((c) => c.name === container.name);
			const status = pod.status.containerStatuses?.find((c) => c.name === container.name);
			const runtimeId = status?.imageID?.split('://').pop();
			if (
				actual?.image !== image ||
				!status?.ready ||
				!status.state?.running ||
				(runtimeId !== image && runtimeId !== digest)
			)
				throw new UnsafeChange(unverified);
		}
	}
	return true;
}

function detachPatch(deployment: V1Deployment, id: string): Patch[] {
	const pod = deployment.spec!.template.spec!;
	const index = pod.containers.findIndex((c) => c.name === 'app');
	const web = pod.containers[index];
	const path = '/spec/template/spec';
	const patch: Patch[] = [
		{ op: 'remove', path: `${path}/volumes/${pod.volumes!.findIndex((v) => v.name === 'data')}` },
		{
			op: 'remove',
			path: `${path}/containers/${index}/volumeMounts/${web.volumeMounts!.findIndex((m) => m.name === 'data')}`
		},
		{ op: 'replace', path: '/spec/template/metadata/annotations/launchpad~1revision', value: id },
		{
			op: 'replace',
			path: '/spec/strategy',
			value: { type: 'RollingUpdate', rollingUpdate: { maxSurge: 1, maxUnavailable: 0 } }
		},
		{ op: 'add', path: '/spec/minReadySeconds', value: 10 }
	];
	if (!web.lifecycle)
		patch.push({
			op: 'add',
			path: `${path}/containers/${index}/lifecycle`,
			value: { preStop: { sleep: { seconds: 5 } } }
		});
	return patch;
}

function progress(change: WorkloadChange, status: WorkloadChange['status'], message: string) {
	db()
		.query('UPDATE workload_changes SET status=?, message=? WHERE id=? AND started=?')
		.run(status, message, change.id, change.started);
}

export async function recoverReplacement(appId: string, changeId: string, api?: Client) {
	const change = workloadChange(appId);
	if (change?.id !== changeId || change.status !== 'failed' || !change.baseline)
		throw new UnsafeChange('Reload the page and check the current workload change.');
	try {
		await reconcileChange(change, api || clients());
	} catch (error) {
		if (error instanceof UnsafeChange) throw error;
		throw new UnsafeChange('Could not verify the replacement. Check Kubernetes access and retry.');
	}
}

async function reconcileChange(change: WorkloadChange, api: Client) {
	const app = getApp(change.app_id)!;
	const target = { name: resourceName(app.id, app.config), namespace: app.config.namespace };
	const deployment = await api.apps.readNamespacedDeployment(target);
	const { meta, spec, pod } = owned(app, deployment);
	const baseline: Baseline | null = change.baseline ? JSON.parse(change.baseline) : null;
	const recovering = change.status === 'failed';
	if (recovering && (!baseline || meta.uid === baseline.uid))
		throw new UnsafeChange('The original Deployment is still present. Retry the original change.');
	if (!recovering && baseline && meta.uid !== baseline.uid)
		throw new UnsafeChange('The Deployment was replaced. Inspect it and use Verify replacement.');
	const detach = change.kind === 'detach';
	const revision = spec.template.metadata?.annotations?.['launchpad/revision'];
	const image = pod.containers.find((c) => c.name === 'app')?.image;
	if (
		!image ||
		!immutableImage(app.config.image, image) ||
		pod.containers.some((c) => c.image !== image || !['app', 'worker'].includes(c.name))
	)
		throw new UnsafeChange(unverified);
	const source = revision && getDeployment(revision);
	const applied = !!baseline && detach && revision === change.id;
	if (
		!applied &&
		(!source ||
			source.appId !== app.id ||
			source.status !== 'succeeded' ||
			source.config.image !== app.config.image ||
			source.config.storageGi !== app.config.storageGi ||
			(detach &&
				(source.config.mountPath !== app.config.mountPath || source.config.replicas !== 1)))
	)
		throw new UnsafeChange(
			'The live Deployment must reference a successful revision of this app with matching storage and repository.'
		);
	const complete = applied || (!detach && spec.replicas === change.replicas);
	checkDisk(app, deployment, detach && !applied);
	const specHash = hash(JSON.stringify({ ...spec, replicas: undefined }));
	if (baseline) {
		const generation = baseline.generation + (complete ? 1 : 0);
		const replicas = complete ? change.replicas : baseline.replicas;
		// Only an administrator can adopt a newer, verified rollout.
		const retry = change.status === 'queued' || recovering;
		if (
			(applied && image !== baseline.image) ||
			(complete && spec.replicas !== change.replicas) ||
			(!retry &&
				(image !== baseline.image ||
					meta.generation !== generation ||
					spec.replicas !== replicas ||
					(!applied && specHash !== baseline.specHash)))
		)
			throw new UnsafeChange(changed);
	}
	if (recovering && !complete && spec.replicas !== app.config.replicas)
		throw new UnsafeChange('Set the replacement to the saved or requested replica count first.');
	const waiting = !recovering && !!baseline && complete;
	if (!available(deployment, spec.replicas!)) {
		if (!waiting)
			throw new UnsafeChange('Wait for the live rollout to finish before changing the workload.');
		if (
			deployment.status?.conditions?.some((c) => c.type === 'Progressing' && c.status === 'False')
		)
			throw new UnsafeChange('Kubernetes reported a failed rollout. Check pod logs and retry.');
		return progress(
			change,
			change.status,
			`${deployment.status?.availableReplicas || 0}/${change.replicas} replicas available.`
		);
	}
	const pods = await api.core.listNamespacedPod({
		namespace: target.namespace,
		labelSelector: `launchpad/app-id=${app.id}`
	});
	if (
		!verifyPods(
			pods.items,
			deployment,
			image,
			detach && !applied ? app.config.mountPath : undefined
		)
	) {
		if (!waiting)
			throw new UnsafeChange(
				'Cannot verify the running image until all app pods are ready and old pods have terminated.'
			);
		return progress(change, change.status, 'Waiting for ready pods and old pods to terminate.');
	}
	if (complete || recovering) {
		// Pod listing and Deployment reads are separate requests. Recheck the
		// verified version before committing, including for a no-op scale.
		const latest = await api.apps.readNamespacedDeployment(target);
		if (
			latest.metadata?.uid !== meta.uid ||
			latest.metadata?.resourceVersion !== meta.resourceVersion
		) {
			if (recovering) throw new UnsafeChange(changed);
			return progress(
				change,
				change.status,
				'Rechecking the live Deployment after a concurrent change.'
			);
		}
		if (change.status === 'queued')
			progress(change, 'deploying', 'Saving verified workload settings.');
		const live = applied ? baseline! : { image, revision: revision! };
		const saved = finishChange(change, complete ? live : null);
		if (recovering && !saved) throw new UnsafeChange(changed);
		return;
	}
	// Persist the precondition before sending the patch. A lost response or a
	// restart can then be reconciled from the live generation without replaying it.
	const before = {
		uid: meta.uid,
		generation: meta.generation,
		replicas: spec.replicas,
		image,
		revision,
		specHash
	};
	const saved = db()
		.query(
			"UPDATE workload_changes SET baseline=?, status='deploying', message=? WHERE id=? AND started=? AND status IN ('queued','deploying')"
		)
		.run(
			JSON.stringify(before),
			detach ? 'Detaching disk using the running digest.' : 'Applying replica count.',
			change.id,
			change.started
		);
	if (!saved.changes) return;
	const body: Patch[] = [
		{ op: 'test', path: '/metadata/resourceVersion', value: meta.resourceVersion },
		...(detach
			? detachPatch(deployment, change.id)
			: [{ op: 'replace' as const, path: '/spec/replicas', value: change.replicas }])
	];
	try {
		await api.apps.patchNamespacedDeployment({ ...target, body, fieldManager: 'launchpad' });
	} catch (error) {
		const code = (error as { code?: number }).code;
		if (!baseline && (code === 401 || code === 403 || code === 404 || code === 400)) {
			// A definitive rejection of the first write leaves no uncertain mutation.
			db()
				.query('UPDATE workload_changes SET baseline=NULL WHERE id=? AND started=?')
				.run(change.id, change.started);
			throw new UnsafeChange(
				'Kubernetes rejected the change. Check Deployment permissions and configuration.'
			);
		}
		throw error;
	}
}

export async function reconcileChanges(client?: Client) {
	const changes = db()
		.query<WorkloadChange, []>(
			"SELECT * FROM workload_changes WHERE status IN ('queued','deploying')"
		)
		.all();
	for (const change of changes) {
		try {
			await reconcileChange(change, client || clients());
			if (
				Date.now() - change.started > 600_000 &&
				['queued', 'deploying'].includes(workloadChange(change.app_id)?.status || '')
			)
				progress(
					change,
					'failed',
					'Timed out waiting for the workload. Check pod logs and retry this change.'
				);
		} catch (error) {
			if (error instanceof UnsafeChange) progress(change, 'failed', error.message);
			else if ([401, 403, 404].includes((error as { code?: number }).code || 0))
				progress(
					change,
					'failed',
					'Cannot read the live Deployment or pods. Check namespace, ownership and Kubernetes permissions.'
				);
			else if (Date.now() - change.started > 600_000)
				progress(
					change,
					'failed',
					'Could not verify Kubernetes state. Check connectivity and permissions, then retry.'
				);
			else
				progress(
					change,
					workloadChange(change.app_id)?.status || change.status,
					'Retrying Kubernetes request. Check connectivity and permissions.'
				);
		}
	}
}
