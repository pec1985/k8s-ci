<script lang="ts">
	import { enhance } from '$app/forms';
	import { defaults } from '#lib/model.js';
	import AppFields from '#lib/components/AppFields.svelte';
	import type { PageProps } from './$types';
	let { data, form }: PageProps = $props();
	let saving = $state(false);
</script>

<a class="back-link" href="/">Applications / New app</a>
<div class="page-heading">
	<div>
		<h1>Add application</h1>
		<p class="muted">Configure once. Deploy with every push.</p>
	</div>
	<span class="status draft">Not deployed</span>
</div>
{#if form?.message}<div class="alert error" role="alert">{form.message}</div>{/if}
<form
	method="POST"
	use:enhance={() => {
		saving = true;
		return async ({ update }) => {
			await update();
			saving = false;
		};
	}}
>
	<AppFields
		config={{ ...defaults, namespace: data.namespace }}
		values={form?.values}
		disabled={saving}
	/>
	<div class="form-footer">
		<p>Creating an app saves its configuration.</p>
		<div>
			<a href="/" class="button">Cancel</a><button class="button primary" disabled={saving}>
				{saving ? 'Creating…' : 'Create app'}
			</button>
		</div>
	</div>
</form>
