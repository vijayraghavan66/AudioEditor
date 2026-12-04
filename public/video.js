import {pictureSourceUrl} from './picture-tools.js';
/** @typedef {{fps: number, video: {asset: string, start: number} | null}} PictureProject */

/** Follow the project transport with a supplied video element. */
export class VideoSync {
  #video;
  #asset = null;
  #sourceTime = 0;
  #playing = false;
  #playRequest = null;

  /** @param {HTMLVideoElement} video */
  constructor(video) {
    this.#video = video;
    video.muted = true;
    video.loop = false;
    video.playsInline = true;
    video.addEventListener('loadedmetadata', () => this.#updatePlayback());
  }

  /** @param {'mute' | 'source'} mode */
  setMode(mode) {
    const muted = mode !== 'source';
    if (this.#video.muted === muted) return;
    this.#video.muted = muted;
    if (this.#asset) {
      const original = `/api/assets/${encodeURIComponent(this.#asset)}`;
      const target = muted ? pictureSourceUrl(this.#asset) : original;
      if (new URL(target, location.href).href !== this.#video.src) this.#video.src = target;
    }
    this.#playRequest = null;
    this.#updatePlayback();
  }

  /**
   * @param {PictureProject} project
   * @param {number} time Timeline position in seconds.
   * @param {boolean} playing
   */
  sync(project, time, playing) {
    const picture = project.video;
    const asset = picture?.asset ?? null;
    this.#sourceTime = picture ? time - picture.start : 0;
    this.#playing = playing;

    if (asset !== this.#asset) {
      this.#video.pause();
      this.#playRequest = null;
      this.#asset = asset;
      if (asset) {
        const original = `/api/assets/${encodeURIComponent(asset)}`;
        this.#video.src = this.#video.muted ? pictureSourceUrl(asset) : original;
        this.#video.onerror = () => {
          if (this.#asset === asset && this.#video.src.endsWith('/picture-proxy')) this.#video.src = original;
        };
      } else {
        this.#video.removeAttribute('src');
        this.#video.load();
      }
    }
    this.#updatePlayback();
  }

  /**
   * Pause picture, step on the project frame grid and return the new timeline
   * position for the caller to seek its transport to.
   * @param {PictureProject} project
   * @param {number} time
   * @param {number} frames Signed number of frames, usually -1 or 1.
   * @returns {number}
   */
  stepFrame(project, time, frames) {
    const next = Math.max(0, (Math.round(time * project.fps) + frames) / project.fps);
    this.sync(project, next, false);
    return next;
  }

  #updatePlayback() {
    const video = this.#video;
    if (!this.#asset || video.readyState < video.HAVE_METADATA) return;

    const duration = Number.isFinite(video.duration) ? video.duration : Infinity;
    const target = Math.min(duration, Math.max(0, this.#sourceTime));
    const shouldPlay = this.#playing && this.#sourceTime >= 0 && this.#sourceTime < duration;
    if (!shouldPlay) {
      if (!video.paused) video.pause();
      this.#playRequest = null;
    }

    // Let the video run between transport updates unless it drifts noticeably.
    const tolerance = shouldPlay && !video.paused ? 0.13 : 0.001;
    if (Math.abs(video.currentTime - target) > tolerance || (shouldPlay && video.ended)) {
      video.currentTime = target;
    }

    if (shouldPlay && video.paused && !this.#playRequest) {
      const request = video.play();
      this.#playRequest = request;
      request.then(() => {
        if (this.#playRequest === request) this.#playRequest = null;
      }, () => {
        // A denied request is retried after a transport, mode or source change.
      });
    }
  }
}
