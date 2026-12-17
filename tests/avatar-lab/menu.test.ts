import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  avatarValues,
  axisWrites,
  controlWrites,
  HEIGHT_MAX,
  HEIGHT_MIN,
  heightToUnit,
  indexMenu,
  isControlOn,
  menuGlyph,
  menuParamType,
  radialFill,
  radialWrites,
  savedParamValues,
  toggleTarget,
  unitToHeight,
  wheelLayout,
  wheelSlotAt,
} from '@/lib/model/menu';
import { parseBundle } from '@/lib/unity-animator/bundle';
import type {
  AvatarBundle,
  BundleMenu,
  MenuControl,
} from '@/lib/unity-animator/types';

const eku: AvatarBundle = parseBundle(
  JSON.parse(
    readFileSync(join(process.cwd(), 'public/avatar/eku/bundle.json'), 'utf8')
  )
);

const Toggle = (over: Partial<MenuControl>): MenuControl => ({
  name: 'x',
  type: 'Toggle',
  ...over,
});

describe('功能轮盘：eku 的真实菜单', () => {
  it('15 页 / 78 个控件 / 根页 m0，页面引用都落地', () => {
    const menu = eku.menu;
    expect(menu).not.toBeNull();
    expect(menu?.root).toBe('m0');
    expect(menu?.pages.length).toBe(15);
    const index = indexMenu(eku);
    expect(index?.root?.name).toBe('ExMenu_Eku');
    for (const page of menu?.pages ?? [])
      for (const control of page.controls)
        if (control.type === 'SubMenu')
          expect(index?.pages.has(control.page ?? '')).toBe(true);
  });

  it('控件类型分布：开关最多，径向滑杆两个（BreastSize / Thigh）', () => {
    const controls = (eku.menu?.pages ?? []).flatMap((page) => page.controls);
    const count = (type: string) =>
      controls.filter((control) => control.type === type).length;
    expect(count('Toggle')).toBeGreaterThan(40);
    expect(count('SubMenu')).toBe(14);
    expect(count('RadialPuppet')).toBe(2);
    expect(
      controls
        .filter((control) => control.type === 'RadialPuppet')
        .map((control) => control.subParams?.[0])
    ).toEqual(['BreastSize', 'Thigh']);
  });

  it('同名表达式参数采用作者设置的初值，重置时不读快照', () => {
    const index = indexMenu(eku);
    expect(index?.params.get('Skill')?.type).toBe('int');
    expect(index?.params.get('Takt')?.type).toBe('bool');
    expect(avatarValues(eku)).toMatchObject({ ContactType: 1, Thigh: 0.5 });
    expect(avatarValues(eku, { ContactType: 2 }).ContactType).toBe(2);
  });

  it('只在菜单里声明的参数也会补默认值（整数取整）', () => {
    const only: AvatarBundle = {
      ...eku,
      menu: {
        ...(eku.menu as BundleMenu),
        params: [
          { name: 'MenuOnly', type: 'int', default: 2.6 },
          { name: 'FC', type: 'int', default: 0 },
        ],
      },
    };
    expect(avatarValues(only).MenuOnly).toBe(3);
  });

  it('最终表达式类型用于轮盘，未声明时回落到控制器', () => {
    const index = indexMenu(eku);
    expect(menuParamType(index, eku, 'FC')).toBe('int');
    expect(menuParamType(index, eku, 'Ear')).toBe('bool');
    expect(menuParamType(index, eku, 'Skill')).toBe('int');
    expect(menuParamType(index, eku, '不存在')).toBe('float');
  });

  it('只保存 saved 参数，同步标记独立，旧快照不恢复内部参数和手势', () => {
    const bundle: AvatarBundle = {
      ...eku,
      menu: null,
      expressionParams: [
        {
          name: 'Generated/Choice',
          type: 'int',
          default: 1,
          saved: true,
          synced: false,
        },
        { name: 'Ear', type: 'bool', default: 0, saved: false, synced: true },
      ],
    };
    const old = {
      'Generated/Choice': 2.7,
      Ear: 1,
      GestureLeft: 7,
      GestureLeftWeight: 0,
      FC: 3,
    };
    expect(savedParamValues(bundle, old)).toEqual({ 'Generated/Choice': 3 });
    expect(avatarValues(bundle, old)).toMatchObject({
      'Generated/Choice': 3,
      Ear: 0,
      GestureLeft: 0,
      GestureLeftWeight: 1,
      FC: 0,
    });
    expect(avatarValues(bundle)['Generated/Choice']).toBe(1);
  });
});

describe('功能轮盘：控件语义', () => {
  it('整数开关是「等于目标值就归零」，不是翻转', () => {
    const angry = Toggle({ param: 'FC', value: 2 });
    expect(controlWrites(angry, 0, 'int')).toEqual([{ name: 'FC', value: 2 }]);
    expect(controlWrites(angry, 2, 'int')).toEqual([{ name: 'FC', value: 0 }]);
    // 切到同页的另一个表情（当前 5）要写 2，而不是 0
    expect(controlWrites(angry, 5, 'int')).toEqual([{ name: 'FC', value: 2 }]);
  });

  it('布尔开关在 0 / 目标值之间切', () => {
    expect(toggleTarget(0, 1, 'bool')).toBe(1);
    expect(toggleTarget(1, 1, 'bool')).toBe(0);
  });

  it('按钮写死值：表情页的 Unlock 把 FC 写回 0', () => {
    const unlock: MenuControl = {
      name: 'Unlock',
      type: 'Button',
      param: 'FC',
      value: 0,
    };
    expect(controlWrites(unlock, 7, 'int')).toEqual([{ name: 'FC', value: 0 }]);
  });

  it('trigger 参数的按钮写 1', () => {
    expect(
      controlWrites(
        { name: 'Poke', type: 'Button', param: 'Poke', value: 1 },
        0,
        'trigger'
      )
    ).toEqual([{ name: 'Poke', value: 1 }]);
  });

  it('子菜单不产生持久写入', () => {
    expect(
      controlWrites({ name: 'Body', type: 'SubMenu', page: 'm1' }, 0, 'float')
    ).toEqual([]);
  });

  it('径向滑杆写 subParams[0]，并夹到 0–1', () => {
    const breast: MenuControl = {
      name: 'Breast',
      type: 'RadialPuppet',
      subParams: ['BreastSize'],
    };
    expect(radialWrites(breast, 0.42)).toEqual([
      { name: 'BreastSize', value: 0.42 },
    ]);
    expect(radialWrites(breast, 1.7)[0].value).toBe(1);
    expect(radialWrites(breast, -0.3)[0].value).toBe(0);
    expect(radialFill(3)).toBe(1);
    expect(radialFill(Number.NaN)).toBe(0);
  });

  it('两轴摇杆写 x / y，整数参数取整', () => {
    const move: MenuControl = {
      name: 'Move',
      type: 'TwoAxisPuppet',
      subParams: ['MoveX', 'MoveY'],
    };
    expect(axisWrites(move, 0.5, -0.25, () => 'float')).toEqual([
      { name: 'MoveX', value: 0.5 },
      { name: 'MoveY', value: -0.25 },
    ]);
    expect(
      axisWrites(move, 0.6, 0, () => 'int').map((write) => write.value)
    ).toEqual([1, 0]);
  });

  it('未绑定的轴占位保留，Y 不会被 X 覆盖', () => {
    expect(
      axisWrites(
        { name: 'Move', type: 'TwoAxisPuppet', subParams: ['', 'Y'] },
        0.9,
        -0.2,
        () => 'float'
      )
    ).toEqual([{ name: 'Y', value: -0.2 }]);
  });

  it('四轴摇杆只点亮指向的那一个方向（上 / 右 / 下 / 左）', () => {
    const lean: MenuControl = {
      name: 'Lean',
      type: 'FourAxisPuppet',
      subParams: ['Up', 'Right', 'Down', 'Left'],
    };
    const writes = axisWrites(lean, 0, -0.9, () => 'int');
    expect(writes.map((write) => `${write.name}=${write.value}`)).toEqual([
      'Up=0',
      'Right=0',
      'Down=1',
      'Left=0',
    ]);
  });

  it('开关高亮只看值相等（0 值的 Off 项在 0 时算选中）', () => {
    expect(isControlOn(Toggle({ param: 'Ear', value: 1 }), 1)).toBe(true);
    expect(isControlOn(Toggle({ param: 'Ear', value: 1 }), 0)).toBe(false);
    expect(isControlOn(Toggle({ param: 'Skill', value: 0 }), 0)).toBe(true);
  });
});

describe('功能轮盘：等分与内置动作', () => {
  it('扇区数 = 选项数 + 1（返回），最多 9 等分', () => {
    expect(wheelLayout(0)).toMatchObject({ slots: 1, step: 360, overflow: 0 });
    expect(wheelLayout(2)).toMatchObject({ slots: 3, step: 120, overflow: 0 });
    expect(wheelLayout(4)).toMatchObject({ slots: 5, step: 72, overflow: 0 });
    expect(wheelLayout(8)).toMatchObject({ slots: 9, step: 40, overflow: 0 });
    expect(wheelLayout(10)).toMatchObject({
      slots: 9,
      step: 40,
      shown: 8,
      overflow: 2,
    });
  });

  it('正上方固定为返回（扇区 0），其余顺时针均分', () => {
    const step = 120;
    expect(wheelSlotAt(-90, step, 3)).toBe(0);
    expect(wheelSlotAt(-120, step, 3)).toBe(0);
    expect(wheelSlotAt(-59, step, 3)).toBe(0);
    expect(wheelSlotAt(-30, step, 3)).toBe(1);
    expect(wheelSlotAt(0, step, 3)).toBe(1);
    expect(wheelSlotAt(89, step, 3)).toBe(1);
    expect(wheelSlotAt(90, step, 3)).toBe(2);
    expect(wheelSlotAt(180, step, 3)).toBe(2);
    expect(wheelSlotAt(210, step, 3)).toBe(0);
  });

  it('头像高度：0.6–2.4 米与 0–1 径向滑杆互转', () => {
    expect(HEIGHT_MIN).toBe(0.6);
    expect(HEIGHT_MAX).toBe(2.4);
    expect(heightToUnit(HEIGHT_MIN)).toBe(0);
    expect(heightToUnit(HEIGHT_MAX)).toBe(1);
    expect(heightToUnit(0.1)).toBe(0);
    expect(heightToUnit(9)).toBe(1);
    expect(unitToHeight(0)).toBeCloseTo(0.6, 6);
    expect(unitToHeight(1)).toBeCloseTo(2.4, 6);
    expect(unitToHeight(heightToUnit(1.12))).toBeCloseTo(1.12, 6);
  });
});

describe('功能轮盘：文字 + emoji', () => {
  it('按名字挑脸：耳朵 / 尾巴 / 胸 / 技能', () => {
    expect(menuGlyph(Toggle({ name: 'Ears OFF' }))).toBe('🐰');
    expect(menuGlyph(Toggle({ name: 'Tail OFF' }))).toBe('🐈');
    expect(menuGlyph({ name: 'Breast', type: 'RadialPuppet' })).toBe('🎀');
    expect(menuGlyph({ name: 'Skills', type: 'SubMenu' })).toBe('✨');
  });

  it('命中不了就给类型符号', () => {
    expect(menuGlyph({ name: 'Page 1', type: 'SubMenu' })).toBe('📄');
    expect(menuGlyph({ name: 'Zzz', type: 'SubMenu' })).toBe('▸');
    expect(menuGlyph({ name: 'Zzz', type: 'Button' })).toBe('●');
    expect(menuGlyph({ name: 'Zzz', type: 'RadialPuppet' })).toBe('◐');
  });
});

describe('bundle v9 的 menu 字段', () => {
  it('没有 menu 的 bundle 归一成 null', () => {
    const { menu: _menu, ...rest } = eku as AvatarBundle & { menu: BundleMenu };
    expect(parseBundle({ ...rest, version: 8 }).menu).toBeNull();
  });

  it('menu 结构不对时报错', () => {
    expect(() =>
      parseBundle({ ...eku, menu: { root: 'm0', pages: [] } })
    ).toThrow(/menu/);
    expect(() => parseBundle({ ...eku, menu: { pages: [] } })).toThrow(/menu/);
    expect(() =>
      parseBundle({ ...eku, menu: { root: 'm0', pages: [{ id: 'm0' }] } })
    ).toThrow(/menu/);
  });
});
