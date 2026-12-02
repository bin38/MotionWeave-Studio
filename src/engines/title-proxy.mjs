import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateEnvironment } from './environment.mjs';
import { runRender } from '../assistant/process.mjs';
import { titlePage } from './openfilm.mjs';
import { fileSha256 } from './editroom-proxy.mjs';
const root = fileURLToPath(new URL('../../', import.meta.url));
export async function titleProxy(project, clip, folder, index, signal) {
  const home = await mkdtemp(join(tmpdir(), 'mw-title-'));
  const src = 'title-' + String(index).padStart(4, '0') + '.html';
  const relative = 'assets/proxy-' + String(index).padStart(4, '0') + '.mov';
  try {
    const dir = join(home, 'project');
    await mkdir(join(dir, '.openfilm'), { recursive: true });
    const html = titlePage(project, clip);
    await writeFile(join(dir, 'index.html'), html);
    await writeFile(
      join(dir, 'film.html'),
      `<!doctype html><meta name="viewport" content="width=${project.width},height=${
        project.height
      }"><section><iframe id="title" at="0" src="index.html#t=0,${
        clip.duration / project.fps
      }"></iframe></section>`
    );
    await writeFile(join(dir, '.openfilm', 'opened'), '');
    await writeFile(join(folder, src), html);
    const bin = join(
      root,
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'openfilm.cmd' : 'openfilm'
    );
    const env = {
      ...privateEnvironment(home),
      PLAYWRIGHT_BROWSERS_PATH:
        process.env.MOTIONWEAVE_BROWSER_CACHE || join(root, '.motionweave', 'browsers'),
      PLAYWRIGHT_SKIP_BROWSER_GC: '1',
      OPENFILM_NO_BROWSER: '1',
      OPENFILM_HOME: join(home, 'profile'),
    };
    await runRender(
      bin,
      ['render', '--fps', String(project.fps), '--alpha', '--out', join(folder, relative)],
      { cwd: dir, env, signal, timeout: 1800000, maxBuffer: 1024 * 1024 }
    );
    const asset = {
      id: randomUUID().toUpperCase(),
      name: '标题动效 · ' + clip.text,
      kind: 'video',
      path: relative,
      relativePath: relative,
      duration: clip.duration / project.fps,
      width: project.width,
      height: project.height,
      fps: project.fps,
      hasAudio: false,
    };
    return { asset, source: src, sha256: await fileSha256(join(folder, relative)) };
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}
