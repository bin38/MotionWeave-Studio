// Browser acceptance of desktop cuts and the corresponding saved project.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { startStudio } from '../src/server.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
process.env.PLAYWRIGHT_BROWSERS_PATH =
  process.env.MOTIONWEAVE_BROWSER_CACHE || path.join(root, '.motionweave', 'browsers');
const { chromium } = await import('playwright-core');
const dataDir = await mkdtemp(path.join(tmpdir(), 'motionweave-edits-'));
let server, browser;
try {
  server = await startStudio({ dataDir, port: 0, provider: null });
  const base = 'http://127.0.0.1:' + server.address().port;
  const { projects } = await (await fetch(base + '/api/projects')).json();
  const url = base + '/api/projects/' + projects[0].id;
  const read = async () => (await fetch(url)).json();
  let p = await read();
  const original = p.clips.find((c) => c.track === 'V1');
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.MOTIONWEAVE_UI_CHROME_BIN || undefined,
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('response', async (r) => {
    if (r.status() >= 400 && r.url().includes('/api/'))
      console.error(r.status(), r.url(), (await r.text().catch(() => '')).slice(0, 200));
  });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base + '/?project=' + p.id);
  const button = (id) => page.locator('#' + id);
  const clip = (id) => page.locator('.clip[data-clip-id="' + id + '"]');
  async function change(gesture, timeout = 15000) {
    const revision = p.revision;
    await gesture();
    await page.waitForFunction(
      async ({ url, revision }) => (await (await fetch(url)).json()).revision > revision,
      { url, revision },
      { timeout }
    );
    await page.waitForFunction(() => document.body.getAttribute('aria-busy') === 'false');
    p = await read();
  }
  async function seek(frame) {
    const lane = await page.locator('.ruler-line').boundingBox();
    const scale = Math.max(
      p.fps * 4,
      Math.ceil(Math.max(...p.clips.map((c) => c.start + c.duration)) / p.fps) * p.fps
    );
    await page.mouse.click(lane.x + (frame / scale) * lane.width, lane.y + 10);
  }
  async function drag(locator, dx, dy) {
    const box = await locator.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 8 });
    await page.mouse.up();
  }
  await clip(original.id).waitFor({ state: 'visible' });
  await button('commands-open').waitFor({ state: 'visible' });
  await page.waitForFunction(() => !document.querySelector('#commands-open').disabled);
  await page.keyboard.press('Control+k');
  await button('command-query').fill('示波');
  assert.ok(await page.getByRole('option', { name: /查看当前帧示波器/ }).isDisabled());
  assert.match(await button('command-results').textContent(), /选择/);
  await page.keyboard.press('Escape');
  await clip(original.id).click();
  await page.keyboard.press('Control+k');
  await button('command-query').fill('示波');
  await page.keyboard.press('Enter');
  assert.ok(await button('process-dialog').evaluate((d) => d.open));
  assert.ok(await button('analysis-tools').evaluate((d) => d.open));
  assert.ok(await button('analyze-scopes').evaluate((b) => document.activeElement === b));
  await page.locator('[data-close="process-dialog"]').click();
  await button('commands-open').click();
  await button('command-query').fill('导出音频');
  await page.keyboard.press('Enter');
  assert.equal(await button('export-format').inputValue(), 'wav');
  await page.locator('[data-close="export-dialog"]').click();
  await clip(original.id).click();
  await seek(24);
  await change(() => button('cut-split').click());
  let video = p.clips.filter((c) => c.track === 'V1').sort((a, b) => a.start - b.start);
  assert.deepEqual(
    video.map((c) => [c.start, c.duration, c.sourceStart]),
    [
      [0, 24, 0],
      [24, 120, 24],
    ]
  );
  const right = video[1].id;
  await clip(right).click();
  const lane = await page.locator('.lane[data-track="V1"]').boundingBox();
  await change(() => drag(clip(right).locator('.start'), (lane.width * 8) / 144, 0));
  assert.deepEqual(
    p.clips.filter((c) => c.id === right).map((c) => [c.start, c.duration, c.sourceStart]),
    [[32, 112, 32]]
  );
  await change(() => button('cut-gap').click());
  assert.equal(p.clips.find((c) => c.id === right).start, 24);
  await change(() => button('cut-duplicate').click());
  assert.equal(p.clips.filter((c) => c.track === 'V1').length, 3);
  await clip(original.id).click();
  await change(() => button('cut-ripple').click());
  assert.equal(p.clips.find((c) => c.id === right).start, 0);
  await change(() => button('undo').click());
  assert.ok(p.clips.find((c) => c.id === original.id));
  await clip(right).click();
  await button('media-scale').fill('125');
  await button('media-volume').fill('145');
  await button('media-opacity').fill('75');
  await button('media-muted').check();
  await change(() => page.locator('#inspector button[type="submit"]').click());
  assert.deepEqual(
    [p.clips.find((c) => c.id === right).volume, p.clips.find((c) => c.id === right).opacity],
    [1.45, 0.75]
  );
  const props = await page
    .locator('#scene [data-clip-id="' + right + '"]')
    .evaluate((v) => ({ muted: v.muted, opacity: v.style.opacity, transform: v.style.transform }));
  assert.equal(props.muted, true);
  assert.equal(props.opacity, '0.75');
  assert.ok(props.transform.includes('1.25'));
  const text = p.clips.find((c) => c.text === '光的轨迹');
  await clip(text.id).click();
  await button('clip-text').focus();
  await page.keyboard.type('sg');
  assert.equal((await read()).revision, p.revision);
  const stage = await page.locator('#stage').boundingBox();
  const textObject = page.locator('#scene [data-clip-id="' + text.id + '"]');
  await change(() => drag(textObject, stage.width * 0.08, stage.height * 0.05));
  const nextText = p.clips.find((c) => c.id === text.id);
  assert.ok(Math.abs(nextText.x - text.x - 0.08) < 0.004);
  assert.ok(Math.abs(nextText.y - text.y - 0.05) < 0.004);
  await textObject.dblclick();
  const inline = page.getByRole('textbox', { name: '在画布上修改文字' });
  await inline.fill('波光');
  await change(() => inline.press('Enter'));
  assert.equal(p.clips.find((c) => c.id === text.id).text, '波光');
  await change(() => drag(page.locator('.scale-grip'), 18, 12));
  assert.ok(p.clips.find((c) => c.id === text.id).fontSize > text.fontSize);
  await button('format').click();
  await button('size-preset').selectOption('720x1280');
  await button('project-fps').selectOption('30');
  await change(() => page.locator('#settings-form button[type="submit"]').click());
  assert.deepEqual([p.width, p.height, p.fps], [720, 1280, 30]);
  const rect = await button('stage').boundingBox();
  assert.ok(Math.abs(rect.width / rect.height - 720 / 1280) < 0.01);
  await change(() => button('undo').click());
  assert.deepEqual([p.width, p.height, p.fps], [1280, 720, 24]);
  await seek(10);
  await change(() => page.keyboard.press('i'));
  assert.equal(p.inOut.start, 10);
  await seek(29);
  await change(() => page.keyboard.press('o'));
  assert.deepEqual(p.inOut, { start: 10, end: 30 });
  await page.keyboard.press('Escape');
  await button('marks-open').click();
  await button('mark-label').fill('镜头交界');
  await button('mark-color').selectOption('blue');
  await change(() => button('mark-submit').click());
  assert.ok(p.markers.some((m) => m.frame === 29 && m.color === 'blue' && m.label === '镜头交界'));
  await page.getByRole('button', { name: '修改标记 镜头交界' }).click();
  await button('mark-label').fill('镜头定位');
  await change(() => button('mark-submit').click());
  assert.equal(p.markers[0].label, '镜头定位');
  await page.locator('[data-close="marks-dialog"]').click();
  await button('export-open').click();
  await button('export-format').selectOption('srt');
  assert.ok(await button('export-submit').isDisabled());
  await button('export-format').selectOption('openfilm');
  await button('export-range').check();
  await button('export-submit').click();
  const rangeDownload = page.waitForEvent('download');
  await page.locator('#export-result a').click();
  const zip = path.join(dataDir, 'selection.zip');
  await (await rangeDownload).saveAs(zip);
  const saved = JSON.parse((await exec('unzip', ['-p', zip, 'motionweave.json'])).stdout);
  assert.equal(Math.max(...saved.clips.map((c) => c.start + c.duration)), 20);
  assert.equal(saved.markers[0].frame, 19);
  await page.locator('[data-close="export-dialog"]').click();
  await button('marks-open').click();
  await change(() => button('range-clear').click());
  assert.equal(p.inOut, null);
  await change(() => page.getByRole('button', { name: '移除标记 镜头定位' }).click());
  assert.equal(p.markers.length, 0);
  await page.locator('[data-close="marks-dialog"]').click();
  if (process.env.MOTIONWEAVE_EDITOR_SCREENSHOT) {
    await clip(right).click();
    await seek(p.clips.find((c) => c.id === right).start + 30);
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('#scene video')).some((v) => !v.hidden && v.readyState >= 2)
    );
    await page.screenshot({ path: process.env.MOTIONWEAVE_EDITOR_SCREENSHOT });
  }
  await page.locator('#tab-native').click();
  const selector = button('wb-engine');
  await page.waitForFunction(() => document.querySelector('#wb-engine')?.options.length === 3);
  for (const engine of ['openfilm', 'openmotion', 'editroom']) {
    await page.waitForFunction(() => document.body.getAttribute('aria-busy') === 'false');
    await selector.selectOption(engine);
    await button('wb-create').click();
    const card = page
      .locator('.wb-card')
      .filter({
        has: page.locator('small', {
          hasText: engine === 'editroom' ? 'Editroom' : engine === 'openfilm' ? 'OpenFilm' : 'OpenMotion',
        }),
      })
      .first();
    await card.waitFor({ state: 'visible' });
    const download = page.waitForEvent('download');
    await card.getByRole('button', { name: '下载源码' }).click();
    assert.ok((await download).suggestedFilename().endsWith('.zip'));
    if (engine === 'openfilm') {
      const chooser = page.waitForEvent('filechooser');
      await card.getByRole('button', { name: '上传成片' }).click();
      const picker = await chooser;
      await change(() => picker.setFiles(path.join(root, 'assets/weave.mp4')));
      assert.equal(p.assets.at(-1).sourceFormat, engine);
      if (process.env.MOTIONWEAVE_TEST_RENDER_RETURN === '1') {
        await change(() => card.getByRole('button', { name: '渲染回素材库' }).click(), 180000);
        assert.equal(p.assets.at(-1).sourceFormat, engine);
      }
    }
    const openBrowser =
      (engine === 'openfilm' && process.env.MOTIONWEAVE_TEST_OPEN_STUDIO === '1') ||
      (engine === 'openmotion' && process.env.MOTIONWEAVE_TEST_OPENMOTION === '1');
    if (openBrowser) {
      await card.getByRole('button', { name: '工作台内打开' }).click();
      await page.locator('#studio-dialog[open]').waitFor({ timeout: 90000 });
      const external = await button('studio-window').getAttribute('href');
      assert.match(external, /^http:\/\/(127\.0\.0\.1|localhost):/);
      if (await page.locator('#studio-frame-host iframe').count()) {
        const frame = page.frameLocator('#studio-frame-host iframe');
        await frame.locator('body').waitFor({ timeout: 90000 });
        await frame.locator('body *').first().waitFor({ state: 'attached' });
        console.log(engine + ' 沙箱内已显示原生界面');
      } else {
        assert.ok(await button('studio-frame-state').textContent());
        console.log(engine + ' 原生界面按嵌入策略提供独立窗口');
      }
      await page.getByRole('button', { name: '返回统一工作台' }).click();
      await page.waitForFunction(() => !document.querySelector('#studio-frame-host iframe'));
      const popup = page.waitForEvent('popup');
      await card.getByRole('button', { name: '独立窗口 ↗' }).click();
      const native = await popup;
      await native.waitForURL(/^http:\/\/(127\.0\.0\.1|localhost):/, { timeout: 90000 });
      await native.locator('body').waitFor();
      assert.ok((await fetch(native.url())).ok);
      await native.close();
      console.log(engine + ' 本机原生 Studio 已打开');
    }
    if (engine === 'editroom' && process.env.MOTIONWEAVE_TEST_IMPORT_ROOM === '1') {
      const old = p.id;
      await card.getByRole('button', { name: '导入剪辑' }).click();
      await page.waitForFunction((id) => document.querySelector('#projects').value !== id, old);
      const next = await (
        await fetch(base + '/api/projects/' + (await button('projects').inputValue()))
      ).json();
      assert.equal(next.width, p.width);
      assert.equal(next.fps, p.fps);
      assert.ok(next.clips.length);
    }
  }
  if (process.env.MOTIONWEAVE_TEST_TEMPLATE === '1') {
    await button('tab-native').click();
    await button('wb-templates').click();
    const dialog = page.locator('#template-dialog[open]');
    await dialog.locator('.template-card').first().waitFor();
    const catalog = await (await fetch(base + '/api/template-catalog?limit=100&offset=0')).json();
    let item = catalog.items.find((x) => x.canApply);
    for (let offset = catalog.nextOffset; !item && offset != null; ) {
      const next = await (await fetch(base + '/api/template-catalog?limit=100&offset=' + offset)).json();
      item = next.items.find((x) => x.canApply);
      offset = next.nextOffset;
    }
    assert.ok(item, '可应用模板');
    await button('template-query').fill(item.title || item.id);
    const card = dialog
      .locator('.template-card')
      .filter({ has: page.getByRole('heading', { name: item.title || item.id, exact: true }) })
      .first();
    await card.getByRole('button', { name: '用模板建工程' }).click();
    await page.waitForFunction(() => !document.querySelector('#template-dialog').open);
    await page.locator('.wb-card').first().waitFor({ state: 'visible' });
    console.log('真实模板源已经搜索并派生为项目私有工作区');
  }
  for (const width of [320, 375, 390, 600, 760]) {
    await page.setViewportSize({ width, height: 844 });
    const mobile = await page.evaluate(() => ({
      width: innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      commands: document.querySelector('#commands-open').getBoundingClientRect().right,
      export: document.querySelector('#export-open').getBoundingClientRect().right,
      overflow: [...document.querySelectorAll('.app-bar *')]
        .filter(
          (e) => e.getBoundingClientRect().right > innerWidth + 1 && e.getBoundingClientRect().width > 0
        )
        .map((e) => [e.tagName, e.id || e.className, Math.round(e.getBoundingClientRect().right)]),
    }));
    assert.ok(
      mobile.scrollWidth <= mobile.width + 1 && mobile.commands <= width && mobile.export <= width,
      JSON.stringify(mobile)
    );
  }
  assert.deepEqual(errors, []);
  console.log(
    '浏览器验收通过：播放头分割、拖边修剪、间隙闭合、复制、波纹删除、媒体增益/画面属性、舞台拖动、横竖画布与变帧率、撤销、三种原生副本、源码打包、成片回流和移动布局。'
  );
} finally {
  await browser?.close();
  if (server) {
    server.closeAllConnections();
    server.close();
    await once(server, 'close');
  }
  await rm(dataDir, { recursive: true, force: true });
}
