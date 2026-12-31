# node:26-slim (26.15.1). To update: docker buildx imagetools inspect node:26-slim
FROM node@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
# SQLite puts large temporary data there, as nothing else is writable.
ENV NODE_ENV=production DATA_DIR=/data SQLITE_TMPDIR=/data/tmp
WORKDIR /app
# A new named volume takes over the owner of the folder it is mounted on.
RUN mkdir -m 700 /data /backup && chown node:node /data /backup
COPY package.json ./
COPY src ./src
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT || 3000}/healthz`).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "--max-old-space-size=128", "src/server.ts"]
