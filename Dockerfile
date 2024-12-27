
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json index.js ./
RUN npm install
CMD ["npm", "start"]