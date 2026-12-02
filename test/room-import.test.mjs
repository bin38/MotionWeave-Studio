import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store } from '../src/store.mjs';
import { newProject, applyEdit } from '../src/domain/index.mjs';
import { exportProject } from '../src/engines/index.mjs';
import { importRoom } from '../src/workspace/room-import.mjs';
const exec = promisify(execFile);
const backing = new URL('../assets/weave.mp4', import.meta.url);
async function setup(t, { proxy = false, sound = false } = {}) {
  const temp = await mkdtemp(path.join(tmpdir(), 'room-reimport-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const store = new Store(path.join(temp, 'store'));
  await mkdir(path.join(store.root, 'projects'), { recursive: true });
  const source = path.join(temp, 'native'),
    exp = path.join(temp, 'exports');
  await mkdir(source);
  await mkdir(exp);
  let p = newProject({ id: randomUUID(), name: '原始' });
  p.assets = [{ id: 'video', name: '测试.mp4', kind: 'video', durationFrames: 144 }];
  p = applyEdit(p, {
    type: 'addAsset',
    assetId: 'video',
    track: 'V1',
    start: 0,
    sourceStart: 12,
    duration: 96,
  });
  const parent = p.clips[0].id;
  if (proxy)
    p = applyEdit(p, {
      type: 'mediaStyle',
      clipId: parent,
      opacity: 0.75,
      scale: 1.2,
      x: 0.8,
      y: 0.5,
      volume: 0.5,
    });
  p = applyEdit(p, { type: 'addTitle', text: '字幕', track: 'V2', start: 56, duration: 14 });
  p.clips.at(-1).anchorId = parent;
  p = applyEdit(p, { type: 'addMotion', text: '关键词', track: 'V4', start: 30, duration: 18 });
  let movie = decodeURIComponent(backing.pathname);
  if (sound) {
    const joined = path.join(temp, 'with-audio.mp4');
    await exec('ffmpeg', [
      '-v',
      'error',
      '-i',
      movie,
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=6',
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-shortest',
      joined,
    ]);
    movie = joined;
  }
  const { file } = await exportProject({
    project: p,
    format: 'editroom',
    directory: exp,
    assetPath: () => movie,
  });
  await exec('unzip', ['-qo', file, '-d', source]);
  const fileName = path.join(source, 'Timeline.room');
  const room = JSON.parse(await readFile(fileName, 'utf8'));
  const map = JSON.parse(await readFile(path.join(source, 'motionweave-room-map.json'), 'utf8'));
  return {
    store,
    temp,
    rootDirectory: source,
    fileName,
    room,
    map,
    p,
    write: () => writeFile(fileName, JSON.stringify(room)),
  };
}
test('修改后的原生 .room 回流：保留素材入点、标题改字和整体弹词，切点右方字幕重绑', async (t) => {
  const f = await setup(t);
  const image = f.room.project.clips.find((c) => c.kind === 'video');
  const right = { ...image, id: randomUUID(), start: 2, sourceStart: 2.5, duration: 2 };
  image.duration = 2;
  f.room.project.clips.push(right);
  f.room.project.clips.find((c) => c.text?.string === '字幕').text.string = '在原生编辑器改的字';
  for (const c of f.room.project.clips.filter((c) => c.text?.string === '关键词')) {
    c.start += 0.25;
    c.text.string = '新弹词';
  }
  f.room.project.markers = [{ id: 'native-mark', name: '剪点', time: 2, tint: 'blue' }];
  f.room.project.inPoint = 0.25;
  f.room.project.outPoint = 3;
  await f.write();
  const result = await importRoom({ ...f, name: '原生修改结果' });
  assert.deepEqual(result.inOut, { start: 6, end: 72 });
  assert.deepEqual(result.markers, [{ id: 'native-mark', label: '剪点', frame: 48, color: 'blue' }]);
  assert.deepEqual(
    result.clips.filter((c) => c.kind === 'video').map((c) => [c.start, c.sourceStart, c.duration]),
    [
      [0, 12, 48],
      [48, 60, 48],
    ]
  );
  assert.equal(result.clips.find((c) => c.text === '在原生编辑器改的字').anchorId, right.id);
  const motion = result.clips.find((c) => c.text === '新弹词');
  assert.equal(motion.kind, 'motion');
  assert.equal(motion.start, 36);
  assert.equal(motion.duration, 18);
  assert.deepEqual(motion.pop, f.p.clips.at(-1).pop);
  assert.equal(result.assets.length, 1);
  assert.notEqual(result.assets[0].id, 'video');
  assert.deepEqual((await f.store.read(result.id)).project, result);
});
test('离线普通 Editroom 文件支持基础标题及视频，保留底色，返回新的私有工程', async (t) => {
  const f = await setup(t);
  await rm(path.join(f.rootDirectory, 'motionweave-room-map.json'));
  await rm(path.join(f.rootDirectory, 'motionweave.json'));
  f.room.project.clips = f.room.project.clips.filter(
    (c) => c.kind !== 'solid' && c.text?.string !== '关键词'
  );
  await f.write();
  const result = await importRoom(f);
  assert.equal(result.name, 'Timeline');
  assert.equal(result.clips.find((c) => c.text === '字幕').kind, 'title');
  assert.ok(result.assets.some((a) => a.kind === 'image' && a.name.includes('#000000')));
  assert.equal(result.assets.filter((a) => a.kind === 'video').length, 1);
  assert.deepEqual(result.skillIds, []);
  assert.deepEqual(result.messages, []);
});
test('拒绝外部路径、链接和不支持的效果，原项目和目标库均不被修改', async (t) => {
  const f = await setup(t);
  const raw = structuredClone(f.room.project);
  const reject = async (change, rx) => {
    f.room.project = structuredClone(raw);
    change(f.room.project);
    await f.write();
    const before = await readFile(f.fileName);
    await assert.rejects(importRoom(f), rx);
    assert.deepEqual(await readFile(f.fileName), before);
    assert.deepEqual(await readdir(path.join(f.store.root, 'projects')), []);
  };
  await reject((p) => (p.assets[0].relativePath = '../outside.mp4'), /超出/);
  await symlink(f.temp, path.join(f.rootDirectory, 'escaped'));
  await reject((p) => (p.assets[0].relativePath = 'escaped/file.mp4'), /符号链接/);
  await reject((p) => (p.clips.find((c) => c.kind === 'video').speed = 2), /speed/);
  await reject(
    (p) => (p.clips.find((c) => c.kind === 'video').transitionIn = { kind: 'wipe', duration: 0.4 }),
    /transitionIn/
  );
  await reject(
    (p) => (p.clips.find((c) => c.kind === 'text').text.fontName = 'bad;url(unsupported)'),
    /字体/
  );
  await reject((p) => (p.clips.find((c) => c.kind === 'video').start = 0.21), /帧边界/);
  await assert.rejects(importRoom({ ...f, roomFile: '../unsafe.room' }), /超出/);
});

test('真实半透明代理与链接音轨原位修改后回流，保留原素材、入点、构图和音量，仅烘焙一次', async (t) => {
  const f = await setup(t, { proxy: true, sound: true });
  const proxy = f.room.project.clips.find((c) => c.kind === 'video');
  const linked = f.room.project.clips.find((c) => c.kind === 'audio');
  assert.ok(proxy.dropShadow?.opacity === 0);
  assert.notEqual(proxy.assetID, linked.assetID);
  // Native user shortens the end without changing the linked pair's placement.
  proxy.duration = linked.duration = 3.5;
  await f.write();
  const result = await importRoom(f);
  assert.equal(result.assets.length, 1);
  const video = result.clips.find((c) => c.kind === 'video');
  assert.equal(video.duration, 84);
  assert.equal(video.sourceStart, 12);
  assert.equal(video.opacity, 0.75);
  assert.deepEqual([video.scale, video.x, video.y, video.volume], [1.2, 0.8, 0.5, 0.5]);
  const before = await f.store.list();
  const proxyAsset = f.room.project.assets.find((a) => a.id === proxy.assetID);
  await writeFile(path.join(f.rootDirectory, proxyAsset.relativePath), Buffer.from('changed'));
  await assert.rejects(importRoom(f), /代理已被替换/);
  assert.deepEqual(await f.store.list(), before);
});

test('原生标志和音画链接回流保留原时差，解除 native link 后回流同步解除', async (t) => {
  const f = await setup(t);
  const root = path.join(f.temp, 'mixed');
  await mkdir(root);
  const sound = path.join(root, 'voice.wav');
  await exec('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=300:duration=1',
    '-ar',
    '48000',
    sound,
  ]);
  let p = newProject({ id: randomUUID(), name: '轨道状态' });
  p.assets = [
    { id: 'v', kind: 'video', name: 'source.mp4', durationFrames: 144 },
    { id: 'a', kind: 'audio', name: 'voice.wav', durationFrames: 24 },
  ];
  p = applyEdit(p, { type: 'addAsset', assetId: 'v', start: 0, duration: 12 });
  p = applyEdit(p, { type: 'addAsset', assetId: 'a', start: 4, duration: 12 });
  p = applyEdit(p, { type: 'linkClips', clipIds: p.clips.map((c) => c.id) });
  p = applyEdit(p, { type: 'trackState', track: 'A1', solo: true });
  p = applyEdit(p, { type: 'trackState', track: 'V1', hidden: true, locked: true });
  const { file } = await exportProject({
    project: p,
    format: 'editroom',
    assetPath: (a) => (a.id === 'a' ? sound : decodeURIComponent(backing.pathname)),
    directory: root,
  });
  const source = path.join(root, 'expanded');
  await mkdir(source);
  await exec('unzip', ['-qo', file, '-d', source]);
  const recovered = await importRoom({ store: f.store, rootDirectory: source });
  assert.deepEqual(recovered.trackStates, p.trackStates);
  assert.deepEqual(
    recovered.clips.map((c) => [c.start, c.linkGroup]),
    p.clips.map((c) => [c.start, c.linkGroup])
  );
  const roomFile = path.join(source, 'Timeline.room'),
    room = JSON.parse(await readFile(roomFile));
  for (const c of room.project.clips) delete c.linkID;
  room.project.audioTracks.find((track) => track.solo).solo = false;
  await writeFile(roomFile, JSON.stringify(room));
  const unlinked = await importRoom({ store: f.store, rootDirectory: source });
  assert.ok(!unlinked.clips.some((c) => c.linkGroup));
  assert.ok(!unlinked.trackStates.A1);
});
