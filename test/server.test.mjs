import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startStudio } from '../src/server.mjs';
import { providerFromEnv } from '../src/chat.mjs';

async function fixture(t, opts = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'motionweave-api-'));
  const server = await startStudio({ port: 0, dataDir: dir, provider: null, ...opts });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const api = (url, data, headers = {}) =>
    fetch(
      origin + url,
      data === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'X-MotionWeave': 'studio', 'content-type': 'application/json', ...headers },
            body: JSON.stringify(data),
          }
    );
  async function send(url, data) {
    const r = await api(url, data);
    const value = await r.json();
    assert.ok(r.ok, JSON.stringify(value));
    return value;
  }
  async function fresh(name) {
    return send('/api/projects', { name });
  }
  async function close() {
    server.closeAllConnections();
    if (server.listening) {
      server.close();
      await once(server, 'close');
    }
  }
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  return { api, origin, send, fresh, dir, close };
}
test('同一工程并发编辑仅提交一次，撤销重做持久化，损坏的批量操作全部回滚', async (t) => {
  const { send, api, fresh, dir, close } = await fixture(t);
  const p = await fresh('剪辑');
  const url = '/api/projects/' + p.id;
  const a = { revision: 0, op: { type: 'addTitle', text: '第一镜', duration: 20 } };
  const rs = await Promise.all([api(url + '/edit', a), api(url + '/edit', a)]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
  const after = await send(url);
  assert.equal(after.clips.length, 1);
  const r = await api(url + '/edit', {
    revision: 1,
    ops: [
      { type: 'setText', clipId: after.clips[0].id, text: '中途' },
      { type: 'shell', command: 'forbidden' },
    ],
  });
  assert.equal(r.status, 400);
  assert.equal((await send(url)).clips[0].text, '第一镜');
  const undone = await send(url + '/undo', { revision: 1 });
  assert.equal(undone.clips.length, 0);
  assert.equal((await send(url + '/redo', { revision: 2 })).clips[0].text, '第一镜');
  await assert.rejects(startStudio({ port: 0, dataDir: dir, provider: null }));
  await close();
  const re = await startStudio({ port: 0, dataDir: dir, provider: null });
  try {
    const persisted = await (await fetch('http://127.0.0.1:' + re.address().port + url)).json();
    assert.equal(persisted.revision, 3);
  } finally {
    re.closeAllConnections();
    re.close();
    await once(re, 'close');
  }
});
test('工程技能只在本项目显式安装并启用后执行，模型端点与其他域不能偷用接口', async (t) => {
  const { send, api, fresh, origin } = await fixture(t);
  const a = await fresh('A'),
    b = await fresh('B');
  const url = '/api/projects/' + a.id,
    other = '/api/projects/' + b.id;
  const def = {
    id: 'local-my-title',
    name: '片头',
    description: '添加片头',
    trigger: '加入片头',
    ops: [{ type: 'addTitle', text: '本工程限定' }],
  };
  const installed = await send(url + '/skills/import', { revision: 0, definition: def });
  assert.deepEqual(installed.skillIds, []);
  assert.ok(!(await send(other + '/skills')).skills.some((s) => s.id === def.id));
  assert.equal((await api(other + '/skills', { revision: 0, ids: [def.id] })).status, 400);
  await send(url + '/skills', { revision: 1, ids: [def.id] });
  const edited = await send(url + '/chat', { revision: 2, message: def.trigger });
  assert.equal(edited.clips[0].text, '本工程限定');
  assert.equal((await send(other)).messages.length, 0);
  assert.equal(
    (
      await fetch(origin + url + '/undo', {
        method: 'POST',
        headers: { origin: 'https://elsewhere.invalid', 'x-motionweave': 'studio' },
        body: '{"revision":3}',
      })
    ).status,
    403
  );
  assert.equal((await fetch(origin + url + '/undo', { method: 'POST', body: '{}' })).status, 403);
});
test('三个真实格式包可恢复到独立工程，保留帧和媒体，重置技能与对话，识别错误包', async (t) => {
  const { send, origin } = await fixture(t);
  const [{ id }] = (await send('/api/projects')).projects;
  const project = await send('/api/projects/' + id);
  for (const format of ['openfilm', 'openmotion', 'editroom']) {
    const { url } = await send('/api/projects/' + id + '/export', { revision: 0, format });
    const archive = await (await fetch(origin + url)).arrayBuffer();
    const r = await fetch(origin + '/api/import', {
      method: 'POST',
      headers: { 'x-motionweave': 'studio' },
      body: archive,
    });
    const restored = await r.json();
    assert.equal(r.status, 201, JSON.stringify(restored));
    assert.notEqual(restored.id, id);
    assert.notEqual(restored.assets[0].id, project.assets[0].id);
    assert.deepEqual(
      restored.clips.map((c) => [c.track, c.start, c.duration, c.text]),
      project.clips.map((c) => [c.track, c.start, c.duration, c.text])
    );
    assert.deepEqual(restored.skillIds, []);
    assert.deepEqual(restored.messages, []);
    assert.equal(
      (await fetch(origin + restored.assets[0].url, { headers: { Range: 'bytes=0-39' } })).status,
      206
    );
  }
  assert.equal(
    (
      await fetch(origin + '/api/import', {
        method: 'POST',
        headers: { 'x-motionweave': 'studio' },
        body: 'not-a-zip',
      })
    ).status,
    400
  );
  assert.equal((await send('/api/projects')).projects.length, 4);
});
test('原位替换保留引用和裁切，跨项目素材不可取，错误文件不中断原工程', async (t) => {
  const { origin, send, fresh } = await fixture(t);
  const [{ id }] = (await send('/api/projects')).projects;
  const p = await send('/api/projects/' + id),
    a = p.assets[0];
  const next = await fresh('其他工程');
  const headers = { 'x-motionweave': 'studio' };
  assert.equal((await fetch(origin + a.url.replace(id, next.id))).status, 404);
  const root = '/api/projects/' + id + '/media/' + a.id + '/replace?revision=0&name=新画面.mp4';
  const bad = await fetch(origin + root, { method: 'POST', headers, body: Buffer.from('broken') });
  assert.equal(bad.status, 415);
  const updated = await (
    await fetch(origin + root, {
      method: 'POST',
      headers,
      body: await readFile(new URL('../assets/weave.mp4', import.meta.url)),
    })
  ).json();
  assert.equal(updated.revision, 1, JSON.stringify(updated));
  assert.equal(updated.assets[0].id, a.id);
  assert.notEqual(a.url, updated.assets[0].url);
  assert.deepEqual(updated.clips, p.clips);
  assert.equal(
    (await fetch(origin + updated.assets[0].url, { headers: { Range: 'bytes=1-2' } })).status,
    206
  );
});
test('模型协议实际发送当前工程上下文、验证计划并原子执行', async (t) => {
  let requests = 0,
    seen = '';
  const provider = http.createServer(async (req, res) => {
    const parts = [];
    for await (const c of req) parts.push(c);
    seen = Buffer.concat(parts).toString();
    requests++;
    const ops =
      requests === 1
        ? [{ type: 'addTitle', text: '模型标题' }]
        : [{ type: 'addTitle', text: '失败时须回滚' }, { type: 'unknown' }];
    res.end(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify({ reply: '已处理', ops }) } }] })
    );
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  t.after(() => {
    provider.closeAllConnections();
    provider.close();
  });
  const opts = providerFromEnv({
    MOTIONWEAVE_MODEL_URL: 'http://127.0.0.1:' + provider.address().port + '/v1/chat/completions',
    MOTIONWEAVE_MODEL: 'test',
  });
  const { send, api, fresh } = await fixture(t, { provider: opts });
  const other = await fresh('仅其他工程可见');
  await send('/api/projects/' + other.id + '/chat', {
    revision: 0,
    message: '添加标题「不可发送给另一个工程」',
  });
  const p = await fresh('模型工程'),
    url = '/api/projects/' + p.id;
  const updated = await send(url + '/chat', {
    revision: 0,
    message: '帮我构思一个自然主题的片头并放进时间轴',
  });
  assert.equal(updated.clips[0].text, '模型标题');
  assert.ok(!seen.includes('不可发送给另一个工程'));
  assert.equal((await api(url + '/chat', { revision: 1, message: '再试一个设计' })).status, 400);
  assert.equal((await send(url)).clips.length, 1);
  assert.equal((await send(url)).revision, 1);
});
test('Markdown 只在项目内按名称调用并显式启用后进入模型上下文', async (t) => {
  const seen = [];
  const fake = http.createServer(async (req, res) => {
    let msg = '';
    for await (const c of req) msg += c;
    seen.push(msg);
    res.end(JSON.stringify({ choices: [{ message: { content: '{"reply":"收到","ops":[]}' } }] }));
  });
  fake.listen(0, '127.0.0.1');
  await once(fake, 'listening');
  t.after(() => {
    fake.closeAllConnections();
    fake.close();
  });
  const { send, fresh } = await fixture(t, {
    provider: { url: 'http://127.0.0.1:' + fake.address().port, model: 'test' },
  });
  const one = await fresh('一号'),
    two = await fresh('二号'),
    a = '/api/projects/' + one.id,
    b = '/api/projects/' + two.id;
  const p = await send(a + '/skills/import-markdown', {
    revision: 0,
    markdown:
      '---\nname: pacing-demo\ndescription: 本项目的帧规划\n---\nPRIVATE_INSTRUCTION_A\n[可选参考](references/notes.md)',
  });
  assert.deepEqual(p.skillIds, []);
  const id = p.instructionSkills[0].id;
  await send(a + '/chat', { revision: 1, message: '使用 pacing-demo：调整标题' });
  assert.equal(seen.length, 0);
  await send(a + '/skills', { revision: 2, ids: [id] });
  await send(a + '/chat', { revision: 3, message: '介绍当前片子的剪辑思路' });
  assert.ok(!seen.at(-1).includes('PRIVATE_INSTRUCTION_A'));
  await send(a + '/chat', { revision: 4, message: '使用 pacing-demo：帮我建议节奏' });
  assert.ok(seen.at(-1).includes('PRIVATE_INSTRUCTION_A'));
  await send(b + '/chat', { revision: 0, message: '评价工程里的镜头' });
  assert.ok(!seen.at(-1).includes('PRIVATE_INSTRUCTION_A'));
  assert.ok(!seen.at(-1).includes('pacing-demo'));
  assert.ok(!(await send(b + '/skills')).skills.some((s) => s.id === id));
});
