/** 转移判定只读参数，整条路径成功后由层运行时统一提交。 */
import { reachedExit, type StateClock } from './state-clock';
import type { LayerHost } from './state-machine';
import type {
  BundleLayer,
  BundleMachine,
  BundleTransition,
  TransitionCondition,
} from './types';

function testCondition(
  condition: TransitionCondition,
  host: LayerHost
): boolean {
  const value = host.getParam(condition.param);
  switch (condition.mode) {
    case 'if':
      return value !== 0;
    case 'ifNot':
      return value === 0;
    case 'greater':
      return value > condition.threshold;
    case 'less':
      return value < condition.threshold;
    case 'equals':
      return Math.round(value) === Math.round(condition.threshold);
    case 'notEqual':
      return Math.round(value) !== Math.round(condition.threshold);
    default:
      // 导出器见过 m_ConditionMode: 7 这类未知枚举，按「不满足」处理而不是猜
      return false;
  }
}

function conditionsMet(transition: BundleTransition, host: LayerHost): boolean {
  for (const condition of transition.conditions) {
    if (!testCondition(condition, host)) return false;
  }
  return true;
}

interface Route {
  target: string;
  path: BundleTransition[];
}

export interface Move extends Route {
  fromId: string;
  fromClock: StateClock;
  transition: BundleTransition;
}

interface Group {
  id: string;
  clock: StateClock;
  edges: BundleTransition[];
  any: boolean;
}

export function createTransitionRouter(layer: BundleLayer) {
  const machines: Record<string, BundleMachine> = layer.machines ?? {};
  const ancestors = new Map<string, BundleMachine[]>();
  function chain(id: string) {
    const cached = ancestors.get(id);
    if (cached) return cached;
    const result: BundleMachine[] = [];
    let machine: BundleMachine | undefined = machines[id];
    while (machine && !result.includes(machine)) {
      result.push(machine);
      machine = machine.parent ? machines[machine.parent] : undefined;
    }
    ancestors.set(id, result);
    return result;
  }

  function direct(target: string): Route | null {
    return layer.states[target] ? { target, path: [] } : null;
  }

  function follow(
    edge: BundleTransition,
    host: LayerHost,
    visiting: Set<string>
  ): Route | null {
    const route =
      edge.toMachine && machines[edge.toMachine]
        ? enter(edge.toMachine, host, visiting)
        : direct(edge.to);
    route?.path.push(edge);
    return route;
  }

  function enter(
    id: string,
    host: LayerHost,
    visiting: Set<string>
  ): Route | null {
    const machine = machines[id];
    if (!machine || visiting.has(id)) return null;
    visiting.add(id);
    for (const entry of machine.entries) {
      if (!conditionsMet(entry, host)) continue;
      const route = follow(entry, host, visiting);
      if (route) return route;
    }
    visiting.delete(id);
    return direct(machine.default ?? '');
  }

  function exit(id: string, host: LayerHost): Route | null {
    const path: BundleTransition[] = [];
    let owner = id;
    for (const machine of chain(id)) {
      // 手势层没有机器出口时需要重新分流。显式 exit-up 则先查父机器出口。
      if (!machine.exits.length) {
        const route = enter(
          machine.parent && machines[machine.parent] ? machine.parent : owner,
          host,
          new Set()
        );
        route?.path.push(...path);
        return route;
      }
      const edge = machine.exits.find((item) => conditionsMet(item, host));
      if (!edge) return null;
      if (edge.toMachine || edge.to) {
        const route = follow(edge, host, new Set());
        route?.path.push(...path);
        return route;
      }
      if (!edge.exit || !machine.parent) return null;
      path.push(edge);
      owner = machine.parent;
    }
    return null;
  }

  // 仅在切换时构造队列。Any State 始终排在普通边前，共同祖先只检查一次。
  function queue(id: string, clock: StateClock, active?: Move) {
    const groups: Group[] = [];
    const seen = new Set<BundleMachine>();
    function any(stateId: string, time: StateClock) {
      for (const machine of chain(
        layer.states[stateId]?.machine ?? layer.root ?? ''
      )) {
        if (!machine.anyState.length || seen.has(machine)) continue;
        seen.add(machine);
        groups.push({
          id: stateId,
          clock: time,
          edges: machine.anyState,
          any: true,
        });
      }
    }
    function states(stateId: string, time: StateClock) {
      groups.push({
        id: stateId,
        clock: time,
        edges: layer.states[stateId]?.transitions ?? [],
        any: false,
      });
    }
    any(id, clock);
    if (!active) states(id, clock);
    else {
      const { fromId, fromClock, transition } = active;
      any(fromId, fromClock);
      switch (transition.interruptionSource) {
        case 'Source':
          states(fromId, fromClock);
          break;
        case 'Destination':
          states(id, clock);
          break;
        case 'SourceThenDestination':
          states(fromId, fromClock);
          states(id, clock);
          break;
        case 'DestinationThenSource':
          states(id, clock);
          states(fromId, fromClock);
          break;
      }
    }
    // 有序中断只允许排在当前边之前的候选。普通边不能打断自身。
    if (active) {
      for (const [index, group] of groups.entries()) {
        const pos = group.edges.indexOf(active.transition);
        if (pos < 0) continue;
        if (active.transition.orderedInterruption) {
          group.edges = group.edges.slice(0, pos);
          groups.length = index + 1;
          break;
        }
        if (!group.any)
          group.edges = group.edges.filter(
            (edge) => edge !== active.transition
          );
      }
    }
    return { groups, id };
  }

  function pick(
    { groups, id }: ReturnType<typeof queue>,
    host: LayerHost,
    ignoreTime = false
  ): Move | null {
    for (const group of groups) {
      const { clock, edges } = group;
      for (const edge of edges) {
        if (
          !ignoreTime &&
          edge.hasExitTime &&
          !reachedExit(clock, edge.exitTime)
        )
          continue;
        if (!conditionsMet(edge, host)) continue;
        const route = edge.exit
          ? exit(layer.states[group.id].machine ?? layer.root ?? '', host)
          : follow(edge, host, new Set());
        if (!route) continue;
        if (
          !edge.exit &&
          !edge.canTransitionToSelf &&
          (route.target === id || route.target === group.id)
        )
          continue;
        if (edge.exit) route.path.push(edge);
        return {
          ...route,
          transition: edge,
          fromId: group.id,
          fromClock: clock,
        };
      }
    }
    return null;
  }

  return {
    queue,
    pick,
    initial: (host: LayerHost) =>
      enter(layer.root ?? '', host, new Set()) ?? direct(layer.entry),
  };
}
