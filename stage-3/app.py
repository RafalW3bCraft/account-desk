"""The Exposure service's HTTP surface (stage-1 §2, §4; stage-2 "Dashboard").

Only plumbing: parse the request, hand it to `ExposureService.handle`, and send the
answer. `GET /dashboard` serves the operations page from this process. The service
binds `PORT` and needs no other configuration.
"""
from __future__ import annotations

import json
import os
import pathlib
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlsplit

from exposure import ApiError, ExposureService
from store import Store

MAX_BODY = 64 * 1024 * 1024
DASHBOARD = pathlib.Path(__file__).with_name("dashboard.html")


def state_dir() -> str:
    """A writable folder for the database: STATE_DIR, then /data, then ./data."""
    for candidate in (os.environ.get("STATE_DIR"), "/data", "./data"):
        if not candidate:
            continue
        try:
            os.makedirs(candidate, exist_ok=True)
            probe = os.path.join(candidate, ".writable")
            with open(probe, "w", encoding="utf-8"):
                pass
            os.unlink(probe)
            return candidate
        except OSError:
            continue
    return "."


def dashboard_page() -> bytes:
    """The operations page, read once: it is part of the image, never fetched."""
    try:
        return DASHBOARD.read_bytes()
    except OSError:
        return b"<!doctype html><title>Exposure</title><p>dashboard is missing</p>"


class Server(ThreadingHTTPServer):
    """Accept the spec's 50 in-flight requests: the default listen backlog of 5 turns
    a burst into a second of SYN retries before any handler runs."""

    daemon_threads = True
    request_queue_size = 256


class Handler(BaseHTTPRequestHandler):
    """One request at a time per connection; the server runs one thread per connection."""

    protocol_version = "HTTP/1.1"
    server_version = "Exposure/3"
    # A response leaves in two writes (headers, body); with Nagle on, a small body waits
    # for the peer's delayed ACK and every request costs ~40 ms.
    disable_nagle_algorithm = True

    def log_message(self, *args):        # keep the container log about the service's own voice
        pass

    def do_GET(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def _read_body(self) -> bytes:
        raw = self.headers.get("Content-Length")
        if not raw:
            return b""
        try:
            length = int(raw)
        except ValueError:
            return b""
        if length <= 0:
            return b""
        return self.rfile.read(min(length, MAX_BODY))

    def _dispatch(self, method: str):
        try:
            parts = urlsplit(self.path)
            path = unquote(parts.path)
            if path == "/dashboard" and method == "GET":
                self._send(200, self.server.dashboard, content_type="text/html; charset=utf-8")
                return
            query = parse_qs(parts.query, keep_blank_values=True)
            body = self._read_body() if method == "POST" else b""
            status, payload = self.server.service.handle(method, path, query,
                                                         self.headers, body)
        except ApiError as exc:
            status, payload = exc.status, exc.payload
        except Exception:
            traceback.print_exc()
            status = 500
            payload = {"error": {"code": "internal", "message": "internal error"}}
        self._send(status, payload)

    def _send(self, status: int, payload, content_type: str = "application/json") -> None:
        if isinstance(payload, (bytes, str)):
            body = payload if isinstance(payload, bytes) else payload.encode("utf-8")
        else:
            body = b"" if payload is None else json.dumps(payload).encode("utf-8")
        self.send_response(status)
        if body:
            self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)


def main() -> None:
    port = int(os.environ.get("PORT", "8080"))
    store = Store(os.path.join(state_dir(), "exposure.db"))
    server = Server(("0.0.0.0", port), Handler)
    server.service = ExposureService(store)
    server.dashboard = dashboard_page()
    print(f"exposure stage 3 listening on {port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
