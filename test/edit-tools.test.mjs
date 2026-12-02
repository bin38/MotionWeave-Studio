import test from 'node:test';
import assert from 'node:assert/strict';
import { applyEdit, localChat, newProject, validateInterchangeTimeline } from '../src/domain/index.mjs';

function project() {
  const p = newProject({ id: 'cutting', name: '剪辑测试' });
  p.assets = [
    { id: 'v', kind: 'video', durationFrames: 200 },
    { id: 'a', kind: 'audio', durationFrames: 200 },
    { id: 'i', kind: 'image' },
  ];
  return p;
}
const media = (p, id, start, duration, extra = {}) =>
  applyEdit(p, { type: 'addAsset', assetId: id, start, duration, ...extra });
const title = (p, text, start, duration, extra = {}) =>
  applyEdit(p, { type: 'addTitle', text, start, duration, ...extra });
function follow(p, sourceId, op) {
  const next = applyEdit(p, op);
  next.clips.at(-1).anchorId = sourceId;
  return next;
}
const snapshot = (p) => validateInterchangeTimeline(p, p.clips);

test('刀切音视频按源入点切开，静态图片与静态标题保持画面', () => {
  for (const kind of ['a', 'v', 'i', 't']) {
    const original =
      kind === 't'
        ? title(project(), '标题', 8, 25)
        : media(project(), kind, 8, 25, { sourceStart: kind === 'i' ? 0 : 15 });
    const clip = original.clips[0];
    const cut = applyEdit(original, { type: 'split', clipId: clip.id, at: 22 });
    assert.deepEqual(
      cut.clips.map((c) => [c.start, c.duration]),
      [
        [8, 14],
        [22, 11],
      ]
    );
    assert.equal(cut.clips[0].id, clip.id);
    assert.notEqual(cut.clips[1].id, clip.id);
    assert.equal(cut.clips[1].sourceStart, { v: 29, a: 29, i: 0, t: undefined }[kind]);
    assert.deepEqual(snapshot(cut), cut.clips);
    assert.equal(original.clips.length, 1);
    for (const at of [8, 33, 0, -1, 8.3])
      assert.throws(() => applyEdit(original, { type: 'split', clipId: clip.id, at }));
  }
});

test('切分源会重新绑定剪点右侧字幕，跨越剪点的字幕及弹词保留相位', () => {
  let p = media(project(), 'a', 10, 30, { sourceStart: 20 });
  const parent = p.clips[0].id;
  p = follow(p, parent, { type: 'addTitle', track: 'V2', text: '字幕', start: 11, duration: 25 });
  p = follow(p, parent, { type: 'addMotion', track: 'V3', text: '弹字', start: 12, duration: 10 });
  p = follow(p, parent, { type: 'addTitle', track: 'V4', text: '右侧', start: 24, duration: 9 });
  const before = structuredClone(p);
  const cut = applyEdit(p, { type: 'split', clipId: parent, at: 15 });
  const right = cut.clips.find((c) => c.kind === 'audio' && c.start === 15);
  assert.equal(right.sourceStart, 25);
  assert.equal(cut.clips.find((c) => c.text === '右侧').anchorId, right.id);
  assert.deepEqual(
    cut.clips.filter((c) => c.text === '字幕').map((c) => [c.start, c.duration, c.anchorId]),
    [
      [11, 4, parent],
      [15, 21, right.id],
    ]
  );
  const splitWords = cut.clips.filter((c) => c.text === '弹字');
  assert.deepEqual(
    splitWords.map((c) => [c.start, c.duration, c.motionOffset || 0]),
    [
      [12, 3, 0],
      [15, 7, 3],
    ]
  );
  const again = applyEdit(cut, { type: 'split', clipId: splitWords[1].id, at: 17 });
  assert.equal(again.clips.find((c) => c.text === '弹字' && c.start === 17).motionOffset, 5);
  assert.deepEqual(snapshot(again), again.clips);
  assert.deepEqual(before, p);
});

test('复制源片段连同绑定内容并分配唯一 ID；冲突不留下半份工程', () => {
  let p = media(project(), 'v', 3, 16, { sourceStart: 4 });
  const parent = p.clips[0].id;
  p = follow(p, parent, { type: 'addTitle', text: '同步', track: 'V2', start: 7, duration: 8 });
  p = media(p, 'i', 29, 5);
  const copy = applyEdit(p, { type: 'duplicate', clipId: parent });
  const last = copy.clips.slice(-2);
  assert.equal(last[0].start, 34);
  assert.equal(last[0].sourceStart, 4);
  assert.equal(last[1].start, 38);
  assert.equal(last[1].anchorId, last[0].id);
  assert.deepEqual(snapshot(copy), copy.clips);
  assert.throws(() => applyEdit(p, { type: 'duplicate', clipId: parent, start: 22 }), /已有片段/);
  const blocked = title(p, '挡住复制的字幕', 40, 3);
  assert.throws(() => applyEdit(blocked, { type: 'duplicate', clipId: parent }), /已有片段/);
  assert.equal(blocked.clips.length, 4);
});

test('波纹删除只平移该轨及绑定字幕并保留原有空隙，关闭空隙一次收拢整个后段', () => {
  let p = media(project(), 'a', 3, 10);
  const gone = p.clips[0].id;
  p = follow(p, gone, { type: 'addTitle', text: '一起删除', start: 5, duration: 2 });
  p = media(p, 'a', 17, 10, { sourceStart: 40 });
  const kept = p.clips.at(-1).id;
  p = follow(p, kept, { type: 'addTitle', text: '一起移动', start: 21, duration: 4 });
  p = media(p, 'v', 5, 10);
  p = media(p, 'a', 32, 10, { sourceStart: 100 });
  const compact = applyEdit(p, { type: 'rippleDelete', clipId: gone });
  assert.ok(!compact.clips.some((c) => c.text === '一起删除'));
  assert.deepEqual(
    compact.clips.filter((c) => c.kind === 'audio').map((c) => [c.start, c.sourceStart]),
    [
      [7, 40],
      [22, 100],
    ]
  );
  assert.equal(compact.clips.find((c) => c.text === '一起移动').start, 11);
  assert.equal(compact.clips.find((c) => c.kind === 'video').start, 5);
  const closed = applyEdit(compact, { type: 'closeGap', clipId: kept });
  assert.deepEqual(
    closed.clips.filter((c) => c.kind === 'audio').map((c) => c.start),
    [0, 15]
  );
  assert.equal(closed.clips.find((c) => c.text === '一起移动').start, 4);
  assert.throws(() => applyEdit(closed, { type: 'closeGap', clipId: kept }), /没有空隙/);
  assert.deepEqual(snapshot(closed), closed.clips);
});

test('波纹删除若与其他源的覆盖字幕冲突，整步拒绝', () => {
  let p = media(project(), 'a', 0, 15);
  const gone = p.clips[0].id;
  p = media(p, 'a', 15, 10);
  const next = p.clips.at(-1);
  p = follow(p, next.id, { type: 'addTitle', text: '绑定', start: 17, duration: 7 });
  p = title(p, '独立标题', 2, 5);
  assert.throws(() => applyEdit(p, { type: 'rippleDelete', clipId: gone }), /已有片段/);
  assert.equal(p.clips.length, 4);
});

test('媒体音量、静音及画面属性经复制、分割、交换保持，拒绝跨类型或超限字段', () => {
  const p = media(project(), 'v', 0, 30);
  const id = p.clips[0].id;
  const style = { volume: 1.7, muted: true, opacity: 0.4, scale: 1.4, x: 0.2, y: 0.8 };
  const changed = applyEdit(p, { type: 'mediaStyle', clipId: id, ...style });
  for (const c of applyEdit(changed, { type: 'split', clipId: id, at: 9 }).clips) {
    for (const [k, v] of Object.entries(style)) assert.equal(c[k], v);
  }
  assert.deepEqual(snapshot(changed), changed.clips);
  for (const bad of [
    { volume: 2.1 },
    { muted: 1 },
    { opacity: -0.1 },
    { scale: 0 },
    { x: 2 },
    { gainDB: 0 },
    {},
  ]) {
    assert.throws(() => applyEdit(p, { type: 'mediaStyle', clipId: id, ...bad }));
  }
  const picture = media(project(), 'i', 0, 4),
    audio = media(project(), 'a', 0, 4),
    text = title(project(), 'a', 0, 4);
  assert.throws(
    () => applyEdit(picture, { type: 'mediaStyle', clipId: picture.clips[0].id, muted: true }),
    /图片/
  );
  assert.throws(() => applyEdit(audio, { type: 'mediaStyle', clipId: audio.clips[0].id, scale: 2 }), /音频/);
  assert.throws(
    () => applyEdit(text, { type: 'mediaStyle', clipId: text.clips[0].id, volume: 0.5 }),
    /请选择/
  );
  assert.throws(() => validateInterchangeTimeline(audio, [{ ...audio.clips[0], scale: 1.5 }]), /音频/);
  assert.ok(!('muted' in p.clips[0]));
});

test('中文离线指令与按钮共用编辑操作并尊重绝对播放头', () => {
  const p = media(project(), 'v', 3, 15);
  const id = p.clips[0].id;
  for (const [cmd, op] of [
    ['在播放头分割', { type: 'split', clipId: id, at: 10 }],
    ['在第9帧处分割片段', { type: 'split', clipId: id, at: 9 }],
    ['波纹删除选中片段', { type: 'rippleDelete', clipId: id }],
    ['关闭前方空隙', { type: 'closeGap', clipId: id }],
    ['复制选中片段到轨道末尾', { type: 'duplicate', clipId: id }],
    ['把音量设为75%', { type: 'mediaStyle', clipId: id, volume: 0.75 }],
    ['取消静音', { type: 'mediaStyle', clipId: id, muted: false }],
  ])
    assert.deepEqual(localChat(p, cmd, id, 10).ops, [op], cmd);
  assert.deepEqual(localChat(p, '在播放头分割', id, 0).ops, []);
});
