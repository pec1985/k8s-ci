import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { CoreV1Api } from '@kubernetes/client-node';
import type { AppRecord } from '../model';
import { clients, enabled, resourceName } from './kubernetes';

export const environmentSchema = z
	.array(
		z.object({
			name: z
				.string()
				.regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
				.max(253),
			value: z
				.string()
				.max(8192)
				.refine((value) => !value.includes('\0'))
		})
	)
	.max(100)
	.refine(
		(rows) => new Set(rows.map((row) => row.name)).size === rows.length,
		'Variable names must be unique.'
	)
	.refine(
		(rows) => Buffer.byteLength(JSON.stringify(rows)) <= 65536,
		'Environment variables must fit within 64 KiB.'
	);
export type EnvironmentVariable = z.infer<typeof environmentSchema>[number];
export class EnvironmentError extends Error {}
type SecretClient = Pick<CoreV1Api, 'readNamespacedSecret' | 'createNamespacedSecret'>;
export async function readEnvironment(
	app: AppRecord,
	client?: SecretClient
): Promise<EnvironmentVariable[]> {
	if (!app.config.envSecret) return [];
	if (!app.config.envSecret.startsWith(`${resourceName(app.id)}-env-`))
		throw new EnvironmentError('Invalid environment secret reference.');
	try {
		const secret = await (client || clients().core).readNamespacedSecret({
			namespace: app.config.namespace,
			name: app.config.envSecret
		});
		if (
			secret.metadata?.labels?.['launchpad/app-id'] !== app.id ||
			secret.metadata?.labels?.['app.kubernetes.io/managed-by'] !== 'launchpad' ||
			secret.type !== 'Opaque'
		)
			throw new EnvironmentError('This environment secret is not owned by the app.');
		return Object.entries(secret.data || {})
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([name, value]) => ({ name, value: Buffer.from(value, 'base64').toString('utf8') }));
	} catch (e) {
		if (e instanceof EnvironmentError) throw e;
		throw new EnvironmentError(
			'Could not load environment variables. Check Kubernetes connectivity and Secret permissions.'
		);
	}
}
export async function writeEnvironment(
	app: AppRecord,
	input: unknown,
	client?: SecretClient
): Promise<string> {
	const result = environmentSchema.safeParse(input);
	if (!result.success)
		throw new EnvironmentError(
			'Use unique variable names with letters, numbers, and underscores (not starting with a number). Limit: 100 variables, 8 KiB per value, 64 KiB total.'
		);
	if (!client && !enabled())
		throw new EnvironmentError('Connect Kubernetes before saving environment variables.');
	if (result.data.length === 0) return '';
	const name = `${resourceName(app.id)}-env-${randomBytes(6).toString('hex')}`;
	const data = Object.fromEntries(
		result.data.map((row) => [row.name, Buffer.from(row.value).toString('base64')])
	);
	try {
		await (client || clients().core).createNamespacedSecret({
			namespace: app.config.namespace,
			body: {
				apiVersion: 'v1',
				kind: 'Secret',
				type: 'Opaque',
				immutable: true,
				metadata: {
					name,
					namespace: app.config.namespace,
					labels: { 'app.kubernetes.io/managed-by': 'launchpad', 'launchpad/app-id': app.id }
				},
				data
			}
		});
	} catch {
		throw new EnvironmentError(
			'Could not save environment variables. Check Kubernetes connectivity and Secret permissions.'
		);
	}
	return name;
}
