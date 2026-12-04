import { spawn } from 'node:child_process';
import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

export const PICTURE_PROXY_MAX_DURATION = 30 * 60;
export const PICTURE_PROXY_MAX_BYTES = 64 * 1024 * 1024;
const timeoutMs = 60_000;

/** Build/reuse bounded, silent H.264 proxies in a private runtime directory. */
export function createPictureProxyStore(directory) {
  const cacheDir = resolve(directory);
  const pending = new Map();
  let active = 0;

  async function existing(id) {
    try {
      const info = await stat(resolve(cacheDir, `${id}.mp4`));
      return info.isFile() && info.size > 0 && info.size <= PICTURE_PROXY_MAX_BYTES
        ? { file: resolve(cacheDir, `${id}.mp4`), size: info.size, cached: true }
        : null;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  function encode(source, id) {
    return new Promise((resolvePromise, reject) => {
      const temporary = resolve(cacheDir, `.proxy-${id}-${randomBytes(8).toString('hex')}.mp4`);
      const child = spawn('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-xerror', '-y',
        '-protocol_whitelist', 'file', '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm',
        '-threads', '2', '-i', source, '-map', '0:v:0', '-an', '-sn', '-dn',
        '-t', String(PICTURE_PROXY_MAX_DURATION),
        '-vf', "scale=w='min(1280,iw)':h='min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
        '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-crf', '30', '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart', '-fs', String(PICTURE_PROXY_MAX_BYTES), '-f', 'mp4', temporary,
      ], { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      let failure;
      const timer = setTimeout(() => {
        failure = new Error('Picture proxy generation timed out');
        child.kill('SIGKILL');
      }, timeoutMs);
      child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4096); });
      child.once('error', error => { failure = error.code === 'ENOENT' ? new Error('FFmpeg is unavailable') : error; });
      child.once('close', async code => {
        clearTimeout(timer);
        try {
          if (failure) throw failure;
          if (code !== 0) throw new Error(/matches no streams|does not contain any stream/i.test(stderr)
            ? 'The selected asset has no picture stream' : 'FFmpeg could not create a picture proxy');
          const info = await stat(temporary);
          if (!info.isFile() || info.size === 0 || info.size > PICTURE_PROXY_MAX_BYTES) {
            throw new Error('Picture proxy exceeds its output limit');
          }
          await rename(temporary, resolve(cacheDir, `${id}.mp4`));
          resolvePromise({ file: resolve(cacheDir, `${id}.mp4`), size: info.size, cached: false });
        } catch (error) {
          await rm(temporary, { force: true }).catch(() => {});
          reject(error);
        }
      });
    });
  }

  return async function getPictureProxy(source, id) {
    await mkdir(cacheDir, { recursive: true, mode: 0o700 });
    const hit = await existing(id);
    if (hit) return hit;
    if (pending.has(id)) return pending.get(id);
    if (active >= 1) {
      const error = new Error('Picture proxy is busy. Try again shortly.');
      error.status = 503;
      throw error;
    }
    active++;
    const task = encode(source, id).finally(() => { active--; pending.delete(id); });
    pending.set(id, task);
    return task;
  };
}
