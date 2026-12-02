import { execFile } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const upstream = join(root, 'upstream', 'Editroom', 'Editroom');
const native = join(root, 'native');
const destination = join(root, '.motionweave-tools');

async function stageSwift(folder, stage) {
  const sources = [];
  for (const entry of await readdir(folder, { withFileTypes:true })) {
    const src = join(folder, entry.name);
    if (entry.isDirectory()) { sources.push(...await stageSwift(src, stage)); continue; }
    if (!entry.isFile() || !src.endsWith('.swift') || ['FormatCheck.swift','SelfTest.swift'].includes(entry.name)) continue;
    let text = await readFile(src, 'utf8');
    if (entry.name === 'EditroomApp.swift') {
      if (!text.includes('@main\nstruct EditroomApp')) throw Error('上游应用入口已变动，请检查原生导出适配器。');
      text = text.replace('@main\nstruct EditroomApp', 'struct EditroomApp')
        .replace('SelfTest.runIfRequested()', '').replace('FormatCheck.runIfRequested()', '');
    } else if (entry.name === 'MediaStore.swift') {
      text += '\n' + await readFile(join(native, 'MediaStore+Native.swift.inc'), 'utf8');
    } else if (entry.name === 'CompositionBuilder.swift') {
      const original = 'guard let url = Bundle.main.url(forResource: "Base", withExtension: "mp4") else { return nil }';
      if (!text.includes(original)) throw Error('上游合成资源路径已变动，请检查 Base.mp4 的加载。');
      text = text.replace(original, 'let url = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent().appendingPathComponent("Base.mp4")');
    }
    const staged = join(stage, entry.name);
    await writeFile(staged, text, { flag:'wx' });
    sources.push(staged);
  }
  return sources;
}

async function install(from, name, mode) {
  const temporary = join(destination, '.' + name + '-' + randomUUID());
  await copyFile(from, temporary);
  await chmod(temporary, mode);
  await rename(temporary, join(destination, name));
}

if (process.platform !== 'darwin') {
  console.error('此可选渲染器需要 macOS、Xcode 26 和 macOS 26 SDK。其他系统可使用 OpenFilm 导出。');
  process.exitCode = 1;
} else {
  const stage = await mkdtemp(join(tmpdir(), 'mw-compile-native-'));
  try {
    const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
    const {stdout} = await exec('/usr/bin/xcrun', ['--sdk','macosx','--show-sdk-path']);
    console.log('正在编译 Editroom 的原生合成器与命令行导出入口。');
    const sources = await stageSwift(upstream, stage);
    const entry = join(stage, 'MotionWeaveNativeMain.swift');
    await copyFile(join(native, 'EditroomRender.swift'), entry);
    const binary = join(stage, 'EditroomRenderCore');
    await exec('/usr/bin/xcrun', ['swiftc','-parse-as-library','-swift-version','5',
      '-sdk',stdout.trim(),'-target',arch+'-apple-macosx14.0','-module-name','MotionWeaveNative',
      '-Onone','-whole-module-optimization','-file-prefix-map',stage+'=.',
      '-o',binary,entry,...sources], { timeout:1200000,maxBuffer:32*1024*1024 });
    await exec('/usr/bin/codesign', ['--force','--sign','-',binary]);
    await mkdir(destination, {recursive:true});
    await install(join(upstream,'Resources','Base.mp4'), 'Base.mp4', 0o644);
    await install(binary, 'EditroomRenderCore', 0o755);
    await install(join(native,'launch-native.sh'), 'EditroomRender', 0o755);
    console.log('已安装 ' + join(destination,'EditroomRender'));
  } catch (error) {
    const diagnostics = String(error.stderr || error.message).split('\n');
    const errors = diagnostics.filter(line => line.includes('error:'));
    console.error((errors.length ? errors : diagnostics.slice(-12)).join('\n'));
    process.exitCode = 1;
  } finally {
    await rm(stage, {recursive:true,force:true});
  }
}
