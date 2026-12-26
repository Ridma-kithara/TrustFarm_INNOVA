FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
ARG VITE_API_URL=/api
ENV VITE_API_URL=$VITE_API_URL
RUN npm run build

FROM nginx:alpine@sha256:25a0ee122bb000ec1286aa01f6dd34c8e01fb1a2c730e723398c513093cdc2c8
ARG APK_REPOSITORIES_URLS=""
COPY nginx.main.conf /etc/nginx/nginx.conf
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY security-headers.conf /etc/nginx/snippets/trustfarm-security-headers.conf
COPY --from=build /app/dist /usr/share/nginx/html
RUN set -eux; \
    if [ -n "$APK_REPOSITORIES_URLS" ]; then printf '%s\n' "$APK_REPOSITORIES_URLS" | tr ',' '\n' > /etc/apk/repositories; fi; \
    apk upgrade --no-cache; \
    rm -rf /var/cache/apk/*; \
    chown -R nginx:nginx /var/cache/nginx
USER nginx
