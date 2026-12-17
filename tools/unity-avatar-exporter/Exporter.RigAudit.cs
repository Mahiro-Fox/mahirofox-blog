#if UNITY_EDITOR
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEngine;

namespace AvatarAnimatorExporter
{
    public static partial class Exporter
    {
        // 在人形采样前记录 NDMF 实际产物。按序号核对蒙皮和弹簧，防止同一组骨骼顺序错位。
        sealed class RigAudit
        {
            readonly Dictionary<string, (Vector3 pos, Quaternion rot, Vector3 scale)> rest =
                new Dictionary<string, (Vector3, Quaternion, Vector3)>();
            readonly List<(string path, string root, string[] bones)> skins =
                new List<(string, string, string[])>();
            readonly string[][] springs;
            readonly Dictionary<string, Matrix4x4[]> bindposes = new Dictionary<string, Matrix4x4[]>();

            readonly Dictionary<string, int> proxies = new Dictionary<string, int>();
            int vrmSprings, vrmSkins, scaled, checkedMatrices, constraints, constraintSources;
            public readonly List<(string kind, string path, string target)> Issues =
                new List<(string, string, string)>();

            public RigAudit(Transform root, string[][] chains)
            {
                springs = chains;
                string PathOf(Transform t) => t == null ? null : AnimationUtility.CalculateTransformPath(t, root);
                foreach (var node in root.GetComponentsInChildren<Transform>(true))
                {
                    if (node == root) continue;
                    var path = PathOf(node);
                    if (rest.ContainsKey(path)) Issues.Add(("rigAmbiguous", path, "构建副本有同名路径"));
                    else rest.Add(path, (VrmAxis.Position(node.localPosition), VrmAxis.Rotation(node.localRotation), node.localScale));
                    if (node.localScale != Vector3.one) scaled++;
                    if (node.name == "ScaleProxy") proxies[path] = 0;
                }
                foreach (var skin in root.GetComponentsInChildren<SkinnedMeshRenderer>(true))
                {
                    if (skin.sharedMesh == null) continue;
                    var bones = skin.bones.Select(PathOf).ToArray();
                    if (bones.Length == 0) continue;
                    foreach (var bone in bones)
                        if (bone != null && proxies.ContainsKey(bone)) proxies[bone]++;
                    skins.Add((PathOf(skin.transform), PathOf(skin.rootBone), bones));
                }
            }

            public string Summary => $"骨架 {rest.Count} 个节点，缩放代理 {proxies.Count}，蒙皮 {skins.Count} → {vrmSkins}，弹簧 {springs.Length} → {vrmSprings}，骨架诊断 {Issues.Count} 条";

            // 原网格可能关闭了 Read/Write，在可读副本就绪后再取绑定矩阵。
            public void ReadBindposes(Transform copy)
            {
                foreach (var skin in copy.GetComponentsInChildren<SkinnedMeshRenderer>(true))
                    if (skin.sharedMesh != null && skin.bones.Length > 0)
                        bindposes[AnimationUtility.CalculateTransformPath(skin.transform, copy)] = skin.sharedMesh.bindposes;
            }

            public void CheckProxy(string parent, Vector3 expected)
            {
                var path = parent.Length == 0 ? "ScaleProxy" : parent + "/ScaleProxy";
                if (!proxies.TryGetValue(path, out var slots))
                    Issues.Add(("scaleProxyMissing", path, "未找到缩放代理，请核对后续优化是否已烘焙缩放"));
                else if ((rest[path].scale - expected).sqrMagnitude > 1e-8f)
                    Issues.Add(("scaleProxyValue", path, $"{expected:F5} → {rest[path].scale:F5}"));
                else if (slots == 0)
                    Issues.Add(("scaleProxyUnused", path, "没有蒙皮骨骼引用该缩放代理"));
            }

            public void CheckConstraints(ExportContext ctx, VrmDocument vrm)
            {
                constraints = ctx.constraintCount;
                constraintSources = ctx.constraintSources;
                foreach (var (path, role) in ctx.constraintPaths)
                {
                    if (!vrm.Nodes.ContainsKey(path)) Issues.Add(("constraintMissing", path, role));
                    else if (vrm.Duplicates.Contains(path)) Issues.Add(("constraintAmbiguous", path, role));
                }
                foreach (var (path, reason) in ctx.constraintIssues) Issues.Add(("constraintUnsupported", path, reason));
            }

            public void Write(JsonWriter w)
            {
                w.Key("rig").BeginObject().Key("nodes").Value(rest.Count).Key("scaledNodes").Value(scaled)
                    .Key("skins").Value(skins.Count).Key("vrmSkins").Value(vrmSkins)
                    .Key("skinJoints").Value(skins.Sum(s => s.bones.Length))
                    .Key("inverseBindMatrices").Value(checkedMatrices)
                    .Key("constraints").Value(constraints).Key("constraintSources").Value(constraintSources)
                    .Key("springs").Value(springs.Length).Key("vrmSprings").Value(vrmSprings)
                    .Key("springJoints").Value(springs.Sum(s => s.Length))
                    .Key("issueCount").Value(Issues.Count).Key("scaleProxies").BeginArray();
                foreach (var pair in proxies)
                {
                    var s = rest[pair.Key].scale;
                    w.BeginObject().Key("path").Value(pair.Key).Key("skinSlots").Value(pair.Value)
                        .Key("scale").BeginArray().Value(s.x).Value(s.y).Value(s.z).EndArray().EndObject();
                }
                w.EndArray().EndObject();
            }

            public void Compare(BinaryReader reader, object doc, IList nodes, string[] paths,
                HashSet<string> duplicates, Func<object, string, object> get)
            {
                IList List(object obj, string key) => get(obj, key) as IList ?? Array.Empty<object>();
                int Index(object value, int fallback = -1) => value == null ? fallback : Convert.ToInt32(value);
                string PathAt(object value)
                {
                    var index = Index(value);
                    return index >= 0 && index < paths.Length ? paths[index] : null;
                }
                var byPath = new Dictionary<string, object>();
                for (int i = 0; i < paths.Length; i++)
                    if (paths[i] != null) byPath[paths[i]] = nodes[i];

                Vector3 Vector(object node, string key, Vector3 fallback)
                {
                    var a = List(node, key);
                    return a.Count == 0 ? fallback : new Vector3(Convert.ToSingle(a[0]), Convert.ToSingle(a[1]), Convert.ToSingle(a[2]));
                }
                foreach (var pair in rest)
                {
                    var path = pair.Key;
                    if (!byPath.TryGetValue(path, out var node)) { Issues.Add(("rigMissing", path, "静止节点")); continue; }
                    if (duplicates.Contains(path)) { Issues.Add(("rigAmbiguous", path, "VRM 路径不唯一")); continue; }
                    var (p, q, s) = pair.Value;
                    var pos = Vector(node, "translation", Vector3.zero);
                    var scale = Vector(node, "scale", Vector3.one);
                    var a = List(node, "rotation");
                    var rot = a.Count == 0 ? Quaternion.identity : new Quaternion(Convert.ToSingle(a[0]),
                        Convert.ToSingle(a[1]), Convert.ToSingle(a[2]), Convert.ToSingle(a[3]));
                    if ((p - pos).sqrMagnitude > 1e-8f) Issues.Add(("rigPosition", path, $"{p:F5} → {pos:F5}"));
                    if (Quaternion.Angle(q, rot) > 0.1f) Issues.Add(("rigRotation", path, $"{q:F5} → {rot:F5}"));
                    if ((s - scale).sqrMagnitude > 1e-8f) Issues.Add(("rigScale", path, $"{s:F5} → {scale:F5}"));
                }

                var skinList = List(doc, "skins");
                vrmSkins = skinList.Count;
                var accessors = List(doc, "accessors");
                var views = List(doc, "bufferViews");
                long bin = reader.BaseStream.Position;
                foreach (var (path, root, bones) in skins)
                {
                    var id = byPath.TryGetValue(path, out var node) ? Index(get(node, "skin")) : -1;
                    if (id < 0 || id >= skinList.Count) { Issues.Add(("skinMissing", path, "缺少蒙皮")); continue; }
                    var skin = skinList[id];
                    var actualRoot = PathAt(get(skin, "skeleton"));
                    if (root != actualRoot) Issues.Add(("skinRoot", path, $"{root} → {actualRoot}"));
                    var joints = List(skin, "joints");
                    if (bones.Length != joints.Count) Issues.Add(("skinCount", path, $"{bones.Length} → {joints.Count}"));
                    for (var i = 0; i < Math.Min(bones.Length, joints.Count); i++)
                    {
                        var actual = PathAt(joints[i]);
                        if (actual == null || actual != bones[i] || duplicates.Contains(actual))
                            Issues.Add(("skinJoint", path, $"[{i}] {bones[i] ?? "空骨骼"} → {actual ?? "缺失"}"));
                    }
                    var accessor = Index(get(skin, "inverseBindMatrices"));
                    if (accessor < 0 || accessor >= accessors.Count)
                    {
                        Issues.Add(("bindMissing", path, "缺少逆绑定矩阵"));
                        continue;
                    }
                    var data = accessors[accessor];
                    var viewId = Index(get(data, "bufferView"));
                    if (!bindposes.TryGetValue(path, out var matrices) || matrices.Length != bones.Length ||
                        Index(get(data, "count")) != bones.Length || Index(get(data, "componentType")) != 5126 ||
                        get(data, "type")?.ToString() != "MAT4" || viewId < 0 || viewId >= views.Count || get(data, "sparse") != null)
                    {
                        Issues.Add(("bindLayout", path, "逆绑定矩阵数量或存储格式不匹配"));
                        continue;
                    }
                    var view = views[viewId];
                    var offset = Index(get(view, "byteOffset"), 0);
                    var start = Index(get(data, "byteOffset"), 0);
                    var stride = Index(get(view, "byteStride"), 64);
                    long end = start + (bones.Length - 1L) * stride + 64;
                    if (offset < 0 || start < 0 || stride < 64 || end > Index(get(view, "byteLength")) ||
                        bin + offset + end > reader.BaseStream.Length)
                        throw new InvalidDataException($"逆绑定矩阵越界：{path}");
                    for (var i = 0; i < bones.Length; i++)
                    {
                        reader.BaseStream.Position = bin + offset + start + (long)i * stride;
                        var expected = matrices[i];
                        var error = 0f;
                        for (var k = 0; k < 16; k++)
                        {
                            var value = reader.ReadSingle();
                            var sign = (k % 4 == 0) != (k / 4 == 0) ? -1 : 1;
                            if (float.IsNaN(value) || float.IsInfinity(value)) throw new InvalidDataException($"逆绑定矩阵无效：{path} [{i}]");
                            error = Mathf.Max(error, Mathf.Abs(value - sign * expected[k]));
                        }
                        checkedMatrices++;
                        if (error > 0.0001f) Issues.Add(("bindMatrix", path, $"[{i}] {bones[i]} 最大偏差 {error}"));
                    }
                }

                var chains = List(doc, "extensions.VRMC_springBone.springs");
                vrmSprings = chains.Count;
                if (springs.Length != chains.Count) Issues.Add(("springCount", "", $"{springs.Length} → {chains.Count}"));
                for (var i = 0; i < Math.Min(springs.Length, chains.Count); i++)
                {
                    var chain = springs[i];
                    var joints = List(chains[i], "joints");
                    var root = chain.FirstOrDefault() ?? "";
                    if (joints.Count != chain.Length) Issues.Add(("springLength", root, $"[{i}] {chain.Length} → {joints.Count}"));
                    for (var j = 0; j < Math.Min(chain.Length, joints.Count); j++)
                    {
                        var actual = PathAt(get(joints[j], "node"));
                        if (actual == null || actual != chain[j] || duplicates.Contains(actual))
                            Issues.Add(("springJoint", chain[j], $"[{i}][{j}] → {actual ?? "缺失"}"));
                    }
                }
            }
        }
    }
}
#endif
