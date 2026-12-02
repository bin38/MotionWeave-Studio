import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile, rm, readdir, symlink } from 'node:fs/promises';
import { Store } from '../src/store.mjs';
import { GenerationBridge } from '../src/workspace/generation.mjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'weave-generation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new Store(root);
  await mkdir(path.join(root, 'projects'), { recursive: true });
  const p = await store.create('隔离的素材测试'),
    wid = randomUUID();
  const source = path.join(store.dir(p.id), 'workbenches', wid, 'workspace', 'project');
  await mkdir(path.join(source, 'assets', 'generated'), { recursive: true });
  const jobs = new Map(),
    keys = new Map(),
    counters = { posts: 0, cancels: 0 };
  let enabled = true;
  const srv = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const b = raw ? JSON.parse(raw) : {};
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'POST') assert.equal(req.headers.origin, 'http://' + req.headers.host);
    const json = (x, s = 200) => {
      res.writeHead(s, { 'content-type': 'application/json' });
      res.end(JSON.stringify(x));
    };
    if (u.pathname === '/motion-api/models/capabilities')
      return json({
        providers: [{ id: 'simulator', available: enabled, label: '本机模拟', secret: 'never forward' }],
      });
    const model = {
      id: 'simulator:mock',
      provider: 'simulator',
      modelId: 'mock',
      label: '模拟音频',
      modality: 'audio',
      mode: 'text-to-speech',
      generationOptions: { fields: [{ key: 'speed', label: '语速', kind: 'number', min: 0.5, max: 2 }] },
    };
    if (u.pathname === '/motion-api/models') return json({ models: [model], total: 1, nextOffset: null });
    if (u.pathname === '/motion-api/generations' && req.method === 'POST') {
      counters.posts++;
      assert.equal(b.projectId, 'project');
      assert.ok(!b.library);
      let j = keys.get(b.idempotencyKey);
      if (j && j.prompt !== b.prompt) return json({}, 400);
      if (!j) {
        j = {
          id: randomUUID(),
          projectId: 'project',
          model,
          modality: 'audio',
          state: 'queued',
          phase: 'queued',
          createdAt: 1,
          prompt: b.prompt,
          assets: [],
        };
        jobs.set(j.id, j);
        keys.set(b.idempotencyKey, j);
      }
      return json({ job: j }, 202);
    }
    if (u.pathname === '/motion-api/generations') {
      assert.equal(u.searchParams.get('projectId'), 'project');
      return json({ jobs: [...jobs.values()] });
    }
    const [, , , id, action] = u.pathname.split('/');
    const j = jobs.get(id);
    if (!j) return json({}, 404);
    if (action === 'cancel') {
      counters.cancels++;
      j.state = 'cancelled';
    }
    return json({ job: j });
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(async () => {
    srv.closeAllConnections();
    srv.close();
    await once(srv, 'close');
  });
  const origin = 'http://127.0.0.1:' + srv.address().port;
  const benches = {
    info: async (id, w) => {
      if (id !== p.id || w !== wid) throw Object.assign(Error('其他工程'), { status: 404 });
      return { meta: { engine: 'openmotion' }, sourceDirectory: source };
    },
    open: async () => ({ url: origin + '/#project/project' }),
  };
  const bridge = new GenerationBridge({ store, benches });
  const input = {
    requestId: randomUUID(),
    model: 'simulator:mock',
    modality: 'audio',
    prompt: '测试录音',
    mode: 'text-to-speech',
    parameters: { speed: 1 },
  };
  async function finish(id) {
    const job = jobs.get(id),
      assetId = randomUUID(),
      versionId = randomUUID(),
      data = Buffer.alloc(44 + 16000);
    data.write('RIFF');
    data.writeUInt32LE(data.length - 8, 4);
    data.write('WAVEfmt ', 8);
    data.writeUInt32LE(16, 16);
    data.writeUInt16LE(1, 20);
    data.writeUInt16LE(1, 22);
    data.writeUInt32LE(8000, 24);
    data.writeUInt32LE(16000, 28);
    data.writeUInt16LE(2, 32);
    data.writeUInt16LE(16, 34);
    data.write('data', 36);
    data.writeUInt32LE(data.length - 44, 40);
    const sha256 = createHash('sha256').update(data).digest('hex');
    const file = 'assets/generated/' + id + '-1.wav';
    await writeFile(path.join(source, file), data);
    job.state = job.phase = 'completed';
    job.assets = [{ path: file, bytes: data.length, mimeType: 'audio/wav', available: true }];
    job.libraryAssets = [{ assetId, versionId }];
    const dir = path.join(source, '..', 'asset-library', 'records');
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, assetId + '.json'),
      JSON.stringify({
        id: assetId,
        modality: 'audio',
        versions: [
          {
            id: versionId,
            jobId: id,
            source: 'generated',
            mimeType: 'audio/wav',
            bytes: data.length,
            sha256,
          },
        ],
      })
    );
    return { file, data, sha256 };
  }
  return {
    p,
    wid,
    bridge,
    benches,
    store,
    source,
    origin,
    input,
    jobs,
    counters,
    finish,
    setEnabled: (v) => (enabled = v),
  };
}
test('本机模拟：模型投影与隔离来源、模板模式、参数、幂等提交及取消', async (t) => {
  const f = await fixture(t),
    { bridge, p, wid, input } = f;
  const catalog = await bridge.models(p.id, wid);
  assert.deepEqual(catalog.models[0].modes, ['text-to-speech']);
  assert.ok(catalog.models[0].available);
  assert.ok(!JSON.stringify(catalog).includes('never forward'));
  await assert.rejects(bridge.submit(p.id, wid, { ...input, mode: 'text-to-audio' }), /模式/);
  await assert.rejects(bridge.submit(p.id, wid, { ...input, parameters: { speed: 10 } }), /语速/);
  await assert.rejects(bridge.submit(p.id, wid, { ...input, projectId: 'other' }), /未知字段/);
  f.setEnabled(false);
  await assert.rejects(bridge.submit(p.id, wid, input), /配置/);
  assert.equal(f.counters.posts, 0);
  f.setEnabled(true);
  const [{ job }, { job: retry }] = await Promise.all([
    bridge.submit(p.id, wid, input),
    bridge.submit(p.id, wid, input),
  ]);
  assert.equal(job.id, retry.id);
  assert.ok(job.canCancel);
  assert.equal((await bridge.jobs(p.id, wid)).jobs.length, 1);
  assert.equal((await bridge.cancel(p.id, wid, job.id)).job.state, 'cancelled');
  assert.equal((await bridge.cancel(p.id, wid, job.id)).job.canCancel, false);
  assert.equal(f.counters.cancels, 1);
  await assert.rejects(bridge.jobs(randomUUID(), wid), /其他工程/);
  f.benches.open = async () => ({ url: 'https://example.org' });
  await assert.rejects(bridge.models(p.id, wid), /本机端口/);
});
test('本机模拟：只导入本工作区完成任务，核对资产版本/摘要/大小，再次取回不重复', async (t) => {
  const f = await fixture(t),
    { bridge, p, wid, input } = f;
  const { job } = await bridge.submit(p.id, wid, input);
  await assert.rejects(bridge.importResult(p, wid, job.id, 0), /已完成/);
  const { sha256 } = await f.finish(job.id);
  const imported = await bridge.importResult(p, wid, job.id, 0);
  assert.equal(imported.assets.length, 1);
  assert.equal(imported.assets[0].kind, 'audio');
  assert.equal(imported.assets[0].generation.sha256, sha256);
  assert.equal((await bridge.importResult(p, wid, job.id, 0)).revision, imported.revision);
});
test('本机模拟：跨项目、越界、符号链接和同尺寸篡改一律阻止，磁盘和库不留下半份素材', async (t) => {
  const f = await fixture(t),
    { bridge, p, wid, input } = f;
  const { job } = await bridge.submit(p.id, wid, input);
  const { file, data } = await f.finish(job.id),
    row = f.jobs.get(job.id);
  row.projectId = 'other';
  await assert.rejects(bridge.importResult(p, wid, job.id, 0), /归属于/);
  row.projectId = 'project';
  row.assets[0].path = '../other.wav';
  await assert.rejects(bridge.importResult(p, wid, job.id, 0), /路径/);
  row.assets[0].path = file;
  const actual = path.join(f.source, file);
  await rm(actual);
  await symlink(path.join(f.source, 'private.wav'), actual);
  await assert.rejects(bridge.importResult(p, wid, job.id, 0), /符号链接/);
  await rm(actual);
  data[data.length - 1] = 1;
  await writeFile(actual, data);
  await assert.rejects(bridge.importResult(p, wid, job.id, 0), /SHA-256/);
  assert.deepEqual(await readdir(path.join(f.store.dir(p.id), 'media')), []);
  assert.equal((await f.store.read(p.id)).project.assets.length, 0);
});
