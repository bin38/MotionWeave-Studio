import test from 'node:test';
import assert from 'node:assert/strict';
import { newProject, applyEdit, validateInterchangeTimeline } from '../src/domain/index.mjs';
import { editBoard, restoreBoard } from '../src/domain/board.mjs';
import { sampleMotion } from '../web/motion-curve.js';
import { changeSettings, restoreTimeline, timelineSnapshot } from '../src/workspace/settings.mjs';
import { rangeProject } from '../src/workspace/navigation.mjs';
function seed() {
  return newProject({ id: 'board', name: '分镜' });
}
const key = (frame, scale, ease = 'linear') => ({
  frame,
  x: 0.2,
  y: 0.5,
  scale,
  opacity: 1,
  rotation: 0,
  ease,
});
test('关键帧在拖动、分割、选区、画幅帧率互转和往返交换时保持时序', () => {
  let p = applyEdit(seed(), { type: 'addTitle', text: '动画', start: 12, duration: 36 });
  const id = p.clips[0].id,
    keys = [key(0, 1), key(10, 2, 'hold'), key(20, 1, 'smooth')];
  p = applyEdit(p, { type: 'keyframes', clipId: id, keys });
  assert.equal(sampleMotion(keys, 5).scale, 1.5);
  assert.equal(sampleMotion(keys, 15).scale, 2);
  assert.equal(sampleMotion(keys, 20).scale, 1);
  assert.equal(sampleMotion(keys, -1).scale, 1);
  const divided = applyEdit(p, { type: 'split', clipId: id, at: 18 });
  assert.equal(divided.clips[1].motionOffset, 6);
  assert.equal(
    sampleMotion(divided.clips[1].keyframes, divided.clips[1].motionOffset + 3).scale,
    sampleMotion(keys, 9).scale
  );
  assert.deepEqual(validateInterchangeTimeline(p, p.clips)[0].keyframes, keys);
  assert.equal(rangeProject({ ...p, inOut: { start: 20, end: 40 } }).clips[0].motionOffset, 8);
  assert.deepEqual(
    changeSettings(p, { width: 720, height: 1280, fps: 48 }).clips[0].keyframes.map((k) => k.frame),
    [0, 20, 40]
  );
  assert.throws(() => applyEdit(p, { type: 'keyframes', clipId: id, keys: [key(1, 1), key(1, 2)] }));
});
test('分镜画布支持独立排列、移位与按序装配，不覆盖手剪，完整快照可撤销', () => {
  let p = seed();
  p.assets = [{ id: 'media', kind: 'image' }];
  p = editBoard(p, { type: 'add', title: '开场', assetId: 'media', frames: 25 });
  p = editBoard(p, { type: 'add', title: '结束', frames: 10, note: '镜头说明' });
  const before = timelineSnapshot(p);
  const c = p.board.cards[1];
  p = applyEdit(p, { type: 'boardCard', action: 'move', cardId: c.id, index: 0, x: 0.8, y: 0.2 });
  assert.equal(p.board.cards[0].title, '结束');
  p = editBoard(p, { type: 'assemble' });
  assert.deepEqual(
    p.clips.map((c) => [c.track, c.start, c.duration]),
    [
      ['V2', 0, 10],
      ['V1', 10, 25],
      ['V2', 10, 25],
    ]
  );
  assert.deepEqual(
    restoreTimeline(p, before).board.cards.map((c) => c.title),
    ['开场', '结束']
  );
  assert.deepEqual(restoreBoard(p, p.board).cards, p.board.cards);
  assert.throws(() => restoreBoard(p, { cards: [{ ...c, assetId: 'foreign' }] }));
});
