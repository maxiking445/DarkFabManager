# DarkFab MCP

`POST /mcp` speaks JSON-RPC 2.0 (`initialize`, `tools/list`, `tools/call`). Every tool calls the same service function as the HTTP route behind the UI, so validation and workflow guards are identical. The full JSON Schema of each tool is returned by `tools/list`.

## Authentication

Every request, including `initialize` and `tools/list`, needs `Authorization: Bearer <token>`. Anything else is answered with HTTP 401 and JSON-RPC error `-32001`.

| Variable | Scope | May call |
| --- | --- | --- |
| `DARKFAB_MCP_TOKEN` | client | Tools marked **client** |
| `DARKFAB_MCP_ADMIN_TOKEN` | admin | All tools, including those that change sensitive configuration, destroy data or start work |

Tokens need at least 16 characters (`openssl rand -hex 32`). Docker Compose passes both through. Without a usable admin token every admin tool is denied. Without a usable client token, or when it equals the admin token, the manager generates a random one at startup.

**Agents started by DarkFab** get the client token through their environment and are registered automatically. They never receive the admin token.

**Your own CLI** needs a configured token in its environment. The configuration stores only the variable name:

```bash
claude mcp add --scope user --transport http darkfab-manager http://127.0.0.1:3000/mcp --header 'Authorization: Bearer ${DARKFAB_MCP_TOKEN}'
codex mcp add darkfab-manager --url http://127.0.0.1:3000/mcp --bearer-token-env-var DARKFAB_MCP_TOKEN
```

For admin access, use `DARKFAB_MCP_ADMIN_TOKEN` as the variable name instead. The "Set up" button in Settings registers the client variable and replaces an existing entry.

**Upgrading:** clients registered without a header stop working until they are registered again.

This protects MCP only. The HTTP API has no authentication, so a process that can reach the manager's port can bypass MCP and its scopes. Keep the app on a trusted machine.

## Errors

| Case | Response |
| --- | --- |
| Missing or unknown token | HTTP 401, JSON-RPC error `-32001` |
| Request without a method | JSON-RPC error `-32600` |
| Unsupported method | JSON-RPC error `-32601` |
| Unknown tool, or arguments that do not match the schema | JSON-RPC error `-32602` |
| Unexpected server failure | JSON-RPC error `-32603`, without details |
| Missing admin scope, not found, workflow rule or validation | Tool result with `isError: true` and the same reason the HTTP API gives |
| Failed git, gh or sign-in command | Tool result with `isError: true` and a generic message without command output |
| Bulk move with any failed ticket | Tool result with `isError: true` and `{ error, moved, unchanged, failed, counts }` |

Tools that delete or discard data, or cancel a run, require `"confirm": true`.

## Partial updates

`update_ticket`, `update_project`, `update_schedule` and `update_agent` merge the supplied fields into the current record, then apply the full validation. A nested object such as `definition` or `check_config` is replaced as a whole, except for the entries MCP does not show (see below). `update_ticket` raises the revision; a ticket past Draft becomes `stale` until resumed, and assignments cannot change during a run.

## Comments

A comment added with the admin token is a human comment by `User`, like one written in the UI. With the client token it is labelled `MCP client`, so that an agent cannot speak as you.

## What responses omit

- Runs carry IDs, role, provider, model, state, times and outcome. Instruction snapshots, result text, check evidence and run log text are not returned; read them in the UI.
- A waiting reason is returned only if it is one of the manager's fixed messages; others are replaced by a generic one. Queue entries say that an agent is paused, without the provider error.
- In comments written by agents or the manager, lines that also appear in a command or HTTP check report are replaced by `[check output omitted]`, and the error quoted by a manager escalation is left out. Human comments are unchanged.
- Settings are limited to the known fields. `limits` carries only the workflow roles and `providerLimits` only `codex`, `claude` and `ollama`; other keys are not returned. The same applies to the role keys of `roleModels`, `role_models` and `agent_assignments`. Provider health omits CLI output and error text.
- Catalog tools carry no link messages, which can quote CLI output. Provider usage carries only the windows, state and time of the reading.
- Agent profiles carry ID, name, roles, provider, model, avatar, enabled state, thinking level and permissions. Agent instructions and capabilities can be written but not read back; read them in the UI.
- Permissions carry only `codexApproval`, `claudeMode` and `claudeAllowedTools`, each only with a recognised value. A tool list with patterns such as `Bash(...)` is left out.
- Project definitions carry only `workerLimit`, `mergeMethod`, `mergeAfterReview`, `codeReview` and `roleModels`. `configured_settings` names the other known settings that are set, without their values.
- Ticket `check_config`, `instructions`, `test_instructions` and `required_capabilities` are never returned. `configured_checks` and `configured_settings` name what is set. `role_models` carries provider and model.
- Scheduled jobs carry no instructions, and roles carry no global or project instructions; `has_instructions` says whether there are any.
- GitHub issues carry number, title, URL and label names; GitHub repositories carry name, visibility and local path.
- These rules also apply to `get_ticket_instructions` and `analyze_project`. Instructions, commands, URLs and other configuration can be written but not read back; read them in the UI.

When `update_project`, `update_ticket`, `update_agent` or `update_settings` replaces one of these objects, stored entries that responses leave out are kept. They can be removed in the UI or through the HTTP API.

Ticket content (title, description, acceptance criteria, desired and unacceptable behavior, comments) and names are returned as written, with recognised credential formats redacted. No filter recognises every secret, so do not put secrets there. This includes agent comments that quote something in their own words.

## Not exposed

- Provider and GitHub sign-in (`/api/login/*`), because it handles authorization codes and links.
- The live event stream (`/api/events`). Poll `get_run_events` instead.
- Screenshot capture and image download (`/api/tickets/{id}/screenshots`, `/attachments/*`): capture belongs to a running agent with its own token. `get_ticket` lists attachment metadata.
- Upload and download of images embedded in ticket descriptions (`/api/attachments`): binary files. Descriptions are read and written as Markdown.
- The API has no operation to merge, or to delete a project or a scheduled job, so MCP has none either.

## Tools

A `?` marks an optional argument.

| Tool | Scope | Arguments | Description |
| --- | --- | --- | --- |
| `get_health` | client | none | Check that the manager answers |
| `list_projects` | client | none | List DarkFab projects |
| `get_project` | client | `id` | Read one project including its definition |
| `create_project` | admin | `name`, `repo_path?`, `github_repo?`, `target_branch?`, `definition?` | Register a project from a local repository path or a GitHub repository |
| `update_project` | admin | `id`, `name?`, `repo_path?`, `github_repo?`, `target_branch?`, `definition?` | Update the supplied project fields. A supplied definition replaces the whole definition. |
| `inspect_repository` | admin | `path` | Detect the toolchain of a local repository path |
| `list_project_build_files` | client | `id` | Names of the build files found in a project repository (contents are not returned) |
| `initialize_project` | admin | `id` | Create the .darkfab folder and import its tickets |
| `analyze_project` | admin | `id` | Analyze the repository and create provisional draft tickets |
| `list_project_issues` | client | `id` | List number, title, URL and labels of the open GitHub issues of a project |
| `import_project_issues` | admin | `id` | Import open GitHub issues as draft tickets |
| `list_github_repositories` | admin | none | List GitHub repositories visible to the manager |
| `clone_github_repository` | admin | `repo` | Clone a GitHub repository (owner/name) into the managed folder |
| `list_tickets` | client | `project_id?` | List tickets, optionally by project |
| `search_tickets` | client | `query`, `project_id?`, `current_project_id?` | Search tickets across projects by ID, title or project name |
| `get_ticket` | client | `id` | Read a ticket with comments, dependencies, links, runs and checks |
| `get_ticket_instructions` | client | `id`, `role` | Preview what an agent role would be given for a ticket (instruction texts are not returned) |
| `create_ticket` | client | `title`, `description?`, `acceptance?`, `instructions?`, `test_instructions?`, `ticket_type?`, `desired_behavior`, `unacceptable_behavior`, `agent_assignments?`, `review_agents?`, `required_capabilities?`, `role_models?`, `check_config?`, `project_id` | Create a draft ticket for an existing project |
| `update_ticket` | client | `id`, `title?`, `description?`, `acceptance?`, `instructions?`, `test_instructions?`, `ticket_type?`, `desired_behavior?`, `unacceptable_behavior?`, `agent_assignments?`, `review_agents?`, `required_capabilities?`, `role_models?`, `check_config?` | Update the supplied ticket fields. Raises the revision; a ticket past Draft becomes stale until it is resumed. |
| `delete_ticket` | admin | `id`, `confirm` | Delete a ticket with its comments and history. Running tickets cannot be deleted. |
| `add_comment` | client | `id`, `body` | Add a comment to a ticket. With admin scope it counts as a human comment, otherwise it is labelled "MCP client". |
| `answer_ticket` | admin | `id`, `body` | Answer an open question: add the answer as a comment and resume the ticket |
| `set_ticket_assignee` | client | `id`, `kind`, `agent_id?`, `role?` | Assign a ticket to nobody, a human or an agent |
| `link_tickets` | client | `id`, `ticket_id` | Add an informational link between two tickets |
| `unlink_tickets` | client | `id`, `ticket_id` | Remove the link between two tickets |
| `set_ticket_dependencies` | admin | `id`, `ids` | Replace the dependencies of a ticket. Removing one can release waiting work. |
| `move_ticket` | admin | `id`, `status`, `comment?` | Move a ticket to another column under the manual move rules |
| `bulk_move_tickets` | admin | `project_id`, `ids`, `status`, `comment?` | Move several tickets of one project. Reports each ticket; any failure marks the result as an error. |
| `approve_ticket` | admin | `id` | Approve a draft ticket so it enters Ready Check |
| `move_ticket_to_top` | client | `id` | Give a waiting ticket the highest priority in its queue |
| `resume_ticket` | admin | `id` | Resume a blocked or paused ticket |
| `pause_ticket` | client | `id` | Pause a ticket |
| `get_queue` | client | none | Read the waiting queues and their versions |
| `reorder_queue` | client | `status`, `ids`, `version` | Reorder one queue; version must match the queue that was read |
| `list_runs` | client | `ticket_id?` | List the latest 100 runs, optionally for one ticket |
| `list_run_history` | client | `source?`, `role?`, `limit?` | Run history filtered by source and role |
| `get_run` | client | `id` | Read the state of one run |
| `get_run_events` | admin | `id` | Read the event timeline of a run (kind and time; log text is not returned) |
| `cancel_run` | admin | `id`, `confirm` | Cancel an active run |
| `list_schedules` | client | none | List scheduled jobs with their last run (instructions are not returned) |
| `create_schedule` | admin | `project_id?`, `agent_id?`, `scope?`, `title`, `instructions`, `utc_time?`, `cron?`, `timezone?`, `enabled?` | Create a project or global scheduled runner job (scope defaults to global) |
| `update_schedule` | admin | `id`, `project_id?`, `agent_id?`, `scope?`, `title?`, `instructions?`, `utc_time?`, `cron?`, `timezone?`, `enabled?` | Update the supplied fields of a scheduled job |
| `set_schedule_enabled` | admin | `id`, `enabled` | Enable or disable a scheduled job |
| `run_schedule` | admin | `id` | Start a scheduled job now |
| `get_profile` | client | none | Read the user profile |
| `update_profile` | client | `name`, `avatar?` | Update the user name and picture |
| `update_onboarding` | client | `status?`, `step?`, `skipped?`, `project_id?` | Update the progress of the first-launch setup guide |
| `get_settings` | client | none | Read the manager settings |
| `update_settings` | admin | `paused?`, `limits?`, `providerLimits?`, `autoRetryQuota?`, `retryMinutes?`, `agentPermissions?`, `role:clarify?`, `role:implement?`, `role:test?`, `role:review?`, `role:ux?` | Update the supplied manager settings |
| `reset_role_instructions` | admin | `key`, `project_id?`, `confirm` | Reset global role instructions, or remove a project override |
| `get_provider_health` | client | none | Availability, sign-in state, models and pauses of the providers |
| `resume_provider` | admin | `provider`, `model?` | Lift the quota pause of a provider model |
| `get_provider_usage` | client | `provider`, `refresh?` | Daily and weekly plan usage of a provider |
| `list_tools` | client | none | The MCP tool catalog with the state of its provider links |
| `set_tool_enabled` | admin | `tool`, `provider?`, `enabled` | Switch a catalog tool on or off, for all providers or for one |
| `apply_tool` | admin | `tool` | Apply the saved provider links of a catalog tool again |
| `list_agents` | client | none | List DarkFab agent profiles with their IDs and roles |
| `get_agent` | client | `id` | Inspect an agent profile by ID |
| `create_agent` | admin | `name`, `roles?`, `provider`, `model?`, `avatar?`, `instructions?`, `capabilities?`, `permissions?`, `enabled?`, `thinking_level?` | Create an agent profile. Set roles using existing role catalog keys. |
| `update_agent` | admin | `name?`, `roles?`, `provider?`, `model?`, `avatar?`, `instructions?`, `capabilities?`, `permissions?`, `enabled?`, `thinking_level?`, `id` | Update the supplied fields of an existing agent profile |
| `delete_agent` | admin | `id`, `confirm` | Delete an agent profile. Agents referenced by tickets or schedules cannot be deleted. |
| `list_roles` | client | none | List roles with their stable keys (instructions are not returned) |
| `get_role` | client | `key` | Inspect a role and which projects override its instructions (instruction texts are not returned) |
| `create_role` | admin | `name`, `icon?`, `instructions?`, `key` | Create a role with optional global instructions |
| `update_role` | admin | `name?`, `icon?`, `instructions?`, `project_id?`, `key` | Update role metadata or instructions. Set project_id to edit instructions for one project. |
| `delete_role` | admin | `key`, `confirm` | Delete a custom role and its instructions in all scopes. Roles assigned to agents cannot be deleted. |
