import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { newProject, applyEdit, validateInterchangeTimeline } from '../src/domain/index.mjs';
import { typographyStyle } from '../src/domain/title-style.mjs';
import { Store } from '../src/store.mjs';
import { exportProject } from '../src/engines/index.mjs';
import { importRoom } from '../src/workspace/room-import.mjs';
import { titlePage } from '../src/engines/openfilm.mjs';
import { titlePaint } from '../web/title-paint.js';

const exec = promisify(execFile);
const type = {
  fontFamily: 'Georgia',
  bold: false,
  outlineColor: '#00CFAF',
  outlineWidth: 5,
  shadowColor: '#EE2277',
  shadowOpacity: 0.95,
  shadowBlur: 4,
  shadowOffsetY: 18,
};
function make() {
  const p = newProject({ id: 'test', name: '排版' });
  return applyEdit(p, {
    type: 'addTitle',
    text: 'GLYPH',
    typography: type,
    fontSize: 120,
    color: '#FFF444',
    duration: 30,
  });
}
test('标题排版可局部修改、默认兼容、撤销副本与动画关键帧独立', () => {
  const p = make(),
    clip = p.clips[0];
  assert.deepEqual(clip.typography, type);
  const q = applyEdit(p, { type: 'style', clipId: clip.id, typography: { bold: true, shadowOpacity: 0.4 } });
  assert.equal(q.clips[0].typography.fontFamily, 'Georgia');
  assert.equal(q.clips[0].typography.bold, true);
  assert.equal(clip.typography.bold, false);
  assert.equal(clip.typography.shadowOpacity, 0.95);
  assert.deepEqual(validateInterchangeTimeline(q, q.clips), q.clips);
  const legacy = { ...clip };
  delete legacy.typography;
  assert.ok(!('typography' in validateInterchangeTimeline(p, [legacy])[0]));
  assert.equal(titlePaint(legacy).fontWeight, '700');
  assert.equal(titlePaint(clip).webkitTextStroke, '10px #00CFAF');
  assert.match(titlePage(p, clip, true), /text-shadow:0px 18px/);
  const keys = [
    { frame: 0, x: 0.36, y: 0.55, rotation: 0, scale: 1, opacity: 1, ease: 'linear' },
    { frame: 6, x: 0.4, y: 0.52, rotation: 18, scale: 1.4, opacity: 0.8, ease: 'hold' },
  ];
  const keyed = applyEdit(q, { type: 'keyframes', clipId: clip.id, keys });
  assert.deepEqual(keyed.clips[0].typography, q.clips[0].typography);
  assert.match(titlePage(keyed, keyed.clips[0]), /18px 2px rgba\(238,34,119,0.4\)/);
});
test('排版参数校验拒绝 CSS 注入和无效颜色/数值', () => {
  for (const bad of [
    {},
    { fontFamily: 'x";background:url(https://example.invalid)' },
    { bold: 0 },
    { outlineWidth: 31 },
    { shadowOpacity: 1.01 },
    { shadowBlur: -1 },
    { shadowOffsetY: 81 },
    { outlineColor: 'red' },
    { shadowColor: 'var(--a)' },
    { other: true },
  ]) {
    assert.throws(() => typographyStyle(bad));
    assert.throws(() => applyEdit(make(), { type: 'style', clipId: 'clip-1', typography: bad }));
  }
  assert.throws(() => titlePage(make(), { ...make().clips[0], typography: { fontFamily: 'bad</style>' } }));
});
test('三种编辑工程保留排版；Editroom 描边/阴影由1080p点单位折返实际像素', async (t) => {
  const temp = await mkdtemp(path.join(tmpdir(), 'mw-type-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const p = make(),
    store = new Store(path.join(temp, 'data'));
  await mkdir(path.join(store.root, 'projects'), { recursive: true });
  for (const format of ['editroom', 'openfilm', 'openmotion']) {
    const dir = path.join(temp, format);
    await mkdir(dir);
    const out = await exportProject({
      project: p,
      format,
      directory: dir,
      assetPath: () => {
        throw Error('unexpected media');
      },
    });
    const zip = JSON.parse((await exec('unzip', ['-p', out.file, 'motionweave.json'])).stdout);
    assert.deepEqual(zip.clips[0].typography, type);
    if (format === 'editroom') {
      await exec('unzip', ['-qo', out.file, '-d', dir]);
      const room = JSON.parse(await readFile(path.join(dir, 'Timeline.room'), 'utf8'));
      const s = room.project.clips.find((c) => c.kind === 'text').text;
      assert.equal(s.fontName, 'Georgia');
      assert.equal(s.bold, false);
      assert.equal(s.outline.width, 7.5);
      assert.equal(s.shadow.distance, 27);
      assert.equal(s.shadow.blur, 6);
      assert.equal(s.shadow.opacity, 0.95);
      const restored = await importRoom({ store, rootDirectory: dir });
      assert.deepEqual(restored.clips[0].typography, type);
      s.fontName = 'Helvetica';
      s.bold = true;
      s.shadow.distance = 12;
      await writeFile(path.join(dir, 'Timeline.room'), JSON.stringify(room));
      const nativeChange = await importRoom({ store, rootDirectory: dir });
      assert.deepEqual(
        [
          nativeChange.clips[0].typography.fontFamily,
          nativeChange.clips[0].typography.bold,
          nativeChange.clips[0].typography.shadowOffsetY,
        ],
        ['Helvetica', true, 8]
      );
    } else {
      const html = (
        await exec('unzip', ['-p', out.file, format === 'openmotion' ? 'index.html' : 'shot-1.html'])
      ).stdout;
      assert.match(html, /font-family:'Georgia'/);
      assert.match(html, /font-weight:400/);
      assert.match(html, /-webkit-text-stroke:10px #00CFAF/);
      assert.match(html, /238,34,119,0.95/);
    }
  }
});
