import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startStudio } from '../src/server.mjs';

async function setup(t, options = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'weave-dialogue-'));
  const s = await startStudio({ port: 0, dataDir: dir, provider: null, ...options });
  const base = 'http://127.0.0.1:' + s.address().port;
  t.after(async () => {
    s.closeAllConnections();
    s.close();
    await once(s, 'close');
    await rm(dir, { recursive: true, force: true });
  });
  async function request(route, body, opts = {}) {
    const r = await fetch(
      base + route,
      body === undefined
        ? {}
        : {
            method: 'POST',
            ...opts,
            headers: {
              'x-motionweave': 'studio',
              'content-type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json',
            },
            body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
          }
    );
    return { status: r.status, value: await r.json() };
  }
  async function ok(route, data) {
    const { status, value } = await request(route, data);
    assert.ok(status >= 200 && status < 300, JSON.stringify(value));
    return value;
  }
  async function project(name) {
    return ok('/api/projects', { name });
  }
  async function upload(p, name, bytes) {
    return ok(
      '/api/projects/' + p.id + '/attachments?name=' + encodeURIComponent(name) + '&revision=' + p.revision,
      Buffer.from(bytes)
    );
  }
  async function start(p, message, extra = {}) {
    return ok('/api/projects/' + p.id + '/assistant/runs', {
      revision: p.revision,
      message,
      assistant: 'local',
      ...extra,
    });
  }
  async function wait(p, j) {
    for (let i = 0; i < 300; i++) {
      const r = await ok('/api/projects/' + p.id + '/assistant/runs/' + j.id);
      if (['done', 'failed', 'cancelled'].includes(r.status)) return r;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw Error('timeout');
  }
  return { dir, request, base, ok, project, upload, start, wait };
}
const cues = '1\n00:00:01,000 --> 00:00:02,000\n第一句\n\n2\n00:00:02,500 --> 00:00:03,000\n第二句\n';

test('从对话上传 SRT 并真实上轨、撤销，隔离工程并移除参考', async (t) => {
  const f = await setup(t);
  let a = await f.project('字幕工程');
  const b = await f.project('其他工程');
  a = await f.upload(a, '剪辑稿.srt', cues);
  const id = a.attachments[0].id;
  assert.equal(
    (await f.request('/api/projects/' + b.id + '/attachments/' + id + '/materialize', { revision: 0 }))
      .status,
    404
  );
  const j = await f.start(a, '把附件里的字幕放到时间轴', { attachmentIds: [id] });
  assert.equal((await f.request('/api/projects/' + b.id + '/assistant/runs/' + j.id)).status, 404);
  const done = await f.wait(a, j);
  assert.equal(done.status, 'done', done.error);
  a = done.project;
  assert.deepEqual(
    a.clips.map((c) => [c.text, c.start, c.duration]),
    [
      ['第一句', 24, 24],
      ['第二句', 60, 12],
    ]
  );
  assert.equal(a.messages.at(-1).actions[0].type, 'applySubtitleFile');
  assert.deepEqual(a.messages.at(-2).attachmentIds, [id]);
  a = await f.ok('/api/projects/' + a.id + '/undo', { revision: a.revision });
  assert.equal(a.clips.length, 0);
  a = await f.ok('/api/projects/' + a.id + '/attachments/' + id + '/remove', { revision: a.revision });
  assert.deepEqual(a.attachments, []);
});
test('附件媒体按消息加入素材库和时间轴，后续取帧返回可读取的真实 JPEG', async (t) => {
  const f = await setup(t);
  let p = await f.project('视频');
  p = await f.upload(p, '画面.mp4', await readFile(new URL('../assets/weave.mp4', import.meta.url)));
  const id = p.attachments[0].id;
  let j = await f.start(p, '把附件放到时间轴', { attachmentIds: [id] });
  let done = await f.wait(p, j);
  assert.equal(done.status, 'done', done.error);
  p = done.project;
  assert.equal(p.assets[0].id, id);
  assert.equal(p.clips[0].duration, 144);
  j = await f.start(p, '/取帧 1', { attachmentIds: [id] });
  done = await f.wait(p, j);
  assert.equal(done.status, 'done', done.error);
  p = done.project;
  const output = p.messages.at(-1).outputs[0];
  const r = await fetch(f.base + output.url);
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  const frame = Buffer.from(await r.arrayBuffer());
  assert.equal(frame[0], 255);
  assert.equal(frame[1], 216);
  const other = await f.project('test');
  assert.equal((await fetch(f.base + output.url.replace(p.id, other.id))).status, 404);
  p = await f.ok('/api/projects/' + p.id + '/attachments/' + id + '/remove', { revision: p.revision });
  assert.equal((await fetch(f.base + p.assets[0].url)).status, 200);
});
test('模型先调用精确取帧，再根据回传的图像执行；非法计划只修正一次', async (t) => {
  let calls = 0;
  const f = await setup(t, {
    assistantPlan: async ({ reference, observations }) => {
      calls++;
      const id = reference.items[0].id;
      if (calls === 1)
        return { reply: '需要读取第1秒', ops: [{ type: 'readFrame', sourceId: id, seconds: 1 }] };
      assert.ok(observations.some((o) => o.frameSeconds === 1));
      assert.ok(reference.images.some((i) => i.name.includes('1 秒')));
      if (calls === 2) return { reply: '加标题', ops: [{ type: 'addTitle', text: '画面', x: 640 }] };
      assert.match(observations.at(-1).validationError, /水平位置/);
      return { reply: '标题已就位', ops: [{ type: 'addTitle', text: '画面', x: 0.5 }] };
    },
  });
  const [{ id }] = (await f.ok('/api/projects')).projects;
  let p = await f.ok('/api/projects/' + id);
  const j = await f.start(p, '根据画面拟一个标题', { assistant: 'codex', assetIds: [p.assets[0].id] });
  const done = await f.wait(p, j);
  assert.equal(done.status, 'done', done.error);
  assert.equal(calls, 3);
  assert.equal(done.project.clips.at(-1).text, '画面');
  assert.equal(done.project.messages.at(-1).outputs[0].kind, 'image');
});
test('并行任务、取消以及外部编辑产生的修订冲突都不会覆盖时间轴', async (t) => {
  let resume;
  const f = await setup(t, {
    assistantPlan: ({ signal }) =>
      new Promise((resolve, reject) => {
        resume = () => resolve({ reply: '完成', ops: [{ type: 'addTitle', text: '迟到的标题' }] });
        signal.addEventListener('abort', () => reject(Error('stopped')), { once: true });
      }),
  });
  const p = await f.project('取消'),
    u = '/api/projects/' + p.id;
  const j = await f.start(p, '未完成的工作', { assistant: 'codex' });
  while (!resume) await new Promise((r) => setTimeout(r, 5));
  assert.equal(
    (await f.request(u + '/assistant/runs', { assistant: 'local', message: '再试', revision: p.revision }))
      .status,
    409
  );
  await f.ok(u + '/assistant/runs/' + j.id + '/cancel', {});
  assert.equal((await f.wait(p, j)).status, 'cancelled');
  assert.equal((await f.ok(u)).revision, 0);
  resume = null;
  const j2 = await f.start(p, '制作标题', { assistant: 'codex' });
  while (!resume) await new Promise((r) => setTimeout(r, 5));
  const changed = await f.ok(u + '/edit', {
    revision: p.revision,
    op: { type: 'addTitle', text: '人工修改' },
  });
  resume();
  assert.equal((await f.wait(p, j2)).status, 'failed');
  assert.deepEqual((await f.ok(u)).clips, changed.clips);
  assert.equal((await readdir(path.join(f.dir, 'projects', p.id, 'assistant-output'))).length, 0);
});
