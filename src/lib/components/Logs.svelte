<script lang="ts">
	import { onDestroy } from 'svelte';
	let {
		appId,
		pods
	}: {
		appId: string;
		pods: { name: string; hasWorker: boolean; ready: boolean; phase: string; restarts: number }[];
	} = $props();
	let selected = $state('');
	let container = $state('app');
	let hasWorker = $derived(pods.some((pod) => pod.name === selected && pod.hasWorker));
	let logs = $state('');
	let streamStatus = $state('Choose a pod and connect to its log stream.');
	let connected = $state(false);
	let previous = $state(false);
	let stream: EventSource | undefined;
	function disconnect() {
		stream?.close();
		stream = undefined;
		connected = false;
	}
	function connect() {
		disconnect();
		if (!selected) return;
		logs = '';
		streamStatus = 'Connecting…';
		stream = new EventSource(
			`/api/apps/${appId}/logs?pod=${encodeURIComponent(selected)}&previous=${previous}${hasWorker ? '&container=' + container : ''}`
		);
		stream.onopen = () => {
			connected = true;
			streamStatus = 'Streaming stdout / stderr';
		};
		stream.addEventListener('log', (event) => {
			logs = (logs + JSON.parse(event.data)).slice(-150000);
		});
		stream.addEventListener('failure', (event) => {
			streamStatus = JSON.parse(event.data);
			disconnect();
		});
		stream.addEventListener('done', () => {
			disconnect();
			streamStatus = 'Stream ended. Connect again to resume.';
		});
		stream.onerror = () => {
			disconnect();
			streamStatus =
				'Connection closed. The pod may be starting or restarting. Reconnect to try again.';
		};
	}
	onDestroy(disconnect);
</script>

<section class="panel logs-panel">
	<div class="panel-heading">
		<h2>Application logs</h2>
		<span class="tag">STDOUT / STDERR</span>
	</div>
	<div class="logs-toolbar">
		<label>
			<span class="sr-only">Pod</span><select
				bind:value={selected}
				onchange={() => {
					disconnect();
					container = 'app';
				}}
			>
				<option value="">Select a pod</option>{#each pods as pod (pod.name)}<option
						value={pod.name}
					>
						{pod.name} · {pod.ready ? 'Ready' : pod.phase}
					</option>{/each}
			</select>
		</label>
		{#if hasWorker}
			<label>
				<span class="sr-only">Container</span><select bind:value={container} onchange={disconnect}>
					<option value="app">Web container</option>
					<option value="worker">Background worker</option>
				</select>
			</label>
		{/if}
		<label class="checkbox">
			<input type="checkbox" bind:checked={previous} onchange={disconnect} /> Previous container
		</label><button
			class="button small"
			disabled={!selected}
			onclick={connected ? disconnect : connect}
		>
			{connected ? 'Disconnect' : 'Connect'}
		</button>
	</div>
	<div class="terminal-status">
		<span class="connection-dot" class:offline={!connected}></span>{pods.length
			? streamStatus
			: 'Logs will appear here after your first deployment.'}
	</div>
	<textarea
		class="terminal"
		aria-label="Container logs"
		readonly
		value={logs || 'Waiting for container output…'}></textarea>
</section>
