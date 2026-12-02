import { copyFile, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, relative, isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runRender } from '../assistant/process.mjs';
import { privateEnvironment } from './environment.mjs';

import { embedMarkers } from './markers.mjs';
import { nleFormats } from './delivery-formats.mjs';
const root = fileURLToPath(new URL('../../', import.meta.url));
export async function exportNle(project, format, content, directory, signal) {
  // Upstream snaps other rates to these standards; never silently change a cut.
  if (nleFormats.has(format) && ![24, 25, 30, 50, 60].includes(project.fps))
    throw Error('此剪辑工程格式支持 24、25、30、50、60 fps。');
  const home = await mkdtemp(join(tmpdir(), 'motionweave-nle-'));
  try {
    const env = {
      ...privateEnvironment(home),
      OPENFILM_HOME: join(home, 'profile'),
      OPENFILM_NO_BROWSER: '1',
      PLAYWRIGHT_SKIP_BROWSER_GC: '1',
      PLAYWRIGHT_BROWSERS_PATH:
        process.env.MOTIONWEAVE_BROWSER_CACHE || join(root, '.motionweave', 'browsers'),
    };
    const output = join(home, 'output');
    await mkdir(output);
    if (format === 'srt' || format === 'vtt') {
      const cues = project.clips
        .filter((c) => c.anchorId && c.track === 'V2' && c.kind === 'title')
        .sort((a, b) => a.start - b.start)
        .map((c) => ({
          startMs: Math.round((c.start * 1000) / project.fps),
          durMs:
            Math.round(((c.start + c.duration) * 1000) / project.fps) -
            Math.round((c.start * 1000) / project.fps),
          text: c.text,
        }));
      if (!cues.length) throw Error('请先导入并绑定具有时间码的字幕。');
      await writeFile(join(content, 'captions.json'), JSON.stringify(cues));
    }
    const worker = fileURLToPath(new URL('./nle-worker.mjs', import.meta.url));
    try {
      await runRender(process.execPath, [worker, content, output, format, String(project.fps)], {
        cwd: content,
        env,
        signal,
        timeout: 30 * 60_000,
        maxBuffer: 2 * 1024 * 1024,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      const message = String(error.stderr || '').match(/EXPORT_ERROR: ([^\n]+)/)?.[1];
      if (message)
        throw Error(
          'OpenFilm 交付失败。' + message.replaceAll(content, '<工程>').replaceAll(home, '<渲染目录>'),
          { cause: error }
        );
      throw error;
    }
    const result = JSON.parse(await readFile(join(output, 'result.json'), 'utf8'));
    const within = (file) => {
      const sub = relative(output, file);
      return Boolean(sub && !sub.startsWith('..') && !isAbsolute(sub));
    };
    let dir = result.dir;
    if (nleFormats.has(format)) {
      if (!within(dir)) throw Error('工程生成目录无效');
      for (const file of await readdir(dir)) {
        if (!/\.(xml|fcpxml|json|txt)$/i.test(file)) continue;
        const entry = join(dir, file);
        const original = await readFile(entry, 'utf8');
        let portable = original;
        for (const absolute of [dir, content, output]) {
          for (const alias of new Set([
            absolute,
            absolute.replace(/^\/private\/var\//, '/var/'),
            absolute.replace(/^\/var\//, '/private/var/'),
          ])) {
            const base = pathToFileURL(alias + '/').href;
            portable = portable
              .replaceAll(base.replace('file:///', 'file://localhost/'), '')
              .replaceAll(base, '')
              .replaceAll(alias + '/', '')
              .replaceAll(alias, '');
          }
        }
        if (/\.(xml|fcpxml)$/i.test(file)) portable = embedMarkers(portable, format, project);
        if (portable !== original) await writeFile(entry, portable);
      }
      if (project.markers?.length || project.inOut)
        await writeFile(
          join(dir, 'markers.json'),
          JSON.stringify(
            { fps: project.fps, markers: project.markers || [], inOut: project.inOut ?? null },
            null,
            2
          )
        );
      await writeFile(
        join(dir, 'README-MotionWeave.txt'),
        format === 'jianying' || format === 'capcut'
          ? '将 ZIP 解压成一个独立草稿文件夹，保留 media/ 和 JSON，再用对应剪辑器导入。复杂网页动效可作为预渲染的透明素材调位和剪切。标记和入出点由包内 markers.json 记录，未写入草稿标记轨。\n'
          : '解压整个文件夹并导入 XML。素材在同级 media/ 内，若编辑器提示，请将媒体重新链接到这个文件夹。复杂网页动效随包以渲染片段提供。序列内标记写入 XML；入出点、颜色和片尾之外的标记见 markers.json。\n'
      );
    } else {
      dir = join(home, 'package');
      await mkdir(dir);
      if (!result.outputs?.length || !result.outputs.every(within)) throw Error('输出清单无效。');
      const names = new Set();
      for (const entry of result.outputs) {
        const name = basename(entry);
        if (names.has(name)) throw Error('导出包含同名文件。');
        names.add(name);
        await copyFile(entry, join(dir, name));
      }
    }
    const filename = 'motionweave-' + format + '.zip',
      file = resolve(directory, filename);
    await runRender('zip', ['-q', '-r', '-1', file, '.'], {
      cwd: dir,
      env,
      signal,
      timeout: 300000,
      maxBuffer: 1024 * 1024,
    });
    return { file, filename };
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}
