# Derived image: pinned PostgreSQL 16 base digest (Debian 13 trixie, updated 2026-12-22)
# with available Debian security updates. Major version stays 16 for on-disk pgdata
# compatibility; no major upgrade is performed.
#
# The upstream helper /usr/local/bin/gosu is a Go binary built with an old Go stdlib
# (flagged by Trivy with Critical CVE-2025-68121 and High Go stdlib CVEs). It is only
# used by the entrypoint to drop root privileges to `postgres` before exec'ing Postgres.
# We replace it with an equivalent wrapper around Debian util-linux `setpriv`, which
# preserves environment/arguments and initialises supplementary groups.
#
# The final stage copies the prepared root filesystem into a single clean layer. This
# avoids shipping the removed Go binary in lower image history (scanners scan layer
# history for language binaries even after whiteout) and does not change runtime files.
FROM postgres:16@sha256:8c56a5f8982cf54400049fdfa1887ac6c3894f9a3c2e1c96646a69a7b9751084 AS build
RUN set -eux; \
    apt-get update; \
    DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --no-install-recommends; \
    rm -rf /var/lib/apt/lists/*; \
    rm -f /usr/local/bin/gosu; \
    printf '%s\n' \
      '#!/bin/sh' \
      'set -eu' \
      'user="$1"' \
      'shift' \
      'exec setpriv --reuid="$user" --regid="$user" --init-groups -- "$@"' \
      > /usr/local/bin/gosu; \
    chmod 755 /usr/local/bin/gosu; \
    gosu postgres id

FROM scratch
COPY --from=build / /
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/lib/postgresql/16/bin \
    LANG=en_US.utf8 \
    PG_MAJOR=16 \
    PG_VERSION=16.16-1.pgdg13+1 \
    PGDATA=/var/lib/postgresql/data
STOPSIGNAL SIGINT
EXPOSE 5432
VOLUME /var/lib/postgresql/data
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["postgres"]
