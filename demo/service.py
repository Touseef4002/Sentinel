"""One checkout request passes through gateway, orders and payments."""
import json
import os
import time
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from opentelemetry import propagate, trace
from opentelemetry._logs import SeverityNumber
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.trace import SpanKind, Status, StatusCode

from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.exporter.otlp.proto.http.metric_exporter import OTLPMetricExporter
from opentelemetry.exporter.otlp.proto.http._log_exporter import OTLPLogExporter
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.view import ExplicitBucketHistogramAggregation, View
from opentelemetry.sdk.metrics.export import PeriodicExportingMetricReader
from opentelemetry.sdk._logs import LoggerProvider
from opentelemetry.sdk._logs.export import BatchLogRecordProcessor

name = os.environ["OTEL_SERVICE_NAME"]
service, _, suffix = name.partition("-")
routes = {"gateway": "/checkout", "orders": "/orders", "payments": "/payments"}
next_service = {"gateway": "orders", "orders": "payments"}.get(service)
resource = Resource.create({"service.name": name})
headers = {"Authorization": "Bearer " + Path("/run/secrets/demo_key").read_text().strip()}
endpoint = "http://ingress:4318/v1/"
provider = TracerProvider(resource=resource)
provider.add_span_processor(BatchSpanProcessor(
    OTLPSpanExporter(endpoint=endpoint + "traces", headers=headers), schedule_delay_millis=500))
reader = PeriodicExportingMetricReader(
    OTLPMetricExporter(endpoint=endpoint + "metrics", headers=headers), export_interval_millis=5000)
duration_view = View(
    instrument_name="http.server.duration",
    aggregation=ExplicitBucketHistogramAggregation(
        boundaries=[0.0005, 0.001, 0.002, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5]
    ),
)
meter = MeterProvider(resource=resource, metric_readers=[reader], views=[duration_view]).get_meter("sentinel.demo")
requests = meter.create_counter("http.server.requests")
duration = meter.create_histogram("http.server.duration", unit="s")
logs = LoggerProvider(resource=resource)
logs.add_log_record_processor(BatchLogRecordProcessor(
    OTLPLogExporter(endpoint=endpoint + "logs", headers=headers), schedule_delay_millis=500))
logger = logs.get_logger("sentinel.demo")
trace.set_tracer_provider(provider)
tracer = trace.get_tracer("sentinel.demo")


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/healthz":
            self.send_response(204)
            self.end_headers()
            return
        if self.path != routes[service]:
            self.send_error(404)
            return

        start = time.monotonic()
        status = 200
        with tracer.start_as_current_span(
            self.path, context=propagate.extract(self.headers), kind=SpanKind.SERVER
        ) as span:
            try:
                if service == "orders" and Path("/tmp/sentinel-delay").exists():
                    time.sleep(0.65)
                if service == "payments" and Path("/tmp/sentinel-payment-fault").exists():
                    status = 503
                    span.set_status(Status(StatusCode.ERROR))
                if next_service:
                    route = routes[next_service]
                    with tracer.start_as_current_span(route, kind=SpanKind.CLIENT) as client:
                        headers = {}
                        propagate.inject(headers)
                        host = next_service + ("-" + suffix if suffix else "")
                        client.set_attribute("peer.service", host)
                        request = Request(f"http://{host}:8080{route}", headers=headers)
                        try:
                            with urlopen(request, timeout=3 if service == "orders" else 5) as reply:
                                reply.read()
                        except HTTPError as error:
                            client.set_attribute("http.response.status_code", error.code)
                            raise
                        except URLError as error:
                            client.set_attribute("error.type", type(error.reason).__name__)
                            raise
            except (URLError, OSError) as error:
                span.record_exception(error)
                span.set_status(Status(StatusCode.ERROR))
                status = 502
            span.set_attribute("http.response.status_code", status)
            labels = {"http.route": self.path, "http.response.status_code": status}
            requests.add(1, labels)
            duration.record(time.monotonic() - start, labels)
            logger.emit(body="checkout failed" if status >= 500 else "checkout request completed",
                        severity_number=SeverityNumber.ERROR if status >= 500 else SeverityNumber.INFO, attributes=labels)
            body = json.dumps({
                "status": "ok" if status == 200 else "downstream unavailable",
                "trace_id": format(span.get_span_context().trace_id, "032x"),
            }).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
