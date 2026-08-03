FROM mcr.microsoft.com/playwright:v1.62.0-noble

WORKDIR /app

ENV NODE_ENV=production \
    SITEGEIST_HOST=0.0.0.0 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

COPY package.json pnpm-lock.yaml ./

RUN corepack enable \
    && corepack prepare pnpm@10.32.1 --activate \
    && pnpm install --frozen-lockfile

COPY index.html tsconfig.json tsconfig.server.json vite.config.ts ./
COPY src ./src

RUN pnpm build \
    && pnpm prune --prod

EXPOSE 8080

CMD ["node", "dist/server/server/index.js"]
