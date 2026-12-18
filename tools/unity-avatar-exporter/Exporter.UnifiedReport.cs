#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using UnityEngine;

namespace AvatarAnimatorExporter
{
    public static partial class Exporter
    {
        sealed partial class UnifiedOutput
        {
            static string Hash(string file)
            {
                using var stream = File.OpenRead(file);
                using var sha = SHA256.Create();
                return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
            }

            static Dictionary<string, HashSet<string>> ClipOwners(Dictionary<string, GraphData> graphs)
            {
                var owners = new Dictionary<string, HashSet<string>>();
                void Visit(string key, TreeRec tree, string source)
                {
                    if (!string.IsNullOrEmpty(key))
                    {
                        if (!owners.TryGetValue(key, out var list)) owners[key] = list = new HashSet<string>();
                        list.Add(source);
                    }
                    if (tree != null)
                        foreach (var child in tree.children) Visit(child.clipKey, child.tree, source);
                }
                foreach (var graph in graphs)
                    foreach (var layer in graph.Value.layers)
                        foreach (var state in layer.states)
                            Visit(state.clipKey, state.tree,
                                $"{graph.Key} / {layer.controllerName} / [{layer.index}] {layer.name} / {state.id}");
                return owners;
            }

            public string Diagnose(string conversion, AvatarBuild build, ExportContext ctx,
                Dictionary<string, GraphData> graphs, RigAudit rig, InteractionExport interactions)
            {
                var vrm = new VrmDocument(Vrm, rig);
                var owners = ClipOwners(graphs);
                var w = new JsonWriter().BeginObject();
                build.WriteComparison(w, rig);
                rig.CheckConstraints(ctx, vrm);
                rig.Write(w);
                interactions.Diagnose(w, vrm);
                w.Key("vrmConversion").Value(conversion)
                    .Key("files").BeginArray();
                foreach (var file in new[] { Bundle, Vrm })
                    w.BeginObject().Key("name").Value(Path.GetFileName(file))
                        .Key("sha256").Value(Hash(file)).EndObject();
                w.EndArray().Key("issues").BeginArray();

                var count = 0;
                foreach (var issue in interactions.Issues) Issue(issue.kind, issue.path, issue.target);
                void Issue(string kind, string path, string target, string clip = null)
                {
                    count++;
                    w.BeginObject().Key("kind").Value(kind).Key("path").Value(path).Key("target").Value(target);
                    if (clip != null)
                    {
                        w.Key("clip").Value(clip).Key("sources").BeginArray();
                        if (owners.TryGetValue(clip, out var sources))
                            foreach (var source in sources) w.Value(source);
                        w.EndArray();
                    }
                    w.EndObject();
                }
                void Check(string path, string channel, string target = null, string clip = null)
                {
                    if (channel == "param") return;
                    var label = target == null ? channel : channel + " / " + target;
                    if (!vrm.Nodes.TryGetValue(path, out var mesh)) Issue("missing", path, label, clip);
                    else if (vrm.Duplicates.Contains(path)) Issue("ambiguous", path, label, clip);
                    else if (channel == "morph" && (mesh == null || !mesh.Shapes.Contains(target)))
                        Issue("morph", path, label, clip);
                    else if ((channel == "renderer" || channel == "mat") && mesh == null)
                        Issue("renderer", path, label, clip);
                }
                var names = ctx.materials.Select(m => VrmDocument.MaterialName(m.name)).ToArray();
                var repeated = new HashSet<string>(names.GroupBy(n => n).Where(g => g.Count() > 1).Select(g => g.Key));
                void Slot(string path, int slot, int id, string clip = null)
                {
                    var name = id < 0 ? "" : names[id];
                    var label = $"[{slot}] → #{id} {name}";
                    if (!ctx.materialSlots.TryGetValue(path, out var defaults) || slot >= defaults.Length ||
                        !vrm.Nodes.TryGetValue(path, out var mesh) || mesh == null || mesh.Slots != defaults.Length)
                        Issue("slotMissing", path, label, clip);
                    else if (id >= 0)
                    {
                        if (name.Length == 0 || !vrm.Materials.TryGetValue(name, out var matches))
                            Issue("resourceMissing", path, label, clip);
                        else if (matches > 1 || repeated.Contains(name)) Issue("resourceAmbiguous", path, label, clip);
                    }
                }
                foreach (var issue in rig.Issues) Issue(issue.kind, issue.path, issue.target);
                foreach (var path in ctx.activeDefaults.Keys) Check(path, "active");
                foreach (var path in ctx.rendererDefaults.Keys) Check(path, "renderer");
                foreach (var pair in ctx.materialSlots)
                    for (var i = 0; i < pair.Value.Length; i++) Slot(pair.Key, i, pair.Value[i]);
                foreach (var renderer in ctx.root.GetComponentsInChildren<SkinnedMeshRenderer>(true))
                {
                    if (renderer.sharedMesh == null) continue;
                    var path = UnityEditor.AnimationUtility.CalculateTransformPath(renderer.transform, ctx.root);
                    if (!vrm.Nodes.TryGetValue(path, out var mesh) || mesh == null || vrm.Duplicates.Contains(path)) continue;
                    for (var i = 0; i < renderer.sharedMesh.blendShapeCount; i++)
                        Check(path, "morph", renderer.sharedMesh.GetBlendShapeName(i));
                }
                foreach (var pair in ctx.bakedCurves)
                    foreach (var curve in pair.Value)
                    {
                        Check(curve.path, curve.channel, curve.target, pair.Key);
                        if (curve.channel == "materialSlot")
                            foreach (var id in curve.values.Distinct()) Slot(curve.path, int.Parse(curve.target), (int)id, pair.Key);
                    }
                foreach (var pair in ctx.skipped)
                    foreach (var c in pair.Value)
                        Issue(c.isPPtrCurve ? "objectReference" : "unsupported", c.path,
                            c.type?.Name + " / " + c.propertyName, pair.Key);
                w.EndArray().Key("issueCount").Value(count).EndObject();
                File.WriteAllText(Report, w.ToString());
                return rig.Summary + $"\nVRM 与诊断报告：{Path.GetFileName(Vrm)}、{Path.GetFileName(Report)}，诊断 {count} 条（含未支持曲线）";
            }
        }
    }
}
#endif
