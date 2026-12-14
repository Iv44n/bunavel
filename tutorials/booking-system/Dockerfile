FROM oven/bun:1 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
ENV NODE_ENV=production
# The app, and the migration runner as a bundle of its own.
RUN bun run build && bun build src/database/migrate.ts --target bun --outfile dist/migrate.js

FROM oven/bun:1-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/dist ./dist
COPY --from=build /app/drizzle ./drizzle
USER bun
EXPOSE 3000
# Migrations run once per release, before the new version starts: `bun dist/migrate.js`.
CMD ["bun", "dist/main.js"]
