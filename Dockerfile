FROM node:26-alpine AS reader
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tools/ tools/
COPY web/reader.js web/reader-anchors.js web/reader-marks.js web/
RUN npm run build:reader

FROM node:26-alpine
WORKDIR /app
COPY --chown=node:node package.json server.mjs LICENSE README.md ./
COPY lib/ lib/
COPY web/ web/
COPY --from=reader /build/web/generated/reader.js web/generated/reader.js
COPY vendor/club/ vendor/club/
COPY vendor/readium/ vendor/readium/
COPY vendor/grimmory/NOTICE vendor/grimmory/LICENSE vendor/grimmory/ENVE-MODIFICATIONS.md ./vendor/grimmory/
RUN mkdir data && chown node:node data
USER node
ENV HOST=0.0.0.0 PORT=8090 DATA_DIR=/app/data
EXPOSE 8090
CMD ["node", "server.mjs"]
