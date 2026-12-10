FROM node:22-alpine
WORKDIR /web
ENV NEXT_TELEMETRY_DISABLED=1 NODE_ENV=production
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build
USER node
CMD ["sh","-c","node init.mjs && exec npm start"]
