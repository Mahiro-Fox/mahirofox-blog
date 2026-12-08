# 在浏览器里还原 lilToon 角色：Eku 预览页实现记录

记录 `/experience/model` 模型预览页的实现思路、关键技术决策和踩过的坑。页面不绑定具体模型，模型地址集中在 `models.ts` 的数组里，切换时重建场景实例重新取景。

## 1. 背景与路线选择

最初的模型是 FBX，用 Blender 转成 GLB。这条路线有两个硬伤：

- glTF 只描述 PBR（`MeshStandardMaterial` 的 roughness/metalness），lilToon 的卡通分层、描边、MatCap 全部丢失
- 衣服会出现塑料高光，肤色被环境反射洗白

中间试过一个过渡方案：把所有材质换成 `MeshToonMaterial` + 4 段渐变贴图，并按材质名手动补回贴图。观感「像二次元」了，但本质仍是近似——没有描边、没有多层阴影、没有 MatCap，贴图也要手工维护。

最终方案是 [three-liltoon](https://github.com/mochiya-labs/three-liltoon)：由 Unity 导出器把 lilToon 材质参数写进 glTF 扩展，运行时用对应材质重放。它是目前唯一能接近原版效果的路径，代价是依赖 alpha 阶段的第三方库。

## 2. 数据链路

```
Unity 工程（lilToon 2.3.4）
  └─ Mochiya Avatar Tools（导出器）
       └─ Eku_Cake.glb
            ├─ MOCHIYA_materials_liltoon（材质参数 + 贴图引用 + 着色器变体）
            ├─ MOCHIYA_avatar_composition（组合信息，本页未使用）
            └─ KHR_texture_transform
                 ↓
浏览器：GLTFLoader + GLTFLilToonExtension
  └─ LilToonMaterial（RawShaderMaterial 实现）
       └─ enableLilToon(renderer) 挂载描边与附加 Pass
```

关键点：**扩展参数随文件走，运行时不做猜测**。没有扩展的材质保持普通 glTF PBR，不会被强行替换。

### 导出注意事项

1. 必须用 `Mochiya → Export GLB or VRM with lilToon…`。走 `Mochiya → Avatar Tools → Export VRM / GLB…` 或直接用 UniVRM 导出，文件里只有 `KHR_texture_transform`，没有 lilToon 参数。
2. 导出器只接受一组固定的着色器变体（`lilToon`、`Hidden/lilToonOutline`、`lilToonTransparent`、`TwoPassTransparent`、`Refraction`、`Fur`、`Gem` 等）。遇到 `lilToonFakeShadow` 这类专用变体会直接报错、中断导出。
3. 判断导出是否成功，最直接的办法是解析 GLB 头部的 `extensionsUsed`：

```python
clen = struct.unpack('<I', d[12:16])[0]
j = json.loads(d[20:20 + clen])
print(j['extensionsUsed'])   # 期望包含 MOCHIYA_materials_liltoon
```

## 3. 前端集成

### 3.1 加载链路

drei 的 `useGLTF` 底层用的是 three-stdlib 的 loader，无法注册 three 官方 `GLTFLoader` 的插件。所以这一版改成 R3F 原生 `useLoader`：

```tsx
// 函数放模块顶层，保证 useLoader 的缓存键稳定，否则会重复加载
const extendLoader = (loader: GLTFLoader) => {
  loader.register((parser) => new GLTFLilToonExtension(parser));
};

// 模型地址写死在 models.ts，页面只负责渲染当前选中项
const { scene } = useLoader(GLTFLoader, model.url, extendLoader);
```

### 3.2 启用描边与附加 Pass

`enableLilToon` 是渲染器级别的租约，每个 renderer 只挂一次，组件卸载时自动释放：

```tsx
function LilToonRenderer() {
  const gl = useThree((state) => state.gl);
  useEffect(() => enableLilToon(gl), [gl]);
  return null;
}
```

它和 R3F 的渲染循环兼容，不需要手动接管 `render()`。

### 3.3 不要再覆盖材质

接入 three-liltoon 后，必须删掉此前的 `MeshToonMaterial` 转换和贴图注入，否则会把 `LilToonMaterial` 覆盖回普通材质，扩展数据白读。同理，UI 上的「贴图/线框」开关也一并移除——在自定义着色器下没有明确语义。

### 3.4 模型切换

模型地址集中在 `models.ts` 的 `VIEWER_MODELS` 数组（R2 绝对地址 + 显示名），页面只维护 `activeId`。切换时：

- 父组件先把 `ready` 置回 false，显示加载遮罩
- `ModelScene` 用 `key={modelUrl}` 重建，包围盒、相机距离、`OrbitControls.target` 重新计算
- `useLoader` 自带缓存，切回已加载过的模型不会再下载

每个模型可以单独指定 `rotationY`，用于修正不同导出器的朝向差异。

## 4. 场景适配

### 4.1 朝向

VRM 0.x 的模型面向 `-Z`，而相机默认在 `+Z`，所以直接加载看到的是后脑勺。修正方式是整体旋转 180°：

```tsx
scene.rotation.y = Math.PI;
```

### 4.2 落地与取景

模型原点通常在脚底，直接围绕原点的 `(0,0,0)` 旋转会像「绕世界中心」转。处理顺序：

1. 计算 `Box3`，把模型居中到原点、脚底贴到 `y=0`
2. 按包围盒高度和 fov 计算相机距离，相机放在正面
3. `OrbitControls.target` 每帧校正到模型几何中心（`y = height * 0.5`）
4. 限制最小/最大缩放距离，避免钻进模型或拉太远

包围盒只在首次加载时计算并缓存，重置视角时复用，避免基于已位移的场景重复计算。

### 4.3 F 键聚焦

模拟 Unity 的 Frame Selected：

- 监听 `keydown`，按下 `F` 时把 `resetSignal` 加一
- 相机与 target 重新按缓存包围盒复位
- 输入框/可编辑区域内不触发

## 5. 踩坑记录

### 5.1 CSP 拦截 blob 与 data

现象：页面能加载，但材质全白；控制台出现大量

```
Connecting to 'blob:http://localhost:3000/...' violates the following Content Security Policy directive: "connect-src ..."
THREE.GLTFLoader: Couldn't load texture blob:...
```

原因：GLTFLoader 读取内嵌贴图时会把 bufferView 转成 blob URL 再 fetch，而站点的 CSP `connect-src` 只放行了 `'self' https: http:`。另外 three 计算切线用的 MikkTSpace wasm 走 `data:` URL，同样被拦。

修法（`src/config/csp.ts`）：

```
connect-src 'self' blob: data: ...
```

一开始误判成「贴图太大、内存不足」，因为在无头浏览器里同样报这个错。实际两者是同一原因：无头环境只是把失败暴露得更明显。

### 5.2 导出器拒绝特殊着色器

现象：导出时红字报错

```
Material 'E_Hair_fakeShadow': Shader '_lil/[Optional] lilToonFakeShadow'
is a specialized lilToon variant that three-liltoon does not yet reproduce.
```

这是导出器的硬错误，会中断导出。处理思路有两个：

- 该材质所在对象在场景里是未激活的（本次就是这种情况），可以把它移出导出根，或换用受支持的 lilToon 变体
- 如果对象需要参与渲染，则要在 Unity 里改成等效的受支持材质，避免直接删物体改变造型

判断某个材质是否真的被激活对象使用，可以解析 Unity 的 `.unity`/`.prefab` YAML，找到 renderer 对应的 GameObject 后看 `m_IsActive`，不要凭猜测删资产。

### 5.3 场景里的无关道具

导出的模型里包含场景中其他对象（Takt、Cone、SpatialScreen）。这些不是 Eku 本体，但会影响取景范围。是否隐藏属于产品决策，本页选择原样保留，因此取景按整体包围盒计算。

### 5.4 R2 跨域

模型放在 `static.mahirofox.com`，必须确认 R2 的 CORS 放行了站点域名。用带 `Origin` 的 GET 验证：

```bash
curl -s -D - -o NUL -H "Origin: https://mahirofox.com" -r 0-1023 \
  https://static.mahirofox.com/uploads/model/kaguya/kaguya.glb
# 期望看到 Access-Control-Allow-Origin: https://mahirofox.com
```

本地开发需要额外把 `http://localhost:3000`、`http://127.0.0.1:3000` 加进 CORS，否则本地会因跨域失败，而线上正常。

## 6. 性能与后续

当前模型数据：

| 项目 | 数值 |
| --- | --- |
| GLB 体积 | 142 MB |
| 材质 | 30 个（28 个带 lilToon 扩展，spec 1.3） |
| 贴图 | 87 张（含 MatCap / 阴影 / AO / 遮罩） |
| 网格 | 47 个 |
| 节点 | 1054 个 |

优化方向按收益排序：

1. **贴图转 KTX2**：体积和显存占用都能大幅下降，预计可压到 30 MB 级别
2. **meshopt 压缩几何**
3. **按需加载**：非首屏材质延迟解析
4. **版本锁定**：three-liltoon 官方测试基准是 three 0.180 / 0.185.1，本项目是 0.186.0，升级 three 前要回归本页

## 7. 涉及文件

| 文件 | 职责 |
| --- | --- |
| `src/app/[lang]/(bare)/experience/model/page.tsx` | 页面元信息与文案注入 |
| `src/app/[lang]/(bare)/experience/model/models.ts` | 写死的模型列表（R2 地址） |
| `src/app/[lang]/(bare)/experience/model/model-experience.tsx` | 加载态、模型切换、控制栏、F 键、WebGL 降级 |
| `src/app/[lang]/(bare)/experience/model/_components/model-canvas.tsx` | Canvas、lilToon 扩展注册、取景与交互 |
| `src/config/csp.ts` | 放行 `blob:` / `data:` |
| `public/language/experience/model/locale.json` | 页面文案 |

## 8. 验证清单

- [ ] `extensionsUsed` 含 `MOCHIYA_materials_liltoon`
- [ ] 控制台无 CSP / 贴图加载报错
- [ ] 正面朝向、绕模型中心旋转、F 键可复位
- [ ] 描边、透明裙摆排序、MatCap 高光正常
- [ ] 移动端触控：单指旋转、双指缩放平移
