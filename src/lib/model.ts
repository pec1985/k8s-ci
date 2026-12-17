import { z } from 'zod';

export const defaults = {
	name: '',
	namespace: 'launchpad-apps',
	domain: '',
	image: '',
	replicas: 1,
	port: 3000,
	cpuRequest: 100,
	cpuLimit: 500,
	memoryRequest: 128,
	memoryLimit: 512,
	pullSecret: '',
	envSecret: '',
	storageGi: 0,
	mountPath: '/data',
	storageClass: '',
	workerCommand: '',
	healthPath: ''
};
const dnsName = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

export const trafficMax = {
	maxBodySizeMiB: 10240,
	proxyConnectTimeoutSeconds: 75,
	proxySendTimeoutSeconds: 3600,
	proxyReadTimeoutSeconds: 3600,
	requestsPerSecondPerIp: 10000,
	connectionsPerIp: 65535
};

// Empty controls and snapshots from before traffic settings both inherit ingress defaults.
function optionalLimit(max: number) {
	return z.preprocess((value) => {
		if (value === '') return undefined;
		return typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
	}, z.int().min(1).max(max).optional());
}
const buffering = z.preprocess(
	(value) => (value === '' ? undefined : value),
	z.enum(['on', 'off']).optional()
);

export const configSchema = z
	.object({
		namespace: z.string().min(1).max(63).regex(dnsName, 'Use a valid Kubernetes namespace.'),
		name: z
			.string()
			.trim()
			.min(1)
			.max(50)
			.regex(dnsName, 'Use lowercase letters, numbers, and hyphens.'),
		domain: z
			.string()
			.trim()
			.toLowerCase()
			.max(253)
			.refine(
				(v) => !v || /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(v),
				'Enter a domain without https:// or a path.'
			),
		maxBodySizeMiB: optionalLimit(trafficMax.maxBodySizeMiB),
		proxyConnectTimeoutSeconds: optionalLimit(trafficMax.proxyConnectTimeoutSeconds),
		proxySendTimeoutSeconds: optionalLimit(trafficMax.proxySendTimeoutSeconds),
		proxyReadTimeoutSeconds: optionalLimit(trafficMax.proxyReadTimeoutSeconds),
		requestsPerSecondPerIp: optionalLimit(trafficMax.requestsPerSecondPerIp),
		connectionsPerIp: optionalLimit(trafficMax.connectionsPerIp),
		requestBuffering: buffering,
		responseBuffering: buffering,
		image: z
			.string()
			.trim()
			.max(240)
			.regex(
				/^[a-z0-9.-]+(?::[0-9]+)?\/[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*$/,
				'Use a registry/repository path without a tag or digest.'
			),
		replicas: z.coerce.number().int().min(1).max(50),
		port: z.coerce.number().int().min(1).max(65535),
		cpuRequest: z.coerce.number().int().min(1).max(16000),
		cpuLimit: z.coerce.number().int().min(1).max(16000),
		memoryRequest: z.coerce.number().int().min(16).max(65536),
		memoryLimit: z.coerce.number().int().min(16).max(65536),
		storageGi: z.coerce.number().int().min(0).max(10240).default(0),
		mountPath: z
			.string()
			.max(200)
			.regex(/^\/(?:[A-Za-z0-9_-]+\/?)+$/, 'Use an absolute directory path, such as /data.')
			.default('/data'),
		storageClass: z
			.string()
			.max(253)
			.refine((v) => !v || /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(v), 'Use a StorageClass name.')
			.default(''),
		envSecret: z.string().max(63).default(''),
		pullSecret: z
			.string()
			.trim()
			.max(63)
			.refine((v) => !v || dnsName.test(v), 'Use an existing Kubernetes secret name.'),
		workerCommand: z
			.string()
			.max(4096)
			.transform((value) => value.replace(/\r\n/g, '\n').trim())
			.refine(
				(value) => !value || value.split('\n').every((arg) => arg.trim() && !/[\x00\r]/.test(arg)),
				'Enter one executable or argument per line. Remove empty lines.'
			)
			.default(''),
		healthPath: z
			.string()
			.trim()
			.max(200)
			.refine((v) => !v || (v.startsWith('/') && !/\s/.test(v)), 'Start the health path with /.')
	})
	.refine((v) => v.storageGi === 0 || v.replicas === 1, {
		path: ['replicas'],
		message: 'Apps with persistent storage require one replica.'
	})
	.refine((v) => v.cpuRequest <= v.cpuLimit, {
		path: ['cpuRequest'],
		message: 'CPU request must not exceed its limit.'
	})
	.refine((v) => v.memoryRequest <= v.memoryLimit, {
		path: ['memoryRequest'],
		message: 'Memory request must not exceed its limit.'
	});
export type AppConfig = z.infer<typeof configSchema> & {
	controller?: true;
	legacyResourceName?: true;
};
export type AppRecord = {
	deleting?: true;
	id: string;
	config: AppConfig;
	createdAt: string;
	updatedAt: string;
};
export type Deployment = {
	id: string;
	appId: string;
	image: string;
	config: AppConfig;
	commitSha: string;
	status: 'queued' | 'deploying' | 'succeeded' | 'failed';
	message: string;
	createdAt: string;
	finishedAt: string | null;
	rollbackOf: string | null;
};
export function immutableImage(repository: string, image: string) {
	return (
		image.startsWith(repository + '@sha256:') &&
		/^[a-f0-9]{64}$/.test(image.slice(repository.length + 8))
	);
}
export function deployableAppImage(repository: string, image: string) {
	return image === repository + ':latest' || immutableImage(repository, image);
}
export function validationMessage(error: z.ZodError) {
	return error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(' ');
}
