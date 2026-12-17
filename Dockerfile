FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git gh ca-certificates curl && rm -rf /var/lib/apt/lists/*
RUN npm install -g @openai/codex @anthropic-ai/claude-code
WORKDIR /app
COPY package*.json ./
COPY contract/package.json contract/
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci
# Browser for agents that verify UI changes (Playwright tests). Shared path so the non-root user and every ticket worktree find it.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN npx playwright install --with-deps chromium && chmod -R a+rX /ms-playwright && rm -rf /var/lib/apt/lists/*
COPY . .
RUN chmod 755 scripts/darkfab-browser.mjs && ln -s /app/scripts/darkfab-browser.mjs /usr/local/bin/darkfab-browser
ENV DARKFAB_BROWSER=/usr/local/bin/darkfab-browser
RUN npm run build
# Security boundary for screenshot uploads: agents run as "node" and must not reach the upload token.
# - /app stays owned by root, so they cannot replace the capture helper or the manager's code.
# - The manager and its helper run from an execute-only copy of Node. Linux makes such a process non-dumpable,
#   so other processes of the same user cannot read its memory, environment or pipes.
RUN mkdir -p /data && chown -R node:node /data && install -m 0111 "$(command -v node)" /usr/local/bin/darkfab-node
# The tsx cache lives in /tmp, where an agent could plant code for the manager.
ENV TSX_DISABLE_CACHE=1
ENV NODE_ENV=production DATA_DIR=/data HOST=0.0.0.0 PORT=3000
EXPOSE 3000
USER node
CMD ["sh", "-c", "mkdir -p \"$HOME\" && exec darkfab-node --disable-sigusr1 --import tsx backend/src/index.ts"]
