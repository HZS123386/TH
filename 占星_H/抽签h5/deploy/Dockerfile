ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE}
WORKDIR /srv/lingqian
COPY package.json ./
COPY dist-server/main.js ./dist-server/main.js
COPY scripts/order-stats.mjs ./scripts/order-stats.mjs
RUN mkdir -p /home/node/.huangdaxian-h5 && chown node:node /home/node/.huangdaxian-h5 && chmod 700 /home/node/.huangdaxian-h5
USER node
ENV NODE_ENV=production
CMD ["node", "dist-server/main.js", "--production"]
