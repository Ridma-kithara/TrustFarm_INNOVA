# Pinned Python 3.12 slim base. The final stage is flattened into a single clean
# layer so scanners match the runtime filesystem (pip is removed from runtime after
# installing dependencies; the final image contains no build tooling or pip SBOM).
FROM python:3.12-slim@sha256:df5f432ededef71dda688441d1e57f631b2427541ac6cce5cf65da41745d3f76 AS build

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app
COPY requirements.txt .
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --timeout 120 --retries 10 --upgrade "pip>=26.2.0" \
    && pip install --timeout 120 --retries 10 -r requirements.txt \
    && groupadd --system --gid 10002 trustfarm \
    && useradd --system --uid 10002 --gid 10002 --no-create-home --home-dir /app trustfarm

COPY app ./app
COPY train.py .
RUN chown -R root:root /app \
    && python -m pip uninstall -y pip \
    && rm -rf /usr/local/lib/python3.12/ensurepip \
              /usr/local/lib/python3.12/site-packages/pip* \
              /usr/local/bin/pip* \
    && python -c "import fastapi, uvicorn, pandas, numpy, sklearn, joblib, pydantic"

FROM scratch
COPY --from=build / /
ENV PATH=/usr/local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    LANG=C.UTF-8 \
    PYTHON_VERSION=3.12.16 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
WORKDIR /app
USER 10002:10002
EXPOSE 8001
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001"]
