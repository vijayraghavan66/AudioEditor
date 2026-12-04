const preferenceKey = 'cinescore.library.v1';
const recentLimit = 20;

function mediaType({ name, type = '' }) {
  const mime = type.split(';', 1)[0].trim().toLowerCase();
  if (/\.midi?$/i.test(name) || /^(audio|application)\/(x-)?midi$/.test(mime)) return 'midi';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (!mime || mime === 'application/octet-stream' || mime === 'application/ogg') {
    if (/\.(mp4|mov|webm|mkv|ogv)$/i.test(name)) return 'video';
    if (mime === 'application/ogg' || /\.(wav|mp3|aiff?|flac|ogg|opus|m4a|aac)$/i.test(name)) return 'audio';
  }
  return 'other';
}

function savedIds(value) {
  return Array.isArray(value) ? [...new Set(value.filter(id => typeof id === 'string' && id))] : [];
}

/**
 * Mount controls once and use filter(query) to render the library list.
 * Pass assets as a getter if the caller replaces its asset array on reload.
 *
 * @param {{
 *   el: Function, btn: Function,
 *   assets: LibraryAsset[] | (() => LibraryAsset[]),
 *   refresh: () => void, inform: (error: Error) => void
 * }} options
 * @returns {{ controls: HTMLElement, filter: (query?: string) => LibraryAsset[] }}
 */
export function libraryTools({ el, btn, assets, refresh, inform }) {
  const option = (value, text) => el('option', { value, text });
  const category = el('select', { 'aria-label': 'Media type', onchange: refresh },
    option('all', 'All media types'), option('audio', 'Audio'), option('video', 'Video'),
    option('midi', 'MIDI'), option('other', 'Other'));
  const collection = el('select', { 'aria-label': 'Library view', onchange: refresh },
    option('all', 'All media'), option('favorites', 'Favorites'), option('recent', 'Recently previewed'));
  const picker = el('select', { 'aria-label': 'Media for library actions', onchange: selectAsset });
  const favorite = btn('Favorite', toggleFavorite, false);
  const preview = btn('Preview audio', togglePreview, false);
  favorite.type = preview.type = 'button';
  const status = el('div', { role: 'status' });
  const controls = el('div', {
    class: 'library-tools', role: 'group', 'aria-label': 'Media library controls',
    style: 'display:grid;gap:4px;grid-template-columns:minmax(0,1fr);margin-block:5px',
  }, category, collection, picker, favorite, preview, status);
  const doc = controls.ownerDocument;
  const view = doc.defaultView;

  let saved;
  try {
    saved = JSON.parse(view.localStorage.getItem(preferenceKey));
  } catch {
    // Preferences still work for this session when storage is unavailable.
  }
  const favorites = new Set(savedIds(saved?.favorites));
  let recent = savedIds(saved?.recent).slice(0, recentLimit);
  let visible = new Map();
  let active;

  function persist() {
    try {
      view.localStorage.setItem(preferenceKey, JSON.stringify({ favorites: [...favorites], recent }));
    } catch {
      // Keep the in-memory preferences if a write fails.
    }
  }

  function syncButtons() {
    const asset = visible.get(picker.value);
    favorite.disabled = !asset;
    preview.disabled = !asset || mediaType(asset) !== 'audio';
    favorite.setAttribute('aria-pressed', String(!!asset && favorites.has(asset.id)));
    preview.setAttribute('aria-pressed', String(!!active && active.id === asset?.id));
  }

  function stopPreview(message = '') {
    if (!active) return;
    const { audio, listeners, observer } = active;
    active = undefined;
    listeners.abort();
    observer.disconnect();
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    status.textContent = message;
    syncButtons();
  }

  function selectAsset() {
    stopPreview();
    status.textContent = '';
    syncButtons();
  }

  function toggleFavorite() {
    const asset = visible.get(picker.value);
    if (!asset) return;
    const removed = favorites.delete(asset.id);
    if (!removed) favorites.add(asset.id);
    persist();
    syncButtons();
    refresh();
    if (favorite.disabled) (picker.disabled ? collection : picker).focus();
    status.textContent = removed ? `Removed ${asset.name} from favorites.` : `Added ${asset.name} to favorites.`;
  }

  async function togglePreview() {
    const asset = visible.get(picker.value);
    if (!asset || mediaType(asset) !== 'audio') return;
    if (active?.id === asset.id) {
      stopPreview('Preview stopped.');
      return;
    }
    stopPreview();
    const audio = el('audio', { preload: 'none' });
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    const observer = new MutationObserver(() => {
      if (!controls.isConnected) stopPreview();
    });
    active = { id: asset.id, audio, listeners, observer };
    const fail = () => {
      if (active?.audio !== audio) return;
      stopPreview('Preview unavailable.');
      inform(new Error(`Could not preview ${asset.name}.`));
    };
    audio.addEventListener('error', fail, options);
    audio.addEventListener('ended', () => stopPreview('Preview finished.'), options);
    view.addEventListener('pagehide', () => stopPreview(), options);
    observer.observe(doc, { childList: true, subtree: true });
    status.textContent = `Loading preview for ${asset.name}.`;
    syncButtons();
    audio.volume = 0.55;
    audio.src = `/api/assets/${encodeURIComponent(asset.id)}`;
    try {
      await audio.play();
    } catch {
      fail();
      return;
    }
    if (active?.audio !== audio) return;
    status.textContent = `Playing ${asset.name}.`;
    recent = [asset.id, ...recent.filter(id => id !== asset.id)].slice(0, recentLimit);
    persist();
    if (collection.value === 'recent') refresh();
  }

  function filter(query = '') {
    const needle = query.trim().toLowerCase();
    const items = typeof assets === 'function' ? assets() : assets;
    let matches = items.filter(asset => asset.name.toLowerCase().includes(needle)
      && (category.value === 'all' || mediaType(asset) === category.value));
    if (collection.value === 'favorites') {
      matches = matches.filter(asset => favorites.has(asset.id));
    } else if (collection.value === 'recent') {
      const byId = new Map(matches.map(asset => [asset.id, asset]));
      matches = recent.map(id => byId.get(id)).filter(Boolean);
    }

    const selected = picker.value;
    visible = new Map(matches.map(asset => [asset.id, asset]));
    picker.replaceChildren(option('', matches.length ? 'Choose media…' : 'No matching media'),
      ...matches.map(asset => option(asset.id, asset.name)));
    picker.value = visible.has(selected) ? selected : '';
    picker.disabled = !matches.length;
    if (active && picker.value !== active.id) stopPreview();
    syncButtons();
    return matches;
  }

  filter();
  return { controls, filter };
}

/** @typedef {{ id: string, name: string, type: string, size: number }} LibraryAsset */
