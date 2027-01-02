<script lang="ts">
	import { immutableImage, deployableAppImage } from '#lib/model.js';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { onMount } from 'svelte';
	import AppFields from '#lib/components/AppFields.svelte';
	import Logs from '#lib/components/Logs.svelte';
	import EnvironmentVariables from '#lib/components/EnvironmentVariables.svelte';
	import RegistryCredentials from '#lib/components/RegistryCredentials.svelte';
	import type { PageProps } from './$types';
	let { data, form }: PageProps = $props();
	let tab = $state('Configuration');
	let busy = $state(false);
	let copied = $state(false);
	let deleting = $state(false);
	let deleteName = $state('');
	let deleteConfirmed = $state(false);
	let change = $derived(data.change);
	let changing = $derived(change?.status === 'queued' || change?.status === 'deploying');
	let retry = $derived(change?.status === 'failed' && change.locked);
	let active = $derived(
		!!data.app.deleting ||
			!!change?.locked ||
			data.history.some((d) => ['queued', 'deploying'].includes(d.status))
	);
	let latest = $derived(data.history[0]);
	let endpoint = $derived(`${data.origin}/api/apps/${data.app.id}/deploy`);
	const tabs = ['Configuration', 'Deployments', 'Logs', 'Pipeline'];
	const enhancing = () => {
		busy = true;
		return async ({ update }: { update: () => Promise<void> }) => {
			await update();
			busy = false;
		};
	};
	async function copySecret() {
		if (form?.secret) {
			try {
				await navigator.clipboard.writeText(form.secret);
				copied = true;
			} catch {
				copied = false;
			}
		}
	}
	onMount(() => {
		const timer = setInterval(() => {
			if (!document.hidden && !busy && (tab !== 'Configuration' || changing)) void invalidateAll();
		}, 5000);
		return () => clearInterval(timer);
	});
</script>

<svelte:head><title>{data.app.config.name} · Launchpad</title></svelte:head>
<a class="back-link" href="/">Applications / {data.app.config.name}</a>
<div class="page-heading app-heading">
	<div class="app-title">
		<span class="app-avatar large">{data.app.config.name.slice(0, 2).toUpperCase()}</span>
		<div>
			<h1>{data.app.config.name}</h1>
			<p class="muted mono">{data.app.config.image}</p>
		</div>
	</div>
	<div class="app-actions">
		<EnvironmentVariables appId={data.app.id} disabled={active || busy} />
		{#if changing || retry}
			<span class={`status ${change?.status}`}>{change?.status}</span>
		{:else}
			<span class={`status ${latest?.status || 'draft'}`}>{latest?.status || 'Not deployed'}</span>
		{/if}
	</div>
</div>
{#if form?.message}<div class="alert error" role="alert">{form.message}</div>{/if}
{#if form?.success}<div class="alert success" role="status">{form.success}</div>{/if}
{#if data.created && !form?.success}<div class="notice">
		<span class="notice-icon">✓</span>
		<div>
			<strong>App created</strong>
			<p>Open Deployments to deploy your first image, or open Pipeline to connect CI.</p>
		</div>
	</div>{/if}
{#if form?.secret}<div class="panel secret-box">
		<strong>Save your deployment token</strong>
		<p>This is the only time it is shown.</p>
		<div class="copy-row">
			<code>{form.secret}</code><button class="button small" onclick={copySecret}>
				{copied ? 'Copied' : 'Copy token'}
			</button>
		</div>
	</div>{/if}
<div class="tabs" role="group" aria-label="App sections">
	{#each tabs as name (name)}<button
			aria-pressed={tab === name}
			class:chosen={tab === name}
			onclick={() => (tab = name)}
		>
			{name}{#if name === 'Deployments'}<span class="count">{data.history.length}</span>{/if}
		</button>{/each}
</div>
{#if tab === 'Configuration'}<div class="editor-layout">
		<div>
			<form method="POST" action="?/save" use:enhance={enhancing}>
				<AppFields
					config={data.app.config}
					identityLocked={data.identityLocked}
					values={form && 'values' in form ? (form.values as Record<string, unknown>) : undefined}
					disabled={busy || active}
				/>
				<div class="form-footer">
					<p>
						{active
							? 'Configuration locked during workload changes.'
							: 'Changes apply with your next deployment.'}
					</p>
					<button class="button primary" disabled={busy || active}>
						{busy ? 'Saving…' : 'Save changes'}
					</button>
				</div>
			</form>
			<RegistryCredentials
				repository={data.app.config.image}
				pullSecret={data.app.config.pullSecret}
				connected={data.kubernetesEnabled}
				disabled={busy || active}
				onBusy={(value) => (busy = value)}
			/>
			<section class="panel form-panel">
				<div class="section-heading">
					<div>
						<h2>Slack notifications</h2>
						<p>Send a message when a deployment succeeds or fails.</p>
					</div>
				</div>
				<form method="POST" action="?/slack" use:enhance={enhancing}>
					<input type="hidden" name="namespace" value={data.app.config.namespace} />
					<fieldset disabled={busy || data.app.deleting || !data.kubernetesEnabled}>
						<label>
							Slack incoming webhook URL
							<input
								type="password"
								name="webhook"
								required
								maxlength="512"
								autocomplete="off"
								spellcheck="false"
								placeholder="https://hooks.slack.com/services/…"
							/>
						</label>
						<div class="form-footer">
							<p>
								{#if !data.kubernetesEnabled}
									Connect Kubernetes to configure Slack.
								{:else if data.slack === 'unavailable'}
									Could not read the Slack Secret.
								{:else if data.slack === 'enabled'}
									Notifications enabled
								{:else}
									Notifications disabled
								{/if}
							</p>
							<div class="flex-wrap justify-end">
								{#if data.slack === 'enabled'}
									<button class="button" name="disable" value="yes" formnovalidate>Disable</button>
								{/if}
								<button class="button">
									{data.slack === 'enabled' ? 'Replace webhook' : 'Save webhook'}
								</button>
							</div>
						</div>
					</fieldset>
				</form>
			</section>
			<section class="panel form-panel">
				<h2>Delete application</h2>
				<p>
					Remove this app, deployment history and deploy token, and delete its Kubernetes workloads.
					Persistent disks, certificates and Secrets are retained for manual cleanup. This cannot be
					undone.
				</p>
				{#if data.app.deleting}<p role="status">
						Deletion is incomplete. Other changes are blocked; retry deletion to finish cleanup.
					</p>{/if}
				{#if !deleting}
					<button
						class="button"
						type="button"
						disabled={busy || (active && !data.app.deleting)}
						onclick={() => (deleting = true)}
					>
						Delete app…
					</button>
				{:else}
					<form method="POST" action="?/delete" use:enhance={enhancing}>
						<label>
							Type <strong>{data.app.config.name}</strong> to verify the app name
							<input
								name="name"
								bind:value={deleteName}
								required
								autocomplete="off"
								spellcheck="false"
							/>
						</label>
						<label>
							<input
								type="checkbox"
								name="confirmed"
								value="yes"
								bind:checked={deleteConfirmed}
								required
							/> I understand this permanently deletes the app and stops its workloads.
						</label>
						<div class="form-footer">
							<button
								class="button"
								type="button"
								disabled={busy}
								onclick={() => {
									deleting = false;
									deleteName = '';
									deleteConfirmed = false;
								}}
							>
								Cancel
							</button>
							<button
								class="button"
								disabled={busy ||
									(active && !data.app.deleting) ||
									deleteName !== data.app.config.name ||
									!deleteConfirmed}
							>
								{busy ? 'Deleting…' : 'Permanently delete app'}
							</button>
						</div>
					</form>
				{/if}
			</section>
		</div>
		<aside class="editor-help">
			<h3>Deployment overview</h3>
			<dl>
				<dt>Namespace</dt>
				<dd class="mono">{data.app.config.namespace}</dd>
				<dt>Domain</dt>
				<dd>
					{#if data.app.config.domain}<a
							href={`https://${data.app.config.domain}`}
							target="_blank"
							rel="noreferrer"
						>
							{data.app.config.domain}
						</a>{:else}Internal only{/if}
				</dd>
				<dt>Desired replicas</dt>
				<dd>{data.app.config.replicas}</dd>
				<dt>Ready pods</dt>
				<dd>{data.pods.filter((p) => p.ready).length}</dd>
			</dl>
			{#if data.identityLocked && !data.app.deleting}
				{#if change}
					<div
						class="alert"
						class:error={change.status === 'failed'}
						class:success={change.status === 'succeeded'}
						role="status"
					>
						{change.kind === 'detach' ? 'Detach disk' : `Scale to ${change.replicas} replicas`} · {change.message}
					</div>
				{/if}
				{#if !data.kubernetesEnabled}<p>Connect Kubernetes to change the workload.</p>{/if}
				{#if retry && change}
					<form class="workload" method="POST" action="?/recover" use:enhance={enhancing}>
						<input type="hidden" name="changeId" value={change.id} />
						<p>
							If the Deployment was replaced, verify its live state to unlock the app. Launchpad
							will accept the saved settings or the requested result without patching Kubernetes.
						</p>
						<label>
							<input type="checkbox" name="confirmed" value="yes" required disabled={busy} />
							I inspected the replacement Deployment.
						</label>
						<button class="button" disabled={busy || !data.kubernetesEnabled}>
							Verify replacement
						</button>
					</form>
				{/if}
				{#key data.app.id + data.app.updatedAt}
					{#if data.app.config.storageGi}
						<form class="workload" method="POST" action="?/detach" use:enhance={enhancing}>
							<h3>Detach disk</h3>
							<p>
								The app will lose access to files at <strong>{data.app.config.mountPath}</strong>.
								The PVC and its data will be kept. Launchpad will roll out the running image without
								the mount.
							</p>
							<label>
								<input
									type="checkbox"
									name="confirmed"
									value="yes"
									required
									disabled={busy || (active && !retry)}
								/>
								I confirm the app can run without these files.
							</label>
							<button
								class="button"
								disabled={busy || (active && !retry) || !data.kubernetesEnabled}
							>
								{retry ? 'Retry detach' : 'Detach disk'}
							</button>
						</form>
					{:else}
						<form class="workload" method="POST" action="?/scale" use:enhance={enhancing}>
							<label>
								Scale replicas
								<input
									type="number"
									name="replicas"
									min="1"
									max="50"
									step="1"
									required
									value={retry ? change?.replicas : data.app.config.replicas}
									readonly={retry}
									disabled={busy || (active && !retry)}
								/>
							</label>
							<p>
								Apply immediately without redeploying the image. Future deployments use this count.
							</p>
							<button
								class="button primary"
								disabled={busy || (active && !retry) || !data.kubernetesEnabled}
							>
								{retry ? 'Retry scaling' : 'Scale replicas'}
							</button>
						</form>
					{/if}
				{/key}
			{/if}
			<div class="help-note">
				Resource values apply to each replica. Rolling updates may temporarily need one additional
				replica.
			</div>
		</aside>
	</div>
{:else if tab === 'Deployments'}<section class="panel form-panel">
		<h2>Deploy an image</h2>
		<p class="muted">
			Deploy the latest tag or enter the full image reference with its sha256 digest.
		</p>
		{#key data.app.config.image}
			<form method="POST" action="?/deploy" use:enhance={enhancing} class="deploy-form">
				<label>
					<span class="sr-only">Image reference</span><input
						name="image"
						required
						value={`${data.app.config.image}:latest`}
						spellcheck="false"
					/>
				</label><button class="button primary" disabled={busy || active || !data.kubernetesEnabled}>
					{active ? 'Rollout in progress' : 'Deploy'}
				</button>
			</form>
			<details>
				<summary>Change repository</summary>
				<p class="muted">
					Only images from the new repository can be deployed or rolled back. History and the
					deployment token are retained. Changing the registry host unlinks the image pull secret.
				</p>
				<form method="POST" action="?/repository" use:enhance={enhancing} class="deploy-form">
					<input type="hidden" name="currentRepository" value={data.app.config.image} />
					<label>
						Image repository
						<input
							name="repository"
							required
							maxlength="240"
							spellcheck="false"
							value={data.app.config.image}
							disabled={busy || active}
						/>
					</label>
					<button class="button" disabled={busy || active}>Save repository</button>
				</form>
			</details>
		{/key}
		{#if latest && deployableAppImage(data.app.config.image, latest.image)}
			<form method="POST" action="?/deploy" use:enhance={enhancing} class="deploy-form">
				<input type="hidden" name="revision" value={latest.id} />
				<button class="button" disabled={busy || active || !data.kubernetesEnabled}>
					Redeploy
				</button>
				<span class="muted">Pull {latest.image} again using the saved configuration.</span>
			</form>
		{/if}
		{#if !data.kubernetesEnabled}<p class="muted">Connect Kubernetes to enable deployments.</p>{/if}
	</section>
	<section class="panel">
		<div class="panel-heading">
			<h2>Deployment history</h2>
			<span class="muted">Last 100 revisions</span>
		</div>
		{#if data.history.length === 0}<div class="empty-state compact">
				<h3>No deployments yet</h3>
				<p>Your first rollout and every rollback will appear here.</p>
			</div>{:else}<div class="revision-list">
				{#each data.history as revision (revision.id)}<article class="revision">
						<div>
							<div class="revision-top">
								<span class={`status ${revision.status}`}>{revision.status}</span><strong>
									{revision.rollbackOf ? 'Rollback' : 'Deployment'}
								</strong><code>{revision.commitSha.slice(0, 7) || revision.id.slice(0, 7)}</code>
							</div>
							<p class="digest mono">{revision.image}</p>
							<p>{revision.message}</p>
							<small>
								{new Date(revision.createdAt).toISOString().replace('T', ' ').slice(0, 19)} UTC · {revision
									.config.replicas} replicas · {revision.config.cpuLimit}m / {revision.config
									.memoryLimit} MiB
							</small>
						</div>
						{#if revision.status === 'succeeded' && immutableImage(data.app.config.image, revision.image) && revision.config.storageGi === data.app.config.storageGi}<form
								method="POST"
								action="?/rollback"
								use:enhance={({ cancel }) => {
									if (!confirm('Restore this revision’s image and configuration?')) {
										cancel();
										return;
									}
									return enhancing();
								}}
							>
								<input type="hidden" name="revision" value={revision.id} /><button
									class="button small"
									disabled={busy || active || !data.kubernetesEnabled}
								>
									Roll back
								</button>
							</form>{/if}
					</article>{/each}
			</div>{/if}
	</section>
{:else if tab === 'Logs'}{#if data.clusterError}<div class="alert error">
			{data.clusterError}
		</div>{/if}<Logs appId={data.app.id} pods={data.pods} />
{:else}<section class="panel form-panel">
		<div class="section-heading">
			<span class="section-icon">⌘</span>
			<div>
				<h2>Connect your pipeline</h2>
				<p>Build, push, and tell Launchpad which image to deploy.</p>
			</div>
		</div>
		<h3>1. Generate a deployment token</h3>
		<p class="muted">
			Store it as <code>DEPLOY_TOKEN</code> in your repository’s GitHub Actions secrets. It can only deploy
			this app and read its deployment status.
		</p>
		<form
			method="POST"
			action="?/token"
			use:enhance={({ cancel }) => {
				if (!confirm('Generate a new token? Any previous token will stop working.')) {
					cancel();
					return;
				}
				copied = false;
				return enhancing();
			}}
		>
			<button class="button" disabled={busy}>Generate / rotate token</button>
		</form>
		<hr />
		<h3>2. Call the deploy endpoint</h3>
		<p class="muted">
			Send the pushed image digest. Tags such as <code>latest</code> are not accepted.
		</p>
		<pre
			class="code-block">{`curl --fail-with-body -X POST '${endpoint}' \\\n  -H "Authorization: Bearer $DEPLOY_TOKEN" \\\n  -H 'Content-Type: application/json' \\\n  -d '{"image":"${data.app.config.image}@sha256:<digest>","commitSha":"<git-sha>"}'`}</pre>
		<p class="muted">
			A successful request returns HTTP 202 and a deployment ID. Poll the returned <code>
				statusUrl
			</code> using the same token until it succeeds or fails.
		</p>
		<hr />
		<h3>3. Keep rollback images available</h3>
		<p class="muted">
			Retain previous image digests in your registry. Rollback restores the selected deployment’s
			configuration; it does not reverse database migrations or application data.
		</p>
	</section>{/if}

<style>
	.workload {
		margin-bottom: 24px;
		color: #59657a;
		line-height: 1.5;
	}
	.workload h3,
	.workload label,
	.workload p {
		margin-bottom: 12px;
		overflow-wrap: anywhere;
	}
	.workload input[type='checkbox'] {
		margin-right: 5px;
	}
	details {
		margin-top: 18px;
	}
	summary {
		cursor: pointer;
		font-weight: 600;
	}
	details p {
		margin-top: 8px;
		font-size: 0.82rem;
	}
</style>
