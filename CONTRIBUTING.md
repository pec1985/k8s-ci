# Contributing

Use Bun 1.3.9 or newer. Run `bun install`, then `bun run dev`.
See README.md for local authentication and Kubernetes configuration.

Before proposing a change, run:

```sh
bun run check
bun test
bun run build
```

Format changes with `bun run format`. Include tests for deployment state transitions,
authentication changes, and resource ownership. Tests must use isolated storage and
fake Kubernetes drivers; never run mutation tests against a contributor's default cluster.

Do not commit tokens, kubeconfigs, SQLite databases, private hostnames, or local
cluster overlays. Describe the behavior and validation in your pull request.

The project license must be selected by the maintainer before a public release.
