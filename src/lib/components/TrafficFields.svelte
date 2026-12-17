<script lang="ts">
	import { trafficMax } from '#lib/model.js';

	let { fields }: { fields: Record<string, unknown> } = $props();
	let domain = $derived(String(fields.domain));
	let upload = $derived(limit(fields.maxBodySizeMiB));
	let connect = $derived(limit(fields.proxyConnectTimeoutSeconds));
	let send = $derived(limit(fields.proxySendTimeoutSeconds));
	let read = $derived(limit(fields.proxyReadTimeoutSeconds));
	let requests = $derived(limit(fields.requestsPerSecondPerIp));
	let connections = $derived(limit(fields.connectionsPerIp));
	let requestBuffering = $derived(String(fields.requestBuffering ?? ''));
	let responseBuffering = $derived(String(fields.responseBuffering ?? ''));

	function limit(value: unknown) {
		return value == null || value === '' ? undefined : Number(value);
	}

	function revealInvalid(event: Event & { currentTarget: HTMLDetailsElement }) {
		if (!event.currentTarget.open && event.target instanceof HTMLInputElement) {
			event.currentTarget.open = true;
			event.target.focus();
		}
	}

	let timeouts = $derived(
		[connect && `Connect ${connect}s`, send && `Send ${send}s`, read && `Read ${read}s`]
			.filter(Boolean)
			.join(' · ')
	);
	let streaming = $derived(
		[
			requestBuffering && (requestBuffering === 'off' ? 'Stream requests' : 'Buffer requests'),
			responseBuffering && (responseBuffering === 'off' ? 'Stream responses' : 'Buffer responses')
		]
			.filter(Boolean)
			.join(' · ')
	);
	let limits = $derived(
		[requests && `${requests} req/s`, connections && `${connections} concurrent`]
			.filter(Boolean)
			.join(' · ')
	);

	function resetTraffic() {
		upload = connect = send = read = requests = connections = undefined;
		requestBuffering = responseBuffering = '';
	}
</script>

{#snippet heading(label: string, value: string)}
	<summary>
		{label}
		<span class:custom={!!value}>{value || 'Ingress default'}</span>
	</summary>
{/snippet}

<section class="panel form-panel traffic">
	<div class="section-heading">
		<span class="section-icon" aria-hidden="true">⇄</span>
		<div>
			<h2>Traffic &amp; uploads</h2>
			<p>
				{domain.trim()
					? 'Leave fields blank to use the NGINX ingress defaults.'
					: 'Internal only. Add a domain to apply these settings through NGINX.'}
			</p>
		</div>
	</div>
	<div class="field-row">
		<label>
			Domain <span class="optional">Optional</span>
			<input
				name="domain"
				bind:value={domain}
				maxlength="253"
				placeholder="app.example.com"
				spellcheck="false"
			/>
			<small>Automatic HTTPS with Let’s Encrypt. Leave blank for internal access only.</small>
		</label>
		<label>
			Upload limit (MiB)
			<input
				name="maxBodySizeMiB"
				type="number"
				min="1"
				max={trafficMax.maxBodySizeMiB}
				bind:value={upload}
				placeholder="Ingress default"
			/>
			<small>
				Includes all files and form data in one request. Your app may set a lower limit.
			</small>
		</label>
	</div>
	<details oninvalidcapture={revealInvalid}>
		{@render heading('Proxy timeouts', timeouts)}
		<div class="field-row timeouts">
			<label>
				Connect (seconds)
				<input
					name="proxyConnectTimeoutSeconds"
					type="number"
					min="1"
					max={trafficMax.proxyConnectTimeoutSeconds}
					bind:value={connect}
					placeholder="Default"
				/>
				<small>Time to connect to your app.</small>
			</label>
			<label>
				Send (seconds)
				<input
					name="proxySendTimeoutSeconds"
					type="number"
					min="1"
					max={trafficMax.proxySendTimeoutSeconds}
					bind:value={send}
					placeholder="Default"
				/>
				<small>Time between writes to your app.</small>
			</label>
			<label>
				Read (seconds)
				<input
					name="proxyReadTimeoutSeconds"
					type="number"
					min="1"
					max={trafficMax.proxyReadTimeoutSeconds}
					bind:value={read}
					placeholder="Default"
				/>
				<small>Time between reads from your app.</small>
			</label>
		</div>
	</details>
	<details>
		{@render heading('Streaming', streaming)}
		<div class="field-row">
			<label>
				Incoming requests
				<select name="requestBuffering" bind:value={requestBuffering}>
					<option value="">Ingress default</option>
					<option value="off">Stream to the app</option>
					<option value="on">Buffer the full request</option>
				</select>
				<small>Stream to let the app process uploads as they arrive.</small>
			</label>
			<label>
				Outgoing responses
				<select name="responseBuffering" bind:value={responseBuffering}>
					<option value="">Ingress default</option>
					<option value="off">Stream to the client</option>
					<option value="on">Buffer responses</option>
				</select>
				<small>Stream for live output and server-sent events.</small>
			</label>
		</div>
	</details>
	<details oninvalidcapture={revealInvalid}>
		{@render heading('Per-IP limits', limits)}
		<div class="field-row">
			<label>
				Requests per second
				<input
					name="requestsPerSecondPerIp"
					type="number"
					min="1"
					max={trafficMax.requestsPerSecondPerIp}
					bind:value={requests}
					placeholder="Ingress default"
				/>
			</label>
			<label>
				Concurrent connections
				<input
					name="connectionsPerIp"
					type="number"
					min="1"
					max={trafficMax.connectionsPerIp}
					bind:value={connections}
					placeholder="Ingress default"
				/>
			</label>
		</div>
		<small>
			Each ingress replica limits each client IP independently. Short bursts may be allowed.
		</small>
	</details>
	{#if upload != null || timeouts || streaming || limits}
		<button type="button" class="button small" onclick={resetTraffic}>
			Reset traffic settings to defaults
		</button>
	{/if}
</section>

<style>
	.traffic {
		padding-bottom: 12px;
	}
	.section-icon {
		flex-shrink: 0;
	}
	.section-heading p,
	.optional,
	input::placeholder,
	small {
		color: #68748a;
	}
	.field-row {
		margin-bottom: 20px;
	}
	.timeouts {
		grid-template-columns: repeat(3, minmax(0, 1fr));
	}
	details {
		border-top: 1px solid #edf0f3;
	}
	summary {
		display: grid;
		grid-template-columns: auto 1fr auto;
		align-items: center;
		gap: 12px;
		padding: 15px 2px;
		color: #505d74;
		cursor: pointer;
		font-size: 0.83rem;
		font-weight: 550;
	}
	summary::-webkit-details-marker {
		display: none;
	}
	summary::after {
		content: '';
		width: 8px;
		height: 8px;
		border-right: 1.5px solid currentColor;
		border-bottom: 1.5px solid currentColor;
		transform: rotate(45deg);
		margin: -3px 4px 0;
	}
	details[open] summary::after {
		transform: rotate(225deg);
		margin-top: 3px;
	}
	summary:hover,
	.custom {
		color: #6c50bf;
	}
	summary:focus-visible {
		outline: 2px solid #9382ef;
		border-radius: 4px;
	}
	summary span {
		text-align: right;
		font-weight: 400;
		font-size: 0.76rem;
		color: #68748a;
	}
	details > small {
		display: block;
		margin: -10px 0 20px;
		font-size: 0.74rem;
	}
	select {
		appearance: auto;
	}
	button {
		margin: 4px 0 12px;
	}
	@media (max-width: 600px) {
		.field-row {
			grid-template-columns: 1fr;
		}
		summary {
			grid-template-columns: 1fr auto;
			row-gap: 3px;
		}
		summary span {
			grid-row: 2;
			text-align: left;
		}
		summary::after {
			grid-column: 2;
			grid-row: 1 / 3;
		}
	}
</style>
