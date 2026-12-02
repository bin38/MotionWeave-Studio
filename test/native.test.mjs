import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { writeEditroom } from '../src/engines/editroom.mjs';

const run = promisify(execFile);
const helper = process.env.MOTIONWEAVE_EDITROOM_RENDER_BIN ||
  fileURLToPath(new URL('../.motionweave-tools/EditroomRender', import.meta.url));
const skip = process.platform !== 'darwin' || !existsSync(helper)
  ? '需要 macOS 和已构建的可选原生渲染器' : false;

test('Editroom 原生导出读取裁切后的视频、弹字原生曲线和定时音轨', { skip, timeout:60000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(),'mw-native-test-'));
  t.after(() => rm(folder,{recursive:true,force:true}));
  await mkdir(join(folder,'assets'));
  // Only the blue second of this video should be on the timeline.
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=red:s=320x180:r=24:d=0.5',
    '-f','lavfi','-i','color=blue:s=320x180:r=24:d=1','-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0',
    '-c:v','libx264','-pix_fmt','yuv420p',join(folder,'assets/media-0001.mp4')]);
  await run('ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=330:duration=1:sample_rate=48000',join(folder,'assets/media-0002.wav')]);
  const assets = [
    {id:'v',nativeId:randomUUID(),kind:'video',name:'source.mp4',file:'assets/media-0001.mp4',seconds:1.5,width:320,height:180,fps:24,hasAudio:false},
    {id:'a',nativeId:randomUUID(),kind:'audio',name:'source.wav',file:'assets/media-0002.wav',seconds:1,width:0,height:0,fps:0,hasAudio:true}
  ];
  const p = {width:320,height:180,fps:24,assets,clips:[
    {id:'clip-v',assetId:'v',kind:'video',track:'V1',start:0,duration:24,sourceStart:12},
    {id:'clip-a',assetId:'a',kind:'audio',track:'A1',start:6,duration:12,sourceStart:2},
    {id:'clip-t',kind:'motion',track:'V2',effect:'pop',text:'TEST',fontSize:32,x:.5,y:.3,color:'#7CE6FA',start:0,duration:24,
      pop:{from:.5,peak:1.55,peakFrame:3,settleFrame:7}}
  ]};
  await writeEditroom(p,folder,new Map(assets.map(a=>[a.id,a])));
  const out = join(folder,'result.mp4'), room = join(folder,'Timeline.room');
  await run(helper,[room,out],{timeout:30000});
  const {stdout:info} = await run('ffprobe',['-v','error','-show_entries','stream=codec_type,width,height,nb_frames,avg_frame_rate','-of','json',out]);
  const streams = JSON.parse(info).streams;
  assert.deepEqual(streams.map(s=>s.codec_type).sort(), ['audio','video']);
  const v = streams.find(s=>s.codec_type==='video');
  assert.deepEqual([v.width,v.height,v.nb_frames,v.avg_frame_rate],[320,180,'24','24/1']);
  const {stdout:rgb} = await run('ffmpeg',['-v','error','-i',out,'-map','0:v','-an','-pix_fmt','rgb24','-f','rawvideo','-'],
    {encoding:'buffer',maxBuffer:8*1024*1024});
  assert.ok(rgb[2]>160 && rgb[0]<65, '应取源入点之后的蓝色画面');
  function textWidth(frame) {
    let left=320, right=-1;
    for (let y=6;y<108;y++) for (let x=0;x<320;x++) {
      const i=(180*320*frame+y*320+x)*3;
      if (rgb[i]>65 && rgb[i+1]>140 && rgb[i+2]>150 && rgb[i+1]-rgb[i]>35) {
        left=Math.min(left,x); right=Math.max(right,x);
      }
    }
    return right-left+1;
  }
  const small=textWidth(0), peak=textWidth(3), settled=textWidth(7);
  assert.ok(small>8 && peak>1.30*settled && settled>1.5*small,
    '应按自定义倍率弹入和回落：'+[small,peak,settled].join(','));
  const {stdout:pcm} = await run('ffmpeg',['-v','error','-i',out,'-map','0:a','-af','apad','-t','1','-ac','1','-ar','8000','-f','f32le','-'],{encoding:'buffer'});
  const rms=(a,b)=>{
    let sum=0;for(let i=a;i<b;i++)sum+=pcm.readFloatLE(i*4)**2;
    return Math.sqrt(sum/(b-a));
  };
  assert.ok(rms(500,1200)<.005 && rms(3000,5000)>.02 && rms(6700,7400)<.005,'音频应只在设定区间内有声');
  await assert.rejects(run(helper,[room,out]),/新的 MP4/);
  const raw=JSON.parse(await readFile(room,'utf8'));
  raw.project.assets[0].path=raw.project.assets[0].relativePath='../elsewhere.mp4';
  await writeFile(room,JSON.stringify(raw));
  await assert.rejects(run(helper,[room,join(folder,'blocked.mp4')]),/assets/);
});
