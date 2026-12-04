const THUMBNAIL_WIDTH = 112;
const THUMBNAIL_HEIGHT = 60;
const MAX_THUMBNAILS = 48;
const GENERATION_TIMEOUT = 15_000;

/** Picture proxies are opt-in per browser URL; playback and delivery keep using originals. */
export function pictureSourceUrl(assetId, location = globalThis.location) {
  const id = encodeURIComponent(assetId);
  const params = location?.searchParams ?? new URLSearchParams(location?.search ?? '');
  return params.get('pictureProxy') === '1'
    ? `/api/assets/${id}/picture-proxy`
    : `/api/assets/${id}`;
}

function waitForMedia(video, event, signal, ready) {
  return new Promise((resolve, reject) => {
    function finish(error) {
      video.removeEventListener(event, check);
      video.removeEventListener('error', fail);
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    }

    function check() {
      if (ready()) finish();
    }

    function fail() {
      finish(new Error('Picture could not be decoded'));
    }

    function abort() {
      finish(signal.reason);
    }

    video.addEventListener(event, check);
    video.addEventListener('error', fail);
    signal.addEventListener('abort', abort);
    if (signal.aborted) abort();
    else if (video.error) fail();
    else check();
  });
}

/**
 * Mount a thumbnail strip in a positioned timeline lane. A lane built off DOM
 * can be inserted in the same turn. The returned function cancels and removes
 * the strip, and detaching the strip or lane cancels in-flight media work.
 * @param {{id: string, name?: string}} asset A registered media asset.
 * @param {{el: HTMLElement, onSeek: (time: number) => void, start: number, px: number, duration?: number}} options
 * start is the timeline offset in seconds, px is pixels per second, and duration
 * is an optional cap on the picture's source duration in seconds.
 * @returns {() => void}
 */
export function createPictureStrip(asset, { el, onSeek, start, px, duration }) {
  const doc = el.ownerDocument;
  const name = asset.name || 'Local picture';
  const strip = doc.createElement('button');
  const label = doc.createElement('span');
  const controller = new AbortController();
  const { signal } = controller;
  let length = Number.isFinite(duration) && duration > 0 ? duration : 0;

  strip.type = 'button';
  strip.className = 'picture-strip';
  strip.title = name;
  strip.setAttribute('aria-label', `Seek picture: ${name}`);
  Object.assign(strip.style, {
    position: 'absolute',
    left: `${start * px}px`,
    top: '4px',
    bottom: '4px',
    width: length ? `${length * px}px` : 'max-content',
    display: 'grid',
    gridTemplateRows: 'minmax(0, 1fr)',
    overflow: 'hidden',
    padding: '0',
    background: '#14161c',
  });

  label.textContent = name;
  Object.assign(label.style, {
    position: 'absolute',
    left: '4px',
    bottom: '3px',
    maxWidth: 'calc(100% - 8px)',
    padding: '2px 4px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    background: '#14161c',
    pointerEvents: 'none',
  });
  if (!length) label.style.position = 'static';
  strip.append(label);
  strip.addEventListener('click', event => {
    event.stopPropagation();
    const bounds = strip.getBoundingClientRect();
    const fraction = event.detail && bounds.width > 0
      ? Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width))
      : 0;
    onSeek(start + fraction * length);
  });
  el.append(strip);

  async function generate() {
    if (signal.aborted || !strip.isConnected) return;
    const video = doc.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    const observer = new MutationObserver(() => {
      if (!strip.isConnected) controller.abort();
    });
    observer.observe(doc, { childList: true, subtree: true });
    const timer = setTimeout(() => controller.abort(), GENERATION_TIMEOUT);

    try {
      video.src = pictureSourceUrl(asset.id);
      await waitForMedia(video, 'loadeddata', signal, () =>
        video.readyState >= video.HAVE_CURRENT_DATA);
      signal.throwIfAborted();
      if (!strip.isConnected) return;
      if (!(video.videoWidth > 0 && video.duration > 0 && Number.isFinite(video.duration))) {
        throw new Error('Picture duration or frame size is unavailable');
      }

      length = length ? Math.min(length, video.duration) : video.duration;
      const width = length * px;
      strip.style.width = `${width}px`;
      label.style.position = 'absolute';
      const count = Math.max(1, Math.min(MAX_THUMBNAILS, Math.ceil(width / THUMBNAIL_WIDTH)));
      strip.style.gridTemplateColumns = `repeat(${count}, minmax(0, 1fr))`;

      for (let index = 0; index < count; index++) {
        if (index > 0) {
          video.currentTime = (index + 0.5) * length / count;
          await waitForMedia(video, 'seeked', signal, () =>
            !video.seeking && video.readyState >= video.HAVE_CURRENT_DATA);
        }
        signal.throwIfAborted();
        if (!strip.isConnected) return;

        const frame = doc.createElement('canvas');
        frame.width = THUMBNAIL_WIDTH;
        frame.height = THUMBNAIL_HEIGHT;
        frame.setAttribute('aria-hidden', 'true');
        Object.assign(frame.style, {
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          pointerEvents: 'none',
        });
        const context = frame.getContext('2d');
        const scale = Math.max(frame.width / video.videoWidth, frame.height / video.videoHeight);
        const scaledWidth = video.videoWidth * scale;
        const scaledHeight = video.videoHeight * scale;
        context.drawImage(video, (frame.width - scaledWidth) / 2, (frame.height - scaledHeight) / 2,
          scaledWidth, scaledHeight);
        strip.insertBefore(frame, label);
      }
    } catch {
      if (strip.isConnected) strip.title = `${name} · Some thumbnails may be unavailable`;
    } finally {
      clearTimeout(timer);
      observer.disconnect();
      video.removeAttribute('src');
      video.load();
    }
  }

  queueMicrotask(generate);
  return () => {
    controller.abort();
    strip.remove();
  };
}
