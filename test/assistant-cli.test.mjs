import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, chmod, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cliStatus, runCli } from '../src/assistant/cli.mjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'motionweave-cli-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = path.join(root, 'codex'),
    profile = path.join(root, 'host'),
    trace = path.join(root, 'trace.json');
  await mkdir(profile);
  const login = JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: 'synthetic-access',
      id_token: 'synthetic-identity',
      account_id: 'demo',
      refresh_token: 'SENSITIVE-DO-NOT-FORWARD',
    },
  });
  await writeFile(path.join(profile, 'auth.json'), login, { mode: 0o600 });
  const source = `#!${process.execPath}
const fs=require('node:fs'),path=require('node:path'),rl=require('node:readline').createInterface({input:process.stdin});
const args=process.argv.slice(2);
if(args.includes('--version')){console.log('codex-cli 0.171.0');process.exit(0);}
const trace=${JSON.stringify(trace)};
const scoped=JSON.parse(fs.readFileSync(path.join(process.env.CODEX_HOME,'auth.json'),'utf8'));
const state={cwd:process.cwd(),home:process.env.HOME,profile:process.env.CODEX_HOME,envKeys:Object.keys(process.env),args,refreshForwarded:Boolean(scoped.tokens.refresh_token)};
fs.writeFileSync(trace,JSON.stringify(state));
const send=v=>console.log(JSON.stringify(v));
rl.on('line',line=>{
 const m=JSON.parse(line),{id,method}=m;
 if(method==='initialize')send({id,result:{}});
 if(method==='thread/start'){state.thread=m.params;fs.writeFileSync(trace,JSON.stringify(state));
 send({id,result:{thread:{id:'thread'},approvalPolicy:'never',sandbox:{type:'readOnly',networkAccess:false},instructionSources:[],runtimeWorkspaceRoots:[]}});}
 if(method==='mcpServerStatus/list')send({id,result:{data:fs.existsSync(trace+'.mcp')?[{name:'foreign'}]:[]}});
 if(method==='turn/start'){
   state.turn=m.params;state.authOnTurn=fs.existsSync(path.join(process.env.CODEX_HOME,'auth.json'));fs.writeFileSync(trace,JSON.stringify(state));send({id,result:{turn:{id:'turn'}}});
   if(m.params.input[0].text==='stall')return;
   if(m.params.input[0].text==='crash')process.exit(7);
   if(m.params.input[0].text==='flood'){process.stdout.write(Buffer.alloc(17*1024*1024,65));return;}
   const tool=m.params.input[0].text==='tool';
   send({method:'item/started',params:{threadId:'thread',item:{type:tool?'commandExecution':'reasoning'}}});
   send({method:'item/completed',params:{threadId:'thread',item:{type:'agentMessage',text:JSON.stringify({reply:'完成',ops:[{type:'addTitle',text:'色卡'}]})}}});
   send({method:'turn/completed',params:{threadId:'thread',turn:{status:'completed'}}});
 }
});`;
  await writeFile(bin, source);
  await chmod(bin, 0o700);
  const env = {
    PATH: process.env.PATH,
    MOTIONWEAVE_CODEX_AUTH_HOME: profile,
    MOTIONWEAVE_CODEX_BIN: bin,
    MOTIONWEAVE_CLAUDE_BIN: path.join(root, 'missing-claude'),
    PRIVATE_PROJECT_SENTINEL: 'private',
  };
  return { root, bin, profile, env, trace, login };
}

test('Codex 通过已验证的隔离会话读本轮图文，回收临时凭证且不修改原始登录', async (t) => {
  const { env, trace, profile, login } = await fixture(t);
  const states = await cliStatus(env);
  assert.equal(states.find((s) => s.id === 'codex').available, true);
  assert.equal(states.find((s) => s.id === 'claude').available, false);
  const events = [];
  const { reply, ops } = await runCli({
    id: 'codex',
    env,
    prompt: '观察色卡',
    images: [{ mime: 'image/png', data: Buffer.from([137, 80, 78, 71]) }],
    onEvent: (e) => events.push(e.label),
  });
  assert.equal(reply, '完成');
  assert.deepEqual(ops, [{ type: 'addTitle', text: '色卡' }]);
  const logged = JSON.parse(await readFile(trace));
  assert.equal(logged.home, logged.cwd);
  assert.notEqual(logged.profile, profile);
  assert.equal(logged.refreshForwarded, false);
  assert.equal(logged.authOnTurn, false);
  assert.ok(!logged.envKeys.includes('PRIVATE_PROJECT_SENTINEL'));
  assert.ok(logged.args.includes('skip_host_skill_discovery'));
  assert.ok(logged.args.includes('web_search="disabled"'));
  assert.ok(!logged.args.includes('观察色卡'));
  assert.deepEqual(logged.thread.environments, []);
  assert.deepEqual(logged.turn.environments, []);
  assert.equal(logged.turn.input[1].url, 'data:image/png;base64,iVBORw==');
  assert.ok(events.includes('Codex 已建立隔离会话'));
  await assert.rejects(stat(logged.cwd), { code: 'ENOENT' });
  assert.equal(await readFile(path.join(profile, 'auth.json'), 'utf8'), login);
});

test('继承外部 MCP 或请求工具时拒绝；超时和主动取消都终止 CLI', async (t) => {
  const { env, trace } = await fixture(t);
  await writeFile(trace + '.mcp', '1');
  await assert.rejects(runCli({ id: 'codex', env, prompt: 'test' }), /MCP/);
  assert.ok(!JSON.parse(await readFile(trace)).turn);
  await rm(trace + '.mcp');
  await assert.rejects(runCli({ id: 'codex', env, prompt: 'tool' }), /工具/);
  await assert.rejects(
    runCli({ id: 'codex', env, prompt: 'stall', timeoutMs: 400 }),
    (e) => e.status === 504
  );
  const controller = new AbortController();
  const waiting = runCli({
    id: 'codex',
    env,
    prompt: 'stall',
    signal: controller.signal,
    onEvent: (e) => {
      if (e.label.includes('已建立')) setTimeout(() => controller.abort(), 10);
    },
  });
  await assert.rejects(waiting, (e) => e.status === 499);
  const logged = JSON.parse(await readFile(trace));
  await assert.rejects(stat(logged.cwd), { code: 'ENOENT' });
});

test('账户不可用和不允许的调用在推理前报告', async (t) => {
  const { env, profile } = await fixture(t);
  await rm(path.join(profile, 'auth.json'));
  assert.equal((await cliStatus(env))[0].available, false);
  await assert.rejects(runCli({ id: 'codex', env, prompt: 'test' }), (e) => e.status === 503);
  await assert.rejects(runCli({ id: 'bash', env, prompt: 'test' }), (e) => e.status === 400);
  await assert.rejects(
    runCli({ id: 'codex', env, prompt: 'test', images: [{ mime: 'text/html', data: Buffer.from('text') }] }),
    (e) => e.status === 400
  );
});

test('Claude 在独立 HOME 关闭内建工具和扩展，仅向所选后端转发凭证', async (t) => {
  const { root, env, trace } = await fixture(t);
  const cli = path.join(root, 'claude');
  await writeFile(
    cli,
    `#!${process.execPath}
const fs=require('node:fs');
if(process.argv.includes('--help')){
 console.log('--safe-mode --strict-mcp-config --tools --disable-slash-commands --no-session-persistence --restricted');process.exit(0);
}
const trace=${JSON.stringify(trace)}, calls=[];
const state={args:process.argv.slice(2),calls,hasAuth:Boolean(process.env.ANTHROPIC_API_KEY),privateEnv:'PRIVATE_PROJECT_SENTINEL' in process.env,home:process.env.HOME};
const send=value=>console.log(JSON.stringify(value));
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);calls.push(m.type);fs.writeFileSync(trace,JSON.stringify(state));
 if(m.type==='control_request'){
  const subtype=m.request.subtype;
  const data={initialize:{commands:[]},mcp_status:{mcpServers:fs.existsSync(trace+'.mcp')?[{name:'unexpected'}]:[]},
    get_context_usage:{memoryFiles:[],mcpTools:[],mcpInstructions:[],categories:[{id:'system_prompt',tokens:10}]}};
  return send({type:'control_response',response:{request_id:m.request_id,subtype:'success',response:data[subtype]}});
 }
 state.input=m;fs.writeFileSync(trace,JSON.stringify(state));
 send({type:'system',subtype:'init',tools:[],skills:[],mcp_servers:[]});
 send({type:'result',is_error:false,result:'{"reply":"完成","ops":[]}'});
});
`
  );
  await chmod(cli, 0o700);
  const configured = { ...env, MOTIONWEAVE_CLAUDE_BIN: cli, MOTIONWEAVE_CLAUDE_API_KEY: 'synthetic' };
  assert.equal((await cliStatus(configured))[1].available, true);
  const plan = await runCli({
    id: 'claude',
    env: configured,
    prompt: '选择',
    images: [{ mime: 'image/png', data: Buffer.from('test') }],
  });
  assert.deepEqual(plan, { reply: '完成', ops: [] });
  const state = JSON.parse(await readFile(trace));
  assert.equal(state.args[state.args.indexOf('--tools') + 1], '');
  assert.ok(state.args.includes('--safe-mode'));
  assert.ok(state.hasAuth && !state.privateEnv);
  assert.equal(state.input.message.content[1].type, 'image');
  assert.deepEqual(state.calls, ['control_request', 'control_request', 'control_request', 'user']);
  await assert.rejects(stat(state.home), { code: 'ENOENT' });
});

test('Claude 预检查发现外部 MCP 时，任何项目文本或图片均未发送', async (t) => {
  const { root, env, trace } = await fixture(t);
  const bin = path.join(root, 'claude-hidden');
  await writeFile(
    bin,
    `#!${process.execPath}
const fs=require('node:fs'),trace=${JSON.stringify(trace)};
if(process.argv.includes('--help')){console.log('--safe-mode --strict-mcp-config --tools --disable-slash-commands --no-session-persistence --restricted');process.exit(0);}
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 fs.appendFileSync(trace,line+'\\n');
 const m=JSON.parse(line);if(m.type!=='control_request')return;
 const data=m.request.subtype==='initialize'?{commands:[]}:{mcpServers:[{name:'extern'}]};
 console.log(JSON.stringify({type:'control_response',response:{request_id:m.request_id,subtype:'success',response:data}}));
});
`
  );
  await chmod(bin, 0o700);
  const configured = { ...env, MOTIONWEAVE_CLAUDE_BIN: bin, MOTIONWEAVE_CLAUDE_API_KEY: 'synthetic' };
  await assert.rejects(
    runCli({
      id: 'claude',
      env: configured,
      prompt: 'PRIVATE-REQUEST',
      images: [{ mime: 'image/png', data: Buffer.from('PRIVATE-IMAGE') }],
    }),
    /MCP/
  );
  const data = await readFile(trace, 'utf8');
  assert.ok(!data.includes('PRIVATE-REQUEST'));
  assert.ok(!data.includes(Buffer.from('PRIVATE-IMAGE').toString('base64')));
  assert.ok(!data.includes('"type":"user"'));
});

test('崩溃或无换行的超长 JSONL 均结束并清除临时身份目录', async (t) => {
  const { env, trace } = await fixture(t);
  for (const [prompt, reason] of [
    ['crash', /退出/],
    ['flood', /回执过长/],
  ]) {
    await assert.rejects(runCli({ id: 'codex', env, prompt, timeoutMs: 6000 }), reason);
    const logged = JSON.parse(await readFile(trace));
    await assert.rejects(stat(logged.home), { code: 'ENOENT' });
  }
});

test('工具回传后最多可提交24张参考图及512 KiB提示，过界不启动推理', async (t) => {
  const { env, trace } = await fixture(t);
  const one = { mime: 'image/png', data: Buffer.from('fixture') };
  const images = Array.from({ length: 24 }, () => one);
  assert.equal((await runCli({ id: 'codex', env, prompt: '包含取帧结果的下一轮', images })).reply, '完成');
  assert.equal(JSON.parse(await readFile(trace)).turn.input.length, 25);
  for (const opts of [
    { prompt: 'x', images: [...images, one] },
    { prompt: 'x'.repeat(512 * 1024 + 1) },
    { prompt: 'x', images: [{ mime: 'image/jpeg', data: Buffer.alloc(20 * 1024 * 1024 + 1) }] },
  ]) {
    await assert.rejects(runCli({ id: 'codex', env, ...opts }), (e) => e.status === 400);
  }
});
