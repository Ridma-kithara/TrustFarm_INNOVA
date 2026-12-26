# Derived image: pinned upstream ClamAV stable base digest + current Alpine 3.25 security updates.
# APK_REPOSITORIES_URLS is an optional comma-separated mirror list for offline/prefetched
# builds; when unset the base image's official Alpine repositories are used.
FROM clamav/clamav:stable@sha256:46eb6eaa5c37f92e472b9347090a5bb09f6d2ed57a0fce36af0843ddea98eddd
ARG APK_REPOSITORIES_URLS=""
RUN set -eux; \
    if [ -n "$APK_REPOSITORIES_URLS" ]; then printf '%s\n' "$APK_REPOSITORIES_URLS" | tr ',' '\n' > /etc/apk/repositories; fi; \
    apk upgrade --no-cache; \
    rm -rf /var/cache/apk/*
