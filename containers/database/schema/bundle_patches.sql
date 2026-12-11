CREATE TABLE IF NOT EXISTS ota_bundle_patches (
  channel VARCHAR(32) NOT NULL CHECK (channel IN ('production', 'qa')),
  runtime_version VARCHAR(255) NOT NULL,
  platform VARCHAR(16) NOT NULL CHECK (platform IN ('ios', 'android')),
  base_update_id VARCHAR(255) NOT NULL,
  target_update_id VARCHAR(255) NOT NULL,
  patch_hash CHAR(64) NOT NULL,
  storage_path VARCHAR(255) NOT NULL,
  size INTEGER NOT NULL CHECK (size > 0),
  full_size INTEGER NOT NULL CHECK (full_size > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (channel, runtime_version, platform, base_update_id, target_update_id)
);
