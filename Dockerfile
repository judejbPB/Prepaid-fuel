# BOUSOL Prepaid Fuel: API + web app in one container. Built for Intel/AMD (amd64) and ARM (arm64) servers,
# e.g. Oracle Cloud's free Ampere machines (deploy/README.md, "Free tier").

# The web app is plain files: build it once, on the build machine's own processor, for every target.
FROM --platform=$BUILDPLATFORM node:22-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci
COPY . .
RUN npm run build -w web

# Packages with native parts (esbuild, used by tsx) must match the server's processor: install per target.
FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci

FROM node:22-slim
WORKDIR /app
# Set by the image build (CI passes the commit): shown by /api/health so you can see what is running.
ARG APP_VERSION=dev
ENV NODE_ENV=production \
    PORT=8787 \
    DB_PATH=/data/bousol.db \
    APP_VERSION=$APP_VERSION \
    NODE_OPTIONS=--disable-warning=ExperimentalWarning
COPY package.json package-lock.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY server ./server
COPY --from=web /app/web/dist ./web/dist
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
EXPOSE 8787
USER node
# Docker marks the container unhealthy when the database stops answering or backups go stale.
HEALTHCHECK --interval=60s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node_modules/.bin/tsx", "server/src/index.ts"]
