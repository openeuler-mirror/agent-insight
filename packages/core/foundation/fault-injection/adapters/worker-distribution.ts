import { open, realpath } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';
import { faultError, missingFault } from '../application/fault-lifecycle';

export function createFaultWorkerDistribution(directory?: string) {
  if (directory && !isAbsolute(directory)) throw new Error('Configure an absolute reliability distribution directory.');
  async function read(relative: string, maximum: number) {
    if (!directory) throw faultError('DISTRIBUTION_UNAVAILABLE', 'unavailable', 'The reliability worker distribution is not configured.');
    try {
      const root = await realpath(directory);
      const path = await realpath(join(root, relative));
      if (!path.startsWith(root + sep)) throw missingFault();
      const file = await open(path, 'r');
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size < 1 || stat.size > maximum) throw missingFault();
        const bytes = await file.readFile();
        if (bytes.length > maximum) throw missingFault();
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } finally {
        await file.close();
      }
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT' || (error as { code?: string }).code === 'ENOTDIR') throw missingFault();
      throw error;
    }
  }
  return {
    setup: () => read('setup.sh', 256 * 1024),
    readSkill(name: string) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(name)) throw missingFault();
      return read('skills/' + name + '/SKILL.md', 256 * 1024);
    },
  };
}
