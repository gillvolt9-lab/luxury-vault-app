# Luxury Vault cloud image: one image, three roles (web | scheduler | worker) selected by LV_ROLE.
# Includes FFmpeg, Kokoro TTS (CPU, voice am_adam), the Linux caption renderer (Pillow) and OFL fonts.
# Build from the repo root:  docker build -f deploy/Dockerfile -t luxury-vault .
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npx next build && npx esbuild src/server/index.ts --bundle --platform=node --target=node22 --format=cjs --outfile=server-dist/server.cjs

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg python3 python3-venv espeak-ng ca-certificates curl && rm -rf /var/lib/apt/lists/*
# Kokoro 82M on CPU (Apache-2.0). The model is fetched at build time so workers start offline.
RUN python3 -m venv /opt/kokoro/venv \
 && /opt/kokoro/venv/bin/pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch \
 && /opt/kokoro/venv/bin/pip install --no-cache-dir "kokoro==0.9.4" soundfile pillow \
 && /opt/kokoro/venv/bin/pip install --no-cache-dir https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl \
 && HF_HOME=/opt/kokoro/hf /opt/kokoro/venv/bin/python -c "from kokoro import KPipeline; p=KPipeline(lang_code='a', repo_id='hexgrad/Kokoro-82M'); list(p('Test.', voice='am_adam'))"
# Open-licence (OFL) stand-ins for the macOS caption fonts (Didot → Playfair Display, Avenir Next → Montserrat).
RUN mkdir -p /usr/share/fonts/luxury-vault \
 && curl -fsSL -o /usr/share/fonts/luxury-vault/PlayfairDisplay.ttf "https://github.com/google/fonts/raw/main/ofl/playfairdisplay/PlayfairDisplay%5Bwght%5D.ttf" \
 && curl -fsSL -o /usr/share/fonts/luxury-vault/Montserrat.ttf "https://github.com/google/fonts/raw/main/ofl/montserrat/Montserrat%5Bwght%5D.ttf"
WORKDIR /app
COPY --from=build /app/server-dist/server.cjs ./server.cjs
COPY --from=build /app/out ./ui
COPY scripts/kokoro_tts.py scripts/textcards.py ./scripts/
RUN printf '#!/bin/sh\nexec /opt/kokoro/venv/bin/python /app/scripts/textcards.py "$@"\n' > /app/textcards && chmod +x /app/textcards
ENV LV_HOST=0.0.0.0 LV_PORT=8080 LV_DATA_DIR=/data LV_UI_DIR=/app/ui LV_RESOURCES=/app/scripts LV_TEXTCARDS=/app/textcards \
    LV_KOKORO_DIR=/opt/kokoro HF_HOME=/opt/kokoro/hf HF_HUB_OFFLINE=1 LV_FONT_DIR=/usr/share/fonts/luxury-vault NODE_NO_WARNINGS=1
# Secrets are injected at runtime (env file / platform secrets), never baked into the image:
#   LV_ADMIN_TOKEN, WORKER_AUTH_TOKEN, YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, YOUTUBE_REFRESH_TOKEN,
#   optional PEXELS_API_KEY, GEMINI_API_KEY / OPENAI_API_KEY, RESEND_API_KEY, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.cjs"]
