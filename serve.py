"""Serve the site locally: python3 serve.py [port] [address].

Same as `python3 -m http.server`, except browsers are told not to keep copies.
Without that, a refresh can mix a new index.html with old modules from src/.
Only the site itself is served, not the rest of the folder.
"""

import functools
import http.server
import pathlib
import sys


class Handler(http.server.SimpleHTTPRequestHandler):
    def send_head(self):
        # translate_path() resolves any ".." first, so check what it returns.
        path = pathlib.Path(self.translate_path(self.path)).resolve().relative_to(root)
        if path.parts and path.parts[0] not in ("index.html", "src", "assets"):
            self.send_error(404)
            return None
        return super().send_head()

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
address = sys.argv[2] if len(sys.argv) > 2 else "127.0.0.1"
root = pathlib.Path(__file__).resolve().parent
with http.server.ThreadingHTTPServer((address, port), functools.partial(Handler, directory=str(root))) as server:
    print(f"http://{address}:{port}/", flush=True)
    server.serve_forever()
