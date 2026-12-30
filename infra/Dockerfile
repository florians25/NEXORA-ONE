# syntax=docker/dockerfile:1
# Baut für amd64 und arm64. NODE_IMAGE erlaubt ein eigenes Spiegel-Abbild desselben Node-Stands.
ARG NODE_IMAGE=node:24-bookworm-slim
# Offizielle E-Rechnungsprüfung (KoSIT, veraPDF) samt Java einbauen: on oder off
ARG EINVOICE_CHECK=on

# Die Oberfläche ist plattformunabhängig und wird nur einmal auf der Bauplattform erzeugt
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS web
WORKDIR /src
# Carbon meldet sonst beim Installieren Nutzungsdaten an IBM
ENV IBM_TELEMETRY_DISABLED=true
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/portal/package.json apps/portal/
COPY apps/pos/package.json apps/pos/
COPY apps/terminal/package.json apps/terminal/
COPY packages/domain/package.json packages/domain/
COPY packages/contracts/package.json packages/contracts/
COPY packages/ui/package.json packages/ui/
RUN npm ci --no-audit --no-fund
COPY packages/ui packages/ui
COPY apps/web apps/web
COPY apps/portal apps/portal
COPY apps/pos apps/pos
RUN npm run build

# Die Prüfwerkzeuge sind reines Java und werden nur einmal beschafft; feste Versionen mit Prüfsummen
FROM --platform=$BUILDPLATFORM maven:3.9-eclipse-temurin-21 AS einvoice-tools
COPY infra/einvoice /build
RUN bash /build/fetch-validators.sh /opt/einvoice/tools

FROM eclipse-temurin:21-jre AS einvoice-on
COPY --from=einvoice-tools /opt/einvoice/tools /opt/einvoice/tools
RUN mv /opt/java/openjdk /opt/einvoice/java && /opt/einvoice/java/bin/java -version

FROM ${NODE_IMAGE} AS einvoice-off
RUN mkdir -p /opt/einvoice

FROM einvoice-${EINVOICE_CHECK} AS einvoice

# Reines JavaScript, daher einmal auf der Bauplattform: npm unter Emulation ist langsam und stürzt mit neuem Node mitunter ab
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS api-deps
WORKDIR /src
ENV IBM_TELEMETRY_DISABLED=true
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/portal/package.json apps/portal/
COPY apps/pos/package.json apps/pos/
COPY apps/terminal/package.json apps/terminal/
COPY packages/domain/package.json packages/domain/
COPY packages/contracts/package.json packages/contracts/
COPY packages/ui/package.json packages/ui/
RUN npm ci --omit=dev --no-audit --no-fund -w @nexora/api -w @nexora/domain
# Ein Paket mit Maschinencode bräuchte wieder einen Bau je Plattform
RUN test -z "$(find node_modules -name '*.node')"

FROM ${NODE_IMAGE}
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 WEB_DIST=apps/web/dist PORTAL_DIST=apps/portal/dist POS_DIST=apps/pos/dist
WORKDIR /app
COPY --from=api-deps /src ./
COPY packages/domain packages/domain
COPY apps/api apps/api
COPY --from=web /src/apps/web/dist apps/web/dist
COPY --from=web /src/apps/portal/dist apps/portal/dist
COPY --from=web /src/apps/pos/dist apps/pos/dist
COPY --from=einvoice /opt/einvoice /opt/einvoice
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
