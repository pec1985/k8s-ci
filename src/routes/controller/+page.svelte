<script lang="ts">
	import { onMount } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import Logs from '#lib/components/Logs.svelte';
	import type { PageProps } from './$types';
	let { data, form }: PageProps = $props();
	onMount(() => {
		const timer = setInterval(() => {
			if (!document.hidden) void invalidateAll();
		}, 10000);
		return () => clearInterval(timer);
	});
</script>

<a href="/">← Applications</a>
<div class="page-heading">
	<div>
		<p class="eyebrow">CONTROLLER</p>
		<h1>{data.app.config.name}</h1>
		<p class="muted">{data.app.config.domain} · {data.app.config.namespace}</p>
	</div>
	<span class:success={data.ready}>{data.ready ? 'Ready' : 'Not ready'}</span>
</div>
{#if data.clusterError}<p role="alert">{data.clusterError}</p>{/if}
<section class="panel">
	<div class="panel-heading"><h2>Deployment</h2></div>
	<div class="details">
		<p class="mono">{data.image || data.app.config.image}</p>
		<p>
			1 replica · {data.app.config.cpuLimit}m CPU · {data.app.config.memoryLimit} MiB memory · {data
				.app.config.storageGi} GiB disk
		</p>
		<p>
			GitHub Actions updates this controller through its dedicated endpoint, preserving its database
			and configuration. Change infrastructure settings through the installation manifest.
		</p>
		<p>Deployment endpoint: <code>{data.endpoint}</code></p>
		<form method="POST" action="?/token">
			<button class="button" type="submit">Generate new API secret</button>
		</form>
		<p class="muted">
			Generating a secret invalidates the previous secret. Update GitHub’s DEPLOY_TOKEN afterward.
		</p>
		{#if form?.secret}<p>Copy this secret now; it is only shown once.</p>
			<textarea aria-label="New API secret" readonly value={form.secret}></textarea>{/if}
	</div>
</section>
<Logs appId={data.app.id} pods={data.pods} />
<section class="panel">
	<div class="panel-heading"><h2>Deployment history</h2></div>
	<div class="details">
		{#each data.updates as update (update.id)}<p>
				<strong>{update.status}</strong> · {update.created_at}<br /><code>{update.image}</code><br
				/>{update.message}
			</p>{/each}
		{#each data.bootstrap as revision (revision.id)}<p>
				<strong>{revision.status}</strong> · {revision.createdAt}<br /><code>
					{revision.image}
				</code><br />{revision.message}
			</p>{/each}
		<p class="muted">
			Controller rollback is manual: restore the previous image through Kubernetes. Rolling back an
			image does not restore database contents.
		</p>
	</div>
</section>

<style>
	.details {
		padding: 1.5rem;
		overflow-wrap: anywhere;
	}
	.details p {
		margin-bottom: 1rem;
	}
	textarea {
		width: 100%;
	}
	.success {
		color: var(--color-green-600, #16803d);
	}
</style>
