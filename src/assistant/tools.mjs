import { execFile } from 'node:child_process';
import { access, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { fail } from '../store.mjs';
import { runReferenceFfmpeg } from './attachments.mjs';
const exec = promisify(execFile);
const home = fileURLToPath(new URL('../../', import.meta.url));
export const modelPath = () =>
  process.env.MOTIONWEAVE_WHISPER_MODEL || path.join(home, '.motionweave', 'models', 'ggml-base-q5_1.bin');
function env(dir) {
  return {
    PATH: process.env.PATH,
    HOME: dir,
    USERPROFILE: dir,
    TMPDIR: dir,
    LANG: 'en_US.UTF-8',
    CFFIXED_USER_HOME: dir,
    ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
  };
}
export async function extractFrame(file, seconds, out, signal) {
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 28800) throw fail('取帧时间需要有效的秒数。');
  try {
    await runReferenceFfmpeg({
      file,
      beforeInput: ['-ss', seconds.toFixed(4)],
      afterInput: [
        '-map',
        '0:v:0',
        '-frames:v',
        '1',
        '-vf',
        "scale='min(1280,iw)':-2",
        '-q:v',
        '3',
        '-y',
        out,
      ],
      signal,
    });
    if (!(await stat(out)).size) throw Error();
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    throw fail('FFmpeg 无法在这个时间取到画面，请检查所选视频和时间。');
  }
}
export async function transcribe(file, directory, stem, signal) {
  const model = modelPath();
  if (!path.isAbsolute(model)) throw fail('Whisper 模型必须使用绝对路径。');
  try {
    await access(model);
  } catch {
    throw fail('转写需要本地模型。运行 npm run speech:install，或设置 MOTIONWEAVE_WHISPER_MODEL。');
  }
  const wav = path.join(directory, stem + '.wav'),
    prefix = path.join(directory, stem);
  try {
    await runReferenceFfmpeg({
      file,
      afterInput: ['-vn', '-ac', '1', '-ar', '16000', '-t', '901', '-c:a', 'pcm_s16le', '-y', wav],
      signal,
      timeout: 120000,
    });
    if ((await stat(wav)).size > 900 * 32000 + 512) throw fail('单次转写最多 15 分钟，请先截短音频。');
    await exec(
      process.env.MOTIONWEAVE_WHISPER_BIN || 'whisper-cli',
      ['-m', model, '-f', wav, '-l', 'auto', '-ng', '-t', '4', '-osrt', '-of', prefix],
      { cwd: directory, env: env(directory), signal, timeout: 600000, maxBuffer: 4 * 1024 * 1024 }
    );
    const text = (await readFile(prefix + '.srt', 'utf8')).trim();
    if (!text) throw fail('Whisper 没有识别出可用的语音。');
    return text;
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    if (e.status) throw e;
    throw fail(
      e.code === 'ENOENT'
        ? '未找到 ffmpeg 或 whisper-cli，请先安装本地程序。'
        : '本地转写失败，请检查音轨和 Whisper 模型。'
    );
  } finally {
    await rm(wav, { force: true });
  }
}
function seconds(token) {
  const match = /^(?:(\d{1,3}):)?(\d{2}):(\d{2})[,.](\d{3})$/.exec(token);
  if (!match || Number(match[2]) >= 60 || Number(match[3]) >= 60) throw fail('字幕时间格式不正确。');
  return Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000;
}
// SRT and WebVTT cue timestamps describe sentences, not individual syllables.
export function subtitleOps(content, project, clipId) {
  const source = project.clips.find((c) => c.id === clipId);
  if (clipId && !source?.assetId) throw fail('要绑定字幕，请选择对应的音频或视频片段。');
  const lines = content
    .replace(/^\uFEFF/, '')
    .replace(/\r/g, '')
    .trim()
    .split(/\n[ \t]*\n/);
  const ops = [];
  let cueCount = 0;
  for (const block of lines) {
    if (/^WEBVTT(?:\s|$)|^NOTE(?:\s|$)|^(STYLE|REGION)(?:\s|$)/.test(block)) continue;
    const parts = block.split('\n'),
      at = parts.findIndex((s) => s.includes('-->'));
    if (at < 0 || at > 1) throw fail('字幕文件有无法识别的段落。');
    const match = /^(\S+)\s+-->\s+(\S+)(?:\s.*)?$/.exec(parts[at].trim());
    if (!match) throw fail('字幕时间行有误。');
    const cueStart = Math.round(seconds(match[1]) * project.fps),
      cueEnd = Math.round(seconds(match[2]) * project.fps);
    if (cueEnd <= cueStart) throw fail('每条字幕至少需要一帧。');
    const text = parts
      .slice(at + 1)
      .join('\n')
      .replace(/<[^>]*>/g, '')
      .trim();
    if (!text) continue;
    if (++cueCount > 600) throw fail('一次最多导入 600 条字幕。');
    const sourceStart = source?.sourceStart || 0;
    const begin = Math.max(cueStart, sourceStart),
      end = source ? Math.min(cueEnd, sourceStart + source.duration) : cueEnd;
    if (begin >= end) continue;
    ops.push({
      type: 'addTitle',
      text,
      start: (source?.start || 0) + begin - sourceStart,
      duration: end - begin,
      fontSize: 44,
      y: 0.82,
    });
  }
  if (!ops.length) throw fail('字幕中没有可以放到当前时间轴的句子。');
  // Prefer a free overlay lane. Run the complete plan transactionally in runs.mjs.
  const overlap = (a, b) => a.start < b.start + b.duration && b.start < a.start + a.duration;
  const occupied = [...project.clips];
  for (const op of ops) {
    const track = ['V2', 'V3', 'V4', 'V5', 'V6', 'V7', 'V8'].find(
      (t) => !occupied.some((c) => c.track === t && overlap(c, op))
    );
    if (!track) throw fail('没有足够的空闲字幕轨。');
    op.track = track;
    occupied.push(op);
  }
  return ops;
}

export function localToolPlan(message, items) {
  const text = message.trim();
  const narration = /^\/配音\s+([\s\S]+)$/u.exec(text);
  if (narration)
    return {
      reply: '已生成本地配音，音频已加入时间轴。',
      ops: [{ type: 'synthesizeSpeech', text: narration[1].trim() }],
    };
  const candidates = items.filter((i) => ['video', 'audio', 'image'].includes(i.kind));
  const pick = (filter, usage) => {
    const matching = items.filter(filter);
    const named = matching.filter((i) => text.includes(i.name));
    if (named.length === 1) return named[0];
    if (matching.length === 1) return matching[0];
    throw fail(
      matching.length ? '请在消息中写出文件名，或只选一个' + usage + '。' : '请先在对话中附上' + usage + '。'
    );
  };
  if (/^\/取帧(?:\s|$)|^(?:请|帮我)?(?:提取|截取|截出).*?(?:画面|帧)/u.test(text)) {
    const m = /(\d+(?:\.\d+)?)\s*(?:秒|s)?/i.exec(text);
    return {
      reply: '已提取指定时刻的画面。',
      ops: [
        {
          type: 'readFrame',
          sourceId: pick((i) => i.kind === 'video', '视频').id,
          seconds: Number(m?.[1] || 0),
        },
      ],
    };
  }
  if (
    /(?:转写|转录).*(?:放到时间轴|上轨|加到时间轴|做成字幕|加字幕)|(?:把|将).*(?:转写结果|识别结果).*(?:字幕|时间轴)/u.test(
      text
    )
  ) {
    return {
      reply: '已按本地转写的真实时间码添加字幕。',
      ops: [
        { type: 'applyTranscript', sourceId: pick((i) => ['audio', 'video'].includes(i.kind), '音视频').id },
      ],
    };
  }
  if (/^\/转写(?:\s|$)|^(?:请|帮我)?(?:转写|转录)(?:这|所选|附件|音频|视频|声音)/u.test(text)) {
    return {
      reply: '已用本机 Whisper 转写，SRT 保留了句子时间码。',
      ops: [
        {
          type: 'transcribe',
          sourceId: pick((i) => ['audio', 'video'].includes(i.kind), '音频或带声视频').id,
        },
      ],
    };
  }
  if (/^\/导出(?:\s|$)|^(?:请|帮我)?导出(?:当前工程|当前时间轴|\s*MP4|成片)[。！!]?$/iu.test(text)) {
    return {
      reply: '成片已导出。',
      ops: [
        {
          type: 'renderVideo',
          format: /原生|native|editroom/i.test(text)
            ? 'mp4-native'
            : /hyperframes|openmotion/i.test(text)
            ? 'mp4-hyperframes'
            : 'mp4',
        },
      ],
    };
  }
  if (/^\/探测(?:\s|$)|^(?:请|帮我)?(?:查看附件信息|查看素材信息|列出参考资料)[。！!]?$/u.test(text)) {
    return {
      reply: items.length
        ? items
            .map((i) => i.name + ' · ' + (i.summary || i.kind) + (i.text ? '\n' + i.text.slice(0, 320) : ''))
            .join('\n\n')
        : '请附上要检查的文件。',
      ops: [],
    };
  }
  if (
    /^(?:请|帮我)?把(?:这些|所选|上传的)?(?:附件|素材|视频|图片)(?:全部)?(?:放到|放上|加入|添加到)时间轴[。！!]?$/u.test(
      text
    )
  ) {
    if (!candidates.length) throw fail('请附上要加入时间轴的媒体。');
    return {
      reply: '所选媒体已加入时间轴。',
      ops: candidates.map((i) => ({ type: 'addAsset', assetId: i.assetId || i.id })),
    };
  }
  if (
    /^\/字幕(?:\s|$)|^(?:请|帮我)?(?:把|将)?.*(?:SRT|VTT|字幕时间表|字幕).*(?:放|加|导入|应用|上轨).*$/iu.test(
      text
    )
  ) {
    return {
      reply: '已将附件的字幕时码应用到时间轴。',
      ops: [
        {
          type: 'applySubtitleFile',
          sourceId: pick((i) => /\.(srt|vtt|json)$/i.test(i.name), '字幕文件').id,
        },
      ],
    };
  }
  return null;
}
