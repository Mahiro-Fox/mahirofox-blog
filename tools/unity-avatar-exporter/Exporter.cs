#if UNITY_EDITOR
// Unity 侧导出器：把 VRChat 头像的播放层控制器烘成浏览器可消费的 bundle.json。
// 设计约束见 docs/avatar-animator-runtime.md：
//   1. 只读 Unity 资产，只写自己的输出文件；
//   2. 浏览器端不解析 YAML，所有歧义（哈希属性名、条件枚举、GUID 引用、humanoid 肌肉曲线）在这里消掉；
//   3. 对 VRC SDK 零编译期依赖，全部通过类型名 + SerializedObject 读取，换 SDK 版本不会编译失败。

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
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

    public static partial class Exporter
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

            AssetDatabase.CreateAsset(profile, path);
            AssetDatabase.SaveAssets();
            EditorGUIUtility.PingObject(profile);
            Selection.activeObject = profile;
            Debug.Log($"[AvatarRuntime] 已创建导出配置 {path}：把 prefab 拖进 Inspector 的框，点「导出 bundle」。");
        }

        /// <summary>导出入口。返回 null 表示成功，否则返回给 UI 直接显示的错误原因。</summary>
        public static string Export(ExportRequest req) => RunExport(req, false);

        static string RunExport(ExportRequest req, bool verifyOnly)
        {
            var prefabPath = req.prefabPath;
            var outputPath = req.outputPath;
            if (!verifyOnly) LastSummary = null;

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
                ctx.humanoid = new HumanoidBaker(animator);
                var baked = 0;
                foreach (var kv in ctx.clips.ToList())
                {
                    baked++;
                    EditorUtility.DisplayProgressBar("Avatar Runtime",
                        $"烘焙曲线 {baked}/{ctx.clips.Count}：{kv.Value.name}",
                        0.15f + 0.7f * baked / ctx.clips.Count);
                    ctx.Bake(kv.Value, kv.Key);
                }

                if (verifyOnly) return VerifyReverseBake(ctx);
                EdgeCases.Resolve(instance, ctx);

                var w = new JsonWriter();
                w.BeginObject();
                // v10：固定人形参考姿势，保留转移和 Motion 的时间、镜像及中断配置。
                // v9：Expressions Menu（功能轮盘）——页面 / 控件 / 控件写哪个参数
                // v8：state 的 Motion Time 参数（timeParam）+ 口型同步配置（lipsync）
                // v7：约束（VRCParentConstraint 等）+ 曲线值/约束偏移统一换算到 VRM 坐标系
                // v6：曲线值与 VRM 同坐标系（Unity 左手系 → glTF 右手系，在序列化处统一换算）
                // v3：子状态机（entries / anyState / exits）+ exit 转移 + state.machine
                // v2：mask 增加 humanoid 展开后的骨骼路径、BlendTree 增加 blendType
                w.Key("version").Value(10);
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
                ctx.humanoid?.Dispose();
                EditorUtility.ClearProgressBar();
                if (instance != null) UnityEngine.Object.DestroyImmediate(instance);
            }
        }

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
    }
}
#endif
