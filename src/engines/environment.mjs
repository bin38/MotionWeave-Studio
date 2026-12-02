import { join } from 'node:path';
export function privateEnvironment(home) {
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    CFFIXED_USER_HOME: home,
    TMPDIR: home,
    LANG: 'en_US.UTF-8',
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_CACHE_HOME: join(home, 'cache'),
  };
  if (process.platform === 'win32') {
    env.SystemRoot = process.env.SystemRoot;
    env.TEMP = env.TMP = home;
  }
  return env;
}
