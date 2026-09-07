"""Local fixture server; EOF from its parent closes it without orphan processes."""
import os
from pathlib import Path
import sys
import threading
from werkzeug.serving import make_server

root = Path(os.environ['TAKT_AUDIT_FIXTURE']).resolve()
if Path(os.environ['TAKT_DATABASE']).resolve() != root / 'audit.sqlite3':
    raise SystemExit('Only an isolated audit database may be served by this helper')
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import app

server = make_server('127.0.0.1', int(os.environ['PORT']), app, threaded=True)
thread = threading.Thread(target=server.serve_forever, daemon=True)
thread.start()
try:
    sys.stdin.buffer.read()
finally:
    server.shutdown()
    server.server_close()
