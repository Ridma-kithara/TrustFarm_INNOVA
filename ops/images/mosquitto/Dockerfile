# Derived image: pinned upstream Mosquitto 2 base digest + current Alpine 3.24 security updates.
# APK_REPOSITORIES_URLS is an optional comma-separated mirror list for offline/prefetched
# builds; when unset the base image's official Alpine repositories are used.
FROM eclipse-mosquitto:2@sha256:fa12172a051310efe5bcb7a6a11b77bd5faacb82cbacd7742aa758bf024fd8e4
ARG APK_REPOSITORIES_URLS=""
RUN set -eux; \
    if [ -n "$APK_REPOSITORIES_URLS" ]; then printf '%s\n' "$APK_REPOSITORIES_URLS" | tr ',' '\n' > /etc/apk/repositories; fi; \
    apk upgrade --no-cache; \
    rm -rf /var/cache/apk/*
