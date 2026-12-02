// Renderers spawn their own browser/encoder children. For conversational exports,
// cancel the process group and wait for its exit before freeing the job directory.
import { spawn } from 'node:child_process';
export function runRender(bin, args, options) {
  const { signal, timeout, maxBuffer, cwd, env } = options;
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const grouped = process.platform !== 'win32';
    const child = spawn(bin, args, {
      cwd,
      env,
      detached: grouped,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '',
      stderr = '',
      stopping = null,
      killTimer = null;
    function kill(how) {
      try {
        if (grouped && child.pid) process.kill(-child.pid, how);
        else child.kill(how);
      } catch {
        /* exited */
      }
    }
    function stop(reason) {
      if (stopping) return;
      stopping = reason;
      kill('SIGTERM');
      killTimer = setTimeout(() => kill('SIGKILL'), 1000);
      killTimer.unref();
    }
    function onAbort() {
      stop(signal.reason || Error('导出已取消。'));
    }
    const timeoutTimer = setTimeout(() => stop(Error('导出超时。')), timeout);
    timeoutTimer.unref();
    signal?.addEventListener('abort', onAbort, { once: true });
    const clean = () => {
      clearTimeout(timeoutTimer);
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', onAbort);
    };
    for (const [stream, append] of [
      [
        child.stdout,
        (v) => {
          stdout = (stdout + v).slice(-maxBuffer);
        },
      ],
      [
        child.stderr,
        (v) => {
          stderr = (stderr + v).slice(-maxBuffer);
        },
      ],
    ]) {
      stream.setEncoding('utf8');
      stream.on('data', append);
    }
    child.on('error', (e) => {
      clean();
      reject(e);
    });
    child.on('close', (code) => {
      if (stopping) kill('SIGKILL');
      clean();
      if (stopping) reject(stopping);
      else if (code !== 0) reject(Object.assign(Error('渲染进程退出：' + code), { stderr, stdout }));
      else resolve({ stdout, stderr });
    });
    if (signal?.aborted) onAbort();
  });
}
