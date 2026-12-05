import assert from 'node:assert/strict';
import test from 'node:test';
import { searchIntelligentSamples, previewSample, importSample, createSampleFeedbackPayload, samplePreferenceKey, SAMPLE_FEEDBACK_SCORES } from '../public/sample-catalogue.js';

test('intelligent browser query sends only bounded musical filters and context', async () => {
  const original = globalThis.fetch;
  let requestUrl;
  globalThis.fetch = async url => {
    requestUrl = new URL(url, 'http://localhost');
    return { ok: true, json: async () => ({ items: [], count: 0 }) };
  };
  try {
    await searchIntelligentSamples({ q: 'warm plucked string', offset: 30, limit: 30,
      filters: { family: 'Strings', role: 'lead', scene: 'reveal', key: 'D', mode: 'minor', tempoMin: '92', tempoMax: '110', unexpected: 'ignored' },
      context: 'reveal', profileId: 'cinematic-reveal' });
    assert.equal(requestUrl.pathname, '/api/intelligence/search');
    assert.deepEqual(Object.fromEntries(requestUrl.searchParams), {
      q: 'warm plucked string', offset: '30', limit: '30', context: 'reveal', family: 'Strings', role: 'lead',
      scene: 'reveal', key: 'D', mode: 'minor', tempoMin: '92', tempoMax: '110', profileId: 'cinematic-reveal',
    });
  } finally { globalThis.fetch = original; }
});

test('preview and import URLs reject IDs that could escape the catalogue route', async () => {
  assert.throws(() => previewSample('../escape'), /Invalid sample id/);
  await assert.rejects(importSample('not-a-hash'), /Invalid sample id/);
});

test('preference feedback requires one explicit action and keeps profile/context keys distinct', () => {
  const sampleId = 'a'.repeat(64);
  for (const [action, score] of Object.entries(SAMPLE_FEEDBACK_SCORES)) {
    assert.deepEqual(createSampleFeedbackPayload({ profileId: 'cinematic-reveal', sampleId, context: 'reveal', action }), {
      profileId: 'cinematic-reveal', sampleId, context: 'reveal', action, score, details: { source: 'sample-browser', version: 1 },
    });
  }
  assert.throws(() => createSampleFeedbackPayload({ profileId: 'cinematic-reveal', sampleId, context: 'reveal', action: 'maybe' }), /Choose like/);
  assert.throws(() => createSampleFeedbackPayload({ profileId: '', sampleId, context: 'reveal', action: 'like' }), /Choose a production profile/);
  assert.throws(() => createSampleFeedbackPayload({ profileId: 'cinematic-reveal', sampleId: '../outside', action: 'like' }), /Invalid sample id/);
  assert.notEqual(samplePreferenceKey({ profileId: 'cinematic-reveal', sampleId, context: 'reveal' }), samplePreferenceKey({ profileId: 'cinematic-reveal', sampleId, context: 'general' }));
  assert.notEqual(samplePreferenceKey({ profileId: 'cinematic-reveal', sampleId }), samplePreferenceKey({ profileId: 'dialogue', sampleId }));
});
