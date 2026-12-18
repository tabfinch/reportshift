# ReportShift: scheduled PDF, CSV and Excel reports from Grafana OSS dashboards, sent through your own mail server.
FROM node:22-bookworm-slim

LABEL org.opencontainers.image.title="ReportShift" \
      org.opencontainers.image.description="Scheduled PDF, CSV and Excel reports from Grafana OSS dashboards, sent through your own mail server" \
      org.opencontainers.image.vendor="Tabfinch" \
      org.opencontainers.image.url="https://tabfinch.com/reportshift.html" \
      org.opencontainers.image.documentation="https://tabfinch.com/grafana-oss-pdf-reports.html" \
      org.opencontainers.image.source="https://github.com/tabfinch/reportshift"

# Chromium (only its headless shell) goes to a shared folder so the unprivileged user below can start it.
# NODE_USE_ENV_PROXY makes the licence check follow HTTPS_PROXY when the customer's network needs one.
ENV NODE_ENV=production \
    REPORTSHIFT_CONTAINER=1 \
    DATA_DIR=/data \
    PORT=8686 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    NODE_USE_ENV_PROXY=1

WORKDIR /app
COPY package.json package-lock.json ./
# tini reaps the Chromium processes each report leaves behind; --with-deps adds the libraries and fonts Chromium
# needs (including CJK and emoji fonts, so dashboards in any language render).
RUN npm ci --omit=dev \
 && npx playwright-core install --with-deps --only-shell chromium \
 && apt-get update && apt-get install -y --no-install-recommends tini \
 && rm -rf /var/lib/apt/lists/* /root/.npm /tmp/*

COPY src ./src
COPY ui ./ui
COPY vendor ./vendor
COPY LICENSE.md README.md ./

RUN useradd --system --uid 10001 --user-group --home-dir /data --no-create-home reportshift \
 && mkdir -p /data && chown reportshift:reportshift /data
USER reportshift
VOLUME /data
EXPOSE 8686

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8686) + '/healthz').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "src/server.mjs"]
