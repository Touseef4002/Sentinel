FROM python:3.13-slim
RUN pip install --no-cache-dir opentelemetry-sdk==1.39.1 opentelemetry-exporter-otlp-proto-http==1.39.1
WORKDIR /demo
COPY service.py .
USER 65534:65534
CMD ["python", "-u", "service.py"]
