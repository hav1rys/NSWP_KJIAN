FROM node:20-alpine
WORKDIR /usr/src/clan-control
ENV NODE_ENV=production PORT=3000 PANEL_HOSTED=1 DATA_DIR=/app/data
COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund --cache /tmp/npm-cache && rm -rf /tmp/npm-cache
COPY . .
RUN mkdir -p /app/data
EXPOSE 3000
CMD ["node", "index.js"]
