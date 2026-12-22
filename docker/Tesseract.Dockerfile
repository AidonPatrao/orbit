FROM grafana/k6:1.0.0 AS k6
FROM node:22-bookworm
COPY --from=k6 /usr/bin/k6 /usr/local/bin/k6
WORKDIR /app/apps/shop-api
COPY apps/shop-api/package*.json ./
RUN npm ci --omit=dev && k6 version && node -e "require('bcrypt')"
COPY apps/shop-api/src ./src
COPY loadtests/dashboard.js loadtests/sessions.js /app/loadtests/
USER node
CMD ["node", "src/tesseract/index.js"]
