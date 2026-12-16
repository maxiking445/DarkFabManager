# DarkFab MCP

`POST /mcp` speaks JSON-RPC 2.0 (`initialize`, `tools/list`, `tools/call`). Tools run through the same routes and services as the UI, so validation and workflow rules are identical. The full JSON Schema of each tool is returned by `tools/list`.

## Admin scope

Tools marked **admin** change sensitive configuration, destroy data or start work. They need `Authorization: Bearer <token>`, where the token is the value of `DARKFAB_MCP_ADMIN_TOKEN` (at least 16 characters) in the manager's environment. Without a configured token every admin tool is denied.

Generate a token with `openssl rand -hex 32`, set it for the manager (Docker Compose passes it through), then register your own CLI with it:

```bash
claude mcp add --scope user --transport http darkfab-manager http://127.0.0.1:3000/mcp --header "Authorization: Bearer $DARKFAB_MCP_ADMIN_TOKEN"
codex mcp add darkfab-manager --url http://127.0.0.1:3000/mcp --bearer-token-env-var DARKFAB_MCP_ADMIN_TOKEN
```

The "Set up" button in Settings registers without the header and replaces an existing entry. Agents started by DarkFab get no token and can use open tools only.

The scope applies to MCP only. The HTTP API has no authentication, and a process with access to the manager's host or container can bypass MCP. Keep the app on a trusted machine.

## Errors

| Case | Response |
| --- | --- |
| Request without a method | JSON-RPC error `-32600` |
| Unsupported method | JSON-RPC error `-32601` |
| Unknown tool, or arguments that do not match the schema | JSON-RPC error `-32602` |
| Unexpected server failure | JSON-RPC error `-32603`, without details |
| Missing admin scope, not found, workflow rule or API validation | Tool result with `isError: true` and the reason as text |
| Bulk move with any failed ticket | Tool result with `isError: true` and `{ error, moved, unchanged, failed, counts }`, the same per-ticket result the API returns |

Tools that delete data or cancel a run also require `"confirm": true`.

## Partial updates

`update_ticket`, `update_project`, `update_schedule` and `update_agent` merge the supplied fields into the current record, then apply the API's full validation. A nested object such as `definition` or `check_config` is replaced as a whole. `update_ticket` raises the revision; a ticket past Draft becomes `stale` until resumed, and assignments cannot change during a run.

## Not exposed

- Provider and GitHub sign-in (`/api/login/*`), because it handles authorization codes and links.
- The live event stream (`/api/events`). Poll `get_run_events` instead.
- The API has no operation to merge, or to delete a project or a scheduled job, so MCP has none either.

Responses redact recognised credential formats. This is a safety net and cannot recognise every secret, so do not put secrets in tickets or logs. Provider health omits CLI output and error text.

## Tools

A `?` marks an optional argument.

| Tool | Scope | Arguments | Description |
| --- | --- | --- | --- |
| `get_health` | open | none | Check that the manager answers |
| `list_projects` | open | none | List DarkFab projects |
| `get_project` | open | `id` | Read one project including its definition |
| `create_project` | admin | `name`, `repo_path?`, `github_repo?`, `target_branch?`, `definition?` | Register a project from a local repository path or a GitHub repository |
| `update_project` | admin | `id`, `name?`, `repo_path?`, `github_repo?`, `target_branch?`, `definition?` | Update the supplied project fields. A supplied definition replaces the whole definition. |
| `inspect_repository` | admin | `path` | Detect the toolchain of a local repository path |
| `list_project_build_files` | open | `id` | Names of the build files found in a project repository (contents are not returned) |
| `initialize_project` | admin | `id` | Create the .darkfab folder and import its tickets |
| `analyze_project` | admin | `id` | Analyze the repository and create provisional draft tickets |
| `list_project_issues` | open | `id` | List open GitHub issues of a project |
| `import_project_issues` | admin | `id` | Import open GitHub issues as draft tickets |
| `list_github_repositories` | admin | none | List GitHub repositories visible to the manager |
| `clone_github_repository` | admin | `repo` | Clone a GitHub repository (owner/name) into the managed folder |
| `list_tickets` | open | `project_id?` | List tickets, optionally by project |
| `search_tickets` | open | `query`, `project_id?`, `current_project_id?` | Search tickets across projects by ID, title or project name |
| `get_ticket` | open | `id` | Read a ticket with comments, dependencies, links, runs and checks |
| `get_ticket_instructions` | open | `id`, `role` | Preview the instructions an agent role would receive for a ticket |
| `create_ticket` | open | `title`, `description?`, `acceptance?`, `instructions?`, `test_instructions?`, `ticket_type?`, `desired_behavior`, `unacceptable_behavior`, `agent_assignments?`, `review_agents?`, `required_capabilities?`, `role_models?`, `check_config?`, `project_id` | Create a draft ticket for an existing project |
| `update_ticket` | open | `id`, `title?`, `description?`, `acceptance?`, `instructions?`, `test_instructions?`, `ticket_type?`, `desired_behavior?`, `unacceptable_behavior?`, `agent_assignments?`, `review_agents?`, `required_capabilities?`, `role_models?`, `check_config?` | Update the supplied ticket fields. Raises the revision; a ticket past Draft becomes stale until it is resumed. |
| `delete_ticket` | admin | `id`, `confirm` | Delete a ticket with its comments and history. Running tickets cannot be deleted. |
| `add_comment` | open | `id`, `body` | Add a comment to a ticket |
| `answer_ticket` | admin | `id`, `body` | Answer an open question: add the answer as a comment and resume the ticket |
| `set_ticket_assignee` | open | `id`, `kind`, `agent_id?`, `role?` | Assign a ticket to nobody, a human or an agent |
| `link_tickets` | open | `id`, `ticket_id` | Add an informational link between two tickets |
| `unlink_tickets` | open | `id`, `ticket_id` | Remove the link between two tickets |
| `set_ticket_dependencies` | admin | `id`, `ids` | Replace the dependencies of a ticket. Removing one can release waiting work. |
| `move_ticket` | admin | `id`, `status`, `comment?` | Move a ticket to another column under the manual move rules |
| `bulk_move_tickets` | admin | `project_id`, `ids`, `status`, `comment?` | Move several tickets of one project. Reports each ticket; any failure marks the result as an error. |
| `approve_ticket` | admin | `id` | Approve a draft ticket so it enters Ready Check |
| `move_ticket_to_top` | open | `id` | Give a waiting ticket the highest priority in its queue |
| `resume_ticket` | admin | `id` | Resume a blocked or paused ticket |
| `pause_ticket` | open | `id` | Pause a ticket |
| `get_queue` | open | none | Read the waiting queues and their versions |
| `reorder_queue` | open | `status`, `ids`, `version` | Reorder one queue; version must match the queue that was read |
| `list_runs` | open | `ticket_id?` | List the latest 100 runs, optionally for one ticket |
| `get_run` | open | `id` | Read the state of one run |
| `get_run_events` | admin | `id` | Read the log events of a run (credentials are redacted) |
| `cancel_run` | admin | `id`, `confirm` | Cancel an active run |
| `list_schedules` | open | none | List scheduled jobs with their last run |
| `create_schedule` | admin | `project_id?`, `agent_id?`, `scope?`, `title`, `instructions`, `utc_time?`, `cron?`, `timezone?`, `enabled?` | Create a project or global scheduled runner job (scope defaults to global) |
| `update_schedule` | admin | `id`, `project_id?`, `agent_id?`, `scope?`, `title?`, `instructions?`, `utc_time?`, `cron?`, `timezone?`, `enabled?` | Update the supplied fields of a scheduled job |
| `set_schedule_enabled` | admin | `id`, `enabled` | Enable or disable a scheduled job |
| `run_schedule` | admin | `id` | Start a scheduled job now |
| `get_profile` | open | none | Read the user profile |
| `update_profile` | open | `name`, `avatar?` | Update the user name and picture |
| `get_settings` | open | none | Read the manager settings |
| `update_settings` | admin | `paused?`, `limits?`, `providerLimits?`, `autoRetryQuota?`, `retryMinutes?`, `agentPermissions?`, `role:clarify?`, `role:implement?`, `role:test?`, `role:review?`, `role:ux?` | Update the supplied manager settings |
| `reset_role_instructions` | admin | `key`, `project_id?` | Reset global role instructions, or remove a project override |
| `get_provider_health` | open | none | Availability, sign-in state, models and pauses of the providers |
| `resume_provider` | admin | `provider`, `model?` | Lift the quota pause of a provider model |
| `get_mcp_status` | open | none | Whether the application MCP is registered for the agents DarkFab starts |
| `setup_mcp` | admin | `provider` | Register the application MCP with a CLI on the host |
| `list_agents` | open | none | List DarkFab agent profiles with their IDs and roles |
| `get_agent` | open | `id` | Inspect an agent profile by ID |
| `create_agent` | admin | `name`, `roles?`, `provider`, `model?`, `avatar?`, `instructions?`, `capabilities?`, `permissions?`, `enabled?`, `thinking_level?` | Create an agent profile. Set roles using existing role catalog keys. |
| `update_agent` | admin | `name?`, `roles?`, `provider?`, `model?`, `avatar?`, `instructions?`, `capabilities?`, `permissions?`, `enabled?`, `thinking_level?`, `id` | Update the supplied fields of an existing agent profile |
| `delete_agent` | admin | `id`, `confirm` | Delete an agent profile. Agents referenced by tickets or schedules cannot be deleted. |
| `list_roles` | open | none | List roles with their stable keys and global instructions |
| `get_role` | open | `key` | Inspect a role, including global instructions and project overrides |
| `create_role` | admin | `name`, `icon?`, `instructions?`, `key` | Create a role with optional global instructions |
| `update_role` | admin | `name?`, `icon?`, `instructions?`, `project_id?`, `key` | Update role metadata or instructions. Set project_id to edit instructions for one project. |
| `delete_role` | admin | `key`, `confirm` | Delete a custom role and its instructions in all scopes. Roles assigned to agents cannot be deleted. |
