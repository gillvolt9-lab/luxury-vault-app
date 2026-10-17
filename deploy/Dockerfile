# Luxury Vault cloud coordinator: scheduler, durable queue (SQLite on a persistent volume),
# discovery/research/script/package via OpenAI, FFmpeg media stages with espeak-ng narration.
# Build from the repo root:  docker build -f deploy/Dockerfile -t luxury-vault .
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npx next build && npx esbuild src/server/index.ts --bundle --platform=node --target=node22 --format=cjs --outfile=server-dist/server.cjs

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg espeak-ng ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/server-dist/server.cjs ./server.cjs
COPY --from=build /app/out ./ui
ENV LV_HOST=0.0.0.0 LV_PORT=8080 LV_DATA_DIR=/data LV_UI_DIR=/app/ui NODE_NO_WARNINGS=1
# Required at runtime (set as platform secrets, never in this file):
#   LV_ADMIN_TOKEN, WORKER_AUTH_TOKEN, OPENAI_API_KEY,
#   YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, YOUTUBE_REFRESH_TOKEN, optional PEXELS_API_KEY
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.cjs"]
