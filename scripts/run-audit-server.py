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

if os.environ.get('TAKT_WK_PICKER_AUDIT') == '1':
    @app.get('/__audit/wk-start')
    def wk_picker_login():
        from flask import redirect
        app.view_functions['api_demo']()
        # Apply the native shell flag before boot.js and messenger.js run.
        # Otherwise the incognito fixture attempts the browser's device-key
        # initialization in WebKit instead of using the native startup path.
        return redirect('/?source=native')

    @app.get('/__audit/wk-picker.js')
    def wk_picker_script():
        return app.response_class((Path(__file__).resolve().parents[1] / 'src-tauri/examples/macos_picker_regression.js').read_text(), content_type='application/javascript')

    @app.after_request
    def wk_picker_inject(response):
        from flask import request
        if request.path == '/' and response.content_type.startswith('text/html'):
            response.set_data(response.get_data().replace(b'</body>', b'<script defer src="/__audit/wk-picker.js"></script></body>'))
        return response

    @app.get('/__audit/wk-picker/<stage>')
    def wk_picker_stage(stage):
        if len(stage) > 120 or not all(char.isalnum() or char == '-' for char in stage):
            return '', 400
        (root / 'wk-status.txt').write_text(stage, encoding='utf-8')
        return 'ok'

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
