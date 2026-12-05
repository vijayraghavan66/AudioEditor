// Browser-side local sample browser. Audio remains on this computer; only relative
// paths and extracted metadata are returned by the intelligence search API.
const json = async (url, options) => {
  const response = await fetch(url, { ...options, headers: { ...(options?.headers ?? {}) } });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`);
  return body;
};

const FILTER_KEYS = Object.freeze(['family', 'role', 'scene', 'key', 'mode', 'tempoMin', 'tempoMax']);
export const SAMPLE_FEEDBACK_SCORES = Object.freeze({ like: 1, use: 0.7, skip: 0, dislike: -1 });
export const SAMPLE_PREFERENCE_PROFILE_KEY = 'cinescore.intelligence.profile.v1';
export const SAMPLE_PREFERENCE_STATE_KEY = 'cinescore.intelligence.feedback.v1';

export function createSampleFeedbackPayload({ profileId, sampleId, context = 'general', action } = {}) {
  if (typeof profileId !== 'string' || !profileId.trim()) throw new TypeError('Choose a production profile before rating a sample');
  if (typeof sampleId !== 'string' || !/^[a-f0-9]{64}$/.test(sampleId)) throw new TypeError('Invalid sample id');
  if (typeof context !== 'string' || !context.trim() || context.length > 128) throw new TypeError('Choose a valid musical context');
  if (!Object.hasOwn(SAMPLE_FEEDBACK_SCORES, action)) throw new TypeError('Choose like, use, skip, or dislike');
  return { profileId: profileId.trim(), sampleId, context: context.trim(), action, score: SAMPLE_FEEDBACK_SCORES[action],
    details: { source: 'sample-browser', version: 1 } };
}

export function samplePreferenceKey({ profileId, sampleId, context = 'general' }) {
  if (!profileId || !sampleId) throw new TypeError('Profile and sample are required');
  return `${profileId}\u0000${context}\u0000${sampleId}`;
}

function readLocalStorage(key, fallback = null) {
  try { return globalThis.localStorage?.getItem(key) ?? fallback; } catch { return fallback; }
}

function writeLocalStorage(key, value) {
  try { globalThis.localStorage?.setItem(key, value); return true; } catch { return false; }
}

function readPreferenceState() {
  try {
    const parsed = JSON.parse(readLocalStorage(SAMPLE_PREFERENCE_STATE_KEY, '{}'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).slice(-500).filter(([, value]) =>
      value && ['like', 'use', 'skip', 'dislike'].includes(value.action) && typeof value.savedAt === 'string'));
  } catch { return {}; }
}

function appendFilters(params, filters = {}) {
  for (const key of FILTER_KEYS) {
    const value = filters[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') params.set(key, String(value).trim());
  }
}

export function searchSampleCatalogue({ q = '', page = 1, limit = 30 } = {}) {
  const params = new URLSearchParams({ q: String(q), page: String(page), limit: String(limit) });
  return json(`/api/sample-catalogue?${params}`);
}

export function searchIntelligentSamples({ q = '', offset = 0, limit = 30, filters = {}, context = 'general', profileId } = {}) {
  const params = new URLSearchParams({ q: String(q), offset: String(offset), limit: String(limit), context: String(context || 'general') });
  appendFilters(params, filters);
  if (profileId) params.set('profileId', String(profileId));
  return json(`/api/intelligence/search?${params}`);
}

export function previewSample(id) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new TypeError('Invalid sample id');
  return `/api/sample-catalogue/${id}/preview`;
}

export async function importSample(id) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new TypeError('Invalid sample id');
  const session = await json('/api/session');
  return json(`/api/sample-catalogue/${id}/import`, {
    method: 'POST', headers: { Authorization: `Bearer ${session.token}` },
  });
}

const seconds = value => Number.isFinite(Number(value)) && Number(value) >= 0 ? `${Number(value).toFixed(2)} s` : null;
const hertz = value => Number.isFinite(Number(value)) && Number(value) > 0 ? `${Math.round(Number(value))} Hz` : null;
const dbfs = value => Number.isFinite(Number(value)) && Number(value) > 0 ? `${(20 * Math.log10(Number(value))).toFixed(1)} dBFS` : null;
const musicalMeta = sample => {
  const features = sample.features ?? {};
  return [seconds(features.durationSeconds), features.tempoBpm ? `${Math.round(features.tempoBpm)} BPM` : null,
    features.keyName ? `${features.keyName}${features.mode ? ` ${features.mode}` : ''}` : null,
    hertz(features.spectralCentroidHz), dbfs(features.rms)].filter(Boolean);
};

function resultReasons(item) {
  const reasons = [];
  const semanticValue = item.semanticScore ?? item.match?.semantic;
  const semantic = Number(semanticValue);
  if (semanticValue !== null && semanticValue !== undefined && Number.isFinite(semantic)) reasons.push(`description ${Math.round(semantic * 100)}%`);
  const acousticValue = item.match?.acoustic;
  const acoustic = Number(acousticValue);
  if (acousticValue !== null && acousticValue !== undefined && Number.isFinite(acoustic)) reasons.push(`sound similarity ${Math.round(acoustic * 100)}%`);
  if (item.compatibility) {
    reasons.push(...(item.compatibility.reasons ?? []).slice(0, 2));
    if (Number(item.compatibility.confidence) < 0.5) reasons.push('instrument label is a filename heuristic');
  }
  if (Number(item.preferenceScore)) reasons.push(`your profile ${item.preferenceScore > 0 ? 'likes' : 'avoids'} this sound`);
  return [...new Set(reasons)];
}

function addStylesheet() {
  for (const href of ['/sample-catalogue.css', '/sample-preferences.css']) {
    if (document.querySelector(`link[data-sample-browser-style="${href}"]`)) continue;
    const link = document.createElement('link');
    link.rel = 'stylesheet'; link.href = href; link.dataset.sampleBrowserStyle = href;
    document.head.append(link);
  }
}

export function mountSampleCatalogue({ el, inform, place }) {
  addStylesheet();
  const query = el('input', { type: 'search', placeholder: 'Try “warm plucked string” or a sample name', 'aria-label': 'Search local samples' });
  const mode = el('select', { 'aria-label': 'Sample search mode' },
    el('option', { value: 'catalogue', text: 'Name and folder' }),
    el('option', { value: 'intelligent', text: 'Intelligent match' }));
  const filters = {
    family: el('select', { 'aria-label': 'Instrument family' }, el('option', { value: '', text: 'Any family' }),
      ...['Percussive', 'Bass', 'Strings', 'Brass', 'Woodwind', 'Keys', 'Synth', 'Vocal', 'Texture'].map(value => el('option', { value, text: value }))),
    role: el('select', { 'aria-label': 'Musical role' }, el('option', { value: '', text: 'Any role' }),
      ...['rhythm', 'bass', 'lead', 'pad', 'texture', 'impact', 'melody'].map(value => el('option', { value, text: value[0].toUpperCase() + value.slice(1) }))),
    scene: el('select', { 'aria-label': 'Scene context' }, el('option', { value: '', text: 'Any scene' }),
      ...['general', 'reveal', 'action', 'tension', 'romance', 'comedy', 'transition', 'composition'].map(value => el('option', { value, text: value[0].toUpperCase() + value.slice(1) }))),
    key: el('select', { 'aria-label': 'Musical key' }, el('option', { value: '', text: 'Any key' }),
      ...['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'].map(value => el('option', { value, text: value }))),
    mode: el('select', { 'aria-label': 'Musical mode' }, el('option', { value: '', text: 'Any mode' }), ...['major', 'minor'].map(value => el('option', { value, text: value[0].toUpperCase() + value.slice(1) }))),
    tempoMin: el('input', { type: 'number', min: '1', max: '400', step: '1', placeholder: 'Min BPM', 'aria-label': 'Minimum tempo BPM' }),
    tempoMax: el('input', { type: 'number', min: '1', max: '400', step: '1', placeholder: 'Max BPM', 'aria-label': 'Maximum tempo BPM' }),
  };
  const filterBar = el('div', { class: 'sample-browser-filters', 'aria-label': 'Intelligent search filters' }, ...Object.values(filters));
  const storedProfile = readLocalStorage(SAMPLE_PREFERENCE_PROFILE_KEY, 'cinematic-reveal');
  const profile = el('select', { 'aria-label': 'Production profile' }, el('option', { value: '', text: 'Loading profiles…' }));
  const profileBar = el('label', { class: 'sample-profile-picker' }, el('span', { text: 'Rank for profile' }), profile,
    el('small', { text: 'Profile choice is remembered here. Explicit ratings are cumulative and stored in the local studio database.' }));
  const rows = el('div', { class: 'project-shelf-list sample-browser-results', 'aria-label': 'Sample results' });
  const status = el('p', { role: 'status', 'aria-live': 'polite', class: 'sample-browser-status' });
  const player = el('audio', { controls: true, preload: 'none', 'aria-label': 'Sample preview' });
  const button = (text, onclick, extra = {}) => el('button', { type: 'button', text, onclick, ...extra });
  const comparison = { A: null, B: null, next: 'A' };
  let preferenceState = readPreferenceState();
  const pendingPreferences = new Set();
  const editingPreferences = new Set();
  let profileLoad = null;
  const comparisonSummary = el('div', { class: 'sample-ab-summary', role: 'status', 'aria-live': 'polite', text: 'Choose two indexed samples to compare.' });
  const compareButton = button('A/B compare', compareAB, { class: 'primary sample-ab-play', disabled: true, 'aria-label': 'A/B compare samples' });
  const swapButton = button('Swap A/B', () => { [comparison.A, comparison.B] = [comparison.B, comparison.A]; comparison.next = 'A'; renderComparison(); });
  const comparisonBar = el('section', { class: 'sample-ab-bar', 'aria-label': 'A/B sample comparison' },
    el('div', {}, el('strong', { text: 'A/B listening' }), comparisonSummary),
    el('div', { class: 'row-buttons' }, swapButton, compareButton));
  const chooseSample = (slot, sample) => {
    const other = slot === 'A' ? 'B' : 'A';
    if (comparison[other]?.id === sample.id) {
      status.textContent = 'Choose two different samples for an A/B comparison.';
      return;
    }
    comparison[slot] = sample;
    comparison.next = slot;
    renderComparison();
    status.textContent = `Set ${slot}: ${sample.name}. Choose another result for ${slot === 'A' ? 'B' : 'A'}.`;
  };
  function renderComparison() {
    const label = sample => sample?.name ?? 'Not selected';
    comparisonSummary.textContent = `A · ${label(comparison.A)}     B · ${label(comparison.B)}`;
    compareButton.disabled = !(comparison.A && comparison.B);
    compareButton.textContent = comparison.next === 'A' ? 'Play A · next B' : 'Play B · next A';
    for (const row of rows.querySelectorAll('.sample-result')) {
      const id = row.dataset.sampleId;
      const [a, b] = row.querySelectorAll('.sample-result-actions button[aria-label^="Set "]');
      a?.setAttribute('aria-pressed', String(comparison.A?.id === id));
      b?.setAttribute('aria-pressed', String(comparison.B?.id === id));
    }
  }

  let current = 1, generation = 0, timer;
  const previous = button('Previous', () => load(current - 1)), next = button('Next', () => load(current + 1));
  const indexButton = button('Index local library', async event => {
    const target = event.currentTarget; target.disabled = true; status.textContent = 'Starting local sample indexing…';
    try {
      const session = await json('/api/session');
      const job = await json('/api/intelligence/index', { method: 'POST', headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
      let state = job;
      while (state.status === 'running') {
        await new Promise(resolve => setTimeout(resolve, 500));
        state = await json(`/api/intelligence/jobs/${job.id}`);
        const progress = state.progress ?? {};
        status.textContent = `Indexing local library · ${progress.indexed ?? 0} new, ${progress.skipped ?? 0} unchanged`;
      }
      if (state.status !== 'completed') throw new Error(state.error ?? `Indexing ${state.status}`);
      status.textContent = `Indexed ${state.result.indexed}; skipped ${state.result.skipped} unchanged. Audio stays on this computer.`;
      mode.value = 'intelligent'; await load(1);
    } catch (error) { status.textContent = error.message; inform(error); }
    finally { target.disabled = false; }
  });
  const dialog = el('dialog', { class: 'studio-dialog project-shelf sample-browser', 'aria-labelledby': 'local-catalogue-title' },
    el('div', { class: 'sample-browser-heading' }, el('div', {}, el('p', { class: 'eyebrow', text: 'LOCAL SOUND LIBRARY' }), el('h2', { id: 'local-catalogue-title', text: 'Find the right sound' }), el('p', { class: 'sample-browser-intro', text: 'Search, audition, compare and place sounds from your configured samples folder.' })),
      el('button', { type: 'button', class: 'quiet-close', text: 'Close', 'aria-label': 'Close local sample library', onclick: () => dialog.close() })),
    el('div', { class: 'sample-browser-search' }, mode, query, indexButton),
    filterBar, profileBar, comparisonBar, rows, status, player,
    el('div', { class: 'dialog-actions' }, previous, next, button('Done', () => dialog.close())));
  document.body.append(dialog);
  dialog.addEventListener('close', () => { ++generation; clearTimeout(timer); player.pause(); player.removeAttribute('src'); player.load(); });
  query.oninput = () => { ++generation; clearTimeout(timer); timer = setTimeout(() => load(1), 200); };
  mode.onchange = () => { ++generation; updateFilterVisibility(); void load(1); };
  for (const control of Object.values(filters)) control.addEventListener('change', () => { ++generation; void load(1); });
  profile.addEventListener('change', () => {
    writeLocalStorage(SAMPLE_PREFERENCE_PROFILE_KEY, profile.value);
    ++generation; void load(1);
  });

  function updateFilterVisibility() {
    const enabled = mode.value === 'intelligent'; filterBar.hidden = !enabled;
    comparisonBar.hidden = !enabled; profileBar.hidden = !enabled;
  }

  async function loadProfiles() {
    if (profileLoad) return profileLoad;
    profileLoad = (async () => {
      const profiles = await json('/api/intelligence/profiles');
      const list = Array.isArray(profiles) ? profiles.filter(item => typeof item?.id === 'string' && typeof item?.name === 'string') : [];
      const remembered = readLocalStorage(SAMPLE_PREFERENCE_PROFILE_KEY, storedProfile);
      const selected = list.some(item => item.id === remembered) ? remembered
        : list.some(item => item.id === 'cinematic-reveal') ? 'cinematic-reveal' : list[0]?.id ?? '';
      profile.replaceChildren(...list.map(item => el('option', { value: item.id, text: item.name })));
      if (!list.length) profile.append(el('option', { value: '', text: 'No profiles available' }));
      profile.value = selected;
      if (selected) writeLocalStorage(SAMPLE_PREFERENCE_PROFILE_KEY, selected);
      return list;
    })().catch(error => { profileLoad = null; profile.replaceChildren(el('option', { value: '', text: 'Profiles unavailable' })); status.textContent = `Could not load production profiles: ${error.message}`; return []; });
    return profileLoad;
  }

  async function recordFeedback(sample, action, buttonNode) {
    const profileId = profile.value;
    if (!profileId) { status.textContent = 'Choose an available production profile before rating.'; return; }
    const context = filters.scene.value || 'general';
    const identity = samplePreferenceKey({ profileId, sampleId: sample.id, context });
    const previous = preferenceState[identity];
    if (previous?.action === action) { status.textContent = `Already saved ${action} for ${sample.name} in this profile and context.`; return; }
    if (pendingPreferences.has(identity)) return;
    let payload;
    try { payload = createSampleFeedbackPayload({ profileId, sampleId: sample.id, context, action }); }
    catch (error) { status.textContent = error.message; return; }
    pendingPreferences.add(identity);
    const actions = buttonNode.closest('.sample-feedback-actions')?.querySelectorAll('button') ?? [buttonNode];
    for (const node of actions) node.disabled = true;
    buttonNode.textContent = 'Saving…';
    try {
      const session = await json('/api/session');
      const saved = await json('/api/intelligence/feedback', { method: 'POST',
        headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const state = { action, score: saved.score, savedAt: saved.createdAt ?? new Date().toISOString() };
      preferenceState = { ...preferenceState, [identity]: state };
      preferenceState = Object.fromEntries(Object.entries(preferenceState).slice(-500));
      writeLocalStorage(SAMPLE_PREFERENCE_STATE_KEY, JSON.stringify(preferenceState));
      editingPreferences.delete(identity);
      await load(current);
      status.textContent = `Saved ${action} for ${sample.name} · ${profile.options[profile.selectedIndex]?.textContent ?? profileId} · ${context}. This updates future rankings.`;
    } catch (error) {
      status.textContent = `Could not save feedback for ${sample.name}: ${error.message}`;
      inform(error);
    } finally {
      pendingPreferences.delete(identity);
      for (const node of actions) node.disabled = false;
    }
  }

  function compareAB(event) {
    const slot = comparison.next, sample = comparison[slot];
    if (!sample) return;
    player.pause(); player.src = previewSample(sample.id); player.load();
    const start = player.play();
    if (start?.catch) start.catch(error => { status.textContent = `Could not play ${sample.name}: ${error.message}`; inform(error); });
    status.textContent = `Playing ${slot}: ${sample.name}. Press A/B compare to switch to ${slot === 'A' ? 'B' : 'A'}.`;
    comparison.next = slot === 'A' ? 'B' : 'A'; renderComparison();
  }

  async function load(page) {
    const id = ++generation;
    status.textContent = 'Searching local samples…'; previous.disabled = next.disabled = true;
    try {
      let items, total, limit, indexedTotal = null;
      if (mode.value === 'intelligent') {
        const result = await searchIntelligentSamples({ q: query.value, offset: (page - 1) * 30, limit: 30,
          filters: Object.fromEntries(Object.entries(filters).map(([key, control]) => [key, control.value])),
          context: filters.scene.value || 'general', profileId: profile.value || undefined });
        ({ items, count: total } = result); indexedTotal = result.index?.indexedSamples ?? 0; limit = 30;
      } else ({ items, total, limit } = await searchSampleCatalogue({ q: query.value, page }));
      if (id !== generation) return;
      current = page;
      rows.replaceChildren(...items.map(item => {
        const isIntelligent = mode.value === 'intelligent';
        const detail = isIntelligent ? musicalMeta(item) : [item.provenance].filter(Boolean);
        const metaLine = el('small', { class: 'sample-browser-meta', text: [item.sourcePath ?? item.provenance, ...detail].filter(Boolean).join(' · ') });
        const matchReasons = resultReasons(item);
        const matchDetail = isIntelligent ? el('small', { class: 'sample-browser-reasons', text: matchReasons.length ? `Why it matched · ${matchReasons.join(' · ')}` : 'Matched by local filename and folder metadata; instrument classification is heuristic.' }) : null;
        const compatibility = item.compatibility?.score;
        const scoreBadge = isIntelligent ? el('span', { class: 'sample-match-score', text: `${Math.round(Number(item.score ?? 0) * 100)}% match`, title: compatibility == null ? 'Local metadata and acoustic score' : `Context compatibility ${Math.round(compatibility * 100)}%; ${item.compatibility.reasons?.join('; ') ?? 'metadata score'}` }) : null;
        const actions = [
          button(`Preview ${item.name}`, () => { player.pause(); player.src = previewSample(item.id); player.load(); player.play().catch(inform); }),
        ];
        if (isIntelligent) {
          actions.push(button('Set A', () => chooseSample('A', item), { 'aria-pressed': String(comparison.A?.id === item.id), 'aria-label': `Set A to ${item.name}` }));
          actions.push(button('Set B', () => chooseSample('B', item), { 'aria-pressed': String(comparison.B?.id === item.id), 'aria-label': `Set B to ${item.name}` }));
        }
        actions.push(button(`Place ${item.name}`, async e => {
          const target = e.currentTarget; target.disabled = true;
          try { await place(await importSample(item.id)); dialog.close(); } catch (error) { inform(error); status.textContent = error.message; } finally { target.disabled = false; }
        }));
        const detailNodes = [el('div', { class: 'sample-result-title' }, el('strong', { text: item.name }), ...(scoreBadge ? [scoreBadge] : [])), metaLine];
        if (isIntelligent && item.inferredInstrument?.family) detailNodes.push(el('small', { class: 'sample-browser-classification', text: `Likely ${item.inferredInstrument.family.toLowerCase()} · ${item.inferredInstrument.roles?.join(', ') || 'role unknown'}` }));
        if (matchDetail) detailNodes.push(matchDetail);
        const identity = isIntelligent && profile.value ? samplePreferenceKey({ profileId: profile.value, sampleId: item.id, context: filters.scene.value || 'general' }) : null;
        const savedFeedback = identity ? preferenceState[identity] : null;
        if (savedFeedback) detailNodes.push(el('small', { class: 'sample-feedback-saved', text: `Saved: ${savedFeedback.action} · ${filters.scene.value || 'general'} · ${new Date(savedFeedback.savedAt).toLocaleDateString()}` }));
        if (isIntelligent && (!savedFeedback || editingPreferences.has(identity))) {
          const feedbackActions = el('div', { class: 'sample-feedback-actions', 'aria-label': `Rate ${item.name} for this profile` },
            ...Object.keys(SAMPLE_FEEDBACK_SCORES).map(action => {
              const repeat = savedFeedback?.action === action;
              const control = button(repeat ? `Saved ${action}` : action[0].toUpperCase() + action.slice(1), event => void recordFeedback(item, action, event.currentTarget), {
                disabled: repeat || pendingPreferences.has(identity), 'aria-pressed': String(repeat), title: action === 'skip' ? 'Remember that this sample was skipped without treating it as a dislike' : `Record explicit “${action}” feedback for future sample rankings`,
                'aria-label': `Rate ${item.name}: ${action}` });
              return control;
            }));
          detailNodes.push(feedbackActions);
        } else if (savedFeedback) {
          detailNodes.push(button(`Change saved feedback (${savedFeedback.action})`, () => {
            editingPreferences.add(identity); void load(current);
          }, { class: 'sample-feedback-change', 'aria-label': `Change saved feedback for ${item.name}` }));
        }
        return el('article', { class: 'project-shelf-entry sample-result', 'data-sample-id': item.id },
          el('div', { class: 'sample-result-copy' }, ...detailNodes), el('div', { class: 'row-buttons sample-result-actions' }, ...actions));
      }));
      status.textContent = total ? `${(page - 1) * limit + 1}–${(page - 1) * limit + items.length}${mode.value === 'catalogue' ? ` of ${total} recordings` : ' intelligent matches'}${indexedTotal === null ? '' : ` · ${indexedTotal} indexed`}` : mode.value === 'intelligent' ? 'No indexed matches. Index the local library or try a different description.' : 'No matching recordings in samples/.';
      previous.disabled = page === 1; next.disabled = items.length < limit || (mode.value === 'catalogue' && page * limit >= total);
    } catch (error) { if (id === generation) status.textContent = error.message; }
  }

  function open() {
    if (!dialog.open) dialog.showModal();
    updateFilterVisibility();
    void loadProfiles().then(() => { if (mode.value === 'intelligent') return load(1); });
    void load(1);
  }
  return open;
}
