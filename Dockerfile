# Build stage
FROM node:20-alpine AS build

RUN apk add --no-cache python3 make g++ pkgconfig

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies (use npm install for better compatibility)
RUN npm install --legacy-peer-deps

# Copy source code
COPY . .

# Build the application
RUN npm run build

# Production stage
FROM nginx:alpine

# Endereço do backend deste ambiente. Para outro ambiente (ex.: teste), defina BACKEND_URL
# nas variáveis do serviço; o padrão é a produção, que assim não precisa de configuração nova.
ENV BACKEND_URL=https://ayratech-anatriello-backend.isyhhh.easypanel.host
# Na partida, o nginx troca só esta variável; $uri, $host etc. ficam como estão
ENV NGINX_ENVSUBST_FILTER=BACKEND_URL
COPY nginx.conf /etc/nginx/templates/default.conf.template

# Copy built assets from build stage
COPY --from=build /app/dist /usr/share/nginx/html

# Expose port 80
EXPOSE 80

# Start nginx
CMD ["nginx", "-g", "daemon off;"]
