# DarkFabManager

DarkFabManager is a local, single-user development manager. The UI is in English. Each ticket is a JSON file in its repository under `.darkfab/tickets/`. SQLite stores project settings, agent profiles, schedules, run history, comments and checks, but no persistent ticket table. A separate local state file under `data/ticket-state/` holds mutable workflow status.

## Start with Docker

Requirements: Docker Compose and an existing GitHub repository accessible to the GitHub CLI in the container.

```sh
docker compose up --build
```

To pull the current Git branch, rebuild the image with current base images, and restart the container, run `./update-and-restart.sh` from this repository. It waits for the health endpoint before reporting that DarkFab is ready. `git pull --ff-only` stops if incoming changes cannot be applied without overwriting local work. The `./data` directory remains mounted and is not reset.

Open <http://127.0.0.1:3000>. Select a GitHub repository in the project wizard. DarkFab clones it automatically into `./data/repos/<owner>/<name>` and uses separate ticket worktrees under `./data/worktrees`. It fetches and fast-forwards the target branch before an agent run. No host project repository is mounted or modified. SQLite, checkouts, and worktrees are kept in `./data`.

The image includes Git, GitHub CLI, Codex CLI and Claude Code CLI. Use **Agents & roles → Sign in** for each provider; CLI credentials persist in `./data/home` inside the Docker volume. Login starts the provider's browser or device flow and shows its instructions in the UI. For Ollama, Compose points to `host.docker.internal:11434`; configure Ollama to accept connections from Docker. The app does not automatically use paid API credentials.

## Start directly on Linux

Requires Node.js 24+, npm, Git, GitHub CLI, and at least one supported provider CLI or Ollama.

```sh
npm ci
npm run build
npm start
```

The app listens on `127.0.0.1:3000` by default. `npm run dev` starts the API and Vite development server; open the Vite URL. Set `DATA_DIR` for persistent data and `PROJECT_ROOT` to restrict project paths. The Docker configuration uses `/data/repos` as that root. `HOST` and `PORT` control the bind address.

Run `npm test` for API, persistence and a complete simulated workflow using local Git and fake provider/GitHub CLIs. Run `npm run build` for TypeScript and frontend checks.

## Workflow

Select an existing GitHub repository to create a project; DarkFab clones it into its data directory. Then use **Initialize** to create `.darkfab/`. If `.darkfab/tickets/` already exists, adding the repository imports its tickets into a fresh manager; tracked ticket files are treated as completed. **Analyze & create drafts** reads the README and top-level layout, updates `.darkfab/project.json`, and creates provisional draft tickets; review them before approval. Draft ticket files are excluded through the repository's local Git exclude file. Add a Story or Bugfix ticket with desired and unacceptable behavior, acceptance criteria, agent assignments and dependencies. **Approve for Ready Check** starts the automatic workflow. An unambiguous ticket moves to Todo, then an implementation agent works in a dedicated Git worktree. The manager commits the ticket file together with the code, pushes the branch, creates a pull request, asks a separate test agent to verify the result, waits for configured GitHub checks, and merges only after checking the PR head, target branch and ticket revision. Failed verification requests repair; three unsuccessful repair rounds return the ticket to Draft.

Create named agent profiles with animal avatars and assign them by role in the ticket editor. Tickets can require named capabilities for implementation or testing; scheduling blocks when the assigned profile does not declare them. The implementing agent's name and the Story/Bugfix type appear in the Git commit. Daily scheduled jobs create approved tickets at a configured local time and IANA time zone. Quota retries can be enabled in **Agents & roles** and resume automatically with bounded backoff. Set global or agent-specific Codex/Claude permission modes there too; blocked approval requests surface as `approval_needed` on the ticket. Pause the scheduler or a ticket, cancel a run, and inspect live events in **Runs**. A restart marks active runs as interrupted; resume is explicit. No worktree with uncommitted changes is automatically deleted.

## Current limits

The app is intended for a trusted local machine and trusted repositories. A worktree is not a security boundary. The Ollama adapter has a bounded tool loop, but its command tool executes in the worktree without a container-level per-run sandbox. Codex runs non-interactively. In Docker, its inner Linux sandbox cannot create a namespace, so the worker uses Codex full access inside the container when Never prompt is selected. The container has access to its data volume and the Codex configuration mount; use this mode only with repositories and agent instructions you trust. Manual approval is unavailable to background runs, and automatic review requires a host environment where the Codex sandbox works. Claude uses its CLI permission mechanism. Capability matching checks declared profile labels; it does not verify that a Blender or other MCP server is connected. GitHub branch protection and required manual approvals are left to GitHub. The manager does not create GitHub repositories, deploy apps or manage multiple users. Repository analysis produces provisional tickets from filenames and README content; it does not claim to fully reconstruct behavior. Codex models come from its app-server catalog, Ollama models from `/api/tags`; Claude's CLI does not expose a comparable catalog here, so its model ID remains editable.

The end-to-end GitHub flow needs a valid authenticated `gh` session, reachable GitHub, a pushable `origin` remote and provider authentication. These external integrations are not exercised by the local build.

## Register the application MCP

In Settings → Providers, use **Set up application MCP**. Codex registration is read back and verified; restart Codex afterwards so existing sessions load `darkfab-manager`. Docker Compose mounts `${CODEX_HOME:-$HOME/.codex}` at `/host-codex` so the button updates the host user’s Codex configuration. This mount grants the trusted local manager access to that Codex directory; the container user needs write permission. Worker credentials continue to use `/data/home`. Recreate older containers with `docker compose up -d --build` to apply the mount. For a custom deployment, mount the host Codex directory and set `MCP_CODEX_HOME` to its container path.

Claude registration uses user scope for the account running the manager. In Docker that is the container account; the UI displays the command to run on the host for desktop Claude. Setup errors are displayed instead of reporting successful registration.

### Inspect DarkFab inside Docker

Run these commands from any agent worktree in the manager container. The default URL is
`http://127.0.0.1:3000/`, which serves the running manager. To inspect unbuilt changes,
start the worktree's Vite server inside the same container and select its port.

```sh
/usr/local/bin/darkfab-browser > /tmp/manager.html
/usr/local/bin/darkfab-browser /tmp/manager.png
PORT=5173 /usr/local/bin/darkfab-browser /tmp/preview.png
```

The helper launches Playwright's bundled headless Chromium (`PLAYWRIGHT_BROWSERS_PATH=/ms-playwright`) with a fresh Playwright context
and filters page requests to the selected origin. Use only trusted local apps.
Chromium's process sandbox is disabled because Docker restricts namespace creation.
The browser runs with the agent's filesystem permissions. No display, additional
capabilities or host browser is needed.

Inside the container, `npm run smoke:browser` runs the same check. Repeat it from the repository root with Docker installed.

```sh
docker build -t darkfab-smoke .
docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges darkfab-smoke sh scripts/browser-smoke.sh
```
