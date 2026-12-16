/** 本地骨骼对照。只读取 VRM 的 glTF JSON 块，不加载贴图或启动浏览器。 */
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
} from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Object3D } from 'three';
import { buildNodeIndex, parseBundle } from '../src/lib/unity-animator/bundle';
import { auditAnimator } from '../src/lib/unity-animator/diagnostics/audit';
import {
  poseCapture,
  replayCapture,
  tolerance,
} from '../src/lib/unity-animator/diagnostics/pose';

interface GltfNode {
  name?: string;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}

function readSkeleton(path: string) {
  const fd = openSync(path, 'r');
  try {
    const header = Buffer.alloc(20);
    if (
      readSync(fd, header) !== 20 ||
      header.toString('ascii', 0, 4) !== 'glTF' ||
      header.readUInt32LE(4) !== 2 ||
      header.toString('ascii', 16, 20) !== 'JSON'
    )
      throw new Error('VRM 缺少 glTF 2.0 JSON 块');
    const length = header.readUInt32LE(12);
    if (length > header.readUInt32LE(8) - 20 || length > 64 * 1024 * 1024)
      throw new Error('VRM JSON 长度异常');
    const bytes = Buffer.alloc(length);
    if (readSync(fd, bytes) !== length) throw new Error('VRM JSON 不完整');
    const gltf = JSON.parse(bytes.toString('utf8')) as {
      scene?: number;
      scenes: { nodes: number[] }[];
      nodes: GltfNode[];
    };
    return () => {
      function build(id: number): Object3D {
        const data = gltf.nodes[id];
        const node = new Object3D();
        node.name = data.name ?? '';
        if (data.matrix)
          node.matrix
            .fromArray(data.matrix)
            .decompose(node.position, node.quaternion, node.scale);
        if (data.translation) node.position.fromArray(data.translation);
        if (data.rotation) node.quaternion.fromArray(data.rotation);
        if (data.scale) node.scale.fromArray(data.scale);
        for (const child of data.children ?? []) node.add(build(child));
        return node;
      }
      const root = new Object3D();
      for (const id of gltf.scenes[gltf.scene ?? 0].nodes) root.add(build(id));
      return buildNodeIndex(root);
    };
  } finally {
    closeSync(fd);
  }
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    json: { type: 'boolean' },
    strict: { type: 'boolean' },
    reference: { type: 'string' },
  },
});
const root = join('public', 'avatar');
const available = readdirSync(root).filter((id) =>
  existsSync(join(root, id, 'bundle.json'))
);
const ids = positionals.length ? positionals : available;
if (!ids.length || (values.reference && ids.length !== 1))
  throw new Error(
    '指定 --reference 时需要一个模型目录名；可用模型 ' + available.join(', ')
  );

function diagnose(id: string) {
  if (!available.includes(id)) throw new Error('未知模型 ' + id);
  const dir = join(root, id);
  const bundle = parseBundle(
    JSON.parse(readFileSync(join(dir, 'bundle.json'), 'utf8'))
  );
  const fresh = readSkeleton(join(dir, id + '.vrm'));
  const audit = auditAnimator(bundle, fresh());
  const file =
    values.reference ?? join('.fixtures', 'avatar', id + '.poses.json');
  if (!existsSync(file)) {
    if (values.reference) throw new Error('指定的基准文件不存在 ' + file);
    return { id, audit, reference: null, runs: [] };
  }
  const capture = poseCapture.parse(
    JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  );
  const runs = replayCapture(bundle, capture, fresh);
  const missingRuns = bundle.playables
    .filter((p) => p.id === 'base' || p.id === 'gesture')
    .map((p) => p.id)
    .filter((id) => !runs.some((run) => run.playable === id));
  return {
    id,
    audit,
    reference: { file, unity: capture.unity, fps: capture.fps, missingRuns },
    runs,
  };
}

const reports = ids.map((id) => {
  try {
    return diagnose(id);
  } catch (error) {
    process.exitCode = 1;
    return {
      id,
      error: error instanceof Error ? error.message : String(error),
    };
  }
});
for (const report of reports) {
  if ('error' in report) {
    if (!values.json) console.error(report.id, report.error);
    continue;
  }
  const { id, audit: a, reference, runs } = report;
  if (!values.json) {
    console.log(
      '\n' + id,
      'v' + a.version,
      '层',
      a.layers,
      '状态',
      a.states,
      '嵌套树',
      a.nestedCount + '/' + a.treeCount,
      '整圈及多圈退出状态',
      a.loopExit.length,
      '镜像',
      a.mirror.length,
      '倒放',
      a.reverse.length
    );
    console.log(
      '悬空引用',
      a.dangling.length,
      '缺失路径',
      a.missingPaths.length,
      '重复路径',
      a.duplicates.length,
      '未支持曲线',
      a.unsupportedCurves,
      '忽略行为',
      a.ignoredBehaviours
    );
    if (a.timing)
      console.log(
        '秒 / 归一化转移',
        a.timing.seconds + '/' + a.timing.normalized,
        '可中断',
        a.timing.interruptible,
        '子动作镜像',
        a.timing.mirroredChildren
      );
    if (!reference) console.log('缺少 Unity 基准，未对照姿势');
    else if (reference.missingRuns.length)
      console.log('未采集控制器', reference.missingRuns);
  }
  if (
    values.strict &&
    (!reference || reference.missingRuns.length || a.dangling.length)
  )
    process.exitCode = 1;
  for (const run of runs) {
    if (!values.json && run.unknownParams.length)
      console.log('未声明参数', run.unknownParams);
    if (values.strict && run.unknownParams.length) process.exitCode = 1;
    for (const point of run.samples) {
      const skipped =
        point.missingReference.length +
        point.missing.length +
        point.ambiguous.length +
        point.invalid.length;
      if (values.strict && (point.errors.length || skipped))
        process.exitCode = 1;
      if (values.json) continue;
      console.log(
        run.playable,
        point.label,
        '帧',
        point.frame,
        '已对照',
        point.compared,
        '未对照',
        skipped,
        '超差',
        point.errors.length,
        '最大偏差',
        point.maxDegrees.toFixed(3) + '°',
        point.maxMillimeters.toFixed(3) + 'mm'
      );
      for (const e of point.errors.slice(0, 3))
        console.log(
          '  ',
          e.path,
          e.degrees.toFixed(3) + '°',
          e.millimeters.toFixed(3) + 'mm'
        );
    }
  }
}
if (values.json) console.log(JSON.stringify({ tolerance, reports }, null, 2));
