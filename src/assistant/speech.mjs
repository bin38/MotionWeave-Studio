import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile, rm } from 'node:fs/promises';
import { fail } from '../store.mjs';
const exec = promisify(execFile);
// Speech synthesis is local. stdin/files carry plain narration, never a shell command.
export async function synthesize({ text, voice, rate = 180, directory, stem, signal }) {
  if (
    typeof text !== 'string' ||
    !text.trim() ||
    text.length > 3000 ||
    /[\x00-\x08\x0b-\x1f]/u.test(text) ||
    text.includes('[[')
  )
    throw fail('请输入 1–3000 个字符的纯文本旁白。');
  if (!Number.isInteger(rate) || rate < 80 || rate > 350) throw fail('配音语速需要在 80–350 之间。');
  const mac = process.platform === 'darwin';
  if (
    voice !== undefined &&
    (typeof voice !== 'string' || !/^([\p{L}\p{N} ][\p{L}\p{N} _()-]{0,60})$/u.test(voice))
  )
    throw fail('系统音色名称无效。');
  const input = path.join(directory, stem + '.txt'),
    temp = path.join(directory, stem + (mac ? '.aiff' : '.native.wav')),
    file = path.join(directory, stem + '.wav');
  const env = {
    HOME: directory,
    USERPROFILE: directory,
    CFFIXED_USER_HOME: directory,
    TMPDIR: directory,
    LANG: 'en_US.UTF-8',
    PATH: process.env.PATH,
    ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
  };
  const opts = { cwd: directory, env, signal, timeout: 120000, maxBuffer: 512 * 1024 };
  await writeFile(input, text.trim(), { mode: 0o600 });
  try {
    if (mac)
      await exec(
        '/usr/bin/say',
        [
          '-v',
          voice || (/\p{Script=Han}/u.test(text) ? 'Tingting' : 'Samantha'),
          '-r',
          String(rate),
          '-f',
          input,
          '-o',
          temp,
        ],
        opts
      );
    else
      await exec(
        'espeak-ng',
        [
          '-v',
          voice || (/\p{Script=Han}/u.test(text) ? 'cmn' : 'en'),
          '-s',
          String(rate),
          '-f',
          input,
          '-w',
          temp,
        ],
        opts
      );
    await exec(
      'ffmpeg',
      [
        '-nostdin',
        '-v',
        'error',
        '-f',
        mac ? 'aiff' : 'wav',
        '-i',
        temp,
        '-ar',
        '48000',
        '-ac',
        '1',
        '-c:a',
        'pcm_s16le',
        '-y',
        file,
      ],
      opts
    );
    const { stdout } = await exec(
      'ffprobe',
      ['-v', 'error', '-f', 'wav', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
      opts
    );
    const duration = Number(stdout);
    if (!Number.isFinite(duration) || duration <= 0) throw Error('empty');
    return { file, duration };
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    throw fail(
      e.code === 'ENOENT'
        ? '需要本机 say 或 espeak-ng 和 FFmpeg。'
        : '系统配音失败，请检查语音包或换用已安装的音色。'
    );
  } finally {
    await Promise.all([rm(input, { force: true }), rm(temp, { force: true })]);
  }
}
