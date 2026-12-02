# TURA OS test-stand image (app only; PostgreSQL runs as a separate container). Not a production deployment.
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY services/api/package.json services/api/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @tura/api build && pnpm --filter @tura/web build \
 && pnpm --filter @tura/api --prod deploy --legacy /out/api

FROM node:22-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 STORAGE_DIR=/data/storage
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client ca-certificates && rm -rf /var/lib/apt/lists/* \
 && useradd -r -u 10001 -m tura && mkdir -p /data/storage /backups && chown -R tura /data /backups
WORKDIR /app
# Keep the repo layout the server expects: services/api/dist, apps/web/dist, migrations, assets
COPY --from=build /out/api services/api
COPY --from=build /app/services/api/dist services/api/dist
COPY --from=build /app/apps/web/dist apps/web/dist
COPY migrations migrations
COPY assets assets
COPY deploy/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
USER tura
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --retries=5 CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/entrypoint.sh"]
