# DarkFabManager

DarkFabManager is a local, single-user development manager. The UI is in English. Each ticket is a JSON file in its repository under `.darkfab/tickets/`. SQLite stores project settings, agent profiles, schedules, run history, comments and checks, but no persistent ticket table. A separate local state file under `data/ticket-state/` holds mutable workflow status.

## Start with Docker

Requirements: Docker Compose. GitHub features need a repository accessible to the GitHub CLI in the container, either existing or created with [Publish to GitHub](#publish-a-local-project-to-github).

```sh
docker compose up --build
```

To pull the current Git branch, rebuild the image with current base images, and restart the container, run `./update-and-restart.sh` from this repository. It waits for the health endpoint before reporting that DarkFab is ready. `git pull --ff-only` stops if incoming changes cannot be applied without overwriting local work. The `./data` directory remains mounted and is not reset.

Open <http://127.0.0.1:3000>. Select a GitHub repository in the project wizard. DarkFab clones it automatically into `./data/repos/<owner>/<name>` and uses separate ticket worktrees under `./data/worktrees`. It fetches and fast-forwards the target branch before an agent run. No host project repository is mounted or modified. SQLite, checkouts, and worktrees are kept in `./data`.

The image includes Git, GitHub CLI, Codex CLI and Claude Code CLI. Use **Agents & roles → Sign in** for each provider; CLI credentials persist in `./data/home` inside the Docker volume. Login starts the provider's browser or device flow and shows its instructions in the UI. For Ollama, Compose points to `host.docker.internal:11434`; configure Ollama to accept connections from Docker. The app does not automatically use paid API credentials.

### Provider usage

**Settings → Providers → Usage** shows the daily and weekly allowance of the signed-in plan, using the CLI's existing login. Readings are cached for five minutes and there is no polling; **Refresh** queries the provider again.

| Provider | Source | Shown |
| --- | --- | --- |
| Codex | [`codex app-server` `account/rateLimits/read`](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md) | Windows of exactly one day or one week |
| Claude | [Claude Code `/usage`](https://code.claude.com/docs/en/costs), run as `claude -p /usage` (no model request) | The weekly limits of a subscription plan |
| GitHub | None (`rate_limit` is API throttling, not a plan allowance) | Usage unavailable |
| Ollama | None | Usage unavailable |

Shorter windows such as the five-hour session limit are not shown. Claude prints `/usage` as text, so a changed CLI wording shows as unavailable.

## First launch

A fresh installation opens a setup guide: provider sign-in (Ollama uses `OLLAMA_URL`), an optional project, and **Your AI team** with every agent's provider and model. Both first steps can be skipped, and closing the guide is always possible. Progress is stored on the server, so it survives reloads. **Settings → Providers → Setup guide** resumes or restarts it without changing any configuration. Installations that existed before the guide do not open it automatically.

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

Select an existing GitHub repository to create a project; DarkFab clones it into its data directory. Then use **Initialize** to create `.darkfab/`. If `.darkfab/tickets/` already exists, adding the repository imports its tickets into a fresh manager; tracked ticket files are treated as completed. **Analyze & create drafts** reads the README and top-level layout, updates `.darkfab/project.json`, and creates provisional draft tickets; review them before approval. Draft ticket files are excluded through the repository's local Git exclude file. Add a Story or Bugfix ticket with desired and unacceptable behavior, acceptance criteria, agent assignments and dependencies. **Approve for Ready Check** starts the automatic workflow. An unambiguous ticket moves to Todo, then an implementation agent works in a dedicated Git worktree. The manager commits the ticket file together with the code, pushes the branch, creates a pull request, asks a separate test agent to verify the result, waits for configured GitHub checks, and merges only after checking the PR head, target branch and ticket revision. Failed verification returns the ticket to Ready Check; after three rounds it goes to Draft for a human.

Create named agent profiles with animal avatars and assign them by role in the ticket editor. Tickets can require named capabilities for implementation or testing; scheduling blocks when the assigned profile does not declare them. The implementing agent's name and the Story/Bugfix type appear in the Git commit. Scheduled jobs create approved tickets either daily at a local time or on a five-field cron expression (for example `*/3 * * * *` or `0 12 * * 1`), evaluated in the job's IANA time zone. If cron occurrences are missed because DarkFab was stopped or paused, one run starts for all of them. Quota retries can be enabled in **Agents & roles** and resume automatically with bounded backoff. Set global or agent-specific Codex/Claude permission modes there too; blocked approval requests surface as `approval_needed` on the ticket. Pause the scheduler or a ticket, cancel a run, and inspect live events in **Runs**. A restart marks active runs as interrupted; resume is explicit. No worktree with uncommitted changes is automatically deleted.

## Publish a local project to GitHub

A project without GitHub keeps working as before. To connect it later, sign in to GitHub and choose **Projects → Publish to GitHub**. DarkFab publishes its internal checkout (under `PROJECT_ROOT`); no host checkout is needed. Choose a name and private or public visibility, review the preview, then publish. A new repository is created in the signed-in account, the current branch with its history is pushed, and the project is linked. An existing repository is never reused or overwritten. Uncommitted and untracked files are not pushed.

Publishing is refused when the branch history contains `.darkfab/` or the manager database, files that usually hold credentials (such as `.env`, `.aws/credentials`, `.kube/config`, `config/database.yml` even without a password, or private keys), recognizable access tokens, private keys, cloud secret settings, or literal passwords, API keys, secrets and tokens (in file contents, including realistic-looking values in tests and examples; recognizable tokens and private keys also in commit messages), and when the checkout already has an `origin` remote. These checks cannot recognize every secret, so review the file list. If creation, push or linking fails, the local project stays unlinked and usable. A repository that was already created stays on GitHub; delete it there or choose another name before retrying.

After publishing, the checkout stays where it is and is updated from GitHub before agent runs like a managed clone.

## Screenshot evidence

During a ticket run an agent can attach a picture of a web page to its ticket with `node "$DARKFAB_SCREENSHOT" <http(s) URL> "<comment text>"` (options: `--width`, `--height`, `--full-page`). The helper uses the headless Chromium of the container. The command only sends the address and comment to the manager. The manager runs the capture helper, which alone receives the token for uploading images, valid for that one ticket and run; the agent's own token cannot upload. In the Docker image, agents cannot change the application files under `/app`, and cannot read the memory or pipes of the manager and the capture helper. Outside Docker this protection is absent. Agents still run as the same user as the manager and can write to `DATA_DIR`, including the database and stored attachments, so the token does not protect against an agent that edits stored data directly. The manager accepts PNG or JPEG, one frame, at most 5 MiB, 4096 pixels per side and 16777216 pixels. Images are re-encoded without metadata and stored with a thumbnail under `DATA_DIR/attachments/<ticket>/<run>/`; deleting the ticket removes them. Codex test and review runs outside Docker use a read-only sandbox without network access and cannot upload.

## Self-repair and retries

A technical error (Git, network, a crashed or blocked agent, a failed merge) does not stop a ticket. The ticket shows when it is retried next (after 1, 5, 15, 30 and 60 minutes). After five failed retries, or at once for problems that retrying cannot solve (missing login or executable, refused workflow permission), it is marked **human clarification needed**. **Retry / resume** starts it again. Tickets left behind by a crash or an older version are picked up automatically.

The clarification agent answers open points itself and records its decisions as a ticket comment; it asks you only what a human has to decide. A ticket that a tester or reviewer rejects returns to Ready Check. After three such rounds a human is asked.

A verified ticket is merged by the manager. The tester merges the target branch into the ticket branch first and resolves conflicts itself; if it cannot, or if GitHub checks fail, the implementation agent takes over. Local ticket file changes never block updating the managed clone.

## Current limits

The app is intended for a trusted local machine and trusted repositories. A worktree is not a security boundary. The Ollama adapter has a bounded tool loop, but its command tool executes in the worktree without a container-level per-run sandbox. Codex runs non-interactively. In Docker, its inner Linux sandbox cannot create a namespace, so the worker uses Codex full access inside the container when Never prompt is selected. The container has access to its data volume; use this mode only with repositories and agent instructions you trust. Manual approval is unavailable to background runs, and automatic review requires a host environment where the Codex sandbox works. Claude uses its CLI permission mechanism. Capability matching checks declared profile labels; it does not verify that a Blender or other MCP server is connected. GitHub branch protection and required manual approvals are left to GitHub. The manager creates GitHub repositories only through **Publish to GitHub**; it does not deploy apps or manage multiple users. Repository analysis produces provisional tickets from filenames and README content; it does not claim to fully reconstruct behavior. Codex models come from its app-server catalog, Ollama models from `/api/tags`; Claude's CLI does not expose a comparable catalog here, so its model ID remains editable.

The end-to-end GitHub flow needs a valid authenticated `gh` session, reachable GitHub, a pushable `origin` remote and provider authentication. These external integrations are not exercised by the local build.

## MCP tools

**Settings → Tools** is the catalog of MCP tools for the agents DarkFab runs. It contains the built-in **DarkFab** tool (server name `darkfab-manager`); installing other tools is not supported. DarkFab is enabled for Codex and Claude by default. Ollama and GitHub are not supported.

The global switch and each provider link are saved in the database and applied immediately and at every start to the CLI configuration of the DarkFab process of the container (`./data/home`). When DarkFab runs outside Docker it does not read or change any CLI configuration and shows the links as **unverified**; disabled links still block the tool for new runs. Disabling blocks the tool for new runs and removes only a `darkfab-manager` registration that DarkFab recorded writing itself. Any other registration is left alone, even one with this app's own address. This includes registrations made by earlier releases, which kept no such record; to remove one, run `claude mcp remove --scope user darkfab-manager` or `codex mcp remove darkfab-manager` inside the container. A link shows **configured** only after the provider CLI reports the registration and tool discovery succeeds; otherwise it shows **unverified** or **failed**. The switches control the MCP registration, they are not a security boundary: an agent with a shell can still reach the local HTTP API.

### Access from your own computer

**Set up host access** on the same tab shows the commands to copy into your own terminal, for example:

```sh
claude mcp add --scope user --transport http darkfab-manager http://127.0.0.1:3000/mcp
codex mcp add darkfab-manager --url http://127.0.0.1:3000/mcp
```

DarkFab does not change your computer's configuration and Docker Compose mounts no host CLI directory. Recreate containers from earlier versions with `docker compose up -d --build` to drop the old mount.

Use MCP's `list_agents`, `get_agent`, `create_agent`, `update_agent` and `delete_agent` to manage worker profiles. Agent IDs are numeric and the `roles` array uses role catalog keys. Use `list_roles`, `get_role`, `create_role`, `update_role` and `delete_role` to manage the catalog. A role's key is fixed at creation. Use `project_id` on `update_role` to save a project's instructions for that role. Omit it to edit global instructions.

DarkFab blocks agent deletion while any ticket assignment, reviewer chain or schedule refers to the agent. Built-in roles and roles assigned to any agent are protected. Deleting an unassigned custom role also removes its global and project instructions.
