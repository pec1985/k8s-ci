import { enabled, namespace } from '#lib/server/kubernetes.js';
export function load({ locals }: { locals: App.Locals }) {
	return { admin: locals.admin, kubernetesEnabled: enabled(), namespace: namespace() };
}
