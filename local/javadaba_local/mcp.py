"""A minimal MCP client for the two Local servers: JSON-RPC over HTTP, standard library only.

Both servers expose two tools, `discover` and `query {operation, params}`. `McpClient.call` runs
one operation and returns its parsed result; a failure raises `McpError` carrying the server's text.
"""
from __future__ import annotations

import json
import urllib.error
import urllib.request


class McpError(Exception):
    """The server was unreachable, answered an error, or answered something that is not JSON."""


class McpClient:
    def __init__(self, url: str, token: str = "", timeout: float = 20.0):
        self.url = url
        self.token = token
        self.timeout = timeout
        self._id = 0
        self._ready = False

    def _post(self, method: str, params: dict) -> dict:
        self._id += 1
        body = json.dumps({"jsonrpc": "2.0", "id": self._id, "method": method, "params": params}).encode()
        headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        request = urllib.request.Request(self.url, data=body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                raw = response.read().decode("utf-8")
        except urllib.error.HTTPError as exc:
            raise McpError(f"{self.url} answered HTTP {exc.code}: {exc.read().decode('utf-8', 'replace')[:300]}") from exc
        except (urllib.error.URLError, OSError) as exc:
            raise McpError(f"{self.url} is not reachable ({exc})") from exc
        return _envelope(raw, self.url)

    def initialize(self) -> dict:
        reply = self._post("initialize", {
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": {"name": "javadaba-local", "version": "0.1"},
        })
        self._ready = True
        return reply.get("result", {})

    def call(self, operation: str, params: dict | None = None):
        if not self._ready:
            self.initialize()
        reply = self._post("tools/call", {"name": "query", "arguments": {"operation": operation, "params": params or {}}})
        if "error" in reply:
            raise McpError(f"{operation}: {reply['error'].get('message', reply['error'])}")
        result = reply.get("result", {})
        text = "".join(part.get("text", "") for part in result.get("content", []) if part.get("type") == "text")
        if result.get("isError"):
            raise McpError(f"{operation}: {text[:300]}")
        try:
            return json.loads(text) if text else None
        except ValueError as exc:
            raise McpError(f"{operation}: the answer is not JSON: {text[:120]}") from exc


def _envelope(raw: str, url: str) -> dict:
    """The JSON-RPC reply, whether the server sent plain JSON or one server-sent event."""
    text = raw.strip()
    if text.startswith("event:") or text.startswith("data:"):
        data = [line[5:].strip() for line in text.splitlines() if line.startswith("data:")]
        text = data[-1] if data else ""
    try:
        return json.loads(text)
    except ValueError as exc:
        raise McpError(f"{url} did not answer JSON-RPC: {text[:120]}") from exc


def items(value) -> list:
    """A list answer, whether the server returned the list or `{items: [...]}`."""
    if isinstance(value, list):
        return value
    if isinstance(value, dict):
        for key in ("items", "projects", "results"):
            if isinstance(value.get(key), list):
                return value[key]
    return []
