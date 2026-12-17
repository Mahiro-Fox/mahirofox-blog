import {
  MeshBasicMaterial,
  type Material,
  type Mesh,
  type Object3D,
} from 'three';
import type { BindingTable } from './bindings';

export type SlotIssue = 'slotMissing' | 'resourceMissing' | 'resourceAmbiguous';
export type MaterialResources = {
  names: string[];
  defaults: Record<string, number[]>;
  extra?: Material[];
};

export function materialName(name: string) {
  return name.replace(/\s*\((?:Instance|Clone)\)$/, '');
}

type Slot = {
  rest: number;
  issue: (id: number) => SlotIssue | undefined;
  apply: (id: number) => boolean;
  restore: () => void;
};

/** glTF 将 Unity 的一个 Renderer 拆为多个 primitive，也可能由单个多材质 Mesh 表示。
 * 先登记整棵树的原始材质，再写构建后默认值，避免先处理的替换污染后续资源解析。 */
export function createMaterialSlots(
  root: Object3D,
  table: BindingTable,
  resources: MaterialResources,
  resolve: (path: string) => Object3D | null,
  meshesUnder: (object: Object3D) => Mesh[],
  materialsOf: (object: Object3D) => Material[]
) {
  const { defaults } = resources;
  const names = resources.names.map(materialName);
  const catalog = new Map<string, Material | null>();
  function register(material: Material) {
    const name = materialName(material.name);
    if (!name) return;
    const prior = catalog.get(name);
    catalog.set(
      name,
      prior === undefined || prior === material ? material : null
    );
  }
  root.traverse((child) => {
    const mesh = child as Mesh;
    if (!mesh.isMesh) return;
    if (Array.isArray(mesh.material)) mesh.material.forEach(register);
    else register(mesh.material);
  });
  resources.extra?.forEach(register);
  const ids = new Set<string>();
  const duplicates = new Set<string>();
  const assets = names.map((key) => {
    if (ids.has(key)) duplicates.add(key);
    ids.add(key);
    return catalog.get(key);
  });
  const properties = new Set(
    table.refs.filter((r) => r.ch === 'mat').map((r) => r.path)
  );
  const animated = new Set(
    table.refs.filter((r) => r.ch === 'materialSlot').map((r) => r.path)
  );
  const slots = new Map<string, Slot[]>();
  const owned = new Set<Material>();
  let empty: Material | undefined;
  function hidden() {
    if (!empty) {
      empty = new MeshBasicMaterial({ visible: false });
      owned.add(empty);
    }
    return empty;
  }
  for (const [path, rest] of Object.entries(defaults)) {
    const object = resolve(path);
    if (!object || !rest.length) continue;
    const list = materialsOf(object);
    // 槽位不齐可能是合并网格或裁剪，不能按偏移猜测剩余槽位。
    if (list.length !== rest.length) continue;
    const row: Slot[] = [];
    slots.set(path, row);
    for (const mesh of meshesUnder(object)) {
      const count = Array.isArray(mesh.material) ? mesh.material.length : 1;
      for (let sub = 0; sub < count; sub++) {
        const index = row.length;
        const original = list[index];
        const originalName = materialName(original.name);
        const base = rest[index];
        const local = new Map<number, Material>();
        function issue(id: number): SlotIssue | undefined {
          if (id === -1) return;
          const name = names[id];
          if (id === base && name && name === originalName) return;
          if (duplicates.has(name) || assets[id] === null)
            return 'resourceAmbiguous';
          if (!assets[id]) return 'resourceMissing';
        }
        function select(id: number) {
          if (id === -1) return hidden();
          if (id === base && names[id] === originalName) return original;
          return assets[id] ?? original;
        }
        function write(material: Material) {
          if (list[index] === material) return;
          if (Array.isArray(mesh.material)) mesh.material[sub] = material;
          else mesh.material = material;
          list[index] = material;
        }
        function apply(id: number) {
          const failure = issue(id);
          if (failure) id = base;
          let material = local.get(id);
          if (!material) {
            material = issue(id) ? original : select(id);
            // 动画属性只写当前槽的副本，不能污染提供替换资源的其它网格。
            if (
              id !== -1 &&
              properties.has(path) &&
              (animated.has(path) || material !== original)
            ) {
              material = material.clone();
              owned.add(material);
            }
            local.set(id, material);
          }
          write(material);
          return !failure;
        }
        row.push({ rest: base, issue, apply, restore: () => write(original) });
        apply(base);
      }
    }
  }
  return {
    get: (path: string, target: string) => slots.get(path)?.[Number(target)],
    dispose() {
      for (const row of slots.values()) for (const slot of row) slot.restore();
      for (const material of owned) material.dispose();
    },
  };
}
