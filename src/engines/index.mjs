import { validatedKeys } from '../domain/keyframes.mjs';
import { privateEnvironment } from './environment.mjs';
import { exportNle } from './nle-export.mjs';
import { deliveryFormats } from './delivery-formats.mjs';
import { runRender } from '../assistant/process.mjs';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { access, copyFile, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { writeOpenFilm } from './openfilm.mjs';
import { writeOpenMotion } from './openmotion.mjs';
import { writeEditroom } from './editroom.mjs';
import { durationFrames } from './timeline.mjs';

const run = promisify(execFile);
const formats = new Set(['mp4', 'mp4-hyperframes', 'mp4-native', 'openfilm', 'openmotion', 'editroom']);
const extensions = new Set([
  '.mp4',
  '.mov',
  '.m4v',
  '.webm',
  '.mkv',
  '.avi',
  '.wav',
  '.mp3',
  '.m4a',
  '.aac',
  '.flac',
  '.ogg',
  '.aiff',
  '.aif',
  '.opus',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.avif',
  '.bmp',
  '.tif',
  '.tiff',
]);
const root = fileURLToPath(new URL('../../', import.meta.url));
const guides = {
  openfilm:
    '在 OpenFilm Studio 中打开解压后的工程目录。film.html 保存轨道和片段，shot-*.html 保存各标题和动效。\n',
  openmotion:
    '解压后使用 OpenMotion 打开包含 index.html 的 HyperFrames 工程。GSAP 和素材均在 assets/ 目录。\n',
  editroom:
    '解压整个目录后在 Editroom 打开 Timeline.room。保留旁边的 assets/ 文件夹，原位编辑素材或文字。弹出文字的两段缩放各对应一个标题。原版 Editroom 无恒定透明度或露边缩放时，会为此类视觉片段提供派生透明素材；原始素材和链接音轨仍在包内。自定义多关键帧标题在原版 Editroom 中使用透明 ProRes 片段，包内保留 HTML 源及可恢复的关键帧数据。\n',
};

async function probe(path, kind, home) {
  const { stdout } = await run(
    'ffprobe',
    ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_streams', '-show_format', '-of', 'json', path],
    { env: privateEnvironment(home), timeout: 30_000, maxBuffer: 1024 * 1024 }
  );
  const { streams = [], format } = JSON.parse(stdout);
  const visual = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const hasAudio = streams.some((s) => s.codec_type === 'audio');
  if ((kind === 'audio' && !hasAudio) || (kind !== 'audio' && !visual)) {
    throw new Error('媒体内容与素材类型不符');
  }
  const [num, den] = (visual?.avg_frame_rate ?? '0/1').split('/').map(Number);
  return {
    seconds: Number(format.duration) || 0,
    width: visual?.width ?? 0,
    height: visual?.height ?? 0,
    fps: num && den ? num / den : 0,
    hasAlpha: /^(?:yuva|rgba|argb|abgr|bgra|gbrap|ya\d)/.test(visual?.pix_fmt ?? ''),
    hasAudio,
  };
}

async function collectMedia(project, folder, assetPath, needsProbe, renderOnly) {
  const result = new Map();
  await mkdir(join(folder, 'assets'));
  const used = new Set(project.clips.map((clip) => clip.assetId));
  for (const [i, asset] of project.assets.entries()) {
    if (renderOnly && !used.has(asset.id)) continue;
    const extension = extname(asset.name).toLowerCase();
    if (!extensions.has(extension)) throw new Error('此素材格式不能导出：' + asset.name);
    const file = 'assets/media-' + String(i + 1).padStart(4, '0') + extension;
    const path = await assetPath(asset);
    const metadata = needsProbe ? await probe(path, asset.kind, folder) : {};
    await copyFile(path, join(folder, file), constants.COPYFILE_FICLONE);
    result.set(asset.id, { ...asset, ...metadata, nativeId: randomUUID().toUpperCase(), file });
  }
  return result;
}

async function renderCommand(format, openfilmBin) {
  const hyperframes = format === 'mp4-hyperframes';
  const native = format === 'mp4-native';
  const name = native ? 'Editroom' : hyperframes ? 'HyperFrames' : 'OpenFilm';
  const bin = native
    ? process.env.MOTIONWEAVE_EDITROOM_RENDER_BIN || join(root, '.motionweave-tools', 'EditroomRender')
    : hyperframes
    ? process.env.MOTIONWEAVE_HYPERFRAMES_BIN || join(root, 'node_modules', '.bin', 'hyperframes')
    : openfilmBin;
  if (!bin || !isAbsolute(bin)) throw new Error(name + ' 渲染器需要可信的绝对路径');
  try {
    await access(bin, constants.X_OK);
  } catch {
    if (native)
      throw new Error(
        'Editroom 原生渲染器未构建或不可执行。请安装本机 helper，或设置 MOTIONWEAVE_EDITROOM_RENDER_BIN。'
      );
    throw new Error(
      hyperframes
        ? '未配置 HyperFrames 渲染器。请设置 MOTIONWEAVE_HYPERFRAMES_BIN 为已安装 CLI 的绝对路径。'
        : '未找到 OpenFilm 渲染器，请安装项目依赖。'
    );
  }
  return { bin, name, native, hyperframes };
}

async function render(project, directory, content, { bin, name, native, hyperframes }, signal) {
  const home = await mkdtemp(join(tmpdir(), 'motionweave-render-'));
  try {
    const env = privateEnvironment(home);
    const filename = native
      ? 'motionweave-native.mp4'
      : hyperframes
      ? 'motionweave-hyperframes.mp4'
      : 'motionweave.mp4';
    const file = resolve(directory, filename);
    let args;
    if (native) {
      args = [join(content, 'Timeline.room'), file];
    } else if (hyperframes) {
      env.HYPERFRAMES_SKIP_SKILLS = '1';
      env.HYPERFRAMES_NO_TELEMETRY = '1';
      env.HYPERFRAMES_CONFIG_DIR = join(home, 'hyperframes');
      // Screenshot capture works across Chrome versions with different
      // experimental canvas APIs; keep the same mode for preview fixtures.
      env.PRODUCER_EXPERIMENTAL_FAST_CAPTURE = '0';
      const chrome = process.env.MOTIONWEAVE_CHROME_BIN;
      if (chrome) {
        if (!isAbsolute(chrome)) throw new Error('MOTIONWEAVE_CHROME_BIN 必须为绝对路径');
        await access(chrome);
        env.HYPERFRAMES_BROWSER_PATH = chrome;
      }
      args = [
        'render',
        content,
        '-o',
        file,
        '--fps',
        String(project.fps),
        '--workers',
        '1',
        '--experimental-fast-capture=false',
      ];
    } else {
      const cache = process.env.MOTIONWEAVE_BROWSER_CACHE || join(root, '.motionweave', 'browsers');
      if (!isAbsolute(cache)) throw new Error('MOTIONWEAVE_BROWSER_CACHE 必须为绝对路径');
      env.OPENFILM_HOME = join(home, 'openfilm');
      env.OPENFILM_NO_BROWSER = '1';
      env.PLAYWRIGHT_SKIP_BROWSER_GC = '1';
      env.PLAYWRIGHT_BROWSERS_PATH = cache;
      await mkdir(env.OPENFILM_HOME, { recursive: true });
      await mkdir(join(content, '.openfilm'), { recursive: true });
      // Skip the optional background Studio and its agent integrations.
      await writeFile(join(content, '.openfilm', 'opened'), '');
      args = ['render', '--fps', String(project.fps), '--out', file];
    }
    await runRender(bin, args, {
      cwd: content,
      env,
      signal,
      timeout: 30 * 60_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    if (!(await stat(file)).size) throw new Error('渲染器返回空文件');
    return { file, filename };
  } catch (err) {
    if (err.stderr || err.stdout) {
      const message = String(err.stderr || err.stdout)
        .trim()
        .split('\n')
        .slice(-2)
        .join(' ')
        .slice(-420);
      throw new Error(
        name + ' 导出失败。' + message.replaceAll(home, '<render>').replaceAll(content, '<project>'),
        { cause: err }
      );
    }
    throw err;
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

// Internal entry for native workspace snapshots. It invokes the very same
// renderer and environment as unified timeline exports; it does not regenerate
// the composition from the MotionWeave snapshot.
export async function renderPreparedSource({ format, directory, content, fps, signal }) {
  const openfilmBin = join(
    root,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'openfilm.cmd' : 'openfilm'
  );
  const command = await renderCommand(format, openfilmBin);
  return render({ fps }, directory, content, command, signal);
}

export async function exportProject({ project, format, directory, assetPath, openfilmBin, signal }) {
  signal?.throwIfAborted();
  if (!formats.has(format) && !deliveryFormats.has(format)) throw new Error('不支持这种导出格式');
  if (
    ![project.width, project.height, project.fps].every((n) => Number.isSafeInteger(n) && n > 0) ||
    project.clips.some(
      (c) =>
        !Number.isSafeInteger(c.start) ||
        c.start < 0 ||
        !Number.isSafeInteger(c.duration) ||
        c.duration <= 0 ||
        !Number.isSafeInteger(c.start + c.duration)
    )
  ) {
    throw new Error('画布尺寸、帧率或时间轴帧位置无效');
  }
  for (const clip of project.clips) if (clip.keyframes !== undefined) validatedKeys(clip.keyframes);
  if (!durationFrames(project)) throw new Error('时间轴为空，请先添加片段');
  const content = join(directory, 'content');
  await mkdir(content);
  try {
    return await buildExport({ project, format, directory, content, assetPath, openfilmBin, signal });
  } finally {
    await rm(content, { recursive: true, force: true });
  }
}

async function buildExport({ project, format, directory, content, assetPath, openfilmBin, signal }) {
  const hyperframes = format === 'openmotion' || format === 'mp4-hyperframes';
  const native = format === 'editroom' || format === 'mp4-native';
  const command = format.startsWith('mp4') ? await renderCommand(format, openfilmBin) : null;
  const media = await collectMedia(project, content, assetPath, native || hyperframes, Boolean(command));
  if (native)
    await writeEditroom(project, content, media, { nativeExtensions: format === 'mp4-native', signal });
  else if (hyperframes) await writeOpenMotion(project, content, media);
  else
    await writeOpenFilm(project, content, media, {
      nativeText: ['jianying', 'capcut', 'fcpxml'].includes(format),
    });
  signal?.throwIfAborted();
  if (deliveryFormats.has(format)) return exportNle(project, format, content, directory, signal);
  if (command) return render(project, directory, content, command, signal);
  const interchange = {
    ...(project.trackStates ? { trackStates: project.trackStates } : {}),
    ...(project.board?.cards?.length ? { board: project.board } : {}),
    schemaVersion: 1,
    name: project.name,
    width: project.width,
    height: project.height,
    fps: project.fps,
    ...(project.markers?.length
      ? { markers: project.markers.map(({ id, label, frame, color }) => ({ id, label, frame, color })) }
      : {}),
    ...(project.inOut ? { inOut: { start: project.inOut.start, end: project.inOut.end } } : {}),
    clips: project.clips.map((clip) => {
      const fields = [
        'id',
        'kind',
        'track',
        'start',
        'duration',
        'sourceStart',
        'text',
        'assetId',
        'anchorId',
        'color',
        'x',
        'y',
        'fontSize',
        'typography',
        'effect',
        'pop',
        'keyframes',
        'linkGroup',
        'motionOffset',
        'volume',
        'muted',
        'opacity',
        'scale',
      ];
      return Object.fromEntries(
        fields.filter((key) => Object.hasOwn(clip, key)).map((key) => [key, clip[key]])
      );
    }),
    assets: [...media.values()].map(({ id, name, kind, file }) => ({ id, name, kind, file })),
  };
  await writeFile(join(content, 'motionweave.json'), JSON.stringify(interchange, null, 2) + '\n');
  await writeFile(
    join(content, 'README.txt'),
    guides[format] + 'MotionWeave 恢复使用同包 motionweave.json 中的导出时快照。\n'
  );
  const filename = 'motionweave-' + format + '.zip';
  const file = resolve(directory, filename);
  await run('zip', ['-q', '-r', '-1', file, '.'], {
    cwd: content,
    env: privateEnvironment(content),
    timeout: 300_000,
  });
  return { file, filename };
}
