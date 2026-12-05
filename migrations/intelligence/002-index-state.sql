-- Preserve inexpensive source fingerprints so normal rescans can skip unchanged audio.
-- A full reindex remains available for files whose size and mtime were preserved.
ALTER TABLE sample_asset ADD COLUMN source_mtime_ms REAL;

CREATE TABLE sample_index_state (
  source_path TEXT PRIMARY KEY,
  sample_id TEXT NOT NULL REFERENCES sample_asset(id) ON DELETE CASCADE,
  file_size INTEGER NOT NULL CHECK (file_size >= 0),
  source_mtime_ms REAL NOT NULL,
  sha256 TEXT NOT NULL,
  indexed_at TEXT NOT NULL
);

CREATE INDEX sample_asset_source_fingerprint_idx
  ON sample_asset(source_path, file_size, source_mtime_ms);
CREATE INDEX sample_index_state_sample_idx ON sample_index_state(sample_id);
