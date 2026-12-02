import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/store.mjs';
import { processMedia } from '../src/workspace/media-lab.mjs';

const execute = promisify(execFile);
const run = (bin, args, options = {}) =>
  execute(bin, args, { timeout: 20000, killSignal: 'SIGKILL', ...options });
async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'weave-lab-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  await store.init();
  let p = await store.create('媒体处理');
  const id = randomUUID(),
    name = id + '.mp4',
    file = path.join(store.dir(p.id), 'media', name);
  await run('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=red:s=128x96:r=24:d=1[a];color=blue:s=128x96:r=24:d=1[b];[a][b]concat=n=2:v=1:a=0',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=2',
    '-c:v',
    'libx264',
    '-r',
    '24',
    '-threads',
    '1',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    '-y',
    file,
  ]);
  p = await store.mutate(p.id, p.revision, (s) => ({
    ...s.project,
    assets: [
      {
        id,
        name: '红蓝.mp4',
        kind: 'video',
        width: 128,
        height: 96,
        durationFrames: 48,
        durationSeconds: 2,
        url: '/api/projects/' + p.id + '/media/' + name,
      },
    ],
    clips: [
      { id: 'main-clip', kind: 'video', track: 'V1', assetId: id, sourceStart: 6, start: 0, duration: 36 },
    ],
  }));
  const apply = (operation, parameters = {}, project = p) =>
    processMedia({ store, project, clipId: 'main-clip', operation, parameters, signal: t.signal });
  return { store, p, dir, apply };
}
const selected = (p) => p.clips.find((c) => c.id === 'main-clip');
const selectedAsset = (p) => p.assets.find((a) => a.id === selected(p).assetId);
async function rgb(file, seconds = 0) {
  const { stdout } = await run(
    'ffmpeg',
    [
      '-v',
      'error',
      '-ss',
      String(seconds),
      '-i',
      file,
      '-an',
      '-vf',
      'scale=2:2,format=rgb24',
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-',
    ],
    { encoding: 'buffer' }
  );
  return [...stdout.subarray(0, 3)];
}
async function energy(file, sec) {
  const { stdout } = await run(
    'ffmpeg',
    [
      '-v',
      'error',
      '-ss',
      String(sec),
      '-i',
      file,
      '-vn',
      '-t',
      '0.025',
      '-ac',
      '1',
      '-ar',
      '8000',
      '-f',
      'f32le',
      '-',
    ],
    { encoding: 'buffer' }
  );
  let e = 0;
  for (let i = 0; i < stdout.length; i += 4) e += stdout.readFloatLE(i) ** 2;
  return Math.sqrt(e / (stdout.length / 4));
}
async function reset(store, p) {
  return store.mutate(p.id, p.revision, (s) => ({ ...s.project, ...s.undo.pop() }));
}
test('固定变速按源入点生成实际画面和声音，保留原源及撤销快照', { timeout: 30000 }, async (t) => {
  const { store, p, apply } = await fixture(t);
  const current = await apply('speed', { rate: 2 });
  assert.equal(selected(current).duration, 18);
  assert.equal(selectedAsset(current).recipe.sources[0].sourceStart, 6);
  const f = store.assetPath(current, selectedAsset(current));
  assert.ok((await rgb(f, 0.1))[0] > 180);
  assert.ok((await rgb(f, 0.5))[2] > 180);
  assert.ok((await energy(f, 0.3)) > 0.05);
  assert.deepEqual((await reset(store, current)).clips, p.clips);
});
test('倒放同时反转有限视频帧与音频采样，保存后可撤销', { timeout: 30000 }, async (t) => {
  const { store, p, apply } = await fixture(t);
  const q = await apply('reverse', {}),
    f = store.assetPath(q, selectedAsset(q));
  assert.ok((await rgb(f, 0.1))[2] > 180);
  assert.ok((await rgb(f, 1.2))[0] > 180);
  assert.ok((await energy(f, 0.2)) > 0.05);
  assert.deepEqual((await reset(store, q)).clips, p.clips);
});
test('定格产生真实源帧的静态素材', { timeout: 30000 }, async (t) => {
  const { store, apply } = await fixture(t);
  const q = await apply('freeze', { frame: 24, frames: 30 });
  assert.equal(selected(q).duration, 30);
  assert.equal(selectedAsset(q).kind, 'image');
  assert.ok((await rgb(store.assetPath(q, selectedAsset(q))))[2] > 180);
});
test('标准化、音频淡入淡出和音频拆轨输出真实波形，单次撤销恢复旧剪辑', async (t) => {
  const { store, p, apply } = await fixture(t);
  let q = await apply('audioFade', { inFrames: 8, outFrames: 8 }),
    f = store.assetPath(q, selectedAsset(q));
  assert.ok((await energy(f, 0.005)) < 0.025);
  assert.ok((await energy(f, 0.4)) > 0.08);
  assert.ok((await energy(f, 1.45)) < 0.025);
  q = await reset(store, q);
  q = await apply('normalize', { targetLufs: -14 }, q);
  assert.ok((await energy(store.assetPath(q, selectedAsset(q)), 0.6)) > 0.1);
  q = await reset(store, q);
  q = await apply('detachAudio', {}, q);
  assert.ok(selected(q).muted);
  assert.equal(q.clips.length, 2);
  const a = q.clips.find((c) => c.kind === 'audio');
  assert.equal(a.start, 0);
  assert.equal(a.duration, 36);
  assert.ok(
    (await energy(
      store.assetPath(
        q,
        q.assets.find((m) => m.id === a.assetId)
      ),
      0.3
    )) > 0.08
  );
  q = await reset(store, q);
  assert.deepEqual(q.clips, p.clips);
});
test('统一调色、换底、LUT 以真实像素比较，非法操作不会制造文件', async (t) => {
  const { store, p, apply } = await fixture(t);
  let q = await apply('color', { saturation: 0 }),
    rgb1 = await rgb(store.assetPath(q, selectedAsset(q)), 0.25);
  assert.ok(Math.max(...rgb1) - Math.min(...rgb1) < 8);
  q = await reset(store, q);
  q = await apply('chromaKey', { color: '#FF0000', background: '#00FF00', similarity: 0.2, blend: 0 }, q);
  const color = await rgb(store.assetPath(q, selectedAsset(q)), 0.25);
  assert.ok(color[1] > 180 && color[0] < 70, color.join(','));
  q = await reset(store, q);
  const cube = 'LUT_3D_SIZE 2\n' + Array(8).fill('0 0 1').join('\n');
  q = await apply('lut', { name: 'blue', cube }, q);
  assert.ok((await rgb(store.assetPath(q, selectedAsset(q)), 0.3))[2] > 180);
  await assert.rejects(apply('lut', { cube: 'LUT_3D_SIZE 2\nmovie=/tmp/file' }, q), /LUT/);
  const counts = await readdir(path.join(store.dir(q.id), 'media'));
  await assert.rejects(apply('speed', { rate: 0 }, q));
  await assert.rejects(apply('color', { filter: 'arbitrary' }, q));
  assert.equal((await readdir(path.join(store.dir(q.id), 'media'))).length, counts.length);
});
test('相邻剪辑的叠化实际在重叠处混合画面和声音，原源片段可以撤销', async (t) => {
  const { store, p, apply } = await fixture(t);
  const c = selected(p);
  const before = await store.mutate(p.id, p.revision, (s) => ({
    ...s.project,
    width: 128,
    height: 96,
    clips: [
      { ...c, sourceStart: 0, duration: 24 },
      { ...c, id: 'next-clip', start: 24, sourceStart: 24, duration: 24 },
    ],
  }));
  const q = await apply('transition', { kind: 'dissolve', frames: 12 }, before);
  assert.equal(q.clips.length, 1);
  assert.equal(selected(q).duration, 36);
  const f = store.assetPath(q, selectedAsset(q));
  const mid = await rgb(f, 0.75);
  assert.ok(mid[0] > 70 && mid[2] > 70 && mid[1] < 60, mid.join(','));
  assert.ok((await rgb(f, 0.1))[0] > 190);
  assert.ok((await rgb(f, 1.2))[2] > 190);
  assert.ok((await energy(f, 0.6)) > 0.03);
  const undone = await reset(store, q);
  assert.deepEqual(undone.clips, before.clips);
});

test('连续速度曲线使画面与音频共用时码，保留原源裁切且改变音高', async (t) => {
  const { store, p } = await fixture(t),
    source = store.assetPath(p, p.assets[0]);
  await run('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=red:s=128x96:r=24:d=1.5[a];color=blue:s=128x96:r=24:d=1.5[b];[a][b]concat=n=2:v=1:a=0',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=48000:cl=mono:d=1.5[a];sine=frequency=440:sample_rate=48000:duration=1.5[b];[a][b]concat=n=2:v=0:a=1',
    '-c:v',
    'libx264',
    '-threads',
    '1',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    '-y',
    source,
  ]);
  const base = await store.mutate(p.id, p.revision, (s) => ({
    ...s.project,
    assets: [{ ...s.project.assets[0], durationFrames: 72, durationSeconds: 3 }],
    clips: [{ ...s.project.clips[0], sourceStart: 12, duration: 48 }],
  }));
  let q = base;
  for (const ease of ['linear', 'smooth']) {
    q = await processMedia({
      store,
      project: q,
      clipId: 'main-clip',
      operation: 'speedRamp',
      parameters: { from: 0.5, to: 2.5, ease },
    });
    const f = store.assetPath(q, selectedAsset(q));
    assert.equal(selected(q).duration, 32);
    const { stdout: video } = await run(
      'ffmpeg',
      ['-v', 'error', '-i', f, '-vf', 'scale=2:2,format=rgb24', '-an', '-f', 'rawvideo', '-'],
      { encoding: 'buffer' }
    );
    assert.equal(video.length / 12, 32);
    let blue = 0;
    while (blue < 32 && video[blue * 12] > video[blue * 12 + 2]) blue++;
    const { stdout: audio } = await run(
      'ffmpeg',
      ['-v', 'error', '-i', f, '-map', '0:a:0', '-ar', '16000', '-ac', '1', '-f', 'f32le', '-'],
      { encoding: 'buffer' }
    );
    let onset = 0;
    while (onset < audio.length / 4 && Math.abs(audio.readFloatLE(onset * 4)) < 0.025) onset++;
    // Independent integration of the requested speed curve predicts when the
    // source's red/blue and silence/tone boundary (one second after the trim) lands.
    let predicted = 0,
      distance = 0;
    for (let i = 0; i <= 32000; i++) {
      const u = i / 32000,
        v = 0.5 + 2 * (ease === 'linear' ? u : 3 * u * u - 2 * u * u * u);
      distance += (v * (32 / 24)) / 32000;
      if (distance >= 1) {
        predicted = (u * 32) / 24;
        break;
      }
    }
    assert.ok(Math.abs(onset / 16000 - predicted) < 0.015, [ease, onset / 16000, predicted].join(' / '));
    assert.ok(
      Math.abs(blue / 24 - onset / 16000) <= 1 / 24 + 0.005,
      [ease, blue / 24, onset / 16000].join(' / ')
    );
    assert.ok(blue > 16, '前段慢、后段快，应在中点以后切换到蓝色');
    let crossings = 0;
    const middle = 1.17,
      span = 0.06;
    for (let i = Math.floor((middle - span / 2) * 16000); i < Math.floor((middle + span / 2) * 16000); i++) {
      if (audio.readFloatLE(i * 4) <= 0 && audio.readFloatLE((i + 1) * 4) > 0) crossings++;
    }
    const progress = middle / (32 / 24),
      speed = 0.5 + 2 * (ease === 'smooth' ? progress ** 2 * (3 - 2 * progress) : progress);
    assert.ok(Math.abs(crossings / span - 440 * speed) < 36, '加速后音高应随速率改变');
    t.diagnostic(
      ease +
        ' 曲线：预测边界 ' +
        predicted.toFixed(3) +
        ' 秒，蓝色首帧 ' +
        blue +
        '，音频起音 ' +
        (onset / 16000).toFixed(3) +
        ' 秒，尾段音高 ' +
        Math.round(crossings / span) +
        ' Hz'
    );
    q = await reset(store, q);
  }
});
test('局部模糊只影响矩形内；椭圆遮罩与偏移柔影按像素合成到底色', async (t) => {
  const { store, p, dir } = await fixture(t);
  const id = randomUUID(),
    name = id + '.png',
    file = path.join(store.dir(p.id), 'media', name);
  await run('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    "nullsrc=s=128x96,geq=r='if(mod(floor(X/4)+floor(Y/4),2),255,0)':g='if(mod(floor(X/4)+floor(Y/4),2),255,0)':b='if(mod(floor(X/4)+floor(Y/4),2),255,0)'",
    '-frames:v',
    '1',
    '-y',
    file,
  ]);
  let q = await store.mutate(p.id, p.revision, (s) => ({
    ...s.project,
    assets: [
      ...s.project.assets,
      {
        id,
        name: 'checker.png',
        kind: 'image',
        url: '/api/projects/' + p.id + '/media/' + name,
        width: 128,
        height: 96,
      },
    ],
    clips: [{ ...s.project.clips[0], sourceStart: 0, assetId: id }],
  }));
  const runOp = async (operation, parameters) =>
    processMedia({ store, project: q, clipId: 'main-clip', operation, parameters });
  const raw = async () =>
    (
      await run(
        'ffmpeg',
        [
          '-v',
          'error',
          '-i',
          store.assetPath(q, selectedAsset(q)),
          '-frames:v',
          '1',
          '-pix_fmt',
          'rgb24',
          '-f',
          'rawvideo',
          '-',
        ],
        { encoding: 'buffer' }
      )
    ).stdout;
  const pixel = (b, x, y) => [...b.subarray((y * 128 + x) * 3, (y * 128 + x) * 3 + 3)];
  q = await runOp('blurRegion', { x: 0.25, y: 0.25, w: 0.5, h: 0.5, radius: 5 });
  let img = await raw();
  const inner = [],
    outer = [];
  for (let y = 36; y < 60; y++)
    for (let x = 44; x < 76; x++) {
      inner.push(pixel(img, x, y)[0]);
      outer.push(pixel(img, x - 44, y - 36)[0]);
    }
  assert.ok(Math.max(...inner) - Math.min(...inner) < 28);
  assert.ok(Math.max(...outer) - Math.min(...outer) > 215);
  q = await reset(store, q);
  q = await runOp('shapeMask', { shape: 'ellipse', x: 0.25, y: 0.25, w: 0.5, h: 0.5, background: '#00FF00' });
  img = await raw();
  assert.ok(pixel(img, 33, 25)[1] > 210 && pixel(img, 33, 25)[0] < 30);
  assert.ok(Math.abs(pixel(img, 64, 48)[1] - pixel(img, 64, 48)[0]) < 20);
  q = await reset(store, q);
  q = await runOp('dropShadow', {
    shape: 'rectangle',
    x: 0.25,
    y: 0.25,
    w: 0.3,
    h: 0.4,
    dx: 0.22,
    dy: 0.05,
    blur: 3,
    opacity: 0.85,
    color: '#000000',
    background: '#FFFFFF',
  });
  img = await raw();
  assert.ok(pixel(img, 81, 46)[1] < 95, '偏移影子应明显覆盖白底');
  assert.ok(pixel(img, 112, 46)[1] > 230, '远离影子保持白底');
  assert.ok(
    Array.from({ length: 20 }, (_, i) => pixel(img, 89 + i, 46)[1]).some((v) => v > 100 && v < 215),
    '投影边缘需要有渐变'
  );
  await assert.rejects(runOp('shapeMask', { x: 0.8, w: 0.5 }), /区域/);
});
