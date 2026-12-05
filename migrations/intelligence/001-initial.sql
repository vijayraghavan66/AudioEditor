-- CineScore sample and musical knowledge index, schema version 1.
-- Keep source audio outside this database; rows contain metadata and local relative paths only.
CREATE TABLE IF NOT EXISTS sample_asset (
  id TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  source_path TEXT NOT NULL,
  media_type TEXT,
  file_size INTEGER CHECK (file_size IS NULL OR file_size >= 0),
  duration_seconds REAL CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  sample_rate INTEGER CHECK (sample_rate IS NULL OR sample_rate > 0),
  channels INTEGER CHECK (channels IS NULL OR channels > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS sample_asset_name_idx ON sample_asset(name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS sample_asset_media_type_idx ON sample_asset(media_type);
CREATE INDEX IF NOT EXISTS sample_asset_duration_idx ON sample_asset(duration_seconds);

CREATE TABLE IF NOT EXISTS sample_feature (
  sample_id TEXT PRIMARY KEY REFERENCES sample_asset(id) ON DELETE CASCADE,
  rms REAL,
  peak REAL,
  crest_factor REAL,
  zero_crossing_rate REAL,
  spectral_centroid_hz REAL,
  spectral_rolloff_hz REAL,
  tempo_bpm REAL,
  key_name TEXT,
  mode TEXT,
  analyzed_at TEXT NOT NULL,
  extractor TEXT NOT NULL DEFAULT 'cinescore-v1',
  feature_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS sample_feature_tempo_idx ON sample_feature(tempo_bpm);
CREATE INDEX IF NOT EXISTS sample_feature_key_idx ON sample_feature(key_name, mode);
CREATE INDEX IF NOT EXISTS sample_feature_centroid_idx ON sample_feature(spectral_centroid_hz);

CREATE TABLE IF NOT EXISTS sample_tag (
  sample_id TEXT NOT NULL REFERENCES sample_asset(id) ON DELETE CASCADE,
  tag TEXT NOT NULL COLLATE NOCASE,
  origin TEXT NOT NULL DEFAULT 'user',
  confidence REAL NOT NULL DEFAULT 1.0 CHECK (confidence >= 0 AND confidence <= 1),
  PRIMARY KEY (sample_id, tag, origin)
);

CREATE INDEX IF NOT EXISTS sample_tag_lookup_idx ON sample_tag(tag COLLATE NOCASE, sample_id);

CREATE TABLE IF NOT EXISTS instrument_definition (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  family TEXT NOT NULL,
  midi_program INTEGER CHECK (midi_program IS NULL OR (midi_program >= 0 AND midi_program <= 127)),
  low_note INTEGER CHECK (low_note IS NULL OR (low_note >= 0 AND low_note <= 127)),
  high_note INTEGER CHECK (high_note IS NULL OR (high_note >= 0 AND high_note <= 127)),
  articulation TEXT,
  definition_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS instrument_family_idx ON instrument_definition(family COLLATE NOCASE, name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS instrument_program_idx ON instrument_definition(midi_program);

CREATE TABLE IF NOT EXISTS sample_instrument (
  sample_id TEXT NOT NULL REFERENCES sample_asset(id) ON DELETE CASCADE,
  instrument_id TEXT NOT NULL REFERENCES instrument_definition(id) ON DELETE CASCADE,
  compatibility REAL NOT NULL DEFAULT 1.0 CHECK (compatibility >= 0 AND compatibility <= 1),
  source TEXT NOT NULL DEFAULT 'inferred',
  PRIMARY KEY (sample_id, instrument_id, source)
);

CREATE INDEX IF NOT EXISTS sample_instrument_by_instrument_idx ON sample_instrument(instrument_id, compatibility DESC);

CREATE TABLE IF NOT EXISTS musical_knowledge (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  subject TEXT NOT NULL,
  predicate TEXT NOT NULL,
  object_value TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 1.0 CHECK (confidence >= 0 AND confidence <= 1),
  source TEXT NOT NULL DEFAULT 'user',
  context_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  UNIQUE (kind, subject, predicate, object_value, source)
);

CREATE INDEX IF NOT EXISTS musical_knowledge_lookup_idx ON musical_knowledge(kind, subject COLLATE NOCASE, predicate COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS musical_knowledge_object_idx ON musical_knowledge(object_value COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS production_profile (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '',
  profile_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS preference_event (
  id TEXT PRIMARY KEY,
  profile_id TEXT REFERENCES production_profile(id) ON DELETE SET NULL,
  sample_id TEXT REFERENCES sample_asset(id) ON DELETE CASCADE,
  context TEXT NOT NULL DEFAULT 'general',
  action TEXT NOT NULL,
  score REAL NOT NULL CHECK (score >= -1 AND score <= 1),
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS preference_event_profile_idx ON preference_event(profile_id, context, created_at DESC);
CREATE INDEX IF NOT EXISTS preference_event_sample_idx ON preference_event(sample_id, context, created_at DESC);

CREATE TABLE IF NOT EXISTS sample_preference (
  profile_id TEXT NOT NULL REFERENCES production_profile(id) ON DELETE CASCADE,
  sample_id TEXT NOT NULL REFERENCES sample_asset(id) ON DELETE CASCADE,
  context TEXT NOT NULL DEFAULT 'general',
  feedback_count INTEGER NOT NULL DEFAULT 0 CHECK (feedback_count >= 0),
  score_sum REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (profile_id, sample_id, context)
);

CREATE INDEX IF NOT EXISTS sample_preference_rank_idx ON sample_preference(profile_id, context, score_sum DESC, feedback_count DESC);
