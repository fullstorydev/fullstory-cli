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
| `fullstory auth status`                            | Shows who you're logged in as                 |
| `fullstory setup`                                  | Installs Fullstory in the current project     |
| `fullstory analytics metrics compute <id>`         | Computes a saved metric                       |
| `fullstory analytics metrics compute -f spec.json` | Computes a metric spec                        |
| `fullstory analytics metrics list`                 | Lists saved metrics                           |
| `fullstory analytics metrics create "<question>"`  | Builds and saves a metric                     |
| `fullstory analytics segments list`                | Lists saved segments                          |
| `fullstory analytics segments create "<who>"`      | Builds and saves a segment                    |
| `fullstory sessions list --segment <id>`           | Lists sessions that match a segment or metric |
| `fullstory sessions events <session>`              | Shows what happened in a session              |
| `fullstory sessions review <session>`              | Shows a session in brief                      |
| `fullstory users get <id>`                         | Shows a user and their sessions               |

See [docs/commands.md](docs/commands.md) for every command and flag.

## For scripts and agents

**Output.** People at a terminal get text. JSON is the default when stdout is piped or a coding agent runs the CLI (detected from `AI_AGENT`, `CLAUDECODE`, `CODEX_SANDBOX`, `CURSOR_AGENT` and similar). `--json` always gives JSON. `FULLSTORY_OUTPUT=json|text` overrides the detection, and `FULLSTORY_AGENT=0|1` turns agent detection off or on.

**Results and errors.** A successful result is the only thing on stdout. Errors go to stderr. In JSON mode an error looks like this:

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

**Exit codes** tell you who acts next:

| Code | Name           | Meaning                                                             |
| ---- | -------------- | ------------------------------------------------------------------- |
| 0    |                | Success                                                             |
| 1    | `unexpected`   | Something failed that you can't fix                                 |
| 2    | `usage`        | Fix the command: a flag, an argument or the config file             |
| 3    | `auth`         | A person must act, for example sign in                              |
| 4    | `invalid_spec` | Fullstory rejected the spec. Fix it and retry                       |
| 5    | `retryable`    | Fullstory is busy or unreachable. Retry later                       |
| 6    | `pending`      | Work is still running. The output names the command that resumes it |
| 130  | `interrupted`  | Stopped with Ctrl-C                                                 |

**Credentials:** `--api-key`, then `FULLSTORY_API_KEY`, then the saved login. Use an API key in CI and anywhere nobody can open a browser.

**Org:** `--org`, then `FULLSTORY_ORG`, then the org saved at login. An API key always uses its own org.

**Prompts and notices:** the CLI never prompts or prints an update notice for agents, pipes, JSON output or CI. `--no-color` or `NO_COLOR` turns color off.

## Logging in

`fullstory login` opens your browser. You log in, pick the orgs the CLI can use, and go back to the terminal. If you allow several orgs, the CLI asks which one commands use by default. Pass `--region eu1` if your account is in the EU, and `--no-browser` to open the link yourself.

The login lasts 30 days. The CLI refreshes its short-lived token on its own, one process at a time, so commands running in parallel don't end your login. `fullstory logout` ends the login on the server and removes it from this computer.

The login is saved in `credentials.json` in the configuration folder, readable only by you. `config.json` never holds a secret.

## Configuration

Settings live in `~/.config/fullstory/config.json` (`$XDG_CONFIG_HOME/fullstory` if set, `%LOCALAPPDATA%\fullstory` on Windows). Set `FULLSTORY_CONFIG_DIR` to use another folder.

The CLI checks npm for a newer version at most once a day, and only tells a person at a terminal. Set `FULLSTORY_NO_UPDATE_CHECK=1` to turn it off.

## Related

- [fullstorydev/subtext-cli](https://github.com/fullstorydev/subtext-cli): browser automation, screenshots and tunnels for the Subtext MCP server.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Fullstory teams adding commands should also read [docs/plugins.md](docs/plugins.md).

## License

[MIT](LICENSE)
