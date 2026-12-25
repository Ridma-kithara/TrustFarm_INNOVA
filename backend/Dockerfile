FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app
COPY requirements.txt requirements-notify.txt ./
RUN pip install --no-cache-dir -r requirements.txt -r requirements-notify.txt \
    && groupadd --system --gid 10001 trustfarm \
    && useradd --system --uid 10001 --gid 10001 --no-create-home --home-dir /app trustfarm

COPY app ./app
RUN chown -R root:root /app \
    && mkdir -p /var/lib/trustfarm/media /var/lib/trustfarm/quarantine \
    && chmod 700 /var/lib/trustfarm/quarantine \
    && chown -R 10001:10001 /var/lib/trustfarm
USER 10001:10001

EXPOSE 8000
# Schema migration runs in the separate one-shot `migrate` service/job with owner credentials.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*"]
