type RecordValue = Record<string, unknown>;

const record = (value: unknown): value is RecordValue => !!value && typeof value === 'object' && !Array.isArray(value);
const readable = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

function firstText(value: RecordValue, keys: string[]): string {
  for (const key of keys) if (readable(value[key])) return value[key];
  return '';
}

function names(value: unknown): Map<string, string> {
  return new Map(list(value).flatMap(item =>
    record(item) && readable(item.id) && readable(item.name) ? [[item.id, item.name]] : []
  ));
}

function dialogue(value: unknown, characters: Map<string, string>): string[] {
  return (Array.isArray(value) ? value : [value]).flatMap(line => {
    if (readable(line)) return [line];
    if (!record(line)) return [];
    const text = firstText(line, ['text', 'content']);
    if (!text) return [];
    const id = firstText(line, ['character_id']);
    const speaker = firstText(line, ['speaker', 'character_name']) || characters.get(id) || id;
    return [speaker ? `${speaker}：${text}` : text];
  });
}

function sounds(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).flatMap(sound => {
    const text = readable(sound) ? sound : record(sound) ? firstText(sound, ['text', 'description']) : '';
    return text ? [`声音：${text}`] : [];
  });
}

function passage(value: unknown, characters: Map<string, string>): string[] {
  if (readable(value)) return [value];
  if (!record(value)) return [];
  const text = firstText(value, ['action', 'text', 'script', 'source_text', 'content', 'visual']);
  return [text, ...dialogue(value.dialogue, characters), ...sounds(value.sound)].filter(readable);
}

function renderScenes(candidate: RecordValue): string {
  const characters = names(candidate.characters);
  const locations = names(candidate.locations);
  const scenes = list(candidate.scenes).flatMap((scene, index) => {
    if (readable(scene)) return [scene];
    if (!record(scene)) return [];
    const direct = firstText(scene, ['narrative', 'text', 'script', 'source_text', 'content']);
    const lines = direct ? [direct] : [
      ...passage(scene, characters),
      ...list(scene.beats).flatMap(beat => passage(beat, characters)),
    ];
    if (!lines.length) return [];
    const locationId = firstText(scene, ['location_id']);
    const heading = firstText(scene, ['heading', 'title']) || [
      `第 ${index + 1} 场`,
      locations.get(locationId) || locationId,
      firstText(scene, ['time_of_day']),
    ].filter(readable).join(' ');
    return [heading, ...lines];
  });
  if (!scenes.length) return '';
  return [firstText(candidate, ['title', 'name']), ...scenes].filter(readable).join('\n\n');
}

/** Extract the readable screenplay body from historical FRAME backup candidates. */
export function renderFrameScreenplay(candidate: RecordValue): string {
  return firstText(candidate, ['text', 'script', 'source_text', 'content']) || renderScenes(candidate);
}
