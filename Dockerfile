FROM node:22-alpine
WORKDIR /app
COPY package.json server.js index.html styles.css app.js data.js ./
EXPOSE 3000
CMD ["node", "server.js"]
