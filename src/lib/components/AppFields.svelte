<script lang="ts">
	import { defaults, type AppConfig } from '#lib/model.js';
	import TrafficFields from './TrafficFields.svelte';
	let {
		config = defaults,
		values,
		disabled = false,
		identityLocked = false
	}: {
		config?: AppConfig;
		values?: Record<string, unknown>;
		disabled?: boolean;
		identityLocked?: boolean;
	} = $props();
	let fields = $derived({
		...config,
		...values,
		...(identityLocked
			? {
					name: config.name,
					image: config.image,
					namespace: config.namespace,
					storageGi: config.storageGi,
					mountPath: config.mountPath,
					storageClass: config.storageClass
				}
			: {})
	});
</script>

<fieldset {disabled}>
	<section class="panel form-panel">
		<div class="section-heading">
			<span class="section-icon">▦</span>
			<div>
				<h2>Application details</h2>
				<p>Give your app a home in the cluster.</p>
			</div>
		</div>
		<label>
			App name <input
				name="name"
				readonly={identityLocked}
				value={String(fields.name)}
				required
				pattern="[a-z0-9]+(-+[a-z0-9]+)*"
				maxlength="50"
				placeholder="my-webapp"
			/><small>
				{identityLocked
					? 'Locked after the first deployment.'
					: 'Lowercase letters, numbers, and hyphens.'}
			</small>
		</label>
		<label>
			Namespace<input
				name="namespace"
				value={String(fields.namespace)}
				readonly={identityLocked}
				required
				maxlength="63"
				pattern="[a-z0-9]+(-+[a-z0-9]+)*"
				aria-describedby="namespace-help"
			/>
			<small id="namespace-help">
				{identityLocked
					? 'Locked after the first deployment.'
					: 'Must exist and grant the controller access. Locked after the first deployment.'}
			</small>
		</label>
		<div class="field-row image-port">
			<label>
				Docker registry path <input
					name="image"
					readonly={identityLocked}
					value={String(fields.image)}
					required
					placeholder="ghcr.io/your-org/your-app"
					spellcheck="false"
				/><small>
					{identityLocked
						? 'Change the repository or choose a version in Deployments.'
						: 'Repository only. Choose :latest or a digest in Deployments.'}
				</small>
			</label><label>
				Container port<input
					name="port"
					type="number"
					value={Number(fields.port)}
					required
					min="1"
					max="65535"
				/><small>The port your application listens on.</small>
			</label>
		</div>
	</section>
	<TrafficFields {fields} />
	<section class="panel form-panel">
		<div class="section-heading">
			<span class="section-icon">◫</span>
			<div>
				<h2>Compute resources</h2>
				<p>Requests reserve capacity. Limits cap each container’s usage.</p>
			</div>
		</div>
		<label class="replicas-field">
			Replicas<input
				name="replicas"
				type="number"
				value={Number(fields.replicas)}
				min="1"
				max="50"
				required
			/>
			{#if identityLocked}
				<input type="hidden" name="savedReplicas" value={config.replicas} />
				<small>Applies on the next deployment. Use Scale replicas for an immediate change.</small>
			{/if}
		</label>
		<div class="resource-grid">
			<div>
				<h3>CPU <span class="optional">millicores · 1000m = 1 core</span></h3>
				<div class="field-row">
					<label>
						Request<input
							name="cpuRequest"
							type="number"
							value={Number(fields.cpuRequest)}
							min="1"
							max="16000"
							required
						/>
					</label><label>
						Limit<input
							name="cpuLimit"
							type="number"
							value={Number(fields.cpuLimit)}
							min="1"
							max="16000"
							required
						/>
					</label>
				</div>
			</div>
			<div>
				<h3>Memory <span class="optional">MiB</span></h3>
				<div class="field-row">
					<label>
						Request<input
							name="memoryRequest"
							type="number"
							value={Number(fields.memoryRequest)}
							min="16"
							max="65536"
							required
						/>
					</label><label>
						Limit<input
							name="memoryLimit"
							type="number"
							value={Number(fields.memoryLimit)}
							min="16"
							max="65536"
							required
						/>
					</label>
				</div>
			</div>
		</div>
	</section>
	<section class="panel form-panel">
		<div class="section-heading">
			<span class="section-icon">▣</span>
			<div>
				<h2>Persistent disk <span class="optional">Optional</span></h2>
				<p>Keep files across deployments and pod restarts.</p>
			</div>
		</div>
		<div class="field-row">
			<label>
				Disk size (GiB)<input
					name="storageGi"
					type="number"
					min="0"
					max="10240"
					required
					value={Number(fields.storageGi)}
					readonly={identityLocked}
				/><small>0 disables storage. A persistent disk requires one replica.</small>
			</label>
			<label>
				Mount path<input
					name="mountPath"
					value={String(fields.mountPath)}
					required
					readonly={identityLocked}
					placeholder="/data"
				/><small>Directory inside the container.</small>
			</label>
		</div>
		<label class="storage-class">
			Storage class <span class="optional">Optional</span><input
				name="storageClass"
				value={String(fields.storageClass)}
				readonly={identityLocked}
				placeholder="Cluster default"
			/><small>
				{identityLocked
					? 'Storage settings are locked after the first deployment.'
					: 'Uses the cluster default when blank. Storage settings lock after the first deployment.'}
			</small>
		</label>
	</section>
	<section class="panel form-panel">
		<div class="section-heading">
			<span class="section-icon">⚙</span>
			<div>
				<h2>Runtime settings</h2>
				<p>Connect a private registry and customize readiness checks.</p>
			</div>
		</div>
		<div class="field-row">
			<label>
				Image pull secret <span class="optional">Optional</span><input
					name="pullSecret"
					value={String(fields.pullSecret)}
					placeholder="ghcr-credentials"
				/><small>
					Existing secret name, or configure GitHub credentials after creating the app.
				</small>
			</label><label>
				Health check path <span class="optional">Optional</span><input
					name="healthPath"
					value={String(fields.healthPath)}
					placeholder="/health"
				/><small>Uses a TCP readiness check when left blank.</small>
			</label>
		</div>
		<label>
			Background worker command <span class="optional">Optional</span>
			<textarea
				name="workerCommand"
				rows="3"
				maxlength="4096"
				spellcheck="false"
				value={String(fields.workerCommand ?? '')}
				placeholder="bun&#10;scripts/worker.ts"></textarea>
			<small>
				Enter the executable on the first line and each argument on its own line. Leave empty to
				disable the worker. Each replica runs one worker with the app image, environment, and
				compute settings.
			</small>
		</label>
	</section>
</fieldset>

<style>
	.image-port {
		grid-template-columns: 2fr 1fr;
	}
	@media (max-width: 600px) {
		.image-port {
			grid-template-columns: 1fr;
		}
	}
	.storage-class {
		margin-top: 20px;
		margin-bottom: 0;
	}
</style>
