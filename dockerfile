
FROM node:22.22.3-alpine AS patch-tools

RUN apk add --no-cache build-base bzip2-dev
COPY vendor/bsdiff /src
RUN cc -O2 /src/bsdiff.c -lbz2 -o /usr/local/bin/bsdiff && \
    cc -O2 -Dbspatch_main=main /src/bspatch.c -lbz2 -o /usr/local/bin/bspatch


FROM node:22.22.3-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json ./

RUN npm ci

COPY . .

RUN npm run build


FROM node:22.22.3-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production

RUN apk add --no-cache libbz2
COPY --from=patch-tools /usr/local/bin/bsdiff /usr/local/bin/bspatch /usr/local/bin/

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 --ingroup nodejs nextjs && \
    mkdir -p /app/local-releases && \
    chown nextjs:nodejs /app/local-releases

COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/public ./public

USER nextjs

EXPOSE 3000

CMD ["node", "server.js"]
