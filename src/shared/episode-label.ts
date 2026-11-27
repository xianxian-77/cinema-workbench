const chineseDigits: Record<string, number> = {'零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9};
const chineseUnits: Record<string, number> = {'十': 10, '百': 100, '千': 1000};
const chineseNumberPattern = /^[零〇一二两三四五六七八九十百千]+$/;

/**
 * 解析阿拉伯数字或中文数字（支持到千位），无法解析时返回 undefined。
 * 与 episodeTitleNumber 分离，便于其它层复用同一套数字解析规则。
 */
export function parseChineseNumber(value?: string): number | undefined {
  const text = value?.normalize('NFKC').replace(/\s/g, '') || '';
  if (!text) return undefined;
  if (/^\d+$/.test(text)) {
    const parsed = Number(text);
    return Number.isSafeInteger(parsed) ? parsed : undefined;
  }
  if (!chineseNumberPattern.test(text)) return undefined;
  if (!/[十百千]/.test(text)) {
    let result = 0;
    for (const character of text) {
      const digit = chineseDigits[character];
      if (digit === undefined) return undefined;
      result = result * 10 + digit;
    }
    return result;
  }
  let number = 0;
  let digit = 0;
  for (const character of text) {
    if (character in chineseUnits) {number += (digit || 1) * chineseUnits[character]; digit = 0;}
    else {
      const value = chineseDigits[character];
      if (value === undefined) return undefined;
      digit = value;
    }
  }
  return number + digit;
}

export function episodeTitleNumber(value?: string): number | undefined {
  const match = /^第([0-9零〇一二两三四五六七八九十百千]+)集$/.exec(value?.normalize('NFKC').replace(/\s/g, '') || '');
  if (!match) return;
  return parseChineseNumber(match[1]);
}

export function episodeDisplayTitle(value?: string, number = 1): string | undefined {
  const title = value?.trim();
  if (!title) return;
  const titleNumber = episodeTitleNumber(title);
  if (titleNumber === number) return;
  return titleNumber === undefined ? title : `集名：${title}`;
}
