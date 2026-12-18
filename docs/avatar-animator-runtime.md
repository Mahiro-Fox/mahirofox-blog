# 网页端 Unity Animator 运行时开发计划

## 1. 目标与进度

在浏览器中按 Unity 控制器还原 VRChat 头像的站姿、手势、表情、口型、换装及物理。以同一模型、相同参数和相同采样时刻对照 Unity，禁止按模型名写运行时分支。

- **M0～M5 已完成**。支持 Unity 导出、五层播放栈、约束、功能轮盘和调试面板。
- **M6.0～M6.8 已实现**。已重构姿势对照、人形烘焙、状态机、混合、约束、VRM 调度和绑定缓存。M6.8 性能收益待实测。
- **M7.0～M7.6.1 手测通过，M7.7 已实现，待 Unity 联调**。Salt 初始眼部扭曲已修复，曲线首键之前保持首值。
- **M8.0～M8.4 手测通过，M8.5 已实现，待手测**。下一步为 M8.6 Kaguya 适配。

## 2.1 M7 Modular Avatar 兼容性

M7.0 按 Modular Avatar 1.18.7 和 NDMF 1.14.8 的接口实现。Raw 手动合并仅覆盖部分 Merge Animator 场景，见 §5。

在临时头像副本上调用 NDMF 的 VRChat 构建流程，从处理后的 Avatar Descriptor 读取控制器、菜单和参数。浏览器继续消费 Bundle 与 VRM。先验证现有 VRM 的绑定，再让两份资产从同一副本导出。

| 阶段 | 优先级 | 交付与验收 |
| --- | --- | --- |
| M7.0 构建验证 | P0 | 在副本上调用 `AvatarProcessor.ProcessAvatar`，确认 VRChat 平台与实际执行的插件。验证成功、失败和重复导出都能释放本次临时资源，原 Prefab 和上次有效产物保持不变。 |
| M7.1 控制器 | P0 | 读取 Merge Animator、Merge Blend Tree 和 Override 处理结果。核对层顺序、空层索引、权重行为、Write Defaults 与片段引用，验证手势能联动表情和耳尾。 |
| M7.2 菜单与参数 | P0 | 导出 Menu Installer、Menu Item、Parameters 的最终结果。核对嵌套菜单、自动生成及重命名参数、类型、默认值和同步标记。验证开关与滑杆写入正确参数，重载按 `saved` 恢复，重置回默认值。 |
| M7.3 配件与塑形 | P0 | 支持 Object Toggle、Shape Changer、Blendshape Sync。分别处理 GameObject 激活与 Renderer 启用状态，验证默认显隐、反复换装、身体与服装联动及恢复。 |
| M7.4 兼容性诊断 | P0 | 对比构建前后的 MA 组件、层、参数和菜单数量。逐项报告悬空菜单参数、缺失或歧义路径、Morph、材质及未支持曲线，定位到控制器、片段和目标。 |
| M7.5 材质切换 | P1 | 支持 Material Setter、Material Swap 生成的对象引用曲线。建立材质资源与网格槽位映射，验证切换、恢复和缺失资源提示。 |
| M7.6 统一导出 | P1 | 共用一次 NDMF 构建，生成匹配的 Bundle、VRM 和诊断报告，生成失败保留旧配对。 |
| M7.6.1 导出器独立化 | P1 | 内置头像转换、VRM 1.0 和 lilToon 序列化源码。直接注册动画材质，移除 Mochiya 插件依赖、临时 MaterialSetter 和 VRM 二次改写。 |
| M7.7 骨架与物理 | P1 | 对照 Merge Armature、Bone Proxy、Scale Adjuster 处理后的节点路径、蒙皮、缩放、约束和弹簧。验证衣服跟随、挂件位置及 AFK 往返。 |

### 导出模式与验收边界

- **Auto** 检测到 MA 且 NDMF 可用时执行构建，否则使用 Raw 并说明原因。**NDMF** 强制构建，依赖缺失或构建失败时报告错误。**Raw** 保留原始预制体读取与现有手动合并，供旧工程和对照使用。
- NDMF 成功后跳过手动合并，防止重复添加控制器。构建错误不得静默降级。检查其他插件和优化步骤是否改写网格或路径，VRCFury 兼容性单独验证。
- 统一导出使用同一构建副本。若配件被裁剪、节点移动或网格合并，核对诊断报告与网页实际绑定。缺失目标不能计为通过。
- Chibi_Eku 首轮验收按 §5 的手势参数和动作核对，再验证 MA 子菜单、配件开关及重载。构建后层数只作为诊断线索，最终以实际状态和画面为准。

### M7.0 Unity 验收

同步完整导出器目录（含 `Exporter.Ndmf.cs`），在编辑模式下选中导出配置。旧配置默认为 Auto。

1. 选 Chibi_Eku，连续两次点击「验证构建（不写 Bundle）」。应显示 NDMF、VRChat、MA 组件和执行步骤，Console 可核对 `MergeAnimatorPluginPass`、`MenuInstallPluginPass`。对比两次层数和参数数量。验证统计包含空层，导出结果会移除空层。
2. 切换 Raw 对照，再以无 MA 组件的头像验证 Auto 说明回退原因。无 NDMF 的工程强制选择 NDMF 应报错。验证不应改动旧 Bundle。
3. 正式导出后重复导出，对照源 Prefab 与场景，检查未遗留 `Assets/AvatarRuntimeBuild_*` 和输出临时文件。构建失败时核对旧文件哈希未变。NDMF 构建会运行项目注册的其他插件，检查执行记录与错误报告。

### M7.1 合并控制器验收

- Chibi_Eku 的 M7.0 NDMF 样本有 49 个非空 FX 层、17 棵树（含 2 棵 Direct）、20 条层权重行为。静态核对未发现悬空片段或越界权重目标。构建配置可改变这些数量。
- 同步导出器后选 Auto 或 NDMF 重新导出 v11。检查 `MMDRelay` 含写入 `__MA/Internal/MMDNotActive` 的常量 1 曲线，常规播放时 MMD Control 不应因参数缺失而进入 MMD。两组同名 FX 层可按原索引分别独奏。
- 右手、GestureLock 和 FaceSet_L 归零。左手 2 → 4 → 7 → 0 应依次微笑、眨左眼、抬耳摇尾、恢复。检查 §5 的参数链，再切换 AFK 并退出，确认权重恢复。同步层目前读取有效片段和行为，独立时钟对同步时长的还原待对照。

### M7.2 菜单与参数验收

- Bundle 仍为 v11。导出 NDMF 构建后的菜单与最终参数名，无菜单时用可选字段 `expressionParams` 保留声明。轮盘按表情参数类型和默认值初始化，控制器保留运行时类型。
- 有声明时只恢复 `saved=true` 的用户输入，`synced` 独立保留。旧包缺少声明时回退到非内置控制器参数。退出子菜单或结束摇杆操作时释放临时主参数。
- Chibi_Eku 重置后检查 `ContactType=1`，进入 Ochibichans_Addmenu → Hyozyo Menu，切换 egao 1 和 doya 2，确认 `Hyozyo` 互斥。拖动滑杆，对照调试面板核对目标参数与数值。
- Salt 同时切换 Hair → Bangs_Long 和 Hoodie，刷新后仅 Hoodie 保留。重置后再刷新，两者均回默认值。

### M7.3 配件与塑形验收

- 用 Auto 或 NDMF 重新导出 v12。Object Toggle、Shape Changer、Blendshape Sync 通过构建后的开关、代理参数和各目标曲线播放。不同渲染器的同名形状独立绑定，只有构建结果指定的目标参与联动。
- Salt 重置后反复切换 Hoodie、Shorts、Socks。观察衣物、内搭与身体遮挡是否同步，恢复后检查肩臂、膝盖和脚部。切换手势及重置后不应残留隐藏部位。
- eku 把 Thigh 从 0 拖到 1 再回到 0.5，核对 Body_base、Knee_Socks 和 Spats 同步变化。另用带 Renderer 开关的配件确认禁用父渲染器保留子件，关闭父对象隐藏整组。

### M7.4 兼容性诊断验收

- 用 Chibi_Eku 或 Salt 重新导出。对照 Unity 摘要与网页调试面板的「兼容性诊断」，核对构建模式、MA 组件、控制器层（含空层）、Animator 参数、菜单页、控件和表情参数。
- 按类别筛选、搜索并下载完整 JSON。报告扫描全部片段及静态绑定，片段问题列出引用控制器、层索引和状态。当前帧计数只反映正在写入的曲线，两者数量可能不同。
- 用旧包检查缺少构建数据时的提示。用错配的 Bundle 和 VRM 检查缺失路径及形状，切回正确配对后报告应刷新。

### M7.5 材质切换验收

- 用含 MA Material Setter 或 Material Swap 的模型重新导出 v13。检查 Unity 摘要中的材质资源和切换曲线数，反复切换轮盘、重置并切换单片段，检查同一渲染器的其他槽位和共享原材质的网格不受影响。
- 运行时复用 VRM 内具名材质，包含未挂到初始网格的材质。Bundle 不嵌入贴图。缺失、重名或槽数不一致时检查兼容性报告，核对路径、槽号、材质名和片段。缺失引用回退默认材质，显式空引用仅隐藏对应槽。

### M7.6 / M7.6.1 统一导出与独立化验收

- 移除旧 Mochiya Avatar Tools 后，将 `tools/unity-avatar-exporter/` 完整同步到 `Assets/Editor/unity-avatar-exporter/`，包括 `Vrm/` 下的程序集定义、Shader 和 MIT 许可。保留 UniGLTF、UniVRM（本机均为 0.131.2）与 Unity Newtonsoft JSON。仅需 Bundle 且未装 UniVRM 的工程可同时省略 `Exporter.Mochiya.cs` 和 `Vrm/`。
- VRM 模块改编自 Mochiya Avatar Tools `c3745f3c01`，沿用原命名空间和 `MOCHIYA_materials_liltoon` 扩展。只处理头像，初始显隐和 MA 控制由 Bundle 还原。未提供作者时 VRM 作者写入 `Unknown`。
- 统一导出只执行一轮 NDMF，发现未处理的 MA 组件就停止。无 MA 可选 Raw。在人形烘焙前复制静止姿势，直接将动画独有材质追加到 UniVRM 材质表。不可读网格只重导入临时副本。
- 三文件先暂存，检查 VRM 结构并输出构建对照、转换警告（`vrmConversion`）、绑定问题及两份资产的 SHA-256。结构损坏或生成失败会停止发布。替换异常时逆序回滚，回滚失败保留恢复目录。多文件替换不保证断电原子性。
- Chibi_Eku 测手势、耳尾与嵌套菜单，Salt 测眨眼和换装。另用含材质替换的头像核对动画独有材质。成功后用带 MA 的头像改选 Raw 再统一导出，预期失败且三份旧文件不变。

### M7.7 骨架与物理验收

- 完整同步导出器（含 `Exporter.RigAudit.cs` 和 `Vrm/`），用 Auto 或 NDMF 统一导出。Bundle 仍为 v13。诊断报告的 `build.rigInputs` 记录三类 MA 组件宿主路径，合并或销毁后标记 `removedOrMerged`，实际绑定以构建后的骨架为准。
- `rig` 对照静止姿势、蒙皮关节顺序、逆绑定矩阵、缩放代理、约束路径和转换后的弹簧链。核对 `skinJoints` 与 `inverseBindMatrices`、`springs` 与 `vrmSprings`，查看 `issues` 和 `vrmConversion`。未转换的 PhysBone 预设不会计入弹簧链，仍需检查转换警告。
- Chibi_Eku 反复换装、抬手、进入并退出 AFK，核对袖口跟随、挂件位置和耳尾回弹。Salt 或 Plum 检查显式 `TargetTransform` 的约束。网页求解 Parent、Position 和 Rotation，Aim、Scale、局部求解与世界冻结仍有兼容性提示。
- 单独在测试副本被蒙皮引用的前臂骨上添加 MA Scale Adjuster，设为 (1.1, 1, 0.9)。对照 Unity 检查缩放和旋转，`rig.scaleProxies` 应显示相同缩放和非零 `skinSlots`。Scale Adjuster 通过蒙皮代理生效，独立于 VRC Scale Constraint。

## 2.2 M8 交互系统

在功能轮盘的「基础选项」中提供交互模式，可分别开关 Clickable Contacts 和动骨拖拽。暂不实现 Pose Avatar。旧 Bundle 缺少交互数据时保留原有播放和相机操作。

| 阶段 | 交付与验收 |
| --- | --- |
| M8.0 交互数据导出 | 从构建副本导出 Contact Receiver 的节点、形状、偏移、标签、启用状态、接收类型和参数，以及 PhysBone 的骨骼链、抓取权限、半径、拖动系数、角度限制和参数名。核对 VRM 节点映射。 |
| M8.1 交互模式 | 接入轮盘开关和鼠标射线拾取。命中可交互区域时接管左键，拖动空白处仍可旋转相机。松手、失焦、关闭模式或切换模型时释放输入。 |
| M8.2 Clickable Contacts | 支持 Constant 持续触发、OnEnter 单次触发、Proximity 深度映射。按接收器配置写入 Animator 参数。用 Chibi_Eku 验证点击头部触发 `Head_Contact`，移开或松手后恢复。 |
| M8.3 动骨拖拽 | 拾取允许抓取的耳朵、尾巴和头发等骨骼链。将鼠标移动映射到三维目标，保持骨段长度并遵守角度限制，禁止抓取的骨骼不响应。 |
| M8.4 物理与动画交接 | 协调 Animator、拖拽和弹簧求解，更新抓取相关参数。验证手势动画期间拖动耳尾，松手后自然回弹，无跳变或残留偏移。 |
| M8.5 交互诊断 | 调试面板可视化接触区域、可抓取骨段和当前命中目标，显示参数变化及路径缺失、歧义和未支持配置。 |
| M8.6 Kaguya 适配 | 先对照原控制器定位差异，再在副本上评估 AFK、镜像和嵌套 BlendTree 的简化方案。对照相同输入下的状态转移、参数与画面，确认行为等价。 |

### M8.0 统一导出验收

- 完整同步导出器（含 `Exporter.Interactions.cs` 和 `Vrm/`），用 Auto 或 NDMF 统一导出 Chibi_Eku。检查 v14 的 `interactions.contacts` 中 `Head_Contact` 为 Proximity，含 Hand、Finger 标签，允许他人、不允许自己。
- 检查 `interactions.physBones` 中耳尾链的关节顺序、抓取权限和半径。对照诊断报告的 `interactions`、`rig` 和 `issues`，排查缺失、歧义、未映射及弹簧顺序不一致。
- 网页加载新包和旧包。Chibi_Eku 右手归零，左手依次切换 2、4、7、0，确认微笑、眨眼、抬耳摇尾和恢复。

### M8.1～M8.2 鼠标接触验收

- 在播放栈模式打开「功能轮盘 → 基础选项 → 交互模式 → 点击接触」，关闭轮盘。鼠标作为他人，默认不限标签，可点「接触标签」循环筛选。只在按下时命中有效区域才接管左键。空白旋转、右键平移和滚轮缩放应保持正常。
- Chibi_Eku 关闭 AFK，按住头部，观察 `Head_Contact` 随射线靠近中心升高。超过 0.1 时，`ContactType` 取 1 或 2 分别进入 Relax 或 Angry。移开、松开、失焦、关闭模式、切到单片段或重置后检查无残留。
- `src/lib/model/clickable-contacts.ts` 按接收器体积拾取，不做网格遮挡、速度或人脸模拟。Constant 持续输入，OnEnter 每次进入输入一帧，Proximity 按深度输入。同参数取最大值，仅覆盖 Animator 的读取，不写入保存快照。

### M8.3～M8.4 动骨拖拽验收

- 沿用 Chibi_Eku 的 v14 统一导出。在「基础选项 → 交互模式」开启「动骨拖拽」，关轮盘后从侧面拖耳朵、头发，从背后拖尾巴。左手切到 7 重试，松手后应回到当前抬耳摇尾动作。再切回 0，确认没有残留旋转。
- 同时开启点击接触，重叠位置单击触发表情，移动超过 4 个 CSS 像素改为抓取。验证空白拖动、失焦、关闭交互、重置和切换模型。旧包及禁止抓取的链不接管相机。
- `interaction-input.ts` 共用指针捕获。`bone-drag.ts` 按实际 VRM 父子骨段拾取，沿视平面移动目标，CCD 只改变旋转。用当帧姿势作为角度限制参考，显示时叠加偏移、下帧求值前还原。
- 拖动和释放共用逐节角弹簧，参考 VRM 刚度、阻力和链上深度，独立于原弹簧积分状态。对比拖住尾巴中段停稳后松手和快速横甩松手，检查末段滞后、过冲、衰减及回弹中再次抓取的连续性。
- 有 PhysBone 参数前缀且 Animator 声明对应参数时，抓取临时写入 `_IsGrabbed`、`_Angle`（最大附加转角除以 180°），固定骨长下 `_Stretch`、`_Squish` 为 0。释放时恢复底值。Chibi_Eku 无此参数前缀。

### M8.5 交互诊断验收

- Chibi_Eku v14 在播放栈模式打开齿轮 → 交互诊断。分别开关青色接触区域和紫色可抓取骨段。轮盘交互关闭时仅预览，悬停显示白色，开启后按住头部或拖动尾巴时命中区域变橙。检查节点路径、`Head_Contact` 实时值及释放前后的对照。
- 左手 7 时检查线框跟随耳尾。收起面板后线框消失，鼠标操作仍按轮盘设置生效。兼容性报告支持筛选与导出交互路径、参数、未匹配动骨链和未支持配置。旧包应提示缺少交互数据。

## 3. 架构与边界

- Unity 导出器读取头像，在副本上处理构建与烘焙。禁止修改源 Prefab、控制器和动画资产。
- 网页只加载 `bundle.json` 与 VRM。页面通过 Animator 接口驱动参数和播放，不直接操作状态机内部数据。
- CI 和网页运行时不依赖 Unity。本阶段不改 Go 后端、数据库或 R2 路径，不包含部署。

## 4. 数据契约：`bundle.json` v14

路径：`public/avatar/<slug>/bundle.json`（本地测试用）。
字段名与 `src/lib/unity-animator/types.ts` 一一对应，改字段必须同步改导出器的序列化代码。

运行时接受 `v6–v14`（`MIN_BUNDLE_VERSION = 6`）。v7 的 `constraints` 缺省补 `[]`，
v8 的 `timeParam` / `lipsync` 缺省分别是 `null` / `{ mode: 'None', visemes: [] }`；
v9 的 `menu` 缺省 `null`（无菜单的 bundle 不显示轮盘入口，退回参数分组面板）。
v11 新增根节点浮点参数曲线 `ch=param` 和 Direct 的 `normalizeBlendValues`。参数曲线参与层混合和 Write Defaults，提交后供下一帧状态机读取，不写场景变换。单片段预览跳过参数写入。旧包需重新导出才能补齐缺失曲线。

v12 新增 `defaults.renderer`（MeshRenderer 和 SkinnedMeshRenderer 路径 → enabled）及阶梯曲线 `ch=renderer`。`defaults.active` 补充静态关闭的配件祖先，`defaults.morph` 包含零权重。VRM 缺失构建后的节点或形状时仍无法绑定。

M7.4 向 v12 添加可选诊断字段 `build.mode/before/after`、`layer.controller` 和 `clip.unsupported`。旧包仍可检查已有绑定，无法还原导出时丢弃的曲线。

v13 用 `materials` 的下标标识材质，`-1` 表示空引用。`defaults.materialSlots` 按渲染器路径保存槽位数组。`materialSlot` 的 `target` 是从 0 开始的十进制槽号字符串，`v` 为资源编号。层内选择权重最高的引用，同权重取后者，层间覆盖权重达到 0.5 时切换。

v14 的可选字段 `interactions` 由 `interactions.ts` 校验。组件宿主 `path` 与实际 `root` 均相对头像根，空串指头像本身。`enabled` 为组件开关，`active` 为初始层级激活状态。局部偏移和四元数已换算到 VRM 坐标系。

- `contacts[]` 记录形状、接收类型、标签、权限和参数。`physBones[].allowGrabbing` 保留 SDK 枚举字符串 False / True / Other，Other 时读取 `grabFilter`。
- `physBones[].chains[].spring` 是 VRMC_springBone 弹簧数组下标。`joints` 按 VRM 顺序保存路径，按转换时的深度比例 `ratio` 烘焙半径与角度限制，角度单位为度。合成末端只含路径和 `endpoint: true`。仅 Bundle 或未转换的组件没有对应链，禁止按名称推断。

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

  // 骨骼 rest 由 binder 从 VRM 现场抓，不进文件
  "defaults": { "active": { "khr_hat": true }, "morph": { "Body": { "face_child": 0.451 } } },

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
| `ch`            | `pos`(3) / `rot`(4，四元数) / `scale`(3) / `morph`(1) / `active`(1) / `renderer`(1) / `mat`(1 或 4) / `materialSlot`(1) / `param`(1) |
| `mode`          | `step`（对象、渲染器开关和材质引用）/ `linear` / `cubic`（Hermite，切线在 `i` / `o`） |
| `t` / `v`       | 扁平数组，`v` 按通道元数展开                                                                                                                        |
| `path`          | Unity 里相对 Animator 根节点名的完整路径，逐段匹配 VRM 节点                                                                                         |
| `target`        | morph 名、材质属性名、材质槽号或 Animator 浮点参数名 |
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

播放层引用 AnimatorOverrideController 时，从底层 AnimatorController 读取参数和状态机，
按当前播放层的覆盖表替换状态与嵌套 BlendTree 的片段。未替换的片段保留原绑定。
v10 可选字段 `defaults.morph` 保存预制体中非零的 BlendShape 权重（Unity 权重除以 100），
按渲染器路径和形状名初始化，包含没有动画曲线的静态塑形。旧包需重新导出才能补齐这些数据。

Raw 模式下，`Exporter.MergeAnimator.cs` 收集嵌套预制体上的 MA Merge Animator，目前支持绝对路径追加模式。
按优先级合并到同一播放层，原控制器优先级为 0。覆盖表只作用于自己的控制器。
导出的 `layer.index` 保留合并后含空层的编号，`setLayerWeight.layer` 指向去掉空层后的数组位置。
Chibi_Eku 在 Raw 模式下手动合并的三个控制器共 43 个非空 FX 层（7 + 30 + 6）。NDMF 会加入额外生成层。
默认参数下保持右手归零，左手切到 7 时，`LR Hand Face` 应进入 `L 1 ThumbsUp`，
驱动 `EarParam=2` 和 `TailParam=2`，对应 `Ear/Up` 和 `Tail/Shake`。

- AvatarExporterProfile.cs 和 AvatarExporterProfileEditor.cs 分别定义配置资产和 Inspector。
- Exporter.Mochiya.cs 管理可读网格副本，Vrm/ 负责头像、表情、物理与材质导出，Exporter.VrmDocument.cs 只读核对 VRM，Exporter.UnifiedReport.cs 生成报告，Exporter.Unified.cs 负责暂存、发布与回滚。
- Exporter.cs 负责菜单、导出流程与播放层参数。两个 partial 文件 Exporter.Expressions.cs 和
  Exporter.Playables.cs 分别写表情菜单与口型、播放层与动画片段。
- GraphData.cs 定义状态机数据结构，GraphReader.cs 读取控制器。
- ExportContext.cs 管理资源注册与默认值，HumanoidBaker.cs 烘焙人形动画，CurveRec.cs 合并并写出曲线。
- ConstraintReader.cs 读取约束，VrmAxis.cs 转换坐标，JsonWriter.cs 写 JSON。

**用法**（`Tools` 下只剩这一个菜单）：`Tools → Avatar Runtime → Create Exporter Profile`

1. （可选）在 Project 里选中头像 prefab，执行菜单，得到 `AvatarExporter.asset`，建在选中项所在目录。
2. 打开该资产，把 prefab 拖进 Inspector 顶部的虚线框（或点下面 object 字段右侧的圆点选）。
3. 点「统一导出 Bundle + VRM + 诊断报告」，在 Unity 工程根目录生成同名的 `.bundle.json`、`.vrm` 和 `.diagnostics.json`。仅更新动画时可点「仅导出 Bundle」，此时旧报告的哈希不再对应新包。
4. 网页可同时拖入三份文件，报告留作本地核对。部署时将 `<名字>.bundle.json` 和 `<名字>.vrm` 一起放到 `public/avatar/<名字>/`。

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
  v11 按每棵树的 `normalizeBlendValues` 决定是否在该级归一化。旧包缺省保持各分支独立权重。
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
  `active` / `renderer` / `mat` / `materialSlot` 通道没有增量语义，退回 override。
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
- `morph` / `mat` 通道不受 mask 影响（待复核，见 §8）。
- koharu 里只有 4 个层带 mask：`additive/Idle`（49 骨骼）、`gesture/Hand L,R`（各 15 指骨）、
  `fx/ACTION`（53 骨骼 + 47 路径，`khr_OnlyWing` 其实勾满了 13 个 humanoid 部位）。
  `ACTION` 的 146 个 state 里只有 9 个碰到被挡路径（书 + `PB_outer` 发束），都是弹簧骨。

**播放层权重（`setPlayableWeight`）**在本里程碑接通：`VRCPlayableLayerControl` 的 84 条行为写的是
「整个播放层」的权重（`Action` 在表情期间压 0、结束放回 1），带 `blendDuration` 时按时间线性淡入。
控制器内层权重通过 `setLayerWeight` 按层索引设置。

### 6.5 writeDefaults

koharu / kipfel 的 state 全为 WD OFF，这条路径只在 eku（117 个）/ kaguya（126 个）上生效。
**WD 是「离开状态时写回」语义，不是「当前状态每帧持续写默认值」**：

- 离开 state A 进入 state B（B 的 WD 为 ON）时，把「A 的 motion 写过、B 不写」的槽位写回静止值。若下层本帧已写入显隐、形状或参数，则让下层结果直接生效。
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
- 材质引用先按槽位切换，再以 `LilToonMaterial.setProperty(name, value)` 写数值属性。同时参与引用切换和属性动画的槽位使用独立副本。
- `active` 修改节点的 `visible`，影响整棵子树。`renderer` 只清空或恢复当前渲染器所属网格的 `layers.mask`，不影响独立子件。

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
  写入后立即刷新依赖子骨的世界矩阵。无环约束按依赖顺序执行一次，环形组独立迭代。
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

### 6.8 VRM 实例与写入顺序

每次加载独立解析场景和骨架。按 §6.1 推进子系统，动画写入旋转时暂停对应普通弹簧，释放后重建积分点。切换单片段和播放栈时清除残留姿势、约束和口型。轮盘通过参数驱动动画。

## 7. 加载与代码位置

| 路径 | 职责 |
| --- | --- |
| `tools/unity-avatar-exporter/` | Unity C# 导出器，手动同步到工程的 Editor 目录 |
| `src/lib/unity-animator/` | 契约、控制器求值、绑定、约束与诊断 |
| `src/lib/model/` | VRM 实例、物理调度、轮盘、参数和 IndexedDB |
| `src/app/[lang]/(bare)/experience/model/` | 模型加载、画布、交互与调试面板 |
| `public/language/experience/model/locale.json` | 中英文文案 |
| `tests/unity-animator/`、`tests/avatar-lab/` | 核心运行时及页面逻辑测试 |

页面支持后台模型列表和本地拖入 JSON + VRM。远端缓存按模型 ID 和 `assetsVersion` 区分，解析成功后成对保存 JSON 与 VRM，参数快照按 JSON SHA-1 匹配。更新远端资产后手动提升版本。调试时检查 `model.tsx` 中的开发入口与缓存绕过开关。

## 8. 验证与遗留项

本地样本放在 `public/avatar/<id>/{bundle.json,<id>.vrm}`。在 Unity 选中导出配置，执行 `Tools → Avatar Runtime → Capture Controller Poses`，将基准保存到 `.fixtures/avatar/<id>.poses.json`。更换预制体或控制器后重新采集。

```powershell
pnpm avatar:diagnose
pnpm avatar:diagnose koharu eku kipfel --strict
pnpm avatar:diagnose koharu --reference D:/captures/koharu.poses.json
```

- **姿势对照**。基准 v1 以 60 Hz 回放独立 Base 和 Gesture 控制器，默认告警阈值为 1° 和 1 mm。缺少基准时仅做结构诊断。FX、换装、约束及物理需另行验收。
- **交互回归**。核对默认站姿、左右手 0～7、松手恢复、配件互不干扰、权重淡入、表情与眨眼口型、AFK 往返、单片段切换和调试状态。复核 AvatarMask 对形状与材质的影响、镜像动作及未支持约束。
- **性能对照**。目标为中端独显 60 fps、集显至少 30 fps、参数响应小于 100 ms。固定环境对比 M6.7 与 M6.8，Koharu 待机和行走各预热 10 秒，再录制 15 秒，重复三次取中位数，比较 `updateStack` 耗时、长帧、分配量和 GC。
- **范围外**。Unity IK Pass、AnimationEvent、Timeline、TrackingControl、LocomotionControl、音频和抛掷系统暂不实现。M8 的接触交互限于鼠标触发接收器，暂不模拟头像间的自动碰撞。
