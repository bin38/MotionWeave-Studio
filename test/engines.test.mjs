import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { exportProject } from '../src/engines/index.mjs';

const exec = promisify(execFile);
const project = {
  id: 'p', name: '</title><script>alert(1)</script>', width: 1280, height: 720, fps: 24,
  assets: [], clips: [
    { id:'one', kind:'title', track:'V2', start:0, duration:48, text:'A<&"B' },
    { id:'two', kind:'motion', track:'V2', start:6, duration:15, text:'定格', fontSize:84, x:.42, y:.3, color:'#7CE6FA', effect:'pop' },
  ],
};
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'weave-engine-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function textFromZip(zip, entry) {
  return (await exec('unzip',['-p',zip,entry])).stdout;
}

test('Native projects preserve overlap, editable text, frame times and literal user content', async t => {
  for (const format of ['openfilm','editroom','openmotion']) {
    const directory = await temp(t);
    const { file } = await exportProject({ project, format, directory });
    if (format === 'openfilm') {
      const film = await textFromZip(file,'film.html');
      assert.ok(film.includes('&lt;/title&gt;'));
      assert.ok(film.indexOf('clip-2') < film.indexOf('clip-1'));
      assert.match(film,/at="0.25" src="shot-2.html#t=0,0.625"/);
      assert.ok((await textFromZip(file,'shot-1.html')).includes('A&lt;&amp;&quot;B'));
    } else if (format === 'editroom') {
      const { project: room } = JSON.parse(await textFromZip(file,'Timeline.room'));
      const motion = room.clips.filter(c => c.text.string === '定格');
      assert.deepEqual(motion.map(c => c.start), [.25,.375]);
      assert.equal(motion[0].transform.zoom.from,.75);
      assert.equal(motion[1].transform.zoom.from,1.18);
      assert.equal(motion[1].duration,.5);
      assert.ok(room.clips.find(c=>c.text.string === 'A<&"B'));
      assert.notEqual(motion[0].trackID,room.clips.find(c=>c.text.string === 'A<&"B').trackID);
    } else {
      const html = await textFromZip(file,'index.html');
      assert.match(html,/data-composition-id="main"/);
      assert.match(html,/data-start="0.25" data-duration="0.625"/);
      assert.ok(html.includes('A&lt;&amp;&quot;B'));
      assert.ok((await textFromZip(file,'assets/gsap.min.js')).length>1000);
    }
  }
});

test('source trim is relative to the asset, and untrusted media names never become ZIP paths', async t => {
  const directory = await temp(t);
  const asset = { id:'a', name:'../../injected.mp4', kind:'video' };
  const fixture = join(directory,'sample.mp4');
  await writeFile(fixture,'fixture');
  const p = {...project, assets:[asset], clips:[{id:'v',kind:'video',track:'V1',start:12,duration:36,assetId:'a',sourceStart:24}]};
  const {file} = await exportProject({project:p,format:'openfilm',directory,assetPath:() => fixture});
  const film = await textFromZip(file,'film.html');
  assert.match(film,/at="0.5" src="assets\/media-0001.mp4#t=1,2.5"/);
  const list = await exec('unzip',['-Z1',file]);
  assert.ok(list.stdout.split('\n').includes('assets/media-0001.mp4'));
  assert.doesNotMatch(list.stdout,/\.\.\//);
});

test('MP4 renderer receives a fresh app profile with no forwarded process secrets', async t => {
  const directory = await temp(t);
  const fake = join(directory,'fixture-renderer');
  await writeFile(fake,`#!/usr/bin/env node
const fs=require("node:fs");
fs.writeFileSync(process.argv.at(-1), JSON.stringify({
home:process.env.HOME, profile:process.env.OPENFILM_HOME, token:process.env.OPENAI_API_KEY,
codex:process.env.CODEX_HOME, skip:process.env.PLAYWRIGHT_SKIP_BROWSER_GC,
cwd:process.cwd(), alreadyOpened:fs.existsSync(".openfilm/opened")}));
`, {mode:0o700});
  const {file} = await exportProject({project,format:'mp4',directory,openfilmBin:fake});
  const seen = JSON.parse(await readFile(file,'utf8'));
  assert.notEqual(seen.home, process.env.HOME);
  assert.ok(seen.profile.startsWith(seen.home + '/'));
  assert.equal(seen.token,undefined);
  assert.equal(seen.codex,undefined);
  assert.equal(seen.skip,'1');
  assert.equal(seen.alreadyOpened,true);
});

test('rejects empty timelines and nonmedia files', async t => {
  const directory = await temp(t);
  await assert.rejects(exportProject({ project:{...project,clips:[]},format:'mp4',directory }),/时间轴为空/);
  await assert.rejects(exportProject({ project:{...project,assets:[{id:'a',name:'run.html',kind:'image'}]},format:'openfilm',directory }),/不能导出/);
});

test('all native exports include a timeline-only interchange snapshot and a custom pop curve', async t => {
  const pop = {from:.5,peak:1.4,peakFrame:2,settleFrame:8};
  const clip = {...project.clips[1],start:1,duration:4,pop};
  const p = {...project,clips:[clip],messages:[{role:'user',content:'private history'}],skillIds:['local-skill']};
  for (const format of ['openfilm','editroom','openmotion']) {
    const directory = await temp(t);
    const { file } = await exportProject({project:p,format,directory});
    const snapshot=JSON.parse(await textFromZip(file,'motionweave.json'));
    assert.deepEqual(snapshot.clips,[clip]);
    assert.equal(snapshot.schemaVersion,1);
    assert.equal(snapshot.messages,undefined);
    assert.equal(snapshot.skillIds,undefined);
    if (format === 'editroom') {
      const room=JSON.parse(await textFromZip(file,'Timeline.room')).project;
      const [grow,settle]=room.clips.filter(c=>c.kind==='text');
      assert.equal(grow.transform.zoom.from,.5);
      assert.equal(grow.transform.scale,1.4);
      assert.equal(grow.duration,2/24);
      assert.equal(settle.duration,2/24);
      assert.equal(settle.transform.zoom.p2,6/24);
    } else if (format === 'openfilm') {
      assert.match(await textFromZip(file,'film.html'),/at="0.041" src="shot-1.html#t=0,0.167"/);
      assert.ok((await textFromZip(file,'shot-1.html')).includes('"peakFrame":2'));
    } else {
      const html=await textFromZip(file,'index.html');
      assert.match(html,/"settleFrame":8/);
      assert.ok(html.includes('popScale(state.f,curve)'));
    }
  }
});

test('optional HyperFrames runner disables skill discovery and does not reuse host settings', async t => {
  const directory=await temp(t);
  const bin=join(directory,'fixture-hyperframes');
  await writeFile(bin,`#!/usr/bin/env node
const fs=require('node:fs');
fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],JSON.stringify({args:process.argv.slice(2),env:process.env}));`,{mode:0o700});
  const previous=process.env.MOTIONWEAVE_HYPERFRAMES_BIN;
  process.env.MOTIONWEAVE_HYPERFRAMES_BIN=bin;
  t.after(()=>{ if(previous===undefined) delete process.env.MOTIONWEAVE_HYPERFRAMES_BIN; else process.env.MOTIONWEAVE_HYPERFRAMES_BIN=previous; });
  const {file}=await exportProject({project,format:'mp4-hyperframes',directory});
  const {args,env}=JSON.parse(await readFile(file,'utf8'));
  assert.equal(env.HYPERFRAMES_SKIP_SKILLS,'1');
  assert.equal(env.HYPERFRAMES_NO_TELEMETRY,'1');
  assert.equal(env.OPENFILM_HOME,undefined);
  assert.equal(env.CODEX_HOME,undefined);
  assert.equal(env.OPENAI_API_KEY,undefined);
  assert.ok(env.HYPERFRAMES_CONFIG_DIR.startsWith(env.HOME + '/'));
  assert.ok(args.includes('--experimental-fast-capture=false'));
  await assert.rejects(readFile(join(directory,'content','index.html')), {code:'ENOENT'});
});

test('native MP4 helper receives only a generated room and destination; unsupported installations fail', async t => {
  const directory=await temp(t);
  const previous=process.env.MOTIONWEAVE_EDITROOM_RENDER_BIN;
  t.after(()=>{ if(previous===undefined) delete process.env.MOTIONWEAVE_EDITROOM_RENDER_BIN; else process.env.MOTIONWEAVE_EDITROOM_RENDER_BIN=previous; });
  const bin=join(directory,'native-fixture');
  process.env.MOTIONWEAVE_EDITROOM_RENDER_BIN=bin;
  await assert.rejects(exportProject({project,format:'mp4-native',directory}),/未构建或不可执行/);
  await assert.rejects(readFile(join(directory,'content','Timeline.room')),{code:'ENOENT'});
  await writeFile(bin,`#!/usr/bin/env node
const fs=require('node:fs');const [room,out]=process.argv.slice(2);
const {project}=JSON.parse(fs.readFileSync(room));
fs.writeFileSync(out,JSON.stringify({clips:project.clips.length, room, home:process.env.HOME, cfHome:process.env.CFFIXED_USER_HOME, key:process.env.OPENAI_API_KEY}));`,{mode:0o700});
  const {file,filename}=await exportProject({project,format:'mp4-native',directory});
  assert.equal(filename,'motionweave-native.mp4');
  const data=JSON.parse(await readFile(file,'utf8'));
  assert.equal(data.clips,4);
  assert.ok(data.room.endsWith('/content/Timeline.room'));
  assert.equal(data.key,undefined);
  assert.equal(data.cfHome,data.home);
  assert.notEqual(data.home,process.env.HOME);
  await assert.rejects(readFile(data.room),{code:'ENOENT'});
});

test('upper visual lanes and extra audio lanes survive native export, anchor ids stay in restoration data', async t => {
  const fixtures=await temp(t);
  const waveform=join(fixtures,'tone.wav');
  await exec('ffmpeg',['-v','error','-f','lavfi','-i','sine=f=440:d=2','-c:a','pcm_s16le',waveform]);
  const p={...project, assets:[{id:'recording',name:'speaker.wav',kind:'audio'}],clips:[
    {id:'pop',kind:'motion',track:'V8',start:3,duration:18,text:'关键词',anchorId:'voice',effect:'pop'},
    {id:'music',kind:'audio',track:'A4',start:0,duration:48,assetId:'recording',sourceStart:0},
    {id:'sub',kind:'title',track:'V3',start:0,duration:36,text:'字幕',anchorId:'voice'},
    {id:'voice',kind:'audio',track:'A2',start:0,duration:48,assetId:'recording',sourceStart:0},
  ]};
  for (const format of ['editroom','openmotion','openfilm']) {
    const directory=await temp(t);
    const {file}=await exportProject({project:p,format,directory,assetPath:()=>waveform});
    assert.deepEqual(JSON.parse(await textFromZip(file,'motionweave.json')).clips,p.clips);
    if (format === 'editroom') {
      const room=JSON.parse(await textFromZip(file,'Timeline.room')).project;
      const tracks=room.videoTracks.map(track=>track.id);
      const sub=room.clips.find(c=>c.text?.string==='字幕');
      const pop=room.clips.find(c=>c.text?.string==='关键词');
      assert.ok(tracks.indexOf(sub.trackID)<tracks.indexOf(pop.trackID));
      assert.deepEqual(new Set(room.clips.filter(c=>c.kind==='audio').map(c=>c.trackID)),new Set(room.audioTracks.map(a=>a.id)));
      assert.equal(room.audioTracks.length,2);
    } else if (format === 'openfilm') {
      const html=await textFromZip(file,'film.html');
      assert.ok(html.indexOf('<section title="V8">')<html.indexOf('<section title="V3">'));
      assert.equal((html.match(/<audio /g)||[]).length,2);
    } else {
      const html=await textFromZip(file,'index.html');
      assert.ok(html.indexOf('>字幕</span>')<html.indexOf('>关键词</span>'));
      assert.equal((html.match(/<audio /g)||[]).length,2);
    }
  }
});
