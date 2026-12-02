// Install Chromium exclusively into this checkout's render cache.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const data = path.join(root, '.motionweave');
const cache = path.join(data, 'browsers');
const home = path.join(data, 'browser-setup');
await mkdir(home, { recursive: true, mode: 0o700 });
const cli = fileURLToPath(new URL('cli.js', import.meta.resolve('playwright-core/package.json')));
const proc = spawn(process.execPath, [cli, 'install', '--only-shell', 'chromium'], {
  stdio: 'inherit',
  env: {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    TEMP: process.env.TEMP,
    TMPDIR: process.env.TMPDIR,
    HTTPS_PROXY: process.env.HTTPS_PROXY,
    HTTP_PROXY: process.env.HTTP_PROXY,
    HOME: home,
    USERPROFILE: home,
    PLAYWRIGHT_BROWSERS_PATH: cache,
    PLAYWRIGHT_SKIP_BROWSER_GC: '1',
  },
});
const [code] = await once(proc, 'close');
process.exitCode = code ?? 1;
