import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const schemaVersion = 2;
const migrations = [
  { version: 1, url: new URL('../../migrations/intelligence/001-initial.sql', import.meta.url) },
  { version: 2, url: new URL('../../migrations/intelligence/002-index-state.sql', import.meta.url) },
];
const featureColumns = {
  rms: 'rms', peak: 'peak', crestFactor: 'crest_factor', zeroCrossingRate: 'zero_crossing_rate',
  spectralCentroidHz: 'spectral_centroid_hz', spectralRolloffHz: 'spectral_rolloff_hz', tempoBpm: 'tempo_bpm',
};
const isoNow = () => new Date().toISOString();
const asString = (value, label, max = 1024) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new TypeError(`${label} must be a non-empty string of at most ${max} characters`);
  return value.trim();
};
const optionalNumber = (value, label, min = -Number.MAX_VALUE, max = Number.MAX_VALUE) => {
  if (value == null) return null;
  if (!Number.isFinite(value) || value < min || value > max) throw new TypeError(`${label} must be between ${min} and ${max}`);
  return value;
};
const object = (value, label) => {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${label} must be an object`);
  return value;
};
const json = value => JSON.stringify(value ?? {});
const boundedLimit = (value, fallback = 30) => Math.min(100, Math.max(1, Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : fallback));

function relativeSourcePath(value) {
  const sourcePath = asString(value, 'sourcePath', 4096).replaceAll('\\', '/');
  if (sourcePath.startsWith('/') || /^[A-Za-z]:\//.test(sourcePath) || sourcePath.split('/').some(part => part === '..')) {
    throw new TypeError('sourcePath must be relative to the configured sample root');
  }
  return sourcePath;
}
function transact(db, callback) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = callback();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function migrate(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS intelligence_schema_migrations (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL
  )`);
  const rows = db.prepare('SELECT version FROM intelligence_schema_migrations ORDER BY version DESC LIMIT 1').get();
  const currentVersion = rows?.version ?? 0;
  if (currentVersion > schemaVersion) throw new Error(`Intelligence database schema ${currentVersion} is newer than supported ${schemaVersion}`);
  for (const migration of migrations) {
    if (migration.version <= currentVersion) continue;
    const sql = fileURLToPath(migration.url);
    transact(db, () => {
      db.exec(readFileSync(sql, 'utf8'));
      db.prepare('INSERT INTO intelligence_schema_migrations(version, applied_at) VALUES (?, ?)').run(migration.version, isoNow());
    });
  }
}

/**
 * Open a local index for sample metadata, musical knowledge, profiles and preference feedback.
 * Audio itself is never copied into this database. `sourcePath` values are relative to the
 * caller's configured sample root so an index can be rebuilt on another machine.
 */
export function createKnowledgeStore({ dbPath = process.env.CINESCORE_INTELLIGENCE_DB ?? resolve(process.cwd(), '.runtime', 'intelligence.sqlite'), Database = DatabaseSync } = {}) {
  if (typeof dbPath !== 'string' || !dbPath) throw new TypeError('dbPath must be a file path or :memory:');
  if (dbPath !== ':memory:') mkdirSync(dirname(resolve(dbPath)), { recursive: true, mode: 0o700 });
  const db = new Database(dbPath);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  migrate(db);

  const assetById = db.prepare('SELECT * FROM sample_asset WHERE id = ?');
  function upsertSample(input) {
    const sample = object(input, 'sample');
    const id = asString(sample.id ?? sample.sha256, 'sample.id', 256);
    const sha256 = asString(sample.sha256 ?? id, 'sample.sha256', 128).toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new TypeError('sample.sha256 must be a 64-character hexadecimal digest');
    const sourcePath = relativeSourcePath(sample.sourcePath ?? sample.provenance);
    const name = asString(sample.name ?? sourcePath.split('/').at(-1), 'sample.name', 1024);
    const features = object(sample.features, 'sample.features');
    const metadata = object(sample.metadata, 'sample.metadata');
    const now = isoNow();
    return transact(db, () => {
      db.prepare(`INSERT INTO sample_asset(id, sha256, name, source_path, media_type, file_size, source_mtime_ms, duration_seconds, sample_rate, channels, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET sha256=excluded.sha256, name=excluded.name, source_path=excluded.source_path,
          media_type=excluded.media_type, file_size=excluded.file_size, source_mtime_ms=excluded.source_mtime_ms, duration_seconds=excluded.duration_seconds,
          sample_rate=excluded.sample_rate, channels=excluded.channels, updated_at=excluded.updated_at`).run(
        id, sha256, name, sourcePath, sample.mediaType ?? null,
        optionalNumber(sample.fileSize, 'fileSize', 0), optionalNumber(sample.sourceMtimeMs, 'sourceMtimeMs', 0), optionalNumber(sample.durationSeconds ?? features.durationSeconds, 'durationSeconds', 0),
        optionalNumber(sample.sampleRate ?? features.sampleRate, 'sampleRate', 1), optionalNumber(sample.channels ?? features.channels, 'channels', 1), now, now,
      );
      const values = Object.fromEntries(Object.entries(featureColumns).map(([key]) => [key, optionalNumber(features[key], `features.${key}`)]));
      const keyName = features.keyName == null ? null : asString(features.keyName, 'features.keyName', 32);
      const mode = features.mode == null ? null : asString(features.mode, 'features.mode', 32);
      db.prepare(`INSERT INTO sample_feature(sample_id, rms, peak, crest_factor, zero_crossing_rate, spectral_centroid_hz,
        spectral_rolloff_hz, tempo_bpm, key_name, mode, analyzed_at, extractor, feature_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(sample_id) DO UPDATE SET rms=excluded.rms, peak=excluded.peak, crest_factor=excluded.crest_factor,
          zero_crossing_rate=excluded.zero_crossing_rate, spectral_centroid_hz=excluded.spectral_centroid_hz,
          spectral_rolloff_hz=excluded.spectral_rolloff_hz, tempo_bpm=excluded.tempo_bpm, key_name=excluded.key_name,
          mode=excluded.mode, analyzed_at=excluded.analyzed_at, extractor=excluded.extractor, feature_json=excluded.feature_json`).run(
        id, values.rms, values.peak, values.crestFactor, values.zeroCrossingRate, values.spectralCentroidHz,
        values.spectralRolloffHz, values.tempoBpm, keyName, mode, sample.analyzedAt ?? now,
        asString(sample.extractor ?? 'cinescore-v1', 'extractor', 128), json(features),
      );
      db.prepare('DELETE FROM sample_tag WHERE sample_id = ? AND origin = ?').run(id, 'catalog');
      const tags = new Set((sample.tags ?? metadata.tags ?? []).map(tag => asString(tag, 'tag', 128).toLocaleLowerCase()));
      const addTag = db.prepare('INSERT OR REPLACE INTO sample_tag(sample_id, tag, origin, confidence) VALUES (?, ?, ?, ?)');
      for (const tag of tags) addTag.run(id, tag, 'catalog', 1.0);
      return sampleById(id);
    });
  }

  function sampleById(id) {
    const row = assetById.get(asString(id, 'id', 256));
    if (!row) return null;
    const feature = db.prepare('SELECT * FROM sample_feature WHERE sample_id = ?').get(id);
    const tags = db.prepare('SELECT tag, origin, confidence FROM sample_tag WHERE sample_id = ? ORDER BY tag COLLATE NOCASE').all(id);
    const instruments = db.prepare(`SELECT d.id, d.name, d.family, d.midi_program AS midiProgram, si.compatibility, si.source
      FROM sample_instrument si JOIN instrument_definition d ON d.id = si.instrument_id WHERE si.sample_id = ? ORDER BY si.compatibility DESC, d.name`).all(id);
    return {
      id: row.id, sha256: row.sha256, name: row.name, sourcePath: row.source_path, mediaType: row.media_type,
      fileSize: row.file_size, sourceMtimeMs: row.source_mtime_ms, durationSeconds: row.duration_seconds, sampleRate: row.sample_rate, channels: row.channels,
      updatedAt: row.updated_at,
      features: feature ? { ...JSON.parse(feature.feature_json), rms: feature.rms, peak: feature.peak, crestFactor: feature.crest_factor,
        zeroCrossingRate: feature.zero_crossing_rate, spectralCentroidHz: feature.spectral_centroid_hz,
        spectralRolloffHz: feature.spectral_rolloff_hz, tempoBpm: feature.tempo_bpm, keyName: feature.key_name, mode: feature.mode } : {},
      tags: tags.map(tag => tag.tag), tagDetails: tags, instruments,
    };
  }

  function searchSamples(filters = {}) {
    const where = [];
    const params = [];
    if (filters.instrument) {
      where.push('EXISTS (SELECT 1 FROM sample_instrument si JOIN instrument_definition d ON d.id=si.instrument_id WHERE si.sample_id=a.id AND (d.id=? OR d.name=? OR d.family=?))');
      const instrument = asString(filters.instrument, 'instrument', 128);
      params.push(instrument, instrument, instrument);
    }
    if (filters.tag) {
      where.push('EXISTS (SELECT 1 FROM sample_tag st WHERE st.sample_id=a.id AND st.tag=?)');
      params.push(asString(filters.tag, 'tag', 128).toLocaleLowerCase());
    }
    if (filters.tags?.length) {
      const tags = [...new Set(filters.tags.map(tag => asString(tag, 'tag', 128).toLocaleLowerCase()))];
      where.push(`EXISTS (SELECT 1 FROM sample_tag st WHERE st.sample_id=a.id AND st.tag IN (${tags.map(() => '?').join(',')}))`);
      params.push(...tags);
    }
    if (filters.query) {
      const query = `%${asString(filters.query, 'query', 256).toLocaleLowerCase()}%`;
      where.push(`(lower(a.name) LIKE ? OR lower(a.source_path) LIKE ? OR EXISTS (SELECT 1 FROM sample_tag st WHERE st.sample_id=a.id AND lower(st.tag) LIKE ?))`);
      params.push(query, query, query);
    }
    if (filters.mediaType) { where.push('a.media_type = ?'); params.push(asString(filters.mediaType, 'mediaType', 128)); }
    if (filters.keyName) { where.push('f.key_name = ? COLLATE NOCASE'); params.push(asString(filters.keyName, 'keyName', 32)); }
    if (filters.mode) { where.push('f.mode = ? COLLATE NOCASE'); params.push(asString(filters.mode, 'mode', 32)); }
    if (filters.tempoMin != null) { where.push('f.tempo_bpm >= ?'); params.push(optionalNumber(filters.tempoMin, 'tempoMin', 0)); }
    if (filters.tempoMax != null) { where.push('f.tempo_bpm <= ?'); params.push(optionalNumber(filters.tempoMax, 'tempoMax', 0)); }
    if (filters.durationMin != null) { where.push('a.duration_seconds >= ?'); params.push(optionalNumber(filters.durationMin, 'durationMin', 0)); }
    if (filters.durationMax != null) { where.push('a.duration_seconds <= ?'); params.push(optionalNumber(filters.durationMax, 'durationMax', 0)); }
    const profileId = filters.profileId == null ? null : asString(filters.profileId, 'profileId', 256);
    const context = filters.context == null ? 'general' : asString(filters.context, 'context', 128);
    const preferenceJoin = profileId ? 'LEFT JOIN sample_preference pref ON pref.sample_id=a.id AND pref.profile_id=? AND pref.context=?' : 'LEFT JOIN sample_preference pref ON 1=0';
    if (profileId) params.unshift(profileId, context);
    params.push(boundedLimit(filters.limit), Math.max(0, Math.min(1_000_000, Math.trunc(Number(filters.offset) || 0))));
    const rows = db.prepare(`SELECT a.id, COALESCE(pref.score_sum / NULLIF(pref.feedback_count,0), 0) AS preference_score
      FROM sample_asset a LEFT JOIN sample_feature f ON f.sample_id=a.id ${preferenceJoin}
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY preference_score DESC, a.name COLLATE NOCASE, a.id LIMIT ? OFFSET ?`).all(...params);
    return rows.map(row => ({ ...sampleById(row.id), preferenceScore: row.preference_score }));
  }

  function upsertInstrument(input) {
    const instrument = object(input, 'instrument');
    const id = asString(instrument.id, 'instrument.id', 256);
    const now = isoNow();
    db.prepare(`INSERT INTO instrument_definition(id, name, family, midi_program, low_note, high_note, articulation, definition_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, family=excluded.family,
      midi_program=excluded.midi_program, low_note=excluded.low_note, high_note=excluded.high_note, articulation=excluded.articulation,
      definition_json=excluded.definition_json, updated_at=excluded.updated_at`).run(
      id, asString(instrument.name, 'instrument.name', 256), asString(instrument.family, 'instrument.family', 128),
      optionalNumber(instrument.midiProgram, 'midiProgram', 0, 127), optionalNumber(instrument.lowNote, 'lowNote', 0, 127),
      optionalNumber(instrument.highNote, 'highNote', 0, 127), instrument.articulation == null ? null : asString(instrument.articulation, 'articulation', 128),
      json(instrument.definition), now,
    );
    return db.prepare('SELECT id, name, family, midi_program AS midiProgram, low_note AS lowNote, high_note AS highNote, articulation, definition_json AS definitionJson FROM instrument_definition WHERE id=?').get(id);
  }

  function linkInstrument({ sampleId, instrumentId, compatibility = 1, source = 'inferred' }) {
    const score = optionalNumber(compatibility, 'compatibility', 0, 1);
    db.prepare(`INSERT INTO sample_instrument(sample_id, instrument_id, compatibility, source) VALUES (?, ?, ?, ?)
      ON CONFLICT(sample_id, instrument_id, source) DO UPDATE SET compatibility=excluded.compatibility`).run(
      asString(sampleId, 'sampleId', 256), asString(instrumentId, 'instrumentId', 256), score,
      asString(source, 'source', 64),
    );
  }

  function upsertKnowledge(input) {
    const fact = object(input, 'knowledge');
    const now = isoNow();
    const id = asString(fact.id ?? randomUUID(), 'knowledge.id', 256);
    const kind = asString(fact.kind, 'kind', 64);
    const subject = asString(fact.subject, 'subject', 256);
    const predicate = asString(fact.predicate, 'predicate', 128);
    const value = asString(fact.value, 'value', 1024);
    const source = asString(fact.source ?? 'user', 'source', 128);
    db.prepare(`INSERT INTO musical_knowledge(id, kind, subject, predicate, object_value, confidence, source, context_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(kind, subject, predicate, object_value, source) DO UPDATE SET
      confidence=excluded.confidence, context_json=excluded.context_json, updated_at=excluded.updated_at`).run(
      id, kind, subject, predicate, value, optionalNumber(fact.confidence ?? 1, 'confidence', 0, 1),
      source, json(fact.context), now,
    );
    return db.prepare('SELECT id FROM musical_knowledge WHERE kind=? AND subject=? AND predicate=? AND object_value=? AND source=?').get(kind, subject, predicate, value, source).id;
  }

  function searchKnowledge(filters = {}) {
    const where = [];
    const params = [];
    for (const key of ['kind', 'subject', 'predicate']) {
      if (filters[key] != null) { where.push(`${key} = ? COLLATE NOCASE`); params.push(asString(filters[key], key, 256)); }
    }
    if (filters.query) {
      const query = `%${asString(filters.query, 'query', 256).toLocaleLowerCase()}%`;
      where.push('(lower(subject) LIKE ? OR lower(predicate) LIKE ? OR lower(object_value) LIKE ?)');
      params.push(query, query, query);
    }
    params.push(boundedLimit(filters.limit));
    return db.prepare(`SELECT id, kind, subject, predicate, object_value AS value, confidence, source, context_json AS contextJson, updated_at AS updatedAt
      FROM musical_knowledge ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY confidence DESC, subject COLLATE NOCASE, predicate COLLATE NOCASE LIMIT ?`).all(...params)
      .map(row => ({ ...row, context: JSON.parse(row.contextJson) }));
  }

  function saveProfile(input) {
    const profile = object(input, 'profile');
    const id = asString(profile.id ?? randomUUID(), 'profile.id', 256);
    const now = isoNow();
    db.prepare(`INSERT INTO production_profile(id, name, description, profile_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, profile_json=excluded.profile_json, updated_at=excluded.updated_at`).run(
      id, asString(profile.name, 'profile.name', 128), profile.description == null ? '' : asString(profile.description, 'profile.description', 1024), json(profile.settings), now, now,
    );
    return getProfile(id);
  }

  function getProfile(id) {
    const row = db.prepare('SELECT id, name, description, profile_json AS profileJson, created_at AS createdAt, updated_at AS updatedAt FROM production_profile WHERE id=?').get(asString(id, 'profile.id', 256));
    return row ? { ...row, settings: JSON.parse(row.profileJson) } : null;
  }

  function listProfiles() {
    return db.prepare('SELECT id, name, description, profile_json AS profileJson, created_at AS createdAt, updated_at AS updatedAt FROM production_profile ORDER BY name COLLATE NOCASE')
      .all().map(row => ({ ...row, settings: JSON.parse(row.profileJson) }));
  }

  function recordPreference(input) {
    const feedback = object(input, 'preference');
    const id = asString(feedback.id ?? randomUUID(), 'preference.id', 256);
    const profileId = feedback.profileId == null ? null : asString(feedback.profileId, 'profileId', 256);
    const sampleId = feedback.sampleId == null ? null : asString(feedback.sampleId, 'sampleId', 256);
    const context = asString(feedback.context ?? 'general', 'context', 128);
    const score = optionalNumber(feedback.score, 'score', -1, 1);
    const action = asString(feedback.action, 'action', 64);
    const now = feedback.createdAt ?? isoNow();
    return transact(db, () => {
      db.prepare('INSERT INTO preference_event(id, profile_id, sample_id, context, action, score, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, profileId, sampleId, context, action, score, json(feedback.details), now);
      if (profileId && sampleId) db.prepare(`INSERT INTO sample_preference(profile_id, sample_id, context, feedback_count, score_sum, updated_at)
        VALUES (?, ?, ?, 1, ?, ?) ON CONFLICT(profile_id, sample_id, context) DO UPDATE SET
        feedback_count=feedback_count+1, score_sum=score_sum+excluded.score_sum, updated_at=excluded.updated_at`).run(profileId, sampleId, context, score, now);
      return { id, profileId, sampleId, context, action, score, createdAt: now };
    });
  }

  function preferenceFor({ profileId, sampleId, context = 'general' }) {
    const row = db.prepare(`SELECT feedback_count AS feedbackCount, score_sum AS scoreSum,
      score_sum / NULLIF(feedback_count, 0) AS averageScore FROM sample_preference WHERE profile_id=? AND sample_id=? AND context=?`)
      .get(asString(profileId, 'profileId', 256), asString(sampleId, 'sampleId', 256), asString(context, 'context', 128));
    return row ? { ...row } : null;
  }

  function addTag({ sampleId, tag, origin = 'user', confidence = 1 }) {
    db.prepare('INSERT INTO sample_tag(sample_id, tag, origin, confidence) VALUES (?, ?, ?, ?) ON CONFLICT(sample_id, tag, origin) DO UPDATE SET confidence=excluded.confidence').run(
      asString(sampleId, 'sampleId', 256), asString(tag, 'tag', 128).toLocaleLowerCase(), asString(origin, 'origin', 64), optionalNumber(confidence, 'confidence', 0, 1),
    );
  }

  function sourceIsCurrent({ id, sourcePath, fileSize, sourceMtimeMs }) {
    const row = db.prepare('SELECT id, file_size AS fileSize, source_mtime_ms AS sourceMtimeMs FROM sample_asset WHERE id=?').get(asString(id, 'id', 256));
    return Boolean(row && row.fileSize === fileSize && row.sourceMtimeMs === sourceMtimeMs
      && sampleById(id)?.sourcePath === relativeSourcePath(sourcePath));
  }

  return {
    db,
    schemaVersion,
    upsertSample,
    getSample: sampleById,
    searchSamples,
    upsertInstrument,
    linkInstrument,
    upsertKnowledge,
    searchKnowledge,
    saveProfile,
    getProfile,
    listProfiles,
    recordPreference,
    preferenceFor,
    addTag,
    sourceIsCurrent,
    close: () => db.close(),
  };
}
