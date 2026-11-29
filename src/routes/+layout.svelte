<script lang="ts">
	import './layout.css';
	import type { LayoutProps } from './$types';
	let { children, data }: LayoutProps = $props();
</script>

<svelte:head>
	<title>Launchpad · Kubernetes deployments</title><meta
		name="description"
		content="A small, self-hosted deployment controller for Kubernetes."
	/>
</svelte:head>
<div class="shell">
	<div class="main-shell">
		<header class="topbar">
			<a href="/" class="brand" aria-label="Launchpad applications">
				<span class="brand-icon">L</span>launchpad<span class="beta">CI</span>
			</a>
			<div class="topbar-right">
				<span class="tag">
					{data.kubernetesEnabled ? 'Controller enabled' : 'Local development'}
				</span>{#if data.admin}<form action="/logout" method="POST">
						<button class="text-button">Sign out</button>
					</form>{/if}
			</div>
		</header>
		<main>{@render children()}</main>
		<footer>Launchpad <span>Built to ship. Yours to run.</span></footer>
	</div>
</div>
