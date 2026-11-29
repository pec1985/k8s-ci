<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	let { appId, disabled = false }: { appId: string; disabled?: boolean } = $props();
	type Row = { id: string; name: string; value: string };
	let dialog: HTMLDialogElement;
	let rows = $state<Row[]>([]);
	let loading = $state(false);
	let saving = $state(false);
	let connected = $state(false);
	let failed = $state(false);
	let message = $state('');
	let notice = $state('');
	let version = '';
	let request: AbortController | undefined;
	function clear() {
		request?.abort();
		rows = [];
		message = '';
	}
	async function open() {
		request?.abort();
		request = new AbortController();
		const signal = request.signal;
		loading = true;
		failed = false;
		message = '';
		notice = '';
		rows = [];
		dialog.showModal();
		try {
			const response = await fetch(`/api/apps/${appId}/environment`, { signal });
			const data = await response.json();
			if (!response.ok) throw new Error(data.message || 'Could not load environment variables.');
			if (signal.aborted) return;
			version = data.version;
			connected = data.connected;
			rows = data.variables.map((row: { name: string; value: string }) => ({
				...row,
				id: crypto.randomUUID()
			}));
		} catch (e) {
			if (!signal.aborted) {
				failed = true;
				message = e instanceof Error ? e.message : 'Could not load environment variables.';
			}
		} finally {
			if (!signal.aborted) loading = false;
		}
	}
	async function save(event: SubmitEvent) {
		event.preventDefault();
		saving = true;
		message = '';
		try {
			const response = await fetch(`/api/apps/${appId}/environment`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					version,
					variables: rows.map(({ name, value }) => ({ name, value }))
				})
			});
			const data = await response.json();
			if (!response.ok) {
				message = data.message || 'Could not save environment variables.';
				return;
			}
			notice = data.message;
			dialog.close();
			await invalidateAll();
		} catch {
			message = 'Could not confirm the save. Reopen the dialog to check the current values.';
		} finally {
			saving = false;
		}
	}
	function attachDialog(element: HTMLDialogElement) {
		dialog = element;
		return clear;
	}
</script>

<div class="environment-control">
	<button class="button" type="button" {disabled} onclick={open}>Environment variables</button>
	{#if notice}<p class="saved-note" role="status">{notice}</p>{/if}
</div>
<dialog
	{@attach attachDialog}
	onclose={clear}
	oncancel={(event) => {
		if (saving) event.preventDefault();
	}}
	aria-labelledby="environment-title"
>
	<form onsubmit={save}>
		<div class="dialog-heading">
			<div>
				<h2 id="environment-title">Environment variables</h2>
				<p class="muted">Applied to every app container on the next deployment.</p>
			</div>
			<button
				type="button"
				class="text-button"
				aria-label="Close environment variables"
				disabled={saving}
				onclick={() => dialog.close()}
			>
				✕
			</button>
		</div>
		{#if message}<div class="alert error" role="alert">{message}</div>{/if}
		{#if loading}<p class="muted">Loading variables…</p>
		{:else if !failed}
			<div class="variable-list">
				{#each rows as row (row.id)}<div class="variable-row">
						<label>
							Name<input
								bind:value={row.name}
								required
								maxlength="253"
								pattern="[A-Za-z_][A-Za-z0-9_]*"
								placeholder="DATABASE_URL"
								spellcheck="false"
								autocomplete="off"
								disabled={saving}
							/>
						</label><label>
							Value<textarea
								bind:value={row.value}
								maxlength="8192"
								rows="2"
								spellcheck="false"
								autocomplete="off"
								disabled={saving}></textarea>
						</label><button
							type="button"
							class="text-button remove"
							aria-label={`Remove ${row.name || 'variable'}`}
							disabled={saving}
							onclick={() => (rows = rows.filter((item) => item.id !== row.id))}
						>
							Remove
						</button>
					</div>{/each}
				{#if rows.length === 0}<p class="muted empty-variables">
						No environment variables configured.
					</p>{/if}
			</div>
			<button
				class="button small"
				type="button"
				disabled={saving || rows.length >= 100}
				onclick={() => (rows = [...rows, { id: crypto.randomUUID(), name: '', value: '' }])}
			>
				Add variable
			</button>
			{#if !connected}<p class="local-note">
					Connect Kubernetes to save variables. Local edits are not persisted.
				</p>{/if}
		{/if}
		<div class="dialog-footer">
			<button type="button" class="button" disabled={saving} onclick={() => dialog.close()}>
				Cancel
			</button><button
				type="submit"
				class="button primary"
				disabled={loading || saving || failed || !connected}
			>
				{saving ? 'Saving…' : 'Save variables'}
			</button>
		</div>
	</form>
</dialog>

<style>
	.environment-control {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 8px;
	}
	.saved-note {
		font-size: 0.78rem;
		color: #358264;
		max-width: 360px;
		text-align: right;
	}
	dialog {
		position: fixed;
		inset: 0;
		margin: auto;
		width: min(820px, calc(100vw - 32px));
		max-height: 85vh;
		overflow: auto;
		padding: 28px;
		border: 1px solid #dfe4ec;
		border-radius: 12px;
		background: white;
		color: #253044;
		box-shadow: 0 24px 90px #19223735;
	}
	dialog::backdrop {
		background: #18213170;
	}
	.dialog-heading {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		gap: 20px;
		margin-bottom: 24px;
	}
	.dialog-heading h2 {
		font-size: 1.2rem;
	}
	.dialog-heading p {
		font-size: 0.82rem;
		margin-top: 8px;
	}
	.variable-list {
		max-height: 50vh;
		overflow: auto;
		margin-bottom: 20px;
	}
	.variable-row {
		display: grid;
		grid-template-columns: minmax(140px, 1fr) minmax(180px, 1.5fr) auto;
		gap: 16px;
		align-items: center;
		margin-bottom: 15px;
	}
	.variable-row label {
		margin-bottom: 0;
	}
	textarea {
		display: block;
		width: 100%;
		margin-top: 8px;
		padding: 10px 12px;
		border: 1px solid #dfe4ec;
		border-radius: 6px;
		resize: vertical;
		font-family: monospace;
		font-size: 0.85rem;
	}
	textarea:focus {
		outline: 2px solid #a08ad4;
		outline-offset: 1px;
	}
	.remove {
		color: #b2555b;
		font-size: 0.78rem;
		margin-top: 20px;
	}
	.empty-variables {
		font-size: 0.85rem;
		padding: 20px 0;
	}
	.local-note {
		font-size: 0.78rem;
		color: #8a7b9b;
		margin-top: 18px;
	}
	.dialog-footer {
		display: flex;
		justify-content: flex-end;
		gap: 10px;
		border-top: 1px solid #e7eaf0;
		margin-top: 24px;
		padding-top: 20px;
	}
	@media (max-width: 600px) {
		dialog {
			padding: 20px;
		}
		.variable-row {
			grid-template-columns: 1fr;
			gap: 8px;
			border-bottom: 1px solid #e7eaf0;
			padding-bottom: 15px;
		}
		.remove {
			justify-self: start;
			margin-top: 0;
		}
	}
</style>
