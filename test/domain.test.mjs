import test from 'node:test';
import assert from 'node:assert/strict';
import { applyEdit, installSkill, localChat, newProject, setSkills, skillCatalog, validateInterchangeTimeline } from '../src/domain/index.mjs';

const blank = (id = 'test') => newProject({ id, name: '测试工程' });
const title = (p, text = '定格', extra = {}) => applyEdit(p, { type: 'addTitle', text, ...extra });
const custom = (text = '夏日') => ({
  id: 'local-brand', name: '品牌片尾', description: '在 V2 添加一段片尾标题。',
  trigger: '品牌片尾', ops: [{ type: 'addTitle', text }]
});

test('工程的模板有首帧，可新建空白时间轴，工程 ID 不能指向路径', () => {
  const p = newProject({ id: 'demo', name: '动效样片', demo: true });
  assert.equal(p.clips[0].start, 0);
  assert.ok(p.clips.every(c => c.track === 'V2' && c.start + c.duration <= 144));
  assert.equal(blank().clips.length, 0);
  assert.deepEqual(p.skillIds, []);
  assert.throws(() => newProject({ id: '../demo', name: 'x' }), /ID/);
});

test('相邻片段允许首尾相接，相同时间不同轨道可并存，拒绝同轨覆盖', () => {
  const p = title(blank(), '一', { duration: 12 });
  const q = title(p, '二');
  assert.equal(q.clips[1].start, 12);
  assert.throws(() => title(q, '三', { start: 11 }), /已有片段/);
  const r = applyEdit(q, { type: 'move', clipId: q.clips[1].id, start: 0, track: 'V1' });
  assert.equal(r.clips[1].track, 'V1');
  assert.equal(q.clips[1].start, 12);
  assert.equal(p.clips.length, 1);
  assert.throws(() => applyEdit(r, { type: 'move', clipId: r.clips[1].id, track: 'A1' }), /音频/);
});

test('移动、修剪、改变文字样式、删除均保持帧数和源入点正确', () => {
  const p = blank();
  p.assets = [{ id: 'src', kind: 'video', name: '素材', durationFrames: 100 }];
  let q = applyEdit(p, { type: 'addAsset', assetId: 'src', start: 12, sourceStart: 15, duration: 40 });
  const clipId = q.clips[0].id;
  q = applyEdit(q, { type: 'move', clipId, start: 24 });
  assert.equal(q.clips[0].sourceStart, 15);
  q = applyEdit(q, { type: 'trim', clipId, start: 28 });
  assert.equal(q.clips[0].sourceStart, 19);
  assert.equal(q.clips[0].duration, 36);
  assert.throws(() => applyEdit(q, { type: 'trim', clipId, duration: 90 }), /源素材/);
  assert.throws(() => applyEdit(q, { type: 'trim', clipId, start: 0 }), /源起始帧/);
  assert.throws(() => applyEdit(q, { type: 'setText', clipId, text: 'x' }), /文字/);
  q = title(q);
  const titleId = q.clips[1].id;
  q = applyEdit(q, { type: 'style', clipId: titleId, effect: 'pop', x: 0.3 });
  q = applyEdit(q, { type: 'setText', clipId: titleId, text: '新字' });
  assert.deepEqual([q.clips[1].kind, q.clips[1].effect, q.clips[1].x, q.clips[1].text], ['motion','pop',0.3,'新字']);
  assert.equal(applyEdit(q, { type: 'remove', clipId: titleId }).clips.length, 1);
  assert.deepEqual(p.clips, []);
});

test('输入必须具有有效轨道、类型、帧数及有限样式字段', () => {
  for (const values of [{ start: -1 }, { duration: 0 }, { duration: Infinity }, { start: 2.5 },
    { track: 'A1' }, { start: 24 * 3600 * 8 - 2, duration: 3 }, { fontSize: '68' },
    { x: NaN }, { y: 1.2 }, { color: 'red' }, { color: '#abc' }, { effect: 'shell' },
    { text: '  ' }, { text: 'x'.repeat(2001) }, { other: true }]) {
    assert.throws(() => title(blank(), '字', values));
  }
  assert.throws(() => applyEdit(blank(), { type: 'addAsset', assetId: 'ghost' }), /素材/);
  assert.throws(() => applyEdit(blank(), { type: 'toString' }), /不支持/);
});

test('录入素材时区分音频/视频/图片，自定义源时长可用旧数据缺省值', () => {
  const p = blank();
  p.assets = [{ id: 'audio-1', kind: 'audio', durationFrames: 72 },
    { id: 'image-1', kind: 'image' }, { id: 'old', kind: 'video' }];
  const q = applyEdit(p, { type: 'addAsset', assetId: 'audio-1', sourceStart: 10 });
  assert.deepEqual([q.clips[0].track, q.clips[0].duration], ['A1', 62]);
  const r = applyEdit(q, { type: 'addAsset', assetId: 'image-1', duration: 120 });
  assert.equal(r.clips[1].kind, 'video');
  assert.equal(r.clips[1].duration, 120);
  assert.throws(() => applyEdit(p, { type: 'addAsset', assetId: 'image-1', sourceStart: 2 }), /图片/);
  assert.equal(applyEdit(p, { type: 'addAsset', assetId: 'old' }).clips[0].duration, 72);
});

test('离线中文自然指令可选中/按名称定位，区分帧与秒，避免歧义', () => {
  let p = title(blank(), '定格', { start: 24 });
  const id = p.clips[0].id;
  assert.deepEqual(localChat(p, '请把「定格」提前四帧').ops, [{ type: 'move', clipId: id, start: 20 }]);
  assert.equal(localChat(p, '把选中片段往后移 0.5 秒', id).ops[0].start, 36);
  assert.equal(localChat(p, '把选中片段的时长设置为一秒', id).ops[0].duration, 24);
  assert.equal(localChat(p, '改成「新字」', id).ops[0].text, '新字');
  assert.deepEqual(localChat(p, '提前一千帧', id).ops, []);
  assert.equal(localChat(p, '添加标题「测试」').ops[0].text, '测试');
  assert.equal(localChat(p, '时间轴概览').handled, true);
  assert.equal(localChat(p, '解释视频的配色思路').handled, false);
  assert.deepEqual(localChat(p, '不要删除选中片段', id).ops, []);
  p = title(p, '定格');
  assert.match(localChat(p, '把「定格」提前4帧').reply, /多个同名/);
});

test('项目级内置技能需单独启用，授权无法跨工程继承', () => {
  const base = title(blank('a'));
  const id = base.clips[0].id;
  const active = setSkills(base, ['keyword-pop']);
  const other = title(blank('b'));
  const op = localChat(active, '使用关键词弹字', id).ops[0];
  assert.equal(op.type, 'runSkill');
  assert.throws(() => applyEdit(other, op), /未启用/);
  assert.deepEqual(localChat(other, '关键词弹字', id).ops, []);
  assert.throws(() => setSkills(other, ['node:fs']), /当前工程/);
  assert.equal(applyEdit(active, op).clips[0].effect, 'pop');
  assert.equal(base.clips[0].effect, 'none');
  assert.throws(() => applyEdit(setSkills(active, []), op), /未启用/);
});

test('同名自定义技能的内容在两个工程独立，启用后仍仅执行本工程的数据', () => {
  const a = installSkill(blank('a'), custom('A 片尾'));
  const b = installSkill(blank('b'), custom('B 片尾'));
  const before = blank('outside');
  assert.equal(skillCatalog(before).some(s => s.id === 'local-brand'), false);
  assert.throws(() => applyEdit(before, { type:'runSkill', skillId:'local-brand' }), /没有安装/);
  assert.deepEqual(a.skillIds, []);
  const enabledA = setSkills(a, ['local-brand']);
  const enabledB = setSkills(b, ['local-brand']);
  const op = localChat(enabledA, '运行 品牌片尾').ops[0];
  assert.equal(applyEdit(enabledA, op).clips[0].text, 'A 片尾');
  assert.equal(applyEdit(enabledB, op).clips[0].text, 'B 片尾');
  assert.throws(() => applyEdit(b, op), /未启用/);
  assert.throws(() => applyEdit(enabledA, { ...op, ops:[{ type:'remove' }] }), /字段/);
});

test('拒绝路径、脚本、外部工具、嵌套技能、过大输入，以及可能劫持其他技能的定义', () => {
  for (const variation of [
    { id: 'keyword-pop' }, { id: '../evil' }, { trigger: '关键词弹字' }, { trigger: 'keyword-pop' }, { exec: 'ls' },
    { ops: [{ type:'runSkill', skillId:'keyword-pop' }] },
    { ops: [{ type:'setText', clipId:'clip-1', text:'replace' }] },
    { ops: [{ type:'addTitle', text:'safe', url:'file:///tmp/test' }] },
    { ops: [{ type:'__proto__' }] }, { ops: [] }, { ops: Array(13).fill({ type:'addTitle', text:'x' }) },
    { ops: Array(12).fill({ type:'addTitle', text:'国'.repeat(2000) }) },
    { description: 'x'.repeat(241) }
  ]) assert.throws(() => installSkill(blank(), { ...custom(), ...variation }));
  const def = custom();
  const p = installSkill(blank(), def);
  def.ops[0].text = 'external mutation';
  assert.notEqual(p.installedSkills[0].ops[0].text, def.ops[0].text);
  assert.throws(() => installSkill(p, custom()), /同 ID/);
});

test('多步技能有一个步骤冲突，工程不留下半完成的修改', () => {
  const p = title(blank(), '原片', { track:'V1', duration:20 });
  const skill = { ...custom(), ops:[
    { type:'setText', clipId:'$selected', text:'会被撤回' },
    { type:'addTitle', track:'V1', text:'碰撞', start:0, duration:10 }
  ] };
  const active = setSkills(installSkill(p, skill), [skill.id]);
  assert.throws(() => applyEdit(active, { type:'runSkill', skillId:skill.id, clipId:p.clips[0].id }), /已有片段/);
  assert.equal(active.clips[0].text, '原片');
  assert.equal(active.clips.length, 1);
});

test('JSON 中原型相关字段无法创建新的权限或写入任意属性', () => {
  const op = JSON.parse('{"type":"addTitle","text":"x","__proto__":{"enableAll":true}}');
  assert.throws(() => applyEdit(blank(), op), /字段/);
  const skill = JSON.parse('{"id":"local-x","name":"x","description":"x","trigger":"x","ops":[],"constructor":{}}');
  assert.throws(() => installSkill(blank(), skill), /字段/);
  assert.equal({}.enableAll, undefined);
});

test('弹入曲线的数值保存在片段里，调整单个峰值不碰其他参数和旧快照', () => {
  const p = applyEdit(blank(), { type:'addMotion', text:'点亮', duration:2 });
  const clip = p.clips[0];
  assert.deepEqual(clip.pop, { from:.75, peak:1.18, peakFrame:3, settleFrame:7 });
  const plan = localChat(p, '把峰值改为 135%', clip.id);
  const q = applyEdit(p, plan.ops[0]);
  assert.deepEqual(q.clips[0].pop, { from:.75, peak:1.35, peakFrame:3, settleFrame:7 });
  assert.equal(clip.pop.peak, 1.18);
  assert.equal(localChat(p, '弹性峰值 135%', clip.id).ops[0].pop.peak, 1.35);
  for (const pop of [{}, {from:0}, {peak:4.01}, {peakFrame:0}, {peakFrame:9},
    {settleFrame:3}, {settleFrame:1.5}, {css:'scale(5)'}]) {
    assert.throws(() => applyEdit(p,{type:'style',clipId:clip.id,pop}));
  }
  const args = {from:0.5, peak:2, peakFrame:4, settleFrame:10};
  const limited = installSkill(p, { ...custom(), ops: [{ type:'style',clipId:'$selected',pop:args }] });
  args.peak=3;
  assert.equal(limited.installedSkills[0].ops[0].pop.peak, 2);
});

test('工程交换仅导入时间轴；引用、重叠、重复、越界和扩展脚本受到检查', () => {
  let p = blank();
  p.assets.push({id:'media1',kind:'video',durationFrames:100});
  p = applyEdit(p,{type:'addAsset', assetId:'media1', start:1, sourceStart:10,duration:20});
  p = applyEdit(p,{type:'addMotion',text:'光',duration:40,pop:{peak:1.35}});
  const q = validateInterchangeTimeline(p,p.clips);
  assert.deepEqual(q,p.clips);
  const legacy = structuredClone(q);
  delete legacy[1].pop;
  assert.equal(validateInterchangeTimeline(p,legacy)[1].pop.peak,1.18);
  const dup = [q[0], { ...q[1], id:q[0].id }];
  assert.throws(() => validateInterchangeTimeline(p,dup),/重复/);
  for (const changes of [{url:'/tmp/x'},{sourceStart:null},{sourceStart:NaN},{sourceStart:100},{start:1.5},
    {duration:0},{kind:'audio'},{track:'A1'},{assetId:'outside'},{kind:'script'}]) {
    assert.throws(() => validateInterchangeTimeline(p,[{ ...q[0],...changes}]));
  }
  assert.throws(() => validateInterchangeTimeline(p,[q[0],{...q[0],id:'other'}]),/已有片段/);
  assert.throws(() => validateInterchangeTimeline(p,[{...q[1],pop:{run:'node'}}]),/字段/);
});
