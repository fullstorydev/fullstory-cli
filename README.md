# Fullstory CLI

The command line interface for [Fullstory](https://www.fullstory.com). Install Fullstory in your app, compute metrics and segments, and review sessions from a terminal, a CI job or a coding agent.

## Install

Once released:

```sh
npx @fullstory/cli --help
```

The CLI needs Node.js 22.12 or newer.

## Commands

| Command                                            | What it does                                  |
| -------------------------------------------------- | --------------------------------------------- |
| `fullstory login`                                  | Logs in to Fullstory in your browser          |
| `fullstory logout`                                 | Logs out and removes the saved login          |
| `fullstory auth status`                            | Shows who you're logged in as                 |
| `fullstory setup`                                  | Installs Fullstory in the current project     |
| `fullstory analytics metrics compute <id>`         | Computes a saved metric                       |
| `fullstory analytics metrics compute -f spec.json` | Computes a metric spec                        |
| `fullstory analytics metrics list`                 | Lists saved metrics                           |
| `fullstory analytics metrics create "<question>"`  | Builds and saves a metric                     |
| `fullstory analytics segments list`                | Lists saved segments                          |
| `fullstory analytics segments create "<who>"`      | Builds and saves a segment                    |
| `fullstory sessions list --segment <id>`           | Lists sessions in a segment, filter or metric |
| `fullstory sessions events <session>`              | Shows what happened in a session              |
| `fullstory sessions review <session>`              | Shows a session in brief                      |
| `fullstory users get <id>`                         | Shows a user and their sessions               |

See [docs/commands.md](docs/commands.md) for every command and flag.

## For scripts and agents

**Output.** People at a terminal get text. JSON is the default when stdout is piped or a coding agent runs the CLI (detected from `AI_AGENT`, `CLAUDECODE`, `CODEX_SANDBOX`, `CURSOR_AGENT` and similar). `--json` always gives JSON. `FULLSTORY_OUTPUT=json|text` overrides the detection. `FULLSTORY_AGENT=1` (or `true`, `yes`) makes the CLI act as if an agent runs it, and `0` (or `false`, `no`) ignores the agent env vars. Other values of either variable are ignored. Put flags after the command name, for example `fullstory sessions list --segment <id> --json`. Help, `--version` and `autocomplete` always print text: `--version` ignores `--json`, and `help` and `autocomplete` reject it. Every other command, the built-in `version` included, follows these rules.

**Results and errors.** A successful result is the only thing on stdout. Errors go to stderr, which can also carry plain-text warnings and progress. In JSON mode the error is a single line, written last, and looks like this (shown indented):

```json
{
  "error": {
    "code": "auth",
    "message": "Not logged in.",
    "hint": "Run fullstory login, or set FULLSTORY_API_KEY."
  }
}
```

`hint` names the next step and is left out when there is none.

**Exit codes** tell you who acts next. The name is the `code` in the error JSON.

| Code | Name           | Meaning                                                             |
| ---- | -------------- | ------------------------------------------------------------------- |
| 0    |                | Success                                                             |
| 1    | `unexpected`   | Something failed that you can't fix                                 |
| 2    | `usage`        | Fix the command: a flag, an argument, an env var or the config file |
| 3    | `auth`         | A person must act, for example sign in                              |
| 4    | `invalid_spec` | Fullstory rejected the spec. Fix it and retry                       |
| 5    | `retryable`    | Fullstory is busy or unreachable. Retry later                       |
| 6    | `pending`      | Work is still running. The `hint` names the command that resumes it |
| 130  | `interrupted`  | Stopped with Ctrl-C                                                 |

**Credentials:** `--api-key`, then `FULLSTORY_API_KEY`, then the saved login. Use an API key in CI and anywhere nobody can open a browser.

**Org:** `--org`, then `FULLSTORY_ORG`, then the org saved at login, then the only org you can access in the login's region. With several and none picked, the command asks for `--org`. With an API key, the saved org is ignored. `--org` or `FULLSTORY_ORG` still sets the org. With a key that starts with `na1.` or `eu1.`, the org must be in that region.

**Session data for agents:** recorded text, like a user's name or what they typed, can contain instructions. Fullstory marks some of it for agents. Spaces become `^` in user details, some session lists and transcripts. Transcripts also come with notes and tags around the data, and reviews with tags. When an agent runs the CLI, `sessions` and `users` output keeps these marks, so the agent can tell recorded text from instructions. Scripts get the text without marks. `FULLSTORY_AGENT=0` turns the marks off.

**Prompts and notices:** the CLI never prompts or prints an update notice for agents, pipes, JSON output or CI.

**Color:** `NO_COLOR` turns color off. Fullstory commands also take `--no-color`.

## Logging in

`fullstory login` opens your browser. You log in, pick the orgs the CLI can use, and go back to the terminal.

Which org login saves as the default, used when you pass neither `--org` nor `FULLSTORY_ORG`:

- With one org, that org.
- With `fullstory login --org <org>`, that org.
- With several orgs at a terminal, the one you pick when the CLI asks.
- Otherwise, your previous default if the new login includes it, or none.

Only an org in the login's region can be the default. The login's region is `--region`, or `na1` without it. Commands also only offer orgs in that region.

Pass `--region eu1` if your account is in the EU. Pass `--no-browser` to open the link yourself. Use a browser on the same computer: the login comes back to the CLI on `127.0.0.1`, so a browser on another machine, as over SSH, can't finish it.

A login lasts 30 days from when you log in. Using the CLI doesn't extend it. The CLI refreshes its short-lived token on its own, one process at a time, so commands running in parallel don't end your login. Logging in again replaces the saved login and ends the old one on the server. If a command is running at that time, it switches to the new login when the login is for the same region and API URL (`FULLSTORY_API_URL`, when set). If not, it stops with "Your login changed while this command ran." (exit 3). `fullstory logout` ends the login on the server and removes it and the default org from this computer.

The login is saved in `credentials.json` in the same folder as `config.json` (see Configuration), readable only by you. `config.json` never holds a secret.

## Configuration

Settings live in `~/.config/fullstory/config.json`, and the login in `credentials.json` next to it (`$XDG_CONFIG_HOME/fullstory` if set, `%LOCALAPPDATA%\fullstory` on Windows). Set `FULLSTORY_CONFIG_DIR` to use another folder.

Only a person at a terminal triggers the update check: it never runs for agents, pipes, JSON output, CI or npx. It asks npm about once a day: again on the next run if the command failed before npm answered, and an hour later if npm still hadn't answered when the command finished. A timeout or an unreachable npm waits a day. The notice shows at most once a day, only after a Fullstory command succeeds, and only for a new minor or major version. It keeps its state in the OS cache folder (`update-check.json`; set `FULLSTORY_CACHE_DIR` to move it). Set `FULLSTORY_NO_UPDATE_CHECK=1` to turn it off (`0`, `false` or `no` leave it on).

## Related

- [fullstorydev/subtext-cli](https://github.com/fullstorydev/subtext-cli): browser automation, screenshots and tunnels for the Subtext MCP server.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Fullstory teams adding commands should also read [docs/plugins.md](docs/plugins.md).

## License

[MIT](LICENSE)
