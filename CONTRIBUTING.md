# Contributing

Use Bun 1.3.9 or newer. Run `bun install`, then `bun run dev`.
See README.md for local authentication and Kubernetes configuration.

Before proposing a change, run:

```sh
bun run check
bun test
bun run build
bun run test:smoke
```

Format changes with `bun run format`. Include tests for deployment state transitions,
authentication changes, and resource ownership. Tests must use isolated storage and
fake Kubernetes drivers; never run mutation tests against a contributor's default cluster.
When changing rollouts, test single-replica availability, readiness timing, the
preStop hook and named Service ports. Keep persistent apps on Recreate.
For **Detach disk** and **Scale replicas**, test live digest verification with stale
tag history, ownership, resource-version conflicts, lost responses, restart recovery
and overlapping CI requests. Check that detach removes the mount and volume while
retaining the PVC, and that scaling patches only replicas. Verify old disk snapshots
cannot reattach storage or restore multiple writers. Use fake clients and temporary SQLite.
Test mismatched bare runtime digests across replicas and administrator recovery after
Deployment replacement. Verify that retries never replay the patch on a new UID and
that recovery unlocks only a verified saved or requested state.
Environment saves must atomically link the Secret reference and queue a redeployment
when an image is available, retaining version checks and active-rollout protection.
Compare stored configuration by value because migrations can change JSON field order.

Use fake Secret clients and HTTP responses when testing Slack notifications.
Cover ownership, webhook validation, rotation, disabling, terminal rollout
states and repeated reconciliation. Keep webhook URLs out of page data, logs,
SQLite and deployment snapshots.

Keep the environment editor and the save endpoint on the same validation schema.
Check that reopening the dialog masks all values and toggling **Show values** preserves edits.
Test bulk changes with dummy values, including multiline round trips and merges that
exceed the combined limits. Keep clipboard operations in the browser.

Traffic settings are optional in app records and deployment snapshots. Cover old
snapshots, clearing overrides, rollback and domainless apps when changing them.
Generate only explicitly supported annotations and preserve HTTPS and cert-manager settings.

Do not commit tokens, kubeconfigs, SQLite databases, private hostnames, or local
cluster overlays. Describe the behavior and validation in your pull request.

Manual deployments support the configured repository’s `:latest` tag. Keep the CI API,
controller self-updates, and rollback targets pinned to digests.

Keep repository changes in the dedicated administrator action. Test stale forms,
active rollouts, controller and deletion locks, and revisions from previous repositories.
Ordinary configuration saves and rollbacks must preserve the repository lock.

Release builds from `main` publish both `sha-<commit>` and `latest` image tags.
Validate workflow changes with `actionlint`; self-deployment uses the image digest.

This project is licensed under the [MIT License](LICENSE).

Resource naming changes must preserve legacy workload names and PVC references.
New workloads use the UI name; credential Secrets remain ID-based. Test both
naming modes without a live cluster.

App deletion requires typing the exact app name and acknowledging permanent deletion
in Configuration. Active rollouts and controller deletion are blocked. Cleanup removes
owned Ingresses, Services and Deployments; PVCs, certificates and Secrets are retained
for manual operator cleanup. Deployment history and the deploy token are removed.
Failed cleanup keeps the app locked for a deletion retry, including across restarts.
Deleting deployed apps requires Kubernetes connectivity. Existing installations must
update the controller Role to grant delete on Deployments and Services as shown in
`k8s/install.example.yaml`; no delete permission is granted for PVCs or Secrets.

When changing worker support, cover both single-container and worker-enabled revision snapshots. Keep Service traffic, web probes, and the persistent disk mount scoped to the web container.
