import test from 'node:test';
import assert from 'node:assert/strict';
import { newProject, applyEdit, authorCues, validateInterchangeTimeline } from '../src/domain/index.mjs';

function sourceProject({ sourceStart=0,start=24,duration=72,kind='audio' }={}) {
  const p=newProject({id:'p',name:'时码测试'});
  p.assets.push({id:'src',kind,name:'媒体',durationFrames:96});
  return applyEdit(p,{type:'addAsset',assetId:'src',sourceStart,start,duration});
}

const sheet=()=>({fps:24,frames:96,lines:[
  {text:'见山',start:2,end:16,chars:[
    {text:'见',index:0,start:2,end:8},{text:'山',index:1,start:8,end:16}
  ]},
  {text:'见海',start:24,end:50,chars:[
    {text:'见',index:0,start:24,end:30},{text:'海',index:1,start:30,end:50}
  ]}
],keywords:[{text:'山',start:8},{text:'海',start:30}]});

test('导入的中文字和弹字按源内绝对帧映射，三层均可单独编辑',()=>{
  const p=sourceProject({sourceStart:2,start:36}),src=p.clips[0];
  const q=authorCues(p,src.id,sheet());
  assert.equal(p.clips.length,1);
  assert.equal(q.clips.length,9);
  assert.ok(q.clips.slice(1).every(c=>c.anchorId===src.id));
  const first=q.clips.find(c=>c.track==='V2');
  assert.deepEqual([first.text,first.start,first.duration,first.color],['见山',36,14,'#FFFFFF']);
  const h=q.clips.filter(c=>c.track==='V3');
  assert.deepEqual(h.slice(0,2).map(c=>[c.text,c.start,c.x]),[['见',36,.5-24/1280],['山',42,.5+24/1280]]);
  assert.ok(h.every(c=>c.color==='#FFD35A'));
  const pop=q.clips.find(c=>c.track==='V4');
  assert.deepEqual([pop.kind,pop.text,pop.start,pop.duration,pop.effect],['motion','山',42,15,'pop']);
  const changed=applyEdit(q,{type:'style',clipId:pop.id,pop:{peak:1.34}});
  assert.equal(changed.clips.find(c=>c.id===pop.id).pop.peak,1.34);
  assert.throws(()=>authorCues(q,src.id,sheet()),/已有绑定/);
});

test('单独提前关键词后移动源视频，所有绑定保留偏移，与外轨冲突时全组回滚',()=>{
  const p=sourceProject({kind:'video'}),src=p.clips[0];
  let q=authorCues(p,src.id,sheet());
  const pop=q.clips.find(c=>c.text==='海' && c.track==='V4');
  q=applyEdit(q,{type:'move',clipId:pop.id,start:pop.start-4});
  const shifted=applyEdit(q,{type:'move',clipId:src.id,start:src.start+10});
  q.clips.forEach((c,i)=>assert.equal(shifted.clips[i].start,c.start+10));
  assert.equal(shifted.clips.find(c=>c.id===pop.id).start,pop.start-4+10);
  // Add an unrelated title that will collide with the shifted cue, not with V1.
  const blocked=applyEdit(q,{type:'addTitle',track:'V2',text:'已有片段',start:75,duration:10});
  assert.throws(()=>applyEdit(blocked,{type:'move',clipId:src.id,start:src.start+10}),/已有片段/);
  assert.deepEqual(blocked.clips.slice(0,q.clips.length),q.clips);
  assert.throws(()=>applyEdit(q,{type:'move',clipId:pop.id,start:200}),/绑定/);
});

test('修剪会收短已绑定的区间；源入点/时间轴起点改变时保持词对齐',()=>{
  const p=sourceProject(),src=p.clips[0],q=authorCues(p,src.id,sheet());
  const end=applyEdit(q,{type:'trim',clipId:src.id,duration:29});
  assert.ok(end.clips.slice(1).every(c=>c.start+c.duration<=src.start+29));
  assert.equal(end.clips.find(c=>c.track==='V2'&&c.text==='见海').duration,5);
  assert.ok(!end.clips.some(c=>c.track==='V4'&&c.text==='海'));
  const left=applyEdit(q,{type:'trim',clipId:src.id,start:src.start+3});
  assert.equal(left.clips[0].sourceStart,3);
  const white=left.clips.find(c=>c.track==='V2');
  assert.equal(white.start,src.start+3);assert.equal(white.duration,13);
  const slip=applyEdit(q,{type:'trim',clipId:src.id,sourceStart:2});
  assert.equal(slip.clips.find(c=>c.track==='V2').start,src.start);
  assert.throws(()=>applyEdit(q,{type:'trim',clipId:src.id,start:src.start+10}),/穿过已绑定弹字/);
  assert.equal(applyEdit(q,{type:'remove',clipId:src.id}).clips.length,0);
});

test('导入裁过的源素材时只投影可见字幕；与轨道冲突或时间表异常不会产生半份字幕',()=>{
  const cropped=sourceProject({sourceStart:24,duration:32});
  const q=authorCues(cropped,cropped.clips[0].id,sheet());
  assert.equal(q.clips.filter(c=>c.track==='V2').length,1);
  assert.equal(q.clips.find(c=>c.track==='V2').text,'见海');
  assert.equal(q.clips.find(c=>c.track==='V2').start,cropped.clips[0].start);
  const base=sourceProject(), src=base.clips[0];
  const blocked=applyEdit(base,{type:'addTitle',text:'别的片段',track:'V4',start:src.start+30,duration:3});
  assert.throws(()=>authorCues(blocked,src.id,sheet()),/已有片段/);
  assert.equal(blocked.clips.length,2);
  for(const alter of [
    s=>s.fps=30,s=>s.frames=1000,s=>s.lines[1].start=3,s=>s.lines[1].chars[0].index=-1,
    s=>s.lines[1].chars[0].text='其他',s=>s.lines[1].chars[0].start=20,s=>s.lines[1].chars[0].end=35,
    s=>s.keywords[0].start=1.1,s=>s.keywords[1].start=9,s=>s.lines[0].execute='script',
    s=>s.revision={text:'末尾',offset:0.6}
  ]){
    const bad=sheet();alter(bad);
    assert.throws(()=>authorCues(base,src.id,bad));
    assert.equal(base.clips.length,1);
  }
  assert.throws(()=>authorCues(base,'bad',sheet()),/请选择/);
});

test('交换工程保留双向顺序无关的绑定；拒绝路径、悬空、自引用和非媒体目标',()=>{
  const p=sourceProject(),src=p.clips[0],q=authorCues(p,src.id,sheet());
  const reverse=[...q.clips].reverse();
  assert.deepEqual(validateInterchangeTimeline(p,reverse),reverse);
  const cue=q.clips.find(c=>c.track==='V2');
  for(const anchorId of ['../external','outside',cue.id]) {
    assert.throws(()=>validateInterchangeTimeline(p,[src,{...cue,anchorId}]));
  }
  assert.throws(()=>validateInterchangeTimeline(p,[src,{...cue,start:0}]),/绑定/);
  assert.throws(()=>validateInterchangeTimeline(p,[{...src,anchorId:src.id}]),/字段/);
  const withImg=blankImageProject();
  assert.throws(()=>authorCues(withImg,withImg.clips[0].id,sheet()),/请选择/);
});

function blankImageProject(){
  const p=newProject({id:'im',name:'图'});
  p.assets.push({id:'img',kind:'image'});
  return applyEdit(p,{type:'addAsset',assetId:'img'});
}

test('最多支持八条画面轨和四条声音轨；音视频轨道不可互换',()=>{
  const p=sourceProject(),id=p.clips[0].id;
  assert.equal(applyEdit(p,{type:'move',clipId:id,track:'A4'}).clips[0].track,'A4');
  assert.throws(()=>applyEdit(p,{type:'move',clipId:id,track:'V4'}),/音频/);
  assert.equal(applyEdit(p,{type:'addTitle',text:'x',track:'V8'}).clips.at(-1).track,'V8');
  for(const track of ['V9','A5','V0','A0'])assert.throws(()=>applyEdit(p,{type:'move',clipId:id,track}),/轨道/);
});
