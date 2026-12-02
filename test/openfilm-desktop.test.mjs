import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { desktopAvailable, openDesktop } from '../src/workspace/openfilm-desktop.mjs';

test('打包桌面 OpenFilm 的本地安装检测不会宣称支持隔离直达', async () => {
  const status = await desktopAvailable();
  assert.equal(typeof status.installed, 'boolean');
  assert.equal(status.available, false);
  assert.equal(status.isolatedLaunch, false);
  assert.equal(status.release, 'https://github.com/openfilm/openfilm/releases/tag/v0.5.2');
  assert.match(status.manual, /Open Project/);
});
test('原生 profile 不满足约束时不会启动、写入配置或创建用户 profile', async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), 'mw-desktop-status-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  assert.equal(
    (
      await openDesktop({
        sourceDirectory: path.join(folder, 'film'),
        profileDirectory: path.join(folder, 'profile'),
      })
    ).opened,
    false
  );
  assert.deepEqual(await readdir(folder), []);
  await assert.rejects(openDesktop({ sourceDirectory: 'relative', profileDirectory: folder }), /绝对路径/);
});
