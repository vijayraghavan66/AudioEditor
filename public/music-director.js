import { renderPlanPreview } from './music-preview.js';

const profilesFallback = [
  { id: 'cinematic-reveal', name: 'Cinematic reveal' },
  { id: 'intimate-drama', name: 'Intimate drama' },
  { id: 'suspense-build', name: 'Suspense build' },
  { id: 'action-pulse', name: 'Action pulse' },
];

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const supportedRagas = [
  { id: 'bhupali', system: 'hindustani', aliases: ['bhupali', 'bhoopali'] },
  { id: 'yaman', system: 'hindustani', aliases: ['yaman'] },
  { id: 'kafi', system: 'hindustani', aliases: ['kafi'] },
  { id: 'bhairavi', system: 'hindustani', aliases: ['bhairavi'] },
  { id: 'mohanam', system: 'carnatic', aliases: ['mohanam'] },
];
const supportedTalas = [
  { id: 'teentaal', system: 'hindustani', aliases: ['teentaal', 'tintal'] },
  { id: 'keherva', system: 'hindustani', aliases: ['keherva', 'keherwa'] },
  { id: 'dadra', system: 'hindustani', aliases: ['dadra'] },
  { id: 'rupak', system: 'hindustani', aliases: ['rupak'] },
  { id: 'adi', system: 'carnatic', aliases: ['adi'] },
  { id: 'misra_chapu', system: 'carnatic', aliases: ['misra chapu', 'misra_chapu'] },
];

function explicitOption(text, prefixes, options) {
  for (const option of options) for (const alias of option.aliases) {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const expression = new RegExp(`\\b(?:${prefixes})\\s*[:=-]?\\s*${escaped}(?=\\b|$)`, 'i');
    if (expression.test(text)) return option;
  }
  return null;
}

/** Resolve only explicit names from the bundled Indian-music starter vocabulary. */
export function parseIndianMusicContext(prompt) {
  const text = String(prompt ?? '');
  const raga = explicitOption(text, 'raga|raag', supportedRagas);
  const tala = explicitOption(text, 'tala|taal', supportedTalas);
  if (!raga || !tala || raga.system !== tala.system) return null;
  const explicitSystem = text.match(/\b(hindustani|carnatic)\b/i)?.[1]?.toLowerCase();
  if (explicitSystem && explicitSystem !== raga.system) return null;
  const rawTonic = text.match(/\btonic\s*(?:is\s+|at\s+|[:=]\s*)?([A-G](?:#|b|♯|♭)?)(?=$|[^A-Za-z#♯♭])/i)?.[1];
  const tonic = rawTonic?.replace('♯', '#').replace('♭', 'b').replace(/^./, letter => letter.toUpperCase());
  return { system: explicitSystem ?? raga.system, raga: raga.id, tala: tala.id, ...(tonic ? { tonic } : {}) };
}

export function sceneFromPrompt(prompt, project) {
  const duration = Number(prompt.match(/\b(\d+(?:\.\d+)?)\s*(?:s|sec|seconds?)\b/i)?.[1]);
  const bpm = Number(prompt.match(/\b(\d{2,3})\s*bpm\b/i)?.[1]);
  const key = prompt.match(/\b([A-G](?:#|b)?\s*(?:major|minor))\b/i)?.[1];
  return {
    title: prompt.trim().replace(/\s+/g, ' ').slice(0, 72) || 'Untitled cue',
    description: prompt.trim().slice(0, 1200),
    duration: clamp(Number.isFinite(duration) ? duration : Math.max(8, project?.duration ?? 8), 1, 600),
    bpm: clamp(Number.isFinite(bpm) ? bpm : project?.bpm ?? 96, 40, 240),
    key: key ?? project?.key ?? 'D minor',
    scale: /phrygian/i.test(prompt) ? 'phrygian' : undefined,
    indianMusic: parseIndianMusicContext(prompt) ?? undefined,
    tensionPoints: /reveal|impact|hit|drop/i.test(prompt) ? [0.76, 0.88] : [0.55, 0.82],
  };
}

export function describeProposalOperation(operation, trackNames = new Map()) {
  const seconds = value => `${(Number(value) || 0).toFixed(2)} s`;
  const pitchName = pitch => Number.isInteger(pitch) && pitch >= 0 && pitch <= 127
    ? `${['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'][pitch % 12]}${Math.floor(pitch / 12) - 1} · MIDI ${pitch}`
    : 'unknown pitch';
  switch (operation?.op) {
    case 'set_session':
      return { title: 'Set session', detail: [operation.bpm && `${operation.bpm} BPM`, operation.key, operation.duration && `${operation.duration} s`].filter(Boolean).join(' · ') };
    case 'add_track':
      return { title: `Add ${operation.kind === 'midi' ? 'MIDI ' : ''}track: ${operation.name || 'Untitled'}`, detail: operation.instrument ? `Instrument: ${operation.instrument}` : '' };
    case 'add_note':
      return { title: `Add ${pitchName(operation.pitch)} note`, detail: `${trackNames.get(operation.track) ?? 'Track'} · ${seconds(operation.start)} · ${seconds(operation.duration)} · velocity ${Math.round((Number(operation.velocity) || 0) * 100)}%` };
    case 'add_cue':
      return { title: `Add cue: ${operation.name || 'Untitled'}`, detail: `At ${seconds(operation.time)}` };
    default:
      return { title: `Edit · ${(operation?.op ?? 'unknown').replaceAll('_', ' ')}`, detail: Object.entries(operation ?? {}).filter(([key]) => !['op', 'id'].includes(key)).map(([key, value]) => `${key}: ${typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value)}`).join(' · ') };
  }
}

function auth(token) {
  return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
}

export function mountMusicDirector({ el, api, token, revision, project, inform }) {
  const root = el('section', { class: 'music-director', 'aria-labelledby': 'director-title' });
  const transcript = el('div', { class: 'director-transcript', role: 'log', 'aria-live': 'polite', 'aria-relevant': 'additions text' });
  const status = el('p', { class: 'director-status', role: 'status', text: 'Supervised Music Director · generated changes stay proposals until you approve them.' });
  const profile = el('select', { 'aria-label': 'Production profile' });
  const provider = el('select', { 'aria-label': 'Composition provider' },
    el('option', { value: 'deterministic-cpu', text: 'Deterministic CPU' }));
  const seed = el('input', { type: 'number', min: 1, max: 2147483647, value: 17, 'aria-label': 'Deterministic variation seed' });
  const prompt = el('textarea', { rows: 3, maxlength: 1200, placeholder: 'Describe the cue, scene, energy, and what should change…', 'aria-label': 'Ask the Music Director' });
  const send = el('button', { type: 'submit', class: 'director-send', text: 'Draft A/B ideas' });
  const form = el('form', { class: 'director-composer' }, prompt,
    el('div', { class: 'director-composer-foot' }, provider, profile, el('label', { class: 'director-seed' }, 'Seed', seed), send));
  let currentProject = project();
  let currentRevision = revision();
  let busy = false;
  let variants = [];
  let selected = 0;
  let profileItems = profilesFallback;
  let pollRun = 0;
  let previewContext;
  let previewSource;
  let previewGeneration = 0;
  let nextCompare = 0;
  let playingVariant = -1;
  let playingButton;

  function addMessage(role, message) {
    const bubble = el('article', { class: `director-message ${role}` });
    bubble.append(el('strong', { text: role === 'human' ? 'You' : 'Music Director' }), el('p', { text: message }));
    transcript.append(bubble);
    transcript.scrollTop = transcript.scrollHeight;
    return bubble;
  }

  function updateProfiles(items) {
    if (!Array.isArray(items) || !items.length) return;
    profileItems = items;
    const keep = profile.value;
    profile.replaceChildren(...items.map(item => el('option', { value: item.id, text: item.name ?? item.id })));
    if (items.some(item => item.id === keep)) profile.value = keep;
    else if (items.some(item => item.id === 'cinematic-reveal')) profile.value = 'cinematic-reveal';
  }

  function drawOperations(parent, operations, plan) {
    const list = el('ol', { class: 'director-operations', 'aria-label': 'Proposed timeline edits' });
    const trackNames = new Map((plan?.tracks ?? []).map(track => [track.id, track.name]));
    for (const operation of operations.slice(0, 24)) {
      const description = describeProposalOperation(operation, trackNames);
      list.append(el('li', {}, el('strong', { text: description.title }), ...(description.detail ? [el('span', { text: description.detail })] : [])));
    }
    if (operations.length > 24) list.append(el('li', { class: 'director-more', text: `+ ${operations.length - 24} more operations` }));
    parent.append(list);
  }

  const activeTaskStatuses = new Set(['queued', 'running', 'retry_wait']);
  const recoverableTaskStatuses = new Set([...activeTaskStatuses, 'review', 'failed', 'interrupted']);
  const savedTaskIdsKey = 'cinescore.musicDirector.taskIds';

  function variantFromTask(task, seedValue = task.request?.seed) {
    return {
      seed: seedValue ?? task.proposal?.plan?.seed ?? 1,
      taskId: task.id,
      idempotencyKey: task.idempotencyKey,
      provider: task.provider,
      status: task.status,
      progress: task.progress ?? {},
      baseRevision: task.baseRevision,
      appliedRevision: task.appliedRevision,
      error: task.error,
      brief: task.request?.brief,
      plan: task.proposal?.plan ?? null,
      operations: task.proposal?.operations ?? [],
    };
  }

  function saveTaskIds(ids) {
    if (ids.length) localStorage.setItem(savedTaskIdsKey, JSON.stringify(ids));
    else localStorage.removeItem(savedTaskIdsKey);
  }

  function taskIds() { return variants.map(variant => variant.taskId).filter(Boolean); }

  async function watchTasks(ids) {
    const run = ++pollRun;
    while (run === pollRun && ids.length) {
      await new Promise(resolve => setTimeout(resolve, 500));
      if (run !== pollRun) break;
      let tasks;
      try { tasks = await Promise.all(ids.map(id => api(`ai/tasks/${id}`))); }
      catch (error) { status.textContent = `Task updates are temporarily unavailable. Retrying automatically… (${error.message})`; continue; }
      if (run !== pollRun) break;
      variants = tasks.map(task => variantFromTask(task));
      renderVariants();
      const active = tasks.some(task => activeTaskStatuses.has(task.status));
      if (!active) {
        saveTaskIds(tasks.filter(task => recoverableTaskStatuses.has(task.status)).map(task => task.id));
        status.textContent = tasks.some(task => task.status === 'review')
          ? `Proposal ready for review · based on revision ${tasks.find(task => task.status === 'review')?.baseRevision}`
          : 'AI task finished without changing the project.';
        break;
      }
      const label = tasks.map((task, index) => `Variation ${index ? 'B' : 'A'}: ${task.status.replace('_', ' ')}`).join(' · ');
      status.textContent = `${label} · saved tasks resume after reload`;
    }
  }

  async function cancelTask(variant, button) {
    if (!variant?.taskId) return;
    button.disabled = true;
    try {
      const task = await api(`ai/tasks/${variant.taskId}/cancel`, { method: 'POST', headers: auth(token()), body: '{}' });
      variants = variants.map(item => item.taskId === task.id ? variantFromTask(task) : item);
      renderVariants();
      status.textContent = `Variation ${variant.seed} task ${task.status}.`;
    } catch (error) { inform(error); } finally { button.disabled = false; }
  }

  async function approveVariant(index, button) {
    const variant = variants[index];
    if (!variant?.taskId || variant.status !== 'review' || variant.baseRevision !== revision()) return;
    button.disabled = true;
    try {
      const task = await api(`ai/tasks/${variant.taskId}/approve`, {
        method: 'POST', headers: auth(token()),
        body: JSON.stringify({ approved: true, revision: variant.baseRevision }),
      });
      variants[index] = variantFromTask(task);
      saveTaskIds(variants.filter(item => recoverableTaskStatuses.has(item.status)).map(item => item.taskId));
      renderVariants();
      status.textContent = `Variation ${index ? 'B' : 'A'} approved and applied at revision ${task.appliedRevision}.`;
    } catch (error) {
      inform(error);
      status.textContent = error.message ?? 'Approval failed. The project was not changed.';
    } finally { button.disabled = false; }
  }

  async function retryTask(variant, button) {
    if (!variant?.taskId) return;
    button.disabled = true;
    try {
      const task = await api(`ai/tasks/${variant.taskId}/retry`, { method: 'POST', headers: auth(token()), body: '{}' });
      variants = variants.map(item => item.taskId === task.id ? variantFromTask(task) : item);
      saveTaskIds(taskIds());
      void watchTasks(taskIds());
      renderVariants();
      status.textContent = 'Retry queued · the project remains unchanged until approval.';
    } catch (error) { inform(error); } finally { button.disabled = false; }
  }

  function stopPreview() {
    previewGeneration++;
    const source = previewSource;
    previewSource = null;
    if (playingButton?.isConnected) playingButton.textContent = playingButton.classList.contains('director-compare-button')
      ? `A/B · Play ${nextCompare ? 'B' : 'A'}` : `▶ Listen ${playingVariant ? 'B' : 'A'}`;
    playingButton = null;
    playingVariant = -1;
    if (source) {
      source.onended = null;
      try { source.stop(); } catch {}
      source.disconnect();
    }
  }

  async function playVariant(index, button) {
    const variant = variants[index];
    if (!variant) return;
    if (playingVariant === index && previewSource) {
      stopPreview();
      status.textContent = 'Audition stopped · the saved project was not changed.';
      return;
    }
    stopPreview();
    const generation = previewGeneration;
    const AudioContextClass = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!AudioContextClass) {
      status.textContent = 'This browser does not provide Web Audio preview.';
      return;
    }
    button.disabled = true;
    const letter = index ? 'B' : 'A';
    const isCompareButton = button.classList.contains('director-compare-button');
    button.textContent = `Rendering ${letter}…`;
    status.textContent = `Rendering variation ${letter} locally from its MIDI tracks…`;
    try {
      previewContext ??= new AudioContextClass();
      await previewContext.resume();
      const { buffer, truncated } = await renderPlanPreview(variant.plan, { maxDuration: 30 });
      if (generation !== previewGeneration) return;
      const source = previewContext.createBufferSource();
      source.buffer = buffer;
      source.connect(previewContext.destination);
      source.onended = () => {
        if (previewSource !== source) return;
        previewSource = null;
        playingVariant = -1;
        button.textContent = isCompareButton ? `A/B · Play ${nextCompare ? 'B' : 'A'}` : `▶ Listen ${letter}`;
        playingButton = null;
        status.textContent = `Variation ${letter} preview finished · saved project unchanged.`;
      };
      previewSource = source;
      playingVariant = index;
      playingButton = button;
      source.start();
      button.textContent = `■ Stop ${letter}`;
      status.textContent = `Playing local synth preview ${letter}${truncated ? ' · first 30 seconds' : ''} · saved project unchanged.`;
    } catch (error) {
      if (generation === previewGeneration) {
        status.textContent = `Could not render the local preview: ${error.message ?? error}`;
      }
    } finally {
      button.disabled = false;
    }
  }

  function makeVisualPreview(variant, index) {
    const letter = index ? 'B' : 'A';
    const notes = (variant.plan.tracks ?? []).flatMap(track => track.notes ?? []);
    const pitchMin = notes.length ? Math.min(...notes.map(note => note.pitch)) : 48;
    const pitchMax = notes.length ? Math.max(...notes.map(note => note.pitch)) : 60;
    const pitchRange = Math.max(12, pitchMax - pitchMin + 1);
    const duration = Number(variant.plan.brief?.duration) || 1;
    const piano = el('div', { class: 'director-piano-preview', 'aria-label': `Variation ${letter} MIDI piano roll, ${duration} seconds` });
    piano.append(el('div', { class: 'director-preview-scale' }, el('span', { text: '0 s' }),
      el('span', { text: `${(duration / 2).toFixed(1)} s` }), el('span', { text: `${duration} s` })),
    el('div', { class: 'director-piano-axis', text: `Pitch range · MIDI ${pitchMax}–${pitchMin}` }));
    (variant.plan.tracks ?? []).slice(0, 8).forEach((track, trackIndex) => {
      const lane = el('div', { class: 'director-note-lane', 'aria-label': `${track.name ?? `Track ${trackIndex + 1}`} notes` });
      const label = el('span', { class: 'director-note-lane-label', text: track.name ?? `Track ${trackIndex + 1}` });
      const body = el('div', { class: 'director-note-lane-body', role: 'img', 'aria-label': `${track.notes?.length ?? 0} notes across ${duration} seconds` });
      const sourceNotes = track.notes ?? [];
      const stride = Math.max(1, Math.ceil(sourceNotes.length / 72));
      sourceNotes.filter((_, noteIndex) => noteIndex % stride === 0).forEach(note => {
        const start = clamp(Number(note.start) || 0, 0, duration);
        const length = clamp(Number(note.duration) || .05, 0.015, duration - start || .015);
        const noteBar = el('span', { class: `director-note-bar role-${track.role ?? 'other'}`, title: `MIDI ${note.pitch} · ${start.toFixed(2)}s · ${length.toFixed(2)}s` });
        noteBar.style.left = `${start / duration * 100}%`;
        noteBar.style.width = `${Math.max(.35, length / duration * 100)}%`;
        noteBar.style.bottom = `${clamp((Number(note.pitch) - pitchMin) / pitchRange * 82, 4, 82)}%`;
        body.append(noteBar);
      });
      lane.append(label, body);
      piano.append(lane);
    });
    const context = variant.plan.musicContext;
    const contextLine = context ? el('p', { class: 'director-indian-context', text: `${context.system} · ${context.raga?.name ?? context.raga?.id ?? 'Raga'} · ${context.tala?.name ?? context.tala?.id ?? 'Tala'} · tonic ${context.tonic ?? '—'}` }) : null;
    const listen = el('button', { type: 'button', class: 'director-listen', text: `▶ Listen ${letter}`, onclick: () => playVariant(index, listen) });
    const card = el('article', { class: `director-visual-card${index === selected ? ' selected' : ''}`, 'aria-label': `Variation ${letter} visual preview` });
    card.append(el('div', { class: 'director-visual-card-head' },
      el('div', {}, el('strong', { text: `Variation ${letter}` }), el('small', { text: `${variant.plan.brief?.bpm ?? '—'} BPM · ${duration}s · ${notes.length} notes` })), listen),
    piano);
    if (contextLine) card.append(contextLine);
    return card;
  }

  function renderVariants() {
    const prior = root.querySelector('.director-review');
    prior?.remove();
    if (!variants.length) return;
    const review = el('section', { class: 'director-review', 'aria-label': 'Plan review' });
    const tabs = el('div', { class: 'director-variant-tabs', role: 'tablist', 'aria-label': 'Compare composition variations' });
    variants.forEach((variant, index) => tabs.append(el('button', {
      type: 'button', role: 'tab', 'aria-selected': String(index === selected),
      class: index === selected ? 'active' : '', text: `Variation ${index ? 'B' : 'A'}`,
      onclick: () => { selected = index; renderVariants(); },
    })));
    const variant = variants[selected];
    const readyVariants = variants.map((item, index) => ({ item, index })).filter(({ item }) => item.plan);
    const previewCards = el('div', { class: 'director-visual-compare', 'aria-label': 'Visual A/B MIDI comparison' }, ...readyVariants.map(({ item, index }) => makeVisualPreview(item, index)));
    const previewHint = el('small', { class: 'director-hint', text: 'Local synth audition uses the plan MIDI only. Retrieved sample suggestions are not included in this preview.' });
    const compare = el('button', { type: 'button', class: 'director-compare-button', text: `A/B · Play ${nextCompare ? 'B' : 'A'}`, onclick: async () => {
      if (previewSource) { stopPreview(); status.textContent = 'Audition stopped · the saved project was not changed.'; return; }
      const index = nextCompare;
      nextCompare = index ? 0 : 1;
      await playVariant(index, compare);
    }, disabled: readyVariants.length < 2 });
    let summary;
    let operations;
    let action;
    if (variant.plan) {
      summary = el('div', { class: 'director-plan-summary' },
        el('div', {}, el('span', { class: 'eyebrow', text: `VARIATION ${selected ? 'B' : 'A'} · SEED ${variant.seed}` }),
          el('h3', { text: variant.plan.brief?.title ?? 'Composition draft' }),
          el('p', { text: `${variant.plan.brief?.bpm ?? '—'} BPM · ${variant.plan.brief?.key ?? '—'} · ${variant.plan.tracks?.length ?? 0} tracks · ${variant.plan.brief?.duration ?? '—'} sec` }),
          ...(variant.plan.musicContext ? [el('p', { class: 'director-indian-context', text: `${variant.plan.musicContext.system} · ${variant.plan.musicContext.raga?.name ?? variant.plan.musicContext.raga?.id} · ${variant.plan.musicContext.tala?.name ?? variant.plan.musicContext.tala?.id} · tonic ${variant.plan.musicContext.tonic}` })] : [])),
        el('span', { class: 'revision-pill', text: `Based on r${variant.baseRevision}` }));
      operations = el('details', { class: 'director-change-list' },
        el('summary', { text: `Inspect ${variant.operations.length} proposed timeline edits` }));
      drawOperations(operations, variant.operations, variant.plan);
    } else {
      summary = el('div', { class: 'director-plan-summary director-task-progress' },
        el('div', {}, el('span', { class: 'eyebrow', text: `VARIATION ${selected ? 'B' : 'A'} · ${variant.provider ?? 'deterministic-cpu'}` }),
          el('h3', { text: variant.brief?.title ?? variant.brief?.description?.slice(0, 72) ?? 'Composition task' }),
          el('p', { text: `${variant.status ?? 'queued'}${variant.progress?.phase ? ` · ${variant.progress.phase}` : ''} · started from revision ${variant.baseRevision ?? currentRevision}` }),
          ...(variant.error ? [el('p', { class: 'director-task-error', text: variant.error })] : [])),
        el('span', { class: `revision-pill task-${variant.status ?? 'queued'}`, text: (variant.status ?? 'queued').replace('_', ' ') }));
    }

    if (variant.status === 'review' && variant.baseRevision === revision()) {
      action = el('button', { type: 'button', class: 'director-apply', text: `Approve and apply variation ${selected ? 'B' : 'A'}`, onclick: () => approveVariant(selected, action) });
    } else if (activeTaskStatuses.has(variant.status)) {
      action = el('button', { type: 'button', class: 'director-cancel', text: `Cancel variation ${selected ? 'B' : 'A'}`, onclick: () => cancelTask(variant, action) });
    } else if (['failed', 'interrupted'].includes(variant.status)) {
      action = el('button', { type: 'button', class: 'director-retry', text: `Retry variation ${selected ? 'B' : 'A'}`, onclick: () => retryTask(variant, action) });
    } else {
      action = el('span', { class: 'director-task-complete', text: variant.status === 'applied' ? `Applied at r${variant.appliedRevision}` : variant.status ?? 'Complete' });
    }
    const note = el('small', { class: 'director-hint', text: variant.status === 'review' && variant.baseRevision !== revision()
      ? `This proposal is stale because the project advanced to r${revision()}. Request a fresh proposal before approval.`
      : 'Approval is sent to the supervised task endpoint. Only an accepted approval commits one revision; the timeline then updates live.' });
    if (readyVariants.length) review.append(tabs, previewCards, previewHint, compare);
    else review.append(tabs);
    review.append(summary);
    if (operations) review.append(operations);
    review.append(el('div', { class: 'director-review-actions' }, action), note);
    root.insertBefore(review, form);
  }

  async function refreshProviderOptions() {
    try {
      const info = await api('ai/provider');
      const engines = Array.isArray(info.engines) ? info.engines : [
        { id: 'deterministic-cpu', name: 'Deterministic CPU', configured: true },
        { id: 'zcode-ai', name: 'zcode-ai', configured: info.zcodeAi?.configured === true },
      ];
      const options = engines.filter(engine => engine.configured === true)
        .map(engine => el('option', { value: engine.id, text: engine.id === 'deterministic-cpu' ? engine.name : `${engine.name} · supervised` }));
      if (!options.length) options.push(el('option', { value: 'deterministic-cpu', text: 'Deterministic CPU' }));
      provider.replaceChildren(...options);
      provider.value = 'deterministic-cpu';
      if (info.zcodeAi?.message) status.textContent = `Provider: ${info.zcodeAi.message}`;
    } catch {
      provider.replaceChildren(el('option', { value: 'deterministic-cpu', text: 'Deterministic CPU' }));
    }
  }

  async function restoreTasks() {
    let ids = [];
    try {
      ids = JSON.parse(localStorage.getItem(savedTaskIdsKey) ?? '[]')
        .filter(id => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)).slice(0, 2);
    } catch { localStorage.removeItem(savedTaskIdsKey); }
    if (!ids.length) return;
    try {
      const tasks = await Promise.all(ids.map(id => api(`ai/tasks/${id}`)));
      variants = tasks.map(task => variantFromTask(task));
      selected = 0;
      renderVariants();
      status.textContent = tasks.some(task => activeTaskStatuses.has(task.status))
        ? 'Resuming saved Music Director tasks…' : 'Restored the latest saved Music Director proposals.';
      if (tasks.some(task => activeTaskStatuses.has(task.status))) void watchTasks(ids);
    } catch {
      saveTaskIds([]);
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const request = prompt.value.trim();
    if (!request || busy) return;
    addMessage('human', request);
    prompt.value = '';
    busy = true;
    send.disabled = true;
    status.textContent = 'Queueing supervised composition tasks…';
    const assistant = addMessage('assistant', 'Submitting two supervised requests. They will return as proposals; the arrangement stays unchanged until you approve one.');
    try {
      currentProject = project();
      currentRevision = revision();
      const plannedFromRevision = currentRevision;
      const brief = sceneFromPrompt(request, currentProject);
      const firstSeed = clamp(Math.floor(Number(seed.value) || 17), 1, 2147483647);
      const profileId = profile.value || 'cinematic-reveal';
      const providerId = provider.value || 'deterministic-cpu';
      const groupId = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const created = await Promise.allSettled([firstSeed, Math.min(2147483647, firstSeed + 1)].map(async (variationSeed, index) => {
        return api('ai/tasks', { method: 'POST', headers: auth(token()), body: JSON.stringify({
          provider: providerId, brief, profileId, seed: variationSeed, idempotencyKey: `music-director:${groupId}:${index ? 'B' : 'A'}`,
        }) });
      }));
      const failed = created.find(result => result.status === 'rejected');
      if (failed) {
        const accepted = created.filter(result => result.status === 'fulfilled').map(result => result.value);
        await Promise.allSettled(accepted.map(task => api(`ai/tasks/${task.id}/cancel`, { method: 'POST', headers: auth(token()), body: '{}' })));
        throw failed.reason;
      }
      if (revision() !== plannedFromRevision) {
        await Promise.allSettled(created.map(result => api(`ai/tasks/${result.value.id}/cancel`, { method: 'POST', headers: auth(token()), body: '{}' })));
        throw new Error('The project changed while I was creating the tasks. Please submit the brief again against the latest revision.');
      }
      stopPreview();
      variants = created.map(result => variantFromTask(result.value));
      selected = 0;
      nextCompare = 0;
      saveTaskIds(taskIds());
      assistant.replaceChildren(el('strong', { text: 'Music Director' }), el('p', { text: `Created two supervised task records for “${brief.title}”. Both variants are attached to revision ${plannedFromRevision}; no timeline edits have been applied.` }));
      renderVariants();
      status.textContent = `Tasks queued · ${providerId} · based on revision ${plannedFromRevision}`;
      void watchTasks(taskIds());
    } catch (error) {
      assistant.replaceChildren(el('strong', { text: 'Music Director' }), el('p', { text: `Could not complete the draft: ${error.message ?? error}` }));
      status.textContent = 'Task creation failed · existing project was not changed';
    } finally {
      busy = false;
      send.disabled = false;
    }
  });

  root.append(el('header', { class: 'director-heading' },
    el('div', {}, el('span', { class: 'eyebrow', text: 'CINESCORE · CREATIVE ASSISTANT' }),
      el('h2', { id: 'director-title', text: 'Music Director' }),
      el('p', { text: 'Describe a moment. Review both directions before anything touches your score.' })),
    el('span', { class: 'director-live', text: 'REVIEW-GATED' })),
  status, transcript, form);
  updateProfiles(profileItems);
  api('intelligence/profiles').then(updateProfiles).catch(() => {});
  void refreshProviderOptions();
  void restoreTasks();
  addMessage('assistant', 'I can shape an editable cue from your scene brief. Try “dark reveal, 96 BPM, D minor, 12 seconds” and I’ll prepare two variations.');
  return {
    element: root,
    updateProject(nextProject, nextRevision) {
      if (!nextProject || !Number.isSafeInteger(nextRevision)) return;
      const changed = nextRevision !== currentRevision;
      currentProject = nextProject;
      currentRevision = nextRevision;
      if (changed && variants.length) {
        stopPreview();
        status.textContent = `Project changed to revision ${nextRevision} · draft again against the latest timeline.`;
        renderVariants();
      }
    },
  };
}
