const limitText = (value, max = 240) => String(value ?? '').trim().slice(0, max);

/** Build editable timestamped scoring cues from detected cuts and grounded vision observations only. */
export function createFilmCueSheet({ durationSeconds, scenes = [], observations = [], visionStatus = 'unavailable' } = {}) {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > 3600) throw new TypeError('durationSeconds must be in (0, 3600]');
  if (!Array.isArray(scenes) || scenes.length > 512 || !Array.isArray(observations) || observations.length > 48) throw new TypeError('Cue sheet inputs exceed limits');
  const cues = [];
  if (scenes.length) {
    scenes.forEach((scene, index) => {
      if (!Number.isFinite(scene.startSeconds) || scene.startSeconds < 0 || scene.startSeconds >= durationSeconds) return;
      const nearest = observations.reduce((best, observation) => Math.abs(observation.timestampSeconds - scene.startSeconds) < Math.abs((best?.timestampSeconds ?? Infinity) - scene.startSeconds) ? observation : best, null);
      const grounded = nearest && Math.abs(nearest.timestampSeconds - scene.startSeconds) <= 1.5 ? nearest : null;
      cues.push({ id:`scene-${index + 1}`, timeSeconds:scene.startSeconds, kind:'scene',
        title:grounded ? limitText(grounded.scene, 120) : (index === 0 ? 'Scene begins' : 'Detected scene transition'),
        description:grounded ? limitText([...(grounded.actions ?? []), grounded.emotion].filter(Boolean).join('; ')) : 'FFmpeg detected a visual change at this timestamp; visual meaning is unreviewed.',
        source:grounded ? 'vision-observation' : 'scene-boundary-heuristic',
        confidence:grounded ? grounded.confidence : null,
        musicalIntent:grounded ? intentFor(grounded) : null,
        editable:true });
    });
  }
  for (let index = 0; index < observations.length; index++) {
    const observation = observations[index];
    if (!Number.isFinite(observation.timestampSeconds) || observation.timestampSeconds < 0 || observation.timestampSeconds > durationSeconds) continue;
    if (cues.some(cue => Math.abs(cue.timeSeconds - observation.timestampSeconds) < 0.2 && cue.source === 'vision-observation')) continue;
    cues.push({ id:`visual-${index + 1}`, timeSeconds:observation.timestampSeconds,
      kind:actionKind(observation), title:limitText(observation.scene,120),
      description:limitText([...(observation.actions ?? []), observation.emotion].filter(Boolean).join('; ')),
      source:'vision-observation', confidence:observation.confidence,
      evidence:limitText(observation.evidence,300), musicalIntent:intentFor(observation), editable:true });
  }
  cues.sort((a,b)=>a.timeSeconds-b.timeSeconds);
  return {
    schemaVersion:1, durationSeconds, visualStatus:visionStatus,
    cues: cues.map((cue,index)=>({...cue,order:index})),
    limitations: visionStatus === 'available' ? [] : ['No visual scene interpretation was performed. Only measured scene boundaries are shown; review and label these moments before assigning story meaning.'],
  };
}

function actionKind(observation) {
  const text = `${observation.scene} ${(observation.actions ?? []).join(' ')}`.toLowerCase();
  if (/enter|entrance|reveal|arriv/.test(text)) return 'entrance';
  if (/fight|strike|punch|kick|battle|chase|run/.test(text)) return 'action';
  if (/cry|grief|sad|embrace|farewell/.test(text)) return 'emotional';
  if (/suspense|dark|threat|villain|menace/.test(text)) return 'tension';
  if (/laugh|comedy|funny/.test(text)) return 'comedy';
  if (/romance|kiss|tender/.test(text)) return 'romance';
  return 'visual-moment';
}

function intentFor(observation) {
  const kind = actionKind(observation);
  const templates = {
    action:{ energy:'high', suggestion:'Use rhythmic drive with space for impacts; build toward visible action peaks.' },
    entrance:{ energy:'rising', suggestion:'Shape a clear entrance accent, then leave room for the character moment.' },
    emotional:{ energy:'low-to-medium', suggestion:'Favor a restrained phrase and gradual emotional lift.' },
    tension:{ energy:'low-to-high', suggestion:'Build suspense with a controlled pulse and a deliberate release.' },
    comedy:{ energy:'medium', suggestion:'Use concise rhythmic gestures and avoid an oversized sustained bed.' },
    romance:{ energy:'low-to-medium', suggestion:'Favor a warm, lyrical phrase with a gentle dynamic arc.' },
    'visual-moment':{ energy:'medium', suggestion:'Use this timestamp as an editable musical decision point.' },
  };
  return templates[kind] ?? templates['visual-moment'];
}
