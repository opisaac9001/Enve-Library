FROM node:26-alpine AS archives
RUN apk add --no-cache build-base libarchive-dev
WORKDIR /build
COPY tools/build-archives.sh tools/comic-archive.c tools/
RUN sh tools/build-archives.sh

FROM node:26-alpine AS reader
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tools/ tools/
COPY koreader/ koreader/
COPY web/reader.js web/reader-anchors.js web/reader-marks.js web/narration.js web/speech.js web/speech-controls.js web/
RUN npm run build:reader
RUN npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:26-alpine
WORKDIR /app
RUN apk add --no-cache ffmpeg libarchive
RUN apk add --no-cache espeak-ng
RUN apk add --no-cache poppler-utils font-dejavu
RUN apk add --no-cache py3-mutagen
COPY --from=archives /build/tools/generated/comic-archive tools/generated/comic-archive
COPY --chown=node:node package.json server.mjs LICENSE README.md ./
COPY lib/ lib/
COPY tools/backup.mjs tools/calibre-backup.mjs tools/calibre-history.mjs tools/calibre-catalog.mjs tools/upgrade.mjs tools/audio-tags.py tools/
COPY web/ web/
COPY --from=reader /build/web/generated/ web/generated/
COPY --from=reader /build/node_modules/ node_modules/
COPY vendor/club/ vendor/club/
COPY vendor/mutagen/ vendor/mutagen/
COPY vendor/libmobi/ vendor/libmobi/
COPY vendor/parse5/ vendor/parse5/
COPY tools/build-kindle.sh tools/kindle.c tools/
COPY vendor/yazl/ vendor/yazl/
COPY vendor/nodemailer/ vendor/nodemailer/
COPY vendor/oidc/ vendor/oidc/
COPY vendor/espeak-ng/ vendor/espeak-ng/
COPY vendor/libarchive/ vendor/libarchive/
COPY vendor/readium/ vendor/readium/
COPY vendor/kepub/ vendor/kepub/
COPY vendor/pdfjs/ vendor/pdfjs/
COPY vendor/grimmory/NOTICE vendor/grimmory/LICENSE vendor/grimmory/ENVE-MODIFICATIONS.md ./vendor/grimmory/
RUN chmod -R a+rX web && mkdir data && chown node:node data
USER node
ENV HOST=0.0.0.0 PORT=8090 DATA_DIR=/app/data
EXPOSE 8090
CMD ["node", "server.mjs"]
