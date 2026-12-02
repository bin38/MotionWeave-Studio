import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { writeEditroom } from '../src/engines/editroom.mjs';

const run = promisify(execFile);
const helper =
  process.env.MOTIONWEAVE_EDITROOM_RENDER_BIN ||
  fileURLToPath(new URL('../.motionweave-tools/EditroomRender', import.meta.url));
const skip =
  process.platform !== 'darwin' || !existsSync(helper) ? '需要 macOS 和已构建的可选原生渲染器' : false;

test('Editroom 原生导出读取裁切后的视频、弹字原生曲线和定时音轨', { skip, timeout: 60000 }, async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'mw-native-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await mkdir(join(folder, 'assets'));
  // Only the blue second of this video should be on the timeline.
  await run('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=red:s=320x180:r=24:d=0.5',
    '-f',
    'lavfi',
    '-i',
    'color=blue:s=320x180:r=24:d=1',
    '-filter_complex',
    '[0:v][1:v]concat=n=2:v=1:a=0',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    join(folder, 'assets/media-0001.mp4'),
  ]);
  await run('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=330:duration=1:sample_rate=48000',
    join(folder, 'assets/media-0002.wav'),
  ]);
  const assets = [
    {
      id: 'v',
      nativeId: randomUUID(),
      kind: 'video',
      name: 'source.mp4',
      file: 'assets/media-0001.mp4',
      seconds: 1.5,
      width: 320,
      height: 180,
      fps: 24,
      hasAudio: false,
    },
    {
      id: 'a',
      nativeId: randomUUID(),
      kind: 'audio',
      name: 'source.wav',
      file: 'assets/media-0002.wav',
      seconds: 1,
      width: 0,
      height: 0,
      fps: 0,
      hasAudio: true,
    },
  ];
  const p = {
    width: 320,
    height: 180,
    fps: 24,
    assets,
    clips: [
      { id: 'clip-v', assetId: 'v', kind: 'video', track: 'V1', start: 0, duration: 24, sourceStart: 12 },
      { id: 'clip-a', assetId: 'a', kind: 'audio', track: 'A1', start: 6, duration: 12, sourceStart: 2 },
      {
        id: 'clip-t',
        kind: 'motion',
        track: 'V2',
        effect: 'pop',
        text: 'TEST',
        fontSize: 32,
        x: 0.5,
        y: 0.3,
        color: '#7CE6FA',
        start: 0,
        duration: 24,
        pop: { from: 0.5, peak: 1.55, peakFrame: 3, settleFrame: 7 },
      },
    ],
  };
  await writeEditroom(p, folder, new Map(assets.map((a) => [a.id, a])));
  const out = join(folder, 'result.mp4'),
    room = join(folder, 'Timeline.room');
  await run(helper, [room, out], { timeout: 30000 });
  const { stdout: info } = await run('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'stream=codec_type,width,height,nb_frames,avg_frame_rate',
    '-of',
    'json',
    out,
  ]);
  const streams = JSON.parse(info).streams;
  assert.deepEqual(streams.map((s) => s.codec_type).sort(), ['audio', 'video']);
  const v = streams.find((s) => s.codec_type === 'video');
  assert.deepEqual([v.width, v.height, v.nb_frames, v.avg_frame_rate], [320, 180, '24', '24/1']);
  const { stdout: rgb } = await run(
    'ffmpeg',
    ['-v', 'error', '-i', out, '-map', '0:v', '-an', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'],
    { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 }
  );
  assert.ok(rgb[2] > 160 && rgb[0] < 65, '应取源入点之后的蓝色画面');
  function textWidth(frame) {
    let left = 320,
      right = -1;
    for (let y = 6; y < 108; y++)
      for (let x = 0; x < 320; x++) {
        const i = (180 * 320 * frame + y * 320 + x) * 3;
        if (rgb[i] > 65 && rgb[i + 1] > 140 && rgb[i + 2] > 150 && rgb[i + 1] - rgb[i] > 35) {
          left = Math.min(left, x);
          right = Math.max(right, x);
        }
      }
    return right - left + 1;
  }
  const small = textWidth(0),
    peak = textWidth(3),
    settled = textWidth(7);
  assert.ok(
    small > 8 && peak > 1.3 * settled && settled > 1.5 * small,
    '应按自定义倍率弹入和回落：' + [small, peak, settled].join(',')
  );
  const { stdout: pcm } = await run(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      out,
      '-map',
      '0:a',
      '-af',
      'apad',
      '-t',
      '1',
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
  const rms = (a, b) => {
    let sum = 0;
    for (let i = a; i < b; i++) sum += pcm.readFloatLE(i * 4) ** 2;
    return Math.sqrt(sum / (b - a));
  };
  assert.ok(
    rms(500, 1200) < 0.005 && rms(3000, 5000) > 0.02 && rms(6700, 7400) < 0.005,
    '音频应只在设定区间内有声'
  );
  await assert.rejects(run(helper, [room, out]), /新的 MP4/);
  const raw = JSON.parse(await readFile(room, 'utf8'));
  raw.project.assets[0].path = raw.project.assets[0].relativePath = '../elsewhere.mp4';
  await writeFile(room, JSON.stringify(raw));
  await assert.rejects(run(helper, [room, join(folder, 'blocked.mp4')]), /assets/);
});

test(
  'portable Editroom proxy preserves transparency over lower video, original linked audio and trimmed source',
  { skip, timeout: 60000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'mw-proxy-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const { exportProject } = await import('../src/engines/index.mjs');
    const source = join(dir, 'color.mp4');
    await run('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=128x96:r=24:d=1',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      source,
    ]);
    const red = join(dir, 'red.png');
    await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=128x96', '-frames:v', '1', red]);
    const p = {
      name: 'Overlay',
      width: 128,
      height: 96,
      fps: 24,
      assets: [
        { id: 'b', name: 'color.mp4', kind: 'video' },
        { id: 'r', name: 'red.png', kind: 'image' },
      ],
      clips: [
        { id: 'rclip', assetId: 'r', kind: 'video', track: 'V1', start: 0, duration: 12 },
        {
          id: 'bclip',
          assetId: 'b',
          kind: 'video',
          track: 'V2',
          start: 0,
          duration: 12,
          sourceStart: 4,
          opacity: 0.5,
          volume: 0.4,
        },
      ],
    };
    const { file } = await exportProject({
      project: p,
      format: 'editroom',
      directory: dir,
      assetPath: (a) => (a.id === 'r' ? red : source),
    });
    const content = join(dir, 'unzipped');
    await mkdir(content);
    await run('unzip', ['-q', file, '-d', content]);
    const { project: room } = JSON.parse(await readFile(join(content, 'Timeline.room'), 'utf8'));
    const part = room.clips.find((c) => c.kind === 'video'),
      linked = room.clips.find((c) => c.kind === 'audio');
    assert.equal(part.sourceStart, 0);
    assert.equal(linked.sourceStart, 4 / 24);
    assert.notEqual(part.assetID, linked.assetID);
    const out = join(dir, 'result.mp4');
    await run(helper, [join(content, 'Timeline.room'), out]);
    const { stdout: rgb } = await run(
      'ffmpeg',
      [
        '-v',
        'error',
        '-ss',
        '0.2',
        '-i',
        out,
        '-vf',
        'crop=2:2:64:48,format=rgb24',
        '-frames:v',
        '1',
        '-f',
        'rawvideo',
        '-',
      ],
      { encoding: 'buffer' }
    );
    assert.ok(
      rgb[0] > 80 && rgb[2] > 80 && rgb[1] < 70,
      '透明上层必须与红色底层共同可见：' + [...rgb.subarray(0, 3)]
    );
  }
);

test(
  '原生 CLI 对标题按帧采样位置、缩放、旋转、透明度和 hold，右半刀切延续原相位',
  { skip, timeout: 60000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'mw-keys-test-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const makeKey = (frame, x, y, scale, opacity, rotation, ease) => ({
      frame,
      x,
      y,
      scale,
      opacity,
      rotation,
      ease,
    });
    const keys = [
      makeKey(0, 0.25, 0.25, 0.6, 0.4, 0, 'linear'),
      makeKey(6, 0.5, 0.5, 1, 1, 90, 'hold'),
      makeKey(14, 0.75, 0.7, 1.3, 0.6, 0, 'smooth'),
      makeKey(23, 0.55, 0.3, 1, 1, -45, 'linear'),
    ];
    const text = {
      id: 't',
      track: 'V2',
      kind: 'title',
      start: 0,
      duration: 24,
      fontSize: 20,
      text: 'MOTION',
      color: '#ffffff',
      keyframes: keys,
    };
    async function sample(name, clips) {
      const work = join(dir, name);
      await mkdir(work);
      await writeEditroom({ width: 240, height: 160, fps: 24, clips }, work, new Map(), {
        nativeExtensions: true,
      });
      const file = join(work, 'out.mp4');
      await run(helper, [join(work, 'Timeline.room'), file]);
      const { stdout } = await run(
        'ffmpeg',
        ['-v', 'error', '-i', file, '-map', '0:v', '-pix_fmt', 'gray', '-f', 'rawvideo', '-'],
        { encoding: 'buffer', maxBuffer: 2000000 }
      );
      return Array.from({ length: 24 }, (_, f) => {
        let x0 = 9999,
          x1 = -1,
          y0 = 9999,
          y1 = -1,
          max = 0;
        for (let y = 0; y < 160; y++)
          for (let x = 0; x < 240; x++) {
            const v = stdout[(f * 160 + y) * 240 + x];
            max = Math.max(max, v);
            if (v > 60) {
              x0 = Math.min(x0, x);
              x1 = Math.max(x1, x);
              y0 = Math.min(y0, y);
              y1 = Math.max(y1, y);
            }
          }
        return { x: (x1 + x0) / 2, y: (y1 + y0) / 2, w: x1 - x0, h: y1 - y0, max };
      });
    }
    const base = await sample('one', [text]),
      split = await sample('two', [
        { ...text, duration: 4 },
        { ...text, id: 'right', start: 4, duration: 20, motionOffset: 4 },
      ]);
    for (let f = 0; f < 24; f++)
      for (const k of ['x', 'y', 'w', 'h'])
        assert.ok(Math.abs(base[f][k] - split[f][k]) <= 2, '切分后第' + f + '帧的' + k + '不应重新起动');
    assert.ok(base[0].x < 70 && base[0].max < 160);
    assert.ok(base[6].h > base[6].w * 2);
    assert.equal(base[12].x, base[6].x);
    assert.ok(base[14].x > 170 && base[14].max < 210);
    assert.ok(base[23].x < 145);
  }
);
