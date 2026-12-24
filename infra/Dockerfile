# syntax=docker/dockerfile:1
# Baut für amd64 und arm64. NODE_IMAGE erlaubt ein eigenes Spiegel-Abbild desselben Node-Stands.
ARG NODE_IMAGE=node:24-bookworm-slim

# Die Oberfläche ist plattformunabhängig und wird nur einmal auf der Bauplattform erzeugt
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS web
WORKDIR /src
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/portal/package.json apps/portal/
COPY packages/domain/package.json packages/domain/
COPY packages/contracts/package.json packages/contracts/
COPY packages/ui/package.json packages/ui/
RUN npm ci --no-audit --no-fund
COPY packages/ui packages/ui
COPY apps/web apps/web
COPY apps/portal apps/portal
RUN npm run build

FROM ${NODE_IMAGE} AS api-deps
WORKDIR /src
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/portal/package.json apps/portal/
COPY packages/domain/package.json packages/domain/
COPY packages/contracts/package.json packages/contracts/
COPY packages/ui/package.json packages/ui/
RUN npm ci --omit=dev --no-audit --no-fund -w @nexora/api -w @nexora/domain

FROM ${NODE_IMAGE}
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 WEB_DIST=apps/web/dist PORTAL_DIST=apps/portal/dist
WORKDIR /app
COPY --from=api-deps /src ./
COPY packages/domain packages/domain
COPY apps/api apps/api
COPY --from=web /src/apps/web/dist apps/web/dist
COPY --from=web /src/apps/portal/dist apps/portal/dist
# Ablage der Anhänge: ein leeres Volume übernimmt diesen Eigentümer
RUN mkdir -p /data/files && chown node:node /data/files
ARG NEXORA_BUILD_VERSION=
ARG NEXORA_COMMIT=
ENV NEXORA_BUILD_VERSION=${NEXORA_BUILD_VERSION} NEXORA_COMMIT=${NEXORA_COMMIT}
LABEL org.opencontainers.image.title="Nexora One" \
      org.opencontainers.image.source="https://github.com/florians25/nexora-one" \
      org.opencontainers.image.version="${NEXORA_BUILD_VERSION}" \
      org.opencontainers.image.revision="${NEXORA_COMMIT}"
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s CMD ["node", "-e", "fetch('http://127.0.0.1:3000/readyz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "apps/api/src/main.ts"]
