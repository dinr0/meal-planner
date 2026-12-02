# Meal Planner — standalone Node + Postgres build
FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
COPY --from=build /app/client/dist ./client/dist
COPY --from=build /app/server/data ./server/data
COPY --from=build /app/server/src/migrations ./dist/server/migrations
EXPOSE 3000
# SnapDeploy runs this CMD on every container start (incl. every wake from sleep),
# so migrate+seed must be in the chain — both are idempotent (seed re-run adds 0).
CMD ["sh", "-c", "node dist/server/migrate.js && node dist/server/seed.js && node dist/server/index.js"]
