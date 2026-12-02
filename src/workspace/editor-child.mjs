// A native Studio has a separate process, origin, HOME and data directory.
// The parent communicates through IPC; it never imports provider or agent
// settings from either Studio.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const [engine, runtime, directory, portText] = process.argv.slice(2);
const from = (file) => import(pathToFileURL(path.join(runtime, file)));
let shutdown = async () => {};
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  const timer = setTimeout(() => process.exit(0), 4000);
  timer.unref();
  try {
    await shutdown();
  } finally {
    process.exit(0);
  }
}
process.once('disconnect', stop);
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
try {
  let url;
  if (engine === 'openfilm') {
    const { running, openInStudio } = await from('studio/client.mjs');
    const server = spawn(process.execPath, [path.join(runtime, 'studio/server/main.mjs')], {
      cwd: directory,
      env: process.env,
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    const exit = once(server, 'close');
    let stopped = false;
    server.once('exit', () => {
      stopped = true;
      if (url && !stopping) stop();
    });
    shutdown = async () => {
      if (!stopped) {
        server.kill('SIGTERM');
        await exit;
      }
    };
    const limit = Date.now() + 45000;
    let found;
    while (!stopped && Date.now() < limit) {
      found = await running();
      if (found && [found.pid, found.supervisor].includes(server.pid)) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    if (!found || stopped || ![found.pid, found.supervisor].includes(server.pid))
      throw Error('OpenFilm Studio 未能启动本项目的实例。');
    url = (await openInStudio(directory, { fallback: 0, now: false })).url;
  } else if (engine === 'openmotion') {
    const { WorkspaceStore } = await from('workspace.ts');
    const { startServer } = await from('server.ts');
    const store = new WorkspaceStore(process.env.MOTION_DATA_DIR);
    const server = await startServer(store, Number(portText), { editor: true, fallbackIfPortBusy: false });
    shutdown = () => server.close();
    await server.ensureStudio();
    url = (await server.info()).studioUrl;
  } else throw Error('未知编辑器');
  const parsed = new URL(url);
  if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || parsed.protocol !== 'http:')
    throw Error('原生编辑器未返回本机地址。');
  process.send({ url: parsed.href });
} catch (e) {
  process.send?.({ error: String(e.message || '原生编辑器启动失败').slice(0, 500) });
  await stop();
}
