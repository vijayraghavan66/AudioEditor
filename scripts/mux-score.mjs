import { spawn } from 'node:child_process';
import { link, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const usage = 'Usage: node scripts/mux-score.mjs <picture> <score.wav> <output.mp4>';

async function mux(picture, score, output) {
  const destination = resolve(output);
  const staging = await mkdtemp(join(dirname(destination), '.mux-score-'));
  const rendered = join(staging, 'render.mp4');

  try {
    await new Promise((done, failed) => {
      const ffmpeg = spawn('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-xerror',
        '-i', resolve(picture), '-i', resolve(score),
        '-map', '0:v:0', '-map', '1:a:0',
        '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '192k', '-af', 'apad', '-shortest',
        '-movflags', '+faststart', rendered,
      ], { stdio: ['ignore', 'ignore', 'inherit'] });
      ffmpeg.once('error', failed);
      ffmpeg.once('close', (code, signal) => {
        if (code === 0) done();
        else failed(new Error(`FFmpeg exited with ${signal ?? `status ${code}`}`));
      });
    });

    // Publish the complete render without overwriting an existing file.
    await link(rendered, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
if (args.length === 1 && ['-h', '--help'].includes(args[0])) {
  console.log(`${usage}\nRender an MP4 at picture length using the supplied score as its audio.`);
} else if (args.length !== 3) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    await mux(...args);
  } catch (error) {
    console.error(`Could not render score: ${error.message}`);
    process.exitCode = 1;
  }
}
