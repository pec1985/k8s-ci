import { error } from '@sveltejs/kit';
import { PassThrough } from 'node:stream';
import { Log } from '@kubernetes/client-node';
import { requireApp } from '#lib/server/actions.js';
import { appPods, clients } from '#lib/server/kubernetes.js';
import type { RequestHandler } from './$types';
export const GET: RequestHandler = async ({ params, url, request }) => {
	const app = requireApp(params.id),
		pod = url.searchParams.get('pod');
	const selected = (await appPods(app)).find((p) => p.name === pod);
	if (!pod || !selected) error(404, 'Pod not found for this app');
	const primary = app.config.controller ? process.env.SELF_CONTAINER_NAME || 'launchpad' : 'app';
	const container = url.searchParams.get('container') ?? primary;
	if (container !== primary && !(selected.hasWorker && container === 'worker'))
		error(404, 'Container not found for this pod');
	const passthrough = new PassThrough();
	passthrough.setEncoding('utf8');
	let controller: AbortController | undefined;
	let closed = false;
	let heartbeat: ReturnType<typeof setInterval> | undefined;
	let timeout: ReturnType<typeof setTimeout> | undefined;
	const encoder = new TextEncoder();
	const cleanup = () => {
		closed = true;
		clearInterval(heartbeat);
		clearTimeout(timeout);
		controller?.abort();
		passthrough.destroy();
		request.signal.removeEventListener('abort', cleanup);
	};
	const stream = new ReadableStream<Uint8Array>({
		start(sink) {
			const send = (event: string, data: string) => {
				if (!closed)
					sink.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
			};
			const finish = () => {
				if (!closed) {
					send('done', 'Log stream ended. Reconnect to continue.');
					sink.close();
					cleanup();
				}
			};
			passthrough.on('data', (chunk) => {
				send('log', chunk.toString());
				if ((sink.desiredSize || 0) < -1024) finish();
			});
			passthrough.on('end', finish);
			passthrough.on('error', () => {
				send('failure', 'Unable to stream logs. The container may not have started.');
				finish();
			});
			heartbeat = setInterval(() => {
				if (!closed) sink.enqueue(encoder.encode(': keepalive\n\n'));
			}, 15000);
			timeout = setTimeout(finish, 5 * 60_000);
			request.signal.addEventListener('abort', cleanup, { once: true });
			void new Log(clients().config)
				.log(app.config.namespace, pod, container, passthrough, {
					follow: true,
					tailLines: 200,
					timestamps: true,
					previous: url.searchParams.get('previous') === 'true'
				})
				.then((c) => {
					controller = c;
					if (closed) c.abort();
				})
				.catch(() => {
					send('failure', 'Unable to stream logs. Check pod status and log permissions.');
					finish();
				});
		},
		cancel: cleanup
	});
	return new Response(stream, {
		headers: {
			'Content-Type': 'text/event-stream',
			'Cache-Control': 'no-cache',
			'X-Accel-Buffering': 'no'
		}
	});
};
