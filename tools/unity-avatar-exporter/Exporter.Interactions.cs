#if UNITY_EDITOR
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using UnityEditor;
using UnityEngine;

namespace AvatarAnimatorExporter
{
    public static partial class Exporter
    {
        sealed class InteractionExport
        {
            readonly Transform avatar;
            readonly IVrmCopy copy;
            readonly string[][] chains;
            readonly List<Behaviour> contacts = new List<Behaviour>();
            readonly List<Behaviour> bones = new List<Behaviour>();
            readonly HashSet<Behaviour> active = new HashSet<Behaviour>();
            readonly HashSet<(string path, string role)> paths = new HashSet<(string, string)>();
            public readonly List<(string kind, string path, string target)> Issues =
                new List<(string, string, string)>();

            public InteractionExport(Transform root, IVrmCopy converted, string[][] springs)
            {
                avatar = root;
                copy = converted;
                chains = springs;
                foreach (var item in root.GetComponentsInChildren<MonoBehaviour>(true))
                {
                    if (item == null) continue;
                    switch (item.GetType().FullName)
                    {
                        case "VRC.SDK3.Dynamics.Contact.Components.VRCContactReceiver": contacts.Add(item); break;
                        case "VRC.SDK3.Dynamics.PhysBone.Components.VRCPhysBone": bones.Add(item); break;
                        default: continue;
                    }
                    // 烘焙前记录层级开关，忽略临时头像本身的激活状态。
                    var t = item.transform;
                    while (t != avatar && t.gameObject.activeSelf) t = t.parent;
                    if (t == avatar) active.Add(item);
                }
            }

            public string Summary => $"Contact Receiver {contacts.Count} 个，PhysBone {bones.Count} 个，" +
                (copy == null ? "仅 Bundle 未映射弹簧" : $"映射弹簧 {copy.SpringSources.Count} 条") +
                $"，交互诊断 {Issues.Count} 条";

            public void Diagnose(JsonWriter w, VrmDocument vrm)
            {
                foreach (var (path, role) in paths)
                {
                    if (!vrm.Nodes.ContainsKey(path)) Issues.Add(("interactionMissing", path, role));
                    else if (vrm.Duplicates.Contains(path)) Issues.Add(("interactionAmbiguous", path, role));
                }
                w.Key("interactions").BeginObject().Key("contacts").Value(contacts.Count)
                    .Key("physBones").Value(bones.Count).Key("mappedSprings").Value(copy.SpringSources.Count)
                    .Key("issueCount").Value(Issues.Count).EndObject();
            }

            static object Field(object obj, string name) => obj == null ? null : ReadField(obj.GetType(), obj, name);
            static IEnumerable<T> Items<T>(object obj, string name) =>
                (Field(obj, name) as IEnumerable)?.OfType<T>() ?? Enumerable.Empty<T>();
            static void Vector(JsonWriter w, Vector3 v) => w.BeginArray().Value(v.x).Value(v.y).Value(v.z).EndArray();
            static void Rotation(JsonWriter w, Quaternion value)
            {
                var q = VrmAxis.Rotation(value.normalized);
                w.BeginArray().Value(q.x).Value(q.y).Value(q.z).Value(q.w).EndArray();
            }

            string PathOf(Transform t) => AnimationUtility.CalculateTransformPath(t, avatar);

            public void Write(JsonWriter w, ExportContext ctx)
            {
                // 纯接触节点没有 Renderer，也要保留静态关闭的祖先，供动画重新开启。
                foreach (var item in contacts)
                    for (var node = item.transform; node != avatar; node = node.parent)
                        if (!node.gameObject.activeSelf) ctx.activePaths.Add(PathOf(node));
                w.Key("interactions").BeginObject();
                WriteGroup(w, "contacts", contacts, true);
                WriteGroup(w, "physBones", bones, false);
                w.EndObject();
            }

            void WriteGroup(JsonWriter w, string key, List<Behaviour> items, bool isContact)
            {
                w.Key(key).BeginArray();
                foreach (var item in items)
                {
                    var path = PathOf(item.transform);
                    var root = Field(item, "rootTransform") as Transform;
                    if (root == null) root = item.transform;
                    if (!root.IsChildOf(avatar))
                    {
                        Issues.Add(("interactionExternalRoot", path, root.name));
                        continue;
                    }
                    var rootPath = PathOf(root);
                    paths.Add((path, key));
                    paths.Add((rootPath, key + ".root"));
                    var parameter = Field(item, "parameter") as string ?? "";
                    w.BeginObject().Key("path").Value(path).Key("root").Value(rootPath)
                        .Key("enabled").Value(item.enabled).Key("active").Value(active.Contains(item))
                        .Key("parameter").Value(parameter).Key("radius").Value(Mathf.Max(0, NumberField(item.GetType(), item, "radius")));
                    if (isContact)
                    {
                        if (string.IsNullOrEmpty(parameter)) Issues.Add(("contactParameterMissing", path, rootPath));
                        WriteContact(w, item);
                    }
                    else WriteBone(w, item, path);
                    w.EndObject();
                }
                w.EndArray();
            }

            static void WriteContact(JsonWriter w, Behaviour item)
            {
                w.Key("shapeType").Value(Field(item, "shapeType")?.ToString() ?? "Sphere")
                    .Key("receiverType").Value(Field(item, "receiverType")?.ToString() ?? "Constant")
                    .Key("height").Value(NumberField(item.GetType(), item, "height"))
                    .Key("minVelocity").Value(NumberField(item.GetType(), item, "minVelocity"));
                Vector(w.Key("size"), Field(item, "size") is Vector3 size ? size : Vector3.one);
                Vector(w.Key("position"), VrmAxis.Position(Field(item, "position") is Vector3 p ? p : Vector3.zero));
                Rotation(w.Key("rotation"), Field(item, "rotation") is Quaternion q ? q : Quaternion.identity);
                foreach (var flag in new[] { "allowSelf", "allowOthers", "localOnly", "useFaceProximity" })
                    w.Key(flag).Value(Field(item, flag) is true);
                w.Key("collisionTags").BeginArray();
                foreach (var tag in Items<string>(item, "collisionTags")) w.Value(tag);
                w.EndArray();
            }

            void WriteBone(JsonWriter w, Behaviour item, string path)
            {
                var filter = Field(item, "grabFilter");
                w.Key("allowGrabbing").Value(Field(item, "allowGrabbing")?.ToString() ?? "False")
                    .Key("grabFilter").BeginObject().Key("allowSelf").Value(Field(filter, "allowSelf") is true)
                    .Key("allowOthers").Value(Field(filter, "allowOthers") is true).EndObject()
                    .Key("grabMovement").Value(NumberField(item.GetType(), item, "grabMovement"))
                    .Key("snapToHand").Value(Field(item, "snapToHand") is true)
                    .Key("ignoreOtherPhysBones").Value(Field(item, "ignoreOtherPhysBones") is true)
                    .Key("multiChildType").Value(Field(item, "multiChildType")?.ToString() ?? "Ignore")
                    .Key("limitType").Value(Field(item, "limitType")?.ToString() ?? "None");
                Vector(w.Key("endpointPosition"), VrmAxis.Position(Field(item, "endpointPosition") is Vector3 end ? end : Vector3.zero));
                w.Key("ignoreTransforms").BeginArray();
                foreach (var t in Items<Transform>(item, "ignoreTransforms"))
                    if (t != null && t.IsChildOf(avatar)) w.Value(PathOf(t));
                w.EndArray();

                var angles = Field(item, "limitRotation") is Vector3 v ? v : Vector3.zero;
                float Sample(string name, float ratio, float value)
                {
                    var curve = Field(item, name + "Curve") as AnimationCurve;
                    return curve != null && curve.length > 0 ? value * curve.Evaluate(ratio) : value;
                }
                float Scalar(string name, float ratio) => Sample(name, ratio, NumberField(item.GetType(), item, name));

                w.Key("maxAngleX").Value(NumberField(item.GetType(), item, "maxAngleX"))
                    .Key("maxAngleZ").Value(NumberField(item.GetType(), item, "maxAngleZ"));
                Rotation(w.Key("limitRotation"), Quaternion.Euler(angles));
                w.Key("chains").BeginArray();
                if (copy != null)
                {
                    var mapped = false;
                    foreach (var entry in copy.SpringSources)
                    {
                        if (entry.Value.source != item) continue;
                        mapped = true;
                        var chain = chains[entry.Key];
                        var ratios = entry.Value.ratios;
                        w.BeginObject().Key("spring").Value(entry.Key).Key("joints").BeginArray();
                        for (var i = 0; i < chain.Length; i++)
                        {
                            // 合成端点仅作为末段的终点，不参与曲线求值。
                            w.BeginObject().Key("path").Value(chain[i]);
                            if (i == ratios.Length) w.Key("endpoint").Value(true);
                            else
                            {
                                var r = ratios[i];
                                w.Key("ratio").Value(r).Key("radius").Value(Mathf.Max(0, Scalar("radius", r)))
                                    .Key("maxAngleX").Value(Scalar("maxAngleX", r)).Key("maxAngleZ").Value(Scalar("maxAngleZ", r));
                                Rotation(w.Key("limitRotation"), Quaternion.Euler(
                                    Sample("limitRotationX", r, angles.x), Sample("limitRotationY", r, angles.y),
                                    Sample("limitRotationZ", r, angles.z)));
                            }
                            w.EndObject();
                        }
                        w.EndArray().EndObject();
                    }
                    if (!mapped && item.enabled && active.Contains(item))
                        Issues.Add(("physBoneUnmapped", path, "没有对应的 VRM 弹簧链"));
                }
                w.EndArray();
            }
        }
    }
}
#endif
