export function animationPair(prefix: string) {
  const base = prefix.replace(/_[AM]$/, '');
  return [base + '_A', base + '_M'];
}
