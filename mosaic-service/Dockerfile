# Separate companion image for m3u4me's optional Stream Mosaics integration.
# Kept apart from the main m3u4me image so installations that never use mosaics
# stay small and don't carry FFmpeg or hardware-acceleration drivers.
FROM node:22-alpine

WORKDIR /app

# FFmpeg + VAAPI hardware acceleration drivers (Intel/AMD on amd64, Mesa on both).
# When /dev/dri is passed through in docker-compose.yml, m3u4me-mosaic automatically
# offloads H.264 encoding to the GPU and falls back to CPU if unavailable.
RUN apk add --no-cache ffmpeg libva mesa-va-gallium \
  && if [ "$(uname -m)" = "x86_64" ]; then apk add --no-cache intel-media-driver; fi

COPY package.json ./
COPY mosaic-service/server.ts ./mosaic-service/server.ts

ENV NODE_ENV=production
ENV MOSAIC_HOST=0.0.0.0
ENV MOSAIC_PORT=8085
ENV MOSAIC_DISABLE_ENDPOINT_FILE=1
EXPOSE 8085

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${MOSAIC_PORT}/health" || exit 1

CMD ["node", "mosaic-service/server.ts"]
