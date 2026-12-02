import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtemp, rm, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { Store } from '../src/store.mjs';
import {
  uploadAttachment,
  prepareReferences,
  prepareAssetReferences,
  materializeAttachment,
  openAttachment,
  destroyAttachment,
  attachmentLimit,
  runReferenceFfmpeg,
} from '../src/assistant/attachments.mjs';
const run = promisify(execFile);
async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'mw-ref-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new Store(dir),
    project = { id: randomUUID(), fps: 24, assets: [], attachments: [] };
  await mkdir(path.join(store.dir(project.id), 'media'), { recursive: true });
  async function upload(name, data) {
    const req = Readable.from([data]);
    req.headers = { 'content-length': String(data.length) };
    const item = await uploadAttachment({ store, project, name, req });
    project.attachments.push(item);
    return item;
  }
  return { dir, store, project, upload };
}
test('聊天文本和 Markdown 作为工程资料处理，范围、编码和字节限制生效', async (t) => {
  const { upload, store, project } = await fixture(t);
  const marker = '参考第 15 帧，字幕提前 4 帧。';
  const ref = await upload('说明.md', Buffer.from(marker + '\n[外部参考](https://invalid.local/f)'));
  const [item] = (await prepareReferences({ store, project, ids: [ref.id] })).items;
  assert.match(item.text, /参考第 15 帧/);
  assert.equal(item.kind, 'text');
  assert.equal(project.installedSkills, undefined);
  const other = { ...project, id: randomUUID(), attachments: [] };
  await assert.rejects(prepareReferences({ store, project: other, ids: [ref.id] }), /当前工程/);
  await assert.rejects(openAttachment({ store, project, id: '../../elsewhere' }));
  await assert.rejects(prepareReferences({ store, project, ids: Array(attachmentLimit + 1).fill(ref.id) }));
  await assert.rejects(upload('../../a.txt', Buffer.from(marker)));
  await assert.rejects(upload('tmp.txt', Buffer.from([255, 128, 4])));
  await assert.rejects(upload('bad.txt', Buffer.alloc(2 * 1024 * 1024 + 1)), /上限/);
  await assert.rejects(upload('假.mp4', Buffer.from(marker)), /扩展名/);
  await assert.rejects(upload('bad.json', Buffer.from('{')), /JSON/);
  assert.deepEqual(await readdir(path.join(store.dir(project.id), 'references')), [ref.id]);
  await assert.rejects(materializeAttachment({ store, project, id: ref.id }), /素材/);
  await destroyAttachment({ store, project, id: ref.id });
  assert.deepEqual(await readdir(path.join(store.dir(project.id), 'references')), []);
});
test('参考图片保留真实像素，视频抽取多个标时画面，音频附可读波形；附件可复用为时间轴素材', async (t) => {
  const { upload, store, project, dir } = await fixture(t);
  const ff = ['-v', 'error', '-f', 'lavfi', '-i'];
  await run('ffmpeg', [
    ...ff,
    'color=c=red:s=64x48',
    '-frames:v',
    '1',
    '-threads',
    '1',
    path.join(dir, 'one.png'),
  ]);
  await run('ffmpeg', [
    ...ff,
    'testsrc2=s=96x64:r=24:d=1',
    '-an',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    path.join(dir, 'scene.mp4'),
  ]);
  await run('ffmpeg', [
    ...ff,
    'sine=frequency=440:duration=0.6',
    '-ar',
    '16000',
    path.join(dir, 'voice.wav'),
  ]);
  const png = await upload('红色.png', await readFile(path.join(dir, 'one.png')));
  const vid = await upload('画面.mp4', await readFile(path.join(dir, 'scene.mp4')));
  const audio = await upload('声音.wav', await readFile(path.join(dir, 'voice.wav')));
  const refs = await prepareReferences({ store, project, ids: [png.id, vid.id, audio.id] });
  assert.equal(refs.items.length, 3);
  assert.equal(refs.images.length, 5);
  assert.deepEqual(
    refs.images.filter((x) => x.id === vid.id).map((x) => x.time),
    [0.1, 0.5, 0.9]
  );
  const preview = await openAttachment({ store, project, id: png.id, preview: true });
  const { stdout } = await run(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      preview.file,
      '-vf',
      'scale=1:1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-frames:v',
      '1',
      'pipe:1',
    ],
    { encoding: 'buffer' }
  );
  assert.ok(stdout[0] > 230 && stdout[1] < 15 && stdout[2] < 15);
  assert.ok(refs.images.every((x) => x.data[0] === 255 && x.data[1] === 216));
  assert.match(audio.summary, /未转写/);
  const { asset, created } = await materializeAttachment({ store, project, id: vid.id });
  assert.ok(created);
  project.assets.push(asset);
  vid.assetId = asset.id;
  assert.equal(asset.durationFrames, 24);
  assert.ok(
    (await readFile(store.assetPath(project, asset))).equals(await readFile(path.join(dir, 'scene.mp4')))
  );
  assert.equal((await materializeAttachment({ store, project, id: vid.id })).created, false);
  assert.equal((await prepareReferences({ store, project, ids: [vid.id] })).items[0].assetId, asset.id);
  assert.equal((await prepareAssetReferences({ store, project, ids: [asset.id] })).images.length, 3);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(prepareReferences({ store, project, ids: [vid.id], signal: abort.signal }), /abort/i);
});
function pdfFixture() {
  const stream = 'BT /F1 24 Tf 10 40 Td (Camera guide) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> /MediaBox [0 0 300 90] >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let s = '%PDF-1.4\n';
  const offsets = ['0000000000 65535 f '];
  for (const [i, obj] of objects.entries()) {
    offsets.push(String(s.length).padStart(10, '0') + ' 00000 n ');
    s += i + 1 + ' 0 obj\n' + obj + '\nendobj\n';
  }
  return Buffer.from(
    s +
      'xref\n0 6\n' +
      offsets.join('\n') +
      '\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' +
      s.length +
      '\n%%EOF\n'
  );
}
test('PDF 读取文字和页数，Office 文档读取内容并忽略外部引用', async (t) => {
  const { upload, store, project, dir } = await fixture(t);
  if (process.platform !== 'darwin') {
    const ready = await Promise.all(
      ['pdftotext', 'pdfinfo', 'pdftoppm'].map((p) =>
        run(p, ['-v']).then(
          () => true,
          () => false
        )
      )
    );
    if (!ready.every(Boolean)) {
      await assert.rejects(upload('稿件.pdf', pdfFixture()), /缺少/);
    } else await checkPdf();
  } else await checkPdf();
  async function checkPdf() {
    const pdf = await upload('稿件.pdf', pdfFixture());
    const refs = await prepareReferences({ store, project, ids: [pdf.id] });
    assert.equal(refs.items[0].pages, 1);
    assert.match(refs.items[0].text, /Camera guide/);
    assert.equal(refs.images.length, 1);
  }
  await mkdir(path.join(dir, 'word'));
  await writeFile(path.join(dir, '[Content_Types].xml'), '<Types/>');
  await writeFile(
    path.join(dir, 'word', 'document.xml'),
    '<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>开头是一颗红色星星</w:t></w:r></w:p></w:body></w:document>'
  );
  await run('zip', ['-q', '-r', 'test.docx', '[Content_Types].xml', 'word'], { cwd: dir });
  const ref = await upload('分镜.docx', await readFile(path.join(dir, 'test.docx')));
  const { items } = await prepareReferences({ store, project, ids: [ref.id] });
  assert.match(items[0].text, /开头是一颗红色星星/);
});
test('PPTX 保留演示顺序，XLSX 带表名与单元格位置，引用只读取包内文稿', async (t) => {
  const { upload, store, project, dir } = await fixture(t);
  async function archive(ext, parts) {
    const root = path.join(dir, ext);
    await mkdir(root);
    for (const [file, content] of Object.entries({ '[Content_Types].xml': '<Types/>', ...parts })) {
      const dest = path.join(root, file);
      await mkdir(path.dirname(dest), { recursive: true });
      await writeFile(dest, content);
    }
    const out = path.join(dir, 'refs.' + ext);
    await run('zip', ['-q', '-r', out, '.'], { cwd: root });
    const meta = await upload('refs.' + ext, await readFile(out));
    return (await prepareReferences({ store, project, ids: [meta.id] })).items[0];
  }
  const slides = await archive('pptx', {
    'ppt/presentation.xml':
      '<presentation xmlns:r="urn:r"><sldIdLst><sldId r:id="b"/><sldId r:id="a"/></sldIdLst></presentation>',
    'ppt/_rels/presentation.xml.rels':
      '<Relationships><Relationship Id="a" Target="slides/slide1.xml"/><Relationship Id="b" Target="slides/slide2.xml"/></Relationships>',
    'ppt/slides/slide1.xml': '<slide><p><r><t>片尾</t></r></p></slide>',
    'ppt/slides/slide2.xml': '<slide><p><r><t>开场</t></r></p></slide>',
  });
  assert.match(slides.text, /第 1 张\n开场[\s\S]*第 2 张\n片尾/);
  const sheet = await archive('xlsx', {
    'xl/workbook.xml':
      '<workbook xmlns:r="urn:r"><sheets><sheet name="镜头表" r:id="r2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<Relationships><Relationship Id="r2" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml':
      '<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>近景</t></is></c><c r="B1"><v>36</v></c></row></sheetData></worksheet>',
  });
  assert.match(sheet.text, /镜头表\nA1=近景\tB1=36/);
});
test('旧工程兼容、未支持的 HEIC、伪装媒体和超大 Office 部件都有清晰结果并清理临时文件', async (t) => {
  const { upload, store, project, dir } = await fixture(t);
  const older = { ...project };
  delete older.attachments;
  assert.deepEqual(await prepareReferences({ store, project: older, ids: [] }), { items: [], images: [] });
  const name = '旧项目文稿.txt';
  const req = Readable.from([Buffer.from('开启新镜头')]);
  const saved = await uploadAttachment({ req, store, project: older, name });
  await destroyAttachment({ store, project: older, id: saved.id });
  await assert.rejects(
    upload('相机.HEIC', Buffer.from('image')),
    (e) => e.status === 415 && e.message.includes('JPEG')
  );
  await assert.rejects(upload('playlist.mov', Buffer.from('#EXTM3U\n# timecode list')), /扩展名/);
  await mkdir(path.join(dir, 'word'));
  await writeFile(path.join(dir, '[Content_Types].xml'), '<Types/>');
  await writeFile(
    path.join(dir, 'word', 'document.xml'),
    '<document>' + 'x'.repeat(4 * 1024 * 1024) + '</document>'
  );
  await run('zip', ['-q', '-r', 'oversize.docx', '[Content_Types].xml', 'word'], { cwd: dir });
  await assert.rejects(
    upload('超大文稿.docx', await readFile(path.join(dir, 'oversize.docx'))),
    (e) => e.status === 415
  );
  assert.deepEqual(await readdir(path.join(store.dir(project.id), 'references')), []);
});
test('固定媒体命令使用可 seek 的单文件输入；并行槽位和等待队列有界', async (t) => {
  const { dir } = await fixture(t);
  const file = path.join(dir, 'color.mp4');
  await run('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=yellow:s=32x32:r=5:d=0.4',
    '-c:v',
    'libx264',
    '-threads',
    '1',
    file,
  ]);
  const opts = { file, beforeInput: ['-ss', '0.2'], afterInput: ['-frames:v', '1', '-f', 'null', '-'] };
  // All 21 admissions are issued in one event-loop turn, before FFmpeg can finish.
  const results = await Promise.allSettled(Array.from({ length: 21 }, () => runReferenceFfmpeg(opts)));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 19);
  assert.equal(results.filter((r) => r.status === 'rejected' && r.reason.status === 429).length, 2);
  await runReferenceFfmpeg(opts);
});
