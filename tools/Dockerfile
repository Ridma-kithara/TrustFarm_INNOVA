# Pinned Python 3.12 slim base. The final stage is flattened into a single clean
# layer so scanners do not report packages/binaries that were removed from the base
# image (e.g. the base-shipped setuptools 70.3.0 upgraded below) and no longer exist
# in the runtime filesystem.
FROM python:3.12-slim@sha256:df5f432ededef71dda688441d1e57f631b2427541ac6cce5cf65da41745d3f76 AS build

RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --timeout 120 --retries 10 --upgrade "pip>=26.2.0" "setuptools>=78.1.1" \
    && pip install --timeout 120 --retries 10 "paho-mqtt>=2.0,<3" \
    && python -m pip uninstall -y pip

WORKDIR /app
COPY simulator.py .
RUN groupadd --system --gid 10001 simulator \
    && useradd --system --uid 10001 --gid 10001 --no-create-home simulator

FROM scratch
COPY --from=build / /
ENV PATH=/usr/local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    LANG=C.UTF-8 \
    PYTHON_VERSION=3.12.16 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
WORKDIR /app
USER 10001:10001
ENTRYPOINT ["python", "-u", "simulator.py"]
