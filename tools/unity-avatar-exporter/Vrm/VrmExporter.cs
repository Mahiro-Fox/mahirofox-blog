// 改编自 Mochiya Avatar Tools c3745f3c01，MIT 许可见同目录 LICENSE.txt。
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UniGLTF;
using UniVRM10;
using UnityEditor;
using UnityEngine;
using VrmLib;

namespace Mochiya.AvatarTools.Editor
{
    internal static class VrmExporter
    {
        internal static void Export(GameObject exportRoot, string path, IEnumerable<Material> materials, List<string> warnings)
        {
            var meta = exportRoot.GetComponent<Vrm10Instance>().Vrm.Meta;
            var sharedMeshCopies = new List<UnityEngine.Mesh>();
            var exportSettings = ScriptableObject.CreateInstance<VRM10ExportSettings>();
            try
            {
                var settings = exportSettings.MeshExportSettings;
                exportRoot.transform.SetPositionAndRotation(Vector3.zero, Quaternion.identity);
                // 初始显隐由 Bundle 还原。只在导出副本上开启所有节点，保留换装所需网格。
                foreach (var node in exportRoot.GetComponentsInChildren<Transform>(true))
                    node.gameObject.SetActive(true);
                var renderers = exportRoot.GetComponentsInChildren<Renderer>(true);
                foreach (var renderer in renderers) renderer.enabled = true;
                foreach (var material in renderers.SelectMany(r => r.sharedMaterials).Concat(materials).Distinct())
                {
                    if (material == null || !LilToonMaterialSupport.IsLilToonMaterial(material)) continue;
                    if (!LilToonMaterialSupport.IsSupported(material, out var reason))
                        throw new InvalidOperationException($"{material.name} 无法导出，{reason}");
                    ValidateTextureDimensions(material);
                }

                // UniVRM 以网格为键，多个蒙皮共用同一网格时需要独立副本。
                var usedMeshes = new HashSet<UnityEngine.Mesh>(exportRoot.GetComponentsInChildren<MeshFilter>(true)
                    .Select(filter => filter.sharedMesh).Where(mesh => mesh != null));
                foreach (var renderer in exportRoot.GetComponentsInChildren<SkinnedMeshRenderer>(true))
                {
                    var original = renderer.sharedMesh;
                    if (original == null) continue;
                    if (Enumerable.Range(0, original.blendShapeCount).Any(i => original.GetBlendShapeFrameCount(i) > 1))
                        warnings.Add($"{renderer.name} 的多帧 BlendShape 在 VRM 中无法保留所有帧。");
                    if (usedMeshes.Add(original)) continue;
                    var weights = Enumerable.Range(0, original.blendShapeCount).Select(renderer.GetBlendShapeWeight).ToArray();
                    var mesh = UnityEngine.Object.Instantiate(renderer.sharedMesh);
                    mesh.name = renderer.sharedMesh.name;
                    sharedMeshCopies.Add(mesh);
                    renderer.sharedMesh = mesh;
                    for (var i = 0; i < weights.Length; i++) renderer.SetBlendShapeWeight(i, weights[i]);
                }

                using (var arrayManager = new NativeArrayManager())
                {
                    var converter = new ModelExporter();
                    var model = converter.Export(settings, arrayManager, exportRoot);
                    // 保持两张材质表索引一致，包括仅由动画曲线引用的材质。
                    foreach (var material in materials)
                    {
                        if (material == null || converter.Materials.Contains(material)) continue;
                        converter.Materials.Add(material);
                        model.Materials.Add(material);
                    }
                    model.ConvertCoordinate(Coordinates.Vrm1, ignoreVrm: false);
                    PreserveRig(converter, model);

                    var materialExporter = new MochiyaLilToonMaterialExporter(
                        Vrm10MaterialExporterUtility.GetValidVrm10MaterialExporter());
                    using (var exporter = new Vrm10Exporter(
                        settings,
                        materialExporter: materialExporter,
                        textureSerializer: new EditorTextureSerializer()))
                    {
                        materialExporter.Cubemaps = new LilToonCubemapExporter(exporter.Storage, Axes.X);
                        exporter.Export(
                            exportRoot,
                            model,
                            converter,
                            new ExportArgs { sparse = exportSettings.MorphTargetUseSparse },
                            meta);
                        AddExtensionUsed(exporter.Storage.Gltf, materialExporter.HasExportedLilToonMaterial);
                        File.WriteAllBytes(path, exporter.Storage.ToGlbBytes());
                    }
                }
            }
            finally
            {
                UnityEngine.Object.DestroyImmediate(exportSettings);
                foreach (var mesh in sharedMeshCopies)
                    if (mesh != null) UnityEngine.Object.DestroyImmediate(mesh);
            }
        }

        // UniVRM 0.131.2 从世界矩阵反推局部 TRS，父级非均匀缩放与子级旋转
        // 叠加时会丢失剪切信息。按构建后的局部值直接换轴，保留负缩放和零缩放。
        static void PreserveRig(ModelExporter converter, Model model)
        {
            foreach (var pair in converter.Nodes)
            {
                var t = pair.Key.transform;
                var node = pair.Value;
                if (node == model.Root) continue;
                var p = t.localPosition;
                var q = t.localRotation;
                node.LocalTranslationWithoutUpdate = new Vector3(-p.x, p.y, p.z);
                node.LocalRotationWithoutUpdate = new Quaternion(q.x, -q.y, -q.z, q.w);
                node.LocalScalingWithoutUpdate = t.localScale;
            }
            model.Root.CalcWorldMatrix();

            // 绑定矩阵也可能含剪切。直接计算 S * bindpose * S，跳过 TRS 分解。
            var mirror = Matrix4x4.Scale(new Vector3(-1, 1, 1));
            foreach (var pair in converter.Meshes)
            {
                var accessor = pair.Value.Skin?.InverseMatrices;
                if (accessor == null) continue;
                var matrices = accessor.Bytes.Reinterpret<Matrix4x4>(1);
                var bindposes = pair.Key.bindposes;
                if (matrices.Length != bindposes.Length)
                    throw new InvalidDataException($"{pair.Key.name} 的逆绑定矩阵数量不一致");
                for (var i = 0; i < matrices.Length; i++)
                    matrices[i] = mirror * bindposes[i] * mirror;
            }
        }

        private static void AddExtensionUsed(glTF gltf, bool used)
        {
            if (!used || gltf.extensionsUsed.Contains(LilToonMaterialSerializer.ExtensionName)) return;
            gltf.extensionsUsed.Add(LilToonMaterialSerializer.ExtensionName);
        }

        private static void ValidateTextureDimensions(Material material)
        {
            var shader = material.shader;
            for (var index = 0; index < shader.GetPropertyCount(); ++index)
            {
                if (shader.GetPropertyType(index) != UnityEngine.Rendering.ShaderPropertyType.Texture) continue;
                var propertyName = shader.GetPropertyName(index);
                var texture = material.GetTexture(propertyName);
                if (texture == null || texture.dimension == UnityEngine.Rendering.TextureDimension.Tex2D) continue;
                if (LilToonCubemapExporter.IsSupported(propertyName, texture)) continue;
                throw new InvalidOperationException($"{material.name} 的 {propertyName} 不支持贴图类型 {texture.dimension}。");
            }
        }
    }
}
