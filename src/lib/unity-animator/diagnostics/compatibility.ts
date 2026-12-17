import type { Binder } from '../binder';
import type { NodeIndex } from '../bundle';
import type { SlotIssue } from '../material-slots';
import type { AvatarBundle, Motion } from '../types';

export type IssueKind =
  | SlotIssue
  | 'menuParam'
  | 'menuPage'
  | 'missing'
  | 'ambiguous'
  | 'morph'
  | 'mat'
  | 'renderer'
  | 'unsupported'
  | 'objectReference'
  | 'clip';
export interface CompatibilityIssue {
  kind: IssueKind;
  path: string;
  target: string;
  clip?: string;
  sources?: string[];
}

/** 静态遍历原始绑定，包含未进入的状态。每个片段只检查一次，保留全部引用来源。 */
export function auditCompatibility(
  bundle: AvatarBundle,
  index: NodeIndex,
  binder: Pick<Binder, 'hasTarget' | 'materialIssue'>
) {
  const issues: CompatibilityIssue[] = [];
  const owners = new Map<string, Set<string>>();
  function visit(motion: Motion | null, source: string) {
    if (!motion) return;
    if (motion.kind === 'tree') {
      for (const child of motion.children) visit(child.motion, source);
      return;
    }
    const set = owners.get(motion.clip) ?? new Set<string>();
    owners.set(motion.clip, set);
    set.add(source);
  }
  for (const p of bundle.playables)
    for (const layer of p.layers)
      for (const [id, state] of Object.entries(layer.states))
        visit(
          state.motion,
          `${p.id} / ${layer.controller ?? p.name} / [${layer.index}] ${layer.name} / ${id}`
        );
  for (const [key, set] of owners)
    if (!Object.hasOwn(bundle.clips, key))
      issues.push({
        kind: 'clip',
        clip: key,
        path: '',
        target: key,
        sources: [...set],
      });
  const menu = bundle.menu;
  if (menu) {
    const params = new Set(
      [...bundle.params, ...(menu.params ?? [])].map((p) => p.name)
    );
    const pages = new Set(menu.pages.map((p) => p.id));
    if (!pages.has(menu.root))
      issues.push({ kind: 'menuPage', path: 'menu.root', target: menu.root });
    for (const page of menu.pages)
      for (const [i, c] of page.controls.entries()) {
        const path = page.id + ' / ' + page.name + ' / [' + i + '] ' + c.name;
        if (c.type === 'SubMenu' && (!c.page || !pages.has(c.page)))
          issues.push({ kind: 'menuPage', path, target: c.page ?? '∅' });
        const axes = c.type.endsWith('Puppet') ? (c.subParams ?? []) : [];
        if (
          ((c.type === 'Toggle' || c.type === 'Button') && !c.param) ||
          (c.type.endsWith('Puppet') && !axes.some(Boolean))
        )
          issues.push({ kind: 'menuParam', path, target: '∅' });
        for (const name of new Set([c.param, ...axes]))
          if (name && !params.has(name))
            issues.push({ kind: 'menuParam', path, target: name });
      }
  }
  const duplicates = new Set(index.duplicates);
  const referenced = new Set<string>();
  const checked = new Map<string, boolean>();
  function check(
    path: string,
    ch: string,
    name = '',
    clip?: string,
    sources?: string[]
  ) {
    if (ch === 'param') return;
    referenced.add(path);
    const target = name ? ch + ' / ' + name : ch;
    let kind: IssueKind | undefined;
    if (!index.nodes.has(path)) kind = 'missing';
    else if (duplicates.has(path)) kind = 'ambiguous';
    else if (ch === 'morph' || ch === 'mat' || ch === 'renderer') {
      const key = JSON.stringify([path, ch, name]);
      if (!checked.has(key)) checked.set(key, binder.hasTarget(path, ch, name));
      if (!checked.get(key)) kind = ch;
    }
    if (kind) issues.push({ kind, path, target, clip, sources });
  }
  function checkSlot(
    path: string,
    target: string,
    id: number,
    clip?: string,
    sources?: string[]
  ) {
    if (!index.nodes.has(path) || duplicates.has(path)) {
      check(path, 'materialSlot', target, clip, sources);
      return;
    }
    const kind = binder.materialIssue(path, target, id);
    if (kind)
      issues.push({
        kind,
        path,
        target: `[${target}] → #${id} ${bundle.materials?.[id] ?? '∅'}`,
        clip,
        sources,
      });
  }
  for (const [key, clip] of Object.entries(bundle.clips)) {
    const sources = [...(owners.get(key) ?? [])];
    for (const c of clip.curves) {
      if (c.ch === 'materialSlot') {
        for (const id of new Set(c.v))
          checkSlot(c.path, c.target!, id, key, sources);
      } else check(c.path, c.ch, c.target, key, sources);
    }
    for (const c of clip.unsupported ?? []) {
      if (!index.nodes.has(c.path) || duplicates.has(c.path))
        check(c.path, c.component, c.property, key, sources);
      issues.push({
        kind: c.objectReference ? 'objectReference' : 'unsupported',
        path: c.path,
        target: c.component + ' / ' + c.property,
        clip: key,
        sources,
      });
    }
  }
  for (const path of Object.keys(bundle.defaults.active)) check(path, 'active');
  for (const [path, ids] of Object.entries(bundle.defaults.materialSlots ?? {}))
    ids.forEach((id, slot) => checkSlot(path, String(slot), id));
  for (const path of Object.keys(bundle.defaults.renderer ?? {}))
    check(path, 'renderer');
  for (const [path, shapes] of Object.entries(bundle.defaults.morph ?? {})) {
    if (!index.nodes.has(path) || duplicates.has(path)) check(path, 'morph');
    else for (const name of Object.keys(shapes)) check(path, 'morph', name);
  }
  for (const [name, path] of Object.entries(bundle.avatar.humanoid ?? {}))
    check(path, 'humanoid', name);
  for (const c of bundle.constraints ?? []) {
    check(c.target, c.kind);
    for (const s of c.sources) check(s.path, c.kind, c.target);
  }
  for (const path of duplicates)
    if (!referenced.has(path))
      issues.push({ kind: 'ambiguous', path, target: 'VRM' });
  return {
    avatar: bundle.avatar.name,
    version: bundle.version,
    build: bundle.build,
    stats: bundle.stats,
    issues,
  };
}

export type CompatibilityReport = ReturnType<typeof auditCompatibility>;
