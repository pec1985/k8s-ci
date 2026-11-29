import { db, registerController } from '../src/lib/server/db';
import { clients, enabled } from '../src/lib/server/kubernetes';
import { configSchema } from '../src/lib/model';

// Run explicitly inside the controller pod, supplying JSON on stdin. Never log secrets.
const input = JSON.parse(await Bun.stdin.text());
const config = configSchema.parse(input.config);
if (
	!enabled() ||
	config.namespace !== process.env.POD_NAMESPACE ||
	config.image !== process.env.SELF_IMAGE_REPOSITORY
)
	throw new Error('Registration must match this controller namespace and repository.');
const live = await clients().apps.readNamespacedDeployment({
	namespace: config.namespace,
	name: process.env.SELF_DEPLOYMENT_NAME || 'launchpad'
});
const container = live.spec?.template.spec?.containers.find(
	(c) => c.name === (process.env.SELF_CONTAINER_NAME || 'launchpad')
);
if (
	live.spec?.replicas !== 1 ||
	live.spec.strategy?.type !== 'Recreate' ||
	live.status?.availableReplicas !== 1 ||
	container?.image !== input.image
)
	throw new Error(
		'Expected controller image must be running and available with one replica and Recreate.'
	);
if (
	!container.volumeMounts?.some(
		(m) =>
			m.mountPath === config.mountPath &&
			live.spec?.template.spec?.volumes?.some((v) => v.name === m.name && v.persistentVolumeClaim)
	)
)
	throw new Error('Configured disk must match the controller PVC mount.');
// SQLite produces a consistent backup even while the server is running in WAL mode.
const backup = `${process.env.DATABASE_PATH}.before-registration-${Date.now()}`;
db().query('VACUUM INTO ?').run(backup);
const id = registerController(config, input.image, input.commitSha, input.secret);
console.log(JSON.stringify({ id, backup }));
