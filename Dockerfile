# HoopIQ prototype: one container serves the web app and the API, and runs the video worker.
# Postgres and Redis run beside it (see docker-compose.yml).

# 1. Build the web app.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY packages packages
COPY apps apps
RUN npm run build -w @hoopiq/web

# 2. Production dependencies only.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --omit=dev --no-audit --no-fund

# 3. Runtime: Ubuntu 24.04 for ffmpeg/ffprobe (probe, thumbnails, playback copies, clip and reel rendering).
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=node:22-bookworm-slim /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules node_modules
COPY package.json tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
COPY --from=build /app/apps/web/dist apps/web/dist
ENV PORT=3001 HOST=0.0.0.0 WEB_DIST=/app/apps/web/dist VIDEO_DIR=/data/videos VIDEO_WORKER=embedded AI_FEATURES=off
RUN mkdir -p /data/videos && chown -R ubuntu:ubuntu /data
USER ubuntu
VOLUME ["/data"]
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD node -e "fetch('http://127.0.0.1:3001/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# The API runs migrations on start, then serves the web app, the API and the embedded video worker.
CMD ["/app/node_modules/.bin/tsx", "apps/api/src/server.ts"]
