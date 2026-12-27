"""Isolate the module-level Flask application before test collection imports app."""
import os
from pathlib import Path
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

# app.py initializes its default database at import time, before pytest fixtures.
# Never let a developer's deployment paths or live service credentials reach it.
IMPORT_ROOT = Path(tempfile.mkdtemp(prefix="takt-pytest-import-")).resolve()
for key in tuple(os.environ):
    if key.startswith(("TAKT_FCM_", "TAKT_VAPID_", "TAKT_TURN_", "TAKT_ADMIN_", "TAKT_GOOGLE_", "TAKT_AI_SERVICE_")):
        del os.environ[key]
for key in ("GIPHY_API_KEY", "TAKT_ALERT_WEBHOOK_URL", "TAKT_PRIVATE_DOWNLOAD_TOKEN_HASH"):
    os.environ.pop(key, None)
os.environ.update(
    TAKT_DATABASE=str(IMPORT_ROOT / "test.sqlite3"),
    TAKT_UPLOAD_FOLDER=str(IMPORT_ROOT / "uploads"),
    TAKT_BACKUP_FOLDER=str(IMPORT_ROOT / "backups"),
    TAKT_PRIVATE_DOWNLOAD_FOLDER=str(IMPORT_ROOT / "downloads"),
    TAKT_HOST="127.0.0.1", TAKT_PRODUCTION="0",
)
