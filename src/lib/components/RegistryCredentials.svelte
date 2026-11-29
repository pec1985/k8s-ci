<script lang="ts">
	import { enhance } from '$app/forms';
	let {
		repository,
		pullSecret,
		connected,
		disabled,
		onBusy
	}: {
		repository: string;
		pullSecret: string;
		connected: boolean;
		disabled: boolean;
		onBusy: (busy: boolean) => void;
	} = $props();
	let saving = $state(false);
	let isGhcr = $derived(repository.startsWith('ghcr.io/'));
</script>

<section class="panel form-panel registry-panel">
	<div class="section-heading">
		<span class="section-icon">◈</span>
		<div>
			<h2>GitHub Container Registry</h2>
			<p>Let Kubernetes pull your private images from ghcr.io.</p>
		</div>
	</div>
	<p class="muted">
		Public images need no credentials. For private images, use your GitHub username and a <strong>
			personal access token (classic)
		</strong>
		with <code>read:packages</code>. The account must have access to the package. Authorize the
		token for your organization’s SSO if required.
	</p>
	<p class="muted">Image pull secret: <code>{pullSecret || 'None selected'}</code></p>
	<form
		method="POST"
		action="?/registry"
		use:enhance={({ formElement }) => {
			saving = true;
			onBusy(true);
			return async ({ update }) => {
				try {
					await update();
				} finally {
					formElement.reset();
					saving = false;
					onBusy(false);
				}
			};
		}}
	>
		<fieldset disabled={disabled || saving || !connected || !isGhcr}>
			<div class="field-row">
				<label>
					GitHub username<input
						name="username"
						required
						maxlength="39"
						autocomplete="off"
						spellcheck="false"
						placeholder="your-github-username"
					/>
				</label>
				<label>
					Personal access token (classic)<input
						name="registryToken"
						type="password"
						required
						minlength="20"
						maxlength="512"
						autocomplete="off"
						spellcheck="false"
						placeholder="ghp_…"
					/><small>Only used for pulling images. It is never shown again.</small>
				</label>
			</div>
			<button class="button" type="submit">
				{saving ? 'Saving credentials…' : 'Save registry credentials'}
			</button>
		</fieldset>
	</form>
	{#if !connected}<p class="muted">
			Connect Kubernetes to save credentials. They are stored in a Kubernetes Secret, not in the
			local database.
		</p>
	{:else if !isGhcr}<p class="muted">
			Save a ghcr.io image repository first. For other registries, select an existing image pull
			secret above.
		</p>
	{:else}<p class="muted">
			Saving creates or updates this app’s registry secret and selects it automatically. Credentials
			are checked when the image is pulled. Saving a replacement token also updates pulls for pods
			already referencing this secret.
		</p>{/if}
	<a
		class="back-link"
		href="https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry#authenticating-to-the-container-registry"
		target="_blank"
		rel="noreferrer"
	>
		GitHub registry authentication guide
	</a>
</section>

<style>
	.registry-panel {
		margin-top: 26px;
	}
	fieldset > button {
		margin: 20px 0;
	}
	.back-link {
		margin-bottom: 0;
	}
</style>
