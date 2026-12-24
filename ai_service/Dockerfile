FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
    && groupadd --system --gid 10002 trustfarm \
    && useradd --system --uid 10002 --gid 10002 --no-create-home --home-dir /app trustfarm

COPY app ./app
COPY train.py .
RUN chown -R root:root /app
USER 10002:10002

EXPOSE 8001
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001"]
