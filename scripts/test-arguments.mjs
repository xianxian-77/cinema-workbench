export function resolveTestArguments(arguments_) {
  const options = [], files = [];
  for (const argument of arguments_) {
    if (/^--test-(?:concurrency|name-pattern|skip-pattern|timeout)=.+$/.test(argument) || argument === '--test-only') {
      options.push(argument);
    } else if (argument.startsWith('-')) {
      throw new Error('不支持的测试参数；筛选与并发选项请使用 --test-选项=值，报告选项由测试入口管理。');
    } else {
      files.push(argument);
    }
  }
  if (!options.some(option => option.startsWith('--test-concurrency='))) options.unshift('--test-concurrency=2');
  return [...options, ...(files.length ? files : ['tests/*.test.ts'])];
}
