# Pinned Python 3.12 slim base. The final stage is flattened into a single clean
# layer so scanners match the runtime filesystem (pip is removed from runtime after
# installing dependencies; the final image contains no build tooling or pip SBOM).
FROM python:3.12-slim@sha256:df5f432ededef71dda688441d1e57f631b2427541ac6cce5cf65da41745d3f76 AS build

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app
COPY requirements.txt requirements-notify.txt ./
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --timeout 120 --retries 10 --upgrade "pip>=26.2.0" \
    && pip install --timeout 120 --retries 10 -r requirements.txt -r requirements-notify.txt \
    && groupadd --system --gid 10001 trustfarm \
    && useradd --system --uid 10001 --gid 10001 --no-create-home --home-dir /app trustfarm

COPY app ./app
RUN chown -R root:root /app \
    && mkdir -p /var/lib/trustfarm/media /var/lib/trustfarm/quarantine \
    && chmod 700 /var/lib/trustfarm/quarantine \
    && chown -R 10001:10001 /var/lib/trustfarm \
    && python -m pip uninstall -y pip \
    && rm -rf /usr/local/lib/python3.12/ensurepip \
              /usr/local/lib/python3.12/site-packages/pip* \
              /usr/local/bin/pip* \
    && python -c "import fastapi, uvicorn, sqlalchemy, psycopg2, cryptography, jwt, httpx, paho.mqtt.client, argon2, google.genai, h2, hpack"

FROM scratch
COPY --from=build / /
ENV PATH=/usr/local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    LANG=C.UTF-8 \
    PYTHON_VERSION=3.12.16 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
WORKDIR /app
USER 10001:10001
EXPOSE 8000
# Schema migration runs in the separate one-shot `migrate` service/job with owner credentials.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*"]
