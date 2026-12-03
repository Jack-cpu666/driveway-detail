import { readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, sep } from 'node:path';

export function hasDatabaseMount(databasePath, mountPath, mountInfo) {
  if (!isAbsolute(databasePath) || !isAbsolute(mountPath)) return false;
  const fromMount = relative(mountPath, databasePath);
  return Boolean(fromMount) && fromMount !== '..' && !fromMount.startsWith('..' + sep) && !isAbsolute(fromMount) &&
    mountInfo.split('\n').some(line => line.split(' ')[4] === mountPath);
}

export function assertRenderStorage(databasePath, mountPath) {
  try {
    const realMount = realpathSync(mountPath);
    const databaseDir = realpathSync(dirname(databasePath));
    const realDatabase = databaseDir + sep + databasePath.split(sep).at(-1);
    if (isAbsolute(databasePath) && hasDatabaseMount(realDatabase, realMount, readFileSync('/proc/self/mountinfo', 'utf8'))) return;
  } catch {
    // Render can provide the directory without an attached disk. Both must exist.
  }
  throw new Error('Live Render orders require DATABASE_PATH on the attached persistent disk.');
}

