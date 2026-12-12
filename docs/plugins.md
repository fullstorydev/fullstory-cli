# Plugin guide

For Fullstory teams that want to add commands to the CLI.

Each team owns its commands as an [oclif](https://oclif.io) plugin in `plugins/`. `@fullstory/cli` lists every plugin as a core plugin, so users install one package and get every command.

## Add a plugin

1. Copy `plugins/sessions` to `plugins/<name>`, without its `dist` and `node_modules`. Replace its commands with yours, and update `name` (`@fullstory/plugin-<name>`), `description`, `repository.directory` and `oclif.topics` in `package.json`, and the README. Put tests in `plugins/<name>/test/`.
2. Add the package to `dependencies` and `oclif.plugins` in `packages/cli/package.json`.
3. Add the plugin's path to `references` in the root `tsconfig.json`.
4. Add a line for `plugins/<name>/` in `.github/CODEOWNERS` with your team and the core maintainers. The last matching line wins, so leaving core out drops core review.
5. Run `pnpm install` to link the new package, then `pnpm build`. Commit the updated `pnpm-lock.yaml`; CI installs with `--frozen-lockfile`.
6. Before the next release, ask a core maintainer to publish the new package once by hand and register its trusted publisher. The steps are at the top of `.github/workflows/release.yml`.

## What core gives you

`@fullstory/cli-core` exports:

- `BaseCommand`: turns on `--json` and `--no-color`, picks text or JSON for the caller, sends errors to stderr, and runs the daily update check. Return your result from `run()` and core prints it as JSON when needed. Use `this.log()` for text; it is silent in JSON mode.
- Errors: call `this.error(message, { exit: ExitCode.X, suggestions: ['Next step.'] })`. Suggestions become `hint` in the error JSON.
- `outputMode` and `isPersonAtTerminal()`: check these before you prompt or print anything for people only.
- `OrgCommand`: for commands that work in one org. Adds `--org` and `--api-key`, and `resolveOrgContext()` returns the credential, org, region and API URL. Its `requestHeaders()` gives the headers every request needs, and refreshes the login token when it expires. Never read `credentials.json` yourself.
- `ExitCode`: the exit codes scripts and agents rely on.
- `EnvVar`: the names of the environment variables the CLI reads.
- `loadConfig` and `saveConfig`: the settings in `config.json`. Credentials never go there.

- Capabilities and backends: commands never call an MCP tool or a REST route directly. See [Backends](#backends).

Telemetry lands in core next. Use it instead of building your own.

## Backends

A command calls a **capability**, and the capability has an adapter per backend: MCP today, REST as v3 endpoints arrive. Both adapters return the same output, which is the command's `--json` contract. Moving a capability from MCP to REST changes one line and nothing users see.

```ts
import { defineCapability, OrgCommand } from '@fullstory/cli-core';

export const getThing = defineCapability<{ id: string }, Thing>({
  id: 'things.get',
  serves: 'mcp',
  readOnly: true,
  mcp: async ({ id }, mcp) => toThing((await mcp.callTool('get_thing', { id })).structured),
  rest: async ({ id }, rest) => toThing(await rest.request('GET', `/v3beta/things/${id}`)),
});

// In the command:
const context = await this.resolveOrgContext(flags);
return this.backendsFor(context).run(getThing, { id: args.id });
```

Rules:

- The output is the v3 response for the job, or the v2 tool's shape where v3 has no route. Map older tools into it. See [docs/backends.md](backends.md#mapping-rules-for-v1-tools).
- Call the v2 tool first and fall back to the v1 tool with `withToolFallback`, for orgs without the v2 tools.
- Keep each adapter to one call, so a command counts the same as one MCP tool call.
- Test both adapters against the same expected output. See [docs/backends.md](backends.md) for moving a capability to REST.

## What needs core review

The core maintainers (see `.github/CODEOWNERS`) review every change to `packages/`, and any change to exit codes, global flags or `--json` output, because scripts and agents depend on them.
