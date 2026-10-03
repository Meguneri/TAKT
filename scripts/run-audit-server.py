"""Local fixture server; EOF from its parent closes it without orphan processes."""
import os
from pathlib import Path
import sys
import threading
import traceback
from werkzeug.serving import make_server

root = Path(os.environ['TAKT_AUDIT_FIXTURE']).resolve()
if Path(os.environ['TAKT_DATABASE']).resolve() != root / 'audit.sqlite3':
    raise SystemExit('Only an isolated audit database may be served by this helper')
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import app

# Only this isolated fixture server exposes tracebacks. Production deliberately
# logs sanitized errors; audits need the failing SQL call to diagnose races.
original_error_handler = app.error_handler_spec[None][None][Exception]

@app.errorhandler(Exception)
def audit_error(error):
    traceback.print_exception(error, file=sys.stderr)
    return original_error_handler(error)

server = make_server('127.0.0.1', int(os.environ['PORT']), app, threaded=True)
thread = threading.Thread(target=server.serve_forever, daemon=True)
thread.start()
try:
    sys.stdin.buffer.read()
finally:
    server.shutdown()
    server.server_close()
