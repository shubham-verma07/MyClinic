FROM node:24-alpine AS base
WORKDIR /app
RUN chown node:node /app
USER node

FROM base AS deps
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# Hot reload; docker-compose.dev.yml mounts src over the copy
FROM deps AS dev
COPY --chown=node:node . .
RUN npx prisma generate
CMD ["npm", "run", "start:dev"]

FROM deps AS build
COPY --chown=node:node . .
RUN npx prisma generate && npm run build

FROM base AS prod-deps
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# Also runs migrations and seeds: the prisma CLI is a production dependency for that reason.
FROM base AS runtime
ENV NODE_ENV=production
COPY --chown=node:node package.json prisma.config.ts ./
COPY --chown=node:node prisma ./prisma
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
EXPOSE 3000
CMD ["node", "dist/main.js"]
