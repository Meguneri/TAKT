CREATE TABLE IF NOT EXISTS e2ee_devices (
  device_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  identity_key TEXT NOT NULL,
  credential TEXT NOT NULL,
  cipher_suite TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'revoked')),
  approval_challenge TEXT NOT NULL,
  created_at TEXT NOT NULL,
  approved_at TEXT,
  approved_by_device_id TEXT,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS mls_key_packages (
  id INTEGER PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES e2ee_devices(device_id) ON DELETE CASCADE,
  cipher_suite TEXT NOT NULL,
  key_package TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  claimed_at TEXT,
  claimed_by_device_id TEXT,
  claim_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_e2ee_devices_user_status
ON e2ee_devices(user_id, status, created_at);

CREATE INDEX IF NOT EXISTS idx_mls_key_packages_available
ON mls_key_packages(device_id, claimed_at, expires_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_mls_key_package_claim
ON mls_key_packages(claimed_by_device_id, claim_id, device_id)
WHERE claim_id IS NOT NULL;

PRAGMA optimize;
