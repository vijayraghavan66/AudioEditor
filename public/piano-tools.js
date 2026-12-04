const pitchNames = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const scales = {
  Chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  Major: [0, 2, 4, 5, 7, 9, 11],
  'Natural minor': [0, 2, 3, 5, 7, 8, 10],
  Dorian: [0, 2, 3, 5, 7, 9, 10],
  'Major pentatonic': [0, 2, 4, 7, 9],
  'Minor pentatonic': [0, 3, 5, 7, 10],
};
const chords = {
  Major: [0, 4, 7],
  Minor: [0, 3, 7],
  Diminished: [0, 3, 6],
  Augmented: [0, 4, 8],
  'Suspended 4th': [0, 5, 7],
  'Dominant 7th': [0, 4, 7, 10],
  'Major 7th': [0, 4, 7, 11],
  'Minor 7th': [0, 3, 7, 10],
};
const drumRows = [
  ['Kick', 36], ['Snare', 38], ['Clap', 39], ['Low tom', 45],
  ['Closed hat', 42], ['Open hat', 46], ['High tom', 50], ['Crash', 49], ['Ride', 51],
];
const settingsByTrack = new Map();
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
let previewContext;

function scaleForKey(key) {
  const [, letter, accidental, mode] = /^([A-G])([#♯b♭]?)\s*(major|minor|maj|min|m)?$/i.exec(key?.trim()) ?? [];
  if (!letter) return { root: 0, scale: 'Chromatic' };
  const adjustment = accidental ? ('#♯'.includes(accidental) ? 1 : -1) : 0;
  const root = (pitchNames.indexOf(letter.toUpperCase()) + adjustment + 12) % 12;
  const scale = ['minor', 'min', 'm'].includes(mode?.toLowerCase()) ? 'Natural minor' : 'Major';
  return { root, scale };
}

async function audition(notes, track) {
  if (!notes.length) return;
  const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  if (!Context) throw new Error('Note preview requires Web Audio.');
  if (!previewContext || previewContext.state === 'closed') previewContext = new Context();
  const context = previewContext;
  if (context.state !== 'running') await context.resume();
  const zones = track.sampleMap ?? [];
  const samples = track.instrument === 'sample' ? await Promise.all(notes.map(async note => {
    const zone = zones.reduce((best, z) => !best || Math.abs(z.pitch - note.pitch) < Math.abs(best.pitch - note.pitch) ? z : best, null);
    if (!zone) throw Error('This instrument has no sample for preview');
    const response = await fetch(`/api/assets/${encodeURIComponent(zone.asset)}`);
    if (!response.ok) throw Error('Sample unavailable. Re-import the original recording.');
    return { buffer: await context.decodeAudioData(await response.arrayBuffer()), rate: 2 ** ((note.pitch - zone.pitch) / 12) };
  })) : [];
  const at = context.currentTime + .01;

  for (const [i, note] of notes.entries()) {
    const end = at + clamp(note.duration ?? .3, .08, .6);
    const gain = .18 * (note.velocity ?? .72) / notes.length;
    const sample = samples[i];
    const oscillator = sample ? context.createBufferSource() : context.createOscillator();
    const amp = context.createGain();
    if (sample) {
      oscillator.buffer = sample.buffer;
      oscillator.playbackRate.value = sample.rate;
    } else {
      oscillator.type = track.instrument ?? 'triangle';
      oscillator.frequency.value = 440 * 2 ** ((note.pitch - 69) / 12);
    }
    amp.gain.setValueAtTime(0, at);
    amp.gain.linearRampToValueAtTime(gain, at + .01);
    amp.gain.setValueAtTime(gain, end - .04);
    amp.gain.linearRampToValueAtTime(0, end);
    oscillator.connect(amp);
    amp.connect(context.destination);
    oscillator.onended = () => {
      oscillator.disconnect();
      amp.disconnect();
    };
    oscillator.start(at);
    oscillator.stop(end);
  }
}

/**
 * The returned element exposes isInScale(pitch), previewNote(noteOrPitch),
 * and refreshSelection(). Listen for piano-scale-change to repaint grid rows.
 * Selection is a Set or array of note IDs, or a single ID. After a successful
 * chord edit, setSelected receives the same shape and the originating track ID.
 */
export function pianoTools({ p, t, edit, el, btn, engine, selected, getSelected, setSelected, uid }) {
  const settings = settingsByTrack.get(t.id) ?? { grid: '4', semitones: 1, chord: 'Major', drumBar: 1, drumVelocity: .82 };
  settingsByTrack.set(t.id, settings);
  const scaleDefaults = scaleForKey(p.key);
  const notes = t.notes ?? [];
  const selection = () => getSelected ? getSelected() : selected;
  const selectedNotes = () => {
    const ids = selection();
    const selectedIds = new Set(typeof ids === 'string' ? [ids] : ids ?? []);
    return notes.filter(note => selectedIds.has(note.id));
  };
  const beat = 60 / p.bpm;
  const status = el('span', { role: 'status' });
  const controls = el('div', { class: 'piano-tools', style: 'flex-wrap:wrap' });
  const label = (text, input) => el('label', { style: 'display:inline-flex;align-items:center;gap:4px' }, text, input);
  const select = (value, choices, change) => el('select', {
    onchange: event => change(event.target.value),
  }, ...choices.map(([key, name]) => el('option', { value: key, text: name, selected: key === value })));
  const number = (value, min, max, step, change) =>
    el('input', { type: 'number', value, min, max, step, onchange: change });
  const choices = names => names.map(name => [name, name]);
  const action = (name, handler) => {
    const button = btn(name, async () => {
      status.textContent = '';
      try {
        await handler();
      } catch (error) {
        status.textContent = error.message;
      }
    });
    button.type = 'button';
    return button;
  };

  const scope = select(settings.scope ?? (selectedNotes().length ? 'selected' : 'all'),
    [['selected', 'Selected notes'], ['all', 'All notes']], value => {
      settings.scope = value;
      updateButtons();
    });
  const targets = () => scope.value === 'selected' ? selectedNotes() : notes;
  function changeNotes(label, key, valueFor) {
    const updates = new Map();
    for (const note of targets()) {
      const value = valueFor(note);
      if (note[key] !== value) updates.set(note.id, value);
    }
    if (!updates.size) return;
    return edit(label, (_project, track) => {
      for (const note of track.notes) {
        if (updates.has(note.id)) note[key] = updates.get(note.id);
      }
    });
  }

  const grid = select(settings.grid, [['1', '1/4'], ['2', '1/8'], ['3', '1/8 triplet'],
    ['4', '1/16'], ['8', '1/32']], value => { settings.grid = value; });
  const quantize = action('Quantize', () => {
    const interval = beat / Number(grid.value);
    return changeNotes('Quantize MIDI', 'start', note => Math.round(note.start / interval) * interval);
  });
  const semitones = number(settings.semitones, -127, 127, 1, event => {
    if (event.target.validity.valid && Number.isFinite(event.target.valueAsNumber)) {
      settings.semitones = event.target.valueAsNumber;
    }
  });
  const transpose = action('Transpose', () => {
    if (!semitones.reportValidity() || !Number.isFinite(semitones.valueAsNumber)) return;
    const delta = semitones.valueAsNumber;
    return changeNotes('Transpose MIDI', 'pitch', note => clamp(note.pitch + delta, 0, 127));
  });
  const velocity = number(selectedNotes()[0]?.velocity ?? .72, 0, 1, 'any');
  const setVelocity = action('Set velocity', () => {
    if (!velocity.reportValidity() || !Number.isFinite(velocity.valueAsNumber)) return;
    return changeNotes('Set MIDI velocity', 'velocity', () => velocity.valueAsNumber);
  });

  const chordRoot = number(selectedNotes()[0]?.pitch ?? 60 + scaleDefaults.root, 0, 127, 1);
  const chord = select(settings.chord, choices(Object.keys(chords)), value => { settings.chord = value; });
  const insertChord = action('Insert chord at playhead', async () => {
    if (!chordRoot.reportValidity() || !Number.isFinite(chordRoot.valueAsNumber)) return;
    const pitches = chords[chord.value].map(interval => chordRoot.valueAsNumber + interval);
    if (pitches.at(-1) > 127) {
      status.textContent = 'Choose a lower chord root to fit the MIDI pitch range.';
      return;
    }
    const currentSelection = selection();
    const start = Math.max(0, engine?.time ?? 0);
    const inserted = pitches.map(pitch => ({ id: uid(), pitch, start, duration: beat, velocity: .72 }));
    const saved = await edit('Insert MIDI chord', (_project, track) => track.notes.push(...inserted));
    if (saved === false) return;
    const ids = inserted.map(note => note.id);
    const nextSelection = Array.isArray(currentSelection) ? ids
      : typeof currentSelection === 'string' ? ids[0] : new Set(ids);
    setSelected?.(nextSelection, t.id);
  });

  const scaleChanged = () => controls.dispatchEvent(new CustomEvent('piano-scale-change', { bubbles: true }));
  const root = select(String(settings.root ?? scaleDefaults.root),
    pitchNames.map((name, index) => [String(index), name]), value => {
      settings.root = Number(value);
      scaleChanged();
    });
  const scale = select(settings.scale ?? scaleDefaults.scale, choices(Object.keys(scales)), value => {
    settings.scale = value;
    scaleChanged();
  });
  const preview = action('Preview selected notes', () => {
    const pitchVoices = new Map(selectedNotes().map(note => [note.pitch, note]));
    return audition([...pitchVoices.values()], t);
  });
  controls.isInScale = pitch => scales[scale.value].includes(((pitch - Number(root.value)) % 12 + 12) % 12);
  controls.previewNote = async noteOrPitch => {
    const note = typeof noteOrPitch === 'number' ? { pitch: noteOrPitch } : noteOrPitch;
    if (!Number.isInteger(note?.pitch) || note.pitch < 0 || note.pitch > 127) return;
    try {
      await audition([note], t);
    } catch (error) {
      status.textContent = error.message;
    }
  };
  function updateButtons() {
    const empty = !targets().length;
    quantize.disabled = empty;
    transpose.disabled = empty;
    setVelocity.disabled = empty;
    preview.disabled = !selectedNotes().length;
  }
  controls.refreshSelection = () => {
    const first = selectedNotes()[0];
    if (settings.scope === undefined) scope.value = first ? 'selected' : 'all';
    velocity.value = first?.velocity ?? .72;
    chordRoot.value = first?.pitch ?? 60 + scaleDefaults.root;
    updateButtons();
  };
  updateButtons();
  const modeButton = btn('Drum sequencer', () => {
    settings.drumMode = true;
    showDrums();
  });
  modeButton.type = 'button';
  function showPianoTools() {
    settings.drumMode = false;
    controls.className = 'piano-tools';
    controls.replaceChildren(modeButton, label('Edit scope', scope), label('Grid', grid), quantize,
      label('Semitones', semitones), transpose, label('Velocity', velocity), setVelocity,
      label('Chord root (MIDI)', chordRoot), label('Chord', chord), insertChord,
      label('Scale root', root), label('Scale', scale), preview, status);
  }
  function showDrums() {
    settings.drumMode = true;
    controls.className = 'piano-tools drum-sequencer';
    const bar = number(settings.drumBar, 1, 16, 1, event => {
      if (event.target.validity.valid && Number.isFinite(event.target.valueAsNumber)) {
        settings.drumBar = Math.round(event.target.valueAsNumber);
        event.target.value = settings.drumBar;
        showDrums();
      }
    });
    bar.setAttribute('aria-label', 'Drum pattern bar');
    const hitVelocity = number(settings.drumVelocity, .05, 1, .01, event => {
      if (event.target.validity.valid && Number.isFinite(event.target.valueAsNumber)) {
        settings.drumVelocity = event.target.valueAsNumber;
      }
    });
    hitVelocity.setAttribute('aria-label', 'New drum hit velocity');
    const back = btn('Piano tools', showPianoTools);
    back.type = 'button';
    const title = el('strong', { text: `${t.name} · Drum steps` });
    const grid = el('div', { class: 'drum-step-grid', role: 'grid', 'aria-label': 'One-bar drum step sequencer',
      style: 'display:grid;grid-template-columns:72px repeat(16,minmax(25px,1fr));gap:3px;align-items:center;min-width:720px' });
    grid.append(el('span', { role: 'columnheader', text: 'Sound' }));
    for (let step = 0; step < 16; step++) grid.append(el('span', {
      role: 'columnheader', text: step % 4 === 0 ? String(step / 4 + 1) : '·',
      style: `text-align:center;color:${step % 4 === 0 ? 'var(--text)' : 'var(--muted)'}`,
    }));
    const stepDuration = beat / 4;
    const startOf = step => ((settings.drumBar - 1) * 4 + step / 4) * beat;
    for (const [name, pitch] of drumRows) {
      grid.append(el('span', { role: 'rowheader', text: name, style: 'white-space:nowrap' }));
      for (let step = 0; step < 16; step++) {
        const start = startOf(step);
        const hit = notes.some(note => note.pitch === pitch && Math.abs(note.start - start) < .0001);
        const cell = btn('', async () => {
          const existing = notes.find(note => note.pitch === pitch && Math.abs(note.start - start) < .0001);
          await edit(existing ? 'Remove drum step' : 'Add drum step', (_project, track) => {
            if (existing) track.notes = track.notes.filter(note => note.id !== existing.id);
            else track.notes.push({ id: uid(), pitch, start, duration: stepDuration * .9, velocity: settings.drumVelocity });
          });
        }, hit);
        cell.className = 'drum-step';
        cell.setAttribute('role', 'gridcell');
        cell.setAttribute('aria-label', `${name} step ${step + 1}`);
        cell.title = `${name} · step ${step + 1} · MIDI ${pitch}`;
        cell.style.cssText = `height:25px;padding:0;${step % 4 === 0 ? 'margin-left:3px;' : ''}`;
        grid.append(cell);
      }
    }
    const clearBar = btn('Clear bar', () => edit('Clear drum bar', (_project, track) => {
      track.notes = track.notes.filter(note => !drumRows.some(([, pitch]) => pitch === note.pitch) ||
        !Array.from({ length: 16 }, (_, step) => startOf(step)).some(start => Math.abs(note.start - start) < .0001));
    }));
    clearBar.type = 'button';
    controls.replaceChildren(back, title, label('Bar', bar), label('Hit velocity', hitVelocity), clearBar, grid, status);
  }
  if (settings.drumMode) showDrums();
  else showPianoTools();
  return controls;
}
