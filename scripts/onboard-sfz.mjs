import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installSfzPack, prepareSfzPack, writeSfzManifests } from './sfz-onboarding.mjs';

const usage = 'Usage: node scripts/onboard-sfz.mjs PACK_ROOT SFZ_FILE BANK_NAME [--install]\nPACK_ROOT and SFZ_FILE are relative to the current workspace. Outputs manifest.json and instruments.json in PACK_ROOT.';

export async function onboardCli(args = process.argv.slice(2), cwd = process.cwd()) {
  const [packArg, sfzFile, bankName, ...flags] = args;
  if (!packArg || !sfzFile || !bankName || flags.some(flag => flag !== '--install') || flags.filter(flag => flag === '--install').length > 1) throw new Error(usage);
  if (isAbsolute(packArg) || isAbsolute(sfzFile)) throw new Error('Use workspace-relative paths for PACK_ROOT and SFZ_FILE');
  const workspace = await realpath(cwd);
  const packDirectory = await realpath(resolve(workspace, packArg));
  const rel = relative(workspace, packDirectory);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('PACK_ROOT must resolve inside the current workspace');
  const prepared = await prepareSfzPack(packDirectory, sfzFile, bankName);
  if (flags.includes('--install')) await installSfzPack(prepared, packDirectory);
  const outputs = await writeSfzManifests(packDirectory, prepared);
  return { ...outputs, sources: prepared.sources.length, regions: prepared.regions.length, installed: flags.includes('--install') };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === await realpath(process.argv[1]).catch(() => '')) {
  try { console.log(JSON.stringify(await onboardCli(), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
