import { describe, expect, it } from 'vitest';
import {
  quickPinsKey,
  readQuickPins,
  sanitizeQuickPins,
  writeQuickPins,
  type PinStorage,
} from '@/lib/model/quick-pins';
import type { BundleParam } from '@/lib/unity-animator/types';

const param = (
  name: string,
  type: BundleParam['type'] = 'bool'
): BundleParam => ({ name, type, default: 0 });

function memoryStorage(): PinStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
  };
}

describe('quick pins 存储', () => {
  it('没写过返回 null（= 用推断结果）', () => {
    expect(readQuickPins('koharu', memoryStorage())).toBeNull();
  });

  it('写入后能原样读回，按头像分开', () => {
    const storage = memoryStorage();
    writeQuickPins('koharu', ['HAT_ENABLE', 'BLUSH_TOTAL'], storage);
    expect(storage.map.has(quickPinsKey('koharu'))).toBe(true);
    expect(readQuickPins('koharu', storage)).toEqual([
      'HAT_ENABLE',
      'BLUSH_TOTAL',
    ]);
    expect(readQuickPins('eku', storage)).toBeNull();
  });

  it('读坏了 / 不是数组当没写过', () => {
    const storage = memoryStorage();
    storage.setItem(quickPinsKey('x'), '{oops');
    expect(readQuickPins('x', storage)).toBeNull();
    storage.setItem(quickPinsKey('x'), '{"a":1}');
    expect(readQuickPins('x', storage)).toBeNull();
    storage.setItem(quickPinsKey('x'), '["A", 3, null]');
    expect(readQuickPins('x', storage)).toEqual(['A']);
  });

  it('存储不可用（隐私模式 / 配额）时不抛错', () => {
    const broken: PinStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(readQuickPins('x', broken)).toBeNull();
    expect(() => writeQuickPins('x', ['A'], broken)).not.toThrow();
  });
});

describe('sanitizeQuickPins', () => {
  const params = [
    param('HAT_ENABLE'),
    param('SHOE_ENABLE'),
    param('COUNT', 'int'),
    param('BLUSH_TOTAL', 'float'),
    param('AUDIO', 'trigger'),
  ];

  it('丢掉不存在的名字、trigger、重复项，并按参数表顺序排', () => {
    expect(
      sanitizeQuickPins(
        [
          'BLUSH_TOTAL',
          'GONE',
          'HAT_ENABLE',
          'AUDIO',
          'COUNT',
          'HAT_ENABLE',
          7,
        ],
        params
      )
    ).toEqual(['HAT_ENABLE', 'COUNT', 'BLUSH_TOTAL']);
  });

  it('int 也能固定（滑杆区用加减器显示）', () => {
    expect(sanitizeQuickPins(['COUNT'], params)).toEqual(['COUNT']);
  });
});
