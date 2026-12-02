import test from 'node:test';
import assert from 'node:assert/strict';
import { applyEdit, newProject, validateInterchangeTimeline } from '../src/domain/index.mjs';
import {
  assertUnlocked,
  trackEffects,
  validateTrackStates,
  validateLinkGroups,
} from '../src/domain/tracks.mjs';
import { authorCues } from '../src/domain/captions.mjs';

function sample() {
  let p = newProject({ id: 'project-x', name: '音画' });
  p.assets = [
    { id: 'video', kind: 'video', durationFrames: 600 },
    { id: 'voice', kind: 'audio', durationFrames: 240 },
    { id: 'photo', kind: 'image' },
  ];
  p = applyEdit(p, { type: 'addAsset', assetId: 'video', start: 20, duration: 48 });
  p = applyEdit(p, { type: 'addAsset', assetId: 'voice', start: 24, duration: 36 });
  p = applyEdit(p, { type: 'addTitle', text: '跟随口播', start: 30, duration: 8, track: 'V3' });
  p.clips.at(-1).anchorId = p.clips[1].id;
  return p;
}
test('静音、独听、隐藏和锁定使用同一规则，互相独立，保留片段内容', () => {
  let p = sample();
  const before = structuredClone(p.clips);
  p = applyEdit(p, { type: 'trackState', track: 'V1', hidden: true, solo: true });
  assert.deepEqual(trackEffects(p, 'V1'), { visible: false, audible: true, locked: false });
  assert.deepEqual(trackEffects(p, 'A1'), { visible: true, audible: false, locked: false });
  p = applyEdit(p, { type: 'trackState', track: 'V1', muted: true, locked: true });
  assert.deepEqual(trackEffects(p, 'V1'), { visible: false, audible: false, locked: true });
  p = applyEdit(p, { type: 'trackState', track: 'A1', solo: true });
  assert.equal(trackEffects(p, 'A1').audible, true);
  p = applyEdit(p, {
    type: 'trackState',
    track: 'V1',
    hidden: false,
    muted: false,
    solo: false,
    locked: false,
  });
  assert.ok(!p.trackStates.V1);
  assert.deepEqual(p.clips, before);
  for (const state of [{ A1: { hidden: true } }, { V9: {} }, { V1: { muted: 1 } }, { V1: { gain: 1 } }]) {
    assert.throws(() => validateTrackStates(state));
  }
});
test('轨道锁覆盖源和目标轨、子字幕的间接变化、分割与逐字字幕批量导入', () => {
  const initial = sample(),
    [video, audio, cue] = initial.clips;
  const p = applyEdit(initial, { type: 'trackState', track: 'V3', locked: true });
  for (const op of [
    { type: 'trim', clipId: cue.id, duration: 2 },
    { type: 'remove', clipId: cue.id },
    { type: 'split', clipId: cue.id, at: 31 },
    { type: 'move', clipId: video.id, track: 'V3', start: 100 },
    { type: 'move', clipId: audio.id, start: 50 },
    { type: 'remove', clipId: audio.id },
    { type: 'duplicate', clipId: audio.id, start: 100 },
  ])
    assert.throws(
      () => applyEdit(p, op),
      (e) => e.status === 409
    );
  assert.throws(() => assertUnlocked(p, { ...p, clips: p.clips.filter((c) => c.id !== cue.id) }), /锁定/);
  let target = applyEdit(initial, { type: 'remove', clipId: cue.id });
  target = applyEdit(target, { type: 'trackState', track: 'V3', locked: true });
  assert.throws(
    () =>
      authorCues(target, audio.id, {
        fps: 24,
        frames: 36,
        lines: [{ text: '字', start: 2, end: 8, chars: [{ text: '字', index: 0, start: 2, end: 8 }] }],
        keywords: [],
      }),
    /锁定/
  );
  assert.deepEqual(p.clips, initial.clips);
});
test('链接音画连同绑定字幕原子移动，相对偏移、原始入点与其它轨保留', () => {
  const initial = sample(),
    [video, audio, cue] = initial.clips;
  const p = applyEdit(initial, { type: 'linkClips', clipIds: [video.id, audio.id] });
  const link = p.clips[0].linkGroup;
  assert.ok(link);
  assert.equal(link, p.clips[1].linkGroup);
  const q = applyEdit(p, { type: 'moveLinked', clipId: audio.id, start: 54 });
  assert.deepEqual(
    q.clips.map((c) => c.start),
    [50, 54, 60]
  );
  assert.deepEqual(
    q.clips.map((c) => c.sourceStart),
    initial.clips.map((c) => c.sourceStart)
  );
  assert.deepEqual(validateInterchangeTimeline(q, q.clips), q.clips);
  const blocked = applyEdit(p, { type: 'addTitle', text: '挡住字幕', track: 'V3', start: 60, duration: 12 });
  assert.throws(() => applyEdit(blocked, { type: 'moveLinked', clipId: audio.id, start: 54 }), /已有片段/);
  const locked = applyEdit(p, { type: 'trackState', track: 'V3', locked: true });
  assert.throws(() => applyEdit(locked, { type: 'moveLinked', clipId: video.id, start: 50 }), /锁定/);
  assert.throws(() => applyEdit(p, { type: 'moveLinked', clipId: audio.id, start: 0 }), /起始帧/);
  assert.equal(blocked.clips.find((c) => c.id === cue.id).start, 30);
  const un = applyEdit(q, { type: 'unlinkClips', clipIds: [audio.id] });
  assert.ok(!un.clips.some((c) => c.linkGroup));
});
test('拒绝无效链接组或其他工程ID，单片分割与复制不产生假链接，删除解除剩余一侧', () => {
  let p = sample();
  const [v, a, caption] = p.clips;
  assert.throws(() => applyEdit(p, { type: 'linkClips', clipIds: [v.id, caption.id] }), /视频片段/);
  assert.throws(() => applyEdit(p, { type: 'linkClips', clipIds: [v.id, 'other'] }), /不属于/);
  p = applyEdit(p, { type: 'linkClips', clipIds: [v.id, a.id] });
  let q = applyEdit(p, { type: 'split', clipId: v.id, at: 34 });
  assert.equal(q.clips.filter((c) => c.linkGroup).length, 2);
  assert.doesNotThrow(() => validateLinkGroups(q));
  q = applyEdit(p, { type: 'duplicate', clipId: a.id, start: 90 });
  assert.equal(q.clips.filter((c) => c.linkGroup).length, 2);
  q = applyEdit(p, { type: 'rippleDelete', clipId: a.id });
  assert.ok(!q.clips.some((c) => c.linkGroup));
  const aLocked = applyEdit(p, { type: 'trackState', track: 'A1', locked: true });
  assert.throws(() => applyEdit(aLocked, { type: 'remove', clipId: v.id }), /锁定/);
  assert.throws(() => validateInterchangeTimeline(p, [p.clips[0]]), /每组/);
});
