# SPDX-License-Identifier: Apache-2.0
"""Serves web/ locally with the headers that threads need. Add --no-isolation to test the fallback."""
import functools, http.server, pathlib, sys

class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        if "--no-isolation" not in sys.argv:
            self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
            self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

port = 8766 if "--no-isolation" in sys.argv else 8765
root = pathlib.Path(__file__).parent / "web"
http.server.ThreadingHTTPServer(("127.0.0.1", port), functools.partial(Handler, directory=root)).serve_forever()
