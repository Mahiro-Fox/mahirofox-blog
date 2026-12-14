#if UNITY_EDITOR
// Unity 侧导出器：把 VRChat 头像的播放层控制器烘成浏览器可消费的 bundle.json。
// 设计约束见 docs/avatar-animator-runtime.md：
//   1. 只读 Unity 资产，只写自己的输出文件；
//   2. 浏览器端不解析 YAML，所有歧义（哈希属性名、条件枚举、GUID 引用、humanoid 肌肉曲线）在这里消掉；
//   3. 对 VRC SDK 零编译期依赖，全部通过类型名 + SerializedObject 读取，换 SDK 版本不会编译失败。

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using UnityEditor;
using UnityEditor.Animations;
using UnityEngine;

namespace AvatarAnimatorExporter
{
    /// <summary>一次导出需要的参数：导哪个 prefab、写到哪个文件。</summary>
    public struct ExportRequest
    {
        public string prefabPath;
        public string outputPath;
        /// <summary>覆盖 bundle 里的 VRM 路径；空则按 `<prefab 名>.vrm` 推。</summary>
        public string vrmUrl;
    }

    public static class Exporter
    {
        /// <summary>最近一次成功导出的摘要，给 Inspector 直接显示，免得去翻 Console。</summary>
        public static string LastSummary { get; private set; }

        /// <summary>默认写到 Unity 工程根目录：`&lt;工程根&gt;/&lt;prefab 名&gt;.bundle.json`。</summary>
        public static string DefaultOutputPath(string prefabPath)
        {
            var projectRoot = Directory.GetParent(Application.dataPath).FullName;
            var name = Path.GetFileNameWithoutExtension(prefabPath);
            return Path.Combine(projectRoot, name + ".bundle.json");
        }

        [MenuItem("Tools/Avatar Runtime/Create Exporter Profile")]
        static void CreateProfile()
        {
            // 不用 SaveFilePanel：模态框在批处理 / MCP 调用里会卡住，直接把资产建在
            // 当前选中项所在目录（没选中就放 Assets 根）。
            var folder = "Assets";
            var selectedPath = Selection.activeObject == null
                ? null
                : AssetDatabase.GetAssetPath(Selection.activeObject);
            if (!string.IsNullOrEmpty(selectedPath))
            {
                folder = AssetDatabase.IsValidFolder(selectedPath)
                    ? selectedPath
                    : (Path.GetDirectoryName(selectedPath) ?? "Assets").Replace('\\', '/');
            }

            var path = AssetDatabase.GenerateUniqueAssetPath($"{folder}/AvatarExporter.asset");
            var profile = ScriptableObject.CreateInstance<AvatarExporterProfile>();

            var selectedPrefab = Selection.activeObject as GameObject;
            if (selectedPrefab != null && AssetDatabase.Contains(selectedPrefab))
                profile.prefab = selectedPrefab;

            // 直接 CreateAsset：CreateAssetMenu 要求类名与文件名一致，
            // 而本文件要同时放导出器、Profile 和 Inspector，只能靠这个入口兜住。
            AssetDatabase.CreateAsset(profile, path);
            AssetDatabase.SaveAssets();
            EditorGUIUtility.PingObject(profile);
            Selection.activeObject = profile;
            Debug.Log($"[AvatarRuntime] 已创建导出配置 {path}：把 prefab 拖进 Inspector 的框，点「导出 bundle」。");
        }

        /// <summary>导出入口。返回 null 表示成功，否则返回给 UI 直接显示的错误原因。</summary>
        public static string Export(ExportRequest req)
        {
            var prefabPath = req.prefabPath;
            var outputPath = req.outputPath;
            LastSummary = null;

            var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(prefabPath);
            if (prefab == null)
            {
                var msg = $"找不到 prefab: {prefabPath}";
                Debug.LogError($"[AvatarRuntime] {msg}");
                return msg;
            }

            var ctx = new ExportContext();
            GameObject instance = null;

            try
            {
                EditorUtility.DisplayProgressBar("Avatar Runtime", "实例化头像", 0.05f);
                instance = PrefabUtility.InstantiatePrefab(prefab) as GameObject;
                instance.hideFlags = HideFlags.HideAndDontSave;

                var descriptor = FindDescriptor(instance);
                if (descriptor == null)
                {
                    const string msg = "prefab 上没有 VRCAvatarDescriptor";
                    Debug.LogError($"[AvatarRuntime] {msg}");
                    return msg;
                }

                var animator = instance.GetComponent<Animator>();
                if (animator == null || animator.avatar == null || !animator.avatar.isHuman)
                {
                    const string msg = "需要一个带 humanoid Avatar 的 Animator";
                    Debug.LogError($"[AvatarRuntime] {msg}");
                    return msg;
                }

                ctx.root = instance.transform;
                ctx.animator = animator;
                ctx.humanPose = new HumanPoseHandler(animator.avatar, animator.transform);
                ctx.pose = new HumanPose { muscles = new float[HumanTrait.MuscleCount] };
                HumanoidBaker.Reset();

                EditorUtility.DisplayProgressBar("Avatar Runtime", "读取播放层", 0.1f);
                var layers = ReadPlayableLayers(descriptor);
                if (layers.Count == 0)
                {
                    const string msg = "descriptor 里没有可用的播放层控制器";
                    Debug.LogError($"[AvatarRuntime] {msg}");
                    return msg;
                }

                // 先读完图（同时注册 clip），再烘曲线，最后写 JSON
                var graphs = new List<GraphData>();
                foreach (var layer in layers)
                    graphs.Add(GraphReader.Read(layer.controller, ctx));

                EditorUtility.DisplayProgressBar("Avatar Runtime", "烘焙曲线", 0.15f);
                var baked = 0;
                foreach (var kv in ctx.clips.ToList())
                {
                    baked++;
                    EditorUtility.DisplayProgressBar("Avatar Runtime",
                        $"烘焙曲线 {baked}/{ctx.clips.Count}：{kv.Value.name}",
                        0.15f + 0.7f * baked / ctx.clips.Count);
                    ctx.Bake(kv.Value, kv.Key);
                }

                EdgeCases.Resolve(instance, ctx);

                var w = new JsonWriter();
                w.BeginObject();
                // v9：Expressions Menu（功能轮盘）——页面 / 控件 / 控件写哪个参数
                // v8：state 的 Motion Time 参数（timeParam）+ 口型同步配置（lipsync）
                // v7：约束（VRCParentConstraint 等）+ 曲线值/约束偏移统一换算到 VRM 坐标系
                // v6：曲线值与 VRM 同坐标系（Unity 左手系 → glTF 右手系，在序列化处统一换算）
                // v3：子状态机（entries / anyState / exits）+ exit 转移 + state.machine
                // v2：mask 增加 humanoid 展开后的骨骼路径、BlendTree 增加 blendType
                w.Key("version").Value(9);
                var avatarName = Path.GetFileNameWithoutExtension(prefabPath);
                w.Key("avatar").BeginObject()
                    .Key("name").Value(avatarName)
                    // 约定：VRM 与 bundle 同名同目录，网页端按 `<name>.vrm` 去加载。
                    .Key("vrm").Value(string.IsNullOrEmpty(req.vrmUrl)
                        ? $"/avatar/{avatarName}/{avatarName}.vrm"
                        : req.vrmUrl)
                    .Key("rotationY").Value(0f);

                // 人形骨骼路径表：运行时要把「人形骨骼」和「道具/弹簧骨」分开。
                // FX 播放层在 Unity 里是最后叠加的，但它写人形骨骼会把 base 的移动和手势层
                // 一起压死（koharu 的 FX/ACTION 恒定按权重 1 写全身 7561 条人形曲线），
                // 而 VRChat 里的 FX 只承担表情/材质/道具这些非人形的东西。
                w.Key("humanoid").BeginObject();
                foreach (HumanBodyBones bone in Enum.GetValues(typeof(HumanBodyBones)))
                {
                    if (bone == HumanBodyBones.LastBone || ctx.animator == null) continue;
                    var t = ctx.animator.GetBoneTransform(bone);
                    if (t == null) continue;
                    var path = AnimationUtility.CalculateTransformPath(t, ctx.root);
                    if (string.IsNullOrEmpty(path)) continue;
                    w.Key(bone.ToString()).Value(path);
                }
                w.EndObject();

                w.EndObject();

                // v8：口型同步。VRChat 客户端在动画之后直接按 `Viseme` 写这 15 个 blendshape，
                // 不经过 Animator；不导出这张表，网页端调 Viseme 永远没有口型。
                WriteLipSync(w, descriptor);

                // v9：功能轮盘。菜单是作者画的「设计图」，浏览器端把它画成 8 扇区环形菜单，
                // 每个控件只做一件事——写参数。所以这里导出的是页面 / 控件 / 写什么，不导出图标。
                WriteMenu(w, descriptor);

                w.Key("params").BeginArray();
                foreach (var p in ReadParameters(layers))
                {
                    w.BeginObject()
                        .Key("name").Value(p.name)
                        .Key("type").Value(p.type)
                        .Key("default").Value(p.defaultValue)
                        .EndObject();
                }
                w.EndArray();

                w.Key("playables").BeginArray();
                for (var i = 0; i < layers.Count; i++)
                    WritePlayable(w, layers[i], graphs[i], ctx);
                w.EndArray();

                w.Key("defaults").BeginObject().Key("active").BeginObject();
                foreach (var kv in ctx.activeDefaults)
                    w.Key(kv.Key).Value(kv.Value);
                w.EndObject().EndObject();

                // v7：约束。书被「拿在手里」全靠 Book_center 上的 VRCParentConstraint，
                // 不导出就是书留在原点。约束在动画写完之后求值（相当于 Unity 的 LateUpdate）。
                w.Key("constraints").BeginArray();
                ConstraintReader.Write(instance.transform, w, ctx);
                w.EndArray();

                w.Key("clips").BeginObject();
                foreach (var kv in ctx.clips)
                    WriteClip(w, kv.Key, kv.Value, ctx);
                w.EndObject();

                w.Key("stats").BeginObject()
                    .Key("layers").Value(ctx.layerCount)
                    .Key("states").Value(ctx.stateCount)
                    .Key("transitions").Value(ctx.transitionCount)
                    .Key("clips").Value(ctx.clips.Count)
                    .Key("curves").Value(ctx.curveCount)
                    .Key("unsupportedCurves").Value(ctx.unsupportedCurves)
                    .Key("ignoredBehaviours").Value(ctx.ignoredBehaviours)
                    .Key("humanoidClips").Value(ctx.humanoidClipCount)
                    .Key("mirroredStates").Value(ctx.mirroredStates)
                    .Key("layerControls").Value(ctx.layerControlCount)
                    .Key("playableControls").Value(ctx.playableControlCount)
                    .Key("constraints").Value(ctx.constraintCount)
                    .Key("constraintSources").Value(ctx.constraintSources)
                    .Key("unsupportedConstraints").Value(ctx.unsupportedConstraints)
                    .Key("unsupportedTop").BeginArray();
                foreach (var kv in ctx.unsupportedProps.OrderByDescending(k => k.Value).Take(10))
                    w.BeginObject().Key("name").Value(kv.Key).Key("count").Value(kv.Value).EndObject();
                w.EndArray()
                    .EndObject();

                w.EndObject();

                Directory.CreateDirectory(Path.GetDirectoryName(outputPath) ?? ".");
                File.WriteAllText(outputPath, w.ToString());
                var mb = new FileInfo(outputPath).Length / 1048576f;

                Debug.Log($"[AvatarRuntime] 导出完成 layers={ctx.layerCount} states={ctx.stateCount} " +
                          $"transitions={ctx.transitionCount} clips={ctx.clips.Count} curves={ctx.curveCount} " +
                          $"humanoidClips={ctx.humanoidClipCount} constraints={ctx.constraintCount} " +
                          $"unsupported={ctx.unsupportedCurves} ignoredBehaviours={ctx.ignoredBehaviours} " +
                          $"size={mb:0.00}MB -> {outputPath}");

                foreach (var mode in ctx.unknownConditionModes)
                    Debug.LogWarning($"[AvatarRuntime] 未知过渡条件枚举值: {mode}");

                LastSummary =
                    $"layers={ctx.layerCount} states={ctx.stateCount} transitions={ctx.transitionCount} " +
                    $"clips={ctx.clips.Count} curves={ctx.curveCount} constraints={ctx.constraintCount} " +
                    $"体积 {mb:0.00} MB";
                return null;
            }
            finally
            {
                EditorUtility.ClearProgressBar();
                if (instance != null) UnityEngine.Object.DestroyImmediate(instance);
            }
        }

        /// <summary>
        /// 口型同步配置（`VRCAvatarDescriptor.lipSync` / `VisemeBlendShapes`）。
        /// 对 SDK 零编译期依赖，字段名按 VRChat SDK3 的公开字段取。
        /// </summary>
        static void WriteLipSync(JsonWriter w, MonoBehaviour descriptor)
        {
            var type = descriptor.GetType();
            var modeField = type.GetField("lipSync");
            var visemeField = type.GetField("VisemeBlendShapes");

            var mode = modeField == null ? "None" : modeField.GetValue(descriptor).ToString();
            var shapes = visemeField == null ? null : visemeField.GetValue(descriptor) as string[];

            w.Key("lipsync").BeginObject()
                .Key("mode").Value(mode)
                .Key("visemes").BeginArray();
            if (shapes != null)
                foreach (var shape in shapes) w.Value(shape ?? string.Empty);
            w.EndArray().EndObject();
        }

        // ---------- 功能轮盘（Expressions Menu） ----------

        /// <summary>
        /// VRChat 功能轮盘。eku 实测 15 页 / 70 控件 / 最深三层，控件类型只有
        /// 按钮 / 开关 / 子菜单 / 两种轴摇杆 / 径向滑杆，都是「写一个或几个参数」，运行时不需要
        /// 任何额外能力。菜单资产的字段名按 VRChat SDK3 公开字段反射读取，零编译期依赖；
        /// 图标按用户要求不导出（页面用文字 + emoji）。
        /// </summary>
        static void WriteMenu(JsonWriter w, MonoBehaviour descriptor)
        {
            w.Key("menu");
            var type = descriptor.GetType();
            var menu = ReadField(type, descriptor, "expressionsMenu");
            if (menu == null)
            {
                // 没配菜单（`customExpressions` 关着）：网页端退回参数分组面板
                w.Null();
                return;
            }

            // 先按 BFS 给页面编号：父页要引用子页的 id，必须整张图先落地
            var order = new List<object>();
            var names = new List<string>();
            var idOf = new Dictionary<int, int>();
            var pending = new Queue<KeyValuePair<object, string>>();
            pending.Enqueue(new KeyValuePair<object, string>(menu, UnityName(menu)));

            while (pending.Count > 0)
            {
                var item = pending.Dequeue();
                var key = InstanceId(item.Key);
                if (idOf.ContainsKey(key)) continue;
                idOf[key] = order.Count;
                order.Add(item.Key);
                names.Add(item.Value);

                foreach (var control in ControlsOf(item.Key))
                {
                    // 只有 SubMenu 类型才是真正的子页（作者常在 Toggle 上挂一个空 subMenu 复用参数，
                    // eku 的 Backlit OFF 就是这种脏数据，按类型判定才不会多出一堆空页）
                    if (ControlTypeName(control) != "SubMenu") continue;
                    var sub = ReadField(control.GetType(), control, "subMenu");
                    if (sub == null || idOf.ContainsKey(InstanceId(sub))) continue;
                    pending.Enqueue(new KeyValuePair<object, string>(sub, ControlName(control)));
                }
            }

            w.BeginObject()
                .Key("root").Value("m0")
                .Key("pages").BeginArray();

            for (var i = 0; i < order.Count; i++)
            {
                w.BeginObject()
                    .Key("id").Value("m" + i)
                    .Key("name").Value(names[i])
                    .Key("controls").BeginArray();

                foreach (var control in ControlsOf(order[i]))
                    WriteMenuControl(w, control, idOf);

                w.EndArray().EndObject();
            }

            w.EndArray();

            // 菜单自己声明的参数表：类型 / 默认值。控件写的就是这些参数，
            // 而它们不一定出现在动画控制器里（`FC` 之外的 `Skill`、`Takt` 之类）。
            w.Key("params").BeginArray();
            var expressionParams = ReadField(type, descriptor, "expressionParameters");
            var list = expressionParams == null
                ? null
                : ReadField(expressionParams.GetType(), expressionParams, "parameters") as Array;
            if (list != null)
            {
                foreach (var param in list)
                {
                    var paramType = param.GetType();
                    w.BeginObject()
                        .Key("name").Value(StringField(paramType, param, "name"))
                        .Key("type").Value(ParamTypeName(ReadField(paramType, param, "valueType")))
                        .Key("default").Value(NumberField(paramType, param, "defaultValue"))
                        .Key("saved").Value(BoolField(paramType, param, "saved"))
                        .Key("synced").Value(BoolField(paramType, param, "networkSynced"))
                        .EndObject();
                }
            }
            w.EndArray().EndObject();
        }

        static void WriteMenuControl(JsonWriter w, object control, Dictionary<int, int> idOf)
        {
            var type = control.GetType();
            var kind = ControlTypeName(control);
            var param = ParameterName(ReadField(type, control, "parameter"));
            var subParams = ReadField(type, control, "subParameters") as Array;

            w.BeginObject()
                .Key("name").Value(ControlName(control))
                .Key("type").Value(kind);

            // 按钮 / 开关 / 摇杆写 `param`；径向滑杆与摇杆真正写的是 `subParameters`
            if (!string.IsNullOrEmpty(param)) w.Key("param").Value(param);
            // 按钮 / 开关写 `value`；子菜单与三种滑杆/摇杆不用这个字段（SDK 里就是占位）
            if (kind != "SubMenu" && kind != "RadialPuppet" && !kind.EndsWith("Puppet"))
                w.Key("value").Value(NumberField(type, control, "value"));

            if (kind == "SubMenu")
            {
                var sub = ReadField(type, control, "subMenu");
                int id;
                if (sub != null && idOf.TryGetValue(InstanceId(sub), out id))
                    w.Key("page").Value("m" + id);
            }

            if (subParams != null && subParams.Length > 0)
            {
                // SDK 的 `subParameters` 数组长度固定为 1/2/4，没用到的那几格是空名字
                var names = new List<string>();
                foreach (var item in subParams)
                {
                    var sub = ParameterName(item);
                    if (!string.IsNullOrEmpty(sub)) names.Add(sub);
                }
                if (names.Count > 0)
                {
                    w.Key("subParams").BeginArray();
                    foreach (var sub in names) w.Value(sub);
                    w.EndArray();
                }
            }

            w.EndObject();
        }

        static System.Collections.IList ControlsOf(object menu) =>
            ReadField(menu.GetType(), menu, "controls") as System.Collections.IList;

        static string ControlName(object control) =>
            StringField(control.GetType(), control, "name");

        static string ControlTypeName(object control)
        {
            var raw = ReadField(control.GetType(), control, "type");
            return raw == null ? "Button" : raw.ToString();
        }

        /// <summary>`Control.Parameter` 是个只有 `name` 的结构体，空名字表示「不写参数」。</summary>
        static string ParameterName(object parameter)
        {
            if (parameter == null) return string.Empty;
            return StringField(parameter.GetType(), parameter, "name");
        }

        static string ParamTypeName(object valueType)
        {
            var name = valueType == null ? "Float" : valueType.ToString();
            switch (name)
            {
                case "Int": return "int";
                case "Bool": return "bool";
                default: return "float";
            }
        }

        static object ReadField(Type type, object target, string name)
        {
            var field = type.GetField(name);
            return field == null ? null : field.GetValue(target);
        }

        static string StringField(Type type, object target, string name) =>
            ReadField(type, target, name) as string ?? string.Empty;

        static float NumberField(Type type, object target, string name)
        {
            var raw = ReadField(type, target, name);
            return raw == null ? 0f : Convert.ToSingle(raw, CultureInfo.InvariantCulture);
        }

        static bool BoolField(Type type, object target, string name) =>
            ReadField(type, target, name) is bool value && value;

        static int InstanceId(object unityObject) =>
            ((UnityEngine.Object)unityObject).GetInstanceID();

        static string UnityName(object unityObject) =>
            ((UnityEngine.Object)unityObject).name;

        // ---------- descriptor / 播放层 ----------

        sealed class PlayableLayer
        {
            public string id;
            public AnimatorController controller;
            public int typeCode;
        }

        static MonoBehaviour FindDescriptor(GameObject root) =>
            root.GetComponentsInChildren<MonoBehaviour>(true)
                .FirstOrDefault(m => m != null && m.GetType().Name == "VRCAvatarDescriptor");

        static List<PlayableLayer> ReadPlayableLayers(MonoBehaviour descriptor)
        {
            var result = new List<PlayableLayer>();
            var so = new SerializedObject(descriptor);
            var arr = so.FindProperty("baseAnimationLayers");
            if (arr == null || !arr.isArray)
            {
                Debug.LogWarning("[AvatarRuntime] descriptor 上找不到 baseAnimationLayers");
                return result;
            }

            for (var i = 0; i < arr.arraySize; i++)
            {
                var el = arr.GetArrayElementAtIndex(i);
                var ctrl = el.FindPropertyRelative("animatorController")?.objectReferenceValue as AnimatorController;
                if (ctrl == null)
                {
                    // 未覆盖的槽位用 VRChat 默认控制器，本工具不导出
                    continue;
                }

                var typeCode = el.FindPropertyRelative("type")?.intValue ?? i;
                result.Add(new PlayableLayer { id = LayerId(typeCode), controller = ctrl, typeCode = typeCode });
            }

            return result;
        }

        // 实测 koharu.prefab 的层类型编码：0 Base / 2 Additive / 3 Gesture / 4 Action / 5 FX
        static string LayerId(int code)
        {
            switch (code)
            {
                case 0: return "base";
                case 1: return "base";
                case 2: return "additive";
                case 3: return "gesture";
                case 4: return "action";
                case 5: return "fx";
                default: return "layer" + code;
            }
        }

        static bool IsAdditive(int code) => code == 1 || code == 2;

        // ---------- 参数 ----------

        struct ParamDef
        {
            public string name;
            public string type;
            public float defaultValue;
        }

        static List<ParamDef> ReadParameters(List<PlayableLayer> layers)
        {
            var seen = new Dictionary<string, ParamDef>();
            foreach (var layer in layers)
            {
                foreach (var p in layer.controller.parameters)
                {
                    if (seen.ContainsKey(p.name)) continue;
                    seen[p.name] = new ParamDef
                    {
                        name = p.name,
                        type = p.type == AnimatorControllerParameterType.Trigger ? "trigger"
                            : p.type == AnimatorControllerParameterType.Bool ? "bool"
                            : p.type == AnimatorControllerParameterType.Int ? "int"
                            : "float",
                        defaultValue = p.type == AnimatorControllerParameterType.Bool
                            ? (p.defaultBool ? 1f : 0f)
                            : p.type == AnimatorControllerParameterType.Int
                                ? p.defaultInt
                                : p.defaultFloat,
                    };
                }
            }

            return seen.Values.OrderBy(p => p.name, StringComparer.Ordinal).ToList();
        }

        // ---------- 写播放层 ----------

        static void WritePlayable(JsonWriter w, PlayableLayer layer, GraphData graph, ExportContext ctx)
        {
            w.BeginObject()
                .Key("id").Value(layer.id)
                .Key("name").Value(layer.controller.name)
                .Key("weight").Value(1f)
                .Key("blend").Value(IsAdditive(layer.typeCode) ? "additive" : "override")
                .Key("layers").BeginArray();

            // 没有 state 的层（空 state machine）在运行时等价于不参与混合，直接不导出，
            // 否则 entry 只能是空串，前端会报成「悬空引用」。
            foreach (var l in graph.layers)
                if (l.states.Count > 0) WriteLayer(w, l, ctx);

            w.EndArray().EndObject();
        }

        static void WriteLayer(JsonWriter w, LayerGraph layer, ExportContext ctx)
        {
            ctx.layerCount++;

            w.BeginObject()
                .Key("index").Value(layer.index)
                .Key("name").Value(layer.name)
                // 索引 0 是 Unity 的基础层：Inspector 里权重不可编辑、运行时恒为 1，
                // 控制器资产里保存的 defaultWeight=0 只是这个不可编辑字段的占位值。
                // VRChat 的 Base / Action 控制器都是这么存的，照抄会让整层一帧都不动。
                .Key("weight").Value(layer.index == 0 ? 1f : layer.defaultWeight)
                // 混合模式是**层级**属性：khr_Additive 的 Base Layer 是 Override、
                // 只有 Idle 层是 Additive，按播放层整体判定会把空层也算成 additive。
                .Key("blend").Value(layer.additive ? "additive" : "override");

            if (layer.mask == null)
            {
                w.Key("mask").Null();
            }
            else
            {
                w.Key("mask").BeginObject().Key("humanoid").BeginArray();
                foreach (var part in layer.mask.humanoidParts) w.Value(part);
                w.EndArray().Key("bones").BeginArray();
                // humanoid 部分在 Unity 里是「按肌肉组」开关，前端拿不到组→骨骼的映射，
                // 所以在这里展开成具体骨骼路径，运行时只做路径匹配，不做语义猜测。
                foreach (var path in layer.mask.bonePaths) w.Value(path);
                w.EndArray().Key("paths").BeginArray();
                foreach (var path in layer.mask.transformPaths) w.Value(path);
                w.EndArray().EndObject();
            }

            var entryId = layer.entryId;
            if (string.IsNullOrEmpty(entryId) && layer.states.Count > 0) entryId = layer.states[0].id;
            w.Key("entry").Value(entryId);

            w.Key("states").BeginObject();
            foreach (var state in layer.states)
            {
                ctx.stateCount++;
                if (state.mirror) ctx.mirroredStates++;

                w.Key(state.id).BeginObject()
                    .Key("name").Value(state.name)
                    .Key("machine").Value(state.machine ?? string.Empty)
                    .Key("speed").Value(state.speed)
                    .Key("mirror").Value(state.mirror)
                    .Key("writeDefaults").Value(state.writeDefaults);

                if (state.speedParam != null) w.Key("speedParam").Value(state.speedParam);
                if (state.timeParam != null) w.Key("timeParam").Value(state.timeParam);

                w.Key("motion");
                if (state.clipKey != null)
                    w.BeginObject().Key("kind").Value("clip").Key("clip").Value(state.clipKey).EndObject();
                else if (state.tree != null)
                    WriteTree(w, state.tree);
                else
                    w.Null();

                w.Key("behaviours").BeginArray();
                foreach (var b in state.behaviours) WriteBehaviour(w, b, ctx);
                w.EndArray();

                w.Key("transitions").BeginArray();
            foreach (var t in state.transitions)
            {
                ctx.transitionCount++;
                WriteTransition(w, t);
            }
            w.EndArray().EndObject();
            }
            w.EndObject();

            w.Key("root").Value(layer.rootMachine ?? string.Empty);
            w.Key("machines").BeginObject();
            foreach (var machine in layer.machines)
            {
                w.Key(machine.id).BeginObject()
                    .Key("name").Value(machine.name);

                if (!string.IsNullOrEmpty(machine.parent)) w.Key("parent").Value(machine.parent);
                if (!string.IsNullOrEmpty(machine.defaultState)) w.Key("default").Value(machine.defaultState);

                w.Key("entries").BeginArray();
                foreach (var t in machine.entries) WriteTransition(w, t);
                w.EndArray();

                w.Key("anyState").BeginArray();
                foreach (var t in machine.anyState) WriteTransition(w, t);
                w.EndArray();

                w.Key("exits").BeginArray();
                foreach (var t in machine.exits) WriteTransition(w, t);
                w.EndArray().EndObject();
            }
            w.EndObject().EndObject();
        }

        static void WriteTransition(JsonWriter w, TransitionRec t)
        {
            w.BeginObject()
                .Key("to").Value(t.to ?? string.Empty)
                .Key("duration").Value(t.duration)
                .Key("hasExitTime").Value(t.hasExitTime)
                .Key("exitTime").Value(t.exitTime);

            if (!string.IsNullOrEmpty(t.toMachine)) w.Key("toMachine").Value(t.toMachine);
            if (t.exit) w.Key("exit").Value(true);

            w.Key("conditions").BeginArray();
            foreach (var c in t.conditions)
            {
                w.BeginObject()
                    .Key("param").Value(c.param)
                    .Key("mode").Value(c.mode)
                    .Key("threshold").Value(c.threshold)
                    .EndObject();
            }
            w.EndArray().EndObject();
        }

        static void WriteBehaviour(JsonWriter w, BehaviourRec b, ExportContext ctx)
        {
            switch (b.kind)
            {
                case "setParams":
                    w.BeginObject().Key("kind").Value("setParams")
                        .Key("on").Value("enter")
                        .Key("params").BeginArray();
                    foreach (var p in b.paramsList)
                    {
                        w.BeginObject()
                            .Key("name").Value(p.name)
                            .Key("op").Value(p.op)
                            .Key("value").Value(p.value);
                        if (!string.IsNullOrEmpty(p.source)) w.Key("source").Value(p.source);
                        if (p.op == "random") w.Key("min").Value(p.min).Key("max").Value(p.max);
                        w.EndObject();
                    }
                    w.EndArray().EndObject();
                    break;

                case "setLayerWeight":
                    // 控制器内某一层的权重（VRCAnimatorLayerControl）
                    ctx.layerControlCount++;
                    w.BeginObject().Key("kind").Value("setLayerWeight")
                        .Key("on").Value("enter")
                        .Key("playable").Value(b.playable ?? "FX")
                        .Key("layer").Value(b.layerIndex)
                        .Key("weight").Value(b.weight)
                        .Key("duration").Value(b.duration)
                        .EndObject();
                    break;

                case "setPlayableWeight":
                    // 整个播放层（Base / Additive / Gesture / Action / FX）的权重。
                    // VRCPlayableLayerControl 只能指向 Action/FX/Gesture/Additive 四层。
                    ctx.playableControlCount++;
                    w.BeginObject().Key("kind").Value("setPlayableWeight")
                        .Key("on").Value("enter")
                        .Key("playable").Value(b.playable ?? "Action")
                        .Key("weight").Value(b.weight)
                        .Key("duration").Value(b.duration)
                        .EndObject();
                    break;

                default:
                    ctx.ignoredBehaviours++;
                    w.BeginObject().Key("kind").Value("noop").Key("type").Value(b.typeName).EndObject();
                    break;
            }
        }

        static void WriteTree(JsonWriter w, TreeRec tree)
        {
            w.BeginObject().Key("kind").Value("tree")
                .Key("blendType").Value(tree.blendType)
                .Key("param").Value(tree.param ?? string.Empty);

            if (tree.paramY != null) w.Key("paramY").Value(tree.paramY);

            w.Key("children").BeginArray();
            foreach (var child in tree.children)
            {
                w.BeginObject()
                    .Key("threshold").Value(child.threshold)
                    .Key("pos").BeginArray().Value(child.pos.x).Value(child.pos.y).EndArray()
                    .Key("speed").Value(child.speed)
                    .Key("motion");

                if (child.clipKey != null)
                    w.BeginObject().Key("kind").Value("clip").Key("clip").Value(child.clipKey).EndObject();
                else if (child.tree != null)
                    WriteTree(w, child.tree);
                else
                    w.Null();

                w.EndObject();
            }
            w.EndArray().EndObject();
        }

        static void WriteClip(JsonWriter w, string key, AnimationClip clip, ExportContext ctx)
        {
            w.Key(key).BeginObject()
                .Key("name").Value(clip.name)
                .Key("duration").Value(clip.length)
                .Key("loop").Value(AnimationUtility.GetAnimationClipSettings(clip).loopTime)
                .Key("curves").BeginArray();

            if (ctx.bakedCurves.TryGetValue(key, out var curves))
                foreach (var curve in curves)
                    curve.Write(w);

            w.EndArray().EndObject();
        }
    }

    // =====================================================================
    // 状态机图读取
    // =====================================================================

    public sealed class LayerGraph
    {
        public int index;
        public string name;
        public float defaultWeight;
        /** m_BlendingMode == Additive；层级属性，见 WriteLayer */
        public bool additive;
        public MaskRec mask;
        public string entryId;
        public string rootMachine;
        public List<StateRec> states = new List<StateRec>();
        public List<MachineRec> machines = new List<MachineRec>();
    }

    /**
     * 子状态机。Unity 的 layer 本身就是一棵状态机树：机器有自己的入口转移（按参数挑初始 state）、
     * anyState，以及「从这台机器出发」的转移（GetStateMachineTransitions，父机器上存）。
     * VRChat 的 Input Converter 就是靠「state 的 exit 转移 → 机器转移 → 目标机器入口转移」
     * 这条链把手势翻译成参数，拍平成一层 state 列表会把 477 条 exit 转移全丢掉。
     */
    public sealed class MachineRec
    {
        public string id;
        public string name;
        public string parent;
        public string defaultState;
        public List<TransitionRec> entries = new List<TransitionRec>();
        public List<TransitionRec> anyState = new List<TransitionRec>();
        public List<TransitionRec> exits = new List<TransitionRec>();
    }

    public sealed class MaskRec
    {
        public List<string> humanoidParts = new List<string>();
        /** humanoidParts 展开后的骨骼路径（AvatarMaskBodyPart → HumanBodyBones） */
        public List<string> bonePaths = new List<string>();
        public List<string> transformPaths = new List<string>();
    }

    public sealed class StateRec
    {
        public string id;
        public string name;
        /** 所属子状态机 id */
        public string machine;
        public float speed;
        public string speedParam;
        /** Unity 的 Motion Time 参数：state 时间由该参数（0–1）给定，而不是由 delta 推进 */
        public string timeParam;
        public bool mirror;
        public bool writeDefaults;
        public string clipKey;
        public TreeRec tree;
        public List<TransitionRec> transitions = new List<TransitionRec>();
        public List<BehaviourRec> behaviours = new List<BehaviourRec>();
    }

    public sealed class TransitionRec
    {
        public string to;
        /** 目标是子状态机时填机器 id；运行时走该机器的入口转移，而不是直接跳到默认 state */
        public string toMachine;
        public float duration;
        public bool hasExitTime;
        public float exitTime;
        /** isExit：这条转移是「退出当前子状态机」，目标由机器的 exits 决定 */
        public bool exit;
        public bool viaMachine;
        public List<CondRec> conditions = new List<CondRec>();
    }

    public struct CondRec
    {
        public string param;
        public string mode;
        public float threshold;
    }

    public sealed class BehaviourRec
    {
        public string kind;
        public string typeName;
        public List<ParamSet> paramsList = new List<ParamSet>();
        public int layerIndex;
        /** VRCPlayableLayerControl / VRCAnimatorLayerControl 的 playable 枚举名 */
        public string playable;
        public float weight;
        public float duration;
    }

    public struct ParamSet
    {
        public string name;
        public string op;
        public float value;
        /** op = copy 时的来源参数名 */
        public string source;
        /** op = random 时的取值区间 */
        public float min;
        public float max;
    }

    public sealed class TreeRec
    {
        /** Simple1D / SimpleDirectional2D / FreeformDirectional2D / FreeformCartesian2D / Direct */
        public string blendType;
        public string param;
        public string paramY;
        public List<TreeChild> children = new List<TreeChild>();
    }

    public sealed class TreeChild
    {
        public string clipKey;
        public TreeRec tree;
        public float threshold;
        public Vector2 pos;
        public float speed = 1f;
    }

    public sealed class GraphData
    {
        public List<LayerGraph> layers = new List<LayerGraph>();
    }

    public static class GraphReader
    {
        /**
         * AvatarMask 的 body part → 骨骼。Unity 的 mask UI 只有这 13 个开关，
         * 且没有公开 API 反查「哪些骨骼属于该 part」，所以按官方 UI 的分组手工映射。
         * 未列出的 part（HandIK / FootIK 里的 IK goal）没有对应骨骼，返回空。
         */
        static HumanBodyBones[] BonesOf(AvatarMaskBodyPart part)
        {
            switch (part)
            {
                case AvatarMaskBodyPart.Root:
                    return new[] { HumanBodyBones.Hips };
                case AvatarMaskBodyPart.Body:
                    return new[]
                    {
                        HumanBodyBones.Spine, HumanBodyBones.Chest,
                        HumanBodyBones.UpperChest, HumanBodyBones.Neck,
                    };
                case AvatarMaskBodyPart.Head:
                    return new[]
                    {
                        HumanBodyBones.Head, HumanBodyBones.LeftEye,
                        HumanBodyBones.RightEye, HumanBodyBones.Jaw,
                    };
                case AvatarMaskBodyPart.LeftArm:
                    return new[]
                    {
                        HumanBodyBones.LeftShoulder, HumanBodyBones.LeftUpperArm,
                        HumanBodyBones.LeftLowerArm, HumanBodyBones.LeftHand,
                    };
                case AvatarMaskBodyPart.RightArm:
                    return new[]
                    {
                        HumanBodyBones.RightShoulder, HumanBodyBones.RightUpperArm,
                        HumanBodyBones.RightLowerArm, HumanBodyBones.RightHand,
                    };
                case AvatarMaskBodyPart.LeftLeg:
                    return new[] { HumanBodyBones.LeftUpperLeg, HumanBodyBones.LeftLowerLeg };
                case AvatarMaskBodyPart.RightLeg:
                    return new[] { HumanBodyBones.RightUpperLeg, HumanBodyBones.RightLowerLeg };
                case AvatarMaskBodyPart.LeftFingers:
                    return new[]
                    {
                        HumanBodyBones.LeftThumbProximal, HumanBodyBones.LeftThumbIntermediate,
                        HumanBodyBones.LeftThumbDistal,
                        HumanBodyBones.LeftIndexProximal, HumanBodyBones.LeftIndexIntermediate,
                        HumanBodyBones.LeftIndexDistal,
                        HumanBodyBones.LeftMiddleProximal, HumanBodyBones.LeftMiddleIntermediate,
                        HumanBodyBones.LeftMiddleDistal,
                        HumanBodyBones.LeftRingProximal, HumanBodyBones.LeftRingIntermediate,
                        HumanBodyBones.LeftRingDistal,
                        HumanBodyBones.LeftLittleProximal, HumanBodyBones.LeftLittleIntermediate,
                        HumanBodyBones.LeftLittleDistal,
                    };
                case AvatarMaskBodyPart.RightFingers:
                    return new[]
                    {
                        HumanBodyBones.RightThumbProximal, HumanBodyBones.RightThumbIntermediate,
                        HumanBodyBones.RightThumbDistal,
                        HumanBodyBones.RightIndexProximal, HumanBodyBones.RightIndexIntermediate,
                        HumanBodyBones.RightIndexDistal,
                        HumanBodyBones.RightMiddleProximal, HumanBodyBones.RightMiddleIntermediate,
                        HumanBodyBones.RightMiddleDistal,
                        HumanBodyBones.RightRingProximal, HumanBodyBones.RightRingIntermediate,
                        HumanBodyBones.RightRingDistal,
                        HumanBodyBones.RightLittleProximal, HumanBodyBones.RightLittleIntermediate,
                        HumanBodyBones.RightLittleDistal,
                    };
                case AvatarMaskBodyPart.LeftFootIK:
                    return new[] { HumanBodyBones.LeftFoot, HumanBodyBones.LeftToes };
                case AvatarMaskBodyPart.RightFootIK:
                    return new[] { HumanBodyBones.RightFoot, HumanBodyBones.RightToes };
                default:
                    return new HumanBodyBones[0];
            }
        }

        public static GraphData Read(AnimatorController controller, ExportContext ctx)
        {
            var data = new GraphData();
            var layers = controller.layers;

            for (var i = 0; i < layers.Length; i++)
            {
                var layer = layers[i];
                var graph = new LayerGraph
                {
                    index = i,
                    name = layer.name,
                    defaultWeight = layer.defaultWeight,
                    additive =
                        layer.blendingMode == AnimatorLayerBlendingMode.Additive,
                };

                if (layer.avatarMask != null)
                {
                    graph.mask = new MaskRec();
                    for (var p = 0; p < (int)AvatarMaskBodyPart.LastBodyPart; p++)
                    {
                        if (layer.avatarMask.GetHumanoidBodyPartActive((AvatarMaskBodyPart)p))
                            graph.mask.humanoidParts.Add(((AvatarMaskBodyPart)p).ToString());
                    }

                    // humanoid 部分 → 骨骼路径。运行时靠这张表判断「这条骨骼曲线该不该写」，
                    // 不用在前端复刻 Unity 的 body part 语义。
                    var seenBones = new HashSet<string>();
                    foreach (var part in graph.mask.humanoidParts)
                    {
                        AvatarMaskBodyPart parsed;
                        if (!Enum.TryParse(part, out parsed)) continue;
                        foreach (var bone in BonesOf(parsed))
                        {
                            var t = ctx.animator != null ? ctx.animator.GetBoneTransform(bone) : null;
                            if (t == null) continue;
                            var path = AnimationUtility.CalculateTransformPath(t, ctx.root);
                            if (string.IsNullOrEmpty(path)) continue;
                            if (seenBones.Add(path)) graph.mask.bonePaths.Add(path);
                        }
                    }

                    for (var t = 0; t < layer.avatarMask.transformCount; t++)
                    {
                        if (layer.avatarMask.GetTransformActive(t))
                            graph.mask.transformPaths.Add(layer.avatarMask.GetTransformPath(t));
                    }
                }

                var ids = new Dictionary<AnimatorState, string>();
                var used = new HashSet<string>();
                var machinePairs = new List<KeyValuePair<AnimatorStateMachine, MachineRec>>();
                var rootRec = new MachineRec { id = layer.name, name = layer.name, parent = null };
                graph.machines.Add(rootRec);
                machinePairs.Add(new KeyValuePair<AnimatorStateMachine, MachineRec>(layer.stateMachine, rootRec));

                CollectStates(layer.stateMachine, layer.name, rootRec, ids, used, machinePairs, graph, ctx);

                graph.rootMachine = rootRec.id;
                rootRec.defaultState = DefaultStateId(layer.stateMachine, ids);
                graph.entryId = rootRec.defaultState;

                var byId = new Dictionary<string, StateRec>();
                foreach (var s in graph.states) byId[s.id] = s;

                var parentOf = new Dictionary<string, KeyValuePair<AnimatorStateMachine, MachineRec>>();
                foreach (var pair in machinePairs) parentOf[pair.Value.id] = pair;

                foreach (var pair in machinePairs)
                {
                    var machine = pair.Key;
                    var rec = pair.Value;

                    foreach (var cs in machine.states)
                    {
                        if (!ids.TryGetValue(cs.state, out var stateId)) continue;
                        if (!byId.TryGetValue(stateId, out var stateRec)) continue;
                        foreach (var t in cs.state.transitions)
                        {
                            var tr = ToTransition(t, ids, machinePairs, ctx);
                            if (tr != null) stateRec.transitions.Add(tr);
                        }
                    }

                    foreach (var t in machine.entryTransitions)
                    {
                        var tr = ToTransition(t, ids, machinePairs, ctx);
                        if (tr != null) rec.entries.Add(tr);
                    }

                    foreach (var t in machine.anyStateTransitions)
                    {
                        var tr = ToTransition(t, ids, machinePairs, ctx);
                        if (tr != null) rec.anyState.Add(tr);
                    }

                    // 从这台机器出发的转移存在父机器上
                    if (rec.parent != null && parentOf.TryGetValue(rec.parent, out var parentPair))
                    {
                        foreach (var t in parentPair.Key.GetStateMachineTransitions(machine))
                        {
                            var tr = ToTransition(t, ids, machinePairs, ctx);
                            if (tr != null)
                            {
                                tr.viaMachine = false;
                                rec.exits.Add(tr);
                            }
                        }
                    }

                    ctx.transitionCount += rec.entries.Count + rec.anyState.Count + rec.exits.Count;
                }

                data.layers.Add(graph);
            }

            return data;
        }

        static void CollectStates(AnimatorStateMachine machine, string prefix, MachineRec machineRec,
            Dictionary<AnimatorState, string> ids, HashSet<string> used,
            List<KeyValuePair<AnimatorStateMachine, MachineRec>> machinePairs, LayerGraph graph,
            ExportContext ctx)
        {
            foreach (var cs in machine.states)
            {
                var baseId = prefix + "/" + cs.state.name;
                var unique = baseId;
                var n = 2;
                while (!used.Add(unique)) unique = baseId + "#" + n++;

                ids[cs.state] = unique;
                graph.states.Add(new StateRec
                {
                    id = unique,
                    name = cs.state.name,
                    machine = machineRec.id,
                    speed = cs.state.speed,
                    speedParam = cs.state.speedParameterActive ? cs.state.speedParameter : null,
                    timeParam = cs.state.timeParameterActive ? cs.state.timeParameter : null,
                    mirror = cs.state.mirror,
                    writeDefaults = cs.state.writeDefaultValues,
                    clipKey = GraphReader.MotionToClipKey(cs.state.motion, ctx),
                    tree = GraphReader.MotionToTree(cs.state.motion, ctx),
                    transitions = new List<TransitionRec>(),
                    behaviours = ReadBehaviours(cs.state, graph),
                });
            }

            foreach (var cm in machine.stateMachines)
            {
                var childBase = machineRec.id + "/" + cm.stateMachine.name;
                var childId = childBase;
                var dup = 2;
                while (machinePairs.Exists(p => p.Value.id == childId)) childId = childBase + "#" + dup++;

                var childRec = new MachineRec
                {
                    id = childId,
                    name = cm.stateMachine.name,
                    parent = machineRec.id,
                };
                graph.machines.Add(childRec);
                machinePairs.Add(new KeyValuePair<AnimatorStateMachine, MachineRec>(cm.stateMachine, childRec));

                CollectStates(cm.stateMachine, prefix + "/" + cm.stateMachine.name, childRec, ids, used,
                    machinePairs, graph, ctx);
                childRec.defaultState = DefaultStateId(cm.stateMachine, ids);
            }
        }

        static string DefaultStateId(AnimatorStateMachine machine, Dictionary<AnimatorState, string> ids)
        {
            if (machine.defaultState != null && ids.TryGetValue(machine.defaultState, out var id)) return id;
            if (machine.states.Length > 0 && ids.TryGetValue(machine.states[0].state, out var first)) return first;
            foreach (var cm in machine.stateMachines)
            {
                var nested = DefaultStateId(cm.stateMachine, ids);
                if (!string.IsNullOrEmpty(nested)) return nested;
            }

            return string.Empty;
        }

        /**
         * 状态转移是 AnimatorStateTransition，入口 / 机器转移是 AnimatorTransition，
         * 两者共同基类是 AnimatorTransitionBase（没有继承关系，不能只写其中一个）。
         */
        static TransitionRec ToTransition(AnimatorTransitionBase t, Dictionary<AnimatorState, string> ids,
            List<KeyValuePair<AnimatorStateMachine, MachineRec>> machinePairs, ExportContext ctx)
        {
            if (t.mute) return null;

            var state = t as AnimatorStateTransition;
            var rec = new TransitionRec
            {
                duration = state != null ? state.duration : 0f,
                hasExitTime = state != null && state.hasExitTime,
                exitTime = state != null ? state.exitTime : 0f,
                // isExit 在基类上（AnimatorTransition 也有）。之前只在 AnimatorStateTransition
                // 上读，机器节点那条「退出到上层」的转移就被当成无目标的空转移丢掉了，
                // 表现是手势切走后回不来（子机退出后父机的入口转移不重跑）。
                exit = t.isExit,
            };

            if (!rec.exit && !FillTarget(rec, t, ids, machinePairs)) return null;

            FillConditions(rec, t, ctx);
            return rec;
        }

        static bool FillTarget(TransitionRec rec, AnimatorTransitionBase t, Dictionary<AnimatorState, string> ids,
            List<KeyValuePair<AnimatorStateMachine, MachineRec>> machinePairs)
        {
            if (t.destinationState != null)
            {
                string to;
                if (ids.TryGetValue(t.destinationState, out to)) rec.to = to;
            }
            else if (t.destinationStateMachine != null)
            {
                var pair = machinePairs.Find(p => p.Key == t.destinationStateMachine);
                if (pair.Value != null)
                {
                    rec.toMachine = pair.Value.id;
                    rec.viaMachine = true;
                    rec.to = pair.Value.defaultState;
                }
            }

            return !string.IsNullOrEmpty(rec.to) || !string.IsNullOrEmpty(rec.toMachine);
        }

        static void FillConditions(TransitionRec rec, AnimatorTransitionBase t, ExportContext ctx)
        {
            foreach (var c in t.conditions)
            {
                rec.conditions.Add(new CondRec
                {
                    param = c.parameter,
                    mode = ConditionMode(c.mode, ctx),
                    threshold = c.threshold,
                });
            }
        }

        static string ConditionMode(AnimatorConditionMode mode, ExportContext ctx)
        {
            switch (mode)
            {
                case AnimatorConditionMode.If: return "if";
                case AnimatorConditionMode.IfNot: return "ifNot";
                case AnimatorConditionMode.Greater: return "greater";
                case AnimatorConditionMode.Less: return "less";
                case AnimatorConditionMode.Equals: return "equals";
                case AnimatorConditionMode.NotEqual: return "notEqual";
                default:
                    ctx.unknownConditionModes.Add(((int)mode).ToString());
                    return ((int)mode).ToString(CultureInfo.InvariantCulture);
            }
        }

        static List<BehaviourRec> ReadBehaviours(AnimatorState state, LayerGraph graph)
        {
            var list = new List<BehaviourRec>();
            foreach (var behaviour in state.behaviours)
            {
                if (behaviour == null) continue;
                var name = behaviour.GetType().Name;
                var so = new SerializedObject(behaviour);

                if (name == "VRCAvatarParameterDriver")
                {
                    var rec = new BehaviourRec { kind = "setParams", typeName = name };
                    var arr = so.FindProperty("parameters");
                    if (arr != null && arr.isArray)
                    {
                        for (var i = 0; i < arr.arraySize; i++)
                        {
                            var el = arr.GetArrayElementAtIndex(i);
                            var elType = el.FindPropertyRelative("type")?.intValue ?? 0;
                            var op = DriverOp(elType);
                            rec.paramsList.Add(new ParamSet
                            {
                                name = el.FindPropertyRelative("name")?.stringValue ?? string.Empty,
                                op = op,
                                value = el.FindPropertyRelative("value")?.floatValue ?? 0f,
                                // 字段名是 source（反射 VRC_AvatarParameterDriver.Parameter 得到），不是 sourceParam
                                source = op == "copy" ? el.FindPropertyRelative("source")?.stringValue : null,
                                min = el.FindPropertyRelative("valueMin")?.floatValue ?? 0f,
                                max = el.FindPropertyRelative("valueMax")?.floatValue ?? 0f,
                            });
                        }
                    }

                    list.Add(rec);
                }
                else if (name == "VRCPlayableLayerControl")
                {
                    // 注意：这个组件改的是「整个播放层」的权重，不是层索引。
                    // 它的 `layer` 是 BlendableLayer 枚举（Action=0/FX=1/Gesture=2/Additive=3）。
                    list.Add(new BehaviourRec
                    {
                        kind = "setPlayableWeight",
                        typeName = name,
                        playable = PlayableName(so.FindProperty("layer")?.intValue ?? 0),
                        weight = so.FindProperty("goalWeight")?.floatValue ?? 0f,
                        duration = so.FindProperty("blendDuration")?.floatValue ?? 0f,
                    });
                }
                else if (name == "VRCAnimatorLayerControl")
                {
                    list.Add(new BehaviourRec
                    {
                        kind = "setLayerWeight",
                        typeName = name,
                        playable = PlayableName(so.FindProperty("playable")?.intValue ?? 1),
                        layerIndex = so.FindProperty("layer")?.intValue ?? 0,
                        weight = so.FindProperty("goalWeight")?.floatValue ?? 0f,
                        duration = so.FindProperty("blendDuration")?.floatValue ?? 0f,
                    });
                }
                else
                {
                    list.Add(new BehaviourRec { kind = "noop", typeName = name });
                }
            }

            return list;
        }

        // VRC_PlayableLayerControl.BlendableLayer 的顺序（实测 SDK 3.9）：
        // Action=0 / FX=1 / Gesture=2 / Additive=3
        static string PlayableName(int value)
        {
            switch (value)
            {
                case 0: return "Action";
                case 1: return "FX";
                case 2: return "Gesture";
                case 3: return "Additive";
                default: return "FX";
            }
        }

        static string DriverOp(int type)
        {
            switch (type)
            {
                case 0: return "set";
                case 1: return "add";
                case 2: return "random";
                case 3: return "copy";
                default: return "set";
            }
        }

        public static string MotionToClipKey(Motion motion, ExportContext ctx)
        {
            var clip = motion as AnimationClip;
            return clip == null ? null : ctx.RegisterClip(clip);
        }

        public static TreeRec MotionToTree(Motion motion, ExportContext ctx)
        {
            var tree = motion as BlendTree;
            if (tree == null) return null;

            var is1D = tree.blendType == BlendTreeType.Simple1D;
            var rec = new TreeRec
            {
                blendType = tree.blendType.ToString(),
                param = tree.blendParameter,
                paramY = is1D ? null : tree.blendParameterY,
            };

            foreach (var child in tree.children)
            {
                rec.children.Add(new TreeChild
                {
                    clipKey = MotionToClipKey(child.motion, ctx),
                    tree = MotionToTree(child.motion, ctx),
                    threshold = child.threshold,
                    pos = child.position,
                    speed = child.timeScale,
                });
            }

            return rec;
        }
    }

    // =====================================================================
    // 导出上下文：clip 注册、曲线烘焙、humanoid 采样
    // =====================================================================

    public sealed class ExportContext
    {
        public Transform root;
        public Animator animator;
        public HumanPoseHandler humanPose;
        public HumanPose pose;
        public readonly Dictionary<string, AnimationClip> clips = new Dictionary<string, AnimationClip>();
        public readonly Dictionary<string, List<CurveRec>> bakedCurves =
            new Dictionary<string, List<CurveRec>>();
        public readonly Dictionary<string, bool> activeDefaults = new Dictionary<string, bool>();
        public readonly HashSet<string> activePaths = new HashSet<string>();
        public readonly HashSet<string> unknownConditionModes = new HashSet<string>();
        public readonly Dictionary<string, int> unsupportedProps = new Dictionary<string, int>();

        public int layerCount;
        public int stateCount;
        public int transitionCount;
        public int curveCount;
        public int unsupportedCurves;
        public int ignoredBehaviours;
        public int humanoidClipCount;
        public int mirroredStates;
        public int layerControlCount;
        public int playableControlCount;
        public int constraintCount;
        public int constraintSources;
        public int unsupportedConstraints;

        readonly Dictionary<AnimationClip, string> clipKeys = new Dictionary<AnimationClip, string>();

        public static void ctxCount(Dictionary<string, int> map, string key)
        {
            if (string.IsNullOrEmpty(key)) key = "(empty)";
            map.TryGetValue(key, out var n);
            map[key] = n + 1;
        }

        public string RegisterClip(AnimationClip clip)
        {
            if (clip == null) return null;
            if (clipKeys.TryGetValue(clip, out var existing)) return existing;

            var baseKey = "c_" + clip.name;
            var key = baseKey;
            var n = 2;
            while (clips.ContainsKey(key)) key = baseKey + "#" + n++;

            clipKeys[clip] = key;
            clips[key] = clip;
            return key;
        }

        public void Bake(AnimationClip clip, string key)
        {
            var list = new List<CurveRec>();
            var groups = new Dictionary<string, CurveGroup>();

            foreach (var binding in AnimationUtility.GetCurveBindings(clip))
            {
                var curve = AnimationUtility.GetEditorCurve(clip, binding);
                if (curve == null || curve.length == 0) continue;

                // humanoid 肌肉曲线（classID 95）：整体走 HumanPoseHandler 采样
                if (binding.type == typeof(Animator))
                {
                    HumanoidBaker.Collect(clip, binding.propertyName, curve, this);
                    continue;
                }

                var prop = binding.propertyName;
                if (prop == "m_IsActive")
                {
                    activePaths.Add(binding.path);
                    list.Add(CurveRec.Scalar(binding.path, "active", curve, true));
                    continue;
                }

                if (prop.StartsWith("blendShape.", StringComparison.Ordinal))
                {
                    list.Add(CurveRec.Scalar(binding.path, "morph", curve, false,
                        prop.Substring("blendShape.".Length), 0.01f));
                    continue;
                }

                if (prop.StartsWith("material.", StringComparison.Ordinal) ||
                    prop.StartsWith("materials.", StringComparison.Ordinal))
                {
                    MaterialChannel(binding.path, prop, curve, groups);
                    continue;
                }

                if (!TransformChannel(binding.path, prop, curve, groups))
                {
                    unsupportedCurves++;
                    ctxCount(unsupportedProps, prop);
                }
            }

            foreach (var group in groups.Values)
            {
                var rec = group.Build();
                if (rec != null) list.Add(rec);
            }

            HumanoidBaker.Flush(this, clip, key, list);

            curveCount += list.Count;
            bakedCurves[key] = list;
        }

        static void MaterialChannel(string path, string prop, AnimationCurve curve,
            Dictionary<string, CurveGroup> groups)
        {
            var body = prop;
            var prefixEnd = body.IndexOf('.');
            if (prefixEnd < 0) return;
            body = body.Substring(prefixEnd + 1);

            var dot = body.LastIndexOf('.');
            var component = string.Empty;
            if (dot > 0 && body.Length - dot == 2)
            {
                component = body.Substring(dot + 1);
                body = body.Substring(0, dot);
            }

            var key = "mat|" + path + "|" + body;
            if (!groups.TryGetValue(key, out var group))
                groups[key] = group = new CurveGroup(path, "mat", body);
            group.Add(component, curve);
        }

        static bool TransformChannel(string path, string prop, AnimationCurve curve,
            Dictionary<string, CurveGroup> groups)
        {
            string channel;
            string component;

            if (prop.StartsWith("m_LocalPosition.", StringComparison.Ordinal))
            {
                channel = "pos";
                component = prop.Substring("m_LocalPosition.".Length);
            }
            else if (prop.StartsWith("m_LocalRotation.", StringComparison.Ordinal))
            {
                channel = "rot";
                component = prop.Substring("m_LocalRotation.".Length);
            }
            else if (prop.StartsWith("m_LocalScale.", StringComparison.Ordinal))
            {
                channel = "scale";
                component = prop.Substring("m_LocalScale.".Length);
            }
            else if (prop.IndexOf("EulerAngles", StringComparison.Ordinal) >= 0)
            {
                channel = "euler";
                component = prop.Substring(prop.LastIndexOf('.') + 1);
            }
            else
            {
                return false;
            }

            var key = channel + "|" + path;
            if (!groups.TryGetValue(key, out var group))
                groups[key] = group = new CurveGroup(path, channel, null);
            group.Add(component, curve);
            return true;
        }
    }

    // 同一条通道的多个分量（x/y/z/w），合并成一条曲线记录
    public sealed class CurveGroup
    {
        readonly string path;
        readonly string channel;
        readonly string target;
        readonly Dictionary<string, AnimationCurve> components = new Dictionary<string, AnimationCurve>();

        public CurveGroup(string path, string channel, string target)
        {
            this.path = path;
            this.channel = channel;
            this.target = target;
        }

        public void Add(string component, AnimationCurve curve)
        {
            components[component ?? string.Empty] = curve;
        }

        public CurveRec Build()
        {
            // 材质标量属性（如 _Cutoff）没有 .r 后缀，按一个分量处理
            var scalarChannel = channel == "mat" && components.ContainsKey(string.Empty);
            var order = scalarChannel ? new List<string> { string.Empty } : ChannelOrder(channel);

            var curves = new List<AnimationCurve>();
            foreach (var c in order)
            {
                if (components.TryGetValue(c, out var curve) && curve.length > 0) curves.Add(curve);
                else curves.Add(Constant(c == "w" ? 1f : 0f));
            }

            var times = UnionTimes(curves);
            if (times.Length == 0) return null;

            return CurveRec.Vector(path, channel, target, order.Count, curves, times);
        }

        static AnimationCurve Constant(float value)
        {
            var c = new AnimationCurve();
            c.AddKey(0f, value);
            c.AddKey(1f, value);
            return c;
        }

        static List<string> ChannelOrder(string channel)
        {
            switch (channel)
            {
                case "rot": return new List<string> { "x", "y", "z", "w" };
                case "pos":
                case "scale":
                case "euler": return new List<string> { "x", "y", "z" };
                case "mat": return new List<string> { "r", "g", "b", "a" };
                default: return new List<string> { string.Empty };
            }
        }

        static float[] UnionTimes(List<AnimationCurve> curves)
        {
            var all = new List<float>();
            foreach (var curve in curves)
                foreach (var k in curve.keys) all.Add(k.time);
            all.Sort();

            var result = new List<float>();
            foreach (var t in all)
                if (result.Count == 0 || t - result[result.Count - 1] > 1e-4f)
                    result.Add(t);
            return result.ToArray();
        }
    }

    // =====================================================================
    // humanoid 肌肉曲线 → 骨骼局部旋转
    // =====================================================================

    public static class HumanoidBaker
    {
        sealed class ClipMuscles
        {
            public readonly Dictionary<int, AnimationCurve> muscles = new Dictionary<int, AnimationCurve>();
            public readonly Dictionary<string, AnimationCurve> rootT = new Dictionary<string, AnimationCurve>();
            public readonly Dictionary<string, AnimationCurve> rootQ = new Dictionary<string, AnimationCurve>();
            public readonly HashSet<string> ikTargets = new HashSet<string>();

            public bool Any => muscles.Count > 0 || rootT.Count > 0 || rootQ.Count > 0;
        }

        static readonly Dictionary<AnimationClip, ClipMuscles> cache =
            new Dictionary<AnimationClip, ClipMuscles>();

        // clip 里写的肌肉名是 "RightHand.Thumb.1 Stretched"，HumanTrait 里是 "Right Thumb 1 Stretched"，
        // 两套命名都要能吃，统一归一化后建索引。
        static Dictionary<string, int> muscleIndex;

        static void EnsureIndex()
        {
            if (muscleIndex != null) return;
            muscleIndex = new Dictionary<string, int>();
            for (var i = 0; i < HumanTrait.MuscleCount; i++)
                muscleIndex[Normalize(HumanTrait.MuscleName[i])] = i;
        }

        static string Normalize(string name)
        {
            if (string.IsNullOrEmpty(name)) return string.Empty;
            var s = name.Replace("LeftHand.", "Left ").Replace("RightHand.", "Right ");
            var sb = new StringBuilder(s.Length);
            foreach (var c in s.ToLowerInvariant())
                if (char.IsLetterOrDigit(c)) sb.Append(c);
            return sb.ToString();
        }

        public static void Reset()
        {
            cache.Clear();
            muscleIndex = null;
        }

        static bool IsIkTarget(string name)
        {
            if (name.Length < 7) return false;
            var side = name.StartsWith("Left", StringComparison.Ordinal) ||
                       name.StartsWith("Right", StringComparison.Ordinal);
            if (!side) return false;
            var rest = name.Substring(5);
            return rest.StartsWith("FootT.", StringComparison.Ordinal) ||
                   rest.StartsWith("FootQ.", StringComparison.Ordinal) ||
                   rest.StartsWith("HandT.", StringComparison.Ordinal) ||
                   rest.StartsWith("HandQ.", StringComparison.Ordinal);
        }

        static ClipMuscles Get(AnimationClip clip)
        {
            if (!cache.TryGetValue(clip, out var entry))
                cache[clip] = entry = new ClipMuscles();
            return entry;
        }

        public static void Collect(AnimationClip clip, string muscleName, AnimationCurve curve,
            ExportContext ctx)
        {
            var entry = Get(clip);

            if (muscleName.StartsWith("RootT.", StringComparison.Ordinal))
            {
                entry.rootT[muscleName.Substring(6)] = curve;
                return;
            }

            if (muscleName.StartsWith("RootQ.", StringComparison.Ordinal))
            {
                entry.rootQ[muscleName.Substring(6)] = curve;
                return;
            }

            // 手脚 IK 目标，浏览器端不跑 IK，单独计数
            if (IsIkTarget(muscleName))
            {
                entry.ikTargets.Add(muscleName);
                return;
            }

            EnsureIndex();
            if (!muscleIndex.TryGetValue(Normalize(muscleName), out var index))
            {
                ctx.unsupportedCurves++;
                if (!ctx.unsupportedProps.ContainsKey(muscleName)) ctx.unsupportedProps[muscleName] = 0;
                ctx.unsupportedProps[muscleName]++;
                return;
            }

            entry.muscles[index] = curve;
        }

        public static void Flush(ExportContext ctx, AnimationClip clip, string clipKey, List<CurveRec> into)
        {
            if (!cache.TryGetValue(clip, out var entry) || !entry.Any) return;

            var times = new List<float>();
            foreach (var c in entry.muscles.Values) foreach (var k in c.keys) times.Add(k.time);
            foreach (var c in entry.rootT.Values) foreach (var k in c.keys) times.Add(k.time);
            foreach (var c in entry.rootQ.Values) foreach (var k in c.keys) times.Add(k.time);
            times.Sort();

            var sampled = new List<float>();
            foreach (var t in times)
                if (sampled.Count == 0 || t - sampled[sampled.Count - 1] > 1e-4f)
                    sampled.Add(t);
            if (sampled.Count == 0) { cache.Remove(clip); return; }

            ctx.humanoidClipCount++;

            var animator = ctx.root.GetComponent<Animator>();
            var bones = new List<Transform>();
            foreach (HumanBodyBones bone in Enum.GetValues(typeof(HumanBodyBones)))
            {
                if (bone == HumanBodyBones.LastBone) continue;
                var t = animator != null ? animator.GetBoneTransform(bone) : null;
                if (t != null && !bones.Contains(t)) bones.Add(t);
            }

            var hips = animator != null ? animator.GetBoneTransform(HumanBodyBones.Hips) : null;

            // rest 基准：所有肌肉归零后的姿势，用来判断某根骨骼这一段有没有真的动
            var restPose = new HumanPose { muscles = new float[HumanTrait.MuscleCount] };
            ctx.humanPose.GetHumanPose(ref restPose);

            var rest = new Dictionary<Transform, Quaternion>();
            foreach (var bone in bones) rest[bone] = bone.localRotation;
            var restHips = hips != null ? hips.localPosition : Vector3.zero;

            var rotations = new Dictionary<Transform, List<Quaternion>>();
            var hipsPositions = new List<Vector3>();
            foreach (var bone in bones) rotations[bone] = new List<Quaternion>();

            var pose = ctx.pose;
            foreach (var t in sampled)
            {
                for (var i = 0; i < pose.muscles.Length; i++) pose.muscles[i] = 0f;
                foreach (var kv in entry.muscles) pose.muscles[kv.Key] = kv.Value.Evaluate(t);

                pose.bodyPosition = entry.rootT.Count > 0
                    ? new Vector3(Eval(entry.rootT, "x", t), Eval(entry.rootT, "y", t), Eval(entry.rootT, "z", t))
                    : restPose.bodyPosition;
                pose.bodyRotation = entry.rootQ.Count > 0
                    ? new Quaternion(Eval(entry.rootQ, "x", t), Eval(entry.rootQ, "y", t),
                        Eval(entry.rootQ, "z", t), Eval(entry.rootQ, "w", t))
                    : restPose.bodyRotation;

                ctx.humanPose.SetHumanPose(ref pose);

                foreach (var bone in bones) rotations[bone].Add(bone.localRotation);
                if (hips != null) hipsPositions.Add(hips.localPosition);
            }

            foreach (var kv in rotations)
            {
                if (kv.Value.Count == 0) continue;

                var moved = Quaternion.Angle(rest[kv.Key], kv.Value[0]) > 0.01f;
                for (var i = 1; i < kv.Value.Count && !moved; i++)
                    if (Quaternion.Angle(kv.Value[0], kv.Value[i]) > 0.01f) moved = true;
                if (!moved) continue;

                var values = new float[sampled.Count * 4];
                for (var i = 0; i < sampled.Count; i++)
                {
                    var q = kv.Value[i];
                    values[i * 4] = q.x;
                    values[i * 4 + 1] = q.y;
                    values[i * 4 + 2] = q.z;
                    values[i * 4 + 3] = q.w;
                }

                var path = AnimationUtility.CalculateTransformPath(kv.Key, ctx.root);
                into.Add(CurveRec.Raw(path, "rot", null, "linear", sampled.ToArray(), values, 4));
            }

            if (hips != null && hipsPositions.Count > 0)
            {
                var moved = Vector3.Distance(restHips, hipsPositions[0]) > 1e-4f;
                for (var i = 1; i < hipsPositions.Count && !moved; i++)
                    if (Vector3.Distance(hipsPositions[0], hipsPositions[i]) > 1e-4f) moved = true;

                if (moved)
                {
                    var values = new float[sampled.Count * 3];
                    for (var i = 0; i < sampled.Count; i++)
                    {
                        values[i * 3] = hipsPositions[i].x;
                        values[i * 3 + 1] = hipsPositions[i].y;
                        values[i * 3 + 2] = hipsPositions[i].z;
                    }

                    var path = AnimationUtility.CalculateTransformPath(hips, ctx.root);
                    into.Add(CurveRec.Raw(path, "pos", null, "linear", sampled.ToArray(), values, 3));
                }
            }

            cache.Remove(clip);
        }

        static float Eval(Dictionary<string, AnimationCurve> curves, string key, float t) =>
            curves.TryGetValue(key, out var c) ? c.Evaluate(t) : 0f;
    }

    // =====================================================================
    // 曲线记录
    // =====================================================================

    public sealed class CurveRec
    {
        public string path;
        public string channel;
        public string target;
        public string mode;
        public float[] times;
        public float[] values;
        public float[] inTangents;
        public float[] outTangents;

        public static CurveRec Scalar(string path, string channel, AnimationCurve curve, bool step,
            string target = null, float scale = 1f)
        {
            var keys = curve.keys;
            var allSame = true;
            for (var i = 1; i < keys.Length; i++)
                if (Mathf.Abs(keys[i].value - keys[0].value) > 1e-6f) { allSame = false; break; }

            var times = new List<float>();
            var values = new List<float>();

            if (allSame)
            {
                times.Add(keys[0].time);
                values.Add(keys[0].value * scale);
            }
            else
            {
                foreach (var k in keys)
                {
                    times.Add(k.time);
                    values.Add(k.value * scale);
                }
            }

            return Raw(path, channel, target, step ? "step" : "linear",
                times.ToArray(), values.ToArray(), 1);
        }

        public static CurveRec Vector(string path, string channel, string target, int arity,
            List<AnimationCurve> curves, float[] times)
        {
            var values = new float[times.Length * arity];
            var inT = new float[times.Length * arity];
            var outT = new float[times.Length * arity];
            var cubic = false;

            for (var i = 0; i < times.Length; i++)
            {
                for (var c = 0; c < arity; c++)
                {
                    var curve = curves[c];
                    var idx = i * arity + c;
                    values[idx] = curve.Evaluate(times[i]);

                    var slope = SlopeAt(curve, times[i]);
                    inT[idx] = slope;
                    outT[idx] = slope;

                    // 只有位置/缩放走 Hermite；旋转用 nlerp 更稳，避免稀疏关键帧下的过冲
                    if ((channel == "pos" || channel == "scale") && Mathf.Abs(slope) > 1e-4f)
                        cubic = true;
                }
            }

            if (channel == "euler")
            {
                var rot = new float[times.Length * 4];
                for (var i = 0; i < times.Length; i++)
                {
                    var q = Quaternion.Euler(values[i * 3], values[i * 3 + 1], values[i * 3 + 2]);
                    rot[i * 4] = q.x;
                    rot[i * 4 + 1] = q.y;
                    rot[i * 4 + 2] = q.z;
                    rot[i * 4 + 3] = q.w;
                }

                return Raw(path, "rot", null, "linear", times, rot, 4);
            }

            if (channel == "rot")
            {
                for (var i = 0; i < times.Length; i++) Normalize(values, i * 4);
                return Raw(path, "rot", null, "linear", times, values, 4);
            }

            return Raw(path, channel, target, cubic ? "cubic" : "linear", times, values, arity,
                cubic ? inT : null, cubic ? outT : null);
        }

        static void Normalize(float[] values, int offset)
        {
            var x = values[offset];
            var y = values[offset + 1];
            var z = values[offset + 2];
            var w = values[offset + 3];
            var len = Mathf.Sqrt(x * x + y * y + z * z + w * w);
            if (len < 1e-6f)
            {
                values[offset] = 0;
                values[offset + 1] = 0;
                values[offset + 2] = 0;
                values[offset + 3] = 1;
                return;
            }

            values[offset] = x / len;
            values[offset + 1] = y / len;
            values[offset + 2] = z / len;
            values[offset + 3] = w / len;
        }

        static float SlopeAt(AnimationCurve curve, float time)
        {
            var keys = curve.keys;
            for (var i = 0; i < keys.Length; i++)
                if (Mathf.Abs(keys[i].time - time) < 1e-4f)
                    return (keys[i].inTangent + keys[i].outTangent) * 0.5f;

            const float d = 1e-3f;
            return (curve.Evaluate(time + d) - curve.Evaluate(time - d)) / (2 * d);
        }

        public static CurveRec Raw(string path, string channel, string target, string mode,
            float[] times, float[] values, int arity,
            float[] inT = null, float[] outT = null)
        {
            return new CurveRec
            {
                path = path ?? string.Empty,
                channel = channel,
                target = target,
                mode = mode,
                times = times,
                values = values,
                inTangents = inT,
                outTangents = outT,
            };
        }

        /// <summary>
        /// Unity（左手系）→ glTF / three（右手系）的坐标换算，**在序列化这一处统一做**：
        /// 位移 (x, y, z) → (−x, y, z)，旋转 (x, y, z, w) → (x, −y, −z, w)，缩放不动。
        /// 依据：koharu.vrm 里每个骨骼节点与 Unity 同名骨骼实测都满足这两条
        /// （`UpperArm.L` 位移 x 符号相反、`Shoulder.L` 旋转 y/z 符号相反，见 docs §6.6）。
        /// 漏掉的后果是「腿和躯干看着对、手臂折进胸口、翅膀朝上、手指畸形」——
        /// 因为腿和脊柱的旋转基本只绕 X 轴，取反 y/z 不变；手臂是绕 Z 的，符号一错就反向。
        /// </summary>
        static float VrmSign(string channel, int component)
        {
            if (channel == "rot") return component == 0 || component == 3 ? 1f : -1f;
            if (channel == "pos") return component == 0 ? -1f : 1f;
            return 1f;
        }

        static int ChannelStride(string channel)
        {
            if (channel == "rot") return 4;
            if (channel == "pos" || channel == "scale") return 3;
            return 0;
        }

        public void Write(JsonWriter w)
        {
            var stride = ChannelStride(channel);
            w.BeginObject().Key("path").Value(path).Key("ch").Value(channel);
            if (!string.IsNullOrEmpty(target)) w.Key("target").Value(target);
            w.Key("mode").Value(mode).Key("t").BeginArray();
            foreach (var t in times) w.Value(t);
            w.EndArray().Key("v").BeginArray();
            if (stride > 0)
            {
                for (var i = 0; i < values.Length; i++)
                    w.Value(values[i] * VrmSign(channel, i % stride));
            }
            else
            {
                foreach (var v in values) w.Value(v);
            }
            w.EndArray();

            if (inTangents != null)
            {
                w.Key("i").BeginArray();
                foreach (var v in inTangents) w.Value(v);
                w.EndArray().Key("o").BeginArray();
                foreach (var v in outTangents) w.Value(v);
                w.EndArray();
            }

            w.EndObject();
        }
    }

    // ---------- 收尾：active 默认值 ----------

    public static class EdgeCases
    {
        public static void Resolve(GameObject instance, ExportContext ctx)
        {
            foreach (var path in ctx.activePaths)
            {
                var t = string.IsNullOrEmpty(path) ? instance.transform : instance.transform.Find(path);
                if (t == null) continue;
                ctx.activeDefaults[path] = t.gameObject.activeSelf;
            }
        }
    }

    // =====================================================================
    // 约束（VRChat Parent / Position / Rotation / Scale / Aim）
    // =====================================================================

    /// <summary>
    /// 导出头像上的 VRChat 约束。
    ///
    /// **为什么必须导出**：koharu 的书 `Book_center` 挂的是 `VRCParentConstraint → Hand.R`，
    /// AFK 动画只写 `khr_book_root` 的显隐、从不写它的位移，书能被"拿在手里"全靠约束在
    /// LateUpdate 里把它搬到手上。不导出就是「书留在原点、人在旁边看书」。
    ///
    /// **偏移语义**（对着 koharu 实测）：`ParentPositionOffset` 是目标在**源物体局部空间**里的
    /// 位置，`ParentRotationOffset` 是同一空间里的欧拉角；用
    /// `world = source.matrixWorld * offset` 求值，再换算回目标父节点的局部空间。
    /// 坐标换算与曲线同一套（`VrmAxis`），只在序列化这一处做。
    ///
    /// 对 VRC SDK 零编译期依赖：类型名 + SerializedObject 读取，SDK 版本变了也不会编译失败。
    /// </summary>
    public static class ConstraintReader
    {
        const int MaxSources = 16;

        public static void Write(Transform root, JsonWriter w, ExportContext ctx)
        {
            foreach (var t in root.GetComponentsInChildren<Transform>(true))
            {
                foreach (var component in t.GetComponents<Component>())
                {
                    if (component == null) continue;
                    var kind = KindOf(component.GetType().Name);
                    if (kind == null) continue;

                    var so = new SerializedObject(component);
                    var sources = so.FindProperty("Sources");
                    if (sources == null)
                    {
                        // Unity 内置约束（ParentConstraint 之类）用 m_Sources 数组；
                        // VRChat 头像不会用它们，记一笔别假装导出了
                        ctx.unsupportedConstraints++;
                        ExportContext.ctxCount(ctx.unsupportedProps, component.GetType().Name);
                        continue;
                    }

                    var targetPath = AnimationUtility.CalculateTransformPath(t, root);
                    var isActive = so.FindProperty("IsActive");
                    var weight = so.FindProperty("GlobalWeight");

                    w.BeginObject()
                        .Key("target").Value(targetPath)
                        .Key("kind").Value(kind)
                        .Key("active").Value(isActive == null || isActive.boolValue)
                        .Key("weight").Value(weight == null ? 1f : weight.floatValue);

                    WriteAffects(w, "affectsPos", so, "AffectsPositionX", "AffectsPositionY", "AffectsPositionZ");
                    WriteAffects(w, "affectsRot", so, "AffectsRotationX", "AffectsRotationY", "AffectsRotationZ");

                    if (kind == "aim")
                    {
                        var aim = so.FindProperty("AimAxis");
                        var up = so.FindProperty("UpAxis");
                        if (aim != null) WriteVector3(w, "aimAxis", aim.vector3Value, true);
                        if (up != null) WriteVector3(w, "upAxis", up.vector3Value, true);
                    }

                    w.Key("sources").BeginArray();
                    for (var i = 0; i < MaxSources; i++)
                    {
                        var transformProp = so.FindProperty($"Sources.source{i}.SourceTransform");
                        var source = transformProp == null
                            ? null
                            : transformProp.objectReferenceValue as Transform;
                        if (source == null) continue;

                        var sourceWeight = so.FindProperty($"Sources.source{i}.Weight");
                        var posProp = so.FindProperty($"Sources.source{i}.ParentPositionOffset");
                        var rotProp = so.FindProperty($"Sources.source{i}.ParentRotationOffset");

                        var offsetPos = posProp == null ? Vector3.zero : posProp.vector3Value;
                        var offsetEuler = rotProp == null ? Vector3.zero : rotProp.vector3Value;
                        var offsetRot = Quaternion.Euler(offsetEuler);

                        w.BeginObject()
                            .Key("path").Value(AnimationUtility.CalculateTransformPath(source, root))
                            .Key("weight").Value(sourceWeight == null ? 1f : sourceWeight.floatValue);
                        WriteVector3(w, "pos", VrmAxis.Position(offsetPos), false);
                        WriteQuaternion(w, "rot", VrmAxis.Rotation(offsetRot));
                        w.EndObject();
                        ctx.constraintSources++;
                    }
                    w.EndArray();
                    w.EndObject();
                    ctx.constraintCount++;
                }
            }
        }

        static void WriteAffects(JsonWriter w, string key, SerializedObject so,
            string x, string y, string z)
        {
            var px = so.FindProperty(x);
            var py = so.FindProperty(y);
            var pz = so.FindProperty(z);
            if (px == null || py == null || pz == null) return;
            w.Key(key).BeginArray()
                .Value(px.boolValue).Value(py.boolValue).Value(pz.boolValue)
                .EndArray();
        }

        static void WriteVector3(JsonWriter w, string key, Vector3 v, bool convert)
        {
            if (convert) v = VrmAxis.Position(v);
            w.Key(key).BeginArray().Value(v.x).Value(v.y).Value(v.z).EndArray();
        }

        static void WriteQuaternion(JsonWriter w, string key, Quaternion q)
        {
            w.Key(key).BeginArray().Value(q.x).Value(q.y).Value(q.z).Value(q.w).EndArray();
        }

        /// <summary>类型名 → 运行时认识的 kind；不是约束就返回 null</summary>
        static string KindOf(string typeName)
        {
            if (string.IsNullOrEmpty(typeName) || !typeName.EndsWith("Constraint", StringComparison.Ordinal))
                return null;
            if (typeName.Contains("ParentConstraint")) return "parent";
            if (typeName.Contains("PositionConstraint")) return "position";
            if (typeName.Contains("RotationConstraint")) return "rotation";
            if (typeName.Contains("ScaleConstraint")) return "scale";
            if (typeName.Contains("AimConstraint")) return "aim";
            return null;
        }
    }

    /// <summary>
    /// Unity（左手系）→ glTF / three（右手系）的换算，**只在序列化处做一次**。
    /// 曲线和约束偏移共用这一套，别在两处各写一遍。
    /// </summary>
    public static class VrmAxis
    {
        public static Vector3 Position(Vector3 v) => new Vector3(-v.x, v.y, v.z);

        public static Quaternion Rotation(Quaternion q) => new Quaternion(q.x, -q.y, -q.z, q.w);
    }

    // =====================================================================
    // JSON 写入
    // =====================================================================

    public sealed class JsonWriter
    {
        readonly StringBuilder sb = new StringBuilder(1 << 20);
        readonly Stack<bool> first = new Stack<bool>();
        bool afterKey;

        public JsonWriter BeginObject() { Separator(); sb.Append('{'); first.Push(true); return this; }
        public JsonWriter EndObject() { sb.Append('}'); first.Pop(); return this; }
        public JsonWriter BeginArray() { Separator(); sb.Append('['); first.Push(true); return this; }
        public JsonWriter EndArray() { sb.Append(']'); first.Pop(); return this; }

        public JsonWriter Key(string key)
        {
            Separator();
            sb.Append('"').Append(Escape(key)).Append("\":");
            afterKey = true;
            return this;
        }

        public JsonWriter Value(string v)
        {
            Separator();
            sb.Append('"').Append(Escape(v ?? string.Empty)).Append('"');
            return this;
        }

        public JsonWriter Value(float v)
        {
            Separator();
            if (float.IsNaN(v) || float.IsInfinity(v)) v = 0f;
            if (Mathf.Abs(v) < 1e-7f) v = 0f;
            sb.Append(v.ToString("0.######", CultureInfo.InvariantCulture));
            return this;
        }

        public JsonWriter Value(int v)
        {
            Separator();
            sb.Append(v.ToString(CultureInfo.InvariantCulture));
            return this;
        }

        public JsonWriter Value(bool v)
        {
            Separator();
            sb.Append(v ? "true" : "false");
            return this;
        }

        public JsonWriter Null()
        {
            Separator();
            sb.Append("null");
            return this;
        }

        void Separator()
        {
            if (afterKey) { afterKey = false; return; }
            if (first.Count == 0) return;
            if (!first.Peek()) sb.Append(',');
            first.Pop();
            first.Push(false);
        }

        static string Escape(string s)
        {
            var outSb = new StringBuilder(s.Length + 8);
            foreach (var c in s)
            {
                switch (c)
                {
                    case '"': outSb.Append("\\\""); break;
                    case '\\': outSb.Append("\\\\"); break;
                    case '\n': outSb.Append("\\n"); break;
                    case '\r': outSb.Append("\\r"); break;
                    case '\t': outSb.Append("\\t"); break;
                    default:
                        if (c < 0x20) outSb.Append("\\u").Append(((int)c).ToString("x4"));
                        else outSb.Append(c);
                        break;
                }
            }

            return outSb.ToString();
        }

        public override string ToString() => sb.ToString();
    }

    // ---------- 可拖入预制体的导出配置 ----------

    /// <summary>
    /// 导出配置资产：把头像 prefab 拖进来，点「导出 bundle」。
    /// 输出固定为 Unity 工程根目录下的 `&lt;prefab 名&gt;.bundle.json`，不在这里配路径。
    /// </summary>
    [CreateAssetMenu(fileName = "AvatarExporter", menuName = "Tools/Avatar Runtime/Exporter Profile")]
    public sealed class AvatarExporterProfile : ScriptableObject
    {
        [Tooltip("头像 prefab，需要带 VRCAvatarDescriptor 和 humanoid Animator")]
        public GameObject prefab;

        [HideInInspector] public string lastPath;
        [HideInInspector] public string lastResult;
        [HideInInspector] public bool lastSucceeded;

        public string PrefabPath =>
            prefab == null ? null : AssetDatabase.GetAssetPath(prefab);

        public ExportRequest ToRequest()
        {
            var path = PrefabPath;
            return new ExportRequest
            {
                prefabPath = path,
                outputPath = string.IsNullOrEmpty(path) ? null : Exporter.DefaultOutputPath(path),
            };
        }
    }

    [CustomEditor(typeof(AvatarExporterProfile))]
    public sealed class AvatarExporterProfileEditor : Editor
    {
        static readonly Color IdleBg = new Color(0.5f, 0.5f, 0.5f, 0.1f);
        static readonly Color HoverBg = new Color(0.24f, 0.52f, 0.9f, 0.22f);
        static readonly Color RejectBg = new Color(0.85f, 0.3f, 0.3f, 0.22f);
        static readonly Color EdgeColor = new Color(0.5f, 0.5f, 0.5f, 0.4f);

        AvatarExporterProfile profile;
        SerializedProperty prefabProp;
        GUIStyle titleStyle;
        GUIStyle subStyle;

        void OnEnable()
        {
            profile = (AvatarExporterProfile)target;
            prefabProp = serializedObject.FindProperty("prefab");
        }

        public override void OnInspectorGUI()
        {
            serializedObject.Update();

            DrawDropZone();
            EditorGUILayout.Space(8);
            EditorGUILayout.PropertyField(prefabProp, new GUIContent("头像 prefab"));
            serializedObject.ApplyModifiedProperties();

            var problem = Validate();
            if (problem != null) EditorGUILayout.HelpBox(problem, MessageType.Warning);

            EditorGUILayout.Space(6);
            using (new EditorGUI.DisabledScope(problem != null))
            {
                if (GUILayout.Button("导出 bundle", GUILayout.Height(30))) RunExport();
            }

            if (!string.IsNullOrEmpty(profile.lastPath))
            {
                EditorGUILayout.Space(4);
                EditorGUILayout.LabelField(
                    profile.lastSucceeded ? "已导出到" : "上次导出的位置",
                    EditorStyles.miniBoldLabel);
                EditorGUILayout.SelectableLabel(
                    profile.lastPath,
                    EditorStyles.textField,
                    GUILayout.Height(EditorGUIUtility.singleLineHeight));
            }

            if (!string.IsNullOrEmpty(profile.lastResult))
                EditorGUILayout.HelpBox(
                    profile.lastResult,
                    profile.lastSucceeded ? MessageType.Info : MessageType.Error);
        }

        /// <summary>拖拽区：接 Project 面板里的 .prefab，接了就写进 prefab 字段。</summary>
        void DrawDropZone()
        {
            if (titleStyle == null)
            {
                titleStyle = new GUIStyle(EditorStyles.boldLabel)
                {
                    alignment = TextAnchor.MiddleCenter,
                };
                subStyle = new GUIStyle(EditorStyles.miniLabel)
                {
                    alignment = TextAnchor.MiddleCenter,
                    wordWrap = true,
                };
            }

            var rect = GUILayoutUtility.GetRect(0f, 76f, GUILayout.ExpandWidth(true));
            var hover = rect.Contains(Event.current.mousePosition);

            if (
                hover
                && (
                    Event.current.type == EventType.DragUpdated
                    || Event.current.type == EventType.DragPerform
                )
            )
            {
                var candidate = FirstPrefab(DragAndDrop.objectReferences);
                DragAndDrop.visualMode =
                    candidate != null ? DragAndDropVisualMode.Copy : DragAndDropVisualMode.Rejected;

                if (candidate != null && Event.current.type == EventType.DragPerform)
                {
                    DragAndDrop.AcceptDrag();
                    prefabProp.objectReferenceValue = candidate;
                    serializedObject.ApplyModifiedProperties();
                }

                Event.current.Use();
            }

            var rejecting = hover && DragAndDrop.visualMode == DragAndDropVisualMode.Rejected;
            EditorGUI.DrawRect(rect, !hover ? IdleBg : (rejecting ? RejectBg : HoverBg));
            EditorGUI.DrawRect(new Rect(rect.x, rect.y, rect.width, 1f), EdgeColor);
            EditorGUI.DrawRect(new Rect(rect.x, rect.yMax - 1f, rect.width, 1f), EdgeColor);
            EditorGUI.DrawRect(new Rect(rect.x, rect.y, 1f, rect.height), EdgeColor);
            EditorGUI.DrawRect(new Rect(rect.xMax - 1f, rect.y, 1f, rect.height), EdgeColor);

            var picked = profile.prefab != null;
            var title = picked ? $"已选择：{profile.prefab.name}" : "把头像 prefab 拖到这里";
            var sub = picked
                ? PrefabPathLabel()
                : "从 Project 面板拖一个 .prefab 进来，或点下面输入框右侧的圆点";

            EditorGUI.LabelField(
                new Rect(rect.x + 10f, rect.y + 22f, rect.width - 20f, 20f), title, titleStyle);
            EditorGUI.LabelField(
                new Rect(rect.x + 10f, rect.y + 44f, rect.width - 20f, 20f), sub, subStyle);

            if (Event.current.type == EventType.DragExited) Repaint();
        }

        string PrefabPathLabel()
        {
            if (profile.prefab == null) return null;
            return AssetDatabase.Contains(profile.prefab)
                ? AssetDatabase.GetAssetPath(profile.prefab)
                : "（场景里的对象，导出前请换成 Project 里的 prefab）";
        }

        string Validate()
        {
            if (profile.prefab == null) return "还没选头像 prefab：把 .prefab 拖进上面的框。";
            if (!AssetDatabase.Contains(profile.prefab))
                return "拖的是场景对象，请拖 Project 面板里的 prefab 资源。";
            if (PrefabUtility.GetPrefabAssetType(profile.prefab) == PrefabAssetType.NotAPrefab)
                return "这个资产不是 prefab。";
            return null;
        }

        void RunExport()
        {
            string error;
            try
            {
                error = Exporter.Export(profile.ToRequest());
            }
            catch (Exception e)
            {
                Debug.LogException(e);
                error = e.Message;
            }

            profile.lastSucceeded = error == null;
            profile.lastPath = string.IsNullOrEmpty(profile.PrefabPath)
                ? null
                : Exporter.DefaultOutputPath(profile.PrefabPath);
            profile.lastResult = error == null
                ? $"导出成功 · {DateTime.Now:HH:mm:ss} · {Exporter.LastSummary}"
                : $"导出失败：{error}";
            EditorUtility.SetDirty(profile);
            Repaint();
        }

        /// <summary>从拖拽内容里挑第一个「项目内的 prefab 资源」。</summary>
        static GameObject FirstPrefab(UnityEngine.Object[] refs)
        {
            if (refs == null) return null;
            foreach (var reference in refs)
            {
                var go = reference as GameObject;
                if (go == null) continue;
                if (!AssetDatabase.Contains(go)) continue;
                if (PrefabUtility.GetPrefabAssetType(go) == PrefabAssetType.NotAPrefab) continue;
                return go;
            }

            return null;
        }
    }
}
#endif
