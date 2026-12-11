# Backends and the move to REST

The CLI covers the same core jobs as the Fullstory MCP server and is metered the same way. The first release calls MCP tools. Commands move to the v3 REST API one capability at a time, and nobody using the CLI should notice.

## How it works

- Every command calls a capability (`defineCapability` in `@fullstory/cli-core`). Each capability has an `mcp` adapter, a `rest` adapter, or both.
- Both adapters return the same output. That output is the command's `--json` contract, and it is the v3 response for that job, input and output both. Where v3 has no route yet, it is the v2 MCP tool's shape, and where neither exists, the shape a v3 route would have. A capability that still runs on a v1 tool maps the tool's output into that shape, so moving to v2 or REST changes nothing users see.
- Prefer the v2 tool. v2 tools sit behind the `mcp-v2-tools` flag, so an org without it gets the v1 tool through `withToolFallback`. A hidden tool fails before it runs and isn't metered.
- `serves` says which backend serves everyone. It starts as `mcp`.
- If a capability serves from REST and the route isn't there (404, 405 or 501), the CLI falls back to MCP. Nothing ran, so this is safe even for commands that create something. Every other error stays an error.

## Trying REST before it serves everyone

| Variable                                           | Effect                                                                                                                                                        |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FULLSTORY_BACKEND=rest`                           | Use REST wherever a capability has a REST adapter. No fallback, so errors stay visible                                                                        |
| `FULLSTORY_BACKEND=analytics.metrics.compute=rest` | The same, for one capability. Comma-separate several                                                                                                          |
| `FULLSTORY_BACKEND_COMPARE=1`                      | Also run read-only capabilities on the other backend, and print `match` or the difference on stderr. Output and exit code still come from the serving backend |

Compare mode calls Fullstory twice and counts twice. Use it on internal orgs.

`DEBUG=*` prints which backend served each capability.

## Moving a capability to REST

Switch `serves` to `rest` only when all of these hold:

1. **Same output.** The contract test for the capability passes against both adapters, and compare mode reports `match` on real orgs.
2. **Same metering.** The REST route counts a call the way the MCP tool does: to the org and the caller's email, including session review pricing. Otherwise moving makes the command free.
3. **Same limits.** The route's rate limits are no stricter than the tool's for the same use.
4. **Same credentials.** Gangplank accepts login tokens on the route (it's in `pathOAuthScopes`), and it accepts the `Mcp-Param-OrgId` header for multi-org logins.
5. **Same reach.** The route is on for every org the tool is on for, or the fallback covers the rest.

The change is one line, `serves: 'rest'`, plus a changeset. Keep the MCP adapter until every org has the route, because it is the fallback.

## Mapping rules for v1 tools

- Input the v1 tool can't express fails with a clear error. It is never dropped.
- Output the v1 tool doesn't send is left out. The CLI never makes data up.
- v1 fields with no v3 equivalent are dropped.
- One command is one tool call. If the v3 shape would need two v1 calls, wait for the v2 tool.

## Which tool each command uses

| Command                                           | v2 tool                        | v1 fallback or tool                                        |
| ------------------------------------------------- | ------------------------------ | ---------------------------------------------------------- |
| `metrics compute --file`                          | `v2_compute_metric` (REST too) | none                                                       |
| `metrics compute <id>`                            | none yet                       | `compute_metric`, mapped                                   |
| `metrics get`                                     | `v2_get_metric`                | `get_metric`, without the spec                             |
| `metrics create --file`                           | `v2_build_metric`              | none: asks for a question instead                          |
| `metrics create "<question>"`                     | none: runs a model             | `build_metric`                                             |
| `metrics list`, `segments list`                   | none yet                       | `get_metric`, `get_segment`                                |
| `segments get`                                    | `v2_get_segment`               | `get_segment`, without the filter                          |
| `segments create --file`                          | `v2_build_segment`             | none: asks for a description instead                       |
| `segments create "<who>"`                         | none: runs a model             | `build_segment`                                            |
| `sessions list --segment`                         | `v2_get_sessions`              | `get_sessions`                                             |
| `sessions list --file`                            | `v2_get_sessions`              | none: asks for a saved segment instead                     |
| `sessions list --metric`                          | none yet                       | `get_sessions`                                             |
| `sessions list --all-sessions`                    | none: v2 has no such option    | `get_sessions` with `include_matching_sessions`            |
| `sessions events`, `sessions review`, `users get` | none yet                       | `get_session_events`, `review-summary`, `get_user_details` |

## Known gaps today

- `/v3beta/analytics/metrics/compute` takes API keys only. Login tokens get 403 until it's added to `pathOAuthScopes`.
- v3 routes aren't metered yet.
- There is no REST route for computing a saved metric, or for segments and sessions.
- MCP `compute_metric` returns trend rows with the date only, so `metrics compute <id>` can't show hours until it moves to the v2 tools or REST.
- `v2_get_segment` doesn't send the segment's name, description or URL, so `segments get` shows them only on the v1 fallback.
- The v3 compute response has no link to Fullstory, so `metrics compute` doesn't print one.
