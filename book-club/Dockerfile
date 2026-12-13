FROM node:24-bookworm-slim
ARG SOURCE_URL=https://github.com/opisaac9001/Enve-Library/tree/main/book-club
LABEL org.opencontainers.image.title="Enve Book Club" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.source="${SOURCE_URL}"
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY --chown=node:node LICENSE NOTICE.md THIRD_PARTY_NOTICES.md package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node migrations ./migrations
COPY --chown=node:node public ./public
COPY --chown=node:node protocol ./protocol
ENV BOOK_CLUB_HOST=0.0.0.0 BOOK_CLUB_PORT=8794 BOOK_CLUB_DATABASE=/data/book-club.sqlite
ARG ENVE_URL
RUN node -e 'const base = process.env.ENVE_URL; if (base) { const fs = require("node:fs"); const url = new URL(base); if (!["https:", "http:"].includes(url.protocol) || url.origin !== base) throw Error("Invalid ENVE_URL"); const file = "public/index.html"; fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("<footer class=\"colophon\">", match => match + `<a href="${url.origin}/hearth" rel="noreferrer">Enve Library</a>`)); }'
USER node
EXPOSE 8794
HEALTHCHECK --interval=30s --timeout=5s CMD ["node", "-e", "fetch('http://127.0.0.1:8794/v1/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "src/homelab/server.mjs"]
