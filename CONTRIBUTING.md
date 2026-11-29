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
Environment saves must atomically link the Secret reference and queue a redeployment
when an image is available, retaining version checks and active-rollout protection.

Do not commit tokens, kubeconfigs, SQLite databases, private hostnames, or local
cluster overlays. Describe the behavior and validation in your pull request.

This project is licensed under the [MIT License](LICENSE).
