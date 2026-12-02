import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, symlink, link, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { sourceList, sourceRead, sourceWrite, sourceRestore } from '../src/workspace/source-edits.mjs';
const hash = (s) => createHash('sha256').update(s).digest('hex');
async function setup(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'weave-source-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const rootDirectory = path.join(dir, 'workbench', 'source'),
    historyDirectory = path.join(dir, 'history', 'workbench');
  await mkdir(rootDirectory, { recursive: true });
  return { rootDirectory, historyDirectory };
}
test('工作台只列出可编辑镜头文字，不展示配置、疑似密钥、隐藏目录、依赖及伪装二进制', async (t) => {
  const opt = await setup(t),
    root = opt.rootDirectory;
  for (const [file, text] of [
    ['film.html', '<p>镜头</p>'],
    ['compositions/shot-1.html', '<div>你好</div>'],
    ['captions.srt', '字幕'],
    ['.agents/data.js', 'private'],
    ['skills/hidden.css', 'private'],
    ['node_modules/x/index.html', 'x'],
    ['assets/gsap.min.js', 'vendor'],
    ['package.json', '{}'],
    ['.env', 'SECRET'],
    ['credentials.json', '{}'],
    ['clip.js', 'const access_token="temporary-value-for-test";'],
    ['frames.json', Buffer.from([1, 2, 3])],
  ]) {
    const out = path.join(root, file);
    await mkdir(path.dirname(out), { recursive: true });
    await writeFile(out, text);
  }
  const { files } = await sourceList(opt);
  assert.deepEqual(files.map((f) => f.path).sort(), [
    'captions.srt',
    'compositions/shot-1.html',
    'film.html',
  ]);
  for (const rel of [
    '.agents/data.js',
    'skills/hidden.css',
    'node_modules/x/index.html',
    'package.json',
    '../file.js',
    'clip.js',
    'frames.json',
  ])
    await assert.rejects(sourceRead({ ...opt, path: rel }));
});
test('UTF-8 文件按原始字节核对 SHA，保存不执行内容，能从历史恢复原稿并恢复刚才的修改', async (t) => {
  const opt = await setup(t),
    r = { ...opt, path: '字幕.js' };
  const old = '\ufeff// 逐字\r\n',
    next = 'throw Error("测试：不应执行");\n';
  await writeFile(path.join(opt.rootDirectory, r.path), old, { mode: 0o640 });
  const a = await sourceRead(r);
  assert.equal(a.text, old);
  assert.equal(a.hash, hash(old));
  await assert.rejects(sourceRestore({ ...r, expectedHash: a.hash }), (e) => e.status === 404);
  const updated = await sourceWrite({ ...r, expectedHash: a.hash, text: next });
  assert.equal(updated.hash, hash(next));
  assert.equal(updated.previousHash, a.hash);
  assert.equal((await stat(path.join(opt.rootDirectory, r.path))).mode & 0o777, 0o640);
  assert.deepEqual(await readdir(opt.rootDirectory), [r.path]);
  await assert.rejects(
    sourceWrite({ ...r, expectedHash: a.hash, text: '旧标签页的编辑' }),
    (e) => e.status === 409
  );
  const restored = await sourceRestore({ ...r, expectedHash: updated.hash });
  assert.equal(restored.hash, a.hash);
  assert.equal((await sourceRead(r)).text, old);
  assert.equal((await sourceRestore({ ...r, expectedHash: restored.hash })).hash, updated.hash);
});
test('同一修订的竞态写入只有一个能提交，外部修改产生冲突及损坏历史拒绝', async (t) => {
  const opt = await setup(t),
    r = { ...opt, path: 'film.html' },
    file = path.join(opt.rootDirectory, r.path);
  await writeFile(file, 'one');
  const initial = (await sourceRead(r)).hash;
  const edits = await Promise.allSettled(
    ['two', 'three'].map((text) => sourceWrite({ ...r, expectedHash: initial, text }))
  );
  assert.equal(edits.filter((e) => e.status === 'fulfilled').length, 1);
  assert.equal(edits.find((e) => e.status === 'rejected').reason.status, 409);
  const now = (await sourceRead(r)).hash;
  const rec = path.join(opt.historyDirectory, hash(r.path), now + '.json');
  await writeFile(rec, JSON.stringify({ path: r.path, text: 'corrupt' }));
  await assert.rejects(sourceRestore({ ...r, expectedHash: now }), /历史记录/);
  await writeFile(file, 'edited externally');
  await assert.rejects(sourceWrite({ ...r, text: 'oops', expectedHash: now }), (e) => e.status === 409);
  assert.equal(await readFile(file, 'utf8'), 'edited externally');
});
test('只处理托管区内现有文件，拒绝软硬链接和逃逸历史目录', async (t) => {
  const opt = await setup(t),
    root = opt.rootDirectory,
    parent = path.dirname(root),
    outside = path.join(parent, 'outside.js');
  await writeFile(outside, 'outside');
  await symlink(outside, path.join(root, 'link.js'));
  await link(outside, path.join(root, 'hard.js'));
  await symlink(parent, path.join(root, 'loop'));
  await writeFile(path.join(root, 'x.js'), 'ok');
  assert.deepEqual(
    (await sourceList(opt)).files.map((f) => f.path),
    ['x.js']
  );
  for (const file of [
    'link.js',
    'hard.js',
    'loop/outside.js',
    '../outside.js',
    'x/../../outside.js',
    '/etc/passwd',
    'missing.js',
  ])
    await assert.rejects(sourceWrite({ ...opt, path: file, expectedHash: hash('outside'), text: 'bad' }));
  await assert.rejects(
    sourceWrite({
      ...opt,
      path: 'x.js',
      historyDirectory: path.join(root, 'backup'),
      expectedHash: hash('ok'),
      text: 'new',
    }),
    /之外/
  );
  await assert.rejects(
    sourceWrite({ ...opt, path: 'x.js', expectedHash: hash('ok'), text: 'a'.repeat(1048577) }),
    (e) => e.status === 413
  );
  assert.equal(await readFile(outside, 'utf8'), 'outside');
});
