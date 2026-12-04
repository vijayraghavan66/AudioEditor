// Parsers for FFmpeg's standards based EBU R128 (ebur128) summary.
export function parseEbuR128(stderr) {
  const integrated = [...stderr.matchAll(/\bI:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g)].at(-1)?.[1];
  const range = [...stderr.matchAll(/\bLRA:\s*(\d+(?:\.\d+)?)\s*LU/g)].at(-1)?.[1];
  const truePeak = [...stderr.matchAll(/\b(?:True peak|Peak):\s*(-?\d+(?:\.\d+)?)\s*dBFS/g)].at(-1)?.[1];
  if (integrated === undefined) throw new Error('FFmpeg did not report integrated loudness.');
  return { integratedLufs: Number(integrated), loudnessRangeLu: range === undefined ? null : Number(range), truePeakDbfs: truePeak === undefined ? null : Number(truePeak) };
}

export function loudnessArgs(input) {
  return ['-hide_banner', '-nostdin', '-i', input, '-map', '0:a:0', '-filter_complex', 'ebur128=peak=true', '-f', 'null', '-'];
}

export function masteringArgs(input, output, { targetLufs = -16, truePeakDbtp = -1.0, rangeLufs = 11 } = {}) {
  if (![targetLufs, truePeakDbtp, rangeLufs].every(Number.isFinite) || targetLufs < -36 || targetLufs > -5 || truePeakDbtp < -9 || truePeakDbtp > 0 || rangeLufs < 1 || rangeLufs > 20) throw new Error('Invalid mastering target');
  return ['-hide_banner', '-nostdin', '-y', '-i', input, '-map', '0:a:0', '-af', `loudnorm=I=${targetLufs}:TP=${truePeakDbtp}:LRA=${rangeLufs}:print_format=summary`, '-ar', '48000', '-c:a', 'pcm_s24le', output];
}
