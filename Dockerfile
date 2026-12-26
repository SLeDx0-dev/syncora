FROM node:26-trixie-slim AS desktop
WORKDIR /desktop
COPY windows.part1 windows.part2 windows.part3 windows.sha256 ./
RUN cat windows.part1 windows.part2 windows.part3 > Syncora.exe && sha256sum -c windows.sha256 \
    && touch -d @0 windows.part1 windows.part2 windows.part3 windows.sha256

FROM node:26-trixie-slim AS source
WORKDIR /app
ADD syncora.tar.xz /app/

FROM source AS build
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates python3 make g++ && rm -rf /var/lib/apt/lists/*
ENV NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_API_URL=/ SYNCORA_PROXY=1 SYNCORA_STANDALONE=1
RUN npm ci --include=dev --no-fund --no-audit
COPY --from=desktop /desktop/Syncora.exe ./apps/web/public/downloads/
RUN npm run build

FROM source AS api
# D1 uses HTTP. No native SQLite build or development tools in the runtime.
RUN npm ci --workspace=@syncora/api --omit=dev --ignore-scripts --no-fund --no-audit && mkdir -p apps/api/node_modules
# npm also installs the Prisma CLI's optional peers. Keep only SQLite's D1 compiler.
RUN cd node_modules && rm -rf prisma typescript @typescript @prisma/studio-core @prisma/dev @prisma/engines @prisma/query-plan-executor @electric-sql elkjs better-sqlite3/deps \
    && find @prisma/client/runtime -name 'query_compiler*' ! -name '*sqlite*' -delete \
    && find . -type f \( -name '*.map' -o -name '*.d.ts' \) -delete

FROM node:26-trixie-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_API_URL=/ SYNCORA_PROXY=1 DATABASE_URL=d1:
COPY --from=api /app/node_modules ./node_modules
COPY --from=api /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=api /app/apps/api/package.json ./apps/api/
COPY --from=api /app/apps/api/prisma/d1-initial.sql ./apps/api/prisma/
COPY --from=api /app/deploy/cloudflare.mjs ./deploy/
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build --chown=node:node /app/apps/web/.next/standalone/ ./
COPY --from=build /app/apps/web/.next/static ./apps/web/.next/static
# Keep the installer out of the web assets layer. Each upload is at most
# 17 MiB and unchanged parts can be reused across releases.
COPY --from=desktop /desktop/windows.part1 /desktop/
COPY --from=desktop /desktop/windows.part2 /desktop/
COPY --from=desktop /desktop/windows.part3 /desktop/windows.sha256 /desktop/
COPY --from=source /app/apps/web/public ./apps/web/public
RUN chown node:node apps/web/public/downloads
USER node
EXPOSE 3000
CMD ["sh","-ec","cd /app/apps/web/public/downloads && cat /desktop/windows.part1 /desktop/windows.part2 /desktop/windows.part3 > Syncora.exe && sha256sum -c /desktop/windows.sha256 && cd /app && exec node deploy/cloudflare.mjs"]
