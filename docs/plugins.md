# Plugin guide

For Fullstory teams that want to add commands to the CLI.

Each team owns its commands as an [oclif](https://oclif.io) plugin in `plugins/`. `@fullstory/cli` lists every plugin as a core plugin, so users install one package and get every command.

## Add a plugin

1. Copy `plugins/sessions` to `plugins/<name>`, without its `dist` and `node_modules`. Replace its commands, `src/capabilities` and tests with yours, and update `name` (`@fullstory/plugin-<name>`), `description`, `repository.directory` and `oclif.topics` (it declares `sessions` and `users`) in `package.json`, and the README. Put tests in `plugins/<name>/test/`.
2. Add the package to `dependencies` and `oclif.plugins` in `packages/cli/package.json`.
3. Add the plugin's path to `references` in the root `tsconfig.json`.
4. Add a line for `plugins/<name>/` in `.github/CODEOWNERS` with your team and the core maintainers. The last matching line wins, so leaving core out drops core review.
5. Run `pnpm install` to link the new package, then `pnpm build`. Commit the updated `pnpm-lock.yaml`; CI installs with `--frozen-lockfile`.
6. Before the next release, ask a core maintainer to publish the new package once by hand and register its trusted publisher. The steps are at the top of `.github/workflows/release.yml`.

## What core gives you

`@fullstory/cli-core` exports:

- `BaseCommand`: turns on `--json` and `--no-color`, picks text or JSON for the caller, sends errors to stderr, and runs the daily update check. Return your result from `run()` as an object or array, and core prints it as JSON when needed. In text mode a returned object prints nothing, so also show it with `this.log()`. To branch on the format, check `this.jsonEnabled()`, not `flags.json`: pipes and agents get JSON without the flag. Use `this.log()` for text; it is silent in JSON mode. `this.warn()` and `this.logToStderr()` always write to stderr. For a request to Fullstory made without `requestHeaders()`, use `this.fetchWithUserAgent` in place of `fetch`, so it carries the CLI's User-Agent.
- `OrgCommand`: for commands that work in one org. Adds `--org` and `--api-key`. `resolveOrgContext()` returns the credential, org, region and API URL, plus `requestHeaders()`.
  - Take the API URL from there. It rejects a non-https `FULLSTORY_API_URL` (except http to localhost) with exit 2.
  - `requestHeaders()` resolves to an object of headers (`Authorization`, `User-Agent`, and the org header for a login). Call it before each request, and don't keep the headers: login tokens last about 10 minutes, and it refreshes them shortly before they expire.
  - On a 401 with a login (`context.credential.kind === 'login'`), call `requestHeaders({ refresh: true, refused })` on the same context, where `refused` is the headers that got the 401, and retry once. Requests refused the same token then share one refresh. If the retry still gets a 401, fail with `ExitCode.Auth`. An API key can't be refreshed, so a 401 with a key fails with `ExitCode.Auth` at once.
  - `requestHeaders()` throws a `FullstoryError` when the login can't be used or refreshed. Let it reach core, which prints its message and hint.
  - Never read or write `credentials.json` yourself. Only a status screen loads it, with `loadLogin()`, to pass to `resolveTarget()`. `loadLogin()` trims the login's text the way `loadConfig()` does, reads a blank email as none, and keeps the client ID and tokens as saved. It also throws `LoginStoreError` when anything but a plain file is where the login's lock goes, since commands would stop there.
- `resolveTarget()`: what `resolveOrgContext()` decides, without stopping. It returns the credential, org, region and API URL a command would use, or the problem that would stop it (message, hint, exit code, and a reason worded for a status screen). Use it for screens that describe the setup, like `auth status`, so they agree with commands. It reads no files: load the login with `loadLogin()` and the settings with `loadConfig()`, and pass a `LoginStoreError` or `ConfigError` they throw as is, so the problem names the damaged file. Pass `targetEnvInputs(process.env)` for the env vars, read the way commands read them.
- `ExitCode`: the exit codes scripts and agents rely on. Pass one to every `this.error()`, as in `this.error(message, { exit: ExitCode.Usage })`. Without it the command exits 1 with code `unexpected`. For `ExitCode.Pending`, always pass a suggestion that names the command that resumes the work.
- `EnvVar`: the names of the environment variables the CLI reads.
- `FullstoryError`, `send` and `readJson`: an error with an exit code and a hint that core prints as is (from an HTTP error it also keeps the `status` and the parsed JSON `body`, so an adapter can word it for its command), a `fetch` wrapper that turns network failures and timeouts into a retryable `FullstoryError` (a `signal` you pass, as for Ctrl-C, still stops it, and its reason is thrown as is), and a body reader that does the same for a dropped response (pass it the same `signal`, so Ctrl-C while the body arrives also throws its reason).
- `isPersonAtTerminal`, `errorJson`, `errorLineWritten` and `printable`, plus `this.outputMode` and `this.terminal` on `BaseCommand`: used by the rules below.
- `parseJson`: `JSON.parse` that keeps integers beyond 2^53 as strings, so 19-digit device, session and user IDs stay exact, and gives undefined for text that isn't JSON instead of throwing. `readJson` and both transports use it; use it for JSON a tool sends inside a string.
- `textOf` and `quoted`: outside text trimmed, or undefined when blank, and a value written for a message with hidden characters escaped.
- `textInput`: run it on a command's parsed args and flags before any check. It trims each text value and drops blank ones, so blank input counts as missing.
- `plural`: a count with its noun, as in "1 session" and "2 sessions".
- `withProgress`: runs slow work with a progress line on stderr, only for a person at a terminal. The line ends with "done", or "!" when the work fails.
- `invalidSpec`, `toolIssues`, `issueText`, `withPath`, `restSpecError` and the `Issue` and `SpecKind` types: report the problems a v2 tool finds in a metric spec or a segment filter, or a REST 400 finds in a metric spec, one per line, with paths that name fields of the file the user passed. Commands that take the same file report its problems the same way.
- `findSaved`, `notFound` and the `SavedKind` type: run a call that names a saved metric or segment. A missing one exits 4 with a hint to find one, from any of the words the v1 and v2 tools use for it, and one you can't see exits 3. Other text passes through. `toolErrorText`: a tool's error text without the gRPC prefix the server may add.
- `readJsonObject`: reads a JSON object from a file, or from stdin for `-`, and drops a leading byte order mark. A file it can't read exits 2; text that isn't JSON, or isn't an object, exits 4.
- `formatTable` and the `Column` type: a plain text table for text mode, with each cell kept on one line. JSON output never uses it.
- `asObject`, `asArray`, `asString`, `asNumber` and `compact`: readers for loosely typed tool and API output, so an adapter never trusts its shape, and `compact` drops undefined fields so JSON looks the same from either backend.
- `loadConfig` and `saveConfig`: the settings in `config.json`. Credentials never go there. `saveConfig` replaces the whole file, so load, change, then save the object you loaded. `loadConfig` trims `defaultOrg` and drops a blank one. It throws `ConfigError` for a file it can't read or parse; `OrgCommand` turns that into exit 2, other commands must catch it. `saveConfig` throws `ConfigError` for a file it can't write; callers must catch it.
- `defineCapability`, the `Capability` type, and `backendsFor()` on `OrgCommand`: commands that read or change org data never call an MCP tool or a REST route directly. See [Backends](#backends).
- The `McpTransport` and `RestTransport` types: what an adapter gets. Tests pass a stub of each.
- `removeDataMarks`: puts back the spaces MCP replaces with `^` in some session data. Skip it when `mcp.keepDataMarks` is true: an agent reads the output, and the marks tell it recorded text from instructions.
- `withToolFallback` and `ToolUnavailableError`: try a v2 tool, and call the v1 fallback only when the org can't use that tool (`ToolUnavailableError`). Every other error stays an error.
- `RestClient`: one REST request with the context's credential, outside a capability. It sends the org for a login; an API key uses its own org (see [docs/backends.md](backends.md)). Commands that read or change org data use a capability instead.

Telemetry lands in core next. Use it instead of building your own.

### Styles and tables

- `style`: text styles (`heading`, `dim`, `accent`, `success`, `warning`, `error` and `code`) for the text a person reads on stdout. They add nothing when color is off, or when stdout is not a terminal and `FORCE_COLOR` is unset, so call them without checking.
- `symbols`: status marks (success, warning, error and more) with an ASCII fallback when the terminal can't show them. `asciiOnly(env)` is true when that fallback applies. `palette` holds the brand colors as hex values.
- `displayWidth(text)`: the columns a string takes. Escape codes and invisible characters count 0, and wide characters and emoji count 2. Use it, not `.length`, to line text up.
- `formatTable` measures with `displayWidth`. A `Column` can take `style: (text, row) => string`, which runs on the cleaned cell and skips empty cells. Padding ignores the color codes it adds, but counts any visible text.

Rules:

- Style text output on stdout only, never JSON and never stderr text such as `this.warn` or `this.logToStderr`.
- Clean server values first, then style. `formatTable` does this for you.
- Style a word or a cell, never a whole line.

## Backends

A command that reads or changes org data calls a **capability**, and the capability has an adapter per backend: MCP today, REST as v3 endpoints arrive. Both adapters return the same output, which is the command's `--json` contract. Moving a capability from MCP to REST changes one line and nothing users see.

```ts
import { defineCapability, OrgCommand } from '@fullstory/cli-core';

export const getThing = defineCapability<{ id: string }, Thing>({
  id: 'things.get',
  serves: 'mcp',
  readOnly: true,
  mcp: async ({ id }, mcp) => toThing((await mcp.callTool('get_thing', { id })).structured),
  // Encode input that goes into a path, so it can't change the route.
  rest: async ({ id }, rest) =>
    toThing(await rest.request('GET', `/v3beta/things/${encodeURIComponent(id)}`)),
});

// In the command:
const context = await this.resolveOrgContext(flags);
return this.backendsFor(context).run(getThing, { id: args.id });
```

Rules:

- The output is the v3 response for the job, or the v2 tool's shape where v3 has no route. Map older tools into it. See [docs/backends.md](backends.md#mapping-rules-for-v1-tools).
- Call the v2 tool first and fall back to the v1 tool with `withToolFallback`, for orgs that can't use the v2 tools.
- Keep each adapter to one call, so a command counts the same as one MCP tool call. A refused v2 call followed by its v1 fallback counts as one call. A REST adapter that sent more than one request never falls back to MCP. Await every request: one started after the adapter finished is refused with an error, and if nothing catches it, the command crashes.
- `rest.request` resolves undefined for an empty body, as with 204. Handle that in the adapter.
- Test both adapters against the same expected output. See [docs/backends.md](backends.md) for moving a capability to REST.

## Rules for commands

- Errors: call `this.error(message, { exit: ExitCode.X, suggestions: ['Next step.'] })`. Suggestions become `hint` in the error JSON. Use `this.error()` for failures, not `this.exit(n)`: `this.exit()` prints nothing, so callers get an exit code with no message. Don't override `toErrorJson`. If you must, return `{ error: { code, message, hint? } }` with `code` set to the exit code's name (`errorJson(exitCode, message, hint)` builds it); for any other shape, or a throw, core writes the error's own JSON instead. In text mode core cleans everything oclif prints for the error (message, hint, code, reference, causes, and the stack in debug mode): it removes terminal escape sequences other than color sequences (`ESC [ ... m`). It also removes color sequences that hide text (SGR 8) and characters that override text direction, and turns other control characters into spaces, keeping line breaks and tabs, so server text can't retitle or clear the terminal, or hide or reorder text on it. JSON output writes 8-bit control characters and direction overrides as `\u` escapes; it parses the same.
- Text output: write it with `this.log`, `this.logToStderr` or `this.warn`, not `process.stdout`. They clean text the same way, so a page title or an email from the server prints as text. Text that goes to the terminal another way, such as a prompt's labels, needs `printable(text)`.
- Prompts: never prompt, or print text meant only for people, unless `isPersonAtTerminal(this.outputMode, this.terminal)` is true. `this.outputMode` tells you the format and the agent, if any.
- Spinners: an `ux.action` spinner holds back all output until it stops. Stop it before you return or fail; core stops a forgotten one before it prints the result or error.
- Ctrl-C: core exits 130 and, in JSON mode, writes the `interrupted` error JSON. If an error line is already out (`errorLineWritten()`), core adds no second line (on a terminal it only ends the `^C` line) and exits with that error's code instead. If your command adds its own `SIGINT` listener, core steps aside, so repeat what core does there yourself: first stop a running spinner with `ux.action.stop('!')`; in text mode, or when stderr is a terminal, write a newline to stderr; if `errorLineWritten()` is true, call `process.exit(process.exitCode || 1)` and stop there; otherwise, in JSON mode, write `` `${JSON.stringify(errorJson(ExitCode.Interrupted, 'Stopped with Ctrl-C.'))}\n` `` to stderr. Then, in every mode, call `process.exit(ExitCode.Interrupted)`.

## What needs core review

The core maintainers (see `.github/CODEOWNERS`) review every change to `packages/`, and any change to exit codes, global flags or `--json` output, because scripts and agents depend on them.
