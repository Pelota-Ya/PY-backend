# Imagen de producción de la API (Render, Railway o cualquier hosting de contenedores).
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3001
# Migraciones antes de arrancar: el plan gratis de Render no tiene "pre-deploy command".
# Con más de una instancia, pasar las migraciones a un paso previo: dos réplicas no deben migrar a la vez.
# Si una migración falla, la API no levanta y Render deja andando la versión anterior.
# exec: node queda como proceso principal y recibe el SIGTERM del hosting para apagarse prolijo.
CMD ["sh", "-c", "node node_modules/typeorm/cli.js -d dist/src/config/data-source.js migration:run && exec node dist/src/main"]
