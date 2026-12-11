# Plugin guide

For Fullstory teams that want to add commands to the CLI.

Each team owns its commands as an [oclif](https://oclif.io) plugin in `plugins/`. `@fullstory/cli` lists every plugin as a core plugin, so users install one package and get every command.

## Add a plugin

1. Copy `plugins/sessions` to `plugins/<name>`, without its `dist`, `node_modules` and `tsconfig.tsbuildinfo`. Rename the package to `@fullstory/plugin-<name>` and replace its commands and tests with yours.
2. Add the package to `dependencies` and `oclif.plugins` in `packages/cli/package.json`.
3. Add the plugin's path to `references` in the root `tsconfig.json`.
4. Add a line for `plugins/<name>/` with your team in `.github/CODEOWNERS`.
5. Run `pnpm install` to link the new package, then `pnpm build`.

## What core gives you

`@fullstory/cli-core` exports:

- `BaseCommand`: turns on `--json` and keeps errors and exit codes the same across commands.
- `ExitCode`: the exit codes scripts and agents rely on.
- `EnvVar`: the names of the environment variables the CLI reads.

Login, org selection, backends, output and telemetry land in core next. Use them instead of building your own.

## What needs core review

The core maintainers (see `.github/CODEOWNERS`) review every change to `packages/`, and any change to exit codes, global flags or `--json` output, because scripts and agents depend on them.
