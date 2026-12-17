#if UNITY_EDITOR
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;

namespace AvatarAnimatorExporter
{
    public static partial class Exporter
    {
        // 仅统一导出时加载 Unity 的 Newtonsoft 包。只解析 GLB 的 JSON 块，不把贴图读进托管堆。
        sealed class VrmDocument
        {
            public readonly Dictionary<string, MeshInfo> Nodes = new Dictionary<string, MeshInfo>();
            public readonly HashSet<string> Duplicates = new HashSet<string>();
            public readonly Dictionary<string, int> Materials = new Dictionary<string, int>();

            public sealed class MeshInfo
            {
                public int Slots;
                public HashSet<string> Shapes;
            }

            public static string MaterialName(string name)
            {
                foreach (var suffix in new[] { "(Clone)", "(Instance)" })
                    if (name.EndsWith(suffix, StringComparison.Ordinal))
                        return name.Substring(0, name.Length - suffix.Length).TrimEnd();
                return name;
            }

            public VrmDocument(string path, RigAudit rig)
            {
                var json = Type.GetType("Newtonsoft.Json.Linq.JObject, Newtonsoft.Json") ??
                    throw new InvalidOperationException("统一导出需要 Unity 包 com.unity.nuget.newtonsoft-json");
                var select = json.GetMethod("SelectToken", new[] { typeof(string) });
                object Get(object parent, string key) => select.Invoke(parent, new object[] { key });
                IList List(object parent, string key) => Get(parent, key) as IList ?? Array.Empty<object>();

                using (var reader = new BinaryReader(File.OpenRead(path)))
                {
                    var file = reader.BaseStream;
                    if (reader.ReadUInt32() != 0x46546C67 || reader.ReadUInt32() != 2 || reader.ReadUInt32() != file.Length)
                        throw new InvalidDataException("VRM 输出不是完整的 GLB 2.0");
                    var length = reader.ReadInt32();
                    if (reader.ReadUInt32() != 0x4E4F534A || length <= 0 || length % 4 != 0 || length > file.Length - 28)
                        throw new InvalidDataException("VRM 的 JSON 块不完整");
                    var text = new UTF8Encoding(false, true).GetString(reader.ReadBytes(length));
                    var size = reader.ReadUInt32();
                    if (reader.ReadUInt32() != 0x004E4942 || size == 0 || size != file.Length - file.Position)
                        throw new InvalidDataException("VRM 的二进制块不完整");
                    var doc = json.GetMethod("Parse", new[] { typeof(string) }).Invoke(null, new object[] { text });
                    if (Get(doc, "extensions.VRMC_vrm.humanoid.humanBones.hips.node") == null)
                        throw new InvalidDataException("未找到 VRM 1.0 人形骨架");

                    var meshes = List(doc, "meshes");
                    var nodes = List(doc, "nodes");
                    var paths = new string[nodes.Count];
                    var scenes = List(doc, "scenes");
                    var scene = int.Parse(Get(doc, "scene")?.ToString() ?? "0");
                    var visited = new HashSet<int>();
                    Nodes.Add("", null);
                    void Walk(int id, string parent)
                    {
                        if (!visited.Add(id)) throw new InvalidDataException("VRM 节点层级重复或循环");
                        var node = nodes[id];
                        var name = Get(node, "name")?.ToString() ?? "";
                        var key = parent.Length == 0 ? name : parent + "/" + name;
                        paths[id] = key;
                        MeshInfo info = null;
                        var meshId = Get(node, "mesh");
                        if (meshId != null)
                        {
                            var mesh = meshes[int.Parse(meshId.ToString())];
                            info = new MeshInfo
                            {
                                Slots = List(mesh, "primitives").Count,
                                Shapes = new HashSet<string>(List(mesh, "extras.targetNames").Cast<object>().Select(x => x.ToString()))
                            };
                        }
                        if (Nodes.ContainsKey(key)) Duplicates.Add(key);
                        else Nodes.Add(key, info);
                        foreach (var child in List(node, "children")) Walk(int.Parse(child.ToString()), key);
                    }
                    foreach (var node in List(scenes[scene], "nodes")) Walk(int.Parse(node.ToString()), "");
                    if (!Nodes.Values.Any(m => m != null && m.Slots > 0))
                        throw new InvalidDataException("VRM 场景没有可用网格");
                    rig.Compare(reader, doc, nodes, paths, Duplicates, Get);
                    foreach (var material in List(doc, "materials"))
                    {
                        var name = MaterialName(Get(material, "name")?.ToString() ?? "");
                        Materials.TryGetValue(name, out var count);
                        Materials[name] = count + 1;
                    }
                }
            }
        }
    }
}
#endif
