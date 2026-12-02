import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPackageFiles, listTemplates, materializeTemplate } from '../src/workspace/templates.mjs';

const root = fileURLToPath(new URL('../upstream/OpenMotion', import.meta.url));
const installed = await access(path.join(root, 'template-library.ts')).then(
  () => true,
  () => false
);

test('模板工程清单拒绝越界、配置/技能、重复目标和伪造原生入口', () => {
  for (const field of [
    '../index.html',
    'a/../b',
    'skills/foo.md',
    'SKILL.md',
    '.agents/config',
    '/tmp/foo',
    'p\\x',
    'a//c',
  ])
    assert.throws(() => checkPackageFiles([{ path: 'index.html' }, { path: field }]));
  assert.throws(() =>
    checkPackageFiles([
      { path: 'a.html', target: 'index.html' },
      { path: 'b', target: 'index.html' },
    ])
  );
  assert.throws(() => checkPackageFiles([{ path: 'source/preview.html' }]), /缺少/);
  assert.doesNotThrow(() => checkPackageFiles([{ path: 'index.html' }, { path: 'assets/poster.png' }]));
});
test(
  '实际锁定目录可搜索分页，四个内置工程可应用，真实源参考不假冒时间轴',
  { skip: !installed },
  async (t) => {
    const page = await listTemplates({ limit: 4 });
    assert.equal(page.catalogTotal, 1182);
    assert.equal(page.stats.editable, 4);
    assert.equal(page.items.length, 4);
    assert.equal(page.nextOffset, 4);
    const ids = new Set();
    let next = 0;
    do {
      const p = await listTemplates({ offset: next, limit: 100 });
      for (const e of p.items) {
        assert.ok(!ids.has(e.id));
        ids.add(e.id);
      }
      next = p.nextOffset;
    } while (next !== null);
    assert.equal(ids.size, 1182);
    const frame = (await listTemplates({ query: 'decision-tree' })).items.find(
      (e) => e.id === 'decision-tree'
    );
    assert.ok(frame?.canApply);
    const ref = (await listTemplates({ query: 'motion-e6ac921a-f56f-4170-a2be-938cec5d028b' })).items[0];
    assert.equal(ref.collection, 'catalog');
    assert.equal(ref.canApply, false);
    const manifest = JSON.parse(
      await readFile(path.join(root, 'library/templates/catalog', ref.id, 'source/manifest.json'))
    );
    assert.ok(manifest.files.some((f) => f.path === 'preview.html'));
    const temp = await mkdtemp(path.join(tmpdir(), 'weave-templates-'));
    t.after(() => rm(temp, { recursive: true, force: true }));
    const directory = path.join(temp, 'source'),
      workspaceDirectory = path.join(temp, 'workspace');
    await mkdir(directory);
    await assert.rejects(materializeTemplate({ id: ref.id, directory, workspaceDirectory }), /参考材料/);
    assert.deepEqual(await readdir(directory), []);
    await materializeTemplate({ id: 'decision-tree', directory, workspaceDirectory });
    assert.match(await readFile(path.join(directory, 'index.html'), 'utf8'), /data-composition-id/);
    await access(path.join(directory, 'assets', 'gsap.min.js'));
    assert.deepEqual(await readdir(workspaceDirectory), []);
    await assert.rejects(
      materializeTemplate({ id: 'decision-tree', directory, workspaceDirectory }),
      /空目录/
    );
  }
);
test('目录参数与未知模板有明确反馈', async () => {
  await assert.rejects(listTemplates({ limit: 0 }), /参数/);
  await assert.rejects(listTemplates({ offset: -1 }), /参数/);
  await assert.rejects(materializeTemplate({ id: '../outside' }), /模板/);
});
