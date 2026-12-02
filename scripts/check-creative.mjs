// Real browser + ephemeral studio. A loopback-only model fixture checks that
// suggestions go into a draft. This script never submits a paid generation.
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStudio } from '../src/server.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
process.env.PLAYWRIGHT_BROWSERS_PATH =
  process.env.MOTIONWEAVE_BROWSER_CACHE || path.join(root, '.motionweave', 'browsers');
const { chromium } = await import('playwright-core');
const dir = await mkdtemp(path.join(tmpdir(), 'motionweave-creative-'));
let service, browser;
let modelCalls = 0,
  providerCalls = 0;
const fake = http.createServer(async (req, res) => {
  let body = '';
  for await (const data of req) body += data;
  assert.ok(body.includes('replaceSource'));
  modelCalls++;
  res.end(
    JSON.stringify({
      choices: [
        {
          message: {
            content: JSON.stringify({
              reply: '新增注释',
              ops: [
                { type: 'replaceSource', find: '</body>', replacement: '<!-- verified draft --></body>' },
              ],
            }),
          },
        },
      ],
    })
  );
});
try {
  fake.listen(0, '127.0.0.1');
  await once(fake, 'listening');
  service = await startStudio({
    port: 0,
    dataDir: dir,
    provider: {
      model: 'workspace-test',
      url: 'http://127.0.0.1:' + fake.address().port + '/v1/chat/completions',
    },
  });
  const base = 'http://127.0.0.1:' + service.address().port;
  const p0 = (await (await fetch(base + '/api/projects')).json()).projects[0],
    api = base + '/api/projects/' + p0.id;
  const read = async () => (await fetch(api)).json();
  let p = await read();
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.MOTIONWEAVE_UI_CHROME_BIN || undefined,
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(12000);
  page.on('dialog', (d) => d.accept());
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    if (r.url().endsWith('/generate')) providerCalls++;
  });
  page.on('response', async (r) => {
    if (r.status() >= 400 && r.url().includes('/api/'))
      console.error(r.status(), r.url(), (await r.text()).slice(0, 200));
  });
  await page.goto(base + '/?project=' + p0.id);
  const $ = (id) => page.locator('#' + id);
  await page.waitForFunction(() => document.title.includes('编织光谱'));
  const change = async (fn) => {
    const before = p.revision;
    await fn();
    await page.waitForFunction(
      async ({ api, before }) => (await (await fetch(api)).json()).revision > before,
      { api, before },
      { timeout: 30000 }
    );
    await page.waitForFunction(() => document.body.getAttribute('aria-busy') === 'false');
    p = await read();
  };
  const seek = async (f) => {
    const r = await page.locator('.ruler-line').boundingBox();
    const total = Math.max(
      4 * p.fps,
      Math.ceil(Math.max(...p.clips.map((c) => c.start + c.duration)) / p.fps) * p.fps
    );
    await page.mouse.click(r.x + (r.width * f) / total, r.y + 10);
  };
  const clip = (id) => page.locator('.clip[data-clip-id="' + id + '"]');
  const text = p.clips.find((c) => c.kind === 'title');
  await clip(text.id).click();
  await seek(0);
  await $('keyframe-box').locator('summary').click();
  await change(() => $('key-add').click());
  await $('key-x').fill('20');
  await $('key-ease').selectOption('linear');
  await change(() => $('key-save').click());
  await seek(12);
  await change(() => $('key-add').click());
  await $('key-x').fill('80');
  await $('key-rotation').fill('30');
  await change(() => $('key-save').click());
  await seek(6);
  const anim = await page
    .locator('#scene [data-clip-id="' + text.id + '"]')
    .evaluate((el) => [parseFloat(el.style.left), el.style.transform]);
  assert.ok(Math.abs(anim[0] - 50) < 0.005);
  assert.ok(anim[1].includes('15deg'));
  await $('board-open').click();
  await $('card-title').fill('第一镜');
  await $('card-note').fill('起始画面');
  await $('card-asset').selectOption(p.assets[0].id);
  await $('card-frames').fill('24');
  await change(() => $('card-save').click());
  assert.equal(p.board.cards[0].title, '第一镜');
  const first = p.board.cards[0].id;
  await $('board-add').click();
  await $('card-title').fill('收尾');
  await change(() => $('card-save').click());
  await change(() => $('card-before').click());
  assert.equal(p.board.cards[1].id, first);
  const loc = page.locator('.board-card[data-card-id="' + first + '"]'),
    box = await loc.boundingBox();
  await change(async () => {
    await page.mouse.move(box.x + 30, box.y + 26);
    await page.mouse.down();
    await page.mouse.move(box.x + 100, box.y + 66, { steps: 6 });
    await page.mouse.up();
  });
  assert.ok(p.board.cards[1].x > 0);
  const prior = p.clips.length;
  await change(() => $('board-assemble').click());
  assert.equal(p.clips.length, prior + 3);
  await change(() => $('board-undo').click());
  assert.equal(p.clips.length, prior);
  await page.getByRole('button', { name: '关闭分镜画布' }).click();
  const original = p.clips.find((c) => c.kind === 'video'),
    asset = original.assetId;
  await clip(original.id).click();
  await $('process-open').click();
  await $('process-operation').selectOption('color');
  await page.locator('[data-field="saturation"]').fill('0');
  await change(() => $('process-apply').click());
  assert.ok(p.assets.length > 1);
  assert.notEqual(p.clips.find((c) => c.id === original.id).assetId, asset);
  await change(() => $('undo').click());
  const wav = path.join(dir, 'tone.wav');
  await exec('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=330:duration=2',
    '-c:a',
    'pcm_s16le',
    wav,
  ]);
  const added = await fetch(api + '/assets?revision=' + p.revision + '&name=tone.wav', {
    method: 'POST',
    headers: { 'X-MotionWeave': 'studio' },
    body: await readFile(wav),
  });
  assert.equal(added.status, 201);
  await page.reload();
  await page.waitForFunction(() => document.title.includes('编织光谱'));
  p = await read();
  await change(() => page.getByRole('button', { name: '添加到时间轴：tone.wav' }).click());
  const audio = p.clips.find((c) => c.kind === 'audio');
  await clip(original.id).click();
  await $('link-candidate').selectOption(audio.id);
  await change(() => $('link-clips').click());
  assert.ok(p.clips.find((c) => c.id === audio.id).linkGroup);
  await $('clip-start').fill('12');
  await change(() => page.locator('#inspector button[type="submit"]').click());
  assert.equal(p.clips.find((c) => c.id === audio.id).start, 12);
  assert.equal(p.clips.find((c) => c.id === original.id).start, 12);
  await page.getByRole('button', { name: 'A1 轨道设置', exact: true }).click();
  await $('track-solo').check();
  await change(() => page.locator('#track-form button[type="submit"]').click());
  await seek(24);
  const videoLayer = page.locator('#scene [data-clip-id="' + original.id + '"]');
  assert.equal(await videoLayer.evaluate((v) => v.muted), true);
  await page.getByRole('button', { name: 'V1 轨道设置', exact: true }).click();
  await $('track-locked').check();
  await $('track-hidden').check();
  await change(() => page.locator('#track-form button[type="submit"]').click());
  assert.ok(await videoLayer.isHidden());
  await clip(original.id).click();
  assert.ok(await $('clip-start').isDisabled());
  await page.getByRole('button', { name: 'V1 轨道设置', exact: true }).click();
  await $('track-locked').uncheck();
  await $('track-hidden').uncheck();
  await change(() => page.locator('#track-form button[type="submit"]').click());
  await change(() => $('unlink-clips').click());
  assert.ok(!p.clips.find((c) => c.id === audio.id).linkGroup);
  await $('tab-native').click();
  await $('wb-engine').selectOption('openfilm');
  await $('wb-create').click();
  const film = page
    .locator('.wb-card')
    .filter({ has: page.locator('small', { hasText: 'OpenFilm' }) })
    .first();
  await film.getByRole('button', { name: '编辑镜头源码' }).click();
  const src = $('source-text');
  await page.waitForFunction(() => document.querySelector('#source-text').value.includes('</body>'));
  const before = await src.inputValue();
  await src.fill(before + '\n<!-- local edit -->\n');
  assert.equal(await $('source-dirty').textContent(), '有未保存修改');
  await $('source-save').click();
  await page.waitForFunction(
    () => document.querySelector('#source-save').disabled && !document.querySelector('#source-files').disabled
  );
  await $('source-restore').click();
  await page.waitForFunction((v) => document.querySelector('#source-text').value === v, before);
  await $('source-ai').locator('summary').click();
  await $('source-assistant').selectOption('model');
  await $('source-request').fill('新增测试注释');
  await $('source-suggest').click();
  await page.waitForFunction(() => document.querySelector('#source-text').value.includes('verified draft'));
  assert.equal(modelCalls, 1);
  assert.equal(await $('source-dirty').textContent(), '有未保存修改');
  await $('source-reload').click();
  await page.waitForFunction((v) => document.querySelector('#source-text').value === v, before);
  await $('source-close').click();
  if (process.env.MOTIONWEAVE_TEST_MODELS === '1') {
    await $('wb-engine').selectOption('openmotion');
    await $('wb-create').click();
    const motion = page
      .locator('.wb-card')
      .filter({ has: page.locator('small', { hasText: 'OpenMotion' }) })
      .first();
    const receipt = page.waitForResponse(
      (r) => r.url().endsWith('/models') && r.request().method() === 'POST'
    );
    const inventory = page.waitForResponse(
      (r) => r.url().endsWith('/jobs') && r.request().method() === 'GET'
    );
    await motion.getByRole('button', { name: '生成素材' }).click();
    const r = await receipt;
    assert.equal(r.status(), 200);
    const list = (await r.json()).models;
    assert.ok(list.length);
    await inventory;
    await $('generation-prompt').fill('只检查按钮状态，不提交生成请求');
    for (const mode of ['text-to-image', 'text-to-video', 'text-to-audio', 'text-to-speech']) {
      await $('generation-mode').selectOption(mode);
      const modality = mode === 'text-to-image' ? 'image' : mode === 'text-to-video' ? 'video' : 'audio';
      const can = list.some(
        (m) => m.modality === modality && m.available && (!m.modes || m.modes.includes(mode))
      );
      assert.equal(await $('generation-submit').isEnabled(), can);
    }
    assert.equal(providerCalls, 0);
    await page.getByRole('button', { name: '关闭生成面板' }).click();
    console.log('本机原生目录已读取 ' + list.length + ' 个模型，生成请求 0 次。');
  }
  if (process.env.MOTIONWEAVE_TEST_PACKAGE === '1') {
    await $('export-open').click();
    await $('export-format').selectOption('motionweave');
    assert.ok(await $('export-range').isDisabled());
    await $('export-submit').click();
    const dl = page.waitForEvent('download');
    await page.locator('#export-result a').click();
    const zip = path.join(dir, 'restore-ui.zip');
    await (await dl).saveAs(zip);
    await page.locator('[data-close="export-dialog"]').click();
    const fc = page.waitForEvent('filechooser');
    await $('restore-project').click();
    await (await fc).setFiles(zip);
    await page.waitForFunction((pid) => document.querySelector('#projects').value !== pid, p.id);
    const restored = await (await fetch(base + '/api/projects/' + (await $('projects').inputValue()))).json();
    assert.notEqual(restored.id, p.id);
    assert.equal(restored.board.cards.length, p.board.cards.length);
    await $('tab-native').click();
    const restoredFilm = page
      .locator('.wb-card')
      .filter({ has: page.locator('small', { hasText: 'OpenFilm' }) })
      .first();
    await restoredFilm.waitFor();
    assert.ok(await restoredFilm.getByRole('button', { name: '工作台内打开' }).isDisabled());
    await restoredFilm.getByRole('button', { name: '信任并启用此副本' }).click();
    await page.waitForFunction(
      () =>
        !Array.from(document.querySelectorAll('.wb-card'))
          .find((c) => c.querySelector('small')?.textContent.includes('OpenFilm'))
          ?.querySelector('button[title="打开本机原生编辑器"]')?.disabled
    );
    await restoredFilm.getByRole('button', { name: '信任并启用此副本' }).waitFor({ state: 'detached' });
    assert.ok(await restoredFilm.getByRole('button', { name: '工作台内打开' }).isEnabled());
    console.log('完整包恢复保留画布、轨道和原生源，新副本经明确确认后可运行。');
  }
  assert.deepEqual(errors, []);
  console.log('分镜与排序/拖动/组片撤销、真实调色、关键帧插值、原生源码保存还原和待确认 AI 草稿通过。');
} finally {
  await browser?.close();
  if (service) {
    service.closeAllConnections();
    service.close();
    await once(service, 'close');
  }
  fake.closeAllConnections();
  fake.close();
  await rm(dir, { recursive: true, force: true });
}
