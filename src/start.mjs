// Only the operator can write this installation-level file. Project imports
// and project skills cannot set executable paths or process environment.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { startStudio } from './server.mjs';
const settings = new URL('../.motionweave/engines.json', import.meta.url);
const keys = {
  openmotion: 'MOTIONWEAVE_OPENMOTION_ROOT',
  whisper: 'MOTIONWEAVE_WHISPER_BIN',
  whisperModel: 'MOTIONWEAVE_WHISPER_MODEL',
  hyperframes: 'MOTIONWEAVE_HYPERFRAMES_BIN',
  chrome: 'MOTIONWEAVE_CHROME_BIN',
  native: 'MOTIONWEAVE_EDITROOM_RENDER_BIN',
  browserCache: 'MOTIONWEAVE_BROWSER_CACHE',
};
let paths = {};
try {
  paths = JSON.parse(await readFile(settings, 'utf8'));
} catch (e) {
  if (e.code !== 'ENOENT') throw e;
}
for (const [k, v] of Object.entries(paths)) {
  if (!Object.hasOwn(keys, k) || typeof v !== 'string' || !path.isAbsolute(v))
    throw Error('本机引擎设置只接受已知引擎的绝对路径。');
  if (!process.env[keys[k]]) process.env[keys[k]] = v;
}
const server = await startStudio();
console.log('MotionWeave Studio  http://127.0.0.1:' + server.address().port);
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => server.close());
