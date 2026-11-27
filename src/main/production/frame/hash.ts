import {createHash} from 'node:crypto';

export function frameHash(value: unknown): string {
  const ordered = (item: unknown): unknown => Array.isArray(item) ? item.map(ordered) : item && typeof item === 'object' ? Object.fromEntries(Object.entries(item).sort(([first],[second]) => first.localeCompare(second)).map(([key,entry]) => [key,ordered(entry)])) : item;
  return createHash('sha256').update(JSON.stringify(ordered(value))).digest('hex');
}
