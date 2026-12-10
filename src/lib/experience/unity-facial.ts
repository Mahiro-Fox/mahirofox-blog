/**
 * Unity Facial 动画（.anim）解析：把静态的 blendshape 曲线烘焙成表情预设。
 * 供构建脚本与 server action 共用。
 */

/** 表情预设：morph 名 → 0~1 */
export interface ExpressionPreset {
  name: string;
  values: Record<string, number>;
}

export interface UnityCurve {
  name: string;
  /** [时间, 权重]，权重是 Unity 的 0~100 */
  keys: Array<[number, number]>;
}

/** 按 m_FloatCurves 的条目切块，只保留 attribute 为 blendShape.<morph> 的曲线 */
export function parseUnityFacialCurves(text: string): UnityCurve[] {
  // 条目有两种写法：
  // 1.直接 `- serializedVersion: 2`，
  // 2.先 `- curve:` 再嵌套 `serializedVersion: 2`
  const blocks = text
    .replace(/\r/g, '')
    .split(/^ {2}- (?=(?:curve:\n\s+)?serializedVersion: 2)/m)
    .slice(1);

  const curves: UnityCurve[] = [];
  for (const block of blocks) {
    const attribute = block.match(/attribute: blendShape\.([^\n]+)/);
    if (!attribute) continue;

    const keys = [
      ...block.matchAll(/time: ([\d.eE+-]+)\n\s+value: ([\d.eE+-]+)/g),
    ].map((match) => [Number(match[1]), Number(match[2])] as [number, number]);
    if (keys.length === 0) continue;

    curves.push({ name: attribute[1].trim(), keys });
  }
  return curves;
}

/**
 * 取每条曲线第 0 帧的权重并换算成 0~1。
 * `animated` 是第 0 帧之后仍有变化的关键帧曲线数，这类动画只能取到第一帧的姿势。
 */
export function parseFacialAnim(fileName: string, text: string) {
  const curves = parseUnityFacialCurves(text);

  const values: Record<string, number> = {};
  for (const curve of curves) {
    const value = Math.round(curve.keys[0][1]) / 100;
    if (value <= 0.005) continue;
    values[curve.name] = value;
  }

  const preset: ExpressionPreset = {
    name: fileName.replace(/\.anim$/i, ''),
    values,
  };
  const animated = curves.filter((curve) =>
    curve.keys.some(([, value]) => value !== curve.keys[0][1])
  ).length;

  return { preset, animated };
}
