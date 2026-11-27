import {SaxesParser} from 'saxes';
import path from 'node:path';

export function summarizeJUnit(xml, root) {
  const byFile = new Map();
  const parser = new SaxesParser();
  const suites = [];
  let current;
  let total = 0;
  const durationByFile = new Map();
  const testTimings = [];
  parser.on('opentag', tag => {
    if (tag.name === 'testsuite') suites.push(tag.attributes.file);
    if (tag.name === 'testcase') {
      const seconds = Number(tag.attributes.time || 0);
      current = {file: tag.attributes.file || suites.findLast(Boolean) || '(未知文件)', name: tag.attributes.name || '(未命名用例)', seconds: Number.isFinite(seconds) && seconds >= 0 ? seconds : 0, failed: false, skipped: false};
    }
    if (current && ['failure', 'error'].includes(tag.name)) current.failed = true;
    if (current && tag.name === 'skipped') current.skipped = true;
  });
  parser.on('closetag', tag => {
    if (tag.name === 'testsuite') suites.pop();
    if (tag.name !== 'testcase' || !current) return;
    const file = path.isAbsolute(current.file) ? path.relative(root, current.file) || current.file : current.file;
    const entry = byFile.get(file) || {total: 0, failed: 0, skipped: 0};
    entry.total++;
    if (current.failed) entry.failed++;
    if (current.skipped) entry.skipped++;
    byFile.set(file, entry);
    durationByFile.set(file, (durationByFile.get(file) || 0) + current.seconds);
    testTimings.push({file, name: current.name, seconds: current.seconds});
    total++;
    current = undefined;
  });
  parser.write(xml.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')).close();
  return {total, byFile, durationByFile, testTimings};
}

export function formatJUnitTimings({durationByFile, testTimings}, limit = 5) {
  const files = [...durationByFile.entries()].sort(([leftFile, leftSeconds], [rightFile, rightSeconds]) => rightSeconds - leftSeconds || leftFile.localeCompare(rightFile)).slice(0, limit);
  const tests = [...testTimings].sort((left, right) => right.seconds - left.seconds || left.file.localeCompare(right.file) || left.name.localeCompare(right.name)).slice(0, limit);
  return [
    '',
    `慢文件前 ${files.length} 项（叶用例累计时长，非文件或整轮运行的墙钟时长）：`,
    ...files.map(([file, seconds]) => `  ${seconds.toFixed(3)} 秒  ${file}`),
    `慢用例前 ${tests.length} 项（JUnit 用例时长）：`,
    ...tests.map(item => `  ${item.seconds.toFixed(3)} 秒  ${item.file} — ${item.name.replace(/[\r\n\t]+/g, ' ')}`),
  ].join('\n');
}
