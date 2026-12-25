FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production MALLOC_ARENA_MAX=2
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --include=optional --ignore-scripts --no-audit --no-fund \
  && node -e "require('node:sqlite'); require('sharp')" \
  && npm cache clean --force
COPY server/index.mjs server/tree-core.mjs server/railway.mjs ./server/
COPY public/ ./public/
# The launcher assigns only the new volume subfolder, then drops privileges
# to the unprivileged node UID before opening the database or listening.
CMD ["node","--max-old-space-size=192","server/railway.mjs"]
