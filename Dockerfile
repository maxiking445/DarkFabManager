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
RUN npm run build
RUN mkdir -p /data && chown -R node:node /data /app
ENV NODE_ENV=production DATA_DIR=/data HOST=0.0.0.0 PORT=3000
EXPOSE 3000
USER node
CMD ["sh", "-ec", "if [ -d \"$DATA_DIR/.darkfab-import-in-progress\" ]; then echo 'Data import is incomplete. See the migration instructions in README.md.' >&2; exit 1; fi; mkdir -p \"$HOME\"; exec npm start"]
