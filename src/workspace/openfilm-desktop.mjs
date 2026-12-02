import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const release = 'https://github.com/openfilm/openfilm/releases/tag/v0.5.2';
const explanation =
  'OpenFilm 0.5.2 发布版启动时会注册系统 openfilm:// 协议，并使用发布版用户数据位置；它的启动链接只接收 Community 条目。工作台无法保证在独立 profile 内直接打开这个本地工程。';

// Inspect only conventional application bundle entry points. In particular do
// not start Electron for a capabilities probe: even its early startup touches
// system protocol registration, before the single-instance check.
export async function desktopAvailable() {
  const candidates =
    process.platform === 'darwin'
      ? [
          path.join(root, '.motionweave-tools', 'OpenFilm.app'),
          '/Applications/OpenFilm.app',
          path.join(homedir(), 'Applications', 'OpenFilm.app'),
        ]
      : [];
  let installed = false;
  for (const bundle of candidates) {
    if (
      await access(path.join(bundle, 'Contents', 'MacOS', 'OpenFilm'), constants.X_OK).then(
        () => true,
        () => false
      )
    ) {
      installed = true;
      break;
    }
  }
  return {
    available: false,
    installed,
    isolatedLaunch: false,
    release,
    detail: explanation,
    manual:
      '保留全部源文件，解压工程后在 OpenFilm 桌面版选择 File → Open Project…，选取包含 film.html 的文件夹。桌面账号、生成服务与系统权限由用户在该应用内管理。',
  };
}

// Kept separate from launching the verified isolated web Studio. Do not
// degrade to `open -a`, which would attach the user's normal desktop session.
export async function openDesktop({ sourceDirectory, profileDirectory } = {}) {
  if (!path.isAbsolute(sourceDirectory || '') || !path.isAbsolute(profileDirectory || ''))
    throw new Error('请提供本地工程和私有 profile 的绝对路径。');
  const { detail, manual, release } = await desktopAvailable();
  return { opened: false, detail, manual, release };
}
