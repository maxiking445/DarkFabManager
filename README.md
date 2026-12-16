# DarkFabManager

DarkFabManager is a local, single-user development manager. The UI is in English. Each ticket is a JSON file in its repository under `.darkfab/tickets/`. SQLite stores project settings, agent profiles, schedules, run history, comments and checks, but no persistent ticket table. A separate local state file under `data/ticket-state/` holds mutable workflow status.

## Start with Docker

**Existing Docker installations must import before starting or running the update script.** See below.

Requirements: Docker Compose and an existing GitHub repository accessible to the GitHub CLI in the container.

```sh
docker compose up --build
```

To pull the current Git branch, rebuild the image with current base images, and restart the container, run `./update-and-restart.sh` from this repository. It waits for the health endpoint before reporting that DarkFab is ready. `git pull --ff-only` stops if incoming changes cannot be applied without overwriting local work. If the script finds a legacy database in `./data` and the selected volume is missing its database, it stops before recreating the manager.

Open <http://127.0.0.1:3000>. Select a GitHub repository in the project wizard. DarkFab clones it automatically into `/data/repos/<owner>/<name>` and uses separate ticket worktrees under `/data/worktrees`. It fetches and fast-forwards the target branch before an agent run. No host project repository is mounted or modified. SQLite, checkouts, and worktrees are kept in the Compose volume `darkfab-data` mounted at `/data`. Keep the same Compose project name across updates and avoid `docker compose down -v`, which deletes the volume.

The image includes Git, GitHub CLI, Codex CLI and Claude Code CLI. Use **Agents & roles → Sign in** for each provider; CLI credentials persist in `/data/home` inside the Docker volume. Login starts the provider's browser or device flow and shows its instructions in the UI. For Ollama, Compose points to `host.docker.internal:11434`; configure Ollama to accept connections from Docker. The app does not automatically use paid API credentials.

## Import previous Docker data

Keep the same Compose project name. From the Compose directory with the new files, stop the old manager with `docker compose down` and stop any other processes writing to `./data`. Back up the entire legacy directory including hidden files and any SQLite WAL files. Then run each command in order and stop on any error.

```sh
docker compose build manager
docker compose run --rm --no-deps -T --user root -v "$PWD/data:/legacy:ro" manager sh scripts/import-data.sh
docker compose up -d
```

The temporary root process copies the read-only directory including SQLite sidecars, ticket state, CLI home, clones and worktrees, then restores container ownership. The new manager sees the same absolute paths under `/data` that the old manager used. The importer refuses missing databases and nonempty destinations. An interrupted import leaves a marker that blocks manager startup on that volume. If you already started a fresh instance or an import failed, stop the manager and preserve that volume. Set a new unused project name with `export COMPOSE_PROJECT_NAME=darkfab-import`, repeat the import with the original legacy directory, and keep that project name for future commands.

Check projects and tickets in the UI and run `docker compose exec manager git -C /data/repos/OWNER/REPO worktree list` before archiving the original directory outside the checkout. To roll back, stop the new manager and use the previous Compose configuration with the original directory. Later volume changes need separate reconciliation.

## Connect a worker to host MCP

Expose a Streamable HTTP service on a host interface reachable from Docker, restricting inbound access to Docker clients. A host loopback-only listener may need a forwarding proxy on the bridge interface. Container localhost points to the container. Compose maps `host.docker.internal` to the host gateway. For a service on port 8765 requiring a bearer token, run in Bash on the host

```sh
read -rsp 'Host MCP token: ' HOST_MCP_TOKEN
export HOST_MCP_TOKEN
docker compose up -d
docker compose exec manager codex mcp add host-tools --url http://host.docker.internal:8765/mcp --bearer-token-env-var HOST_MCP_TOKEN
docker compose exec manager codex mcp get host-tools
```

Registration persists in the volume. Supply the token again on recreation. All worker processes can read this variable. Use a scoped credential and HTTPS outside a trusted local network. No socket or filesystem share is needed.

With host port 3000 free, run `node scripts/docker-smoke.mjs` from the repository root with Node 24 and Docker Compose. The smoke test exercises the managed clone API using a local Git fixture, checks a project, ticket and linked worktree after restart and rebuild, and verifies that the Compose checkout stays untouched. It starts a temporary bearer-protected MCP service on a random host port, registers it with container Codex and uses an ephemeral Codex thread in the worktree to call the tool. It also checks DarkFab tool discovery over host loopback and removes its isolated test project and volume.

## Start directly on Linux

Requires Node.js 24+, npm, Git, GitHub CLI, and at least one supported provider CLI or Ollama.

```sh
npm ci
npm run build
npm start
```

The app listens on `127.0.0.1:3000` by default. `npm run dev` starts the API and the Vite development server (`frontend`); open the Vite URL. Set `DATA_DIR` for persistent data and `PROJECT_ROOT` to restrict project paths. The Docker configuration uses `/data/repos` as that root. `HOST` and `PORT` control the bind address.

Run `npm test` for API, persistence and a complete simulated workflow using local Git and fake provider/GitHub CLIs. Run `npm run build` for TypeScript and frontend checks.
Run `npx playwright install chromium` to install the test browser, then run `npm run test:dialogs` to check dialog placement and dismissal at desktop and narrow widths.

## Continuous integration

CI runs on pull requests and pushes to `main`. Open the **verify** check in the pull request to see the first failing step and its logs.

To reproduce the checks from the repository root on Linux, use Node.js 24, npm, Git and a running Docker engine. No production credentials are required.

```sh
npm ci --include=dev &&
npm test &&
npm run build &&
docker build --tag darkfabmanager:ci .
```

## Project layout

The repository is an npm workspace with three packages that only meet at the API contract.

```
contract/   openapi.yaml (the contract), schema.d.ts (generated types), ticket-status.ts (code both sides share)
backend/    Fastify API, SQLite, ticket engine and agent runners   (backend/src)
frontend/   React + Vite single page app                            (frontend/src)
tests/      Playwright browser tests (need Chromium: npx playwright install chromium)
```

**Backend** (`backend/src`): `routes/` has one file per API area, `schemas.ts` validates requests, `serializers.ts` shapes responses, `services/` holds logic that is not HTTP (repository files, MCP server), and `engine/` is the ticket workflow split by concern (dispatch, runner, git, pull requests, verification, scheduler).

**Frontend** (`frontend/src`): `App.tsx` wires the URL, workspace data and the ticket dialog to the views. `features/<area>/` holds one folder per screen (board, tickets, projects, runs, decisions, settings, agents), `components/ui` has the shared building blocks (Button, Modal, TextField, Badge, ...), `components/layout` the shell, `hooks/` the data hooks, `services/` the typed API client and `styles/` the CSS in small files imported in order by `styles/index.css`.

### Changing the API

1. Edit `contract/openapi.yaml`.
2. Run `npm run contract:generate` to update `contract/schema.d.ts`.
3. Change backend and frontend; both are type-checked against the generated types.

`backend/src/contract.test.ts` fails when a route exists only in the contract or only in the server, and when real responses no longer match their schemas. `npm run build` fails when `schema.d.ts` is out of date.

Tests: `npm test` runs backend and frontend unit tests. Browser tests: `node --import tsx --test tests/<file>` after `npm run build` (see the header of each file).

## Workflow

Select an existing GitHub repository to create a project; DarkFab clones it into its data directory. Then use **Initialize** to create `.darkfab/`. If `.darkfab/tickets/` already exists, adding the repository imports its tickets into a fresh manager; tracked ticket files are treated as completed. **Analyze & create drafts** reads the README and top-level layout, updates `.darkfab/project.json`, and creates provisional draft tickets; review them before approval. Draft ticket files are excluded through the repository's local Git exclude file. Add a Story or Bugfix ticket with desired and unacceptable behavior, acceptance criteria, agent assignments and dependencies. **Approve for Ready Check** starts the automatic workflow. An unambiguous ticket moves to Todo, then an implementation agent works in a dedicated Git worktree. The manager commits the ticket file together with the code, pushes the branch, creates a pull request, asks a separate test agent to verify the result, waits for configured GitHub checks, and merges only after checking the PR head, target branch and ticket revision. Failed verification requests repair; three unsuccessful repair rounds return the ticket to Draft.

Create named agent profiles with animal avatars and assign them by role in the ticket editor. Tickets can require named capabilities for implementation or testing; scheduling blocks when the assigned profile does not declare them. The implementing agent's name and the Story/Bugfix type appear in the Git commit. Daily scheduled jobs create approved tickets at a configured local time and IANA time zone. Quota retries can be enabled in **Agents & roles** and resume automatically with bounded backoff. Set global or agent-specific Codex/Claude permission modes there too; blocked approval requests surface as `approval_needed` on the ticket. Pause the scheduler or a ticket, cancel a run, and inspect live events in **Runs**. A restart marks active runs as interrupted; resume is explicit. No worktree with uncommitted changes is automatically deleted.

## Current limits

The app is intended for a trusted local machine and trusted repositories. A worktree is not a security boundary. The Ollama adapter has a bounded tool loop, but its command tool executes in the worktree without a container-level per-run sandbox. Codex runs non-interactively. In Docker, its inner Linux sandbox cannot create a namespace, so the worker uses Codex full access inside the container when Never prompt is selected. The container has access to its data volume and any optional Codex configuration mount; use this mode only with repositories and agent instructions you trust. Manual approval is unavailable to background runs, and automatic review requires a host environment where the Codex sandbox works. Claude uses its CLI permission mechanism. Capability matching checks declared profile labels; it does not verify that a Blender or other MCP server is connected. GitHub branch protection and required manual approvals are left to GitHub. The manager does not create GitHub repositories, deploy apps or manage multiple users. Repository analysis produces provisional tickets from filenames and README content; it does not claim to fully reconstruct behavior. Codex models come from its app-server catalog, Ollama models from `/api/tags`; Claude's CLI does not expose a comparable catalog here, so its model ID remains editable.

The end-to-end GitHub flow needs a valid authenticated `gh` session, reachable GitHub, a pushable `origin` remote and provider authentication. These external integrations are not exercised by the local build.

## Register the application MCP

Run `codex mcp add darkfab-manager --url http://127.0.0.1:3000/mcp` on the host and restart Codex. Compose publishes the app on host loopback only. Verify tool discovery with

```sh
curl -fsS http://127.0.0.1:3000/mcp -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

For optional automatic host Codex registration, start with `docker compose -f compose.yaml -f compose.codex.yaml up -d --build` and use **Settings → Providers → Set up application MCP**. This grants workers write access to the entire host Codex directory at `/host-codex`. Use only with trusted projects and a writable Codex directory. The default configuration leaves this mount out and the UI provides the host command.


Claude registration uses user scope for the account running the manager. In Docker that is the container account; the UI displays the command to run on the host for desktop Claude. Setup errors are displayed instead of reporting successful registration.

Use MCP's `list_agents`, `get_agent`, `create_agent`, `update_agent` and `delete_agent` to manage worker profiles. Agent IDs are numeric and the `roles` array uses role catalog keys. Use `list_roles`, `get_role`, `create_role`, `update_role` and `delete_role` to manage the catalog. A role's key is fixed at creation. Use `project_id` on `update_role` to save a project's instructions for that role. Omit it to edit global instructions.

DarkFab blocks agent deletion while any ticket assignment, reviewer chain or schedule refers to the agent. Built-in roles and roles assigned to any agent are protected. Deleting an unassigned custom role also removes its global and project instructions.
