import { exportAsk } from './delivery-formats.mjs';
// The pinned upstream export queue resolves paths, browser caches and settings at
// module import time. Run it in this dedicated process with a private HOME.
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFile, readFile } from 'node:fs/promises';

const [root, folder, format, fps] = process.argv.slice(2);
const require = createRequire(import.meta.url);
const packageSrc = dirname(require.resolve('openfilm/engine'));
const { createExports } = await import(pathToFileURL(join(packageSrc, '../plugins/film/server/exports.mjs')));
const ask = exportAsk(format, Number(fps));
const cues =
  ask.kind === 'subtitles' ? JSON.parse(await readFile(join(root, 'captions.json'), 'utf8')) : null;
let done;
const ended = new Promise((resolve) => {
  done = resolve;
});
const queue = createExports({
  drafts: () => null,
  ...(cues ? { captions: async () => ({ cues, style: {}, tracks: true }) } : {}),
  onChange(job) {
    if (['done', 'failed', 'cancelled'].includes(job.status)) done(job);
  },
});
queue.start({ id: 'motionweave', name: 'MotionWeave', path: root }, ask, { folder });
const result = await ended;
await queue.stopAll();
if (result.status !== 'done') {
  console.error(
    'EXPORT_ERROR: ' +
      String(result.error || '上游未完成导出')
        .split('\n')[0]
        .slice(0, 300)
  );
  process.exit(1);
}
await writeFile(
  join(folder, 'result.json'),
  JSON.stringify({ dir: dirname(result.out), outputs: result.outputs })
);
