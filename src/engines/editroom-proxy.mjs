import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { runRender } from '../assistant/process.mjs';
import { privateEnvironment } from './environment.mjs';
import { position } from './timeline.mjs';

export async function fileSha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export const transparentTrackGuard = {
  on: true,
  color: { r: 0, g: 0, b: 0, a: 1 },
  opacity: 0,
  blur: 0,
  distance: 0,
};

// The upstream editor does not have clip-level static opacity; when zoomed
// in it also constrains the centre. Make just that clip portable. All source
// media remain in the package and the original sound remains independently linked.
export async function editroomProxy(project, folder, clip, item, index, geometry, signal) {
  const still = item.kind === 'image',
    ext = still ? 'png' : 'mov';
  const file = 'assets/proxy-' + String(index).padStart(4, '0') + '.' + ext;
  const args = ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-threads', '2'];
  if (!still && clip.sourceStart) args.push('-ss', String(clip.sourceStart / project.fps));
  args.push('-i', join(folder, item.file), '-an', '-sn', '-dn', '-map_metadata', '-1');
  const { x, y } = position(clip),
    scale = clip.scale ?? 1,
    opacity = clip.opacity ?? 1;
  const color = 'format=rgba,colorchannelmixer=aa=' + opacity;
  let w = item.width,
    h = item.height;
  if (geometry) {
    w = project.width;
    h = project.height;
    const scaleW = Math.max(2, Math.round((w * scale) / 2) * 2),
      scaleH = Math.max(2, Math.round((h * scale) / 2) * 2);
    const layer = `scale=${scaleW}:${scaleH}:force_original_aspect_ratio=decrease,setsar=1,${color}`;
    const graph = `[0:v]fps=${project.fps},${layer}[v];color=c=black@0:s=${w}x${h}:r=${
      project.fps
    },format=rgba[b];[b][v]overlay=x=${x * w}-overlay_w/2:y=${y * h}-overlay_h/2:shortest=1:format=auto`;
    args.push('-filter_complex', graph);
  } else args.push('-vf', (still ? '' : 'fps=' + project.fps + ',') + color);
  if (still) args.push('-frames:v', '1', '-c:v', 'png');
  else
    args.push(
      '-frames:v',
      String(clip.duration),
      '-c:v',
      'prores_ks',
      '-profile:v',
      '4',
      '-pix_fmt',
      'yuva444p10le'
    );
  args.push('-threads', '2', '-y', join(folder, file));
  await runRender('ffmpeg', args, {
    cwd: folder,
    env: privateEnvironment(folder),
    signal,
    timeout: 30 * 60_000,
    maxBuffer: 256 * 1024,
  });
  return {
    sha256: await fileSha256(join(folder, file)),
    asset: {
      id: randomUUID().toUpperCase(),
      name: item.name + ' · ' + (geometry ? '已合成构图' : '透明度 ' + Math.round(opacity * 100) + '%'),
      kind: item.kind,
      path: file,
      relativePath: file,
      duration: clip.duration / project.fps,
      width: w,
      height: h,
      fps: project.fps,
      hasAudio: false,
    },
  };
}
