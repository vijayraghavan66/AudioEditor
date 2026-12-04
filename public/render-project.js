import { encodeWav } from './formats.js';
import { exportBundle, packFiles } from './portable.js';

export const safeFilename = name => name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().slice(0, 120) || 'CineScore';

export async function renderProject({ project, engine, format, range = 'full', soundtrack = 'music', master = false, token, signal, onProgress = () => {} }) {
  signal?.throwIfAborted();
  if (!['wav', 'mp3', 'mp4', 'stems', 'bundle'].includes(format)) throw Error('Unknown export format');
  if (!['full', 'loop'].includes(range)) throw Error('Unknown export range');
  if (range === 'loop' && (!project.loop || ['mp4', 'bundle'].includes(format))) throw Error('Loop export needs a loop region and an audio format');
  if (format === 'mp4' && !project.video) throw Error('Add a picture before exporting a movie');
  const title = safeFilename(project.name);
  if (format === 'bundle') {
    const response = await fetch('/api/assets', { signal });
    if (!response.ok) throw Error('Could not read the media pool');
    return { blob: await exportBundle(project, await response.json(), signal), filename: `${title}.cinescore` };
  }
  let end = Math.max(.1, project.duration);
  for (const track of project.tracks) {
    for (const clip of track.clips) end = Math.max(end, clip.start + clip.duration);
    for (const note of track.notes ?? []) end = Math.max(end, note.start + note.duration);
  }
  if (format === 'mp4') end = Math.max(end, project.video.start + (project.video.duration ?? 0));
  const start = range === 'loop' ? project.loop.start : 0;
  if (range === 'loop') end = project.loop.end;
  const render = async stems => {
    const audio = await engine.render(start, end, { stems, project });
    signal?.throwIfAborted();
    return encodeWav(audio);
  };
  if (format === 'stems') {
    const tracks = project.tracks.filter(t => t.kind !== 'bus');
    if (!tracks.length) throw Error('Add a track before exporting stems');
    if ((end - start) * 48000 * 6 * tracks.length > 384 * 1024 * 1024) throw Error('Stem archive is too large; export a shorter loop region');
    const entries = [];
    for (const [i, track] of tracks.entries()) {
      onProgress(`Rendering stem ${i + 1} of ${tracks.length}…`);
      entries.push([`${String(i + 1).padStart(2, '0')} ${safeFilename(track.name)}.wav`, new Blob([await render([track.id])])]);
    }
    const blob = await packFiles(entries);
    signal?.throwIfAborted();
    return { blob, filename: `${title} - Stems.zip` };
  }
  const movie = format === 'mp4';
  const bytes = movie && soundtrack === 'source' ? null : await render();
  if (format === 'wav' && !master) return { blob: new Blob([bytes], { type: 'audio/wav' }), filename: `${title}.wav` };
  const params = new URLSearchParams({ format, ...(master ? { master: '1' } : {}) });
  if (movie) {
    params.set('asset', project.video.asset);
    params.set('mode', soundtrack);
    params.set('offset', String(project.video.start));
  }
  onProgress('Encoding media…');
  const response = await fetch(`/api/delivery?${params}`, { method: 'POST', signal, body: bytes,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'audio/wav' } });
  if (!response.ok) throw Error((await response.json()).error ?? 'Export failed');
  return { blob: await response.blob(), filename: `${title}.${format}` };
}
