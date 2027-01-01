FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build && install -d -o node -g node /app/data /app/data/demo-instance
USER node
ENV HOST=0.0.0.0
EXPOSE 3201
CMD ["node", "--import", "tsx", "scripts/demo.ts", "start"]
