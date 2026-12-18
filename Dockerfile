# ---------- 1. Windows agent (cross-compiled for .NET Framework 4.8 on Linux) ----------
FROM mcr.microsoft.com/dotnet/sdk:8.0 AS agent
WORKDIR /src
COPY agent/ agent/
RUN dotnet build agent/src/MigrationAgent/MigrationAgent.csproj -c Release -o /out/bin \
 && mkdir -p /out/package \
 && sed -n 's:.*<AgentVersion>\(.*\)</AgentVersion>.*:\1:p' agent/Directory.Build.props > /out/package/version.txt \
 && rm -f /out/bin/*.pdb \
 && pwsh -NoProfile -Command "Compress-Archive -Path /out/bin/* -DestinationPath /out/package/MigrationAgent.zip" \
 && echo "agent $(cat /out/package/version.txt) built"

# ---------- 2. Dashboard ----------
FROM node:22-slim AS web
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# ---------- 3. API server ----------
FROM node:22-slim AS server
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci
COPY server/ ./
RUN npm run build && npm prune --omit=dev

# ---------- runtime ----------
FROM node:22-slim
ENV NODE_ENV=production \
    WEB_DIR=/app/web/dist \
    AGENT_BUNDLE_DIR=/app/agent-dist \
    PORT=3000
WORKDIR /app/server
COPY --from=server /app/server ./
COPY --from=web /app/web/dist /app/web/dist
COPY --from=agent /out/package /app/agent-dist
EXPOSE 3000
USER node
CMD ["node", "dist/index.js"]
