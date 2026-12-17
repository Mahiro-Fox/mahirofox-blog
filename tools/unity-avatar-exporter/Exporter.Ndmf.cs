#if UNITY_EDITOR
using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;
using Object = UnityEngine.Object;

namespace AvatarAnimatorExporter
{
    public static partial class Exporter
    {
        // 验证与正式导出共用构建入口，验证时不烘焙片段、不写出文件。
        public static string ValidateBuild(ExportRequest request)
        {
            var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(request.prefabPath);
            if (prefab == null) throw new InvalidOperationException("找不到头像预制体");
            using (var build = new AvatarBuild())
            {
                build.Prepare(prefab, request.mode);
                var sources = build.ReadSources(out _, out _);
                var counts = sources.GroupBy(s => s.id).Select(g =>
                    $"{g.Key}={g.Sum(s => s.controller.layers.Length)}");
                return build.Summary + "\n控制器层数（含空层）：" + string.Join("，", counts) +
                       $"\nAnimator 参数 {ReadParameters(sources).Count} 个";
            }
        }

        // 对照同一口径的控制器层（含空层）与最终写入的非空层数量。
        sealed class BuildCounts
        {
            public int components, layers, parameters, pages, controls, expressions;

            public static BuildCounts Read(GameObject avatar, System.Collections.Generic.List<PlayableLayer> sources = null)
            {
                var tag = Type.GetType("nadena.dev.modular_avatar.core.AvatarTagComponent, nadena.dev.modular-avatar.core");
                var counts = new BuildCounts();
                counts.components = avatar.GetComponentsInChildren<MonoBehaviour>(true)
                    .Count(c => c != null && (tag?.IsInstanceOfType(c) ??
                        c.GetType().Namespace == "nadena.dev.modular_avatar.core"));
                var descriptor = FindDescriptor(avatar);
                if (descriptor == null) return counts;
                sources ??= ReadPlayableLayers(descriptor);
                counts.layers = sources.Sum(s => s.controller.layers.Length);
                counts.parameters = ReadParameters(sources).Count;
                var menu = ReadField(descriptor.GetType(), descriptor, "expressionsMenu");
                if (menu != null)
                {
                    IndexMenu(menu, out var order, out _, out _);
                    counts.pages = order.Count;
                    counts.controls = order.Sum(page => ControlsOf(page).Count);
                }
                var asset = ReadField(descriptor.GetType(), descriptor, "expressionParameters");
                if (asset != null && ReadField(asset.GetType(), asset, "parameters") is Array list)
                    foreach (var item in list)
                        if (item != null && !string.IsNullOrEmpty(StringField(item.GetType(), item, "name")))
                            counts.expressions++;
                return counts;
            }

            public void Write(JsonWriter w)
            {
                w.BeginObject().Key("components").Value(components).Key("layers").Value(layers)
                    .Key("parameters").Value(parameters).Key("pages").Value(pages)
                    .Key("controls").Value(controls).Key("expressions").Value(expressions).EndObject();
            }
        }

        // NDMF 是可选依赖。仅在准备副本时解析编辑器 API，Raw 不依赖插件程序集。
        sealed class AvatarBuild : IDisposable
        {
            const string VRChat = "nadena.dev.ndmf.vrchat.avatar3";
            GameObject root;
            Scene scene;
            string folder;
            string folderGuid;
            public bool Processed { get; private set; }
            public string Summary { get; private set; }
            BuildCounts before, after;
            readonly List<(string kind, string path, Transform node, Vector3? scale)> rigInputs =
                new List<(string, string, Transform, Vector3?)>();
            public bool HasUnprocessedMA => after.components != 0 || (!Processed && before.components != 0);

            public void WriteComparison(JsonWriter w, RigAudit rig = null)
            {
                w.Key("build").BeginObject().Key("mode").Value(Processed ? "NDMF" : "Raw");
                before.Write(w.Key("before"));
                after.Write(w.Key("after"));
                if (rig != null && Processed)
                {
                    w.Key("rigInputs").BeginArray();
                    foreach (var (kind, path, node, scale) in rigInputs)
                    {
                        w.BeginObject().Key("kind").Value(kind).Key("before").Value(path);
                        if (node != null && node.IsChildOf(root.transform))
                        {
                            var afterPath = AnimationUtility.CalculateTransformPath(node, root.transform);
                            w.Key("after").Value(afterPath);
                            if (scale.HasValue) rig.CheckProxy(afterPath, scale.Value);
                        }
                        else w.Key("removedOrMerged").Value(true);
                        w.EndObject();
                    }
                    w.EndArray();
                }
                w.EndObject();
            }

            public System.Collections.Generic.List<PlayableLayer> ReadSources(out MonoBehaviour descriptor, out Animator animator)
            {
                descriptor = FindDescriptor(root);
                if (descriptor == null) throw new InvalidOperationException("缺少 VRCAvatarDescriptor");
                animator = root.GetComponent<Animator>();
                if (animator == null || animator.avatar == null || !animator.avatar.isHuman)
                    throw new InvalidOperationException("需要一个带 humanoid Avatar 的 Animator");
                var sources = ReadPlayableLayers(descriptor);
                if (!Processed) AddMergedControllers(root, sources);
                if (sources.Count == 0) throw new InvalidOperationException("没有可用的播放层控制器");
                after = BuildCounts.Read(root, sources);
                Summary += $"\n构建前 → 后：MA 组件 {before.components} → {after.components}，层（含空层）{before.layers} → {after.layers}，" +
                    $"Animator 参数 {before.parameters} → {after.parameters}\n菜单页 {before.pages} → {after.pages}，" +
                    $"控件 {before.controls} → {after.controls}，表情参数 {before.expressions} → {after.expressions}";
                return sources;
            }

            public GameObject Prepare(GameObject prefab, AvatarExportMode mode)
            {
                if (EditorApplication.isPlayingOrWillChangePlaymode)
                    throw new InvalidOperationException("请在 Unity 编辑模式下导出");
                before = BuildCounts.Read(prefab);
                if (mode == AvatarExportMode.Raw) return Raw(prefab, "手动指定");
                var components = before.components;
                if (mode == AvatarExportMode.Auto && components == 0)
                    return Raw(prefab, "未检测到 MA 组件");

                var processor = Type.GetType("nadena.dev.ndmf.AvatarProcessor, nadena.dev.ndmf");
                var assembly = processor?.Assembly;
                var registry = assembly?.GetType("nadena.dev.ndmf.platform.PlatformRegistry");
                var provider = assembly?.GetType("nadena.dev.ndmf.platform.INDMFPlatformProvider");
                var scope = assembly?.GetType("nadena.dev.ndmf.OverrideTemporaryDirectoryScope");
                var resolve = registry?.GetMethod("GetPrimaryPlatformForAvatar", new[] { typeof(GameObject) });
                var process = provider == null ? null :
                    processor.GetMethod("ProcessAvatar", new[] { typeof(GameObject), provider });
                var success = process?.ReturnType.GetProperty("Successful");
                if (resolve == null || scope?.GetConstructor(new[] { typeof(string) }) == null || success == null)
                    return Unavailable(prefab, mode, "未安装 NDMF 或构建接口版本不兼容");

                var platform = resolve.Invoke(null, new object[] { prefab });
                var platformName = provider.GetProperty("QualifiedName");
                if (platform == null || (string)platformName?.GetValue(platform) != VRChat)
                    return Unavailable(prefab, mode, "头像未匹配 NDMF 的 VRChat 平台");

                EditorUtility.DisplayProgressBar("Avatar Runtime", "在副本上执行 NDMF 构建", 0.07f);
                // NDMF 拒绝关联 Prefab 的实例。独立预览场景也能回收插件创建的额外根节点。
                scene = EditorSceneManager.NewPreviewScene();
                root = Object.Instantiate(prefab);
                SceneManager.MoveGameObjectToScene(root, scene);
                root.name = prefab.name;
                // 在组件被 NDMF 消费前保存宿主引用。合并后已销毁的节点不能按同名猜测去向。
                foreach (var component in root.GetComponentsInChildren<MonoBehaviour>(true))
                {
                    if (component == null || component.GetType().Namespace != "nadena.dev.modular_avatar.core") continue;
                    var kind = component.GetType().Name;
                    if (kind == "ModularAvatarMergeArmature" || kind == "ModularAvatarBoneProxy" || kind == "ModularAvatarScaleAdjuster")
                    {
                        var scale = kind == "ModularAvatarScaleAdjuster"
                            ? new SerializedObject(component).FindProperty("m_Scale")?.vector3Value
                            : null;
                        rigInputs.Add((kind, AnimationUtility.CalculateTransformPath(component.transform, root.transform), component.transform, scale));
                    }
                }
                folder = "Assets/AvatarRuntimeBuild_" + Guid.NewGuid().ToString("N");
                folderGuid = AssetDatabase.CreateFolder("Assets", folder.Substring("Assets/".Length));
                if (string.IsNullOrEmpty(folderGuid) || AssetDatabase.GUIDToAssetPath(folderGuid) != folder)
                    throw new InvalidOperationException("无法创建 NDMF 专用临时目录");

                // 进入构建后任何错误都必须终止导出，不能退回原始控制器。
                object context;
                try
                {
                    using ((IDisposable)Activator.CreateInstance(scope, new object[] { folder }))
                        context = process.Invoke(null, new object[] { root, platform });
                }
                catch (TargetInvocationException e)
                {
                    throw new InvalidOperationException("NDMF 构建异常：" + e.GetBaseException().Message, e);
                }

                if (context == null || !(bool)success.GetValue(context) || root == null)
                    throw new InvalidOperationException("NDMF 构建失败，请检查 Unity 的 NDMF 错误报告");
                var passes = ReadPasses(assembly, root, components > 0);
                Processed = true;
                Summary = $"NDMF · VRChat · {passes}";
                Debug.Log("[AvatarRuntime] " + Summary);
                return root;
            }

            GameObject Unavailable(GameObject prefab, AvatarExportMode mode, string reason)
            {
                if (mode != AvatarExportMode.Auto) throw new InvalidOperationException(reason);
                Debug.LogWarning("[AvatarRuntime] Auto 使用 Raw：" + reason);
                return Raw(prefab, reason);
            }

            GameObject Raw(GameObject prefab, string reason)
            {
                Summary = $"Raw · {reason}";
                root = (GameObject)PrefabUtility.InstantiatePrefab(prefab);
                root.hideFlags = HideFlags.HideAndDontSave;
                return root;
            }

            // 1.14 的执行记录为内部诊断接口。只读本次头像的记录，接口缺失时仍以 Successful 为准。
            static string ReadPasses(Assembly assembly, GameObject avatar, bool expectMA)
            {
                var events = assembly.GetType("nadena.dev.ndmf.reporting.BuildEvent")
                    ?.GetProperty("LastBuildEvents")?.GetValue(null) as IEnumerable;
                var items = events?.Cast<object>().ToArray();
                var start = items?.FirstOrDefault();
                if (start == null || !ReferenceEquals(start.GetType().GetProperty("AvatarRoot")?.GetValue(start), avatar))
                    return "无可用步骤记录";
                var names = items.Select(e => e.GetType().GetProperty("QualifiedName")?.GetValue(e) as string)
                    .Where(n => !string.IsNullOrEmpty(n)).ToArray();
                Debug.Log("[AvatarRuntime] NDMF 执行步骤（按顺序）\n" + string.Join("\n", names));
                var maCount = names.Count(n => n.StartsWith("nadena.dev.modular_avatar.", StringComparison.Ordinal) ||
                                               n.StartsWith("nadena.dev.modular-avatar", StringComparison.Ordinal));
                if (expectMA && names.Length > 0 && maCount == 0)
                    throw new InvalidOperationException("检测到 MA 组件，但 NDMF 执行记录中没有 MA 步骤，请检查插件配置");
                return $"执行 {names.Length} 个步骤，其中 MA {maCount} 个";
            }

            public void Dispose()
            {
                EditorUtility.ClearProgressBar();
                try
                {
                    if (root != null) Object.DestroyImmediate(root);
                }
                finally
                {
                    try
                    {
                        if (scene.IsValid() && !EditorSceneManager.ClosePreviewScene(scene))
                            throw new InvalidOperationException("关闭头像预览场景失败");
                    }
                    finally
                    {
                        // 禁止调用全局 CleanTemporaryAssets，只删除此轮创建且身份未变的目录。
                        if (!string.IsNullOrEmpty(folderGuid) && AssetDatabase.IsValidFolder(folder) &&
                            (AssetDatabase.GUIDToAssetPath(folderGuid) != folder || !AssetDatabase.DeleteAsset(folder)))
                            throw new InvalidOperationException("NDMF 临时目录清理失败：" + folder);
                    }
                }
            }
        }
    }
}
#endif
