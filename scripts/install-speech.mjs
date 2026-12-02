import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
const folder = fileURLToPath(new URL('../.motionweave/models/', import.meta.url));
const target = path.join(folder, 'ggml-base-q5_1.bin'),
  tmp = target + '.' + randomUUID();
const expected = '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898';
async function digest(file) {
  const hash = createHash('sha256');
  for await (const block of createReadStream(file)) hash.update(block);
  return hash.digest('hex');
}
await mkdir(folder, { recursive: true, mode: 0o700 });
if (
  await stat(target).then(
    () => true,
    () => false
  )
) {
  if ((await digest(target)) !== expected)
    throw Error('已存在不同的模型文件，请使用 MOTIONWEAVE_WHISPER_MODEL 指定模型。');
} else {
  try {
    const res = await fetch(
      'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base-q5_1.bin',
      { signal: AbortSignal.timeout(300000) }
    );
    if (!res.ok) throw Error('下载失败：' + res.status);
    await pipeline(res.body, createWriteStream(tmp, { flags: 'wx', mode: 0o600 }));
    if ((await digest(tmp)) !== expected) throw Error('模型校验失败。');
    await rename(tmp, target);
  } finally {
    await rm(tmp, { force: true });
  }
}
console.log('多语言 Whisper base 模型已就绪。');
