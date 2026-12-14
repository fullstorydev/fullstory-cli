# Fullstory CLI

The command line interface for [Fullstory](https://www.fullstory.com). Install Fullstory in your app, compute metrics and segments, and review sessions from a terminal, a CI job or a coding agent.

## Install

Once released:

```sh
npx @fullstory/cli --help
```

The CLI needs Node.js 22 or newer.

## Commands

| Command                                    | What it does                              |
| ------------------------------------------ | ----------------------------------------- |
| `fullstory setup`                          | Installs Fullstory in the current project |
| `fullstory analytics metrics compute <id>` | Computes a saved metric                   |
| `fullstory sessions list`                  | Lists sessions that match a filter        |

See [docs/commands.md](docs/commands.md) for every command and flag.

## For scripts and agents

- `--json` prints stable JSON on stdout. Errors look like `{ "error": { "code": "auth", "message": "..." } }`, where `code` is one of `unexpected`, `usage`, `auth`, `invalid_spec` or `retryable`. Progress and logs go to stderr.
- Exit codes: `0` success, `1` unexpected error, `2` usage error, `3` auth error, `4` invalid spec, `5` retryable.
- Credentials: `--api-key`, then `FULLSTORY_API_KEY`. Browser login is coming.
- Org: `--org`, then `FULLSTORY_ORG`, then the org saved at login, then the only org you can access. With several and none picked, the command asks for `--org`. With an API key, the saved org is ignored: the key's own org applies unless `--org` or `FULLSTORY_ORG` names one.
- `NO_COLOR` turns color off. Fullstory commands also take `--no-color`.

## Configuration

Settings live in `~/.config/fullstory/config.json` (`$XDG_CONFIG_HOME/fullstory` if set, `%LOCALAPPDATA%\fullstory` on Windows). Set `FULLSTORY_CONFIG_DIR` to use another folder.

## Related

- [fullstorydev/subtext-cli](https://github.com/fullstorydev/subtext-cli): browser automation, screenshots and tunnels for the Subtext MCP server.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Fullstory teams adding commands should also read [docs/plugins.md](docs/plugins.md).

## License

[MIT](LICENSE)
