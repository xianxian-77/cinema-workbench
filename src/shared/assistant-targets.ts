export function assetNameAliases(name: string): string[] {
  const full = name.trim();
  const aliases = [full];
  const base = full.replace(/[（(][^）)]+[）)]/g, '').trim();
  if (base) aliases.push(base);
  for (const match of full.matchAll(/[（(]([^）)]+)[）)]/g)) {
    const alias = match[1].trim();
    if (alias) aliases.push(alias);
  }
  return [...new Set(aliases)].filter((alias) => alias.length >= 2);
}

export function mentionsAsset(text: string, name: string): boolean {
  return assetNameAliases(name).some((alias) => text.includes(alias));
}
