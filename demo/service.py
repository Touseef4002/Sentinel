"""One checkout request passes through gateway, orders and payments."""
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import URLError
from urllib.request import Request, urlopen

from opentelemetry import propagate, trace
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import ConsoleSpanExporter, SimpleSpanProcessor
from opentelemetry.trace import SpanKind, Status, StatusCode

service = os.environ["OTEL_SERVICE_NAME"]
routes = {"gateway": "/checkout", "orders": "/orders", "payments": "/payments"}
next_service = {"gateway": "orders", "orders": "payments"}.get(service)
provider = TracerProvider(resource=Resource.create({"service.name": service}))
exporter = ConsoleSpanExporter(formatter=lambda span: span.to_json(indent=None) + "\n")
provider.add_span_processor(SimpleSpanProcessor(exporter))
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

        status = 200
        with tracer.start_as_current_span(
            self.path, context=propagate.extract(self.headers), kind=SpanKind.SERVER
        ) as span:
            try:
                if next_service:
                    route = routes[next_service]
                    with tracer.start_as_current_span(route, kind=SpanKind.CLIENT):
                        headers = {}
                        propagate.inject(headers)
                        request = Request(f"http://{next_service}:8080{route}", headers=headers)
                        with urlopen(request, timeout=3 if service == "orders" else 5) as reply:
                            reply.read()
            except (URLError, OSError) as error:
                span.record_exception(error)
                span.set_status(Status(StatusCode.ERROR))
                status = 502
            span.set_attribute("http.response.status_code", status)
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
