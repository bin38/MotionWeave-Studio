import { createHash } from 'node:crypto';
import path from 'node:path';
import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { runReferenceFfmpeg } from '../assistant/attachments.mjs';
import { fail } from '../store.mjs';
import { editMarkers } from './navigation.mjs';

export function markAnalysis(project, points) {
  if (!Array.isArray(points) || points.length < 1 || points.length > 300)
    throw fail('请提供 1–300 个分析标记。');
  return points.reduce(
    (p, point) =>
      editMarkers(p, { op: 'add', label: point.label, frame: point.frame, color: point.color || 'blue' }),
    project
  );
}
export async function inspectMedia({ store, project, clipId, at, kind, signal }) {
  const clip = project.clips.find((c) => c.id === clipId),
    asset = project.assets.find((a) => a.id === clip?.assetId);
  if (!clip || !asset) throw fail('请先选择有源文件的媒体片段。');
  if (!['scopes', 'scenes', 'silence'].includes(kind)) throw fail('分析类型无效。');
  if ((kind === 'silence' && asset.kind === 'image') || (kind !== 'silence' && asset.kind === 'audio'))
    throw fail('所选素材没有对应的画面或音轨。');
  const file = store.assetPath(project, asset),
    fps = project.fps;
  const grab = async (beforeInput, afterInput) =>
    runReferenceFfmpeg({
      file,
      beforeInput,
      afterInput,
      signal,
      timeout: 120000,
      captureDiagnostics: kind !== 'scopes',
    });
  if (kind === 'scopes') {
    if (!Number.isSafeInteger(at) || at < clip.start || at >= clip.start + clip.duration)
      throw fail('请把播放头移进选中的片段。');
    const time = asset.kind === 'image' ? 0 : ((clip.sourceStart || 0) + at - clip.start) / fps;
    const before = time ? ['-ss', String(time)] : [];
    const hash = createHash('sha256')
      .update(asset.url + '|' + time.toFixed(6))
      .digest('hex');
    const group = [
        hash.slice(0, 8),
        hash.slice(8, 12),
        hash.slice(12, 16),
        hash.slice(16, 20),
        hash.slice(20, 32),
      ].join('-'),
      base = path.join(store.dir(project.id), 'analysis');
    await mkdir(base, { recursive: true, mode: 0o700 });

    const panels = [
      ['image', '源画面', 'scale=512:-2'],
      [
        'waveform',
        '亮度波形',
        'scale=512:288,format=yuv444p,waveform=display=stack:components=1:graticule=green:flags=numbers+dots',
      ],
      [
        'histogram',
        'RGB 直方图',
        'scale=512:288,format=gbrp,histogram=display_mode=overlay:level_height=220:scale_height=16',
      ],
      ['vectorscope', '色度矢量图', 'scale=512:288,format=yuv444p,vectorscope=mode=color2:graticule=green'],
    ];
    const result = {
      kind,
      frame: at,
      images: panels.map(([name, label]) => ({
        label,
        url: '/api/projects/' + project.id + '/analysis/' + group + '/' + name + '.png',
      })),
      points: [],
      summary: '源素材第 ' + time.toFixed(3) + ' 秒，画面、亮度与色彩示波均来自同一帧。',
    };
    if (
      await stat(path.join(base, group, 'image.png')).then(
        (v) => v.isFile(),
        () => false
      )
    )
      return result;
    const temp = await mkdtemp(path.join(base, '.scope-'));
    try {
      for (const [name, , vf] of panels) {
        await grab(before, [
          '-map',
          '0:v:0',
          '-an',
          '-vf',
          vf,
          '-frames:v',
          '1',
          '-y',
          path.join(temp, name + '.png'),
        ]);
        if (!(await stat(path.join(temp, name + '.png'))).size) throw fail('未采到有效画面。');
      }
      try {
        await rename(temp, path.join(base, group));
      } catch (e) {
        if (!['EEXIST', 'ENOTEMPTY'].includes(e.code)) throw e;
        await rm(temp, { recursive: true, force: true });
      }
      return result;
    } catch (e) {
      await rm(temp, { recursive: true, force: true });
      if (signal?.aborted) throw e;
      throw fail('示波器读取失败，请检查素材或 FFmpeg 滤镜。');
    }
  }
  if (clip.duration / fps > 900) throw fail('请将分析区间裁短到 15 分钟以内。');
  const before = ['-ss', String((clip.sourceStart || 0) / fps)];
  const args = ['-nostats', '-hide_banner', '-t', String(clip.duration / fps), '-loglevel', 'info'];
  const point = (s, label) => ({
    frame: Math.max(
      clip.start,
      Math.min(clip.start + clip.duration - 1, clip.start + Math.round(Number(s) * fps))
    ),
    label,
  });
  try {
    if (kind === 'scenes') {
      const { stderr } = await grab(before, [
        ...args,
        '-map',
        '0:v:0',
        '-an',
        '-vf',
        "scale=160:-2,select='gt(scene,0.30)',showinfo",
        '-f',
        'null',
        '-',
      ]);
      const points = [...String(stderr).matchAll(/\bpts_time:([\d.]+)/g)]
        .slice(0, 300)
        .map((m, i) => point(m[1], '镜头切换 ' + (i + 1)));
      return {
        kind,
        images: [],
        points,
        summary: '在选中片段的源范围内检测到 ' + points.length + ' 处明显画面变化（场景阈值 0.30）。',
      };
    }
    const { stderr } = await grab(before, [
      ...args,
      '-map',
      '0:a:0',
      '-vn',
      '-af',
      'silencedetect=n=-38dB:d=0.25',
      '-f',
      'null',
      '-',
    ]);
    const points = [...String(stderr).matchAll(/silence_(start|end):\s*([\d.]+)/g)]
      .slice(0, 300)
      .map((m) => point(m[2], m[1] === 'start' ? '停顿开始' : '停顿结束'));
    return {
      kind,
      images: [],
      points,
      summary:
        '按 −38 dB、至少 0.25 秒的门限检测到 ' +
        points.filter((p) => p.label === '停顿开始').length +
        ' 段停顿。',
    };
  } catch (e) {
    if (signal?.aborted) throw e;
    throw fail('不能分析此音视频流，请检查时长、音轨和本机 FFmpeg。');
  }
}
