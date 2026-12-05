import { createHash } from 'node:crypto';

// A small, inspectable starter vocabulary for raga-aware planning. It is not a
// substitute for a teacher, performer, or a full treatment of gamaka/raag rules.
const raga = (id, name, system, arohana, avarohana, notes, pakad, provenance) => Object.freeze({
  id, name, system, arohana: Object.freeze(arohana), avarohana: Object.freeze(avarohana),
  notes: Object.freeze(notes.map(([swara, semitone]) => Object.freeze({ swara, semitone }))),
  pakad: Object.freeze(pakad), provenance, confidence: 0.62,
  limitations: Object.freeze(['equal-temperament semitone mapping', 'does not model gamaka or microtonal intonation', 'phrase guidance is a compact reference, not a performance rule set']),
});

export const INDIAN_RAGAS = Object.freeze({
  bhupali: raga('bhupali', 'Bhoopali / Bhupali', 'hindustani', ['Sa', 'Re', 'Ga', 'Pa', 'Dha', "Sa'"], ["Sa'", 'Dha', 'Pa', 'Ga', 'Re', 'Sa'], [['Sa', 0], ['Re', 2], ['Ga', 4], ['Pa', 7], ['Dha', 9]], ['Ga', 'Re', 'Sa', 'Dha', 'Sa', 'Re', 'Ga', 'Pa'], 'Curated starter swara map; verify against the chosen gharana and performance context.'),
  yaman: raga('yaman', 'Yaman', 'hindustani', ['Sa', 'Re', 'Ga', 'Ma tivra', 'Pa', 'Dha', 'Ni', "Sa'"], ["Sa'", 'Ni', 'Dha', 'Pa', 'Ma tivra', 'Ga', 'Re', 'Sa'], [['Sa', 0], ['Re', 2], ['Ga', 4], ['Ma tivra', 6], ['Pa', 7], ['Dha', 9], ['Ni', 11]], ['Ni', 'Re', 'Ga', 'Re', 'Sa', 'Ma tivra', 'Ga', 'Pa'], 'Curated starter swara map; verify against the chosen gharana and performance context.'),
  kafi: raga('kafi', 'Kafi', 'hindustani', ['Sa', 'Re', 'Ga komal', 'Ma', 'Pa', 'Dha', 'Ni komal', "Sa'"], ["Sa'", 'Ni komal', 'Dha', 'Pa', 'Ma', 'Ga komal', 'Re', 'Sa'], [['Sa', 0], ['Re', 2], ['Ga komal', 3], ['Ma', 5], ['Pa', 7], ['Dha', 9], ['Ni komal', 10]], ['Re', 'Ga komal', 'Ma', 'Pa', 'Ga komal', 'Re', 'Sa'], 'Curated starter swara map; verify against the chosen gharana and performance context.'),
  bhairavi: raga('bhairavi', 'Bhairavi', 'hindustani', ['Sa', 'Re komal', 'Ga komal', 'Ma', 'Pa', 'Dha komal', 'Ni komal', "Sa'"], ["Sa'", 'Ni komal', 'Dha komal', 'Pa', 'Ma', 'Ga komal', 'Re komal', 'Sa'], [['Sa', 0], ['Re komal', 1], ['Ga komal', 3], ['Ma', 5], ['Pa', 7], ['Dha komal', 8], ['Ni komal', 10]], ['Sa', 'Re komal', 'Ga komal', 'Ma', 'Pa', 'Dha komal', 'Ni komal', 'Sa'], 'Curated starter swara map; verify against the chosen gharana and performance context.'),
  mohanam: raga('mohanam', 'Mohanam', 'carnatic', ['Sa', 'Ri', 'Ga', 'Pa', 'Dha', "Sa'"], ["Sa'", 'Dha', 'Pa', 'Ga', 'Ri', 'Sa'], [['Sa', 0], ['Ri', 2], ['Ga', 4], ['Pa', 7], ['Dha', 9]], ['Ga', 'Ri', 'Sa', 'Dha', 'Sa', 'Ri', 'Ga', 'Pa'], 'Curated starter swara map; validate prayoga and gamaka choices with a Carnatic practitioner.'),
});

const tala = (id, name, system, vibhag, markers, provenance) => Object.freeze({
  id, name, system, matras: vibhag.reduce((sum, value) => sum + value, 0),
  vibhag: Object.freeze(vibhag), markers: Object.freeze(markers), provenance, confidence: 0.58,
  limitations: Object.freeze(['meter is represented as equal-duration matras', 'subdivision, swing, eduppu, and expressive timing are not modeled']),
});

export const INDIAN_TALAS = Object.freeze({
  teentaal: tala('teentaal', 'Teentaal / Tintal', 'hindustani', [4, 4, 4, 4], { sam: [0], clap: [0, 4, 12], wave: [8] }, 'Common 16-matra cycle reference; regional and pedagogical presentations can differ.'),
  keherva: tala('keherva', 'Keherva / Keherwa', 'hindustani', [4, 4], { sam: [0], clap: [0], wave: [4] }, 'Common 8-matra cycle reference; theka and feel vary by style.'),
  dadra: tala('dadra', 'Dadra', 'hindustani', [3, 3], { sam: [0], clap: [0], wave: [3] }, 'Common 6-matra cycle reference; theka and feel vary by style.'),
  rupak: tala('rupak', 'Rupak', 'hindustani', [3, 2, 2], { sam: [0], clap: [3, 5], wave: [0] }, 'Common 7-matra cycle reference; hand gestures and phrasing can vary.'),
  adi: tala('adi', 'Adi tala', 'carnatic', [4, 2, 2], { sam: [0], clap: [0, 4, 6], wave: [] }, 'Eight-akshara chatusra-jati triputa starter representation.'),
  misra_chapu: tala('misra_chapu', 'Misra chapu', 'carnatic', [3, 2, 2], { sam: [0], clap: [0, 3, 5], wave: [] }, 'Seven-count starter representation; realized groupings vary by school and tempo.'),
});

export const INDIAN_INSTRUMENT_HINTS = Object.freeze({
  hindustani: Object.freeze([
    Object.freeze({ id: 'tabla', name: 'Tabla', roles: ['rhythm', 'accent'], searchTerms: ['tabla', 'dayan', 'bayan'], evidence: 'catalogue label only; audition required' }),
    Object.freeze({ id: 'tanpura', name: 'Tanpura', roles: ['drone', 'harmonic-bed'], searchTerms: ['tanpura', 'tambura', 'drone'], evidence: 'catalogue label only; audition required' }),
    Object.freeze({ id: 'sitar', name: 'Sitar', roles: ['motif', 'melody'], searchTerms: ['sitar', 'plucked-string'], evidence: 'catalogue label only; audition required' }),
    Object.freeze({ id: 'sarangi', name: 'Sarangi', roles: ['melody', 'sustain'], searchTerms: ['sarangi', 'bowed-string'], evidence: 'catalogue label only; audition required' }),
    Object.freeze({ id: 'bansuri', name: 'Bansuri', roles: ['melody', 'sustain'], searchTerms: ['bansuri', 'bamboo-flute'], evidence: 'catalogue label only; audition required' }),
  ]),
  carnatic: Object.freeze([
    Object.freeze({ id: 'mridangam', name: 'Mridangam', roles: ['rhythm', 'accent'], searchTerms: ['mridangam', 'percussion'], evidence: 'catalogue label only; audition required' }),
    Object.freeze({ id: 'tambura', name: 'Tambura', roles: ['drone', 'harmonic-bed'], searchTerms: ['tambura', 'tanpura', 'drone'], evidence: 'catalogue label only; audition required' }),
    Object.freeze({ id: 'veena', name: 'Veena', roles: ['motif', 'melody'], searchTerms: ['veena', 'plucked-string'], evidence: 'catalogue label only; audition required' }),
    Object.freeze({ id: 'violin', name: 'Carnatic violin', roles: ['melody', 'sustain'], searchTerms: ['carnatic violin', 'violin'], evidence: 'catalogue label only; audition required' }),
    Object.freeze({ id: 'flute', name: 'Carnatic flute', roles: ['melody', 'sustain'], searchTerms: ['carnatic flute', 'venu', 'flute'], evidence: 'catalogue label only; audition required' }),
  ]),
});

const TONICS = Object.freeze({ C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 });

function normalizeTonic(value) {
  if (typeof value !== 'string') throw new TypeError('indianMusic.tonic must be a note name such as C, D, or F#');
  const raw = value.trim().replace('♭', 'b').replace('♯', '#');
  const tonic = raw[0]?.toUpperCase() + raw.slice(1);
  const canonical = tonic.length === 2 ? `${tonic[0]}${tonic[1]}` : tonic;
  if (!Object.hasOwn(TONICS, canonical)) throw new TypeError(`Unsupported Indian-music tonic: ${value}`);
  return { name: canonical, pitchClass: TONICS[canonical] };
}

/** Validate and resolve opt-in Indian-music constraints for a scene brief. */
export function validateIndianMusicRequest(input) {
  if (input == null) return null;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('indianMusic must be an object');
  const system = input.system ?? 'hindustani';
  if (!['hindustani', 'carnatic'].includes(system)) throw new TypeError('indianMusic.system must be hindustani or carnatic');
  const ragaId = String(input.raga ?? '').trim().toLocaleLowerCase();
  const ragaInfo = INDIAN_RAGAS[ragaId];
  if (!ragaInfo) throw new TypeError(`Unsupported Indian-music raga: ${input.raga}`);
  if (ragaInfo.system !== system) throw new TypeError(`Raga ${ragaInfo.name} belongs to the ${ragaInfo.system} starter set`);
  const talaId = String(input.tala ?? '').trim().toLocaleLowerCase().replaceAll('-', '_');
  const talaInfo = INDIAN_TALAS[talaId];
  if (!talaInfo) throw new TypeError(`Unsupported Indian-music tala: ${input.tala}`);
  if (talaInfo.system !== system) throw new TypeError(`Tala ${talaInfo.name} belongs to the ${talaInfo.system} starter set`);
  const tonic = normalizeTonic(input.tonic ?? 'D');
  return Object.freeze({
    system, raga: ragaInfo, tala: talaInfo, tonic,
    instrumentHints: INDIAN_INSTRUMENT_HINTS[system],
    source: 'cinescore-curated-starter-v1',
    confidence: Math.min(ragaInfo.confidence, talaInfo.confidence),
    limitations: [...new Set([...ragaInfo.limitations, ...talaInfo.limitations])],
  });
}

/** Return a bounded, deterministic motif on the raga's named equal-temperament swaras. */
export function createRagaAwareMotif({ duration, bpm, indianMusic, seed = 1, tonicMidi, subdivisionsPerMatra = 2 } = {}) {
  if (!Number.isFinite(duration) || duration <= 0 || duration > 600) throw new TypeError('duration must be greater than 0 and at most 600 seconds');
  if (!Number.isFinite(bpm) || bpm < 20 || bpm > 300) throw new TypeError('bpm must be between 20 and 300');
  if (!Number.isInteger(subdivisionsPerMatra) || subdivisionsPerMatra < 1 || subdivisionsPerMatra > 8) throw new TypeError('subdivisionsPerMatra must be an integer from 1 to 8');
  const context = indianMusic?.raga ? indianMusic : validateIndianMusicRequest(indianMusic);
  if (!context) throw new TypeError('indianMusic is required');
  tonicMidi ??= 60 + context.tonic.pitchClass;
  if (!Number.isInteger(tonicMidi) || tonicMidi < 0 || tonicMidi > 127) throw new TypeError('tonicMidi must be an integer from 0 to 127');
  const ragaInfo = context.raga, meter = context.tala;
  const matraSeconds = 60 / bpm;
  const step = matraSeconds / subdivisionsPerMatra;
  const cycleSeconds = meter.matras * matraSeconds;
  const cellsPerCycle = meter.matras * subdivisionsPerMatra;
  const swaras = ragaInfo.notes;
  const seedHash = createHash('sha256').update(`${seed}|${ragaInfo.id}|${meter.id}|${duration}|${bpm}`).digest();
  let state = seedHash.readUInt32LE(0) || 1;
  const random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 0x100000000; };
  const noteCount = Math.min(4096, Math.ceil(duration / step));
  const notes = [];
  for (let index = 0; index < noteCount; index++) {
    const start = index * step;
    if (start >= duration) break;
    const cycleIndex = Math.floor(start / cycleSeconds);
    const inCycle = index % cellsPerCycle;
    const matraIndex = Math.floor(inCycle / subdivisionsPerMatra);
    const phase = inCycle / Math.max(1, cellsPerCycle - 1);
    const ascending = phase <= 0.5;
    const progress = ascending ? phase * 2 : (1 - phase) * 2;
    const degreeIndex = Math.round(progress * (swaras.length - 1));
    const degree = swaras[degreeIndex];
    const onSam = matraIndex === 0 && inCycle % subdivisionsPerMatra === 0;
    const accent = meter.markers.clap.includes(matraIndex) || meter.markers.wave.includes(matraIndex);
    if (!onSam && random() > (accent ? 0.86 : 0.58)) continue;
    const octave = phase > 0.42 && phase < 0.58 ? 12 : 0;
    const rawPitch = tonicMidi + degree.semitone + octave;
    const pitch = rawPitch > 127 ? rawPitch - 12 : rawPitch;
    const remaining = duration - start;
    const noteDuration = Math.min(remaining, step * (accent ? 1.75 : 1.2));
    notes.push({
      id: `indian-motif-${createHash('sha256').update(`${seed}|${context.tonic.name}|${cycleIndex}|${index}|${degree.swara}`).digest('hex').slice(0, 16)}`,
      pitch, start: round(start), duration: round(noteDuration), velocity: round(accent ? 0.72 : 0.52), role: 'motif',
      swara: degree.swara, raga: ragaInfo.id, cycleIndex, matraIndex,
      subdivision: inCycle % subdivisionsPerMatra,
      sam: onSam,
    });
  }
  return {
    notes, meter: { talaId: meter.id, talaName: meter.name, matras: meter.matras, vibhag: [...meter.vibhag], cycleSeconds: round(cycleSeconds), subdivisionsPerMatra },
    constraints: { allowedPitchClasses: swaras.map(note => (context.tonic.pitchClass + note.semitone) % 12), swaras: swaras.map(note => note.swara) },
  };
}

function round(value) { return Math.round(value * 10000) / 10000; }
