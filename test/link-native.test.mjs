import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { identifySource, linkNative } from '../scripts/link-native.mjs';

async function fixture(t) {
  const tmp = await mkdtemp(join(tmpdir(), 'mw-native-'));
  t.after(() => rm(tmp, { recursive:true,force:true }));
  const source = join(tmp, '不可上传源目录');
  await mkdir(source);
  await writeFile(join(source, 'film.html'), '<section>private project</section>');
  await mkdir(join(source, '.agents'));
  await writeFile(join(source, '.agents', 'never-upload.md'), 'private fixture');
  const media = join(tmp, "作品 '夏'.mp4");
  await writeFile(media, 'local rendered video fixture');
  return {tmp, source, media, project:randomUUID(), asset:randomUUID()};
}

test('识别原生入口；区分同目录多格式，拒绝链接到目录外的入口', async t => {
  const {tmp,source} = await fixture(t);
  assert.deepEqual(await identifySource(source), {sourceFormat:'openfilm',sourceEntry:'film.html'});
  const hf = join(source, 'index.html');
  await writeFile(hf, '<main data-composition-id="main"></main>');
  assert.deepEqual(await identifySource(hf), {sourceFormat:'openmotion',sourceEntry:'index.html'});
  await assert.rejects(identifySource(source), /两种工程/);
  await writeFile(hf,'<p>普通网页</p>');
  await assert.rejects(identifySource(hf), /入口/);
  const room = join(tmp,'示例.room'); await writeFile(room,'{}');
  assert.deepEqual(await identifySource(room),{sourceFormat:'editroom',sourceEntry:'示例.room'});
  await rm(hf); await symlink(room,hf);
  await assert.rejects(identifySource(hf), /入口/);
});

test('首次链接只向回环服务上传已选媒体，验证修订号，可选放在指定帧', async t => {
  const {tmp, source, media, project, asset} = await fixture(t);
  const calls = [];
  async function local(url, init) {
    const u=new URL(url);
    assert.equal(u.origin,'http://127.0.0.1:4900');
    assert.equal(init.redirect,'error');
    assert.equal(init.headers['X-MotionWeave'],'studio');
    assert.ok(!decodeURIComponent(url).includes(tmp));
    calls.push(u.pathname);
    if (init.method==='GET') return Response.json({id:project,assets:[],revision:2});
    if (u.pathname.endsWith('/assets')) {
      assert.equal(u.searchParams.get('revision'),'2');
      assert.equal(u.searchParams.get('name'),"作品 '夏'.mp4");
      assert.equal(u.searchParams.get('sourceEntry'),'film.html');
      assert.equal(u.searchParams.get('sourceFormat'),'openfilm');
      assert.equal(await init.body.text(),'local rendered video fixture');
      return Response.json({id:project,assets:[{id:asset}],revision:3});
    }
    assert.deepEqual(JSON.parse(init.body),{revision:3,op:{type:'addAsset',assetId:asset,start:71}});
    return Response.json({id:project,assets:[{id:asset}],revision:4});
  }
  const result=await linkNative(['--project',project,'--source',source,'--media',media,'--port','4900','--start','71'],local);
  assert.deepEqual(calls.map(s=>s.split('/').at(-1)),[project,'assets','edit']);
  assert.equal(result.assetId, asset);
  assert.equal(result.revision,4);
  assert.ok(result.refresh.includes('--asset '+asset));
  assert.ok(result.refresh.includes("'\\''"));
});

test('原位更新只发替换请求，保持素材 ID，冲突/跨工程 ID 不会覆写', async t => {
  const {source,media,project,asset}=await fixture(t);
  const base=['--project',project,'--source',source,'--media',media,'--asset',asset];
  let writes=0;
  const request=async(url,init)=>{
    if(init.method==='GET') return Response.json({id:project,assets:[{id:asset}],revision:22});
    const u=new URL(url); assert.ok(u.pathname.endsWith('/media/'+asset+'/replace'));
    assert.equal(u.searchParams.get('revision'),'22'); writes++;
    return Response.json({id:project,assets:[{id:asset}],revision:23});
  };
  const result=await linkNative(base,request);
  assert.equal(result.assetId,asset); assert.equal(writes,1);
  await assert.rejects(linkNative([...base,'--start','0'],request),/保留/);
  await assert.rejects(linkNative(base,async()=>Response.json({id:project,assets:[],revision:22})),/没有这个素材/);
  await assert.rejects(linkNative(base,async(_url,init)=>init.method==='GET'?
    Response.json({id:project,assets:[{id:asset}],revision:22}):Response.json({error:'工程已变更'},{status:409})),/已变更/);
});

test('客户端拒绝将媒体发给远程地址，拒绝非音视频输入；新增上轨失败保留素材 ID', async t=>{
  const {source, media,project,asset}=await fixture(t);
  const base=['--project',project,'--source',source,'--media',media];
  const never=()=>{throw Error('不得发送');};
  await assert.rejects(linkNative([...base,'--port','https://example.org'],never),/--port/);
  await assert.rejects(linkNative([...base,'--url','https://example.org'],never),/Unknown option/);
  await assert.rejects(linkNative(['--project',project,'--source',source,'--media',join(source,'film.html')],never),/音频或视频/);
  const req=async(url,init)=>{
    if(init.method==='GET')return Response.json({id:project,assets:[],revision:1});
    if(new URL(url).pathname.endsWith('/assets'))return Response.json({id:project,assets:[{id:asset}],revision:2});
    return Response.json({error:'轨道已有片段'},{status:400});
  };
  await assert.rejects(linkNative([...base,'--start','0'],req),e=>e.message.includes(asset)&&e.message.includes('已有片段'));
});
