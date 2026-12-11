# Unity / VRChat Avatar → 网页端技术架构

基线提交：`ea9cc98`（fix：兼容旧版表情动画）。本文只描述该提交时的实现。

早期关于 lilToon 导出细节与踩坑另见 [`eku-liltoon-web-preview.md`](./eku-liltoon-web-preview.md)（那篇以 FBX → GLB 路线为背景，部分结论已被 VRM 路线取代）。

---

## 1. 一句话概括

Unity 里的 VRChat 模型不直接搬进浏览器，而是拆成**三类资产**分别导出：`VRM`（本体 + 骨骼 + 弹簧骨 + 表情通道）、`VRMA`（身体动画，只有 humanoid）、`.anim`（Unity 表情动画，运行时解析成表情预设）。浏览器端用 three.js + `@pixiv/three-vrm` 重放，按钮、部件、表情、拖拽全部由一份 `viewer_models` 配置驱动。

```
┌──────────────────────── Unity / VRChat 工程 ────────────────────────┐
│  Avatar.fbx / prefab                                                │
│    ├─ 本体导出  UniVRM / Mochiya → Avatar.vrm                        │
│    ├─ 身体动画  Unity VRM 插件 → xxx.vrma（仅 humanoid 骨骼）        │
│    └─ 表情动画  Animation 文件夹 → *.anim（blendShape 曲线）         │
└──────────────────────────────┬──────────────────────────────────────┘
                               │ 上传
                    ┌──────────▼──────────┐
                    │  Cloudflare R2      │
                    │  uploads/model/<slug>/{<slug>.vrm,
                    │    animation/*.vrma,
                    │    expression-presets/*.anim}
                    └──────────┬──────────┘
                               │
        ┌──────────────────────┼───────────────────────────┐
        │  PostgreSQL          │                           │
        │  viewer_models  ─────┤  Next Server Component    │
        │  (url / parts /      │  getPublicViewerModels    │
        │   animations / …)    │  getExpressionPresets     │
        └──────────────────────┘                           │
                               │                           │
                    ┌──────────▼──────────┐                │
                    │ three.js (R3F)      │◄───────────────┘
                    │ GLTFLoader + VRM    │   fetch .vrma / .anim
                    │ + three-liltoon     │
                    └─────────────────────┘
```

---

## 2. 资产侧：Unity 里需要导出什么

### 2.1 VRM 本体

- 用 UniVRM / Mochiya Avatar Tools 导出 **VRM**（不是裸 GLB），因为后面四件事都依赖 VRM 的结构信息：
  - `humanoid` 骨骼表：VRMA 重定向、`pivotNode` 查找、朝向修正都靠它；
  - `springBoneManager`：头发 / 尾巴 / 耳朵的物理，浏览器端由 three-vrm 接管；
  - VRM Expression + BlendShape：表情通道；
  - VRM meta（`metaVersion`）：决定朝向是 `0`（面向 -Z）还是 `1`（面向 +Z）。
- **lilToon 材质**：必须走 `Mochiya → Export GLB or VRM with lilToon…`，导出器把材质参数写进 `MOCHIYA_materials_liltoon` 扩展；直接 UniVRM 导出只剩 PBR，卡通分层与描边全部丢失。导出器只接受固定着色器变体，遇到 `lilToonFakeShadow` 这类专用变体会直接中断导出。
- 贴图与几何建议按需再压：运行时已挂 `KTX2Loader`（`/basis/` 自托管转码器）与 `MeshoptDecoder`，所以支持 KTX2 贴图 / meshopt 压缩几何的 VRM 可以直接吃。

### 2.2 身体动画：VRMA

- 用 Unity 的 VRM 插件导出 `.vrma`。**它只包含 humanoid 骨骼**，这是后面一系列补偿措施的根因。
- 表情、非 humanoid 骨骼（头发、翅膀、饰品）都不会进 VRMA，需要在 `viewer_models.animations` 条目里手工补：
  - `expressions`：`{ "blink": 1 }` 这种 VRM Expression 名 → 0~1，动画生效时由 `expressionManager` 设置；
  - `boneRotations`：`{ "Hair_Back.001": [0, 0, 0] }`，写的是 Unity 的 `localEulerAngles`（度），运行时逐帧覆盖到同名骨骼。

### 2.3 表情：Unity `.anim` → 表情预设

`src/lib/experience/unity-facial.ts` 直接解析 `.anim` 的 YAML，`m_FloatCurves` 条目按两种写法切块（`- serializedVersion: 2` 与 `- curve:` 嵌套写法），只取 `attribute: blendShape.<morph>`：

- 每条曲线取**第 0 帧**权重，`/100` 转成 0~1，`<= 0.005` 丢弃；
- 一整份 `.anim` 合并成一个预设，名称取文件名；
- 第 0 帧之后仍有变化时会被标记（`animated`），这类动画只能还原静态姿势。

构建期脚本 `scripts/facial-presets.ts`（`pnpm facial-presets <目录> [输出文件]`）可以离线烘焙成 JSON 放到 `public/expression-presets/*.json`，用于排查；**线上默认不用它**，而是让页面按 R2 目录现场解析（见 4.2）。

### 2.4 部件显隐

VRChat 的换装开关在网页端**不靠动画驱动**，而是在配置里声明「部件 → 网格节点名」，运行时只改 `object.visible`：

```json
{ "id": "hoodie", "nodes": ["Hoodie"], "defaultShow": false }
```

`nodes` 用 Unity 里 Mesh 的节点名，必须与 VRM 里导出的节点名一致（three 给重名节点加 `_1` 后缀时，原始名在 `userData.name`，运行时会同时比对两者）。

---

## 3. 存储与分发约定（R2）

```
uploads/model/<slug>/<slug>.vrm                       # 本体
uploads/model/<slug>/animation/<name>.vrma            # 身体动画
uploads/model/<slug>/expression-presets/<name>.anim   # 表情预设
```

- 数据库与页面里保存的都是 `/uploads/...` 这种**桶内相对路径**，运行时拼 `NEXT_PUBLIC_UPLOADS_ORIGIN` 得到 CDN 绝对地址。
- R2 的 CORS 必须放行站点域名（本地开发再加 `http://localhost:3000`）。
- 站点 CSP（`src/config/csp.ts`）额外放行 `blob:`（GLTFLoader 读内嵌贴图、KTX2 worker）与 `data:`（three 的 MikkTSpace wasm），否则会表现为「模型加载成功但材质／贴图全白」。

---

## 4. 服务端：配置存哪、怎么读

### 4.1 `viewer_models` 表

Go 侧 `backend-go/internal/model/viewer_model.go`，JSON 结构与前端 `src/lib/experience/viewer-model-types.ts` 一一对应（两份定义，字段名必须保持一致）。

| 列                               | 说明                                                        |
| -------------------------------- | ----------------------------------------------------------- |
| `slug`                           | 对外 id，同时是 R2 目录名                                   |
| `name`                           | 界面显示名                                                  |
| `url`                            | VRM 地址（`/uploads/model/<slug>/<slug>.vrm`）              |
| `thumbnail_url`                  | 后台列表缩略图                                              |
| `rotation_y`                     | 个别导出器面向 +Z 时单独修正；不填按 `metaVersion` 自动判断 |
| `pivot_node`                     | 取景与旋转圆心参考节点，人形模型填 `Hips`                   |
| `interactive_chains`             | 可拖拽的弹簧骨根名前缀，如 `["Tail","Ear","Hair"]`          |
| `parts`                          | jsonb，部件显隐配置                                         |
| `animations`                     | jsonb，`{name,url,expressions?,boneRotations?}`             |
| `presets_url` / `presets_prefix` | 表情预设来源，二选一（CDN JSON 或 R2 `.anim` 目录）         |
| `enabled` / `sort_order`         | 公开接口过滤与排序（索引 `idx_viewer_models_enabled_sort`） |
| `assets_version`                 | 预设文件变更计数，用于让前端 SWR 缓存失效                   |

### 4.2 读取路径

- 公开接口 `GET /api/viewer-models`（`middleware.AllowAnonymous()`）→ Server Action `getPublicViewerModels()`；接口失败返回 `null`，页面回退到 `models.ts` 里的 `VIEWER_MODELS` 常量，保证预览器永远有内容。
- 表情预设两条路：
  1. `expressionPresetsPrefix`：Server Action `getExpressionPresets(prefix)` 列出 R2 目录下的 `.anim`（限 `uploads/model/…/expression-presets/`、单文件 ≤ 2MB）并**现场解析**，结果走 SWR 缓存，key 里带 `assetsVersion`；
  2. `expressionPresetsUrl`：直接 fetch 一个静态 JSON（构建期产物）。
- 两者都**只在用户第一次打开表情面板后才请求**，不和模型加载抢带宽。

### 4.3 管理端

页面 `src/app/[lang]/(admin)/admin/experience-models`，数据走 `src/actions/admin/viewer-model-actions.ts`：

- CRUD：`adminGetViewerModels` / `adminCreate` / `adminUpdate` / `adminDelete`，权限 `models:read|create|update|delete`；
- 上传：`adminUploadViewerAnimation`（`.vrma` → `uploads/model/<slug>/animation/`）、`adminUploadViewerExpressionPreset` / `adminDeleteViewerExpressionPreset`（`.anim` → 指定预设目录），权限 `models:upload`；
- `adminBumpViewerAssetsVersion`：改完预设文件自增版本号，让前台缓存失效；
- VRM 本体没有专门的上传入口，文件经 R2 / 文件管理上传后把地址填进表单。

所有写操作都过 `withActionPermission`（内部密钥 → 会话 → 权限 → 限流），成功后 `revalidatePath('/', 'layout')`。

---

## 5. 浏览器端：three.js 运行时

### 5.1 组件树

```
page.tsx (Server Component)
  └─ ModelExperience           客户端壳：模型切换、加载遮罩、工具栏、F 键、移动端判定
       └─ WebGLGuard           WebGL 不可用时降级提示
            └─ ModelCanvas     dynamic(ssr:false)，three 不参与 SSR
                 └─ <Canvas>   R3F：相机、灯光、ACES tone mapping
                      └─ ModelScene  key={modelUrl|animationUrls}，切模型即重建
```

### 5.2 加载链路

```ts
const loader = new GLTFLoader();
loader.register((parser) => enableLilToonVRM(new VRMLoaderPlugin(parser)));
loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
loader.setKTX2Loader(getKTX2Loader(gl)); // 每个 renderer 一个，转码器复用
loader.setMeshoptDecoder(MeshoptDecoder);
```

- 解析结果按 `url|animationUrls` 缓存在模块级 Map 里（存 Promise），切回已加载过的模型不重复下载；失败时删除缓存允许重试。
- 下载进度通过 `onProgress` 回调给加载遮罩。
- 场景加载后统一关掉蒙皮网格的 `frustumCulled`：蒙皮网格的包围球固定在绑定姿势，动画把身体挪走后（Crouching / Prone）相机一贴近就会整块误剔除。

### 5.3 材质与光照

- `enableLilToonVRM` 负责把 VRM/glTF 里的 lilToon 扩展还原成 `LilToonMaterial`；`LilToonRenderer` 在 renderer 上挂 `enableLilToon(gl)` 的租约（描边与附加 Pass），卸载时释放。
- 灯光约定：lilToon 把场景第一盏平行光当主光，所以是 `ambient 0.35` + 主平行光 `1.4` + 冷色补光 `0.5`；`ACESFilmicToneMapping`，曝光 `1.05`。
- 不要再手工把材质替换成 `MeshStandardMaterial` / `MeshToonMaterial`，否则扩展数据白读。

### 5.4 朝向、落地、取景

1. **朝向**：`resolveRotationY` —— VRM 1.0 面向 +Z 不转，VRM 0.x 转 180°，配置了 `rotationY` 则以其为准。
2. **落地**：`Box3` 一次测量并缓存（场景实例会被复用，二次进入时先归零位移再测量），把参考节点中心对到原点、脚底贴到 `y = 0`。
3. **圆心**：`pivotNode` 先查 VRM humanoid 骨骼表，查不到再按名字（精确 → 子串）；都找不到退回整体包围盒中心。
4. **取景**：`frameSubject()` 用 `min(垂直FOV, 水平FOV)` 算距离把**整个对象**（含尾巴）框进视野，同时设置 `near/far` 与 `min/maxDistance`。首次进入固定正面机位，`F` 键 / 重置按钮按当前观察方向重新框住。

### 5.5 动画

- 所有 clip 一次性 `mixer.clipAction(clip).play()`，权重置 0，只给当前 `animationIndex` 置 1 —— 切换动画只改权重，不重建 mixer。
- `animationIndex` 是**完整动画数组的下标**，按钮顺序与之一一对应。

### 5.6 表情（两条互不干扰的通道）

| 通道                         | 驱动者                        | 用途                                   |
| ---------------------------- | ----------------------------- | -------------------------------------- |
| VRM `expressionManager`      | `ViewerAnimation.expressions` | 动画自带表情（如 AFK 闭眼 `blink: 1`） |
| `mesh.morphTargetInfluences` | 表情面板 / 表情预设           | 用户手选的表情                         |

- 建立 morph 索引时跳过 `vrc.*`（由 expressionManager 管），其余名称建 `name → [influences,index]` 映射，同名 morph 分布在多个网格时全部写入。
- 面板切换走目标值 + 指数插值（时间常数 20ms），避免瞬间跳变。
- 面板上存在任意面部 morph 时，暂停当前动画的 `expressions`，否则两套闭眼叠在一起。

### 5.7 弹簧骨

three-vrm 每帧都会重算 springBone，所以对骨骼的任何外部写入都要放在 `vrm.update()` **之后**，并自己维护当前值：

- **静态弹簧骨回绑**：`stiffness` 与 `gravityPower` 都为 0 的关节在 Unity 里是靠动画/父骨骼带动的，浏览器端每帧把局部旋转写回绑定姿势，否则会随世界坐标漂移。
- **`boneRotations`**：`rest * unityQuat`，其中 Unity 左手系转 three 右手系要翻符号 `(x,y,z,w) → (-x,-y,z,w)`；不能直接 slerp 弹簧结果（永远到不了目标），要维护 `WeakMap<bone, quaternion>` 作为当前值。
- **拖拽**（`interactiveChains`）：按根名前缀筛出链根，沿 `joint.child` 串成完整链条；指针按下时对关节线段做射线求最近距离命中，拖动时把骨骼指向指针，并把指针位置写回 spring 的 `_currentTail`（上一帧尾巴保留为速度），松手后带惯性回弹。互动模式期间 `OrbitControls` 被禁用，相机旋转让位给拖拽；按住 `Alt` 临时进入。

### 5.8 部件显隐

只改 `visible`，节点和骨骼都留在场景里，动画不受影响。不用 `getObjectByName`：VRM 里骨骼与网格可能同名，它只返回先遍历到的骨骼。

### 5.9 首帧性能

贴图上传与着色器编译只能在主线程做。做法是：模型先 `visible=false`，每帧 `gl.initTexture()` 上传 2 张，全部传完后 `gl.compileAsync(rootScene, camera)`，完成才显示模型并回调 `onReady()`；加载遮罩一直盖着，避免界面整体冻住。`ContactShadows` 用 `frames={1}` 且必须等模型显出来再挂，否则会烘到一张空阴影。

### 5.10 交互与降级

- 工具栏：自动旋转 / 网格 / 表情面板 / 部件面板 / 互动模式 / 重置，表达式与部件面板是右侧 `Sheet`，遮罩压淡以便边调边看。
- 移动端：`isMobileDevice()`（含 iPadOS 伪装 Macintosh 的 `maxTouchPoints` 判定）直接拦在 Canvas 之前，不加载模型，只给提示；桌面端单指旋转、双指缩放平移。
- WebGL 不可用时 `WebGLGuard` 给降级文案。

---

## 6. 数据契约

前端 `src/lib/experience/viewer-model-types.ts` 与 Go `internal/model/viewer_model.go` 是同一份契约的两份实现，字段名、可选性、单位（欧拉角为度）必须同步改：

```ts
interface ViewerModel {
  id: string; // slug
  name: string;
  url: string; // VRM
  rotationY?: number;
  pivotNode?: string; // 一般 'Hips'
  interactiveChains?: string[]; // ['Tail','Ear','Hair']
  parts?: { id: string; nodes: string[]; defaultShow?: boolean }[];
  animations?: {
    name: string;
    url: string; // .vrma
    expressions?: Record<string, number>;
    boneRotations?: Record<string, [number, number, number]>;
  }[];
  expressionPresetsUrl?: string; // 与 prefix 二选一
  expressionPresetsPrefix?: string;
  assetsVersion?: number;
}
```

---

## 7. 已知边界（当时的能力上限）

| 限制                                    | 原因                                     | 现状处理                                               |
| --------------------------------------- | ---------------------------------------- | ------------------------------------------------------ |
| VRMA 不含 blendshape / 非 humanoid 骨骼 | Unity 的 VRMA 导出器只接受 humanoid clip | `expressions` + `boneRotations` 手工补                 |
| 表情预设只能静态姿势                    | 只取 `.anim` 第 0 帧                     | 第 0 帧之后有变化的会在解析时标记                      |
| `.anim` 只认 `blendShape.*`             | 解析器只处理 morph 曲线                  | 换色（`material.*`）、显隐（`m_IsActive`）不进表情预设 |
| 换装不走动画                            | 部件靠 `visible` 切换                    | 需要人工维护 `parts` 节点名                            |
| 材质换色 / 贴图替换                     | 无对应运行时通道                         | 不支持                                                 |
| lilToon 专用变体                        | 导出器硬报错                             | Unity 侧改用受支持变体，或把未激活对象移出导出根       |

---

## 8. 加一个新模型的步骤

1. Unity：导出 VRM（Mochiya + lilToon），确认 `extensionsUsed` 含 `MOCHIYA_materials_liltoon`；
2. 导出身体动画为 `.vrma`，记录每个 clip 需要补的 `expressions` / `boneRotations`；
3. 上传到 `uploads/model/<slug>/`（本体、`animation/`、`expression-presets/`）；
4. 后台 `/admin/experience-models` 新建：填 slug / name / VRM 地址 / `pivotNode`（`Hips`）/ `interactiveChains` / `parts` / `animations` / 预设目录，勾启用；
5. 前台 `/experience/model` 验证：正面朝向、绕 Hips 旋转、F 键复位、描边与透明件排序、表情预设、部件开关、尾巴耳朵拖拽；
6. 改了预设文件记得 `assetsVersion` 自增，否则前台还是旧缓存。

---

## 9. 关键文件

| 文件                                              | 职责                                                    |
| ------------------------------------------------- | ------------------------------------------------------- |
| `src/app/[lang]/(bare)/experience/model/page.tsx` | 服务端取模型列表 + 文案注入                             |
| `.../model/model-experience.tsx`                  | 模型切换、加载遮罩、工具栏、F 键、移动端拦截            |
| `.../model/models.ts`                             | `VIEWER_MODELS` 常量兜底（接口失败时使用）              |
| `.../model/_components/model-canvas.tsx`          | Canvas、加载器注册、取景、弹簧骨、morph、部件、首帧预热 |
| `.../model/_components/expression-controls.tsx`   | 表情面板（预设 + 按 morph 表头分组）                    |
| `.../model/_components/part-controls.tsx`         | 部件显隐面板                                            |
| `src/lib/experience/unity-facial.ts`              | `.anim` 解析成表情预设                                  |
| `src/lib/experience/viewer-model-types.ts`        | 前后端共享的数据契约                                    |
| `src/actions/app/expression-presets.ts`           | 按 R2 目录现场解析预设                                  |
| `src/actions/admin/viewer-model-actions.ts`       | 模型 CRUD、VRMA / `.anim` 上传、版本号自增              |
| `scripts/facial-presets.ts`                       | 离线烘焙表情预设 JSON（排查用）                         |
| `backend-go/internal/model/viewer_model.go`       | `viewer_models` 表与 JSON 结构                          |
| `backend-go/internal/router/router.go`            | 公开只读 + 管理端 CRUD 路由与权限                       |
| `src/config/csp.ts`                               | 放行 `blob:` / `data:`                                  |

## 10. 依赖版本（该提交）

| 包                         | 版本     |
| -------------------------- | -------- |
| next                       | 16.4.6   |
| react                      | 19.2.1   |
| three                      | ^0.186.0 |
| @pixiv/three-vrm           | ^3.6.1   |
| @pixiv/three-vrm-animation | ^3.6.1   |
| @mochiya/three-liltoon     | ^0.1.9   |
| @react-three/fiber         | ^9.8.0   |
| @react-three/drei          | ^10.7.8  |
