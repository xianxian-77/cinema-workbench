const urlPattern = /https?:\/\/[^\s<>"'，。；！？、）】》]+/g;
/** Markdown 链接 `[标题](https://…)`：抽出链接，同时把标题留作说明文字。 */
const markdownLinkPattern = /\[([^\]\n]*)\]\((https?:\/\/[^\s)]+)\)/g;

export function inputParts(value: string): {notes: string; urls: string[]} {
  const found: string[] = [];
  const noteLines: string[] = [];
  for (const rawLine of value.split(/\r?\n/)) {
    /* 先把 Markdown 链接拆成「标题 + 链接」，否则说明里会残留 `[标题](` 这样的残缺括号。 */
    const linked: string[] = [];
    const line = rawLine.replace(markdownLinkPattern, (_match, title: string, url: string) => {
      linked.push(url);
      return title.trim();
    });
    for (const url of linked) {
      const cleaned = url.replace(/[),.;!?，。；！？）】》]+$/g, '').trim();
      if (cleaned) found.push(cleaned);
    }
    for (const url of line.match(urlPattern) ?? []) {
      const cleaned = url.replace(/[),.;!?，。；！？）】》]+$/g, '').trim();
      if (cleaned) found.push(cleaned);
    }
    const remainder = line
      .replace(urlPattern, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/\s+([，。；！？、])/g, "$1")
      .trim();
    if (remainder && !/^[\s,.;!?，。；！？、）】》]*$/.test(remainder))
      noteLines.push(remainder);
  }
  return {notes: noteLines.join("\n"), urls: [...new Set(found)]};
}
