<script lang="ts">
	import { enhance } from '$app/forms';
	import type { PageProps } from './$types';
	let { data, form }: PageProps = $props();
</script>

<div class="login">
	<p class="eyebrow">WELCOME TO LAUNCHPAD</p>
	<h1>Your cluster.<br />Under control.</h1>
	<p class="muted">Sign in to manage your applications and deployments.</p>
	<section class="panel form-panel">
		{#if !data.configured}<div class="alert error">
				Set ADMIN_PASSWORD to at least 16 characters on the server to enable sign-in.
			</div>{/if}{#if form?.message}<div class="alert error" role="alert">{form.message}</div>{/if}
		<form method="POST" use:enhance>
			<label>
				Admin password<input
					name="password"
					type="password"
					autocomplete="current-password"
					required
				/>
			</label><button class="button primary" disabled={!data.configured}>Sign in</button>
		</form>
	</section>
</div>
