# Backends and the move to REST

The CLI covers the same core jobs as the Fullstory MCP server, and a command counts toward an org's usage the way the matching MCP tool does. The first release calls MCP tools. Commands move to the v3 REST API one capability at a time, and nobody using the CLI should notice.

## How it works

- Every command that reads or changes org data calls a capability (`defineCapability` in `@fullstory/cli-core`). Each capability has an `mcp` adapter, a `rest` adapter, or both.
- Both adapters return the same output. That output is the command's `--json` contract, and it follows the v3 shape for that job, input and output both. Where v3 has no route yet, it is the v2 MCP tool's shape, and where neither exists, the shape a v3 route would have. A capability that still runs on a v1 tool maps the tool's output into that shape, so moving to v2 or REST changes nothing users see, with one exception for agents. Some MCP tools mark session data for agents, and the CLI keeps those marks when an agent runs it (see `keepDataMarks` in [plugins.md](plugins.md)). A tool or route that doesn't send them changes what an agent sees: today `get_sessions` marks session lists and `v2_get_sessions` doesn't.
- Prefer the v2 tool. Some orgs can't use the v2 tools yet, so `withToolFallback` falls back to the v1 tool. A tool the org can't use fails before it runs, so trying it first costs one round trip.
- `serves` says which backend serves everyone. It starts as `mcp`.
- If a capability serves from REST, finds no route (404, 405 or 501), and its adapter sent no other request, the CLI falls back to MCP. Nothing ran, so this is safe even for commands that create something. If the adapter sent more than one request, the same status is an error, since another request may have changed something. Every other error stays an error.
- With no fallback (the backend is forced, the capability has no MCP adapter, or the adapter sent more than one request), a 404 is reported like any other bad input, with exit 4 and the server's reason, since it can mean the thing asked for doesn't exist. A 405 or 501 says the route isn't available, with exit 1.

## Trying REST before it serves everyone

These variables only work from a repo checkout (core's `src` folder sits next to `dist`). The published CLI ignores them, and `DEBUG=*` says so.

| Variable                                                | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FULLSTORY_BACKEND=rest` or `mcp`                       | Use that backend wherever a capability has an adapter for it. No fallback, so errors stay visible                                                                                                                                                                                                                                                                                                                                               |
| `FULLSTORY_BACKEND=analytics.metrics.compute-spec=rest` | The same, for one capability, but a capability with no adapter for that backend exits 2. Comma-separate several. An unknown backend or a malformed entry exits 2, but capability IDs aren't checked, so a typo in one silently does nothing                                                                                                                                                                                                     |
| `FULLSTORY_BACKEND_COMPARE=1`                           | Also run read-only capabilities on the other backend, and print `match`, the first difference, or that the other backend failed, on stderr, as one line that starts with `compare <capability>:`. Nothing is printed when the capability has no adapter on the other backend, or when the normal run fails. Output and exit code still come from the normal run, as without compare mode. `true` and `yes` work too, any other value is ignored |

Compare mode works with or without `FULLSTORY_BACKEND`. It adds one call on the other backend, so a compared command counts at least twice.

`DEBUG=*` prints which backend served each capability.

## Moving a capability to REST

Switch `serves` to `rest` only when all of these hold:

1. **Same output.** The contract test for the capability passes against both adapters, and compare mode reports `match` on real data.
2. **Same usage.** A REST call counts toward the org's usage the way the MCP tool call does. Otherwise moving changes what the command costs the org.
3. **Same limits.** The route's rate limits are no stricter than the tool's for the same use.
4. **Same credentials.** The route accepts login tokens, not only API keys, and it accepts the org header for logins with several orgs.
5. **Same org with an API key.** The route handles an API key with an org (`--org`) the same way MCP does. MCP sends that org in the request as `org_id`. REST sends no org today, so the server uses the key's own org, and the same command could answer for a different org after the move.
6. **Same reach.** The route is available to every org the tool is available to, or the fallback covers the rest.
7. **Same data marks.** If the MCP tool marks session data for agents, the route sends the same marks, or agents lose them after the move.

The change is one line, `serves: 'rest'`, plus a changeset. Keep the MCP adapter until every org has the route, because it is the fallback.

## Mapping rules for v1 tools

- Input the v1 tool can't express fails with a clear error. It is never dropped.
- Output the v1 tool doesn't send is left out. The CLI never makes data up. Output it does send is kept: `compute_metric` table groups become `groups`, and its prior period becomes `compare_value` (table rows matched by group, trend rows by position, and the table total on its total).
- When a fallback can't return part of the output, it says so: `get` without the spec or filter sets `valid: false` with an `unsupported` issue.
- v1 fields with no v3 equivalent are dropped. `segment` on compute rows and totals is the one v1 field kept: v1 saved metrics can compare segments, and v3 has no field for it yet.
- `description` holds only text a person saved. Text Fullstory writes from the definition goes in `summary`, kept apart from `description`: `metric_description` and `segment_description` on `metrics list`, `segments list` and the `get` fallbacks, and the measure and segment text inside `metrics list`. Text output shows `description` and leaves `summary` out.
- One command is one tool call. A refused v2 call followed by its v1 fallback counts as one. If the v3 shape would need two v1 calls, wait for the v2 tool. The one exception is `users get` by email, email name, `--name` or `--uid`: it finds the user ID with `v2_get_sessions` first, then calls `get_user_details`.

## Same errors on every backend

- A spec with fields the format doesn't have exits 4 before any backend runs. REST would ignore them, so a typo would compute something else.
- A REST 400 that lists the spec's problems gives the same message and hint as MCP. The v2 tools name paths in their own request (`query.view.type`, `definition.filter.did[0]`), so the CLI drops that prefix, as REST does for metrics, and paths name fields of the file you passed. A problem whose message already starts with its path prints the message alone. A cut list of allowed values ends with ", and N more" on both. `sessions list --file` and `segments create --file` take the same filter and report its problems the same way.
- A saved metric or segment the org doesn't have exits 4 with a hint to find one, from the v2 tools, the v1 tools and the v1 fallback alike. This holds for `sessions list --segment` and `--metric` and `users get --segment` and `--metric` too. The one exception is `metrics get` on the fallback: `get_metric` says the metric is missing in its own words, and the CLI passes that text through (exit 4, no hint). One you can't see exits 3.
- `users get <id>` for a user the org doesn't have exits 4 with a hint. `get_user_details` uses the same words when it fails for other reasons, so the message says only that Fullstory couldn't find the user.

## Which tool each command uses

| Command                              | v2 tool                                                   | v1 fallback or tool                             |
| ------------------------------------ | --------------------------------------------------------- | ----------------------------------------------- |
| `metrics compute --file`             | `v2_compute_metric` (REST too)                            | none: asks for a saved metric instead           |
| `metrics compute <id>`               | none yet (REST has a route)                               | `compute_metric`, mapped                        |
| `metrics get`                        | `v2_get_metric`                                           | `get_metric`, without the spec                  |
| `metrics create --file`              | `v2_build_metric`                                         | none: asks for a question instead               |
| `metrics create "<question>"`        | none: runs a model                                        | `build_metric`                                  |
| `metrics list`, `segments list`      | none yet                                                  | `get_metric`, `get_segment`                     |
| `segments get`                       | `v2_get_segment`                                          | `get_segment`, without the filter               |
| `segments create --file`             | `v2_build_segment`                                        | none: asks who to match instead                 |
| `segments create "<who>"`            | none: runs a model                                        | `build_segment`                                 |
| `sessions list --segment`            | `v2_get_sessions`                                         | `get_sessions`                                  |
| `sessions list --file`               | `v2_get_sessions`                                         | none: asks for a saved segment instead          |
| `sessions list --metric`             | none yet                                                  | `get_sessions`                                  |
| `sessions list --all-sessions`       | none: v2 has no such option                               | `get_sessions` with `include_matching_sessions` |
| `sessions events`, `sessions review` | none yet                                                  | `get_session_events`, `review-summary`          |
| `users get <id>`                     | none yet                                                  | `get_user_details`                              |
| `users get` by email, name or uid    | `v2_get_sessions` to find the ID, then `get_user_details` | none: asks for the user ID instead              |

## Known gaps today

- The REST route for computing a metric (`/v3beta/analytics/metrics/compute`) doesn't accept login tokens yet, only API keys.
- `metrics compute --file` needs `v2_compute_metric` on MCP. An org without it gets "This org can't compute a metric from a spec yet." until the command moves to the REST route.
- REST has a route for computing a saved metric (`POST /v3beta/analytics/metrics/{id}/compute`), but `metrics compute <id>` still maps `compute_metric` for now. Moving to the route is a later change.
- Compute rows and totals keep the v1 `segment` field, which v3 has no field for. Moving `metrics compute <id>` to the REST route must keep a way to tell segments apart.
- MCP `compute_metric` returns trend rows with the date only, so `metrics compute <id>` can't show hours until it moves to the REST route.
- `v2_compute_metric` also sends hourly trend rows with the date only in `from` and `to`, so `metrics compute --file` shows hourly buckets that look the same. That's a server-side issue.
- There is no REST route for segments or sessions.
- `v2_get_segment` doesn't send the segment's name, description or URL, so `segments get` shows them only on the v1 fallback.
- The v3 compute response has no link to Fullstory, so `metrics compute` doesn't print one.
- REST sends a spec's problems one per line. When a problem repeats a value from the spec that holds a line break, REST shows it as two problems and MCP as one.
