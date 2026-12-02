import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, open, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fail, recordUndo } from '../store.mjs';
import { assertUnlocked, trackEffects } from '../domain/tracks.mjs';
import { validateInterchangeTimeline } from '../domain/timeline.mjs';

const definitions = {
  speed: ['rate'],
  speedRamp: ['from', 'to', 'ease'],
  blurRegion: ['x', 'y', 'w', 'h', 'radius'],
  shapeMask: ['shape', 'x', 'y', 'w', 'h', 'invert', 'background'],
  dropShadow: ['shape', 'x', 'y', 'w', 'h', 'dx', 'dy', 'blur', 'opacity', 'color', 'background'],
  reverse: [],
  freeze: ['frame', 'frames'],
  detachAudio: ['track'],
  color: ['brightness', 'contrast', 'saturation', 'hue'],
  normalize: ['targetLufs'],
  audioFade: ['inFrames', 'outFrames'],
  chromaKey: ['color', 'similarity', 'blend', 'background'],
  lut: ['name', 'cube'],
  transition: ['kind', 'frames', 'nextClipId'],
};
const labels = {
  speed: '变速',
  speedRamp: '曲线变速',
  blurRegion: '局部模糊',
  shapeMask: '几何遮罩',
  dropShadow: '几何投影',
  reverse: '倒放',
  freeze: '定格',
  detachAudio: '分离音频',
  color: '调色',
  normalize: '响度标准化',
  audioFade: '音频淡入淡出',
  chromaKey: '绿幕换底',
  lut: 'LUT',
  transition: '转场',
};
const demuxers = {
  mp4: 'mov',
  m4v: 'mov',
  mov: 'mov',
  m4a: 'mov',
  webm: 'matroska',
  mkv: 'matroska',
  png: 'png_pipe',
  jpeg: 'jpeg_pipe',
  jpg: 'jpeg_pipe',
  webp: 'webp_pipe',
  wav: 'wav',
  ogg: 'ogg',
  flac: 'flac',
  mp3: 'mp3',
};
function number(value, low, high, name, integer = false) {
  if (!Number.isFinite(value) || value < low || value > high || (integer && !Number.isSafeInteger(value)))
    throw fail(name + '超出支持范围');
  return value;
}
function hex(value) {
  if (typeof value !== 'string' || !/^#[a-fA-F0-9]{6}$/.test(value)) throw fail('请使用六位颜色值');
  return '0x' + value.slice(1);
}
function visualDefaults(c) {
  return (c.scale ?? 1) === 1 && (c.opacity ?? 1) === 1 && (c.x ?? 0.5) === 0.5 && (c.y ?? 0.5) === 0.5;
}
function inputArgs(file, fd, seek) {
  const format = demuxers[path.extname(file).slice(1).toLowerCase()];
  if (!format) throw fail('该素材容器暂不能在素材处理器中打开');
  return [
    '-protocol_whitelist',
    'fd',
    '-f',
    format,
    ...(format === 'mov' ? ['-enable_drefs', '0', '-use_absolute_path', '0'] : []),
    ...(seek == null ? [] : ['-ss', String(seek)]),
    '-fd',
    String(fd),
    '-i',
    'fd:',
  ];
}
async function command(bin, args, { dir, files = [], signal, timeout = 1800000 }) {
  signal?.throwIfAborted();
  const handles = [];
  let proc, timer, kill;
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    TMPDIR: dir,
    USERPROFILE: dir,
    LANG: 'C',
    ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
  };
  try {
    for (const f of files) handles.push(await open(f, 'r'));
    proc = spawn(bin, args, {
      cwd: dir,
      env,
      stdio: ['ignore', 'pipe', 'pipe', ...handles.map((h) => h.fd)],
      windowsHide: true,
    });
    kill = () => proc.kill('SIGKILL');
    signal?.addEventListener('abort', kill, { once: true });
    if (signal?.aborted) kill();
    timer = setTimeout(kill, timeout);
    timer.unref();
    let stdout = '',
      stderr = '';
    proc.stdout.on('data', (c) => (stdout = (stdout + c).slice(-300000)));
    proc.stderr.on('data', (c) => (stderr = (stderr + c).slice(-300000)));
    const [code] = await once(proc, 'close');
    signal?.throwIfAborted();
    if (code !== 0)
      throw fail(
        'FFmpeg 未完成素材处理。' +
          stderr.trim().split('\n').slice(-2).join(' ').replaceAll(dir, '<工作目录>').slice(-400)
      );
    return { stdout, stderr };
  } finally {
    clearTimeout(timer);
    if (kill) signal?.removeEventListener('abort', kill);
    await Promise.all(handles.map((h) => h.close()));
  }
}
const baseArgs = [
  '-hide_banner',
  '-nostdin',
  '-v',
  'error',
  '-filter_complex_threads',
  '1',
  '-filter_threads',
  '1',
  '-threads',
  '2',
];
async function metadata(file, dir, signal) {
  const { stdout } = await command(
    'ffprobe',
    ['-v', 'error', ...inputArgs(file, 3), '-show_streams', '-show_format', '-of', 'json'],
    { dir, files: [file], signal, timeout: 30000 }
  );
  const { streams, format } = JSON.parse(stdout);
  const v = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  return {
    audioChannels: streams.find((s) => s.codec_type === 'audio')?.channels ?? 0,
    rotation: Number(v?.side_data_list?.find((s) => Number.isFinite(Number(s.rotation)))?.rotation ?? 0),
    hasAudio: streams.some((s) => s.codec_type === 'audio'),
    width: v?.width,
    height: v?.height,
    seconds: Number(format.duration),
  };
}
function tempo(rate) {
  const filters = [];
  while (rate > 2) {
    filters.push('atempo=2');
    rate /= 2;
  }
  while (rate < 0.5) {
    filters.push('atempo=0.5');
    rate *= 2;
  }
  return [...filters, 'atempo=' + rate];
}
const seconds = (frames, fps) => (frames / fps).toFixed(9);
const audioCodec = ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000'];
const videoCodec = [
  '-c:v',
  'libx264',
  '-pix_fmt',
  'yuv420p',
  '-crf',
  '17',
  '-preset',
  'veryfast',
  '-threads',
  '2',
];
function outputFile(dir, kind) {
  return path.join(dir, 'result.' + { image: 'png', audio: 'wav', video: 'mp4' }[kind]);
}
function sourceInfo(clip) {
  return Object.fromEntries(
    [
      'id',
      'assetId',
      'track',
      'start',
      'duration',
      'sourceStart',
      'volume',
      'muted',
      'opacity',
      'scale',
      'x',
      'y',
    ]
      .filter((k) => k in clip)
      .map((k) => [k, clip[k]])
  );
}

function cubeFile(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 256 * 1024)
    throw fail('请选择 256 KiB 以内的 3D .cube 文本');
  let size = 0,
    rows = 0;
  const output = [],
    numeric = (word) =>
      /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(word) && Number.isFinite(Number(word));
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.split('#')[0].trim();
    if (!line || /^TITLE\s/.test(line)) continue;
    const words = line.split(/\s+/);
    if (words[0] === 'LUT_3D_SIZE' && words.length === 2 && !size) {
      size = number(Number(words[1]), 2, 33, 'LUT 边长', true);
      output.push('LUT_3D_SIZE ' + size);
      continue;
    }
    if (
      ['DOMAIN_MIN', 'DOMAIN_MAX'].includes(words[0]) &&
      words.length === 4 &&
      words.slice(1).every(numeric)
    ) {
      output.push(words.join(' '));
      continue;
    }
    if (!size || words.length !== 3 || !words.every(numeric)) throw fail('LUT 包含未知指令或无效采样值');
    rows++;
    output.push(words.join(' '));
  }
  if (!size || rows !== size ** 3) throw fail('LUT 的立方体采样数量不匹配');
  return output.join('\n') + '\n';
}

async function processSimple({ source, asset, clip, info, fps, dir, op, p, signal }) {
  const isImage = asset.kind === 'image',
    hasVideo = asset.kind !== 'audio',
    hasAudio = info.hasAudio;
  const af = [],
    vf = [],
    start = clip.sourceStart ?? 0;
  let frames = clip.duration,
    seek = start;
  let kind = asset.kind;
  const trim = seconds(clip.duration, fps);
  if (
    ['color', 'chromaKey', 'lut', 'freeze', 'blurRegion', 'shapeMask', 'dropShadow'].includes(op) &&
    !hasVideo
  )
    throw fail('请先选中画面素材');
  if (['normalize', 'audioFade', 'detachAudio'].includes(op) && !hasAudio) throw fail('这段素材没有音轨');
  if (['reverse', 'speed', 'speedRamp'].includes(op) && isImage) throw fail('静态图片无需变速或倒放');
  if (op === 'speedRamp') return speedRamp({ source, asset, clip, info, fps, dir, p, signal });
  if (op === 'speed') {
    return fixedSpeed({ source, asset, clip, info, fps, dir, p, signal });
  } else if (op === 'reverse') {
    // Reverse large assets in bounded chunks instead of buffering the entire clip.
    return reverseMedia({ source, asset, clip, info, fps, dir, signal });
  } else if (op === 'freeze') {
    seek += number(p.frame ?? 0, 0, clip.duration - 1, '取帧位置', true);
    frames = number(p.frames ?? clip.duration, 1, 8 * 3600 * fps, '定格时长', true);
    kind = 'image';
  } else if (op === 'detachAudio') {
    if (asset.kind !== 'video') throw fail('请选择含声音的视频片段');
    kind = 'audio';
  } else if (op === 'color') {
    vf.push(
      'eq=brightness=' +
        number(p.brightness ?? 0, -1, 1, '亮度') +
        ':contrast=' +
        number(p.contrast ?? 1, 0, 3, '对比度') +
        ':saturation=' +
        number(p.saturation ?? 1, 0, 3, '饱和度')
    );
    const hue = number(p.hue ?? 0, -180, 180, '色相');
    if (hue) vf.push('hue=h=' + hue);
  } else if (op === 'lut') {
    if (p.name != null && (typeof p.name !== 'string' || p.name.length > 128)) throw fail('LUT 名称无效');
    await writeFile(path.join(dir, 'lookup.cube'), cubeFile(p.cube), { mode: 0o600 });
    vf.push('lut3d=file=lookup.cube:interp=tetrahedral');
  } else if (['blurRegion', 'shapeMask', 'dropShadow'].includes(op)) {
    vf.push(regionFilter(op, p, info));
  } else if (op === 'chromaKey') {
    const c = hex(p.color ?? '#00ff00'),
      bg = hex(p.background ?? '#10131b');
    const sim = number(p.similarity ?? 0.18, 0.01, 1, '键色范围'),
      blend = number(p.blend ?? 0.06, 0, 1, '边缘柔化');
    // Fixed RGB background is explicit in the resulting recipe. Preserve timing and sound.
    vf.push(
      'format=rgba',
      'colorkey=' + c + ':' + sim + ':' + blend,
      'split[fg][bgsrc];[bgsrc]drawbox=x=0:y=0:w=iw:h=ih:color=' +
        bg +
        '@1:t=fill:replace=1[bg];[bg][fg]overlay=format=auto'
    );
  } else if (op === 'audioFade') {
    const i = number(p.inFrames ?? 0, 0, frames, '淡入帧数', true),
      o = number(p.outFrames ?? 0, 0, frames, '淡出帧数', true);
    if (i + o > frames) throw fail('淡入与淡出的时长之和超过片段长度');
    if (i) af.push('afade=t=in:st=0:d=' + seconds(i, fps));
    if (o) af.push('afade=t=out:st=' + seconds(frames - o, fps) + ':d=' + seconds(o, fps));
  } else if (op === 'normalize') {
    const target = number(p.targetLufs ?? -16, -30, -9, '目标响度');
    const loud = 'loudnorm=I=' + target + ':TP=-1.5:LRA=11';
    const result = await command(
      'ffmpeg',
      [
        '-hide_banner',
        '-nostdin',
        '-threads',
        '2',
        ...inputArgs(source, 3, start / fps),
        '-map',
        '0:a:0',
        '-af',
        'atrim=duration=' + trim + ',' + loud + ':print_format=json',
        '-f',
        'null',
        '-',
      ],
      { dir, files: [source], signal }
    );
    const stats = JSON.parse(result.stderr.match(/\{[^{}]*"input_i"[^{}]*\}/)?.[0] ?? '{}');
    if (
      !['input_i', 'input_tp', 'input_lra', 'input_thresh', 'target_offset'].every((k) =>
        Number.isFinite(Number(stats[k]))
      )
    )
      throw fail('声音太短或过于安静，无法可靠测量响度');
    af.push(
      loud +
        ':measured_I=' +
        Number(stats.input_i) +
        ':measured_TP=' +
        Number(stats.input_tp) +
        ':measured_LRA=' +
        Number(stats.input_lra) +
        ':measured_thresh=' +
        Number(stats.input_thresh) +
        ':offset=' +
        Number(stats.target_offset) +
        ':linear=true'
    );
  }
  const args = [...baseArgs, ...inputArgs(source, 3, isImage ? undefined : seek / fps)];
  if (kind === 'image') {
    args.push(
      '-map',
      '0:v:0',
      '-an',
      '-frames:v',
      '1',
      ...(vf.length ? ['-vf', vf.join(',')] : []),
      '-c:v',
      'png'
    );
  } else {
    if (kind === 'video') {
      args.push(
        '-map',
        '0:v:0',
        '-vf',
        [
          'trim=duration=' + trim,
          'setpts=PTS-STARTPTS',
          ...vf,
          'fps=' + fps,
          'tpad=stop_mode=clone:stop_duration=1',
          'trim=end_frame=' + frames,
          'pad=ceil(iw/2)*2:ceil(ih/2)*2',
        ].join(','),
        ...videoCodec
      );
    } else args.push('-vn');
    if (hasAudio) {
      args.push(
        '-map',
        '0:a:0',
        '-af',
        [
          'atrim=duration=' + trim,
          'asetpts=PTS-STARTPTS',
          ...af,
          'aresample=48000',
          'apad=whole_dur=' + seconds(frames, fps),
          'atrim=duration=' + seconds(frames, fps),
        ].join(','),
        ...(kind === 'audio' ? ['-c:a', 'pcm_s24le', '-ar', '48000'] : audioCodec)
      );
    } else args.push('-an');
    args.push('-t', seconds(frames, fps));
  }
  const file = outputFile(dir, kind);
  await command('ffmpeg', [...args, '-y', file], { dir, files: [source], signal });
  return { file, frames, kind };
}

// FFmpeg 8.0.1 can deadlock on a shared MP4 demuxer when setpts/fps
// and atempo complete at different times. Bound the source and encode each
// stream independently, then mux the finished video and audio.
async function fixedSpeed({ source, asset, clip, info, fps, dir, p, signal }) {
  const rate = number(p.rate, 0.25, 4, '播放速率');
  const frames = Math.max(1, Math.round(clip.duration / rate));
  const trim = seconds(clip.duration, fps),
    duration = seconds(frames, fps);
  const start = (clip.sourceStart ?? 0) / fps;
  const sourceArgs = [...baseArgs, '-t', trim, ...inputArgs(source, 3, start)];
  const video = asset.kind === 'video',
    file = outputFile(dir, asset.kind);
  if (video) {
    const filter = [
      'setpts=(PTS-STARTPTS)/' + rate,
      'fps=' + fps,
      'tpad=stop_mode=clone:stop_duration=' + duration,
      'pad=ceil(iw/2)*2:ceil(ih/2)*2',
    ].join(',');
    await command(
      'ffmpeg',
      [
        ...sourceArgs,
        '-map',
        '0:v:0',
        '-an',
        '-vf',
        filter,
        '-frames:v',
        String(frames),
        ...videoCodec,
        '-y',
        info.hasAudio ? 'retimed.mp4' : file,
      ],
      { dir, files: [source], signal }
    );
  }
  if (info.hasAudio) {
    const filter = [
      'asetpts=PTS-STARTPTS',
      ...tempo(rate),
      'aresample=48000',
      'apad=whole_dur=' + duration,
    ].join(',');
    await command(
      'ffmpeg',
      [
        ...sourceArgs,
        '-map',
        '0:a:0',
        '-vn',
        '-af',
        filter,
        '-t',
        duration,
        '-c:a',
        'pcm_s24le',
        '-ar',
        '48000',
        '-y',
        video ? 'retimed.wav' : file,
      ],
      { dir, files: [source], signal }
    );
  }
  if (video && info.hasAudio)
    await command(
      'ffmpeg',
      [
        ...baseArgs,
        '-i',
        'retimed.mp4',
        '-i',
        'retimed.wav',
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-c:v',
        'copy',
        ...audioCodec,
        '-t',
        duration,
        '-y',
        file,
      ],
      { dir, signal }
    );
  return { file, frames, kind: asset.kind };
}

// Reverse complete interleaved PCM samples or packed pictures. A short audio
// tail is silence; a missing trailing source picture holds its last good frame.
async function reverseUnits(file, unit, needed, holdLast) {
  const raw = await readFile(file);
  const available = Math.min(needed, Math.floor(raw.length / unit));
  if (holdLast && !available) throw fail('倒放区间没有可解码视频帧。');
  const reversed = Buffer.alloc(needed * unit);
  for (let i = 0; i < needed; i++) {
    const take = needed - i - 1;
    if (take >= available && !holdLast) continue;
    const start = Math.min(take, available - 1) * unit;
    raw.copy(reversed, i * unit, start, start + unit);
  }
  await writeFile(file, reversed);
}

async function reverseMedia({ source, asset, clip, info, fps, dir, signal }) {
  const video = asset.kind === 'video',
    bytesPerFrame = video ? Math.max(4 * info.width * info.height, 1024) : (48000 * 8) / fps;
  const block = Math.max(1, Math.min(240, Math.floor((64 * 1024 * 1024) / bytesPerFrame)));
  const list = [];
  let remaining = clip.duration;
  while (remaining > 0) {
    const frames = Math.min(remaining, block);
    remaining -= frames;
    const name = 'part-' + String(list.length).padStart(6, '0') + '.mkv',
      d = seconds(frames, fps);
    const seek = ((clip.sourceStart ?? 0) + remaining) / fps;
    const encode = [...baseArgs];
    let streamIndex = 0;
    const maps = [];
    // Reverse buffers until EOF. Decode audio and video independently: a
    // single demux/filter graph can wait for its other, still-buffered stream.
    // Explicit frame/sample counts bound each intermediate at both ends.
    if (video) {
      const width = 2 * Math.ceil((Math.abs(info.rotation) % 180 === 90 ? info.height : info.width) / 2);
      const height = 2 * Math.ceil((Math.abs(info.rotation) % 180 === 90 ? info.width : info.height) / 2);
      const frameBytes = (width * height * 3) / 2;
      await command(
        'ffmpeg',
        [
          ...baseArgs,
          ...inputArgs(source, 3, seek),
          '-map',
          '0:v:0',
          '-an',
          '-vf',
          `fps=${fps},pad=${width}:${height},format=yuv420p`,
          '-frames:v',
          String(frames),
          '-f',
          'rawvideo',
          '-y',
          'frames.yuv',
        ],
        { dir, files: [source], signal }
      );
      await reverseUnits(path.join(dir, 'frames.yuv'), frameBytes, frames, true);
      encode.push(
        '-f',
        'rawvideo',
        '-pixel_format',
        'yuv420p',
        '-video_size',
        width + 'x' + height,
        '-framerate',
        String(fps),
        '-i',
        'frames.yuv'
      );
      maps.push('-map', String(streamIndex++) + ':v:0', '-c:v', 'ffv1', '-threads', '2');
    }
    if (info.hasAudio) {
      const channels = number(info.audioChannels, 1, 8, '声道数', true);
      const samples =
        Math.round(((remaining + frames) * 48000) / fps) - Math.round((remaining * 48000) / fps);
      await command(
        'ffmpeg',
        [
          ...baseArgs,
          ...inputArgs(source, 3, seek),
          '-map',
          '0:a:0',
          '-vn',
          '-ar',
          '48000',
          '-ac',
          String(channels),
          '-t',
          String(samples / 48000),
          '-c:a',
          'pcm_s24le',
          '-f',
          's24le',
          '-y',
          'samples.pcm',
        ],
        { dir, files: [source], signal }
      );
      await reverseUnits(path.join(dir, 'samples.pcm'), channels * 3, samples, false);
      encode.push('-f', 's24le', '-ar', '48000', '-ac', String(channels), '-i', 'samples.pcm');
      maps.push('-map', String(streamIndex++) + ':a:0', '-c:a', 'pcm_s24le');
    }
    await command('ffmpeg', [...encode, ...maps, '-t', d, '-y', path.join(dir, name)], { dir, signal });
    list.push("file '" + name + "'");
    remaining = Math.max(0, remaining);
  }
  await writeFile(path.join(dir, 'parts.txt'), list.join('\n') + '\n');
  const file = outputFile(dir, asset.kind);
  await command(
    'ffmpeg',
    [
      ...baseArgs,
      '-f',
      'concat',
      '-safe',
      '1',
      '-i',
      'parts.txt',
      ...(video ? ['-vf', 'fps=' + fps + ',pad=ceil(iw/2)*2:ceil(ih/2)*2', ...videoCodec] : ['-vn']),
      ...(info.hasAudio ? (video ? audioCodec : ['-c:a', 'pcm_s24le']) : ['-an']),
      '-t',
      seconds(clip.duration, fps),
      '-y',
      file,
    ],
    { dir, signal }
  );
  return { file, kind: asset.kind, frames: clip.duration };
}

async function transitionMedia({ store, project, clip, asset, source, info, fps, dir, p, signal }) {
  const next = project.clips.find((c) => c.track === clip.track && c.start === clip.start + clip.duration);
  if (!next || (p.nextClipId != null && p.nextClipId !== next.id))
    throw fail('转场需要同一轨道首尾相接的两个片段');
  const nextAsset = project.assets.find((a) => a.id === next.assetId);
  if (!nextAsset || !['image', 'video'].includes(asset.kind) || !['video', 'image'].includes(nextAsset.kind))
    throw fail('转场需要两段视频或静帧');
  if (next.linkGroup) throw fail('第二个片段存在音画链接，请先解除链接或使用副本');
  const length = number(
    p.frames ?? Math.round(fps * 0.5),
    1,
    Math.min(clip.duration - 1, next.duration - 1),
    '交叠帧数',
    true
  );
  const transition = p.kind ?? 'dissolve';
  if (!['dissolve', 'wipeleft', 'fadeblack'].includes(transition)) throw fail('未知转场');
  if (clip.track !== 'V1' || !visualDefaults(clip) || !visualDefaults(next))
    throw fail('此转场用于 V1 上尚未变换位置与透明度的两个片段');
  if (project.clips.some((c) => c.anchorId === clip.id || c.anchorId === next.id))
    throw fail('两段之一包含绑定字幕，交叠会改变其口播时码。请使用未绑定字幕的版本制作转场');
  const nextFile = store.assetPath(project, nextAsset),
    nextInfo = await metadata(nextFile, dir, signal);
  const w = project.width,
    h = project.height,
    norm = [],
    names = ['left.mkv', 'right.mkv'];
  for (const [index, part] of [
    [clip, asset, source, info],
    [next, nextAsset, nextFile, nextInfo],
  ].entries()) {
    const [c, a, f, m] = part,
      still = a.kind === 'image',
      d = seconds(c.duration, fps);
    const args = [...baseArgs, ...inputArgs(f, 3, still ? undefined : (c.sourceStart ?? 0) / fps)];
    if (!m.hasAudio) args.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
    const volume = c.muted ? 0 : c.volume ?? 1;
    const vf = [
      'scale=' + w + ':' + h + ':force_original_aspect_ratio=decrease',
      'setsar=1',
      'pad=' + w + ':' + h + ':(ow-iw)/2:(oh-ih)/2:color=0x10131b',
      'format=yuv420p',
      'fps=' + fps,
      'tpad=stop_mode=clone:stop_duration=' + d,
      'trim=end_frame=' + c.duration,
      'setpts=N/' + fps + '/TB',
    ];
    const af = [
      'aresample=48000',
      'aformat=channel_layouts=stereo',
      'volume=' + volume,
      'apad',
      'atrim=duration=' + d,
      'asetpts=N/SR/TB',
    ];
    await command(
      'ffmpeg',
      [
        ...args,
        '-map',
        '0:v:0',
        '-map',
        m.hasAudio ? '0:a:0' : '1:a:0',
        '-vf',
        vf.join(','),
        '-af',
        af.join(','),
        '-t',
        d,
        '-c:v',
        'ffv1',
        '-threads',
        '2',
        '-c:a',
        'pcm_s24le',
        '-y',
        names[index],
      ],
      { dir, files: [f], signal }
    );
    norm.push(names[index]);
  }
  const graph =
    '[0:v][1:v]xfade=transition=' +
    { dissolve: 'fade', wipeleft: 'wipeleft', fadeblack: 'fadeblack' }[transition] +
    ':offset=' +
    seconds(clip.duration - length, fps) +
    ':duration=' +
    seconds(length, fps) +
    '[v];[0:a][1:a]acrossfade=d=' +
    seconds(length, fps) +
    '[a]';
  const frames = clip.duration + next.duration - length,
    file = outputFile(dir, 'video');
  await command(
    'ffmpeg',
    [
      ...baseArgs,
      '-i',
      norm[0],
      '-i',
      norm[1],
      '-filter_complex',
      graph,
      '-map',
      '[v]',
      '-map',
      '[a]',
      ...videoCodec,
      ...audioCodec,
      '-t',
      seconds(frames, fps),
      '-y',
      file,
    ],
    { dir, signal }
  );
  return { file, frames, kind: 'video', next };
}

export async function processMedia({ store, project, clipId, operation, parameters = {}, signal }) {
  signal?.throwIfAborted();
  if (!Object.hasOwn(definitions, operation)) throw fail('未知素材处理操作');
  if (
    !parameters ||
    typeof parameters !== 'object' ||
    Array.isArray(parameters) ||
    Object.keys(parameters).some((k) => !definitions[operation].includes(k))
  )
    throw fail('素材处理参数不受支持');
  if (project.assets.length >= 128) throw fail('工程已达素材数量上限');
  const clip = project.clips.find((c) => c.id === clipId),
    asset = project.assets.find((a) => a.id === clip?.assetId);
  if (!clip || !asset) throw fail('请选择时间轴上的音频、视频或图片片段');
  if (trackEffects(project, clip.track).locked) throw fail('该轨道已锁定，请先解锁。');
  if (
    clip.linkGroup &&
    ['reverse', 'speed', 'speedRamp', 'freeze', 'transition', 'detachAudio'].includes(operation)
  )
    throw fail('此操作会改变已链接音画的源时码。请先解除链接或复制未链接的片段');
  if (
    ['reverse', 'speed', 'speedRamp', 'freeze'].includes(operation) &&
    project.clips.some((c) => c.anchorId === clipId)
  )
    throw fail('此片段已有绑定字幕。变速、倒放或定格会改变语音时码，请先在无绑定字幕的副本上处理');
  const fps = project.fps,
    id = randomUUID(),
    dir = await mkdtemp(path.join(store.root, 'media-process-'));
  let installed;
  try {
    const source = store.assetPath(project, asset),
      info = await metadata(source, dir, signal);
    const args = {
      store,
      project,
      source,
      asset,
      clip,
      info,
      fps,
      dir,
      op: operation,
      p: parameters,
      signal,
    };
    const result = operation === 'transition' ? await transitionMedia(args) : await processSimple(args);
    const details = await metadata(result.file, dir, signal);
    if (
      result.kind !== 'image' &&
      (!Number.isFinite(details.seconds) ||
        Math.abs(details.seconds - result.frames / fps) > Math.max(0.03, 1 / fps))
    )
      throw fail('生成素材的实际时长与计划不符，已保留原时间轴。');
    const suffix = path.extname(result.file),
      filename = id + suffix,
      size = (await stat(result.file)).size;
    if (!size) throw fail('素材处理没有输出');
    // Reuse the project validator; it checks source limits, track collisions
    // and all caption anchors before this independent file becomes visible.
    const files = [sourceInfo(clip), ...(result.next ? [sourceInfo(result.next)] : [])];
    const derived = {
      id,
      name: path.basename(asset.name, path.extname(asset.name)) + ' · ' + labels[operation] + suffix,
      kind: result.kind,
      url: '/api/projects/' + project.id + '/media/' + filename,
      width: details.width,
      height: details.height,
      ...(result.kind === 'image'
        ? {}
        : { durationFrames: result.frames, durationSeconds: result.frames / fps }),
      recipe: { version: 1, operation, fps, parameters: structuredClone(parameters), sources: files },
    };
    const output = await store.mutate(project.id, project.revision, async (s) => {
      signal?.throwIfAborted();
      const current = s.project;
      let clips;
      if (operation === 'detachAudio') {
        const collision = (track) =>
          current.clips.some(
            (c) =>
              c.track === track && c.start < clip.start + clip.duration && clip.start < c.start + c.duration
          );
        const track =
          parameters.track ??
          ['A1', 'A2', 'A3', 'A4'].find((t) => !collision(t) && !trackEffects(current, t).locked);
        if (!['A1', 'A2', 'A3', 'A4'].includes(track) || collision(track))
          throw fail('此区间没有可用的目标音频轨');
        clips = current.clips.map((c) => (c.id === clip.id ? { ...c, muted: true } : c));
        clips.push({
          id: randomUUID(),
          track,
          kind: 'audio',
          assetId: id,
          start: clip.start,
          duration: clip.duration,
          sourceStart: 0,
          volume: clip.volume ?? 1,
          muted: clip.muted ?? false,
        });
      } else {
        clips = current.clips
          .filter((c) => c.id !== result.next?.id)
          .map((c) => {
            if (c.id !== clip.id) return c;
            const next = {
              ...c,
              kind: result.kind === 'audio' ? 'audio' : 'video',
              assetId: id,
              sourceStart: 0,
              duration: result.frames,
            };
            if (operation === 'normalize') next.volume = 1;
            if (operation === 'transition') {
              next.muted = false;
              next.volume = 1;
            }
            if (operation === 'freeze') {
              delete next.volume;
              delete next.muted;
            }
            return next;
          });
      }
      const next = { ...current, assets: [...current.assets, derived] };
      next.clips = validateInterchangeTimeline(next, clips);
      assertUnlocked(current, next);
      recordUndo(s);
      installed = path.join(store.dir(project.id), 'media', filename);
      await rename(result.file, installed);
      return next;
    });
    installed = null;
    return output;
  } finally {
    if (installed) await rm(installed, { force: true });
    await rm(dir, { recursive: true, force: true });
  }
}

function regionFilter(operation, p, info) {
  const turned = Math.abs(info.rotation) % 180 === 90;
  const W = turned ? info.height : info.width,
    H = turned ? info.width : info.height;
  const x = number(p.x ?? 0.2, 0, 1, '区域横坐标'),
    y = number(p.y ?? 0.2, 0, 1, '区域纵坐标');
  const w = number(p.w ?? 0.6, 0, 1, '区域宽度'),
    h = number(p.h ?? 0.6, 0, 1, '区域高度');
  if (w <= 0 || h <= 0 || x + w > 1 + 1e-9 || y + h > 1 + 1e-9)
    throw fail('区域需完全位于画面内，并有正的宽高');
  const left = Math.round(x * W),
    top = Math.round(y * H),
    width = Math.round((x + w) * W) - left,
    height = Math.round((y + h) * H) - top;
  if (width < 1 || height < 1) throw fail('区域小于一个像素');
  if (operation === 'blurRegion') {
    const radius = number(p.radius ?? 8, 1, 64, '模糊半径');
    return (
      'format=rgba,split[full][part];[part]crop=' +
      width +
      ':' +
      height +
      ':' +
      left +
      ':' +
      top +
      ',gblur=sigma=' +
      radius +
      ':steps=3[blurred];[full][blurred]overlay=x=' +
      left +
      ':y=' +
      top +
      ':format=auto'
    );
  }
  const shape = p.shape ?? 'rectangle',
    background = hex(p.background ?? (operation === 'dropShadow' ? '#F2F4F8' : '#10131B'));
  if (!['rectangle', 'ellipse'].includes(shape)) throw fail('遮罩形状须为矩形或椭圆');
  const inside =
    shape === 'rectangle'
      ? `between(X,${left},${left + width - 1})*between(Y,${top},${top + height - 1})`
      : `clip((1-sqrt(pow((X+0.5-${left + width / 2})/${width / 2},2)+pow((Y+0.5-${top + height / 2})/${
          height / 2
        },2)))*${Math.min(width, height) / 2}+0.5,0,1)`;
  if (operation === 'shapeMask' && p.invert !== undefined && typeof p.invert !== 'boolean')
    throw fail('反向遮罩需为布尔值');
  const coverage = 'alpha(X,Y)*' + (p.invert === true ? '(1-(' + inside + '))' : '(' + inside + ')');
  const cut = "format=gbrap,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='" + coverage + "':interpolation=nearest";
  const base = '[bgsrc]drawbox=x=0:y=0:w=iw:h=ih:color=' + background + '@1:t=fill:replace=1[bg]';
  if (operation === 'shapeMask')
    return 'format=rgba,split[fgsrc][bgsrc];[fgsrc]' + cut + '[fg];' + base + ';[bg][fg]overlay=format=auto';
  const dx = Math.round(W * number(p.dx ?? 0.04, -1, 1, '阴影水平偏移'));
  const dy = Math.round(H * number(p.dy ?? 0.05, -1, 1, '阴影纵向偏移'));
  const sigma = number(p.blur ?? 8, 1, 64, '阴影模糊半径'),
    opacity = number(p.opacity ?? 0.55, 0, 1, '阴影不透明度');
  const color = parseInt(hex(p.color ?? '#000000').slice(2), 16);
  const tint = `format=gbrap,geq=r=${color >> 16}:g=${(color >> 8) & 255}:b=${
    color & 255
  }:a='alpha(X,Y)*${opacity}':interpolation=nearest,gblur=sigma=${sigma}:steps=3:planes=8`;
  return (
    'format=rgba,split[fgsrc][bgsrc];[fgsrc]' +
    cut +
    ',split[fg][shsrc];[shsrc]' +
    tint +
    '[sh];' +
    base +
    ';[bg][sh]overlay=x=' +
    dx +
    ':y=' +
    dy +
    ':format=auto[mid];[mid][fg]overlay=format=auto'
  );
}

// Integral of instantaneous speed over normalized OUTPUT time. This same
// clock determines which PCM sample to hear and when to show every input frame.
export function rampSource(u, from, to, ease) {
  const integral = ease === 'smooth' ? u * u * u * (1 - u / 2) : (u * u) / 2;
  return (from * u + (to - from) * integral) / ((from + to) / 2);
}
function videoClock(from, to, ease, inSeconds, outSeconds) {
  // FFmpeg needs the inverse clock. Newton steps operate on a monotonic
  // polynomial bounded to [0,1], evaluated only once per input picture.
  const q = 'ld(0)',
    e = ease === 'smooth' ? `(${q}*${q}*${q}*(1-${q}/2))` : `(${q}*${q}/2)`;
  const derivative = ease === 'smooth' ? `(${q}*${q}*(3-2*${q}))` : q,
    delta = to - from,
    mean = (from + to) / 2;
  const d = `(${from}+(${delta})*${derivative})`,
    err = `(${from}*${q}+(${delta})*${e}-(T/${inSeconds})*${mean})`;
  return (
    "settb=1/1000000,setpts='st(0,clip(T/" +
    inSeconds +
    ',0,1));' +
    Array(9).fill(`st(0,clip(${q}-${err}/${d},0,1))`).join(';') +
    ';' +
    q +
    '*' +
    outSeconds +
    "/TB'"
  );
}
function resamplingKernel(bank, speed, fraction) {
  // Windowed sinc with a lower cutoff when downsampling. Quantize the
  // fractional phase and cutoff so the kernels can be reused across the clip.
  const band = Math.min(32, Math.max(8, Math.ceil(speed * 8)));
  const phase = Math.max(0, Math.min(255, Math.round(fraction * 255))),
    id = band * 256 + phase;
  if (bank.has(id)) return bank.get(id);
  const taps = new Float64Array(16),
    fc = 8 / band;
  let sum = 0;
  for (let k = 0; k < 16; k++) {
    const dx = k - 7 - phase / 255,
      z = Math.PI * dx * fc;
    const sinc = Math.abs(z) < 1e-9 ? 1 : Math.sin(z) / z;
    const window = 0.5 + 0.5 * Math.cos((Math.PI * dx) / 8);
    taps[k] = fc * sinc * window;
    sum += taps[k];
  }
  for (let k = 0; k < 16; k++) taps[k] /= sum;
  bank.set(id, taps);
  return taps;
}
async function retimePcm(input, output, nIn, nOut, channels, from, to, ease, signal) {
  const src = await open(input, 'r'),
    dst = await open(output, 'wx', 0o600);
  const bank = new Map(),
    bytesPerSample = 4 * channels;
  try {
    const size = (await src.stat()).size;
    if (size < nIn * bytesPerSample) throw fail('解码音频长度不足，无法保证声画同步');
    for (let at = 0; at < nOut; at += 8192) {
      signal?.throwIfAborted();
      const count = Math.min(8192, nOut - at),
        first = Math.max(0, Math.floor(nIn * rampSource(at / nOut, from, to, ease)) - 8);
      const last = Math.min(nIn - 1, Math.ceil(nIn * rampSource((at + count) / nOut, from, to, ease)) + 8);
      const samples = Buffer.allocUnsafe((last - first + 1) * bytesPerSample);
      let read = 0;
      while (read < samples.length) {
        let r = await src.read(samples, read, samples.length - read, first * bytesPerSample + read);
        if (!r.bytesRead) throw fail('音频读取中断');
        read += r.bytesRead;
      }
      const block = Buffer.allocUnsafe(count * bytesPerSample);
      for (let j = 0; j < count; j++) {
        const u = (at + j) / nOut,
          pos = nIn * rampSource(u, from, to, ease),
          base = Math.floor(pos);
        const rate = from + (to - from) * (ease === 'smooth' ? u * u * (3 - 2 * u) : u);
        const taps = resamplingKernel(bank, rate, pos - base);
        for (let ch = 0; ch < channels; ch++) {
          let v = 0;
          for (let k = 0; k < 16; k++) {
            const frame = Math.min(last, Math.max(first, base + k - 7));
            v += samples.readFloatLE((frame - first) * bytesPerSample + ch * 4) * taps[k];
          }
          block.writeFloatLE(v, j * bytesPerSample + ch * 4);
        }
      }
      let written = 0;
      while (written < block.length) {
        const r = await dst.write(block, written, block.length - written);
        if (!r.bytesWritten) throw fail('写入变速音频失败');
        written += r.bytesWritten;
      }
    }
  } finally {
    await Promise.all([src.close(), dst.close()]);
  }
}
async function speedRamp({ source, asset, clip, info, fps, dir, p, signal }) {
  const from = number(p.from ?? 1, 0.25, 4, '起始速率'),
    to = number(p.to ?? 2, 0.25, 4, '结束速率'),
    ease = p.ease ?? 'smooth';
  if (!['linear', 'smooth'].includes(ease)) throw fail('速度曲线需为线性或平滑');
  const frames = Math.max(1, Math.round((clip.duration * 2) / (from + to))),
    inputSeconds = clip.duration / fps,
    outputSeconds = frames / fps;
  const channels = info.audioChannels,
    rate = 48000;
  if (info.hasAudio) {
    number(channels, 1, 8, '音频声道数', true);
    const nIn = Math.round(inputSeconds * rate),
      nOut = Math.round(outputSeconds * rate);
    const space = await statfs(dir);
    if (space.bavail * space.bsize < (nIn + nOut) * channels * 4)
      throw fail('工作目录可用空间不足，无法暂存这段曲线变速的 PCM 音频。');
    const raw = path.join(dir, 'decoded.f32le');
    await command(
      'ffmpeg',
      [
        ...baseArgs,
        ...inputArgs(source, 3, (clip.sourceStart ?? 0) / fps),
        '-map',
        '0:a:0',
        '-vn',
        '-af',
        'aresample=48000,apad,atrim=end_sample=' + nIn,
        '-ar',
        '48000',
        '-ac',
        String(channels),
        '-f',
        'f32le',
        '-y',
        raw,
      ],
      { dir, files: [source], signal }
    );
    await retimePcm(raw, path.join(dir, 'warped.f32le'), nIn, nOut, channels, from, to, ease, signal);
    await rm(raw);
  }
  const file = outputFile(dir, asset.kind),
    video = asset.kind === 'video';
  const args = [...baseArgs],
    files = [];
  if (video) {
    args.push(...inputArgs(source, 3, (clip.sourceStart ?? 0) / fps));
    files.push(source);
  }
  if (info.hasAudio)
    args.push('-f', 'f32le', '-ar', String(rate), '-ac', String(channels), '-i', 'warped.f32le');
  if (video) {
    const warp = videoClock(from, to, ease, inputSeconds, outputSeconds);
    args.push(
      '-map',
      '0:v:0',
      '-vf',
      [
        'fps=' + fps,
        'trim=end_frame=' + clip.duration,
        'setpts=PTS-STARTPTS',
        warp,
        'fps=' + fps + ':round=up',
        'tpad=stop_mode=clone:stop_duration=' + outputSeconds,
        'trim=end_frame=' + frames,
        'pad=ceil(iw/2)*2:ceil(ih/2)*2',
      ].join(','),
      ...videoCodec
    );
  }
  if (info.hasAudio)
    args.push('-map', (video ? '1' : '0') + ':a:0', ...(video ? audioCodec : ['-c:a', 'pcm_s24le']));
  else args.push('-an');
  await command('ffmpeg', [...args, '-t', seconds(frames, fps), '-y', file], { dir, files, signal });
  return { file, kind: asset.kind, frames };
}
