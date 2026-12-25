<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { tick } from 'svelte';
	import {
		environmentSchema,
		formatEnvironment,
		previewEnvironmentPaste,
		type EnvironmentVariable
	} from '#lib/environment.js';
	let { appId, disabled = false }: { appId: string; disabled?: boolean } = $props();
	type Row = EnvironmentVariable & { id: string };
	function toRow({ name, value }: EnvironmentVariable): Row {
		return { name, value, id: crypto.randomUUID() };
	}
	let dialog: HTMLDialogElement;
	let showValues = $state(false);
	let rows = $state<Row[]>([]);
	let mode = $state<'list' | 'paste' | 'copy'>('list');
	let pasted = $state('');
	let preview = $derived(pasted ? previewEnvironmentPaste(pasted, rows) : null);
	let feedback = $state('');
	let loading = $state(false);
	let saving = $state(false);
	let connected = $state(false);
	let failed = $state(false);
	let message = $state('');
	let notice = $state('');
	let version = '';
	let request: AbortController | undefined;
	async function addVariable() {
		feedback = '';
		rows = [...rows, toRow({ name: '', value: '' })];
		await tick();
		dialog.querySelector<HTMLInputElement>('.variable-row:last-child input')?.focus();
	}
	function showList() {
		mode = 'list';
		pasted = '';
	}
	function startPaste(text = '') {
		message = feedback = '';
		mode = 'paste';
		pasted = text;
	}
	function pasteValue(event: ClipboardEvent & { currentTarget: HTMLInputElement }, row: Row) {
		event.stopPropagation();
		const text = event.clipboardData?.getData('text/plain');
		if (!text || !/[\r\n]/.test(text)) return;
		// Password inputs strip line breaks, so insert multiline pastes into the draft directly.
		event.preventDefault();
		const input = event.currentTarget;
		if (input.readOnly) return;
		const start = input.selectionStart ?? 0;
		const end = input.selectionEnd ?? start;
		const value = row.value.slice(0, start) + text + row.value.slice(end);
		if (value.length > input.maxLength) {
			message = 'Values cannot exceed 8,192 characters.';
			return;
		}
		message = feedback = '';
		row.value = value;
	}
	function pasteIntoList(event: ClipboardEvent) {
		if (
			mode !== 'list' ||
			loading ||
			failed ||
			saving ||
			event.target instanceof HTMLTextAreaElement
		)
			return;
		const text = event.clipboardData?.getData('text/plain');
		if (!text?.includes('=')) return;
		event.preventDefault();
		startPaste(text);
	}
	function applyPaste() {
		if (!preview?.variables) return;
		feedback = `${preview.added} added · ${preview.updated.length} updated. Review the list before saving.`;
		rows = preview.variables.map(toRow);
		showList();
	}
	async function copyAll() {
		message = feedback = '';
		const parsed = environmentSchema.safeParse(rows);
		if (!parsed.success) {
			message = 'Complete or remove invalid and duplicate rows before copying.';
			return;
		}
		const signal = request?.signal;
		try {
			await navigator.clipboard.writeText(formatEnvironment(parsed.data));
			if (!signal?.aborted) feedback = 'Copied all names and values to the clipboard.';
		} catch {
			if (!signal?.aborted) mode = 'copy';
		}
	}
	function clear() {
		request?.abort();
		showList();
		feedback = '';
		rows = [];
		message = '';
	}
	async function open() {
		request?.abort();
		request = new AbortController();
		const signal = request.signal;
		showValues = false;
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
			rows = data.variables.map(toRow);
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
		if (!connected || saving || disabled || mode !== 'list') return;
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
		if (saving || mode !== 'list') event.preventDefault();
		if (mode !== 'list') showList();
	}}
	aria-labelledby="environment-title"
>
	<form onsubmit={save} onpaste={pasteIntoList}>
		<div class="dialog-heading">
			<div>
				<h2 id="environment-title">
					Environment variables
					{#if rows.length && mode === 'list'}<span class="count">{rows.length}</span>{/if}
				</h2>
				<p class="muted">
					{mode === 'paste'
						? 'Apply your changes to the list, then review and save.'
						: mode === 'copy'
							? 'Keep copied values private.'
							: 'Saving redeploys an existing image from the current repository, if available.'}
				</p>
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
		{:else if mode === 'paste'}
			<label class="bulk">
				Paste one KEY=VALUE per line
				<textarea
					{@attach (element) => element.focus()}
					bind:value={pasted}
					aria-describedby="paste-help paste-status"
					placeholder="LOG_LEVEL=info&#10;PORT=3000"
					spellcheck="false"
					autocomplete="off"
					autocapitalize="off"
					rows="7"></textarea>
			</label>
			<p class="hint" id="paste-help">
				Matching names update existing values. Other variables stay in the list. Blank lines and
				lines starting with # are ignored.
			</p>
			<div id="paste-status" role="status" class="feedback" class:problem={!!preview?.error}>
				{#if preview?.error}
					{preview.error}
				{:else if preview?.variables}
					{#if preview.added || preview.updated.length}
						{preview.added} new · {preview.updated.length} to update
						{#if preview.updated.length}
							<span>Updates {preview.updated.join(', ')}</span>
						{/if}
					{:else}
						These variables already match the list.
					{/if}
				{/if}
			</div>
		{:else if mode === 'copy'}
			<label class="bulk">
				Clipboard access is unavailable. Copy these names and values manually.
				<textarea
					{@attach (element) => element.select()}
					value={formatEnvironment(rows)}
					readonly
					spellcheck="false"
					autocomplete="off"
					rows="7"></textarea>
			</label>
		{:else if !failed}
			<div class="tools">
				<button
					class="button small"
					type="button"
					disabled={saving || rows.length >= 100}
					onclick={addVariable}
					aria-label="Add variable"
				>
					Add <span class="long-label">variable</span>
				</button>
				<button
					class="button small"
					type="button"
					disabled={saving}
					onclick={() => startPaste()}
					aria-label="Paste variables"
				>
					Paste <span class="long-label">variables</span>
				</button>
				<button
					class="button small"
					type="button"
					disabled={saving || !rows.length}
					onclick={copyAll}
					title="Copy all names and values as plain text, including secrets"
				>
					Copy all
				</button>
			</div>
			<label class="checkbox">
				<input type="checkbox" bind:checked={showValues} />
				Show values
			</label>
			{#if feedback}<p class="feedback" role="status">{feedback}</p>{/if}
			<div class="variable-list" oninput={() => (feedback = '')}>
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
							Value
							{#if showValues}
								<textarea
									bind:value={row.value}
									maxlength="8192"
									rows="2"
									spellcheck="false"
									autocomplete="off"
									disabled={saving}></textarea>
							{:else}
								{@const multiline = /[\r\n]/.test(row.value)}
								<input
									type="password"
									bind:value={row.value}
									onpaste={(event) => pasteValue(event, row)}
									readonly={multiline}
									maxlength="8192"
									autocomplete="off"
									disabled={saving}
								/>
								{#if multiline}<small>Check “Show values” to edit multiple lines.</small>{/if}
							{/if}
						</label><button
							type="button"
							class="text-button remove"
							aria-label={`Remove ${row.name || 'variable'}`}
							disabled={saving}
							onclick={() => {
								feedback = '';
								rows = rows.filter((item) => item.id !== row.id);
							}}
						>
							Remove
						</button>
					</div>{/each}
				{#if rows.length === 0}<p class="muted empty-variables">
						Add a variable or paste several KEY=VALUE lines.
					</p>{/if}
			</div>
			{#if !connected}<p class="local-note">
					Connect Kubernetes to save variables. Local edits are not persisted.
				</p>{/if}
		{/if}
		<div class="dialog-footer">
			{#if mode === 'paste'}
				<button type="button" class="button" onclick={showList}>Cancel paste</button>
				<button
					type="button"
					class="button primary"
					disabled={!preview?.variables || (!preview.added && !preview.updated.length)}
					onclick={applyPaste}
				>
					Apply to list
				</button>
			{:else if mode === 'copy'}
				<button type="button" class="button" onclick={showList}>Back to list</button>
			{:else}
				<button type="button" class="button" disabled={saving} onclick={() => dialog.close()}>
					Cancel
				</button><button
					type="submit"
					class="button primary"
					disabled={loading || saving || disabled || failed || !connected}
				>
					{saving ? 'Saving…' : 'Save variables'}
				</button>
			{/if}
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
		color: #297259;
		max-width: 360px;
		text-align: right;
	}
	dialog {
		position: fixed;
		inset: 0;
		margin: auto;
		width: min(820px, calc(100vw - 32px));
		max-height: 90dvh;
		padding: 0;
		border: 1px solid #dfe4ec;
		border-radius: 12px;
		background: white;
		color: #253044;
		box-shadow: 0 24px 90px #19223735;
	}
	dialog::backdrop {
		background: #18213170;
	}
	form {
		display: flex;
		flex-direction: column;
		max-height: calc(90dvh - 2px);
		padding: 28px;
		overflow: auto;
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
	.muted,
	.count,
	input::placeholder,
	textarea::placeholder {
		color: #626e83;
	}
	.tools {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
		margin-bottom: 18px;
	}
	.tools button {
		gap: 0.25em;
	}
	.tools button:last-child {
		margin-left: auto;
	}
	.bulk {
		margin-bottom: 10px;
	}
	.bulk textarea {
		line-height: 1.65;
		font-weight: 400;
	}
	.hint,
	.feedback {
		color: #59657a;
		font-size: 0.8rem;
	}
	.feedback {
		color: #297259;
		margin: 12px 0;
		overflow-wrap: anywhere;
	}
	.feedback span {
		display: block;
	}
	.problem {
		color: #b2555b;
	}
	.variable-list {
		min-height: min(100px, 20dvh);
		max-height: 50dvh;
		overflow: auto;
		padding: 4px;
		margin: -4px;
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
		color: #716083;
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
		form {
			padding: 20px;
		}
		.dialog-heading {
			gap: 8px;
		}
		.dialog-heading h2 {
			font-size: 1.04rem;
		}
		.long-label {
			display: none;
		}
		.tools button {
			flex: 1;
			padding-inline: 8px;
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
