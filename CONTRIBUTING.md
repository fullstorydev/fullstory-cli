# Contributing

Thanks for helping with the Fullstory CLI. Please open an issue before you start a large change, so we can agree on the approach first.

## Dev setup

You need Node.js 22.12 or newer and pnpm. The repo pins its pnpm version in `package.json`; `corepack enable` picks it up.

```sh
pnpm install
pnpm build
node packages/cli/bin/run.js --help
```

## Checks

| Command              | What it does                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------- |
| `pnpm lint`          | Checks lint, formatting and types. `pnpm lint:fix` fixes what Biome can.                 |
| `pnpm build`         | Type-checks and compiles every package.                                                  |
| `pnpm test`          | Runs the Vitest suites. The CLI tests run the built binary, so build first.              |
| `pnpm docs:generate` | Regenerates [docs/commands.md](docs/commands.md) from the build. CI fails if it's stale. |

## Changesets

Every PR that changes a published package adds a changeset:

```sh
pnpm changeset
```

All `@fullstory/*` packages share one version number.

## Repository layout

```
packages/
  cli/        @fullstory/cli: the fullstory binary. Bundles every plugin
  core/       @fullstory/cli-core: shared base command, exit codes, config
plugins/
  setup/      @fullstory/plugin-setup
  analytics/  @fullstory/plugin-analytics
  sessions/   @fullstory/plugin-sessions
```

## Adding a command

1. Pick the plugin that owns the topic, or read [docs/plugins.md](docs/plugins.md) to add a new one.
2. Add a file under `src/commands/`. The path is the command: `src/commands/sessions/list.ts` is `fullstory sessions list`.
3. Extend `BaseCommand` from `@fullstory/cli-core`.
4. Add a test, run `pnpm docs:generate`, and add a changeset.

## Pointing the CLI at another environment

Set `FULLSTORY_API_URL` to the base URL of the environment you want to use.
