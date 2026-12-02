// Optional browser smoke test. Uses a disposable project store and loopback port.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStudio } from '../src/server.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
process.env.PLAYWRIGHT_BROWSERS_PATH =
  process.env.MOTIONWEAVE_BROWSER_CACHE || path.join(root, '.motionweave', 'browsers');
const { chromium } = await import('playwright-core');
const dataDir = await mkdtemp(path.join(tmpdir(), 'motionweave-composer-'));
let studio, browser;
try {
  studio = await startStudio({ dataDir, port: 0, provider: null });
  const base = 'http://127.0.0.1:' + studio.address().port;
  const temporaryProject = async (name) => {
    const res = await fetch(base + '/api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-motionweave': 'studio' },
      body: JSON.stringify({ name }),
    });
    assert.equal(res.status, 201);
    return res.json();
  };
  const demo = (await (await fetch(base + '/api/projects')).json()).projects[0];
  const work = await temporaryProject('字幕验收'),
    empty = await temporaryProject('隔离验收');
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.MOTIONWEAVE_UI_CHROME_BIN || undefined,
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('dialog', (dialog) => dialog.accept());
  async function switchTo(project) {
    await page.locator('#projects').selectOption(project.id);
    await page.waitForFunction((name) => document.title.startsWith(name + ' ·'), project.name);
    await page.locator('#tab-chat').click();
    await page.locator('#assistant-select').selectOption('local');
  }
  async function send(message) {
    await page.locator('#chat-input').fill(message);
    await page.locator('#send').click();
  }
  await page.goto(base + '/?project=' + work.id);
  await page.waitForFunction(() => document.title.startsWith('字幕验收 ·'));
  await page.locator('#assistant-select').selectOption('local');
  const choosing = page.waitForEvent('filechooser');
  await page.locator('#chat-upload').click();
  await (
    await choosing
  ).setFiles([
    {
      name: '场景.srt',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        '1\n00:00:00,000 --> 00:00:01,000\n清晨。\n\n2\n00:00:01,000 --> 00:00:02,000\n看光。\n'
      ),
    },
    { name: '镜头.txt', mimeType: 'text/plain', buffer: Buffer.from('从天光到水面') },
  ]);
  await page.waitForFunction(() => document.querySelectorAll('#chat-chips .reference-chip').length === 2);
  await page.getByRole('button', { name: '移除引用 镜头.txt' }).click();
  await send('把 SRT 字幕放到时间轴');
  await page.waitForFunction(
    () => document.querySelectorAll('.clip').length === 2 && document.querySelector('.action-log')
  );
  const project = await (await fetch(base + '/api/projects/' + work.id)).json();
  assert.deepEqual(
    project.clips.map((c) => [c.text, c.start, c.duration]),
    [
      ['清晨。', 0, 24],
      ['看光。', 24, 24],
    ]
  );
  // Reuse an attachment already on the shelf by typing @ into the conversation.
  await page.locator('#chat-input').fill('@镜头');
  await page.locator('#mention-menu button').first().click();
  assert.ok((await page.locator('#chat-chips').textContent()).includes('镜头.txt'));
  await page.locator('#tab-references').click();
  await page.getByRole('button', { name: '移除参考 场景.srt' }).click();
  await page.waitForFunction(() => document.querySelector('#reference-count').textContent === '1');
  await page.locator('#tab-chat').click();
  assert.ok((await page.locator('#messages').textContent()).includes('已移除的引用'));
  assert.equal(await page.locator('.clip').count(), 2);
  // Promoting a reference to the media library must keep that independent
  // medium available after deleting the conversational reference.
  const videoPick = page.waitForEvent('filechooser');
  await page.locator('#chat-upload').click();
  await (await videoPick).setFiles(path.join(root, 'assets', 'weave.mp4'));
  await page.waitForFunction(() => document.querySelector('#reference-count').textContent === '2');
  await page.locator('#tab-references').click();
  const videoRow = page
    .locator('.shelf-row')
    .filter({ has: page.getByRole('button', { name: '移除参考 weave.mp4' }) });
  await videoRow.getByRole('button', { name: '加入素材库' }).click();
  await page.waitForFunction(() => document.querySelector('#asset-count').textContent === '1');
  await videoRow.getByRole('button', { name: '移除参考 weave.mp4' }).click();
  await page.waitForFunction(() => document.querySelector('#reference-count').textContent === '1');
  const separated = await (await fetch(base + '/api/projects/' + work.id)).json();
  assert.equal(separated.assets.length, 1);
  assert.equal(
    (await fetch(base + separated.assets[0].url, { headers: { range: 'bytes=0-10' } })).status,
    206
  );
  await switchTo(empty);
  assert.equal(await page.locator('#reference-count').textContent(), '0');
  assert.equal(await page.locator('#chat-chips .reference-chip').count(), 0);
  assert.equal(await page.locator('#messages .message').count(), 0);
  await switchTo(demo);
  await page.locator('#tab-references').click();
  await page.locator('.shelf-toggle').filter({ hasText: '光带习作.mp4' }).click();
  await page.locator('#use-references').click();
  await page.locator('#chat-tools').click();
  await page.getByRole('button', { name: /提取参考帧/ }).click();
  await page.locator('#send').click();
  await page.waitForFunction(() => document.querySelector('.output-image')?.naturalWidth > 0);
  const output = await fetch(await page.locator('.output-link').last().getAttribute('href'));
  assert.equal(output.headers.get('content-type'), 'image/jpeg');
  assert.ok((await output.arrayBuffer()).byteLength > 1000);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
  console.log(
    '浏览器验收通过：上传多份参考、SRT 按帧上轨、@ 引用、移除资料、工程隔离、工具取帧、移动端布局。'
  );
} finally {
  if (browser) await browser.close();
  if (studio?.listening) {
    const closed = once(studio, 'close');
    studio.close();
    studio.closeAllConnections();
    await closed;
  }
  await rm(dataDir, { recursive: true, force: true });
}
