import {readResourceText} from './core/resource-text';
import path from 'node:path';

export async function projectWorldModelGuidanceFromResources(resourcesDir?: string): Promise<string> {
  const preferred = path.join(resourcesDir || path.resolve('resources'), 'production', 'WORLD_MODEL.md');
  try {return await readResourceText(preferred);}
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const fallback = path.resolve('resources', 'production', 'WORLD_MODEL.md');
    if (preferred === fallback) throw error;
    return readResourceText(fallback);
  }
}
