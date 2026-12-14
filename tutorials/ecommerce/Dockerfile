FROM oven/bun:1 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
ENV NODE_ENV=production
RUN bun run build

FROM oven/bun:1-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/dist ./dist
# The migrations, for `bun dist/migrate.js` (run it before starting a new version).
COPY --from=build /app/drizzle ./drizzle
USER bun
EXPOSE 3000
CMD ["bun", "dist/main.js"]
