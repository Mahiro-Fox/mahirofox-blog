import type { Object3D } from 'three';
import type { Binder } from '../binder';
import type { NodeIndex } from '../bundle';
import type { SlotIssue } from '../material-slots';
import { avatarParams } from '../params';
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
  | 'interactionMissing'
  | 'interactionAmbiguous'
  | 'interactionParam'
  | 'interactionUnsupported'
  | 'interactionChain'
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
  binder: Pick<Binder, 'hasTarget' | 'materialIssue'>,
  springs?: ReadonlyMap<Object3D, { child: Object3D | null }>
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
  if (bundle.interactions) {
    const params = new Set(avatarParams(bundle).map((p) => p.name));
    function interactionNode(path: string, target: string) {
      referenced.add(path);
      if (duplicates.has(path))
        issues.push({ kind: 'interactionAmbiguous', path, target });
      else if (!index.nodes.has(path))
        issues.push({ kind: 'interactionMissing', path, target });
      else return index.nodes.get(path);
    }
    for (const [i, c] of bundle.interactions.contacts.entries()) {
      const name = `Contact[${i}] / ${c.parameter || '∅'}`;
      interactionNode(c.path, name);
      if (c.root !== c.path) interactionNode(c.root, name + ' / root');
      if (!c.parameter || !params.has(c.parameter))
        issues.push({ kind: 'interactionParam', path: c.path, target: name });
      if (c.useFaceProximity)
        issues.push({
          kind: 'interactionUnsupported',
          path: c.path,
          target: name + ' / useFaceProximity',
        });
      if (c.receiverType === 'OnEnter' && c.minVelocity > 0)
        issues.push({
          kind: 'interactionUnsupported',
          path: c.path,
          target: name + ' / minVelocity',
        });
      if (c.shapeType === 'Box' ? c.size.some((n) => !n) : !c.radius)
        issues.push({
          kind: 'interactionUnsupported',
          path: c.path,
          target: name + ' / ' + c.shapeType,
        });
    }
    for (const [i, p] of bundle.interactions.physBones.entries()) {
      const name = `PhysBone[${i}]`;
      interactionNode(p.path, name);
      if (p.root !== p.path) interactionNode(p.root, name + ' / root');
      if (p.enabled && p.active && !p.chains.length)
        issues.push({ kind: 'interactionChain', path: p.root, target: name });
      if (p.multiChildType === 'Average')
        issues.push({
          kind: 'interactionUnsupported',
          path: p.root,
          target: name + ' / multiChildType: Average',
        });
      if (
        p.parameter &&
        !['_IsGrabbed', '_Angle', '_Stretch', '_Squish'].some((s) =>
          params.has(p.parameter + s)
        )
      )
        issues.push({
          kind: 'interactionParam',
          path: p.path,
          target: name + ' / ' + p.parameter,
        });
      for (const chain of p.chains) {
        const label = name + ' / spring[' + chain.spring + ']';
        const nodes = chain.joints.map((j) => interactionNode(j.path, label));
        for (let j = 0; j < nodes.length - 1; j++) {
          const bone = nodes[j],
            tip = nodes[j + 1];
          if (
            bone &&
            tip &&
            (tip.parent !== bone ||
              (springs && springs.get(bone)?.child !== tip))
          )
            issues.push({
              kind: 'interactionChain',
              path: chain.joints[j].path,
              target: label + ' → ' + tip.name,
            });
        }
      }
    }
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
