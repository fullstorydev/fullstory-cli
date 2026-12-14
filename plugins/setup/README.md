# @fullstory/plugin-setup

Fullstory CLI onboarding: installs Fullstory in your app.

Part of the [Fullstory CLI](https://github.com/fullstorydev/fullstory-cli). Install `@fullstory/cli` to use it.

## What `fullstory setup` does

1. Logs you in, unless you already are or pass an API key. Sign-up happens in the same browser flow.
2. Fetches your org's capture snippet.
3. Builds an install prompt and shows it to you before anything runs.
4. Hands it to a coding agent you already use. Claude Code, Codex CLI and Gemini CLI run in this terminal. Cursor, Windsurf, VS Code, Zed and Claude Desktop open with the prompt ready to paste. `--agent manual` copies the prompt.
5. Adds Subtext review tools to that agent, waits for your first captured session, and offers a second pass: identify users, link analytics tools and mask sensitive data.

Without a person at the terminal it needs `--yes` and `--agent`. `--json` prints a result object when it finishes; the screens go to stderr. `--mock` tries the flow with no network calls.

## Telemetry

Setup sends anonymous step events to `/subtext/telemetry`: progress, outcomes, timings and agent token use. Never code or data. It's off with `--no-telemetry`, `DO_NOT_TRACK=1`, `DISABLE_TELEMETRY=1` or `FULLSTORY_TELEMETRY=0`. `--debug` prints each event on stderr.

## Layout

- `src/commands/setup.ts`: the oclif command. Flags, login, the org and the JSON result.
- `src/wizard/`: the flow, ported from subtext-wizard. `run.ts` drives it; `agents/` holds one file per agent; `prompt/` builds the install prompts.
- `templates/`: the prompt templates and the `--mock` snippet. Edit prompts here, not in code.

## Ownership

FS Next owns this plugin (see `.github/CODEOWNERS`). It follows the core contracts in [docs/plugins.md](../../docs/plugins.md): exit codes, `--json` and every HTTP call through `@fullstory/cli-core`. Changes to those need core review.

The plugin started as a port of subtext-wizard, MIT licensed. See `NOTICE`.
