FROM python:3.12-slim
RUN pip install --no-cache-dir paho-mqtt
WORKDIR /app
COPY simulator.py .
RUN groupadd --system --gid 10001 simulator \
    && useradd --system --uid 10001 --gid 10001 --no-create-home simulator
USER 10001:10001
ENTRYPOINT ["python", "-u", "simulator.py"]
