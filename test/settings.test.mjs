import test from 'node:test';
import assert from 'node:assert/strict';
import { newProject, applyEdit } from '../src/domain/index.mjs';
import { changeSettings, restoreTimeline, timelineSnapshot } from '../src/workspace/settings.mjs';
import {
  changeRange,
  editMarkers,
  rangeProject,
  restoreNavigation,
  boundedNavigation,
} from '../src/workspace/navigation.mjs';

function fixture() {
  let p = newProject({ id: 'test', name: '时间线' });
  p.assets.push({
    id: 'asset',
    kind: 'video',
    name: 'picture.mp4',
    durationSeconds: 10,
    durationFrames: 240,
  });
  p = applyEdit(p, { type: 'addAsset', assetId: 'asset', start: 0, sourceStart: 24, duration: 96 });
  p = applyEdit(p, { type: 'addMotion', text: '时间', start: 20, duration: 30 });
  return p;
}
test('转换工程帧率时保留秒数、源入点、字幕与标记；撤销可精确恢复', () => {
  let p = fixture();
  p = editMarkers(p, { op: 'add', frame: 24, label: '开场' });
  p = changeRange(p, { start: 12, end: 60 });
  const snapshot = timelineSnapshot(p);
  const converted = changeSettings(p, { width: 720, height: 1280, fps: 60 });
  assert.equal(converted.clips[0].duration, 240);
  assert.equal(converted.clips[0].sourceStart, 60);
  assert.equal(converted.assets[0].durationFrames, 600);
  assert.equal(converted.markers[0].frame, 60);
  assert.deepEqual(converted.inOut, { start: 30, end: 150 });
  assert.equal(converted.clips[1].pop.settleFrame, 18);
  const restored = restoreTimeline(converted, snapshot);
  assert.deepEqual(restored.clips, p.clips);
  assert.equal(restored.width, 1280);
  assert.equal(restored.fps, 24);
  assert.deepEqual(restoreTimeline(p, p.clips).clips, p.clips);
  assert.throws(() => changeSettings(p, { width: 721, height: 1280, fps: 60 }));
});
test('按入出点导出保留媒体裁切、动画相位、尾部空隙，原工程不变', () => {
  let p = fixture();
  p = editMarkers(p, { op: 'add', frame: 25, label: '点' });
  p = changeRange(p, { start: 22, end: 70 });
  const range = rangeProject(p);
  assert.equal(range.clips[0].sourceStart, 46);
  assert.equal(range.clips[0].duration, 48);
  assert.equal(range.clips[1].start, 0);
  assert.equal(range.clips[1].motionOffset, 2);
  assert.equal(range.markers[0].frame, 3);
  assert.equal(range.inOut, null);
  assert.deepEqual(p.inOut, { start: 22, end: 70 });
  assert.equal(p.clips[0].sourceStart, 24);
  const short = boundedNavigation({ ...p, clips: [] });
  assert.equal(short.inOut, null);
  let gaps = fixture();
  gaps.clips[0].duration = 10;
  gaps.clips[1].start = 80;
  gaps = changeRange(gaps, { start: 3, end: 50 });
  assert.equal(rangeProject(gaps).clips.at(-1).duration, 40);
  assert.equal(
    restoreNavigation(fixture(), { markers: [{ frame: 500, label: '后期备注' }] }).markers[0].frame,
    500
  );
});
