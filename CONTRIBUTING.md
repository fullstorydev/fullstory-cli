# Contributing

Thanks for helping with the Fullstory CLI. Please open an issue before you start a large change, so we can agree on the approach first.

## Dev setup

You need Node.js 22.18 or newer and pnpm. The repo pins its pnpm version in `package.json`; `corepack enable` picks it up.

```sh
pnpm install
pnpm build
node packages/cli/bin/run.js --help
```

## Checks

| Command              | What it does                                                                                        |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| `pnpm lint`          | Checks lint, formatting and types. `pnpm lint:fix` fixes what Biome can.                            |
| `pnpm build`         | Type-checks and compiles every package. After renaming or deleting a file, `pnpm clean` first.      |
| `pnpm test`          | Runs the Vitest suites. Tests run against the build, so build first.                                |
| `pnpm docs:generate` | Rebuilds from clean, then regenerates [docs/commands.md](docs/commands.md). CI fails if it's stale. |

## Changesets

Every PR that changes a published package adds a changeset:

```sh
pnpm changeset
```

All `@fullstory/*` packages share one version number.

## Repository layout

```
packages/
  cli/        @fullstory/cli: the fullstory binary, login, logout and auth status. Bundles every plugin
  core/       @fullstory/cli-core: base commands, exit codes, output, config, login and token refresh, MCP and REST backends
plugins/
  setup/      @fullstory/plugin-setup
  analytics/  @fullstory/plugin-analytics
  sessions/   @fullstory/plugin-sessions
```

## Adding a command

1. Pick the plugin that owns the topic, or read [docs/plugins.md](docs/plugins.md) to add a new one.
2. Add a file under `plugins/<name>/src/commands/`. The path is the command: `plugins/sessions/src/commands/sessions/list.ts` is `fullstory sessions list`.
3. Extend `OrgCommand` from `@fullstory/cli-core` for commands that work in one org, `BaseCommand` otherwise. Follow the [rules for commands](docs/plugins.md#rules-for-commands) for output, errors and prompts. When the command reads or changes org data, call Fullstory through a capability (see [Backends](docs/plugins.md#backends)).
4. Add a test in `plugins/<name>/test/`, run `pnpm docs:generate`, and add a changeset.

## Pointing the CLI at another environment

Set `FULLSTORY_API_URL` to the base URL of the environment you want to use. It must be `https://`, except `http://` to `localhost`, `127.0.0.1` or `[::1]`, because the CLI sends your credential there.

A login is tied to the API URL it was made against. Later commands use that URL even with `FULLSTORY_API_URL` unset, and a different `FULLSTORY_API_URL` is a usage error (exit 2). Run `fullstory login` again to switch environments. That ends the login you had: there is one saved login at a time, so log in again to go back.
