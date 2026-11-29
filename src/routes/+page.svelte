<script lang="ts">
	import { onMount } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import type { PageProps } from './$types';
	let { data }: PageProps = $props();
	let query = $state('');
	let filtered = $derived(
		data.apps.filter((a) =>
			`${a.config.name} ${a.config.image} ${a.config.domain}`
				.toLowerCase()
				.includes(query.toLowerCase())
		)
	);
	onMount(() => {
		const timer = setInterval(() => {
			if (!document.hidden) void invalidateAll();
		}, 10000);
		return () => clearInterval(timer);
	});
</script>

<div class="page-heading">
	<div>
		<p class="eyebrow">YOUR DEPLOYMENT WORKSPACE</p>
		<h1>Applications</h1>
		<p class="muted">From container to cluster. Everything you deploy, in one place.</p>
	</div>
	<a class="button primary" href="/apps/new"><span aria-hidden="true">＋</span> Add app</a>
</div>
<section class="panel app-list">
	<div class="panel-heading">
		<h2>Your applications <span class="count">{data.apps.length}</span></h2>
		<label class="search">
			<span class="sr-only">Search applications</span><input
				bind:value={query}
				placeholder="Search applications…"
				type="search"
			/>
		</label>
	</div>
	{#if data.apps.length === 0}<div class="empty-state">
			<div class="empty-graphic" aria-hidden="true"><span>▦</span><i></i><b>＋</b></div>
			<h2>Your next app starts here</h2>
			<p>
				Add a container image, set your resources, and let<br class="desktop-break" /> Launchpad take
				care of the deployment.
			</p>
			<a class="button primary" href="/apps/new">Add your first app</a><small>
				GitHub Actions ready · Automatic HTTPS · One-click rollback
			</small>
		</div>
	{:else if filtered.length === 0}<div class="empty-state">
			<h2>No matching applications</h2>
			<p>Try another name, image, or domain.</p>
			<button class="button" onclick={() => (query = '')}>Clear search</button>
		</div>
	{:else}<div class="table-wrap">
			<table>
				<thead>
					<tr>
						<th>Application</th><th>Latest deployment</th><th>Resources / replica</th><th>
							Replicas
						</th><th>Updated</th>
					</tr>
				</thead><tbody>
					{#each filtered as app (app.id)}<tr>
							<td>
								<a class="app-link" href={`/apps/${app.id}`}>
									<span class="app-avatar">{app.config.name.slice(0, 2).toUpperCase()}</span>
									<div>
										<strong>{app.config.name}</strong><small>
											{app.config.domain || 'Internal application'}
										</small>
									</div>
								</a>
							</td><td>
								<span class={`status ${app.latest?.status || 'draft'}`}>
									{app.latest?.status || 'Not deployed'}
								</span>
							</td><td>
								<span class="mono">
									{app.config.cpuLimit}m <span class="muted">/</span>
									{app.config.memoryLimit} MiB
								</span>
							</td><td>{app.config.replicas}</td><td class="muted">
								{new Date(app.updatedAt).toISOString().slice(0, 10)}
							</td>
						</tr>{/each}
				</tbody>
			</table>
		</div>{/if}
</section>
