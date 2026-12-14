import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 文案表守卫：cn / en 必须同键、非空，且都用 `avatar-lab.` 前缀。
 * 组件里 `t('avatar-lab.xxx')` 拼错时，这个测试是唯一能在 CI 抓到的环节。
 */
const locale = JSON.parse(
  readFileSync(
    path.resolve(
      import.meta.dirname,
      '../../public/language/experience/avatar-lab/locale.json'
    ),
    'utf8'
  )
) as Record<string, Record<string, string>>;

describe('avatar-lab locale', () => {
  it('cn / en 键集合一致', () => {
    const cn = Object.keys(locale.cn).sort();
    const en = Object.keys(locale.en).sort();
    expect(en).toEqual(cn);
  });

  it('没有空文案，且全部使用 avatar-lab. 前缀', () => {
    for (const lang of ['cn', 'en']) {
      for (const [key, value] of Object.entries(locale[lang])) {
        expect(key.startsWith('avatar-lab.'), `${lang}: ${key}`).toBe(true);
        expect(value.trim().length, `${lang}: ${key}`).toBeGreaterThan(0);
      }
    }
  });

  it('插值占位符在两种语言里一一对应', () => {
    const slots = (text: string) =>
      [...text.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort();
    for (const key of Object.keys(locale.cn)) {
      expect(slots(locale.en[key]), key).toEqual(slots(locale.cn[key]));
    }
  });
});
