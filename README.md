# Launchpad

A small, self-hosted Kubernetes deployment controller. Configure an app, push a
container image from GitHub Actions, and deploy it with one authenticated HTTP request.

Built with SvelteKit 3, TypeScript, Bun, and SQLite. Licensed under the [MIT License](LICENSE).

## What it does

- Lists applications and their latest deployment status.
- Configures namespace, image repository, optional domain, replicas, port, CPU/memory requests
  and limits, image pull secret, optional persistent disk, and health endpoint.
- Creates Deployments and ClusterIP Services in each app’s selected namespace.
- Adds NGINX Ingress and Let’s Encrypt TLS through an existing cert-manager issuer.
- Sets per-app upload limits, proxy timeouts, streaming and per-IP limits.
- Accepts per-app tokens and immutable image digests from CI.
- Persists a deployment queue and resumes interrupted reconciliation after restart.
- Tracks rollout success/failure and keeps configuration snapshots for rollback.
- Streams stdout/stderr from a selected pod, including previous-container logs.
- Protects the UI with an admin password and expiring sessions.
- Edits or pastes environment variables in a dialog, storing versioned Kubernetes Secrets for rollback.

## Local development

Requires **Bun 1.3.9+** and **Node 22.12+** (Node 24 recommended for the build).
Bun runs the application and SQLite. The Node adapter generates the server bundle
under Node because the installed Bun/SvelteKit worker combination exits early during
build analysis. The resulting server is executed with Bun.

```sh
bun install --frozen-lockfile
cp .env.example .env
```

Set `ADMIN_PASSWORD` in `.env` to a strong value of at least 16 characters, then:

```sh
bun run dev
```

Open the printed localhost URL. For UI-only development, you can instead set
`DEV_AUTH_BYPASS=true` in `.env`. Bypass only works in development on localhost;
production always requires authentication. Never expose a bypassed dev server.

`KUBERNETES_ENABLED=false` is the default. Apps can be created and edited without a
cluster, but deployments and logs remain disabled. No sample apps or fake deployments
are inserted. Local data is stored in ignored `data/ci.sqlite`.

For an explicitly selected development cluster, set `KUBERNETES_ENABLED=true` and
`K8S_KUBECONFIG` to the kubeconfig path. The app deliberately does not load your default
kubeconfig automatically. Inside Kubernetes it uses its service account instead.

## Verification

```sh
bun run check
bun test
bun run build
bun run test:smoke
```

Unit tests use an in-memory database and fake Kubernetes drivers. HTTP smoke tests
start the built server on `127.0.0.1:15174` with a temporary database and Kubernetes
disabled. They verify authentication, CSRF, create/edit validation, token rotation,
production auth enforcement, and logout. No tests mutate a cluster.

To inspect the production build locally, set `ORIGIN=http://localhost:3000`, configure
`ADMIN_PASSWORD`, and run `bun start`.

## Kubernetes setup

`k8s/install.example.yaml` is a reviewable example, **not an automatically run installer**.
It assumes an existing NGINX ingress controller, cert-manager, a ready `letsencrypt-prod`
ClusterIssuer using HTTP-01, and a default persistent StorageClass.

Before deploying manually:

1. Build and push the image from `Dockerfile`; replace the example image reference.
2. Set the Ingress hostname and `ORIGIN` to your HTTPS URL. DNS must reach the ingress.
3. Provision the `launchpad-admin` Secret in namespace `launchpad` with key `password`.
   Do not put plaintext credentials into the example manifest or commit them.
4. Review the namespace-scoped Role and storage settings. The controller's namespace
   is separate from the default workload namespace (`launchpad-apps`). For additional
   app namespaces, provision them and install the same Role and RoleBinding in each,
   keeping the binding subject as the controller ServiceAccount in `launchpad`.
5. For private GHCR images, configure the GitHub username and token in the app editor.
   For other registries, provision a pull secret in the managed namespace and enter
   its name. The controller image itself needs a separately provisioned pull secret.
6. Review and apply the customized manifest yourself when ready.

Keep exactly **one controller replica/process**, using the `Recreate` strategy and a
persistent volume for `/data`. The example also sets `NODE_EXTRA_CA_CERTS` to the
mounted service-account CA so Bun verifies Kubernetes API TLS. SQLite WAL data must not be shared between active
controller processes. Hostpath storage is tied to its node; plan backups accordingly.
Private configuration belongs in ignored `k8s/local/` or an external secret manager.

The controller Role has access to Deployments, Services, Ingresses, Pods and pod logs
and can get/create/update Secrets in each namespace where it is bound. It cannot provision
namespaces or issuers. The registry credentials form only modifies its app-owned secret.
It refuses to modify resources without matching ownership labels. Generated resource names use stable app IDs.

## App identity and namespace

Choose a namespace when creating an app. `K8S_NAMESPACE` supplies the default, not a
restriction. The namespace must already exist and have the controller RoleBinding;
the app does not create namespaces or grant itself cluster-wide permissions.

The server locks the name and namespace when the first deployment is queued, even
if that rollout fails. Draft apps can edit the image repository in Configuration.

To move an existing app after a registry or owner rename, open **Deployments →
Change repository**. Enter the new path (for example `ghcr.io/new-owner/app`)
without a scheme, tag or digest and select **Save repository**. Wait for any active
rollout to finish first. Saving preserves the running workload, app ID, deployment
token, environment and revision history. A registry host change unlinks the image
pull secret without deleting it. Verify access to the new package, then deploy its
digest or rerun the CI deployment job. Only revisions from the current repository
can be redeployed or rolled back.

Changing a draft's namespace clears its pull-secret and environment-secret references.
Reconfigure them in the new namespace. Existing Secrets are not moved or deleted.
Changing `K8S_NAMESPACE` does not move existing apps: apps and revisions store their
namespace. Legacy records without a namespace are backfilled once with the configured
default, so set it to the old deployment namespace before first starting this version.

## Traffic and uploads

Open **Configuration → Traffic & uploads** and set a domain. For an API that accepts
a 25 MiB file, try **26 MiB** as the upload limit to leave room for multipart data.
The limit covers the entire HTTP request body, including every file and form field.
Check the limits in your application and any upstream proxies as well.

| Setting        | What it controls                                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Upload limit   | Maximum request body, 1–10,240 MiB. Oversized requests can receive HTTP 413.                                                                      |
| Proxy timeouts | Time to connect to the app (1–75 seconds) and time between sends or reads (1–3,600 seconds each).                                                 |
| Streaming      | Stream requests to process uploads as they arrive. Stream responses for server-sent events or live output. Each direction can also use buffering. |
| Per-IP limits  | Requests per second (1–10,000) and concurrent connections (1–65,535) per client IP on each ingress replica. Short bursts may be allowed.          |

Save and deploy to apply changes. Clear an individual field or select **Ingress default**
to remove its override. **Reset traffic settings to defaults** clears all eight overrides
and keeps the domain. Rollback restores the selected revision’s settings. Apps without
a domain retain their settings for later and have no Ingress. Internal Service traffic
bypasses these controls.

These settings use the [ingress-nginx annotations](https://kubernetes.github.io/ingress-nginx/user-guide/nginx-configuration/annotations/).
Check that the controller behind `K8S_INGRESS_CLASS` supports them. Other controllers
may ignore them. See [SECURITY.md](SECURITY.md) for controller maintenance and limits.

## Background workers

In **Configuration → Runtime settings → Background worker command**, enter the
executable on the first line and each argument on its own line. For example:

```text
bun
scripts/worker.ts
```

Save the configuration and deploy an image that contains the worker. Each pod runs one
`app` container and one `worker` container using the same image reference, environment
Secret, and per-container CPU and memory settings. The Service, web probes, and
optional persistent disk target the web container. Rolling updates can briefly run
old and new workers together. Select a pod and **Background worker** in **Logs** to see
its output. Clear the command and deploy to remove the worker. Rolling back restores
the selected revision’s worker configuration.

## Persistent storage

Set **Persistent disk → Disk size (GiB)** to allocate a volume; `0` leaves storage disabled.
Choose the container mount path (default `/data`) and optionally a StorageClass. The
cluster's default class is used when blank. The controller creates a ReadWriteOnce PVC
before the Deployment and mounts it with filesystem group 1000.

Apps with a persistent disk require one replica and use `Recreate`, so upgrades have a
brief outage and never run overlapping writers. Disk size, mount path and StorageClass
lock after the first queued deployment. Automatic resizing and shrinking are not supported.
PVCs have no Deployment owner reference and are retained across updates and rollbacks;
rollback never restores filesystem contents. Back up application data independently.
The namespace Role requires get/create/patch on PersistentVolumeClaims. Storage availability
and actual capacity enforcement depend on the cluster's storage provisioner.

## Detaching a disk and scaling replicas

Open an ordinary app’s **Configuration** and use the controls in **Deployment overview**.
Both actions require an administrator, Kubernetes access and a settled, app-owned
Deployment. Launchpad checks the live container images and ready pods against the
configured repository and SHA-256 digest. Every container must report the full image
reference or the exact digest, including when the runtime reports a bare SHA-256 ID.
A successful history entry can be stale.
If the running image is mutable, missing or inconsistent, the action stops. Check
the live workload and resolve the discrepancy before retrying.

1. **Detach disk** requires explicit confirmation that the app can run without the
   mounted files. The replacement pod loses access to the mount. Launchpad keeps
   the PVC and data, switches to RollingUpdate with zero unavailable replicas and
   verifies the mount and volume are gone. This needs capacity for one extra pod.
   The new history entry records the live digest. Earlier disk revisions remain
   visible but cannot be rolled back. The app ID, Service, credentials and CI token
   stay in place.
2. **Scale replicas** accepts 1–50 replicas for a diskless app. It changes only
   the live replica count. Existing pods keep their template and image. Scaling
   down removes excess pods. Each replica also runs a configured worker. The
   verified count becomes the default for future deployments. Other saved changes
   still apply on the next deployment.

The overview shows progress and errors. Launchpad serializes these operations with
deployments, including CI requests, and records an intent before patching Kubernetes.
It checks the live generation after a restart or lost response. A failed preflight
leaves the app editable. If a patch may have taken effect, inspect the live workload
and retry the same action to finish verification before making other changes.

If Kubernetes replaced the Deployment, inspect it and select **Verify replacement**
in **Deployment overview**. Launchpad checks ownership, revision, disk state, image
digests and readiness without patching the replacement. If it matches the requested
result, Launchpad saves that result. If it matches the saved settings, Launchpad
releases the lock and keeps those settings. For other states, restore the saved or
requested workload settings before verifying again.

## Environment variables

On the app page, select **Environment variables** to add, edit, or remove variables.
Values are masked each time the dialog opens. Check **Show values** to reveal them
or edit multiple lines. Use **Paste variables** or paste directly into the open dialog. Paste into a **Value**
field to edit just that value. A list has one assignment per line.

```text
LOG_LEVEL=info
API_URL=https://api.example.com/search?sort=name
OPTIONAL_LABEL=
```

Review the count and names of updates, then choose **Apply to list**. Matching names
replace values in place and new names are appended. Other variables stay unchanged.
Only **Save variables** sends the list to the server. **Copy all** copies the current
list, including unsaved edits and secret values. If the browser blocks clipboard
access, select and copy the displayed text manually.

Blank lines and lines beginning with `#` are ignored. The first `=` separates the
name from the value. Additional `=` signs, inline `#` characters and spaces in values
are preserved. Double-quoted values use JSON escapes, so `MESSAGE="first\nsecond"`
stores two lines. Copying escapes multiline values automatically. There is no shell
expansion. Invalid lines and duplicate names within a paste block the entire paste.

Saving automatically queues a redeployment, including when removing variables. It uses
the latest successful image from the configured repository (or its latest attempted
image if none succeeded) with the current app settings. Without a matching revision,
variables are saved for the next deployment. Apps created before the workload naming change keep their original
workload name during this redeployment. Wait for any active rollout to finish before saving.

Values are stored in immutable, versioned Kubernetes Secrets in the app namespace.
SQLite stores only the secret reference. Containers receive them via `envFrom`.
Rollback restores the secret reference from the selected revision. Removing every
variable clears the reference for the next deployment; old Secrets are retained for
rollback and are not automatically pruned. Kubernetes storage encryption and access
controls apply as described in SECURITY.md.

Names use letters, digits and underscores, cannot start with a digit, and must be
unique. Limits are 100 variables, 8 KiB per value and 64 KiB total. Empty and multiline
values are supported. Concurrent changes return a conflict instead of silently
replacing newer settings. The authenticated dialog loads values only when opened;
values are never included in server-rendered pages or deployment history.

Saving is disabled without Kubernetes; the local dialog can still be inspected and
edited without persisting credentials.

## Slack deployment notifications

Open the app’s **Configuration → Slack notifications**, paste a Slack incoming
webhook URL and select **Save webhook**. The controller needs Kubernetes Secret
access in the app namespace and outbound HTTPS access to Slack. Saving replaces
the previous URL immediately. Select **Disable** to clear it.

Launchpad sends one message when a deployment or rollback succeeds or fails,
including rollout timeouts. The message includes the app, namespace, image,
revision ID and commit SHA when available. Delivery is best effort. A failed
request is logged without the URL and leaves the deployment result intact.

The webhook lives in the app’s namespace. Changing a draft’s namespace switches
which Secret Launchpad reads. Returning to the original namespace restores its
previous setting.

## Private GitHub Container Registry images

After creating an app with a `ghcr.io/owner/image` repository, open **Configuration →
GitHub Container Registry** and enter:

- Your GitHub username (the token owner, not an organization name).
- A **personal access token (classic)** with `read:packages`. The account needs access
  to the package; authorize the token for organization SSO when required.

Public GHCR images can be pulled anonymously. See the
[GitHub authentication documentation](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry#authenticating-to-the-container-registry).

Saving creates or updates an app-owned `kubernetes.io/dockerconfigjson` Secret in the
managed namespace and selects it as the app's image pull secret. SQLite stores only
the secret name. The token is never returned to the browser or stored in deployment
history. Saving again rotates the stored credentials; package permissions are checked
when Kubernetes pulls the image, not when saving the secret. Rotation affects all pods
referencing that secret, including rollbacks. Deploy a version after initially linking it.
Kubernetes Secrets are base64-encoded, not inherently encrypted; configure cluster
storage encryption and appropriate access controls for production.

Credential saving is disabled in local mode, so UI inspection needs no GitHub token.
The bundled Role requires `get`, `create`, and `update` on Secrets in the dedicated
managed namespace. No cluster RBAC changes happen automatically.

There are three separate credentials: the GHCR token lets Kubernetes **pull** images;
GitHub Actions' built-in `GITHUB_TOKEN` lets the build **push** images; Launchpad's
per-app `DEPLOY_TOKEN` authorizes the **deployment request**.

## This repository's build and self-deployment workflow

`.github/workflows/deploy.yml` runs on pushes to `main` or manual dispatch from `main`.
It runs the checks, builds the Docker image for `linux/amd64`, publishes
`ghcr.io/<lowercase-owner>/<lowercase-repository>` with both `sha-<commit>` and `latest`
tags, and deploys the resulting immutable digest through this running service.
Change `platforms` for another architecture.
Third-party Actions are pinned to verified commit SHAs. Publishing uses GitHub's built-in
`GITHUB_TOKEN` with `packages: write`; no separate registry API key is required for CI.

Configure **repository Actions secrets** (never commit values):

| GitHub secret  | Value                                                                |
| -------------- | -------------------------------------------------------------------- |
| `DEPLOY_URL`   | Controller HTTPS origin or domain, e.g. `https://ci.example.com`     |
| `DEPLOY_TOKEN` | Same random token configured as the controller's `SELF_DEPLOY_TOKEN` |

The deploy token must be at least 32 characters and must be distinct from the admin
password and app deployment tokens. No app ID is needed for self-updates. Without both
secrets, the workflow publishes only; with only one configured, the deploy job fails.
PRs run checks only, with no deployment secrets or package-write permissions. Forks can
publish under their own repository namespace when Actions is enabled; without deployment
secrets, they never call a deployment endpoint. Package visibility is controlled in GHCR;
make it public if anonymous pulls are desired, or configure a controller image pull secret.

**Bootstrap once manually:** publish the initial image without deployment secrets, then
install the controller with persistent storage, one replica and `Recreate`. Set
`SELF_IMAGE_REPOSITORY` to the repository above, and supply a random `self-deploy-token`
key in the controller's `launchpad-admin` Kubernetes Secret. Set the matching GitHub
`DEPLOY_TOKEN` and your `DEPLOY_URL`. The example manifest supplies `POD_NAMESPACE`
through the downward API and a Role allowing get/patch only on the controller Deployment.
If renamed, also set `SELF_DEPLOYMENT_NAME` and `SELF_CONTAINER_NAME`, and update the Role's
`resourceNames`. No workflow or application code provisions these permissions automatically.

An existing controller can be registered in the application list using the explicit
`scripts/register-controller.ts` bootstrap script. It verifies the running deployment,
backs up SQLite, and records the app and its initial successful deployment. Supply JSON
on stdin with `config`, immutable `image`, `commitSha`, and a newly generated 32-byte
base64url `secret`. Run it inside the controller pod with its runtime environment;
bundle it for Bun first if source files are not in the image. Keep input and bundles
in ignored local storage. Registration is deliberately not part of the Add app form.

Registered controllers have a dedicated page with live status, logs, and self-update
history. Their configuration cannot be changed using normal app actions. Once registered,
the database token hash replaces `SELF_DEPLOY_TOKEN` for authentication; synchronize
GitHub's `DEPLOY_TOKEN` with the new secret. Rotation on the controller page invalidates
the old token immediately and requires updating GitHub again. The bootstrap environment
token is only used before registration. Controller rollback remains a manual Kubernetes
operation and does not restore database contents.

Subsequent releases call `POST /api/self/deploy` with a bearer token, commit SHA, image digest,
and `Idempotency-Key`. A dedicated durable queue patches only the configured container image
and revision annotation, retaining the existing PVC, ServiceAccount, environment, resources,
and networking. It refuses rolling updates, multiple replicas, or a database without a PVC.
This deliberately uses a separate path from ordinary managed app deployments.

The workflow retries uncertain submissions with the same idempotency key and tolerates
service downtime while polling `GET /api/self/deployments/<id>`. A restarted controller
resumes its SQLite queue. If the new controller image cannot start, it cannot repair itself:
use Kubernetes to restore the previous image. The status endpoint exposes `previousImage`
when the controller is reachable. Keep database backups for incompatible schema migrations.
No code here automatically rolls back the controller or its database.

## GitHub Actions for managed apps

See [`examples/github-actions.yml`](examples/github-actions.yml) for a build/push/deploy
workflow that waits for rollout completion. Set repository secrets `DEPLOY_URL` and
`DEPLOY_APP_ID`, and secret `DEPLOY_TOKEN` from the app's **Pipeline** tab. Generate or
rotate a token there; it is shown once and only its hash is stored.

```http
POST /api/apps/<app-id>/deploy
Authorization: Bearer <app-deploy-token>
Content-Type: application/json

{
  "image": "ghcr.io/your-org/your-app@sha256:<64-hex-character-digest>",
  "commitSha": "abc1234"
}
```

The repository must exactly match the saved app configuration. Mutable tags are rejected.
A valid request returns `202` with `id`, `status`, and a relative `statusUrl`.
Poll `GET /api/deployments/<id>` with the same token until `succeeded` or `failed`.
A concurrent deployment for the same app returns `409`; a disabled controller returns
`503`. A token for another app cannot access this app's rollout status.

The webhook token authorizes starting workloads from the configured repository; it is
not a credential to be embedded in the deployed application. Store it only in trusted CI.

## Rollouts and rollback

In **Deployments**, use the prefilled `:latest` tag or enter a full image digest.
**Redeploy** queues the last attempted image with the currently saved configuration.
Each rollout creates new pods that check the registry again. With `:latest`, the tag
can point to a different build each time a pod starts.

Each deployment snapshots the image reference and full app configuration. A successful
digest-pinned revision can be rolled back from **Deployments**. Rollback is a new, audited deployment
using the old snapshot; on success, that snapshot becomes the app's saved configuration.
The snapshot must match the current disk settings. Attached disks always require
one replica and Recreate. A rollback cannot reattach a detached PVC.
The controller preserves pending work across restarts, retries API failures, and fails
jobs that exceed ten minutes.

Stateless rollouts need capacity for one extra pod. Kubernetes keeps the existing
replicas available until a replacement has stayed ready for 10 seconds. Each new
stateless app container also waits 5 seconds before shutdown so ingress can stop
routing to it. This delay applies when that container is retired on a later rollout.
It requires the native preStop sleep action (enabled by default since Kubernetes 1.30).
The Service resolves the named HTTP port per pod, even when revisions use different ports.

Set an HTTP health path that returns success only when the app can serve requests.
Without one, the TCP probe only checks that the port accepts connections. Traffic
can reach a pod as soon as it passes readiness. Persistent apps still use Recreate
and have downtime while the replacement starts.

Retain old digests in the registry. Rollback does **not** undo database migrations,
external state, or data changes. Registry credentials are referenced, not versioned. Environment-variable Secrets are versioned.
TLS issuance is asynchronous: rollout success means replicas are available, not that
DNS or certificate issuance has completed. Failed rollouts require operator inspection
and manual retry/rollback; automatic rollback is not implemented.

## Configuration

| Variable             | Default            | Purpose                                      |
| -------------------- | ------------------ | -------------------------------------------- |
| `ADMIN_PASSWORD`     | unset              | UI password; at least 16 characters          |
| `DATABASE_PATH`      | `./data/ci.sqlite` | Persistent SQLite path                       |
| `KUBERNETES_ENABLED` | `false`            | Explicitly enable Kubernetes operations      |
| `K8S_KUBECONFIG`     | unset              | Required outside Kubernetes when enabled     |
| `K8S_NAMESPACE`      | `launchpad-apps`   | Default namespace for new apps               |
| `K8S_INGRESS_CLASS`  | `nginx`            | App ingress class                            |
| `K8S_CLUSTER_ISSUER` | `letsencrypt-prod` | Existing cert-manager ClusterIssuer          |
| `ORIGIN`             | adapter-derived    | Set to the public HTTPS origin in production |
| `DEV_AUTH_BYPASS`    | `false`            | Opt-in localhost development access          |

## Current scope

This first version manages single-container apps for trusted operators. It does not
import existing deployments, delete apps, provision DNS, provide multi-user RBAC, or act as a multi-tenant platform.
The app list shows recorded rollout status; pod readiness in the editor reflects live
Kubernetes state. Logs retain a bounded in-browser buffer and reconnect manually after
five minutes or a pod restart. Historical logs are not stored in SQLite.

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). Enable private vulnerability reporting before publishing the repository.

New apps use their UI name for Kubernetes Deployments, Services, and Ingresses,
with `-data` and `-tls` suffixes for disks and certificates. Existing apps retain
their `app-<id>` resource names across upgrades and rollbacks to preserve workload
and disk identity. Credential Secrets retain ID-based names. Names starting with a number use an
`app-` prefix (for example, `123-api` becomes `app-123-api`) for Kubernetes Service
compatibility.

App deletion requires typing the exact app name and acknowledging permanent deletion
in Configuration. Active rollouts and controller deletion are blocked. Cleanup removes
owned Ingresses, Services and Deployments; PVCs, certificates and Secrets are retained
for manual operator cleanup. Deployment history and the deploy token are removed.
Failed cleanup keeps the app locked for a deletion retry, including across restarts.
Deleting deployed apps requires Kubernetes connectivity. Existing installations must
update the controller Role to grant delete on Deployments and Services as shown in
`k8s/install.example.yaml`; no delete permission is granted for PVCs or Secrets.
