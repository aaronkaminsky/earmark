FROM node:26-alpine AS build
WORKDIR /app
# better-sqlite3 is a native module; alpine (musl) often has no prebuilt
# binary for it, so node-gyp falls back to compiling from source.
RUN apk add --no-cache python3 make g++
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:26-alpine
WORKDIR /app
# The sqlite3 CLI, for the README's backup command inside the container.
RUN apk add --no-cache sqlite
ENV NODE_ENV=production
ENV DATABASE_PATH=/data/app.db
ENV SCANS_DIR=/data/scans
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/build ./build
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/package.json ./
EXPOSE 3000
CMD ["npm", "run", "start"]
