#if UNITY_EDITOR
using UnityEditor;
using UnityEngine;

namespace AvatarAnimatorExporter
{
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
}
#endif
