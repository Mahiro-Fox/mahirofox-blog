export function animationPair(prefix: string) {
  const base = prefix.replace(/_[AM]$/, '');
  return [base + '_A', base + '_M'];
}

// serifu.txt 使用固定的语言段顺序，与配置中可选语言的排列无关。
export function dialogueMap(text: string, events: string[], language: string) {
  const languages = ['jp', 'ch', 'en', 'th', 'kr', 'vi', 'ru'];
  const names = events.filter((name) => name !== 'Talk');
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const offset = languages.indexOf(language) * names.length;
  return new Map(
    names.map((name, i) => [
      name,
      (lines[offset + i] ?? '').replace(/<br\s*\/?>/gi, '\n'),
    ])
  );
}
