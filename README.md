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

- `--json` prints stable JSON on stdout. Progress and logs go to stderr.
- Exit codes: `0` success, `1` unexpected error, `2` usage error, `3` auth error, `4` invalid spec, `5` retryable.
- The CLI never prompts unless both stdin and stdout are terminals.

## Related

- [fullstorydev/subtext-cli](https://github.com/fullstorydev/subtext-cli): browser automation, screenshots and tunnels for the Subtext MCP server.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Fullstory teams adding commands should also read [docs/plugins.md](docs/plugins.md).

## License

[MIT](LICENSE)
