#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Mochiya.AvatarTools.Editor;
using UnityEditor;
using UnityEngine;

namespace AvatarAnimatorExporter
{
    public static partial class Exporter
    {
        static partial void ConvertVrm(GameObject source, IEnumerable<AnimationClip> clips, ref IVrmCopy copy)
            => copy = new VrmCopy(source, clips);

        sealed class VrmCopy : IVrmCopy
        {
            readonly ConvertedAvatar result;
            GameObject root => result.Root;
            string meshFolder, meshFolderGuid;
            public string Report => result.Report;
            public string[][] SpringPaths => result.SpringPaths;
            public Dictionary<int, (Component source, float[] ratios)> SpringSources => result.SpringSources;

            public VrmCopy(GameObject source, IEnumerable<AnimationClip> clips)
                => result = ConvertedAvatar.Convert(source, clips);

            // 仅临时副本开启 Read/Write，避免重导入原模型导致构建产物的引用失效。
            void PrepareReadableMeshes()
            {
                var copies = new Dictionary<string, Dictionary<long, Mesh>>();
                Mesh Readable(Mesh mesh)
                {
                    if (mesh == null || mesh.isReadable) return mesh;
                    var path = AssetDatabase.GetAssetPath(mesh);
                    if (!(AssetImporter.GetAtPath(path) is ModelImporter) ||
                        !AssetDatabase.TryGetGUIDAndLocalFileIdentifier(mesh, out string guid, out long id))
                        throw new InvalidOperationException("网格不可读且无法创建模型副本：" + mesh.name);
                    if (!copies.TryGetValue(path, out var meshes))
                    {
                        if (meshFolder == null)
                        {
                            var name = "AvatarRuntimeMeshes_" + Guid.NewGuid().ToString("N");
                            meshFolder = "Assets/" + name;
                            meshFolderGuid = AssetDatabase.CreateFolder("Assets", name);
                            if (string.IsNullOrEmpty(meshFolderGuid) || AssetDatabase.GUIDToAssetPath(meshFolderGuid) != meshFolder)
                                throw new InvalidOperationException("无法创建可读网格临时目录");
                        }
                        if (string.IsNullOrEmpty(AssetDatabase.CreateFolder(meshFolder, guid)))
                            throw new InvalidOperationException("无法创建临时模型子目录：" + guid);
                        var copy = meshFolder + "/" + guid + "/" + Path.GetFileName(path);
                        if (!AssetDatabase.CopyAsset(path, copy) || !(AssetImporter.GetAtPath(copy) is ModelImporter importer))
                            throw new InvalidOperationException("无法复制不可读模型：" + path);
                        importer.isReadable = true;
                        importer.SaveAndReimport();
                        meshes = new Dictionary<long, Mesh>();
                        foreach (var item in AssetDatabase.LoadAllAssetsAtPath(copy).OfType<Mesh>())
                            if (AssetDatabase.TryGetGUIDAndLocalFileIdentifier(item, out string _, out long key))
                                meshes.Add(key, item);
                        copies.Add(path, meshes);
                    }
                    if (!meshes.TryGetValue(id, out var result) || !result.isReadable ||
                        result.vertexCount != mesh.vertexCount || result.blendShapeCount != mesh.blendShapeCount ||
                        result.subMeshCount != mesh.subMeshCount)
                        throw new InvalidOperationException("可读网格副本与原模型不匹配：" + path + " / " + mesh.name);
                    return result;
                }
                foreach (var filter in root.GetComponentsInChildren<MeshFilter>(true))
                    if (filter.sharedMesh != null && !filter.sharedMesh.isReadable) filter.sharedMesh = Readable(filter.sharedMesh);
                foreach (var skin in root.GetComponentsInChildren<SkinnedMeshRenderer>(true))
                {
                    if (skin.sharedMesh == null || skin.sharedMesh.isReadable) continue;
                    var weights = Enumerable.Range(0, skin.sharedMesh.blendShapeCount).Select(skin.GetBlendShapeWeight).ToArray();
                    skin.sharedMesh = Readable(skin.sharedMesh);
                    for (var i = 0; i < weights.Length; i++) skin.SetBlendShapeWeight(i, weights[i]);
                }
            }

            public void Export(string path, ExportContext ctx, RigAudit rig)
            {
                PrepareReadableMeshes();
                rig.ReadBindposes(root.transform);
                result.Export(path, ctx.materials);
            }

            public void Dispose()
            {
                try { result.Dispose(); }
                finally
                {
                    if (!string.IsNullOrEmpty(meshFolderGuid) && AssetDatabase.IsValidFolder(meshFolder) &&
                        (AssetDatabase.GUIDToAssetPath(meshFolderGuid) != meshFolder || !AssetDatabase.DeleteAsset(meshFolder)))
                        throw new InvalidOperationException("可读网格临时目录清理失败：" + meshFolder);
                }
            }
        }
    }
}
#endif
