import { readFile } from 'node:fs/promises';
import { createIntelligenceService } from './intelligence/service.mjs';

const [command, ...argv] = process.argv.slice(2);
const flags = new Map();
const positional = [];
for (let i = 0; i < argv.length; i++) {
  const value = argv[i];
  if (value.startsWith('--')) {
    const key = value.slice(2);
    if (['full','metadata-only'].includes(key)) flags.set(key, true);
    else {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new Error(`Missing value for --${key}`);
      flags.set(key, argv[++i]);
    }
  } else positional.push(value);
}
const flag = (key, fallback) => flags.has(key) ? flags.get(key) : fallback;
const asNumber = (value, name, fallback) => {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error(`--${name} must be a number`);
  return number;
};
async function readJson(path) {
  let text = '';
  if (path === '-') for await (const chunk of process.stdin) text += chunk;
  else text = await readFile(path, 'utf8');
  try { return JSON.parse(text); } catch { throw new Error(`Invalid JSON input: ${path}`); }
}
function print(value) { process.stdout.write(`${JSON.stringify(value, null, 2)}\n`); }

const service = createIntelligenceService();
try {
  if (command === 'status') print(service.status());
  else if (command === 'index') {
    const result = await service.index({ full:flags.has('full'), includeFeatures:!flags.has('metadata-only'), onProgress:event=>{
      if (event.type === 'sample-progress') process.stderr.write(`Indexed ${event.indexed}; unchanged ${event.skipped}; feature errors ${event.featureErrors}\r`);
    } });
    process.stderr.write('\n');
    print(result);
  } else if (command === 'search') {
    const text = positional.join(' ');
    const result = service.search({ text, profileId:flag('profile'), context:flag('context','general'), limit:asNumber(flag('limit'),'limit',20), filters:{
      instrument:flag('instrument'), role:flag('role'), family:flag('family'), category:flag('category'), license:flag('license'),
      keyName:flag('key'), mode:flag('mode'), genre:flag('genre'), scene:flag('scene'), referenceSampleId:flag('reference'),
      tempoMin:asNumber(flag('tempo-min'),'tempo-min',undefined), tempoMax:asNumber(flag('tempo-max'),'tempo-max',undefined),
      minDuration:asNumber(flag('min-duration'),'min-duration',undefined), maxDuration:asNumber(flag('max-duration'),'max-duration',undefined),
      tags:flags.has('tag') ? [flag('tag')] : undefined,
    } });
    print({ count:result.length, items:result });
  } else if (command === 'profiles') print(service.listProfiles());
  else if (command === 'knowledge') {
    print(service.searchKnowledge({ query:positional.join(' ') || undefined, kind:flag('kind'), subject:flag('subject'), predicate:flag('predicate'), limit:asNumber(flag('limit'),'limit',20) }));
  } else if (command === 'plan') {
    const input = await readJson(positional[0] ?? '-');
    const result = await service.plan(input.brief ?? input, {
      profileId:input.profileId ?? flag('profile','cinematic-reveal'), seed:input.seed ?? asNumber(flag('seed'),'seed',1),
      preferences:input.preferences ?? { ...(flag('density') ? { density:flag('density') } : {}), ...(flag('intensity') ? { intensity:flag('intensity') } : {}) },
      filters:input.filters ?? {}, sampleLimit:input.sampleLimit ?? asNumber(flag('sample-limit'),'sample-limit',8),
    });
    print({ plan:result, operations:service.planToOperations(result) });
  } else if (command === 'evaluate') {
    const plan = await readJson(positional[0] ?? '-');
    const audioPath = flag('audio');
    if (audioPath) {
      const result = await service.evaluateAudio(plan.plan ?? plan, audioPath, { maxIterations:asNumber(flag('max-iterations'),'max-iterations',1), feedback:flag('feedback') });
      print({ note:'Objective WAV measurements only; this does not judge subjective musical quality.', evaluation:result.evaluation });
    } else {
      const measurements = await readJson(flag('measurements','-'));
      print(service.evaluate(plan.plan ?? plan, measurements, { feedback:flag('feedback'), iteration:asNumber(flag('iteration'),'iteration',0) }));
    }
  } else if (command === 'feedback') {
    const input = await readJson(positional[0] ?? '-');
    print(service.feedback(input));
  } else if (command === 'adjust-profile') {
    const profileId = positional[0];
    const input = await readJson(positional[1] ?? '-');
    if (!profileId) throw new Error('Usage: npm run intelligence -- adjust-profile PROFILE_ID FEEDBACK.json');
    print(service.updatePreferences(profileId,input));
  } else throw new Error('Usage: npm run intelligence -- status | index [--full] [--metadata-only] | search QUERY [filters] | profiles | knowledge QUERY | plan BRIEF.json | evaluate PLAN.json --audio RENDER.wav | feedback JSON | adjust-profile ID JSON');
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
} finally {
  service.close();
}
