## Public repository and open-source intent

This project is intended to be published as an open-source, self-hosted Kubernetes
CI controller. Treat every tracked file and Git commit as public. Preserve the
existing Svelte instructions below.

- Keep code, documentation, manifests, screenshots, and examples generic. Never add
  a maintainer's private domains, cluster addresses, local paths, registry credentials,
  kubeconfig contents, real tokens, or application data to tracked files.
- Keep local configuration in ignored `.env` files or `k8s/local/`, and SQLite data
  in ignored `data/`. Use `.env.example` only for empty values or obvious placeholders.
  Never force-add secrets. Review staged files and history before publishing; adding
  a path to `.gitignore` does not remove it from earlier commits.
- The actual release workflow takes `DEPLOY_URL` and `DEPLOY_TOKEN` from GitHub Actions
  secrets. Use the built-in `GITHUB_TOKEN` for GHCR publishing. Do not bake deployment
  secrets into images, build arguments, artifacts, URLs, or logs. Keep PR checks
  separate from publishing/deployment and retain pinned third-party Action SHAs.
- Preserve safe defaults: Kubernetes operations disabled locally, explicit kubeconfig
  selection outside the cluster, and no production authentication bypass. Do not
  deploy, push images, change cluster resources, or publish a repository unless the
  user explicitly requests that action. Tests use temporary storage and fake clients.
- Namespace is chosen per app and locks with name/image repository after its first
  queued deployment. Persistent disk settings also lock then; persistent apps require
  one replica and Recreate. Preserve PVCs and never imply rollback restores disk data.
- Registry and environment credentials live in Kubernetes Secrets, not SQLite or SSR
  page data. Preserve ownership checks, scoped RBAC, versioned environment secrets,
  and server-side enforcement of immutable fields.
- Controller self-updates must use the dedicated self-update path, preserving its
  persistent database, service account, and runtime configuration. Retain idempotent
  requests, restart-safe queue handling, and the one-replica/Recreate checks. Registered
  controller entries use the dedicated controller page and database token hash; block
  normal app mutations for them. Never import the controller as an ordinary managed app.
  Keep GitHub DEPLOY_TOKEN synchronized when rotating its API secret.
- Maintain README.md, CONTRIBUTING.md, and SECURITY.md alongside behavior changes.
  The maintainer selected the MIT License. Preserve the root LICENSE file and its
  copyright notice, and keep package metadata and documentation consistent with it.
- Describe release maturity accurately. At initial implementation, type checks,
  unit tests, production build, HTTP smoke tests, and workflow lint passed. A real
  container build and live Kubernetes deployment were not verified. Do not present
  these checks as a complete security audit or claim production hardening.

Use Bun for dependencies and runtime, with Node available for the SvelteKit build.
For substantive changes run `bun run check`, `bun test`, `bun run build`, and
`bun run test:smoke`. Validate workflow edits with actionlint. Run only checks relevant
to a small documentation or styling change; never use a live cluster as a test fixture.

---

## Project Configuration

- **Language**: TypeScript
- **Package Manager**: bun
- **Add-ons**: prettier, tailwindcss, sveltekit-adapter, ai-tools

---

You are able to use the Svelte MCP server, where you have access to comprehensive Svelte 5 and SvelteKit documentation. Here's how to use the available tools effectively:

## Available Svelte MCP Tools:

### 1. list-sections

Use this FIRST to discover all available documentation sections. Returns a structured list with titles, use_cases, and paths.
When asked about Svelte or SvelteKit topics, ALWAYS use this tool at the start of the chat to find relevant sections.

### 2. get-documentation

Retrieves full documentation content for specific sections. Accepts single or multiple sections.
After calling the list-sections tool, you MUST analyze the returned documentation sections (especially the use_cases field) and then use the get-documentation tool to fetch ALL documentation sections that are relevant for the user's task.

### 3. svelte-autofixer

Analyzes Svelte code and returns issues and suggestions.
You MUST use this tool whenever writing Svelte code before sending it to the user. Keep calling it until no issues or suggestions are returned.

### 4. playground-link

Generates a Svelte Playground link with the provided code.
After completing the code, ask the user if they want a playground link. Only call this tool after user confirmation and NEVER if code was written to files in their project.
