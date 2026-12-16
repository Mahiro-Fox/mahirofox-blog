# 网页端 Unity Animator 运行时：开发方向

分支：`feat/avatar-animator-runtime`
基线：`main` @ `ea9cc98`，配套阅读 [`vrc-avatar-web-architecture.md`](./vrc-avatar-web-architecture.md)（现有 VRMA 路线）。
测试工程：`D:\VRChatProjects\koharu`（Unity 2022.3.22f1，已装 `com.coplaydev.unity-mcp`，服务 `http://127.0.0.1:8000/mcp` 在线）。
测试资产：`public/koharu.vrm`（68 MB，360 节点，17 个 mesh，225 个 morph）。

本文是执行文档：契约、模块边界、算法口径、里程碑验收都写死，实现时不再二次决策。

---

## 1. 目标与验收

在浏览器里跑 Unity Animator 的**五层播放栈**，让 VRChat 头像一个在网页中按原作者的状态机行为动起来：手势压到 idle 上、开关切换换装件、表情和口型互不打架。

**验收（五条，缺一不算过）**

1. 默认站姿与 Unity 里 Play 的 idle 一致（含脚底不悬空、朝向正确）。
2. 8 个手势（`GestureLeft` / `GestureRight` 0–7）左右手都正确。
3. 帽子 / 鞋 / 包三个开关能开能关、互不串味。
4. 表情面板与 `vrc.*` 眨眼口型不打架（不出现双眼叠两套闭眼）。
5. 开关切换时层权重按 `blendDuration` 淡入淡出，无闪跳。

**性能红线**：中端独显 60 fps，集显 ≥ 30 fps，参数变更到画面响应 < 100 ms。不做移动端（沿用现有 `isMobileDevice()` 拦截）。

**不做**：IK Pass、AnimationEvent、Timeline / Playable、VRC contact / receiver、`TrackingControl` / `LocomotionControl` / `TemporaryPoseSpace`、音频播放、抛掷系统、贴图切换曲线。

---

## 2. 为什么不是"给现有 mixer 加个播放器"

现有链路的四个硬缺口，都是 VRMA 路线的结构性限制，不是实现遗漏：

| 缺口                    | 现状                                               | 后果                                                 |
| ----------------------- | -------------------------------------------------- | ---------------------------------------------------- |
| VRMA 只有 humanoid 骨骼 | 头发 / 翅膀 / 尾巴 / 饰品靠 `boneRotations` 手工补 | 249 个 clip 里绝大多数动的是非 humanoid 骨骼，补不完 |
| `.anim` 只取第 0 帧     | `unity-facial.ts` 把整份动画压成一个静态表情       | 眨眼、口型、表情演出全丢                             |
| 换装靠 `parts` 手配节点 | 没有 `m_IsActive` 通道                             | VRChat 的开关体系（62 个参数）完全进不来             |
| 只有一层                | 单 mixer 播一个 clip                               | 手势压不到 idle 上，动作层和表情层无法共存           |

`koharu` 的实测规模（导出器要覆盖的全部对象）：

| 项           | 数值                                                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 播放层控制器 | 5（`khr_Base` / `khr_Additive` / `khr_Gesture` / `khr_Action` / `khr_FX`）                                                                              |
| Animator 层  | 42（FX 35 / Gesture 3 / Additive 2 / Base 1 / Action 1），导出后 39（剔除 3 个无 state 的空层，FX 剩 34）                                               |
| State        | 713（FX 426、Action 146、Gesture 130、Base 9、Additive 2）                                                                                              |
| 子状态机     | 122（FX 82、Gesture 19、Action 20、Base 1）                                                                                                             |
| Transition   | 工程内 1232 条状态转移 + 372 条机器入口 + 110 条机器转移；导出后合计 1667（含 475 条 exit 转移）                                                        |
| BlendTree    | 8 个节点（1D 4 个、FreeformDirectional2D 4 个）                                                                                                         |
| 参数         | 62（Float 11 / Int 10 / Bool 40 / Trigger 1，含 `GestureLeft` / `Voice` / `BIKINI_ENABLE` 等）                                                          |
| Clip         | 217 个 `.anim`（工程内共 249，其余是 VRLabs 工具自带）、18k 条曲线、53 MB YAML                                                                          |
| VRC 行为     | `VRCAvatarParameterDriver` 237、`VRCPlayableLayerControl` 84（改的是**播放层**权重，不是控制器内层索引；40 个在压制/恢复 Action 层）、其余 276 个 no-op |
| 镜像 State   | 14 个（第一版忽略，见 §12）                                                                                                                             |
| 播放层权重   | 5 层全部常开（`base/additive/gesture/fx` 权重 1），`action` 默认 0 由 84 条 `setPlayableWeight` 抬起                                                    |

**结论**：解析必须放在 Unity 侧（C#），浏览器只消费已解析的 JSON。实测理由：`.anim` 里存在 `attribute: 2086281974`（哈希属性名）、`RightHand` / `RootQ`（VRLabs 抛掷系统）、`m_Enabled` 等非标准 binding；`.controller` 里出现 `m_ConditionMode: 7`，枚举名在 YAML 里只剩数字。YAML 解析在这些点上是不可靠的，而 C# 侧 `AnimationUtility.GetCurveBindings` + `AnimatorConditionMode` 枚举名是权威值。

---

## 3. 架构与流水线

```
Unity 工程 (koharu)                         构建期                    浏览器
┌──────────────────────────┐        ┌──────────────────┐      ┌─────────────────────────┐
│ koharu.prefab            │        │ bundle.json      │      │ /experience/model  │
│  ├ khr_Base.controller   │  导出  │  ├ playables[5]  │ 加载 │  ├ UnityAnimator        │
│  ├ khr_Gesture.controller│ ─────► │  ├ clips[217]    │ ───► │  │   ├ 5 层状态机 tick   │
│  ├ khr_Action.controller │  C#    │  ├ params[62]    │      │  │   ├ 权重累加          │
│  ├ khr_FX.controller     │ Editor │  └ defaults      │      │  │   └ binder 写 three   │
│  └ 217 个 .anim          │        └──────────────────┘      │  ├ VRM（three-vrm）      │
└──────────────────────────┘                                  │  │   └ spring bone        │
        │  Mochiya 导出 VRM                                   │  └ 参数面板 / 手势 pad    │
        └──────────────────────────────────────────────────►  └─────────────────────────┘
```

三条边界，实现时不许越过：

1. **导出器只读 Unity，不写 Unity**（除了自己的输出文件）。
2. **运行时只吃 bundle + VRM，不读 Unity 资产、不依赖编辑器**。
3. **页面只调 `UnityAnimator` 门面**，不直接碰层 / 状态机内部结构。

---

## 4. 数据契约：`bundle.json` v10

路径：`public/avatar/<slug>/bundle.json`（本地测试用），线上将来同构。
字段名与 `src/lib/unity-animator/types.ts` 一一对应，改字段必须同步改导出器的序列化代码。

**版本演进**（`BUNDLE_VERSION` 与导出器 `w.Key("version")` 必须同时改）：

| 版本 | 变更                                                                                      | 原因                                                                                                        |
| ---- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| v1   | 首版：参数 / 拍平 state / 列式曲线                                                        | M0                                                                                                          |
| v2   | `mask.bones`（humanoid 展开后的骨骼路径）、`motion.blendType`、`setParams.source/min/max` | 运行时拿不到 body part → 骨骼的映射；BlendTree 只写 `"2d"` 无法区分算法；`copy` 算子缺来源                  |
| v3   | `layer.root` + `layer.machines`、`state.machine`、`transition.exit` / `toMachine`         | 拍平会把 475 条 exit 转移和 372 条机器入口转移全丢掉，Input Converter 这类「机器内循环」直接失效            |
| v4   | `layer.blend`（override / additive）                                                      | 混合模式是**层级**属性：`khr_Additive` 的 Base Layer 是 override，只有 `Idle` 是 additive                   |
| v5   | `avatar.humanoid`（骨骼名 → 路径）                                                        | 要把「人形骨骼」和「道具 / 弹簧骨」分开：FX 层的人形 transform 写入不参与混合（见 6.4）                     |
| v6   | **曲线值改成 VRM / glTF 空间**（导出时换算：位移 x 取反、旋转 y/z 取反）                  | Unity 左手系、glTF 右手系；不换算会让「腿对、手臂折进胸口、翅膀朝上、手指畸形」（见 6.6）                   |
| v7   | `constraints`（VRChat Parent / Position / Rotation / Scale / Aim）                        | 书被「拿在手里」全靠 `Book_center` 上的 `VRCParentConstraint → Hand.R`，AFK 动画从不写它的位移（见 6.7）    |
| v8   | `state.timeParam`（Motion Time）、`lipsync`（口型同步映射）                               | 33 ms 的 morph 剪辑靠滑杆「扫帧」（BreastSize / Thigh）；口型由客户端写 blendshape，不走 Animator（见 6.9） |
| v9   | `menu`（Expressions Menu 页面表：pages / controls / params）                              | 把作者画的功能轮盘搬到网页端（见 §10 M5.3）；纯文字 + emoji，不导出图标                                     |
| v10  | 固定人形烘焙基准，补齐转移单位、目标偏移、中断策略、镜像和子动作参数                      | 保留 Unity 控制器原始配置，供 M6.2 和 M6.3 求值                                                             |

运行时接受 `v6–v10`（`MIN_BUNDLE_VERSION = 6`）：v7 只多一个可选的 `constraints`，缺省补 `[]`；
v8 的 `timeParam` / `lipsync` 缺省分别是 `null` / `{ mode: 'None', visemes: [] }`；
v9 的 `menu` 缺省 `null`（无菜单的 bundle 不显示轮盘入口，退回参数分组面板）。
更老的版本曲线语义没对齐过，仍然拒绝并提示重新导出。资产区会显示「bundle v6，运行时 v10」。

v10 的新增字段见下表。v6–v9 加载时补齐兼容值，原始单位和旧曲线中的烘焙误差只能通过重新导出恢复。

| 位置                                | v10 字段                                                                                                                                               | 旧包处理                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| 状态                                | `cycleOffset`，启用参数驱动时提供 `cycleOffsetParam`、`mirrorParam`                                                                                    | 偏移 0，沿用静态 mirror            |
| 每级树的 child                      | `cycleOffset`、`mirror`，Direct 树另有 `directBlendParameter`                                                                                          | 偏移 0，不镜像，未知权重参数不推测 |
| 状态、Any State、机器入口和出口转移 | `hasFixedDuration` 为 true 时 duration 是秒，否则是源状态时长的比例；`offset` 是目标归一化起点                                                         | 按秒解释，偏移 0                   |
| 同上                                | `interruptionSource` 取 None / Source / Destination / SourceThenDestination / DestinationThenSource，另有 `orderedInterruption`、`canTransitionToSelf` | None、false、false                 |

下例保留 v7 的结构示意，未列出后续版本的新增字段。

```jsonc
{
  "version": 7,
  "avatar": {
    "name": "koharu",
    "vrm": "/avatar/koharu/koharu.vrm",
    "rotationY": 0,
    // 53 根人形骨骼 → 节点路径；FX 层据此跳过人形 transform 写入
    "humanoid": {
      "Hips": "khr_arm/Hips",
      "LeftIndexDistal": "khr_arm/.../IndexDistal.L",
    },
  },

  "params": [
    { "name": "GestureLeft", "type": "int", "default": 0 },
    { "name": "HAT_ENABLE", "type": "bool", "default": 0 },
    { "name": "EV_PLAY_INDICATOR_SOUND", "type": "trigger", "default": 0 },
  ],

  // 运行时只用到 active 一项；骨骼 rest 由 binder 从 VRM 现场抓，不进文件
  "defaults": { "active": { "khr_hat": true } },

  // v7：约束。书被「拿在手里」全靠这条 parent → Hand.R
  "constraints": [
    {
      "target": "khr_book_root/khr_book_arm/Book_center",
      "kind": "parent", // parent / position / rotation / scale / aim
      "active": true,
      "weight": 1, // GlobalWeight
      "affectsPos": [true, true, true],
      "affectsRot": [true, true, true],
      "sources": [
        {
          "path": "khr_arm/Hips/Spine/Chest/Shoulder.R/UpperArm.R/LowerArm.R/Hand.R",
          "weight": 1,
          // 目标在**源物体局部空间**里的位置 / 四元数（已换算到 VRM 坐标系）
          "pos": [-0.109499, 0.141491, 0.010867],
          "rot": [0.902981, 0.380082, 0.019936, 0.199413],
        },
      ],
    },
  ],

  "playables": [
    {
      "id": "fx",
      "name": "FX",
      "weight": 1,
      "blend": "override", // override | additive
      "layers": [
        {
          "index": 20,
          "name": "Hat",
          "weight": 1, // 默认权重；GATE 层是 0，靠 setParams 驱动别的层
          "blend": "override", // override | additive（层级属性，见 v4）
          "mask": {
            // 无 mask 时为 null
            "humanoid": ["Root", "LeftFingers"],
            "bones": ["khr_arm/Hips", "khr_arm/.../Hand.L/IndexProximal.L"],
            "paths": ["", "khr_hat"],
          },
          "entry": "Hat/HAT OFF", // = 根机器的默认 state
          "root": "Hat", // 根机器 id（等于层名）
          "machines": {
            "Hat": {
              "name": "Hat",
              "default": "Hat/HAT OFF",
              "entries": [],
              "anyState": [],
              "exits": [],
            },
            "INPUT CONVERTER L/EMOTE (VIVE)": {
              "name": "EMOTE (VIVE)",
              "parent": "INPUT CONVERTER L",
              "default": "INPUT CONVERTER L/EMOTE (VIVE)/Neutral",
              "entries": [
                // 机器入口转移：进这台机器时按条件挑 state
                {
                  "to": ".../Neutral",
                  "duration": 0,
                  "hasExitTime": false,
                  "exitTime": 0,
                  "conditions": [
                    {
                      "param": "GestureLeft",
                      "mode": "equals",
                      "threshold": 0,
                    },
                  ],
                },
              ],
              "anyState": [],
              "exits": [
                // 从这台机器出发的转移（Unity 存在父机器上）
                {
                  "to": ".../Neutral",
                  "toMachine": "INPUT CONVERTER L/EMOTE (QUEST)",
                  "duration": 0,
                  "hasExitTime": false,
                  "exitTime": 0,
                  "conditions": [
                    {
                      "param": "CN_CONTROLLER_TYPE_QUEST",
                      "mode": "if",
                      "threshold": 0,
                    },
                  ],
                },
              ],
            },
          },
          "states": {
            "Hat/HAT OFF": {
              "name": "HAT OFF",
              "machine": "Hat", // 所属子状态机
              "speed": 1,
              "mirror": false,
              "writeDefaults": false,
              "motion": { "kind": "clip", "clip": "c__khr_hat_off" },
              "behaviours": [
                {
                  "kind": "setParams",
                  "on": "enter",
                  "params": [{ "name": "HAT_ENABLE", "op": "set", "value": 0 }],
                },
              ],
              "transitions": [
                {
                  "to": "Hat/HAT ON",
                  "duration": 0,
                  "hasExitTime": false,
                  "exitTime": 0,
                  "conditions": [
                    { "param": "HAT_ENABLE", "mode": "if", "threshold": 0 },
                  ],
                },
                {
                  "to": "",
                  "exit": true,
                  "duration": 0,
                  "hasExitTime": false,
                  "exitTime": 0,
                  "conditions": [
                    {
                      "param": "GestureLeft",
                      "mode": "notEqual",
                      "threshold": 0,
                    },
                  ],
                },
              ],
            },
          },
        },
      ],
    },
  ],

  "clips": {
    "c__khr_hat_off": {
      "name": "_khr_hat_off",
      "duration": 0.0,
      "loop": false,
      "curves": [
        {
          "path": "khr_hat",
          "ch": "active",
          "mode": "step",
          "t": [0],
          "v": [0],
        },
        {
          "path": "Body",
          "ch": "morph",
          "target": "eye_blink",
          "mode": "linear",
          "t": [0],
          "v": [0],
        },
        {
          "path": "khr_arm/Hips",
          "ch": "rot",
          "mode": "cubic",
          "t": [0, 0.5],
          "v": [0, 0, 0, 1, 0, 0.38, 0, 0.92],
          "i": [0, 0, 0, 0, 0, 0, 0, 0],
          "o": [0, 0, 0, 0, 0, 0, 0, 0],
        },
      ],
    },
  },

  // BlendTree：是 state.motion 的另一种 kind
  "motion": {
    "kind": "tree",
    "blendType": "Simple1D", // Simple1D | SimpleDirectional2D | FreeformDirectional2D | FreeformCartesian2D | Direct
    "param": "BLUSH_TOTAL",
    "children": [
      {
        "threshold": 0,
        "pos": [0, 0],
        "speed": 1,
        "motion": { "kind": "clip", "clip": "c__khr_other_blush_neutral" },
      },
    ],
  },

  "stats": {
    "unsupportedCurves": 453,
    "ignoredBehaviours": 276,
    "mirroredStates": 0,
  },
}
```

**编码约定（列式，便于直接喂 `Float32Array`）**

| 字段            | 语义                                                                                                                                                |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ch`            | `pos`(3) / `rot`(4，四元数) / `scale`(3) / `morph`(1) / `active`(1) / `mat`(1 或 4)                                                                 |
| `mode`          | `step`（`m_IsActive` 专用）/ `linear` / `cubic`（Hermite，切线在 `i` / `o`）                                                                        |
| `t` / `v`       | 扁平数组，`v` 按通道元数展开                                                                                                                        |
| `path`          | Unity 里相对 Animator 根节点名的完整路径，逐段匹配 VRM 节点                                                                                         |
| `target`        | morph 名或材质属性名（`_Color` 等）                                                                                                                 |
| `mask.humanoid` | `AvatarMask` 的 body part 名（调试用）；真正生效的是 `mask.bones`（导出器用 `Animator.GetBoneTransform` 展开）与 `mask.paths`（`GetTransformPath`） |

**几条必须由导出器保证的不变量**（运行时按此假设写，不再防御）

- `transition.to` 一定命中**同层** `states` 的 key；`transition.toMachine` 一定命中 `layer.machines` 的 key。`exit: true` 的转移 `to` 为空串。
- 子状态机**不再拍平**：`state.machine` 指向所属机器，机器自带 `entries` / `anyState` / `exits`。拍平会丢掉 475 条 exit 转移与 372 条入口转移（v2 的真实缺陷）。
- `machine.exits` 是「从这台机器出发」的转移，Unity 存在**父机器**上（`GetStateMachineTransitions`），导出器负责搬到子机器上。
- 条件 `mode` 用枚举名字符串（`if` / `ifNot` / `greater` / `less` / `equals` / `notEqual`），不用数字。
- 材质通道的属性名必须是 Unity 侧的原始属性名（`_Color`），运行时负责映射到 `LilToonMaterial`。
- 所有 `.anim` 的长度取 `AnimationClip.length`，`loop` 取 `AnimationClipSettings.loopTime`。
- `setParams` 的 `copy` 必须带 `source`（SDK 里字段名就叫 `source`，反射 `VRC_AvatarParameterDriver.Parameter` 得到）。

---

## 5. 导出器（Unity Editor C#）

将仓库 tools/unity-avatar-exporter/ 下全部 C# 文件同步到 Unity 工程的同一个 Editor 目录。
更新旧工程时原位覆盖 AvatarExporterProfile.cs，保留原有 .meta 和配置资产引用，避免同时保留旧单文件副本。

- AvatarExporterProfile.cs 和 AvatarExporterProfileEditor.cs 分别定义配置资产和 Inspector。
- Exporter.cs 负责菜单、导出流程与播放层参数。两个 partial 文件 Exporter.Expressions.cs 和
  Exporter.Playables.cs 分别写表情菜单与口型、播放层与动画片段。
- GraphData.cs 定义状态机数据结构，GraphReader.cs 读取控制器。
- ExportContext.cs 管理资源注册与默认值，HumanoidBaker.cs 烘焙人形动画，CurveRec.cs 合并并写出曲线。
- ConstraintReader.cs 读取约束，VrmAxis.cs 转换坐标，JsonWriter.cs 写 JSON。

**用法**（`Tools` 下只剩这一个菜单）：`Tools → Avatar Runtime → Create Exporter Profile`

1. （可选）在 Project 里选中头像 prefab，执行菜单，得到 `AvatarExporter.asset`，建在选中项所在目录。
2. 打开该资产，把 prefab 拖进 Inspector 顶部的虚线框（或点下面 object 字段右侧的圆点选）。
3. 点「导出 bundle」。输出固定落在 **Unity 工程根目录**：`<工程根>/<prefab 名>.bundle.json`，
   Inspector 里直接显示完整路径 + 统计，Console 再打一份。
4. 给网页端用时，把这份 json 拷到 `public/avatar/<名字>/bundle.json`；`avatar.vrm` 按
   `/avatar/<名字>/<名字>.vrm` 的约定自动写入，与拷过去的 VRM 同名即可。

导出流程（不再有「默认 prefab」分支）：

1. 把 prefab 实例化一份隐藏副本（`HideFlags.HideAndDontSave`，结束即销毁）；
2. 按 `baseAnimationLayers` 的 `type` 映射出 5 个 playable（type → 名字由 `AnimLayerType` 枚举名决定，不猜数字）；
3. 遍历 controller：层 → 状态机递归 → state / transition / blendTree / behaviours；
4. 对每个被引用的 `AnimationClip` 走 `ClipBaker`；
5. 输出 json，并在 Console 打印统计（实测 `layers=39 states=713 transitions=1667 clips=216 curves=7374 humanoidClips=113 unsupported=453 ignoredBehaviours=276 size=5.37MB`）。

**ClipBaker 的四条规则**

1. `AnimationUtility.GetCurveBindings(clip)` 拿到的是**逐分量**的 float 曲线（`m_LocalPosition.x`、`m_LocalRotation.x/y/z/w`），必须按 `(path, propertyBase)` 聚合成一条通道；四元数四个分量各自插值再归一化是错的，正确做法是**按关键帧时间轴合并四个分量，逐帧单位化后写入 `v`**。
2. `blendShape.<name>` 的权重是 0–100，除以 100；低于 0.005 的置 0（沿用 `unity-facial.ts` 的口径）。
3. 常量曲线（所有关键帧同值）压成单帧；切线与线性斜率偏差 < 1e-4 的标 `linear`，否则 `cubic` 并写 `i` / `o`。`m_IsActive` 恒为 `step`。
4. 白名单外的 binding（`RightHand`、`RootQ`、`m_Enabled`、哈希属性名）丢弃并累加 `stats.unsupportedCurves`；**不静默**。

**BehaviourReader 白名单**

| 类型                                                             | 处理                                                                                                                                                                                                                    |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VRCAvatarParameterDriver`                                       | 导出为 `setParams`，`on: "enter"`                                                                                                                                                                                       |
| `VRCPlayableLayerControl`                                        | 导出为 `setPlayableWeight`（`playable` / `weight` / `duration`）。**注意**：它改的是整个播放层（`BlendableLayer`：Action=0 / FX=1 / Gesture=2 / Additive=3），不是控制器内的层索引；koharu 里 84 个几乎都在抬 Action 层 |
| `VRCAnimatorLayerControl`                                        | 导出为 `setLayerWeight`（`playable` / `layer` / `weight` / `duration`），本工程 0 个                                                                                                                                    |
| `VRCAnimatorTrackingControl`                                     | `kind: "noop"`，只计数                                                                                                                                                                                                  |
| `VRCAnimatorLocomotionControl` / `VRCAnimatorTemporaryPoseSpace` | 同上                                                                                                                                                                                                                    |
| 其它 / 未知                                                      | 同上 + Console 警告                                                                                                                                                                                                     |

**Unity 侧不做的事**：不导出 prefab 层级快照（节点以 VRM 为准）、不导出骨骼绑定姿势（用 VRM 的 rest）。

---

## 6. 运行时（`src/lib/unity-animator/`）

纯 TS，不依赖 React / three 的渲染状态，只依赖 `THREE.Object3D`、`Mesh`、`LilToonMaterial`。

```
types.ts           // bundle 契约（与导出器 JSON 一一对应）           ✅
bundle.ts          // parse + 版本检查 + 建 node 索引（按路径，注意重名） ✅
curve.ts           // step / linear / cubic 采样                        ✅
bindings.ts        // 曲线 → 绑定槽位（733 个槽位承载 7374 条曲线）      ✅
params.ts          // 参数表、触发器消费语义                           ✅
state-machine.ts   // 单层：子状态机、转移判定、crossfade ✅
state-clock.ts     // 活动状态的累计进度、出口检测、叶子片段采样时间
blend-tree.ts      // 1D 精确 / FreeformDirectional 2D 射线+角度         ✅
mask.ts            // AvatarMask → 绑定槽位过滤器                       ✅
pose-buffer.ts     // 静止值、独占历史、本帧写入和槽位释放               ✅
layer-sampler.ts   // 遮罩、逐片段加法增量、层内混合及中断姿势           ✅
composite.ts       // 多层顺序覆盖和父空间加法旋转                       ✅
accumulator.ts     // 层内权重累加（crossfade / BlendTree 子节点）      ✅
binder.ts          // 路径 → 节点、Unity→three 换算、morph/材质/visible  ✅
animator-core.ts   // 通用控制器回放、权重推进、层调度、姿势提交和快照    ✅
animator.ts        // Avatar Lab 入口，装配 VRChat 播放层与后处理策略     ✅
constraint-graph.ts // 约束读写依赖、强连通分量和执行顺序               ✅
constraints.ts     // 目标局部空间求解、环内迭代和收敛统计              ✅
vrc-behaviours.ts  // 参数驱动、播放层和控制器层权重行为                 ✅
lipsync.ts         // 按模型绑定口型，动画写盘后应用 Viseme              ✅
```

### 6.1 每帧顺序

M6.7 起，`vrm-instance.ts` 驱动每帧更新，`vrm-scheduler.ts` 分阶段调用 three-vrm 的子系统。

1. 更新 Humanoid、视线与 VRM 表情，去掉耳朵和尾巴上一帧的物理偏移。
2. 播放栈处理 Action 门控、权重、各层求值和姿势提交，最后写入口型。
3. 在 `beforeConstraints` 中执行 VRM 节点约束和普通弹簧，再由 Animator 执行 VRC 约束。
4. 耳朵和尾巴以本帧姿势为目标追加物理偏移，最后按材质实例去重更新。

单片段预览在第 2 步直接采样，不运行播放栈、口型和 VRC 约束。两条路径都只推进一次普通弹簧，不再额外调用 `vrm.update()`。

姿势缓冲只提交活动写入、有效历史和一次性释放（见 §6.5）。释放之后由 spring bone 等外部系统接手。

### 6.2 状态机（含子状态机）

- 时钟：每个活动状态独立保存上次判定进度、累计进度和采样相位。普通状态按当前速度和有效时长积分；
  负速入场从末帧向前采样，累计进度仍从 0 增长。运行中改变速度只作用于本帧增量。
  `timeParam` 直接指定 0–1 的位置，值为 1 时可选中末帧。周期偏移只改变采样相位。
- 每层每帧最多提交一次状态切换，机器入口和出口属于同一次切换。常规判定顺序如下。
  1. **本机器及其祖先机器**的 `anyState`（由内到外、按数组顺序，目标为自身时检查 `canTransitionToSelf`）。
     Unity 的 AnyState 对该机器内**所有** state 生效，包含嵌套子机器的 state —— koharu 的手势层就靠
     `Hand L` 根机器上的 AnyState 在 `CN_IS_ACTION_ACTIVE` 为真时把 `Set N` 里的手拽到 `Tracking Lock`。
  2. 当前 state 的 `transitions` 按导出顺序检查，普通边和 Exit 保持相对顺序。
  3. 命中 **exit**（`exit: true`）后按「机器的 `exits` → 目标机器的 `entries`」继续走。
     目标机器入口转移全不满足时用它的 `default`。有机器出口但条件都不成立时，放弃这条候选。
  4. 机器节点上的 **exit-up**（`exits` 里那条 `exit: true`、无目标、无条件的）：**先冒到父机器，看父机器自己的
     `exits` 有没有目标**；一路冒到「压根没有 `exits` 的机器」才重跑它的入口转移。两种收尾各有一个真实用例：
     - 走父机器 exits：koharu 的 emote。`Recovery Tracking` → exit → `Onshot emote group 1` 的 exit-up →
       `Custom Standing Emote` 的 exits → `ACTION/IDLE Stand`（那里把 Action 播放层权重压回 0）。
       如果直接重跑父机器入口，`VRCEmote` 还在 17–24 里，会立刻又挑回 `Prepare standing`，
       **Action 层就永远停在权重 1**，把 base 的移动整层盖掉。
     - 重跑入口转移：Gesture。`Hand L` 根机器没有 `exits`，`Set N` 的 exit-up 冒到它以后按
       `SYNC_EM_HANDSIGN_PATTERN` / `GestureLeft` 重新挑 state；少了这步会永远停在 Neutral。
- 带 `toMachine` 的转移（**包括 state → 机器的普通转移**，不只是机器入口）**必须进入那台机器并跑它的入口转移**，
  不能直接跳到它的默认 state。漏掉这一步有两类后果：
  - `Set N` 里按 `GestureLeft` 挑 state 的那一步丢了（手势停在 Neutral）；
  - **入口 state 上挂着的行为丢了**。koharu 的 AFK 就是这样：`IDLE Stand` 的转移目标是 `Standing AFK` **机器**，
    把 Action 播放层抬到 1 的是机器入口 state `AFK Entering` 上的 `VRCPlayableLayerControl`；
    直接落到默认 state（`Enter Motion`）时权重永远是 0，表现是「AFK 开了、只有脸在动、身体不动」。
    全 bundle 有 109 条这样的转移（AFK / emote / `Jump and Fall` / Input Converter 的 EMOTE 分支）。
- 循环动画的正数 Exit Time 小于 1 时每圈检测一次，达到或超过 1 时按累计进度检测一次。
  比较上次允许检查转移到本帧的区间，覆盖跨帧和淡入期间跨过出口的情况。非循环和参数控制的动画达到阈值后可继续等待条件。
- 转移时长默认按秒。v10 的 `hasFixedDuration=false` 按源状态有效时长换算，目标从 `offset` 指定的归一化位置开始。
  机器路由保留发起转移的时间设置。混合期间两侧各自推进，权重按 `elapsed/duration` 线性交接；时长 0 直接切换。
- 同层保留一个 crossfade。中断时先查 Any State，再按 `interruptionSource` 排入源、目标或两侧的普通边。
  `None` 仅查 Any State。有序中断在当前边处截断队列，无序中断跳过当前普通边。
  参考 [Unity 过渡中断顺序](https://docs.unity3d.com/2022.3/Documentation/Manual/class-Transition.html)。
- 只有整条路径落到有效状态后才统一消费其中的 Trigger，随后执行进入行为。`canProgress` 只探测路径，忽略时间条件。
- 首帧算「进入 layer」：走根机器入口转移，并执行初始 state 的 `setParams`（Unity 同样会跑）。
- **子状态机不能拍平**：v2 的拍平丢掉了 475 条 exit 转移 —— koharu 的 `INPUT CONVERTER L/R` 正是
  「state 的 exit 转移（`GestureLeft != k`）→ 机器转移（按 `CN_CONTROLLER_TYPE_*` 选设备）→ 机器入口转移（按 `GestureLeft == k` 挑 state）」
  这条链，拍平后手势永远翻译不出 `EM_EMOTE_SELECT_L/R`。

### 6.3 BlendTree

- `Simple1D`：按 `threshold` 找相邻两段线性插值，端点外取端值（koharu 的 `BLUSH_TOTAL` / `PALE_TOTAL`）。
- `FreeformDirectional2D`：先把子节点按方向分扇区，同一扇区里按模长做 1D 插值（走/跑同向靠这个区分），
  再按角度在相邻两扇区间插值；存在原点子节点时按 `1 - r/rRef` 向原点过渡（eye control 的 `(0,0)` 就是「看正前方」）。
- `SimpleDirectional2D` 用相邻方向和中心组成的三角形插值，`FreeformCartesian2D` 用各节点连线的投影计算梯度带。
- `Direct` 读取子节点各自的 `directBlendParameter`，权重限制在 0–1；缺少参数名时跳过该分支并记录诊断。
  当前导出协议未保留 Direct 的额外归一化开关，按独立权重处理。
- 嵌套树逐层分配父权重，沿路径累乘速率、合成周期偏移。同一 clip 出现在不同路径时保留各自的采样贡献。
  混合树使用活动叶子 `duration / abs(speed)` 的加权平均作为有效时长，各叶子共享累计相位；
  零速叶子停在自身偏移，静态片段不拉短运动周期。变更混合参数不会用新时长重算已经经过的时间。

### 6.4 五层堆栈、mask 与 FX 的边界

**播放层顺序固定为 Base → Additive → Gesture → Action → FX**（VRChat 文档口径，后面的覆盖前面的），
顺序写在 `PLAYABLE_ORDER` 常量里，不依赖 bundle 的数组顺序。

| 播放层   | 层数 | 初始权重 | 混合         | 说明                                                                            |
| -------- | ---- | -------- | ------------ | ------------------------------------------------------------------------------- |
| base     | 1    | 1        | override     | 移动 / 站立，`Standing` 是 `VelocityX/Z` 的 FreeformDirectional2D               |
| additive | 1    | 1        | **additive** | `vrc_MusclesOnly` mask；`TrackingType=6`（VRChat 桌面）时切空 state，呼吸就没了 |
| gesture  | 2    | 1        | override     | `Hand L` / `Hand R`，各 15 根指骨 mask，65 个 state（Set 1-7 + DEFAULT）        |
| action   | 1    | **0**    | override     | 触发式全身动作，由 `VRCPlayableLayerControl` 抬到 1                             |
| fx       | 34   | 1        | override     | 表情 / 材质 / 道具，每帧全部 tick                                               |

- **每帧全部 tick，与权重无关**。FX 里 8 个权重 0 的层（`DANCE GIMICK`、`INPUT CONVERTER L/R`、
  `FACE EMOTE LOCK/CONTROL/SET CONTROL`）一条曲线都不写，但必须跑状态机——它们靠 `setParams`
  决定别的层走哪条分支。
- 层内合成：crossfade / BlendTree 子节点按单位层权重采样。加法层逐条曲线先减去各自片段的首帧，旋转先求相对四元数。
  `accumulator` 按槽位归一化，覆盖率取 `min(1, Σw)`。显隐和材质统一走覆盖混合。
- 层间合成：**顺序叠加**，`result = lerp(result, layerValue, layerWeight)`，按播放层顺序 + 层 index 从小到大。
  不能一次性加权平均：两层权重都是 1 时平均会各让一半，帽子 / 鞋 / 包这种同目标多层开关会互相吃掉。
  实际混合权重为覆盖率 × 控制器层权重 × 播放层权重。每帧从绑定静止姿势开始，历史保留和释放见 §6.5。
- **additive 层的参考姿势是「该 clip 自己的第 0 帧」，不是骨架 bind pose**（Unity 官方文档：
  `AnimationUtility.SetAdditiveReferencePose` — _By default, an animation clip used in an additive layer
  uses the pose at time 0 as its reference pose_）。
  `value + (clipValue − clipValue(0)) * w`；四元数 `result = slerp(identity, clipQ(t) ∘ clipQ(0)⁻¹, w) ∘ 已有值`
  ——**预乘**（增量作用在父空间），后乘会让误差从 0.09° 涨到 0.86°。
  拿 bind pose 当参考是错的：`_khr_wait_additive` 的手臂比 bind 多转 16.7°，整段加到 base 上，
  网页手臂比 Unity 多转 **53.8°**（就是用户截图里「手臂的角度不同」）。改对之后 51 根人形骨骼对账：
  base 层 0.00°、base+additive 平均 0.97°/最大 1.47°（残差是呼吸相位差，Unity 采的是另一时刻）。
  `active` / `mat` 通道没有增量语义，退回 override。
- **索引 0 的层权重恒为 1**：Unity 里基础层权重不可编辑，控制器资产里存的是 0（VRChat 的
  Base / Action 控制器都是这样），导出时已固化成 1，否则整层一帧都不动。

**FX 层不写人形骨骼**（`buildFxHumanoidFilter`）。这是实测结论，不是口味问题：

- koharu 的 `fx/ACTION` 层恒定按权重 1 写全身（`IDLE Stand` = `c__khr_wait_base`，52 条曲线含手指，
  整层 7561 条人形曲线），`fx/Idle` 的 `Upright Idle` 再补一层 `c__khr_wait_additive`。
- 照文档顺序叠加（FX 最后）实测：`VelocityZ=2` 时 `UpperLeg.L` 一动不动、`GestureLeft=1` 时
  `IndexDistal.L` 不变——**走路和手势被同时压死**；把 FX 播放层权重置 0，两者立刻恢复。
  而 VRChat 里这个头像走路 / 手势都正常，说明 FX 的人形 transform 写入并不参与混合。
- 因此 `avatar.humanoid`（53 根骨骼路径）里的 **transform 通道**在 FX 层一律不采信；
  挂在 `Hand.R` 下的枪、`khr_hat` 这类道具，以及 morph / active / 材质通道照旧生效，
  FX 的本职工作不受影响（实测帽子显隐仍然 false→true→false）。
- 调试台留了 `fxHumanoidWrites` 开关做对照。

`mask` 在采样阶段过滤（`buildMaskFilter` → `Uint8Array`）：

- `mask.bones`（humanoid 部位展开的骨骼路径）与 `mask.paths`（勾选的 transform 路径）都按**精确路径**匹配；
  `PB_wing_head` 下面没勾中的子骨骼不放行——Unity 也不放行。
- `morph` / `mat` 通道不受 mask 影响（见 §12 风险表）。
- koharu 里只有 4 个层带 mask：`additive/Idle`（49 骨骼）、`gesture/Hand L,R`（各 15 指骨）、
  `fx/ACTION`（53 骨骼 + 47 路径，`khr_OnlyWing` 其实勾满了 13 个 humanoid 部位）。
  `ACTION` 的 146 个 state 里只有 9 个碰到被挡路径（书 + `PB_outer` 发束），都是弹簧骨。

**播放层权重（`setPlayableWeight`）**在本里程碑接通：`VRCPlayableLayerControl` 的 84 条行为写的是
「整个播放层」的权重（`Action` 在表情期间压 0、结束放回 1），带 `blendDuration` 时按时间线性淡入。
控制器内层权重（`setLayerWeight`）本工程 0 个，留给 M4。

### 6.5 writeDefaults

koharu / kipfel 的 state 全为 WD OFF，这条路径只在 eku（117 个）/ kaguya（126 个）上生效。
**WD 是「离开状态时写回」语义，不是「当前状态每帧持续写默认值」**：

- 离开 state A 进入 state B（B 的 WD 为 ON）时，把「A 的 motion 写过、B 不写」的槽位写回静止值。
  加法层写回零增量，旋转使用单位四元数。
  `duration > 0` 的过渡里，这份静止值按进度 p 作为贡献加进累加器（A 的动画按 1−p），权重量和恒为 1，
  权重不足/超出都由 `accumulator` 统一归一；淡出收尾（`elapsed >= duration` 的那一帧）再按满权重写回一次，
  避免停在最后一帧的残留值上（eku 的「关 Angry 2 卡在半路」）。
- **不能换成「0 曲线 WD state 持续每帧写回整层槽位并集」**（M5.9 第一版踩过）：eku 的 FX 里
  Left Hand / Right Hand / Facial / Head_Contact_Facial / AFK 共用同一批 345 条脸部 morph 曲线，
  这些层的空 state（`c_Empty`，0 曲线、WD ON）在稳态持续写回会把 Facial 层画好的表情每帧擦成 0，
  表现是「切表情/手势脸完全不动」。只在「离开」这一刻写回，稳态的 0 曲线 state 不产生任何贡献，
  其它层（以及更早层的手势表情）就能照常露出来。
- 首帧进入根机器不触发写回，此时还没有离开任何已经播放过的 state。
- WD OFF 的历史规则是当前运行时的兼容策略。仅当上一帧由单层完整覆盖、本帧无人写入、当前状态未声明该槽位且层仍有权重时，
  才沿用上次的层内绝对值并按当前权重合成。共享槽位、加法增量、淡出尾帧和权重归零的 Direct 树均不沿用历史值。
  没有其它层接手时，失去写入的槽位在有静止值的情况下归还一次，随后交给弹簧等外部系统。
- `tests/unity-animator/layer-stack.test.ts` 用合成 fixture 钉住了：零动画状态 crossfade 回默认并保持、
  跨层共享槽位时上层空 WD state 不清零下层表情、瞬时进入 WD 状态时写回未动画槽位。

### 6.6 绑定与坐标换算

- **按完整路径绑定**，逐段 `children` 查找同名节点。必须如此：`koharu.vrm` 里有 6 组重名节点（`Body`、`PB_outer`、`PB_hair_bang`、`PB_hair_twin`、`PB_wing_head`、`PB_wing_back`），按名字会绑到骨骼而不是网格。重复路径取第一个并记 warning。
- 已实测 4 条典型路径在 VRM 里逐段命中：`khr_arm/Hips/Spine/PB_wing_back/Wing_back.001.R`、`khr_arm/.../Hand.R/koharu_gun/khr_gun`、`khr_hat`、`Body`。
- 坐标：**必须换算**（Unity 左手系 → VRM / glTF 右手系），而且**只在导出器里换一次**：
  位移 `(x, y, z) → (−x, y, z)`，旋转 `(x, y, z, w) → (x, −y, −z, w)`，缩放不动。运行时原样写入。
  M0 曾经的「identity 即正确」是误判：那次只看腿和躯干，而它们的关键旋转基本只绕 X 轴——取反 y/z 后数值几乎不变；
  手臂（绕 Z）和翅膀（绕 Y/Z）一取反才暴露。
  实测对照（Unity `Animator.GetBoneTransform` 的 rest 值 vs `koharu.vrm` 节点值）：

  | 骨骼               | Unity rest (x, y, z, w)                   | VRM 节点 (x, y, z, w)                       |
  | ------------------ | ----------------------------------------- | ------------------------------------------- |
  | `Shoulder.L`       | `0.077515, −0.095380, 0.770174, 0.625880` | `0.077515, 0.095380, −0.770174, 0.625880`   |
  | `UpperArm.L`       | `0.000556, −0.002024, 0.260643, 0.965433` | `0.000556, 0.002024, −0.260643, 0.965433`   |
  | `IndexProximal.L`  | `−0.033751, 0.649451, 0.086387, 0.754726` | `−0.033751, −0.649451, −0.086387, 0.754726` |
  | `Wing_head.001.L`  | `−0.25043, 0.49399, 0.36050, 0.75053`     | `−0.25043, −0.49399, −0.36050, 0.75053`     |
  | `Foot.L`（只绕 X） | `−0.449475, 0, 0, 0.893293`               | `−0.449475, 0, 0, 0.893293`（相同）         |

  位移同理：`UpperLeg.L` 在 Unity 是 `x = −0.052082`，在 VRM 是 `+0.052082`；`Hips` 的 `z` 两边都是 `+0.659`（不翻 Z）。
  漏换算的症状很有辨识度：**腿和脊柱对、手臂折进胸口、头翅朝上、手指畸形**。
  换算落在导出器 `CurveRec.Write` 一处（`VrmSign`），运行时不再有镜像开关；
  换算前后姿势可用世界坐标对账：换算后 `Wing_head.003.end.L` 与 Unity rest 的偏差 ~3 cm（差值是呼吸带来的姿态偏移）。

- **three-vrm 的 humanoid 回写必须关掉**：`vrm.humanoid.autoUpdateHumanBones` 默认 `true`，每帧把内部姿势回写原始骨骼，会把运行时写入整个盖掉（症状是 `applied` 在涨但姿势不动）。Animator 接管骨骼后必须置 `false`，调试页用「VRM humanoid 回写」开关对照两种现场。
- 材质：`LilToonMaterial.setProperty(name, value)`；写入前查 `lilToonProperties` 是否含该键，未命中计入 `stats.unsupportedCurves` 并在调试面板显示。**不要**替换材质对象。
- `active`：只改 `visible`，节点留在场景里（沿用现有 `parts` 的结论）。

### 6.7 约束（Parent / Position / Rotation）

`koharu` 的书 `Book_center` 挂的是 **`VRCParentConstraint` → `Hand.R`**。AFK 的三段动画
（`_khr_afk_in` / `_loop` / `_out`）只写 `khr_book_root` 的 `m_IsActive` 和书页/书臂的局部变换，
**从不写书根的位移**——书能被「拿在手里」完全靠约束在 Unity 的 LateUpdate 里把它搬到手上。
约束不导出，表现就是「AFK 时书留在原点、人在旁边干站着」。

导出（`ConstraintReader`，v7）：对 prefab 里每个 `*Constraint` 组件读
`IsActive` / `GlobalWeight` / `AffectsPosition*` / `AffectsRotation*` / `Sources.sourceN`，
偏移按 `VrmAxis` 换算（和曲线同一套，只换算一次）。

**偏移语义**（对着 koharu 实测，不是猜的）：`ParentPositionOffset` 是目标在**源物体局部空间**里
的位置，`ParentRotationOffset` 是同一空间里的欧拉角（ZXY）。实测 `Hand.R` 空间下
书的位置 `(0.1095, 0.1415, 0.0109)` 与组件里的偏移逐位相同，所以求值是
`world = source.matrixWorld * offset`，再换算回目标父节点的局部空间。

运行时（`constraints.ts`）：

- 时机在**动画写完之后**（相当于 Unity 的 LateUpdate），`animator.update()` 最后一步；
- 多源按 `GlobalWeight × source.weight` 加权，旋转走渐进 slerp（与 Unity 的累加顺序一致）；
- 权重总和 < 1 的缺口留给「**静止姿势**」：Unity 在约束初始化那一刻把目标变换存成
  `PositionAtRest` / `RotationAtRest`，之后一直用这份常量；这里在建约束时抓一次
  （存父节点局部空间，人整体走动/转身时跟着走）。**不能用「本帧动画后的值」代替**——
  裙子 `PB_outer/Outer.*` 是一圈互相约束的骨环（权重各 0.5），拿本帧值补齐会让迭代
  失去不动点，整圈变成旋转泵，几秒钟把裙子撑成一把伞（见 6.7.1）；
- 建图时按位置和旋转区分读写，检查源节点、源祖先与目标父级的依赖。每帧更新求解涉及的骨架路径，
  写入后立即刷新依赖子骨的世界矩阵。无环约束按依赖顺序执行一次，环形组独立迭代（见 M6.6）。
- `affectsPos` / `affectsRot` 关闭的轴保留动画值。旋转根据包内偏移信息选择 YXZ 或旧版 swing-twist
  （见 6.7.2）。`aim` / `scale` 未实现，
  计入 `snapshot().constraints.unsupported`（本工程 2 条 aim 都瞄准自己的子骨，等于空操作）。

**效果**：`Book_center` 到 `Hand.R` 的世界距离恒为 **0.179 m**（= 偏移向量的模，与 Unity 静止时一致），
AFK 里书在手上、`AFK=0` 时随退出动画收起。35 条约束（1 parent + 4 position + 30 rotation），
旧版两趟矩阵更新时每帧约 1.2 ms（443 个节点）。M6.6 尚未重新测量帧耗时。

#### 6.7.1 为什么「静止姿势」必须是常量（裙子炸开的事故）

`PB_outer` 下是 18 根 `Outer.*` 骨（A 单根 + B~H 左右 + I 单根），每根都挂一条
`VRCRotationConstraint`，源是**左右邻居的 `.001` 子骨**各 0.5。`total = 0.5 × (0.5+0.5) = 0.5`，
剩下一半要靠静止姿势补齐：

```
x ← slerp( slerp(邻居L·offset, 邻居R·offset, 0.5), rest, 0.5 )
```

若 `rest` 取「本帧动画后的 x」，邻居的世界旋转又随 x 一起动，环上 offsets 连乘 ≠ 单位阵
（导出/建模本来就有微差），这个迭代**没有不动点**——每帧转一点，整圈变成一个旋转泵。
实测：站立 6 s 内 `OuterA000` 的世界欧拉角 173° → 79° → 141° → −108° → −168°，
位置不动、朝向一直转，裙子被撑成一把伞（截图见 issue）。

`rest` 取常量后是收缩映射，实测 240 帧内收敛（相邻 240 帧残差 0.0000°，相对初始姿势 ≤ 23°），
AFK 里裙子跟着 hips 走（`OuterA000` 世界 y 0.746 → 0.231）。

回归用例：`tests/unity-animator/constraints.test.ts` 的「环形互约束（裙子 Outer.\*）会收敛」。

#### 6.7.2 逐轴掩码（袖口穿模）

koharu 有 8 条部分轴旋转约束，分别驱动两侧的 SleeveLittle（Z）、SleeveThumb（X、Z）以及
LowerTwist 和 UpperTwist（Y，权重 0.5）。旧导出器只读每个源的 ParentRotationOffset，漏掉了
VRCRotationConstraint 组件上的 RotationOffset 和 RotationAtRest。

v9 新增两个可选四元数字段 rotationOffset 和 rotationAtRest，均已转换到 VRM 坐标系。
先把偏移右乘到源旋转上，按权重混合并用静止姿势补足，再转到目标父节点空间。
Unity 外旋 Z → X → Y 对应 three 内旋 YXZ，只替换选中的欧拉角分量。
缺少偏移的旧包沿用 M4.8 的 swing-twist 近似，重新导出即可启用新算法。

koharu 默认站姿在 Unity 播放模式和网页运行时的局部欧拉角（Unity 坐标，单位为度）一致，
SleeveLittle.R 为 (6.92, -80.01, -1.70)，SleeveThumb.R 为 (-11.31, -0.79, 9.12)。
回归见 tests/unity-animator/constraints.test.ts。

---

### 6.8 写冲突仲裁

| 目标          | 优先级                                                                                                      |
| ------------- | ----------------------------------------------------------------------------------------------------------- |
| `vrc.*` morph | 只归 `expressionManager`；Animator 命中 `vrc.*` 直接丢弃                                                    |
| 其它 morph    | Animator 写 → 手动表情面板作为覆盖层最后写（面板选中的 morph 屏蔽 Animator）                                |
| `visible`     | 有 animator 时 `parts` 面板改写 bool 参数，由状态机自己改 `visible`；`parts` 直写只保留给无 bundle 的旧模型 |
| 骨骼 TRS      | Animator 独占；`boneRotations` 旧通道在有 bundle 时禁用                                                     |

---

## 7. 与 three-vrm 的集成

- 加载沿用 `model-canvas.tsx` 的 `loadModel`：`GLTFLoader` + `enableLilToonVRM(VRMLoaderPlugin)` + KTX2 + Meshopt。运行时只多接一个 `VRM` 实例。
- 蒙皮网格 `frustumCulled = false` 照旧。
- 首帧预热照旧（`visible=false` → 每帧 `initTexture` 2 张 → `compileAsync` → 显示）。
- `enableLilToon(gl)` 租约照旧。
- 表情面板：复用 `expression-controls.tsx` 的分组逻辑，但数据源改成 bundle 里的 morph 名表（Animator 会写的 morph 标灰，标"由 Animator 驱动"）。
- `ViewerPart` 在有 bundle 时降级为"参数快捷开关"：`{ id, label, param }`，不再直接改 `visible`。

---

## 8. 本地加载与缓存

页面默认加载 `public/avatar/koharu/`，同时支持拖入 / 选择本地文件。

```
public/avatar/koharu/
├── bundle.json      # 导出器产物（~5 MB，进 .gitignore）
└── koharu.vrm       # 68 MB 测试模型（进 .gitignore，不入库）
```

- **不走 R2 前缀**：lab 里用 `resolveLabUrl(p)` 直接返回站内相对路径，不拼 `NEXT_PUBLIC_UPLOADS_ORIGIN`。现有 `/experience/model` 的拼接逻辑**不动**，避免影响线上。
- **IndexedDB**：只缓存 `bundle.json`（`mahiro:model:bundle:<sha1>`）与最近一次的参数快照；VRM 交给浏览器 HTTP 缓存。68 MB 的 blob 不写 IDB，避免配额波动。
- **本地文件**：`<input type="file" multiple>` 选 `bundle.json` + `.vrm`，用 `URL.createObjectURL` 喂给加载器，`bundle.avatar.vrm` 被替换成 blob URL。文件夹选择（`showDirectoryPicker`）留到第二期。
- 失败提示分三类：bundle 版本不匹配 / VRM 里找不到路径（列出前 10 条）/ WebGL 不可用。

---

## 9. 页面：`/experience/model`

`(bare)` 路由组，客户端壳，无 SSR 取数。

```
src/app/[lang]/(bare)/experience/model/
├── page.tsx                       // 文案注入（DictionaryProvider）+ generateMetadata
├── model.tsx                 // 壳：加载 / 缓存 / 资产 / 错误 / 状态
└── _components/
    ├── lab-canvas.tsx             // Canvas + 运行时装配 + 预热 + 错误边界
    ├── param-panel.tsx            // 参数分组（可折叠）+ 常用开关 / 滑杆
    ├── gesture-pad.tsx            // 左右手 0–7 + Voice 滑杆
    ├── state-inspector.tsx        // 播放层权重 + 每层 state / 进度 / mask / solo
    └── asset-loader.tsx           // 拖拽 / 选择文件 / 恢复默认
```

- **当前进度（M1–M5 完成）**：上表全部落地；`(bare)` 布局已提供 header 字典，页面再包一层
  lab 字典覆盖即可，`useT()` 在客户端组件里通用。
- 左右分栏用 `src/components/shared/split-pane.tsx`（`storageKey: "mahiro:model:split"`），
  `xl` 以上左右、以下上下堆叠；两侧高度固定为 `calc(100dvh-5.5rem)`，各自滚动，不顶动页面。
- 参数面板不认模型私有的名字（见 §10 M5.1）：内置参数按协议固定成组（手势 / 语音口型 /
  运行时），其余按「名字里共享的词元」聚类（同词元 ≥3 个才独立成组），再按类型兜底
  （开关 / 整数 / 滑杆）；组内 bool/trigger 排前面，再 int、float。
  常用区的内容由 `analyzeParamUsage` 从状态机用法推断，用户 `☆` 固定后以用户为准；
  常用区与手势盘占用的参数不在分组里重复出现。规则在 `src/lib/model/{param-roles,param-groups,quick-pins}.ts`，有单测。
- 浮点滑杆按模型合并 1D 阈值、2D 坐标、Motion Time、菜单摇杆与默认值，严格转移条件可向外扩展一个步长。
  无区间线索时默认 0–1。常用区、搜索和分组面板共用范围，不限制动画器内部写入。
- 状态检查器：5 个播放层权重滑杆 + 39 层列表（state、有效权重、crossfade 进度、`M` 标记、
  点层名 solo）+「只看贡献层」。层列表不再套内层滚动，统一由侧栏滚动。
- **调试层默认收起**：画布左上只留 `Alt+D` 按钮；按下后显示帧统计浮层 + 检查器里的
  `missing*` / 约束 / ignored 明细。按钮与快捷键等价。
- 资产：默认 `public/avatar/<slug>/bundle.json`（`?avatar=eku` 换模型，校验 slug 后拼路径）；
  整页接收拖入 / 文件选择（`bundle.json` 必需，`.vrm` 可选，给了就换成 `blob:` URL），
  改完可「恢复默认」。本地文件不写 IndexedDB；缓存按来源 URL 隔离，切模型不会闪回上一份。
- 缓存：`bundle.json` 原文按 sha1 存 IDB（`mahiro:model:bundle:<sha1>` + `latest` 指针），
  启动先吃缓存再 `cache: 'no-cache'` 复验；参数快照 1.2s 防抖落库，sha1 变化自动失效。
- 错误分四类：bundle 版本不符（显示运行时要求，带重试）/ VRM 缺路径（列前 10 条）/
  WebGL 不可用 / VRM 加载失败（Canvas 错误边界 + 重试重建）。移动端直接拦截，不加载 VRM。
- 首帧预热用 `gl.compileAsync(scene, camera)`；three 的 `compile()` 走 `traverseVisible`，
  不能先把场景藏起来再编译。遮罩由壳层负责，`onReady` 后撤掉。
- 所有前台文案走 i18n：`public/language/experience/model/locale.json`（`cn` + `en`）；
  `tests/model/locale.test.ts` 钉住「键集合一致 / 无空文案 / 占位符对齐」。

---

## 10. 里程碑

每个里程碑都必须能独立验收，不许"做到一半一起测"。

### M0 导出器 + 三条断言（先做，失败就改方案）

产出：`tools/unity-avatar-exporter/*`、`public/avatar/koharu/bundle.json`、`tests/unity-animator/bundle.test.ts`。

- 导出器跑通，Console 统计与 §2 的表对得上（层 39 / state 713 / transition 710 / clip 216；空层已剔除，故层数由 42 降为 39）。
- 断言三条：① 路径绑定（4 条典型路径全命中，当前 `missingNode` 仅 2 条）；② 姿态可辨（`proxy_stand_point` 单臂前指、`_khr_afk_loop` 的 Head 世界坐标随时间真实变化）；③ `LilToonMaterial.setProperty('_Color', …)` 能让帽子换色。
- 验收：`pnpm test` 通过；`bundle.json` < 8 MB。

### M1 单层单状态（已完成）

只跑 FX 的 `Hat` 层。**实际做成了接状态机**（比原计划更进一步）：参数面板切 `HAT_ENABLE`，
由 `INIT → HAT ON / HAT OFF` 的真转移驱动，不走「手动指定 state」的捷径。

- 链路：`HAT_ENABLE` 0/1 → `state HAT OFF / HAT ON` → `khr_hat.visible` 翻转。
- 实测（容器 + 无头 Chrome，`m1-on/off` 两次截图逐像素比对）：
  draw calls 45 ↔ 47、三角面 213516 ↔ 217868、`missingNode/missingMorph = 0`，
  差异像素只落在头顶帽子区域（1528 px），身体其他部位零差异。
- 验收：开关来回点三次，状态、可见性、绘制量三者完全回位。**材质颜色（Wing color）留给 M2**——
  它要走 `mat` 通道且有多个材质同时命中，和这次的单曲线开关不是同一类问题。

**M1 踩到的坑（值得记住）**：`accumulator.reset()` 当初只清了权重没清「和」，
导致 `m_IsActive` 写进去的是「帧号」（实测 14、15、16）而不是 0/1——
表现极具欺骗性：状态机状态正确、`applied = 1` 正确，只有帽子不消失。
单测没抓到，是浏览器里把 `binder.applyResolved` 的实参数打出来才定位的；
现在 `tests/unity-animator/accumulator.test.ts` 钉住了「reset 后连续多帧不能带入上一帧的值」。

### M2 状态机 + 参数（已完成）

FX 全 34 层 tick：条件、exit time、crossfade、子状态机、mask、BlendTree。

- 0 权重层也 tick：8 个 0 权重层里 6 个是 GATE，靠 `setParams` 驱动别的层。
- 实测（容器 + 无头 Chrome，`__avatarLab.animator` 直读）：
  - `tick 34 层`、`写 416 槽`、`applied 416`、`missingNode/missingMorph/missingMaterial = 0`、60 fps。
  - 帽子 / 鞋 / 包三个 bool 互不串味：开→`khr_hat`、`khr_shoes`、`khr_bag` 依次可见；`BIKINI_ENABLE` 把鞋切成 `khr_sandal`（`Shoes` 层的互斥转移生效）；关帽子不影响其余三个。
  - `BLUSH_TOTAL` 0 → 0.25 → 0.5 → 1 时 `Body` 材质的 `_Color2nd[3]` 精确等于 0 / 0.25 / 0.5 / 1（BlendTree 1D + `mat` 通道一起验了）。
  - `GestureLeft=3` → 0 权重的 `INPUT CONVERTER L` 走到 `EMOTE (VIVE)/fingerpoint` → `EM_EMOTE_SELECT_L=3`（子状态机 exit 链生效）。
- 单测 63 条（`tests/unity-animator/`），新增 `blend-tree` / `mask` / `layer-stack` 三组。

**M2 踩到的坑**：

1. `VRC_AvatarParameterDriver` 的 copy 来源字段叫 `source`（不是 `sourceParam`），反射到才发现；13 条 copy 之前全被静默丢掉。
2. **子状态机拍平会丢掉 exit 转移**（v2 漏了 475 条 + 372 条机器入口转移）。症状很像「参数没生效」：`GestureLeft` 改了、`EM_EMOTE_SELECT_L` 不动，状态机停在 `Neutral`。
3. `AnimatorStateTransition` 与 `AnimatorTransition` 是兄弟类型，共同基类才是 `AnimatorTransitionBase`——入口转移和状态转移不能只写其中一个签名。
4. 多层不能一次性加权平均。M1 只有一层看不出差别，M2 两层同权时会把帽子/鞋/包的写入各削一半。

### M3 五层堆栈（已完成）

Base / Additive / Gesture / Action / FX 同时求值 + 顺序权重混合；手势盘驱动 `GestureLeft/Right`；
`VRCPlayableLayerControl` 的 84 条 `setPlayableWeight` 接通（带 `blendDuration` 线性淡入）。

- 验收：8 个手势左右手都对；手势层退出后 idle 完整恢复（无残留旋转）。
- 实测（docker + headless Chrome，`/experience/model`）：`tick 39 层`（1+1+2+1+34）、
  `applied` 与 `missing* 0` 一致、60 fps；播放层权重 `base/additive/gesture/fx = 1`、`action = 0`。
  （当时 additive 还停在空 state，写 276 槽；接上呼吸后是 414 槽，见下一节。）
- 手势：左右手各 7 个非中立手势，两两姿态差异 **> 1°**（clash = 0），最大变化落在
  `Index/Ring/Little Intermediate`（47.7°～81°）；state 逐个对得上
  （`Fist / HandOpen / FingerPoint / Victory / RockNRoll / HandGun / ThumbsUp`）。
- 恢复：14 次「切手势 → 回 0」后，32 根手部骨骼的最大夹角 **0.00°**（无残留旋转）。
- 五个坑（都已修，回归用例钉住）：
  1. **机器 exit-up 丢失**：导出器只在 `AnimatorStateTransition` 上读 `isExit`，机器节点的转移是
     `AnimatorTransition`（`isExit` 在基类 `AnimatorTransitionBase` 上），被当成空转移丢掉 → 手势永远停在 Neutral。
  2. **入口转移带 `toMachine` 时要进机器**：直接跳到机器默认 state 会跳过「按 `GestureLeft` 挑 state」那一步。
  3. **FX 层压死全场**：见 6.4。`fx/ACTION` 恒定权重 1 写全身，按文档顺序叠加后走路和手势都不动。
  4. **`Upright=1` / `Grounded=1` 必须补**，否则 base 会 Crouching → Prone。
     当时还顺手把 `TrackingType` 设成 6（VRChat 桌面）去躲「手被 wait 待机压住」，事后证明那症状是
     坐标换算错（见下一节），6 反而把呼吸关掉了。现在用 Unity 的默认值 0。
  5. **关节比较不能比四元数分量**：`q` 与 `-q` 是同一姿态，分量差能到 1.2；用 `2*acos(|dot|)` 判夹角。
     另外要排除 `*_ss` / `Outer*` 这类弹簧骨，否则物理沉降会把判定污染成几十度。

### M3.5 初始状态修正（已完成，bundle v6）

用户对着 Unity 里的站姿提了四条：没有呼吸、头翅/背翅角度不对、书默认应该隐藏、手臂和手都错位。
四条里三条是同一个根因。

1. **坐标换算漏了**（→ 手臂错位、手部畸形、翅膀朝上）。Unity 是左手系，VRM / glTF 是右手系，
   曲线值必须换算：旋转 `(x, −y, −z, w)`、位移 `(−x, y, z)`。M0 曾判定「identity 即正确」，
   是因为只看了腿和躯干——它们的旋转基本只绕 X 轴，取反 y/z 数值几乎不变；手臂绕 Z、翅膀绕 Y/Z，
   一取反就现原形。现在换算只落在导出器 `CurveRec.Write` 一处（v6），运行时不再有镜像开关。
   对账：换算后 `Wing_head.003.end.L` / `Wing_back.009.end.L` 的世界坐标与 Unity rest 差 3–4 cm
   （差值来自呼吸的姿态偏移），换算前是几十度的反向。
2. **站姿是静态帧，没有呼吸**（→ 完全静止）。`_khr_wait_base` 本身就是 0 时长静帧（Unity 里也一样），
   呼吸来自 **additive 播放层的 `_khr_wait_additive`（12 s）**。它被关掉是因为 `TrackingType=6`：
   `koharu` 的 `additive/Idle` 有一条 `TrackingType == 6 → Empty` 的转移（VRChat 桌面模式避开桌面 IK）。
   网页端没有那套 IK，改回 Unity 默认 `TrackingType=0` 后 additive 进 `Upright Idle`，实测
   `applied 276 → 414`，1.2 s 内 154 个节点发生位移（Head/Neck 约 1.5°、翅膀随呼吸轻摆）。
3. **书默认可见**（→ 悬在半空）。`bundle.defaults.active` 里 `khr_book_root = false`，但运行时从没套用过它；
   书只被 AFK 动画开合，其它 state 不动它，于是保持 VRM 里的可见状态。
   新增 `applyActiveDefaults(index, defaults.active)`，在建 binder **之前**套用（binder 要把 visible 的
   现值当静止值），顺带保证 `visible` 的静止基准和 Unity 一致。

- 回归：帽子 / 包 / 鞋 / 比基尼四个开关逐个开再关，`khr_hat` / `khr_bag` / `khr_shoes→khr_sandal` / `khr_bikini`
  依次变化并完整复原，`khr_book_root` 全程 false。
- 手势仍成立：14 次切换后手骨最大残留 **2.58°**（原 0.00° 是「世界冻结」的假象，现在是呼吸造成的漂移）。
- 单测：删掉两条「镜像开关」用例（换算已挪到导出侧）。

**补记（同一轮反馈的第 4 条：手臂角度）**：坐标换算修好后手臂仍和 Unity 差一截，
根因在 additive 的参考姿势——见 §6.4。用 Unity 现场对账钉死了这件事：

- 在 Unity 里用 `manage_editor play` + `AnimatorController.CreateAnimatorControllerAtPath` 临时搭
  「Base(override) + Additive」两层控制器，`Animator.Update()` 推 20 帧后读 `GetBoneTransform` 的
  `localRotation`，得到 Unity 自己的合成结果（`_khr_wait_base` + `_khr_wait_additive`）。
- 一个坑：`AnimatorController.layers` 是**拷贝**，直接写 `layers[1].blendingMode = Additive` 不生效
  （读回来还是 Override，结果看起来「additive 完全覆盖」）。要改 `SerializedObject` 的
  `m_AnimatorLayers[i].m_BlendingMode`，改完读回校验。
- 判别实验：同一 clip 当 Override / Additive 各跑一次，Additive 时 w=1 只让手臂转 1.46°，
  而 clip 相对 bind pose 偏离 16.7° → 参考姿势不是 bind pose。官方文档确认是「clip 第 0 帧」。
- 六种公式的误差（51 根人形骨骼，对 Unity W1）：`base∘(clip·bind⁻¹)` 平均 40.01°、
  `base∘(clip·clip0⁻¹)` 0.86°、**`(clip·clip0⁻¹)∘base` 0.09°（最大 1.01°）**、clip 绝对值 20.87°。
- 网页端逐骨骼对账（容器 + 无头 Chrome）：base 层 0.00°、base+additive 平均 0.97°/最大 1.47°；
  手骨在 additive 开/关之间 **0.00°** 变化（手势层在 additive 之后写手指，Unity 那边没有手势层，
  这一项不可比）。呼吸仍在：1.2 s 内 146 个节点在动，`applied 414`，书 `visible false`。

### M4 VRC 行为（已完成）

597 条行为：`setParams` 237（`set` 333 / `copy` 13 / `add` 9，无 `random`）、
`setPlayableWeight` 84（几乎都在抬/压 Action 播放层，时长 0 / 0.1 / 0.5 / 1 秒）、
`setLayerWeight` 本工程 0 个（接口已补齐，`Animator.setLayerWeight(playable, layerIndex, weight, duration)`，
带淡入与 `index` 定位，写错返回 `false` 并计入 `ignored().setLayerWeight`）。

- **播放层权重淡入**：`setPlayableWeight` 存的是「速率 = (目标 − 当前) / duration」，每帧推进，
  到位后 `rate = 0`。控制器里 `Prepare standing` 是 `Action:1@0.5`、`Recovery standing` 是
  `Action:0@0.5`、`IDLE Stand` 是 `Action:0@0`（瞬时）。实测按帧采样：淡入 0 → 0.58 约 0.27 s
  （≈2 单位/秒，与 duration 0.5 吻合），曲线上**唯一的大跳变全部是落回 0**（0.31 / 0.29 / 0.27），
  来源是 `IDLE Stand` 那条 `duration = 0` 的行为——控制器自己这么写的，不是运行时补的。
- **参数驱动链路**：`EM_EMOTE_SELECT_L = 3` → `INPUT CONVERTER L` → `FACE EMOTE SET CONTROL/EMOTE 10`
  → `SYNC_EM_EMOTE = 10`；改成 7 得 14，回 0 得 0。快照 `params.SYNC_EM_EMOTE` 同一帧可见。
- **修掉一个真 bug（exit-up 冒泡顺序）**：见 §6.2 第 4 条。改之前 emote 播完 Action 层停在
  `Prepare standing`、权重 1，把 base 的移动整层盖掉（走路僵住）；改之后 `VRCEmote` 清 0 →
  权重归 0、状态回到 `IDLE Stand`，接着设 `VelocityZ = 2`，`UpperLeg.L` 四元数变化 **0.1032**
  （修之前是 0）。连续三轮「触发 → 清 0」都稳定回到 `w = 0 / IDLE Stand`。
- **Action 播放层门控（`actionGateParams`）**：控制器里 `Prepare standing` 只有 `VRCEmote == 17..24`
  的出口，emote 播到一半被清 0 会卡在那里、行为已经把权重抬到 1。门控是**双向**的：生效时
  既淡出残留权重（0.5 s），也拒绝 `setPlayableWeight('action', >0)`（计入 `ignored().actionGate`）——
  只做单向淡出会被「重入 Prepare standing 又抬回 1」来回抖。
  生效条件是**两条同时成立**（M4.6 收紧）：① 页面传的所有动作参数都为 0（`['VRCEmote','AFK']`）；
  ② Action 层的状态机 `canProgress()` 为假（出口条件一条都不成立）。只看 ① 会掐掉收尾动画。
- 单测：新增 `tests/unity-animator/vrc-behaviours.test.ts`（10 条：层权重即时/淡入/越界、
  `VRCAnimatorLayerControl` 行为、`copy`/`add`、快照可见性、0.5 s 淡入的三点采样、门控双向两条）+
  状态机补 1 条「exit-up 优先走父机器 exits」。合计 **147 passed / 1 skipped**（`tests/unity-animator` 85 条）。

### M4.5 修掉「AFK 只有脸在动」

现象：勾上 `AFK` 后脸部表情切到 AFK，身体仍是 base 的站姿。

根因两条，都是「参数逻辑」层面的，跟 AFK 本身无关：

1. **state → 机器的转移被当成 state → state**。`IDLE Stand` 的 AFK 转移带 `toMachine: Base Layer/Standing AFK`，
   运行时却直接 `enterState(to)`，落到了导出器顺手填的默认 state（`Enter Motion`），
   跳过机器入口 state `AFK Entering` —— 把 Action 播放层抬到 1 的 `VRCPlayableLayerControl` 就在那上面。
   Action 权重恒为 0，全身 AFK 动画自然一帧都不写。脸能动是因为 FX 的 `FACE EMOTE PLAYER` 走的是
   「state 的 exit 转移 → 根机器重跑入口转移」这条另一条链路，没受影响。
2. **门控只认 `VRCEmote`**。就算权重抬起来了，`VRCEmote == 0` 时门控也会把它拒掉（`ignored().actionGate`）。
   AFK 是另一条链路（`AFK` 参数），所以门控改成参数列表：全为 0 才算「没有动作在播」。

顺带修掉的第三处（同一族问题，参数在嵌套机器里失效）：**AnyState 转移没有继承祖先机器**。
`Hand L/Set N` 里的 state 看不到根机器 `Hand L` 的 AnyState，`CN_IS_ACTION_ACTIVE` /
`CN_HANDSIGN_OVERRIDE_L` / 舞蹈 gimmick 这几条「把手上锁」的参数在子机器里就哑了。

验收（真实 bundle 无头跑，60 Hz）：

| 参数                     | 姿势最大角差        | Action 权重 | 说明                                            |
| ------------------------ | ------------------- | ----------- | ----------------------------------------------- |
| `AFK = 1`                | **93.1°**           | 1.00        | 进 `In AFK` 循环，手势层同时上 `Tracking Lock`  |
| `AFK = 0`（退出）        | 回到 0°             | 0.00        | `Exit Motion` → `IDLE Stand`                    |
| `VRCEmote = 1 / 17 / 33` | 48.8 / 59.5 / 53.2° | 0.5 → 1.0   | emote 链路未受影响                              |
| `Jump`（`Grounded=0`）   | 57.5°               | 0.00        | `Jump and Fall` 机器入口仍然按 `VelocityY` 分流 |
| `GestureLeft/Right`      | —                   | 0.00        | `Fist` / `Victory` 状态正确                     |

`ignored()` 里只剩「重置参数那一刻」的门控计数（正常流程为 0）。
单测补 3 条：`toMachine` 走机器入口、AnyState 继承、AFK 也算「动作在播」（合计 **88 条** `tests/unity-animator`）。

### M4.6 书回到手上 + AFK 退出动画（bundle v7）

两个现象，根因分别是「约束没导出」和「门控收得太早」：

1. **AFK 时书不在手上**：`Book_center` 挂的是 `VRCParentConstraint → Hand.R`，AFK 的三段动画只开
   `khr_book_root` 的显隐、从不写位移，书能到手上全靠约束。v7 导出 35 条约束（1 parent + 4 position
   - 30 rotation），运行时在动画写完之后求值（见 §6.7）。实测 `Book_center` 到 `Hand.R` 的世界距离
     恒为 **0.179 m**（与 Unity 静止时一致），AFK 里书在手上、退出时随动画收起。
     顺带发现的 `missingNode 2` 是 AFK 里两条 `Locator_Book_Root/Locator_Book2` 曲线——那个 locator
     根本不在 VRM 里（是作者工程里的遗留物），不影响画面。
2. **关 AFK 直接跳回 Standing、只有脸在演退出**：门控只看「参数为 0」，AFK 一关就把 Action 层
   权重淡到 0，`Exit Motion`（3.6 s 的 `_khr_afk_out`）在权重 0 上白播。现在要求
   `canProgress()` 也为假才收权：`Exit Motion` 的出口是 `hasExitTime 1 + Dummy ifNot 0`，条件成立
   → 门控放行；emote 中途被清 0 时 `Prepare standing` 的出口全是 `VRCEmote == 1..8`，一条都不成立
   → 照样收权（老 bug 不回退）。
   实测：`AFK=0` 后权重保持 1.00 共 3.5 s，姿势角差 63.5° → 106.7° → 40.8° → 23.4° → 0
   （逐帧在动，说明退出动画真的在播），随后 `IDLE Stand@0.00`。
3. 单测 +6：约束 9 条（`constraints.test.ts`：parent 的 `源矩阵 × 偏移`、跟随、0.5 权重、逐轴、
   position 不动旋转、双源平均、inactive、缺节点只记账、aim 记不支持）、`canProgress` 2 条、
   门控 2 条（收尾放行 / 卡死收权）。合计 **163 passed / 1 skipped**（`tests/unity-animator` 101 条）。

### M4.7 裙子不再炸开（约束静止姿势改成常量）

现象：站立时裙子被撑成一把伞（黑伞状圆盘），AFK 里也有。

根因：`constraints.ts` 把「权重不足 1 时补齐的那一半」用了**本帧动画后的世界变换**。裙骨
`PB_outer/Outer.*` 是 18 根互相约束的骨环（每条 `GlobalWeight 0.5`、源是左右邻居的 `.001` 各 0.5
→ `total 0.5`），拿本帧值补齐等于 `x ← slerp(邻居·offset, x, 0.5)` 自反馈；环上 offsets 连乘
≠ 单位阵，迭代没有不动点 → 每帧转一点，整圈变成旋转泵。实测 `OuterA000` 世界欧拉角
173° → 79° → 141° → −108° → −168°（6 s 内），位置不动、朝向一直转。

修法：静止姿势按 Unity 的 `*AtRest` 语义在**建约束时抓一次**，存父节点局部空间（人整体走动时
跟着走）。改完实测：站立裙骨 0.5 s 内收敛后完全静止（相邻 240 帧残差 0.0000°），AFK 里随 hips
下移（世界 y 0.746 → 0.231），`Book_center`–`Hand.R` 仍是 0.179 m，退出 AFK 回到站姿。

单测 +2：环形互约束收敛（旧实现 240 帧转出 90°+，新实现残差 0、相对初始 ≤ 23°）、
「权重不足 1 补的是建约束时的姿势，不是本帧动画值」。合计 **165 passed / 1 skipped**
（`tests/unity-animator` 103 条）。

### M4.8 袖口不再穿模（逐轴旋转掩码）

现象：袖子出问题，手从袖子里穿出来（袖口整个翻在手背上）。

根因：8 条逐轴旋转约束（`SleeveLittle` / `SleeveThumb` / `LowerTwist` / `UpperTwist`，各 2 侧）的
实现是「把约束解的欧拉分量顶替动画值的对应分量」。这些骨相对手的静止姿势是 80° 的 Y 旋转，
绝对欧拉拼接把袖骨甩出 **133°**，袖口翻过头。

修法：掩码改成作用在「当前动画旋转 → 约束解」的增量上，并且只保留被勾选轴的 twist
（swing-twist），再叠回当前旋转——解与当前一致时恒等，源偏多远都只在勾选轴上轻推。

对账：Unity 里把 `khr_Base` 挂到探针 Animator 上 `Play("Standing")` 拍下动画姿势（裸 Unity
不执行 VRC 约束），`SleeveLittle.L ~ Hand.L` = 81.54°，我们改后 81.58°（改前 139.84°）；
`LowerTwist.L ~ Hand.L` 27.85° vs 26.43°。单测 +3。合计 **168 passed / 1 skipped**。

### M5 交互与打磨（已完成）

参数面板完整分组、状态检查器、IndexedDB、错误提示、i18n、`Alt+D` 调试层、性能预热。

- **参数面板**：71 个参数（43 bool / 11 int / 16 float / 1 trigger）分 7 组，组内开关优先；
  常用 6 个换装开关 + 4 个滑杆置顶，搜索跨组；`GestureLeft/Right`、`Voice` 不重复出现。
- **状态检查器**：5 个播放层权重 + 39 层明细，支持 solo 与「只看贡献层」；
  `Alt+D` 才显示 missing / 约束 / ignored 明细，默认只有帧统计按钮。
- **IndexedDB**：bundle 原文按 sha1 缓存 + `latest` 指针，先读缓存再复验；参数快照防抖落库。
  实测刷新后 `HAT_ENABLE=1` 与 HAT 可见性一起恢复。
- **资产**：拖入 / 选择 `bundle.json`（+ `.vrm`）可整份替换（blob URL），可恢复默认；
  载入后 Canvas 重建、39 层继续 tick。
- **错误**：版本不符、缺路径（列前 10）、WebGL 不可用、VRM 加载失败（重试）、移动端拦截。
- **i18n**：`locale.json` cn/en 同键，`page.tsx` 注入 `DictionaryProvider`，`generateMetadata`
  同步标题；`/cn/...` 与 `/en/...` 都实测切换。
- **预热**：`compileAsync` 后再撤加载遮罩（不能靠隐藏场景，`compile()` 走 `traverseVisible`）。
- 实测（容器 + headless Chrome 1440×900）：`tick 39 层`、`写 414 槽`、`applied 414`、
  约束 `35/35` 两趟、`missingNode/morph/material = 0`；`animator.update()` **0.66 ms/帧**。
  headless 是软件光栅（Microsoft Basic Render Driver），934×382 约 49 fps、1440×900 约 28 fps，
  是光栅瓶颈而非运行时 CPU；性能红线以真机 GPU 为准。
- 回归：HAT 只动 `khr_hat`；`GestureLeft=3` → `EM_EMOTE_SELECT_L=3`、gesture 层 `FingerPoint`；
  `BIKINI_ENABLE` 只换衣服、`SHOES_ENABLE` 才切 `khr_sandal`、BAG 独立；AFK → Action 权重 1、
  `Book_center`–`Hand.R` 0.179 m，退出后回 `IDLE Stand` 权重 0。
- 单测：`tests/model` 9 条（分组边界、文案键/占位符对齐）；全量 **177 passed / 1 skipped**。

### M5.1 参数不再认模型（已完成）

M5 的常用区与分组是 koharu 私有名字：`QUICK_SWITCHES = [HAT_ENABLE, SHOES_ENABLE, …]`、
`QUICK_TUNERS`、`/^(BLUSH|PALE|EYE_|HAIR_)…/` 正则、`CN_/SYNC_/EM_` 七个前缀组。
拿 eku（全 CamelCase、没有 `_ENABLE` 后缀）一试，常用区为空、分组只剩「其他」——
「兼容大部分模型」这句话是假的。改成从 bundle 内容推断，只有协议名留在代码里：

- **硬编码只剩 VRChat 协议**：`VRC_BUILTIN_PARAMS`（客户端注入的 Gesture / Voice / Velocity…）
  与 `VRC_RUNTIME_DEFAULTS`（网页要自己补的 `IsLocal / Upright / Grounded / TrackingType`）。
  这两张表跟着 VRChat 文档走，不跟模型走。
- **开关 / 滑杆按用法推断**（`analyzeParamUsage`）：遍历所有转移条件、`toMachine` 子树与
  blend tree 参数，统计两个量——
  - `toggledNodes`：当它作为条件时，能到达的 state 里被开关（`active` 曲线）的节点集合；
  - `drivenCurves`：当它作为 blend tree 参数时，树里 morph / 材质曲线的集合。
    开关按 `toggledNodes / conditions` 排序：道具开关只被几条转移读（比值 ≈1），
    运行时/表情参数被上百条转移读、几乎不直接开关节点（比值 ≈0.01），噪点自己沉底。
- **分组按词元聚类**：名字拆成词元（下划线 + CamelCase），同一词元被 ≥3 个参数用到就独立成组
  （`CN`、`ENABLE`、`Ear*`、`*Contact*` 都能自己聚出来），剩下的按类型兜底（开关 / 整数 / 滑杆）。
  组名就是词元本身，所以不走 i18n；协议组与类型组才有固定文案。
- **用户自选覆盖推断**：每个参数行一个 `☆`，常用区每条一个 `✕`；按头像名存
  `mahiro:model:quick:<avatar>`（不用 sha1，重新导出不丢），失效名字/类型过滤掉。
  一旦写过就完全按用户，推断结果不再插队。
- **兼容窗口**：`parseBundle` 接受 `v6–v7`（v7 只多一个可选 `constraints`，缺省补 `[]`），
  资产区显示「bundle v6，运行时 v7」；`?avatar=<slug>` 直接换模型（校验 slug 后拼路径），
  IndexedDB 缓存带来源 URL，切模型不会先闪回上一份。
- 实测（容器 + headless Chrome 1440×900，同一套代码两个模型）：
  - koharu：常用 = `LOWTWIN / BIKINI / SHOES / BAG / GUN / HAT` + `EYE_CONTROL_H/V`、`BLUSH_TOTAL`、
    `PALE_TOTAL`（与 M5 手写名单一致，只是少了 `GUN_COVER_ENABLE`）；分组 = 手势 / 运行时 / CN /
    EMOTE / CHANGE / EYE / CNST / SYNC / 开关 / 滑杆；`tick 39 层 · 写 414 槽`、约束 `35/35`、`missing* = 0`。
  - eku（`?avatar=eku`，bundle v6）：常用 = `OneSideUp / Spats / Sweater / ChocoBand / Ear / Jacket` +
    `Head_Contact`；分组 = 手势 / 语音与口型 / 运行时 / TAIL / 开关 / 整数 / 滑杆；
    `tick 37 层 · 写 70 槽`、约束 `0/0`（v6 没有约束字段）、`missing* = 0`；`Voice` 没有就整行不渲染。
  - 自选：把 `AFK` 固定进常用 → 写库 → 刷新后仍在（`["AFK", …]`），`✕` 移除后同步落库。
- 单测：`param-roles`（合成 bundle 钉住排序/内置排除，两个真实 bundle 做回归）、
  `param-groups`（词元聚类 / 类型兜底 / 排除 / 默认展开）、`quick-pins`（脏数据与顺序）、
  `bundle`（v6 可读、v8 拒绝）；全量 **196 passed / 1 skipped**。

- 验收：换任意一份导出（当前 v6/v8）不改代码即可打开，常用区有内容、分组不塌成一个「其他」。

### M5.2 四个「点了没反应」（已完成，bundle v8）

拿 eku 逐项排查「滑杆不动 / 口型不动 / AFK 不动 / Finger 不同」，
四条里三条是运行时缺口、一条是模型内容，原则统一成「能执行就执行，不能执行就说清楚」：

- **Motion Time**（`state.timeParam`）：`BreastSize` / `Thigh` 的 state 勾了 Motion Time，
  归一化时间由参数给（0–1），**不随 delta 前进** —— 这类 33 ms 的 morph 剪辑靠推滑杆「扫帧」。
  运行时照做：`motionTime != null` 时采样时刻 = `motionTime × duration`，不取模、不累加。
  顺带把 Motion Time 参数算进「有用参数」（否则 `BreastSize` 会被标成 ∅）。
- **LipSync**（`lipsync`）：VRChat 的口型**不经过 Animator**，客户端直接写 `vrc.v_*` blendshape。
  v8 导出 `VRCAvatarDescriptor.lipSync` 与 `VisemeBlendShapes`（反射读，不依赖 SDK 编译期符号），
  运行时在「合成提交之后、约束之前」按 `Viseme` 序号写 influence（选中 1、其余 0，`sil` 兜底）。
- **弹簧骨顺序**：早期通过让动画覆盖弹簧保留 Eku 的尾巴动作。M6.7 已按关节分配旋转写入权，当前顺序见 §6.1。
- **`Finger` 是模型内容**：控制器里声明了、没有任何转移 / blend tree / Motion Time 读它，
  Unity 里同样不动。参数行加 `∅` 标记 + tooltip（`isUnusedParam` 只看「读」）：
  转移条件、blend tree 参数、Motion Time；被 `setParams` 写入的不算，协议参数永不标 ∅。
- **AFK 一度整层空 state**：当时 eku 的 FX / Action 两条 AFK 层 state 的 `motion` 全是 NULL，
  「只有脸在动」是内容缺失。**已还原动画文件并重新导出**——现在 `AFK_Action_*` 是
  50 条骨骼旋转 + 1 条 Hips 位移（身体），`AFK_FX_*` 是 25 条 morph + 道具 active（脸 / 道具），
  两条层的 `Intro / Main / Loop / Outro` 都齐（bundle 从 1.13 MB 变成 4.63 MB）。
  实测（容器 + headless Chrome，`?avatar=eku`）：后端 API 与 UI 点 `AFK` 开关都能进
  `AFK_Intro → AFK → AFK_Loop`，关掉回 `WaitForActionOrAFK` 且姿态回到 idle（0.7°）；
  与 Unity 用 `clip.SampleAnimation(t = normalized × duration)` 同刻对账，Hips / Chest 差 ≤ 2°、
  Spine / Head 个别帧 ≤ 8.6°（正好差一帧关键帧），Hips 位移逐轴一致（x 镜像、y/z 相同）。
  「每个 VRC 模型都有 AFK」是前提，所以**不再**做 AFK 空内容提示；坏内容靠重新导出修，不靠网页端兜。
- 单测：`lipsync`（映射与 no-op）、`state-machine`（Motion Time 定位 / 夹取 / 不影响普通 state）、
  `bundle`（v7 补默认 lipsync、v8 保留、坏字段抛错）、`param-roles`（Motion Time 计入、∅ 判定）；
  全量 **208 passed / 1 skipped**。

### M5.3 功能轮盘 + 调试面板开关（bundle v9）

把 VRChat 的 Expressions Menu 带到网页端，同时把调试面板默认收起来，让「不懂 Unity」的人第一眼只看到模型和轮盘。

- **menu 导出**（bundle v9）：导出器反射读 `VRCAvatarDescriptor.expressionsMenu`，递归成页面表
  `menu = { root, pages[], params[] }`。`page` = 一次进子菜单，`control` 的 `type` 用枚举名
  （`SubMenu / Toggle / Button / RadialPuppet / TwoAxisPuppet / FourAxisPuppet`）而非魔法数字；
  `parameter` 只留 `name`，`subParameters` 是 `ParameterName` 数组，空数组**不序列化**；
  `value` 只在非 SubMenu 时写。不导出图标（纯文字 + emoji），`label`/`icon`/`style` 全丢弃。
- **运行时契约**（`src/lib/model/menu.ts`）：`indexMenu` 把 pages 索引成 Map，
  `menuDefaults` 只把「菜单里声明、控制器里没有」的参数（如 `Skill` / `Takt`）补默认值写入，
  `controlWrites` / `radialWrites` / `axisWrites` 把点击翻译成参数写入，`isControlOn` / `radialFill`
  读动画器当前值做高亮。菜单不认模型私有的名字——一切名字来自 bundle，外部 bundle 也通用。
- **环形轮盘**（`expression-wheel.tsx`）：SubMenu 进子页 + 面包屑、
  Toggle/Button 写参数、RadialPuppet 在扇区内拖 0–1 写 `subParameters[0]`、TwoAxis/FourAxis 拖摇杆。
  键盘：数字 1–N 选当前页选项、Esc 关整个轮盘。
- **调试面板默认收起**：非调试模式不渲染右栏（画布占满），画布右下角留「功能轮盘」入口；
  齿轮 / `Alt+D` 打开，持久化到 `mahiro:model:debug`，折叠时保留 `split` 宽度。
  `SplitPane` 的 `right` 改成可空。
- 验收：eku 根页 → Animal Parts → Ears OFF（`Ear` 0↔1）→ 返回 → Body 拖 Breast（`BreastSize`）
  → Esc 关轮盘 → 齿轮开面板 → 刷新保持 → 收面板；koharu（v8 无 menu）不出轮盘入口，39 层无回归；
  控制台 0 错误。

### M5.4 轮盘等分布局 + 基础选项（Quick Actions）

按 VRChat 实机截图重做轮盘几何与交互：

- **等分规则**：扇区数 = 选项数 + 1，**最顶上固定是「返回」**（扇区 0 居中 -90°），其余选项顺时针等分；
  2 个选项 → 3 等分（120°）、4 个 → 5 等分（72°）、最多 8 个选项 + 返回 = 9 等分（40°）。
  工具函数在 `menu.ts`：`wheelLayout(optionCount)` → `{ slots, step, shown, overflow }`，`wheelSlotAt(angle, step, slots)`。
- **根页内置「基础选项」**：紧随返回之后（截图二位置），`Quick Actions` 页固定 4 项
  （顺时针：重置模型 / 释放姿势 / 重置高度 / 头像高度），合计 5 等分。根页 7 个 + 基础选项 = 8 个选项 = 9 等分。
  内置页 id 用 `__quick__`（不会与 bundle 页 id 冲突），文案全部走 locale。
- **头像高度**：`Avatar Height` 是径向滑杆，拖动改模型整体缩放（`scene.scale`）。默认值按 **VRChat 的视点高度**
  量取——优先取 VRM 眼睛骨骼（`leftEye` / `rightEye`）世界 y 的平均值（eku = **1.12m**，与截图一致），
  没有眼睛骨骼时退回包围盒。范围 0.6–2.4m（`HEIGHT_MIN/MAX`），`heightToUnit/unitToHeight` 互转；
  扇区上直接显示 `1.12m` 这样的数值。`OrbitControls` 的 target 随缩放同步，避免高个子被切头。
- **重置模型**：参数回 bundle 默认值 + 高度回原始身高 + 重挂 Canvas（状态机回 entry、骨骼/表情/弹簧骨/缩放全清）。
- **重置高度**：高度回原始身高（scale = 1）。
- **释放姿势**：UI 占位（扇区半透明 + tooltip），点击提示「拖拽动骨暂未支持，后续开放」—— 动骨拖拽留到后续。
- **鼠标跟随圆圈**：`pointermove` 时在 SVG 内画一个跟随指针的圆圈（r=11 环 + 中心点），
  按角度算所在扇区并高亮（`fill-accent`），点击触发；换页清掉旧下标，等下一次 pointermove 重算。
- 验收（容器 + headless Chrome，eku）：根页 9 等分（40°，Back 在顶、基础选项右上）；基础选项 5 等分（72°，
  `1.12m`）；拖高度到 0.5 → `1.50m` / scale 1.3393；重置高度 → `1.12m` / scale 1；重置模型 → `Ear` 回 0、
  scale 1、37 层重挂且轮盘仍停在基础选项页；Animal Parts / Takt 各 3 等分（120°）；顶部返回逐级退页、根页返回关闭；
  Esc 关闭；控制台 0 错误。单测 229 passed / 1 skipped。

### M5.5 Kipfel 适配（bundle v9 菜单 + 假弹簧根骨）

- **导出的 JSON 字段名是 `menu`，不是 `expressionsMenu`**：`expressionsMenu` 是 Unity 侧
  `VRCAvatarDescriptor` 的字段名，导出器把它反射读出来后写进 bundle v9 的 `menu = { root, pages[], params[] }`
  （见 §4 版本表 / M5.3）。Kipfel 导出文件里有 `menu`：5 页（`m0` 根页 `Kipfel_ExMenu` 3 项 + `Outfit` / `Pet` /
  `Motion` / `Outfit` 子页）、24 个控件、14 个菜单参数；网页轮盘根页 5 等分（返回 / 基础选项 / Outfit / Pet / Motion），
  Outfit 子页 4 等分，点 `Glasses` 写 `Outfit_Glasses = 1`。
- **`Hair_Back` 在 AFK 时漂移**：kipfel VRM 的弹簧链 `PB_HairBack_Root/0` 根骨 `Hair_Back` 是
  `stiffness = 0`、`gravityPower = 0`、`dragForce = 1`（VRC PhysBone 固定根骨的转换结果）。它没有任何回复力，
  尾端永远留在初始化时的世界坐标；AFK 让骨架躺到地面后，它只能指向那个旧坐标，把 `Hair_Back.001` 下面
  7 条后发链整片掀起来。
  修复（`src/lib/model/spring-rig.ts`，`lab-canvas.tsx` 挂载时调用）：`stiffness <= 0 且 gravityPower <= 0`
  的关节判定为「刚性锚点」——`joint.reset()` 回绑定姿势局部旋转后从 `springBoneManager` 摘掉，
  之后跟随父骨骼刚性运动；子链照常模拟。eku / koharu 没有这类关节，不受影响。
- 验收（容器 + headless Chrome，Kipfel）：弹簧关节 98 → 97（`Hair_Back` 已摘）；AFK 0→16 s 全程
  `Hair_Back` 相对绑定姿势 0°，后发自然铺在身前；`Outfit_Glasses` 1；koharu 39 层 / 414 槽 / 约束 35/35 / 0 错误。
  单测 231 passed / 1 skipped（新增 `spring-rig.test.ts`）。

### M5.6 轮盘贴角（docked）+ 窄屏回退

- 轮盘默认不再全屏遮罩：挂在画布容器内、入口按钮正上方展开（`right-14 bottom-12`，
  `ResizeObserver` 量画布，边长 `min(420, w-24, h-104)`）；扇区改半透明（`fill-background/80`，
  悬停 `fill-accent/90`），中心孔 `/85`；字号放大 1.2 倍、标签截 8 字、页名截 10 字；
  点轮盘外 / 再点入口按钮切换 / Esc 关闭，不吞画布拖动。
- 画布宽 < 760 或高 < 420 时回退原来的居中弹窗（`aria-modal` + 遮罩）。
- 入口按钮与轮盘右边界内缩 56px（`right-14`）：站点右下角有 `fixed right-6 bottom-6 z-50`
  的聊天/反馈悬浮按钮，贴角会压住轮盘右下扇区与入口按钮。
- 验收（容器 + headless Chrome，kipfel 1440×900）：画布 1400×717，轮盘 420px，
  右下角与按钮上沿间距 10px、右距 57px，画布中心未被覆盖；`aria-modal` 为空；
  悬停高亮 + 跟随圆圈；点画布空白 / 再点按钮 / Esc 都能关；基础选项高度拖到 `1.50m`
  （scale 1.5/0.66）、重置高度回 `0.66m` / scale 1、重置模型仍在基础选项；
  760×560 时回退居中弹窗（`aria-modal=true`）；控制台 0 错误；koharu smoke 无回归。

### M5.7 初始镜头自适应（按包围盒取景）

- 原先相机固定 `[0,1.45,3.2]` / `target y 1.05`，小体型模型（kipfel 眼睛高 0.66 m）
  在画面里又小又靠下。现在载入后量**可见 Mesh 的绑定姿势包围盒**（跳过被换装开关隐藏的网格），
  按 `frameDistance`（`src/lib/model/framing.ts`）同时满足竖向 84% / 横向 90% 占比算距离，
  相机放在包围盒中心 + 原俯角方向（`VIEW_DIRECTION [0,0.125,1]`）。
- 只在载入时定一次机位；`OrbitControls` 改用 `makeDefault` 拿实例，移除固定 `target` prop。
  头像高度缩放只让 `target` 跟随模型中心（`center × modelScale`），不重新拉远相机——
  否则拖高度滑杆时模型屏幕大小不变，看起来像没生效。
- 验收（容器 + headless Chrome，1440×900）：kipfel 包围盒高 0.994 → 相机距离 2.06；
  eku 1.373 → 2.85；koharu 1.351 → 2.81；三者画面占比都约 84%，水平居中；
  拖高度到 1.50 m（scale 2.273）时相机位置不变、模型按比例放大；重置高度 / 重置模型正常；
  拖拽旋转视角正常；轮盘 docked 回归通过；控制台 0 错误；单测 238 passed / 1 skipped
  （新增 `framing.test.ts` 7 条）。

### M5.8 旋转轴心 / 开发环境 R2 容错

- **旋转轴心用身体中轴**：按包围盒中心做 OrbitControls target 时，长后发 / 尾巴 / 背包会把中心
  拽到身后（kipfel z=-0.113、eku z=-0.100，hips 在 z≈0.01），左右拖动像绕一根看不见的轴公转。
  `orbitPivot(bounds, axis)` 水平取 hips 世界 x/z（取不到退回根节点），竖向仍取包围盒中心；
  实测 kipfel 旋转时相机到 hips 水平半径前后 2.048 / 2.044，模型原地自转。
- **R2 开发环境容错**：`src/lib/cloudflare/r2.ts` 所有 R2 读写经 `runR2` 包装，`NODE_ENV=development`
  下失败按操作告警一次并返回兜底值（列表空、读取空 Buffer、写入忽略），生产照常抛出；
  实测把 R2 四项环境变量改成非法值启动 `pnpm dev`，各页面仍 200，只打一条告警；
  新增 `tests/r2-dev-fallback.test.ts`。单测 242 passed / 1 skipped。

---

- 验收：§1 五条全过 + 性能红线。

---

### M6 渐进式核心重构

保留现有 Avatar Lab、`createAnimator(bundle, binder, options)`、数字绑定槽位和 TypedArray。
按阶段替换求值逻辑，每阶段保留 v9 加载路径。新增数据先在导出端和解析端约定缺省行为，
只有无法从旧包还原的语义才要求重新导出。用 M6.0 的同一组输入对比改动前后的偏差。

| 阶段         | 改动范围                                          | 验收依据                                                                            |
| ------------ | ------------------------------------------------- | ----------------------------------------------------------------------------------- |
| M6.0         | Unity 姿势采集、固定步长回放、跨模型诊断          | 同名骨骼按完整路径对齐，报告局部旋转、位移、缺失节点和状态机上下文                  |
| M6.1         | 固定 Humanoid 烘焙参考姿势，设计 v10 和加载期编译 | 调换 clip 烘焙顺序结果一致，保留转移单位、偏移、中断、镜像和子动作时间信息          |
| M6.2         | 递归 Motion、BlendTree 和状态时钟                 | 用独立用例覆盖多层子树、零速、倒放、循环与跨帧退出                                  |
| M6.3         | 状态机和过渡                                      | 复核 Exit、Any State、中断、自转移、触发器与 AFK 往返                               |
| M6.4         | 独立姿势缓冲、层混合与 Write Defaults             | 明确静止值、历史值和本帧写入，逐 clip 计算加法增量，检查权重归零与手势恢复          |
| M6.5         | 分离 VRChat 播放层、参数驱动和口型策略            | 通用 Animator 可独立回放，完整播放栈保持现有交互；TrackingControl 仍按 §14 排除     |
| M6.6         | 约束依赖图和求解器                                | 无环依赖按序求解，环形依赖有界迭代；复核袖口、书、裙摆和目标局部空间                |
| M6.7         | VRM 子系统调度和实例生命周期                      | 弹簧读取本帧骨骼，表情不被重复覆盖，重载模型不继承旧姿势                            |
| M6.8         | 预编译绑定、复用缓冲区、按需生成调试快照          | 同模型同场景比较帧耗时与分配量，姿势对照不退化                                      |
| M6.9（最后） | Kaguya 专项审计与适配                             | 先对照原控制器，再评估在 Unity 副本上简化 AFK、镜像与嵌套树，验证参数和视觉行为等价 |

#### M6.0 对照原则

M6.0–M6.8 以 Koharu、Eku、Kipfel 为主要样本，Kaguya 专项和验收放到最后。先比较独立 AnimatorController，
再扩展到 VRChat 多播放层和约束，最后检查 SpringBone。不同求值阶段的结果分开记录。
Unity 与网页端使用相同参数事件、固定步长及采样帧。只在采集端把 Unity 坐标转成 VRM 坐标。
缺少基准、路径歧义、未支持特性和数值超差分别报告，不能把未比对的骨骼计为通过。

#### M6.0 本地使用（已实现，待手测）

1. 直接运行 `pnpm avatar:diagnose`，扫描 `public/avatar/<id>/{bundle.json,<id>.vrm}`。
   没有基准时只列出结构风险，包含嵌套树、倒放、镜像、正时长循环退出、悬空引用和绑定路径。
2. 将 §5 的完整导出器目录同步到 Unity。编辑模式下选中配置资产，执行
   `Tools → Avatar Runtime → Capture Controller Poses`，保存到仓库
   `.fixtures/avatar/<id>.poses.json`（本地忽略目录，文件名使用小写模型目录名）。
   Unity MCP 也可调用 `AvatarAnimatorExporter.Exporter.CaptureControllerPoses(profile)` 获取 JSON 字符串。
3. 运行下列命令。参数使用目录名，基准内的 avatar 必须与 bundle 中的 prefab 名一致。

```powershell
pnpm avatar:diagnose koharu
pnpm avatar:diagnose eku kipfel
pnpm avatar:diagnose koharu --reference D:/captures/koharu.poses.json
pnpm avatar:diagnose koharu eku kipfel --strict
pnpm --silent avatar:diagnose koharu --json > .fixtures/avatar/koharu.report.json
```

每个控制器从独立的 prefab 副本开始，60 Hz 手动推进。Base 连续采样站立 120 帧、走 60 帧、
跑 60 帧、恢复 120 帧。Gesture 从中立姿势开始，左右手分别切换到 1–7，每项 30 帧，再恢复 60 帧。
仅向控制器实际声明的参数写值，采样标签描述输入意图，实际进入的状态以报告为准。
基准 v1 的 `stage=controller`，每段记录帧增量、输入、层状态和人形骨骼局部值
`[px,py,pz,qx,qy,qz,qw]`。网页侧复用真实 Animator 和 Binder，每次回放单独从 VRM 的 glTF JSON
构造骨架，不加载网格、材质、VRChat 行为、约束或 SpringBone。该阶段无法验收袖骨等非人形节点。

默认告警阈值取 1° 和 1 mm，任一超过即列为超差。文本列出每个采样点的最大误差和前三条异常，
JSON 包含全部超差路径、缺失项、Unity 当前片段与状态哈希、网页层快照和忽略项。
`--strict` 对缺少基准或控制器、悬空引用、未知参数、未比对骨骼和姿势超差返回非零退出码。
结构风险仅作提示，输入文件解析失败始终返回非零。更换 prefab 或控制器后请重新采集对应基准。

#### M6.1 固定人形烘焙与 v10（已实现，待手测）

每个导出实例创建一个 HumanPoseHandler。只在开始时读取一次身体中心和朝向，将肌肉清零并应用后，
保存各人形骨与 Hips 的参考局部变换。各 clip 独立收集曲线并在采样前后恢复中性姿势。
缺失的 RootT / RootQ 分量使用固定参考值，显式归零的肌肉仍保留曲线，以便中立手势覆盖握拳。
导出结束释放 handler。加载端按 §4 校验嵌套 Motion 和所有转移，并在建绑定表时预编译逐 clip 的曲线槽位。
M6.1 只保存和校验时间、镜像及中断设置，播放逻辑随后在 M6.2 / M6.3 实现。

手测顺序如下。

1. **Koharu**：同步全部导出器文件后，在编辑模式选中 `AvatarExporter.asset`，执行
   `Tools → Avatar Runtime → Verify Humanoid Bake Order`。工具按正序和逆序各烘焙一遍，
   按 clip 键比较最终曲线 JSON，不写 bundle。Console 应显示「正逆序曲线一致」且人形片段数大于 0。
2. **Koharu**：正常导出新包，确认 JSON 顶层 `version` 为 10。用 Avatar Lab 本地文件入口加载，左右手分别
   切换 0 → 1 → 4 → 0，检查手指复位、袖口朝向和身体是否跳动。再切换 AFK 开关，检查恢复站姿。
3. **Eku / Kipfel**：保留原 v9，确认旧包可加载，Eku 的体型滑杆和 Kipfel 的基础手势仍可操作。
   若已有 M6.0 姿势基准，可分别保存换包前后的报告，比较同一帧的局部误差。

#### M6.1 手势修正（待手测）

桌面手势盘默认把已声明的 GestureLeftWeight 和 GestureRightWeight 初始化为 1。
Koharu 和 Eku 的 Fist 由 Motion Time 控制，力度 0 对应松手帧。状态经 Exit 重选入口时，
保留发起转移的时长，机器路由上的零时长不再覆盖它。Kipfel 使用静态 Fist 和直接 Any State 转移。
左右手分别切换 0 → 1 → 4 → 0，确认完整握拳、复位、另一手不受影响，切换有约 0.1 秒过渡。

#### M6.2 递归求值和状态时钟（手测未发现明显问题）

时间与权重算法见 §6.2–6.3。沿用 v6–v10，v10 才带有目标偏移、时长单位等新增配置。
当前保留子树的镜像标记，尚未执行人形骨骼镜像。

| 模型   | 操作                                                                                            | 观察点                                                                       |
| ------ | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Koharu | 保持 Grounded、Upright 为 1，VelocityZ 逐步调到 1.56、3.4，保持几圈后再减到 0，途中调 VelocityX | 步速和方向能切换，参数改变时步态不会从头重播；BLUSH_TOTAL 从 0 到 1 连续变化 |
| Eku    | BreastSize 和 Thigh 各自调到 0、0.5、1，等待数秒。握拳后切换其他手势再松开                      | 滑杆不自行推进，末帧握拳有效，手势有过渡                                     |
| Kipfel | 开 AFK 等进入睡眠循环，至少等两圈再关 AFK                                                       | 进入、保持、起身和恢复站立完整，检查退出后手势                               |

独立用例覆盖重复叶子、嵌套树、零速、倒放、跨圈和过渡期间的出口。可按需运行
`pnpm exec vitest run tests/unity-animator/blend-tree.test.ts tests/unity-animator/state-machine.test.ts`。
诊断报告中的 `loopExit` 仅列出使用整圈或多圈 Exit Time 的状态，不能据此判定卡死。

#### M6.3 状态机与过渡（手测未发现明显问题）

`transition.ts` 在切换时构造候选队列，解析机器路径并处理入口循环。`state-machine.ts` 负责提交、进入回调、时钟和混合。
中断时冻结当帧的片段、采样时间、相对权重和默认值写回请求，后续按实时层权重淡出。
M6.4 在完整 Animator 内将这些贡献压成稀疏层姿势。独立状态机没有绑定表时保留采样贡献。机器出口继承发起边的时长和偏移。

| 模型   | 操作                                                      | 验收                                                        |
| ------ | --------------------------------------------------------- | ----------------------------------------------------------- |
| Koharu | 保持握拳，开关 AFK 两轮，再播放并清零 VRCEmote            | 动作期间手势锁定，退出动画完整，Action 权重回到 0，手势恢复 |
| Eku    | 左右手快速切换 0 → 1 → 2 → 0，握拳时调整对应 Gesture 权重 | 手势有过渡，握拳强度可调，最终回到自然手                    |
| Kipfel | AFK 睡眠循环两圈后关闭，起身后再次开关                    | 两次都能起身并恢复移动和手势                                |

当前样本未配置源或目标状态中断。独立用例覆盖五种队列顺序、有序截断、连续中断、自转移、触发器、入口循环和 AFK 往返。
可运行 `pnpm exec vitest run tests/unity-animator/transition.test.ts tests/unity-animator/state-machine.test.ts`。

#### M6.4 姿势缓冲、层混合与 Write Defaults（手测未发现明显问题）

帧姿势与历史由各 Animator 实例独立持有。中断快照在遮罩和层内混合之后、外部权重之前生成，
保存每个有效槽位的值与覆盖率。连续中断时重新合成快照，旧动画不再重复采样。约束、口型和弹簧不进入历史。
沿用现有 v9 / v10 包。以当前模型相同的输入、相机和步长对照 M6.3。

| 模型   | 操作                                                                          | 验收                                                               |
| ------ | ----------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Koharu | 待机时将 Additive 权重按 1 → 0 → 0.5 → 1 切换，再握拳并切换 Gesture 1 → 0 → 1 | 呼吸强度变化，手臂无大幅偏转。手势关闭露出底层姿势，恢复后重现握拳 |
| Eku    | 切换 Angry 2、清空、重新开启，交替切左右手势并恢复 0                          | 清空后无半张表情残留，手势层的空状态不会持续擦掉 Facial            |
| Kipfel | 切换 Breath 所在的 Additive 权重，AFK 睡眠两圈后退出，再切换手势              | 呼吸无累积漂移，起身后恢复待机和手势                               |

独立用例覆盖不同首帧的加法混合、Direct 多叶权重、WD OFF 独占历史、归零释放与连续中断。
可运行 `pnpm exec vitest run tests/unity-animator/playable-stack.test.ts tests/unity-animator/layer-stack.test.ts tests/unity-animator/transition.test.ts`。

#### M6.5 通用控制器与 VRChat 策略分离（手测未发现明显问题）

| 入口                                                 | 默认行为                                                                                                       |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `createAnimatorCore(bundle, binder, { playableId })` | 可选单控制器。省略 ID 时按 Bundle 原顺序和权重回放。执行状态转移、Trigger 消费、AvatarMask、时间推进及姿势混合 |
| `createAnimator(bundle, binder, options)`            | 保留 Avatar Lab 接口。装配五层顺序和初始权重、FX 人形过滤、参数驱动、权重行为、可选 Action 门控、口型和约束    |

单独调用 `createLayerRuntime` 时，宿主用 `onEnter` 选择进入行为。完整栈在路径提交后同步调用
`runVrcBehaviours`，权重为 0 的层仍执行，后续层在同一帧可以读取新参数。
控制器层和播放层共用按秒线性推进的权重逻辑。动画写盘后按模型绑定的口型名称写入，再运行约束。
只有声明 `Viseme` 且配置 `VisemeBlendShape` 的模型启用口型。TrackingControl 仍按 §14 排除。

M6.0 的独立姿势回放使用通用入口，目标控制器权重为 1，直接复用原始状态和曲线，无需复制控制器或删除行为。
同一 Bundle 可交给两个入口，做并排对照时各自使用独立场景和 Binder。

| 模型        | 操作                                                           | 验收                                                                                 |
| ----------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Koharu      | 待机时切换 GestureLeft 0 → 1 → 3 → 7 → 0                       | 检查 FX 的 INPUT CONVERTER L 和 EM_EMOTE_SELECT_L，参数随手势切换，回 0 后恢复自然手 |
| Koharu      | AFK 完整进出，再播放 VRCEmote 并中途清零，最后设 VelocityZ = 2 | AFK 收尾不被提前掐断，动作结束后 Action 权重回到 0，能继续行走                       |
| Eku、Kipfel | 分别切换 Viseme 0 → 10 → 14 → 0，同时切换手势                  | 两种命名的嘴型均能切换、保持，回 0 恢复静音，手势正常                                |

独立对照用例见 `tests/unity-animator/animator-core.test.ts`。可按需运行
`pnpm exec vitest run tests/unity-animator/animator-core.test.ts tests/unity-animator/vrc-behaviours.test.ts tests/unity-animator/playable-stack.test.ts tests/unity-animator/lipsync.test.ts`。

#### Kipfel、Eku 尾巴摆动修正（待手测）

Kipfel v9 的 FX / Cat Tail 与 VRM 的 PB_CatTail 同时控制 Tail.001–004。
此前动画覆盖了前四节的弹簧结果。Up wag 和 Down wag 的摆动旋转还只保留首、中、尾三个线性关键帧。

Avatar Lab 的 `animated-springs.ts` 根据耳朵、尾巴的旋转绑定与 VRM 弹簧关节的重叠选择链。物理跟随独立于关键帧数、
循环标记和插值方式。对首尾闭合的线性旋转按实际键间隔计算周期 Hermite 切线，保留关键姿势和时长，
在换向处减速，在同向中间键和循环边界保持速度连续。只在调试台生成曲线副本，原始 Bundle 与独立控制器对照不受影响。
匹配的普通尾链从默认弹簧管理器中临时移出，按根到末端顺序以动画姿势为目标推进 VRM 弹簧，
沿用原刚度、阻尼、重力和碰撞组。卸载时归还原关节。带 center 或角度限制的链保留默认调度。
该处理近似模拟跟随效果，不能还原原始 Unity 切线或完整 PhysBone 行为。

- Kipfel 固定右手为 0，左手依次切换 1、3、4、0，检查 Up wag、Down wag、UpDown 和回到待机。
  慢摇周期为 7 秒。检查换向、尾尖跟随、快速切换后的回稳，以及 AFK 起身后是否有残留弯折。
- Eku 的 Shake 是 1 秒的五键循环，四个旋转绑定均对应 Tail/0 弹簧链。保持右手为 0，左手按 3 → 7 → 5 → 0 切换，
  检查 AnimalTail 按 1 → 2 → 3 → 0 变化，Up、Shake、Down、Empty 之间有惯性，连续摇摆经过中点时不停顿。

#### 耳朵物理跟随（已实现，待手测）

Eku 的 Ear.L/R 和各自的 .001、Kipfel 的 KemoEar.L/R.001 和 Cap_Ear.L/R 同时受动画与弹簧控制。
这些耳链复用尾巴的动画后求解，保留原始动画曲线，不补尾巴的周期切线。Koharu 当前包没有对应耳链。

- Eku 保持 Ear 关闭、EarControl 为 0，右手归零，左手切换 2 → 1 → 5 → 6 → 0。
  检查耳朵从竖起到下垂、发怒和回正的跟随，快速切换时不应越摆越偏。
- Kipfel 关闭 Outfit_Cap，右手握拳检查双耳循环，左手握拳和手枪手势检查单侧弹动。
  戴回帽子再进出 AFK，检查帽耳跟随和尾巴摆动，切换模型后确认无重复模拟。

#### M6.6 约束依赖图与求解器（手测通过）

按目标写入通道建立索引，通过 Tarjan 算法划分强连通分量。源的局部位置偏移会引入旋转依赖。
例如 Koharu 的 Outer.A.000 读取 Outer.B.001.L，后者随受约束的父骨 Outer.B.000.L 运动。
独立约束只算一次，同目标同通道保留导出顺序。多源结果在目标父级空间中混合，静止值在初始化时固定。

环形组每轮使用最新结果，比较各目标整轮前后的局部位移和旋转。阈值为 0.00001 模型单位和约 0.0001 弧度，
每组最多 8 轮。达到上限且残差没有下降时恢复该组本帧输入，防止无解偏移逐帧累积。
调试面板显示环形组数与未收敛组数。`passes` 是各组执行轮数的最大值，`applied` 对每条约束只计一次。

| 模型   | 操作                                       | 验收                                                                       |
| ------ | ------------------------------------------ | -------------------------------------------------------------------------- |
| Koharu | 左右手交替握拳、张手、指向，低角度观察袖口 | 袖口跟随手指，手臂无异常扭转                                               |
| Koharu | AFK 进出两次，再行走、停留 10 秒           | 书跟随右手并正常收起，裙摆不持续外翻。检查 35/35，静止后未收敛组数应回到 0 |
| Eku    | 挥手或切换手势并进出 AFK                   | 肘腕跟随，无环约束 4/4，最多 1 轮                                          |
| Kipfel | 进出 AFK                                   | 当前包无约束，保持正常播放                                                 |

独立用例见 `tests/unity-animator/constraints.test.ts` 和 `tests/model/animated-springs.test.ts`。
覆盖逆序长链、关闭自动更新的子骨、父空间缩放与轴掩码、通道依赖、无解自环回退和耳骨筛选。

#### M6.6 Koharu 下摆隔帧抖动修正（手测通过）

Koharu 的 16 条 Outer.000 旋转约束读取邻居的 Outer.001 弹簧骨。弹簧在世界空间积分一次，
约束环反复转动父骨又会改变这些源的世界朝向，下一帧物理反向纠正。单帧残差收敛仍可能出现隔帧振荡。
在上游约束提交后，环形组为弹簧源保存本帧世界矩阵，组内复用，下一帧重新采集。
直接受该组约束的节点及环外下游仍读取最新结果。普通动画和碰撞继续运行。

用本地 VRM 骨架和碰撞体进行无渲染待机对照，每段 300 帧，统计最后 100 帧所有下摆末端的最大相邻帧位移。
固定 60 FPS 从 12.32 mm 降到 0.056 mm，交替 12/21 ms 从 17.31 mm 降到 0.115 mm。
手测时观察初始待机、行走后停下和 AFK 起身，确认下摆仍自然跟随，静止时轮廓不左右跳动。

#### M6.7 VRM 子系统调度与实例生命周期（手测通过）

- 普通弹簧读取本帧动画。Binder 记录成功写入旋转的节点，对应弹簧暂时退出模拟，释放时按当前父级重置积分点。耳朵、尾巴仍用独立的跟随链。Koharu 下摆约束仍读取本帧物理输入。
- VRM 表情管理器会重置自身绑定，因此在 Animator 和 Viseme 之前运行。材质更新放到帧末。
- 播放栈与单片段预览互切、切换片段时，恢复绑定初值、约束目标与口型，清空弹簧历史。预览期间保留播放栈的参数和时钟。
- 每次挂载独立解析 VRM，HTTP 缓存可复用文件，场景、骨架、材质和求解器不跨实例共享。代价是同 URL 重置也需要重新解析。卸载时解除 lilToon 表情绑定并释放场景资源。
- 新导入会取消上次加载。解析中途过期的结果直接释放，旧画布的回调不能覆盖新画布。正常加载沿用按 Bundle SHA-1 保存的参数快照，重置模型则恢复默认参数与原始身高。
- 回归用例见 `tests/model/vrm-scheduler.test.ts`。手测 Koharu 待机、行走与 AFK 的下摆，Eku 表情叠加口型，Kipfel 手势和 AFK 的耳尾与后发。再验证切换片段、同模型重置和快速交替导入。

#### M6.8 绑定与运行时性能优化（已实现，待手测和性能对照）

- 创建绑定表时按片段记录槽位和每条曲线的分量数。播放栈和单片段预览共用这份索引，预览外部片段时保留按曲线对象查找的兼容路径。绑定后不要原地增删或重排曲线。
- Binder 在初始化时解析节点、形状写入点和材质列表。同一节点下的多个形状共用一次网格遍历。口型优先取已绑定路径，未命中时从根节点查找。
- 每个活动时钟首次采样 BlendTree 时编译阈值顺序、方向分组和叶子速度、相位。后续用当前参数重新求权重。过渡两端以及同树的不同实例各自保存可变数据。
- 单个 Animator 顺序复用各层的采样贡献、写回请求数组。每层必须在下一层开始前消费完毕。中断姿势、独立调用的返回值和外部调试快照仍可跨帧保留。
- 核心直接读取活动状态。画布只在约 400 ms 的统计上报点调用 `animator.snapshot()`。动画、约束和物理仍逐帧更新，外部显式请求快照时立即返回当前状态。
- 新增 `tests/unity-animator/runtime-buffers.test.ts`，覆盖网格遍历、口型回退、预览查表、采样器隔离、空层和历史快照。

**性能对照方法**

1. 对照 M6.7 与 M6.8，保持浏览器、模型文件、窗口大小、镜头、调试面板和限帧设置一致。每次重置模型并预热 10 秒。
2. 以 Koharu 待机和固定 `VelocityZ` 行走为两组场景，分别用 Chrome Performance 录制 15 秒，比较主线程 `updateStack` 耗时、长帧和 GC。另用 Memory 的 Allocation sampling 单独采集相同时长，比较动画相关调用栈的采样分配量。每组重复三次取中位数，避免把着色器编译或 GPU 限帧计入核心收益。
3. Eku 快速切换手势并叠加 Viseme，Kipfel 重复进出 AFK，检查中断过渡、耳尾跟随和口型。再切换单片段与播放栈，检查姿势和面板刷新。已有 Unity 基准时可用 `pnpm avatar:diagnose` 对照姿势误差。

## 11. 代码落点

| 路径                                            | 职责                                                   |
| ----------------------------------------------- | ------------------------------------------------------ |
| `tools/unity-avatar-exporter/*.cs`              | Unity 侧导出器（仓库内为源，手动同步到 Unity 工程）    |
| `public/avatar/koharu/{bundle.json,koharu.vrm}` | 本地测试资产（`bundle.json` 与 `.vrm` 均 gitignore）   |
| `src/lib/unity-animator/*.ts`                   | 运行时（纯 TS）；约束在 `constraints.ts`（动画后求值） |
| `src/lib/model/vrm-instance.ts`                 | 模型加载、播放模式切换和资源释放                       |
| `src/lib/model/vrm-scheduler.ts`                | VRM 子系统调度和弹簧关节交接                           |
| `src/lib/model/*.ts`                            | 调试台逻辑：参数用法推断 / 分组 / 常用区自选 / IDB     |
| `src/app/[lang]/(bare)/experience/model/**`     | 调试台页面                                             |
| `tests/unity-animator/*.test.ts`                | Animator 核心单测                                      |
| `tests/model/*.test.ts`                         | 调试台、VRM 调度和实例生命周期单测                     |
| `public/language/experience/model/locale.json`  | 文案                                                   |

不改动：`backend-go/`、`src/actions/admin/viewer-model-actions.ts`、`viewer_models` 表、R2 目录约定。

---

## 12. 风险与判定手段

| 风险                                                     | 概率          | 判定 / 缓解                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 坐标系换算错（整只反了 / 手臂反向）                      | ~~中~~ 已解决 | M0 的「identity 即正确」是误判（只看腿/躯干，旋转几乎只绕 X）。实测 Unity↔VRM 必须换算（旋转 y/z 取反、位移 x 取反），已固化在导出器 `CurveRec.Write`，bundle v6；症状清单与骨骼对照表见 §6.6 / §10 M3.5                                                                                                            |
| additive 参考姿势取错（手臂比 Unity 多转）               | ~~中~~ 已解决 | 参考是「clip 自己的第 0 帧」，不是骨架 bind pose；拿 bind pose 当参考会让呼吸层把「手臂比 bind 多转的 16.7°」整段加到 base 上（实测多转 53.8°）。已改 `blendAdditive`（预乘增量 + 按 clip 缓存第 0 帧），逐骨骼对账 ≤1.47°，见 §6.4 / §10 M3.5 补记                                                                  |
| VRM 导出裁掉了未激活的换装件                             | 中            | M0 就核对 `khr_hat` / `khr_shoes` / `khr_bikini` / `khr_bag` 存在；缺失则调 Mochiya 导出设置重导                                                                                                                                                                                                                     |
| 材质属性名对不上 lilToon uniform                         | 中            | 写前查 `lilToonProperties`，未命中计数并在面板列出；不静默、不替换材质                                                                                                                                                                                                                                               |
| ~~`setPlayableWeight` 未生效~~                           | —             | M3 已接（含 `blendDuration` 淡入），调试台可实时改五个播放层权重                                                                                                                                                                                                                                                     |
| FX 层按文档顺序叠加会压死人形骨骼                        | 高            | 已按实测改成「FX 不写人形 transform」（§6.4）。若将来换头像、其 FX 层确实需要驱动骨骼（例如坐姿在 FX 里裁），要用 `fxHumanoidWrites` 对照复核                                                                                                                                                                        |
| 四元数分量各自插值导致关节抖动                           | 高            | 导出器按时间轴合并 + 单位化；单测钉住「两关键帧中间值模长为 1」                                                                                                                                                                                                                                                      |
| 68 MB VRM 首屏卡顿                                       | 高            | 已有分帧预热方案；加载遮罩不撤                                                                                                                                                                                                                                                                                       |
| bundle 体积失控                                          | 低            | 常量曲线压缩 + 单文件上限 8 MB；超了按 playable 分片                                                                                                                                                                                                                                                                 |
| 14 个镜像 state 行为不对                                 | 低            | 跑镜像 state 时姿态会左右翻转；第一版按非镜像播并计数，需要时再实现（换算已在导出侧统一，层内不必再动）                                                                                                                                                                                                              |
| 表情锁 / 眨眼两套系统打架                                | 中            | `vrc.*` 独占给 `expressionManager`；`BLINK` 层若用 `eye_blink`（非 `vrc.*`），面板覆盖层要能屏蔽                                                                                                                                                                                                                     |
| mask 是否也该挡住 blendShape / 材质曲线                  | 中            | 目前只挡 transform / 骨骼通道（`morph` / `mat` 一律放行）。AvatarMask 的 UI 只有 humanoid 与 transform 两段，但 Unity 内部是按「曲线绑定的 transform 路径」筛的，理论上会连 blendShape 一起挡。koharu 只有 `fx/ACTION` 带 mask 且它不写 morph，验收项不受影响；真机对照时用「ACTION 层播放带表情的动作」这条路径复核 |
| `FreeformCartesian2D` / `SimpleDirectional2D` 走兜底算法 | 低            | 本项目 6 棵树里没有这两种（3 棵 Simple1D + 3 棵 FreeformDirectional2D），兜底会自己报 `tree:<type>` 计数                                                                                                                                                                                                             |
| Unity MCP 只用于导出，不进构建                           | —             | 运行时与页面不得引用任何 `D:\` 路径；CI 不依赖 Unity                                                                                                                                                                                                                                                                 |

---

## 13. 验证清单

```bash
pnpm lint && pnpm typecheck
pnpm test                      # 208 passed / 1 skipped，其中 tests/model 26 条
docker compose up -d --build next-frontend   # http://127.0.0.1:3000/experience/model
```

人工检查（对照 Unity 里同一套参数）：

- [x] 帽子 / 鞋 / 包 开关互不影响；`BIKINI_ENABLE` 会把鞋切成凉鞋（M2 无头实测）
- [x] `BLUSH_TOTAL` 滑杆 0→1 有连续渐变（材质 `_Color2nd` 的 alpha 精确跟随）
- [x] 0 权重 GATE 层生效（`GestureLeft=3` → `EM_EMOTE_SELECT_L=3`）
- [x] 默认姿势与 Unity idle 一致（`Base Layer/Standing` 提供静态站姿，`Upright=1` / `Grounded=1` 缺一不可；`TrackingType` 保持 Unity 默认 0）
- [x] 站姿有呼吸、书默认隐藏、手臂/手/翅膀角度对（M3.5，bundle v6 坐标换算 + additive 待机 + `defaults.active`）
- [x] 8 个手势左右手都对，松手后完整回到 idle（14 次切换，32 根手骨最大夹角 2.58°；残余来自呼吸，非残留旋转）
- [x] `setPlayableWeight` 接通（84 条）：带 `blendDuration` 时线性淡入，`Action` 表情期间 1→0→1
- [ ] 切换开关时层权重淡入目视无闪跳（M4 用真实表情流程复核）
- [ ] 表情面板选中的 morph 不被 Animator 覆盖回去
- [ ] 眨眼 / 口型正常，与表情面板不叠两套
- [ ] 状态检查器显示的 state 与 Unity Animator 窗口一致
- [x] 换模型不改代码（`?avatar=eku`，bundle v6）：常用区有内容、分组正常、`missing* = 0`、`Voice` 缺失时不渲染（M5.1）
- [x] 滑杆能扫 33 ms morph 剪辑（`BreastSize` / `Thigh` 走 Motion Time，v8）
- [x] 口型跟随 `Viseme`（0/1/6/10/14 → sil/pp/kk/aa/ou，v8 `lipsync`）
- [x] AFK 全流程：`AFK` 开 → Action 层 `AFK_Intro → AFK → AFK_Loop`，关 → `WaitForActionOrAFK` 回站姿；
      与 Unity 同刻采样对账，Hips/Chest ≤ 2°、Spine/Head 个别帧 ≤ 8.6°（间隔一帧），Hips 位移逐轴一致
- [x] 未支持曲线计数与导出器统计一致（`missingNode/missingMorph/missingMaterial = 0`；`ignored` 已无 `setPlayableWeight`）
- [x] 功能轮盘（v9 `menu`）：根页 → 子页 → Toggle/径向滑杆写参数 → Esc 关闭；
      无 menu 的 bundle（koharu）不显示轮盘入口（M5.3）
- [x] 轮盘等分布局：返回固定顶部，选项数 + 1 等分（2→3 等分 / 5 项→9 等分），最多 9 等分；
      根页内置「基础选项」，头像高度 / 重置模型 / 重置高度 / 释放姿势占位（M5.4）
- [x] 鼠标圆圈跟随 + 扇区悬停高亮 + 点击触发（M5.4）
- [x] 调试面板默认收起，齿轮 / Alt+D 打开并持久化（`mahiro:model:debug`）（M5.3）
- [x] 假弹簧根骨（stiffness 0 且无重力，kipfel `Hair_Back`）按刚性锚点跟随父骨骼，AFK 不发散（M5.5）
- [x] 轮盘贴画布右下角（入口按钮上方），无遮罩、不挡模型，窄屏回退居中弹窗（M5.6）
- [x] 初始镜头按模型可见包围盒自适应距离（竖向 ~84%），大小模型取景一致（M5.7）
- [ ] 中端独显 60 fps，集显 ≥ 30 fps（当前 60 fps / 276 槽 / 39 层）

---

## 14. 明确不做

- 不把 `.controller` / `.anim` 的 YAML 解析搬进浏览器（哈希属性名、枚举数字、GUID 引用三处不可靠）。
- 不实现 Unity IK Pass、AnimationEvent、Timeline、VRC PhysBone 的参数驱动（spring bone 仍由 three-vrm 负责）。
- 不做 `TrackingControl` / `LocomotionControl` / 音频 / 抛掷道具。
- 不改 `backend-go/`、`viewer_models`、R2 路径；lab 只用站内相对路径。
- 不做移动端适配、不做多模型在线切换（一次一个 bundle）。
- 不在这一版做"发布到线上"，本地加载 + IndexedDB 缓存即可。
