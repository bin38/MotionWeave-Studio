import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, mkdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { Store } from '../src/store.mjs';
import { exportProject } from '../src/engines/index.mjs';
import { Workbenches } from '../src/workspace/workbenches.mjs';
import { bundleProject } from '../src/workspace/bundle.mjs';
import { restoreArchive } from '../src/interchange.mjs';
import { sourceRead, sourceWrite } from '../src/workspace/source-edits.mjs';
import { suggestSource } from '../src/workspace/source-assistant.mjs';
const run = promisify(execFile);
test('完整工程包恢复真实改动的镜头、分镜、标记 ID 和来源关系，但不会携带全局技能或自动信任代码', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'weave-bundle-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  await store.init();
  const [{ id }] = await store.list();
  const benches = new Workbenches({ store, renderer: exportProject });
  const original = (await store.read(id)).project;
  const { workbench: w } = await benches.create(original, { engine: 'openfilm', revision: 0 });
  const { sourceDirectory } = await benches.info(id, w.id);
  const before = await sourceRead({ rootDirectory: sourceDirectory, path: 'film.html' });
  const changed = before.text.replace('</title>', ' 二剪</title>');
  const suggested = await suggestSource({
    rootDirectory: sourceDirectory,
    path: 'film.html',
    expectedHash: before.hash,
    message: '更新片名',
    assistant: 'codex',
    signal: new AbortController().signal,
    cli: async () => ({
      reply: '已拟稿',
      ops: [{ type: 'replaceSource', find: '</title>', replacement: ' 二剪</title>' }],
    }),
  });
  assert.equal(suggested.text, changed);
  assert.equal((await sourceRead({ rootDirectory: sourceDirectory, path: 'film.html' })).text, before.text);
  await sourceWrite({
    rootDirectory: sourceDirectory,
    historyDirectory: path.join(dir, 'history'),
    path: 'film.html',
    expectedHash: before.hash,
    text: changed,
  });
  await mkdir(path.join(sourceDirectory, '.codex'));
  await writeFile(path.join(sourceDirectory, '.codex', 'config.toml'), 'private');
  const p = await store.mutate(id, 0, (s) => ({
    ...s.project,
    assets: s.project.assets.map((a) => ({ ...a, workbenchId: w.id })),
    markers: [{ id: 'marker-test', frame: 4, label: '保留编号', color: 'green' }],
    inOut: { start: 1, end: 5 },
    board: {
      cards: [
        {
          id: 'card-1',
          assetId: s.project.assets[0].id,
          title: '图',
          note: '开场',
          frames: 10,
          sourceStart: 0,
          x: 0.1,
          y: 0.8,
        },
      ],
    },
  }));
  const out = path.join(dir, 'result');
  await mkdir(out);
  const file = await bundleProject({ project: p, store, benches, directory: out });
  assert.ok(!(await run('unzip', ['-Z1', file.file])).stdout.includes('.codex'));
  const restored = await restoreArchive(createReadStream(file.file), store);
  assert.notEqual(restored.id, id);
  assert.deepEqual(restored.markers, p.markers);
  assert.deepEqual(restored.inOut, p.inOut);
  assert.equal(restored.board.cards[0].assetId, restored.assets[0].id);
  const nw = (await benches.list(restored.id)).workbenches[0];
  assert.ok(nw.trustRequired);
  assert.notEqual(nw.id, w.id);
  assert.equal(restored.assets[0].workbenchId, nw.id);
  const current = await benches.info(restored.id, nw.id);
  assert.equal(await readFile(path.join(current.sourceDirectory, 'film.html'), 'utf8'), changed);
  await assert.rejects(benches.open(restored.id, nw.id), /信任/);
  await assert.rejects(benches.renderReturn(restored, nw.id, 0), /信任/);
  await benches.trust(restored.id, nw.id);
  assert.equal((await benches.info(restored.id, nw.id)).meta.trustRequired, false);
  await assert.rejects(benches.info(restored.id, w.id), /不存在/);
});
