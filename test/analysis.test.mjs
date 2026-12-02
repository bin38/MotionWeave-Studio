import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { inspectMedia, markAnalysis } from '../src/workspace/analysis.mjs';
import { Store } from '../src/store.mjs';
import { assertAssetReplacement } from '../src/workspace/media-limits.mjs';

test('实际解码输出4种源图示波，重复采样复用同一个不可变结果', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mw-scopes-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  await store.init();
  const [{ id }] = await store.list(),
    { project } = await store.read(id);
  const opts = { store, project, clipId: project.clips[0].id, at: 12, kind: 'scopes' };
  const sample = await inspectMedia(opts);
  assert.equal(sample.images.length, 4);
  assert.deepEqual(sample, await inspectMedia(opts));
  for (const image of sample.images) {
    const file = path.join(store.dir(id), ...image.url.split('/').slice(-3));
    assert.ok((await stat(file)).size > 100);
    assert.equal((await readFile(file)).subarray(1, 4).toString(), 'PNG');
  }
  const marked = markAnalysis(project, [{ label: '换镜', frame: 30 }]);
  assert.equal(marked.markers[0].frame, 30);
  assert.equal(project.markers, undefined);
  await assert.rejects(inspectMedia({ ...opts, at: 1000 }), /播放头/);
});
test('较短素材保护不同fps的撤销帧与尚未剪入时间轴的分镜引用', () => {
  const p = { fps: 60, clips: [], board: { cards: [] } },
    s = {
      project: p,
      undo: [{ fps: 24, clips: [], board: { cards: [{ assetId: 'a', sourceStart: 12, frames: 24 }] } }],
      redo: [],
    };
  assert.throws(() => assertAssetReplacement(s, { id: 'a', durationSeconds: 1, durationFrames: 60 }), /分镜/);
  assert.doesNotThrow(() => assertAssetReplacement(s, { id: 'a', durationSeconds: 1.5, durationFrames: 90 }));
});
