// Exercise the real media processor without touching personal footage or using a provider.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { startStudio } from '../src/server.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
process.env.PLAYWRIGHT_BROWSERS_PATH =
  process.env.MOTIONWEAVE_BROWSER_CACHE || path.join(root, '.motionweave', 'browsers');
const { chromium } = await import('playwright-core');
const exec = promisify(execFile),
  dir = await mkdtemp(path.join(tmpdir(), 'weave-ui-media-'));
let browser, server;
try {
  const wavVideo = path.join(dir, 'cut.mp4');
  await exec('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=192x128:rate=24:duration=1',
    '-f',
    'lavfi',
    '-i',
    'color=white:size=192x128:rate=24:duration=1',
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=if(between(t\\,0.5\\,1.5)\\,0\\,sin(t*220*2*PI)/4):s=48000:d=2',
    '-filter_complex',
    '[0:v][1:v]concat=n=2:v=1:a=0[v]',
    '-map',
    '[v]',
    '-map',
    '2:a',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    wavVideo,
  ]);
  server = await startStudio({ port: 0, dataDir: dir, provider: null });
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = async (url, data, raw = false) => {
    const r = await fetch(base + url, {
      method: 'POST',
      headers: {
        'X-MotionWeave': 'studio',
        'content-type': raw ? 'application/octet-stream' : 'application/json',
      },
      body: raw ? data : JSON.stringify(data),
    });
    const out = await r.json();
    assert.ok(r.ok, JSON.stringify(out));
    return out;
  };
  let p = await post('/api/projects', { name: '素材处理实测' });
  const api = '/api/projects/' + p.id;
  const read = async () => (await fetch(base + api)).json();
  p = await post(api + '/assets?revision=0&name=cut.mp4', await readFile(wavVideo), true);
  const source = p.assets[0].id;
  p = await post(api + '/edit', {
    revision: p.revision,
    ops: [
      { type: 'addAsset', assetId: source },
      { type: 'addTitle', text: '质感', duration: 24 },
    ],
  });
  const media = p.clips[0].id,
    title = p.clips[1].id;
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.MOTIONWEAVE_UI_CHROME_BIN || undefined,
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', async (r) => {
    if (r.status() >= 400 && r.url().includes('/api/'))
      console.error(r.status(), (await r.text()).slice(0, 200));
  });
  const $ = (id) => page.locator('#' + id),
    clip = (id) => page.locator('.clip[data-clip-id="' + id + '"]');
  const change = async (gesture) => {
    const rev = p.revision;
    await gesture();
    const until = Date.now() + 45000;
    do {
      p = await read();
      if (p.revision > rev) break;
      await new Promise((r) => setTimeout(r, 50));
    } while (Date.now() < until);
    assert.ok(p.revision > rev, '操作未提交');
    await page.waitForFunction(() => document.body.getAttribute('aria-busy') === 'false');
  };

  await page.goto(base + '/?project=' + p.id);
  await clip(title).click();
  await $('typography-box').locator('summary').click();
  await $('font-family').fill('Georgia');
  await $('font-weight').selectOption('400');
  await $('stroke-width').fill('3');
  await $('shadow-opacity').fill('70');
  await $('shadow-blur').fill('10');
  await $('shadow-offset').fill('6');
  await change(() => page.locator('#inspector button[type="submit"]').click());
  const paint = p.clips.find((c) => c.id === title).typography;
  assert.equal(paint.fontFamily, 'Georgia');
  assert.equal(paint.bold, false);
  assert.equal(paint.shadowOpacity, 0.7);
  const style = await page
    .locator('#scene [data-clip-id="' + title + '"]')
    .evaluate((e) => [e.style.fontFamily, e.style.fontWeight, e.style.webkitTextStroke, e.style.filter]);
  assert.match(style[0], /Georgia/);
  assert.equal(style[1], '400');
  assert.match(style[2], /6px/);
  assert.match(style[3], /drop-shadow/);
  await clip(media).click();
  for (const operation of ['speedRamp', 'blurRegion', 'shapeMask', 'dropShadow']) {
    await clip(media).click();
    await $('process-open').click();
    await $('process-operation').selectOption(operation);
    if (operation === 'speedRamp') {
      assert.ok(await $('ramp-plot').isVisible());
      await page.locator('[data-field=from]').fill('1');
      await page.locator('[data-field=to]').fill('2');
    } else {
      const area = $('process-media-frame');
      await page.waitForFunction(() => document.querySelector('#process-media-frame video')?.readyState >= 2);
      const r = await area.boundingBox();
      await page.mouse.move(r.x + r.width * 0.16, r.y + r.height * 0.2);
      await page.mouse.down();
      await page.mouse.move(r.x + r.width * 0.75, r.y + r.height * 0.68, { steps: 6 });
      await page.mouse.up();
      assert.ok(Math.abs(Number(await page.locator('[data-field=x]').inputValue()) - 16) < 2);
      if (operation !== 'blurRegion') await page.locator('[data-field=shape]').selectOption('ellipse');
      if (operation === 'shapeMask') await page.locator('[data-field=invert]').check();
    }
    await change(() => $('process-apply').click());
    const changed = p.clips.find((c) => c.id === media),
      asset = p.assets.find((a) => a.id === changed.assetId);
    assert.notEqual(asset.id, source, operation);
    assert.equal(asset.recipe.operation, operation);
    assert.ok(Number.isInteger(asset.durationFrames));
    const probe = JSON.parse(
      (
        await exec('ffprobe', [
          '-v',
          'error',
          '-show_entries',
          'stream=codec_type',
          '-of',
          'json',
          base + asset.url,
        ])
      ).stdout
    );
    assert.ok(probe.streams.some((s) => s.codec_type === 'audio'));
    await change(() => $('undo').click());
    assert.equal(p.clips.find((c) => c.id === media).assetId, source);
  }
  await $('process-open').click();
  await $('analysis-tools').locator('summary').click();
  const resFor = (k) =>
    page.waitForResponse(
      (r) => r.url().endsWith('/analyze-media') && JSON.parse(r.request().postData()).kind === k
    );
  const scopes = resFor('scopes');
  await $('analyze-scopes').click();
  assert.ok((await scopes).ok());
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('#analysis-images img')).length > 0 &&
      Array.from(document.querySelectorAll('#analysis-images img')).every((i) => i.complete && i.naturalWidth)
  );
  const sc = resFor('scenes');
  await $('analyze-scenes').click();
  const sceneResp = await sc;
  assert.ok(sceneResp.ok());
  assert.ok((await sceneResp.json()).points.some((q) => q.frame === 24));
  await page.locator('#analysis-points button').first().waitFor();
  const sil = resFor('silence');
  await $('analyze-silence').click();
  assert.ok((await sil).ok());
  await page.locator('#analysis-points button').first().waitFor();
  await change(() => $('analysis-mark').click());
  assert.deepEqual(
    p.markers.filter((m) => m.label.includes('停顿')).map((m) => m.frame),
    [12, 36]
  );
  await page.locator('[data-close="process-dialog"]').click();
  assert.deepEqual(errors, []);
  console.log(
    '真实浏览器通过：标题字体/字重/描边/阴影、速度曲线、画布选区拖绘、局部模糊/反向椭圆遮罩/几何投影；示波器、剪点、静音点和分析点转时间轴标记。四份处理结果均包含真实音轨，且可单步撤销。'
  );
} finally {
  await browser?.close();
  if (server) {
    server.closeAllConnections();
    server.close();
    await once(server, 'close');
  }
  await rm(dir, { recursive: true, force: true });
}
