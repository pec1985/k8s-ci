# Security

This controller can create workloads in its managed namespace. Treat administrator
access and deploy tokens as sensitive. Only trusted operators should use the UI;
this is not a multi-tenant service for untrusted users or images.

Use HTTPS, a strong ADMIN_PASSWORD, a dedicated namespace, and the scoped Role
in the example manifests. Do not grant cluster-admin. Deploy tokens are hashed at
rest, scoped to one app, and revocable. They authorize deployments of arbitrary
digests within that app's configured repository. Administrators can also deploy `:latest` through the UI. Anyone able to move that tag
can change the code a new pod runs. Admin sessions expire after one
day and are invalidated by password changes.

Changing the image repository in Deployments changes which images the existing
deployment token authorizes. Verify the publisher and package permissions before
saving. Rotate the token if the former publisher or pipeline should lose access.
The running workload keeps its current image until the next deployment.

Only authenticated administrators can detach disks or scale replicas. Both actions
check the request origin, Deployment ownership, live digest and ready pods. The
deployment token grants neither action. Launchpad tests the resource version before
patching and keeps uncertain changes locked until verification. It stores operation
state and a hash of the live specification in SQLite. Kubernetes credentials and
Secret values stay outside the operation record.

An administrator can resolve a failed operation after Deployment replacement.
Launchpad requires a different UID, verifies the app-owned workload and ready pods,
then checks the UID and resource version again before releasing the lock. Recovery
performs no Kubernetes writes.

Detaching a disk removes the app’s access to its mounted files. The PVC retains the
data and requires separate operator cleanup. Rollback cannot reattach it. Attached
disks and the controller require a single replica and Recreate.

The bundled Role allows get/create/update on Secrets in the dedicated managed
namespace to support per-app GHCR credentials. The registry form checks ownership
labels and secret type before replacing an existing secret. It never returns token
data or Kubernetes error bodies to the browser and stores only the secret name in
SQLite. Credentials are not validated against GitHub until the image is pulled.
Kubernetes Secrets are base64-encoded, not inherently encrypted; configure encryption
at rest in the cluster. The controller's admin password lives in a separate namespace.

Kubernetes RBAC is namespace-scoped, not label-scoped: the service account technically
can read and update any Secret in its managed namespace. Keep unrelated workloads
and secrets out of that namespace. Other registry credentials can be pre-provisioned
and referenced by name. Registry-secret contents are not versioned by deployment rollback. Environment
variables use immutable per-save Secrets, preserving rollback values. The authenticated
save automatically queues a redeployment for apps with deployment history; Secret
linking and queue insertion are atomic, and active rollouts block environment changes.
If queueing fails, the app keeps its previous Secret reference. The
environment dialog returns values only on explicit load; they are never SSR page data
or SQLite fields. Old environment Secrets are retained and need operator-managed
retention. Grant the bundled Role only in namespaces trusted for app management;
namespace selection does not automatically create namespaces or expand RBAC.

Slack incoming webhook URLs are credentials. Launchpad stores them in an
app-owned `app-<id>-slack` Secret in the app namespace. The app page returns
only the notification status. Disabling clears the webhook data. App deletion
retains the Secret for operator cleanup.

Launchpad validates the URL on save and before delivery, allowing only HTTPS
incoming webhooks on `hooks.slack.com` and `hooks.slack-gov.com`. It rejects
redirects and omits Kubernetes error text from Slack messages. The destination
channel receives deployment metadata, including private image names.

Masking hides values on screen only. The browser still receives the full values.
**Copy all** exposes the current environment values in plain text to the system
clipboard, including any clipboard history or sync tools. Use a trusted device and
clear sensitive entries after use. The dialog keeps pasted changes in memory until
you select **Save variables**. Closing the dialog clears its draft.

## Ingress controls

The community [Ingress NGINX project retired in March 2026](https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/).
Use a maintained controller and verify support for each configured annotation.
Launchpad accepts bounded settings and explicit buffering choices. It does not expose
arbitrary annotations or NGINX snippets. A successful rollout confirms pod availability
and cannot verify ingress policy enforcement. During stateless rollouts, old and
new pods can serve concurrently. Allow for this overlap when revoking credentials.

Large requests and long timeouts can consume connections, memory and temporary disk.
Set application limits too. IP limits depend on trusted client IP forwarding, can
affect multiple users behind a shared address and apply separately on each ingress
replica. Internal traffic can reach the Service directly.

## Local access and reporting

Local auth bypass is opt-in, development-only, and limited to localhost hostnames.
Do not expose the development server to a network. Keep the default Kubernetes-disabled
mode for UI work. Back up SQLite with an online SQLite backup or while the controller
is stopped; copying only the main file while WAL writes are active is not sufficient.

Before publishing, the maintainer should enable GitHub private vulnerability reporting.
Once enabled, report vulnerabilities through the repository's Security tab. Do not
post credentials, deployment tokens, or exploit details in public issues.

Controller self-updates use a separate `SELF_DEPLOY_TOKEN`, an explicit image repository,
and a Role restricted to get/patch on the single controller Deployment. Anyone with
that token can execute images from that repository with the controller's permissions;
store it only in trusted CI. The release workflow runs only from `main`, pins third-party
Actions, and exposes deployment secrets only to its deployment job. Initial installation
and recovery from an unbootable controller release remain operator tasks.
Release builds also update the mutable `latest` image tag; self-updates continue to
use immutable digests.

Workloads for new apps use the validated UI name. Existing apps retain their
legacy resource identity on upgrade. Ownership checks still use the app ID and
managed-by labels; matching a resource name alone does not grant ownership.

App deletion requires typing the exact app name and acknowledging permanent deletion
in Configuration. Active rollouts and controller deletion are blocked. Cleanup removes
owned Ingresses, Services and Deployments; PVCs, certificates and Secrets are retained
for manual operator cleanup. Deployment history and the deploy token are removed.
Failed cleanup keeps the app locked for a deletion retry, including across restarts.
Deleting deployed apps requires Kubernetes connectivity. Existing installations must
update the controller Role to grant delete on Deployments and Services as shown in
`k8s/install.example.yaml`; no delete permission is granted for PVCs or Secrets.

Worker commands are stored in SQLite and revision history. Put credentials in the app environment Secret. The worker receives that Secret and runs with the same container security settings as the web process.
