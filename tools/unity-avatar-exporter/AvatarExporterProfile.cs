#if UNITY_EDITOR
using UnityEditor;
using UnityEngine;

namespace AvatarAnimatorExporter
{
    public enum AvatarExportMode { Auto, NDMF, Raw }

    // ---------- 可拖入预制体的导出配置 ----------

    /// <summary>
    /// 导出配置资产：拖入头像 prefab，统一导出或只导出 Bundle。输出位于 Unity 工程根目录。
    /// </summary>
    [CreateAssetMenu(fileName = "AvatarExporter", menuName = "Tools/Avatar Runtime/Exporter Profile")]
    public sealed class AvatarExporterProfile : ScriptableObject
    {
        [Tooltip("头像 prefab，需要带 VRCAvatarDescriptor 和 humanoid Animator")]
        public GameObject prefab;

        [Tooltip("Auto 在头像包含 MA 组件且 NDMF 可用时构建副本。NDMF 强制构建，Raw 直接读取预制体。")]
        public AvatarExportMode mode;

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
                mode = mode,
                outputPath = string.IsNullOrEmpty(path) ? null : Exporter.DefaultOutputPath(path),
            };
        }
    }
}
#endif
