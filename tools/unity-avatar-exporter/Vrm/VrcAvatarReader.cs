// 改编自 Mochiya Avatar Tools c3745f3c01，MIT 许可见同目录 LICENSE.txt。
using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Collections;
using UniVRM10;
using UnityEditor;
using UnityEngine;
namespace Mochiya.AvatarTools.Editor
{
    internal static class VrcAvatarReader
    {
        internal static object Read(object obj, string name)
        {
            if (obj == null) return null;
            for (var type = obj.GetType(); type != null; type = type.BaseType)
            {
                var flags = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly;
                var field = type.GetField(name, flags); if (field != null) return field.GetValue(obj);
                var property = type.GetProperty(name, flags); if (property != null && property.GetIndexParameters().Length == 0) return property.GetValue(obj);
            }
            return null;
        }
        internal static float Number(object obj, string name, float fallback = 0) => Read(obj, name) is IConvertible number ? number.ToSingle(null) : fallback;
        internal static bool Bool(object obj, string name) => Read(obj, name) is bool value && value;
        internal static string String(object obj, string name) => Read(obj, name)?.ToString() ?? "";
        internal static IEnumerable<object> List(object obj, string name) => (Read(obj, name) as IEnumerable)?.Cast<object>() ?? Enumerable.Empty<object>();

        internal static void Convert(ConversionContext c, Component[] components)
        {
            var descriptor = c.Source.GetComponents<Component>().FirstOrDefault(x => x != null && x.GetType().FullName == "VRC.SDK3.Avatars.Components.VRCAvatarDescriptor");
            if (descriptor != null) Expressions(c, descriptor);
            var colliders = new Dictionary<Component, VRM10SpringBoneCollider>();
            foreach (var component in components.Where(x => x.GetType().FullName == "VRC.SDK3.Dynamics.PhysBone.Components.VRCPhysBoneCollider" && PhysicsActive(c, x))) Collider(c, component, colliders);
            var sources = components.Where(x => x.GetType().FullName == "VRC.SDK3.Dynamics.PhysBone.Components.VRCPhysBone").ToArray();
            // 常驻链优先，避免可切换预设抢占同一根骨骼。
            var active = sources.Where(x => PhysicsActive(c, x))
                .OrderBy(x => !InitiallyActive(c, x)).ToArray();
            if (active.Length != sources.Length)
                c.Warnings.Add($"已跳过 {sources.Length - active.Length} 个禁用或动画无法开启的 PhysBone。");
            var roots = new HashSet<Transform>(active.Select(PhysBoneRoot));
            var claimed = new HashSet<Transform>(c.Vrm.SpringBone.Springs.SelectMany(s => s.Joints).Where(j => j != null).Select(j => j.transform));
            var springs = c.Vrm.SpringBone.Springs;
            foreach (var component in active)
            {
                var start = springs.Count;
                Spring(c, component, colliders, roots, claimed);
                if (InitiallyActive(c, component) || springs.Count == start) continue;
                var path = AnimationUtility.CalculateTransformPath(component.transform, c.Source.transform);
                var chains = springs.Skip(start).Select(s => s.Joints[0].transform.name);
                c.Warnings.Add($"动画可开启的弹簧链 {path} → {string.Join("、", chains)}");
            }
        }


        internal static HashSet<string> ActivatedPaths(IEnumerable<AnimationClip> clips)
        {
            var paths = new HashSet<string>(StringComparer.Ordinal);
            foreach (var clip in clips)
            foreach (var binding in AnimationUtility.GetCurveBindings(clip))
            {
                if (binding.type != typeof(GameObject) || binding.propertyName != "m_IsActive"
                    || paths.Contains(binding.path)) continue;
                var curve = AnimationUtility.GetEditorCurve(clip, binding);
                if (curve != null && curve.keys.Any(key => key.value > 0.5f))
                    paths.Add(binding.path);
            }
            return paths;
        }

        private static bool InitiallyActive(ConversionContext c, Component component)
            => PhysicsActive(c, component, false);

        private static bool PhysicsActive(ConversionContext c, Component component, bool allowAnimation = true)
        {
            if (component is Behaviour behaviour && !behaviour.enabled) return false;
            for (var t = component.transform; t != null && t != c.Source.transform; t = t.parent)
                if (!t.gameObject.activeSelf && (!allowAnimation ||
                    !c.ActivatedPaths.Contains(AnimationUtility.CalculateTransformPath(t, c.Source.transform))))
                    return false;
            return true;
        }

        private static void Expressions(ConversionContext c, Component descriptor)
        {
            var head = c.Source.GetComponent<Animator>()?.GetBoneTransform(HumanBodyBones.Head);
            if (head != null && Read(descriptor, "ViewPosition") is Vector3 viewpoint)
                c.Vrm.Vrm.LookAt.OffsetFromHead = head.InverseTransformPoint(c.Source.transform.TransformPoint(viewpoint));
            if (c.Vrm.Vrm.FirstPerson.Renderers.Count == 0) c.Vrm.Vrm.FirstPerson.SetDefault(c.Asset.transform);
            var renderer = Read(descriptor, "VisemeSkinnedMesh") as SkinnedMeshRenderer;
            var shapes = Read(descriptor, "VisemeBlendShapes") as string[];
            if (renderer != null && c.Local(renderer.transform) != null)
            {
                var presets = new[] { ExpressionPreset.aa, ExpressionPreset.ih, ExpressionPreset.ou, ExpressionPreset.ee, ExpressionPreset.oh };
                var indices = new[] { 10, 12, 14, 11, 13 };
                if (String(descriptor, "lipSync") == "VisemeBlendShape" && shapes != null)
                {
                    for (var i = 0; i < indices.Length; i++) if (indices[i] < shapes.Length) AddExpression(c, renderer, shapes[indices[i]], presets[i]);
                }
                else c.Warnings.Add("仅转换 BlendShape 口型。下颌骨或参数驱动的口型需另配 VRM 表情。");
            }
            if (!Bool(descriptor, "enableEyeLook")) return;
            var settings = Read(descriptor, "customEyeLookSettings");
            var eyelids = Read(settings, "eyelidsSkinnedMesh") as SkinnedMeshRenderer;
            var eyelidShapes = Read(settings, "eyelidsBlendshapes") as int[];
            if (eyelids != null && eyelids.sharedMesh != null && c.Local(eyelids.transform) != null && eyelidShapes != null && eyelidShapes.Length > 0)
            {
                var index = eyelidShapes[0];
                if (index >= 0 && index < eyelids.sharedMesh.blendShapeCount) AddExpression(c, eyelids, eyelids.sharedMesh.GetBlendShapeName(index), ExpressionPreset.blink);
            }

            var straight = Read(settings, "eyesLookingStraight");
            float Angle(string direction)
            {
                var rotation = Read(settings, direction); float result = 0;
                foreach (var eye in new[] { "left", "right" })
                    if (Read(straight, eye) is Quaternion a && Read(rotation, eye) is Quaternion b) result = Mathf.Max(result, Quaternion.Angle(a, b));
                return result;
            }
            var horizontal = Mathf.Max(Angle("eyesLookingLeft"), Angle("eyesLookingRight"));
            if (horizontal > 0) { c.Vrm.Vrm.LookAt.HorizontalInner = new CurveMapper(90, horizontal); c.Vrm.Vrm.LookAt.HorizontalOuter = new CurveMapper(90, horizontal); }
            var up = Angle("eyesLookingUp"); if (up > 0) c.Vrm.Vrm.LookAt.VerticalUp = new CurveMapper(90, up);
            var down = Angle("eyesLookingDown"); if (down > 0) c.Vrm.Vrm.LookAt.VerticalDown = new CurveMapper(90, down);
        }
        private static void AddExpression(ConversionContext c, SkinnedMeshRenderer renderer, string shape, ExpressionPreset preset)
        {
            if (renderer.sharedMesh == null || string.IsNullOrEmpty(shape)) return;
            var index = renderer.sharedMesh.GetBlendShapeIndex(shape);
            if (index < 0) { c.Warnings.Add($"{renderer.name} 缺少表情 BlendShape「{shape}」。"); return; }
            var clip = ScriptableObject.CreateInstance<VRM10Expression>(); c.Allocated.Add(clip); clip.name = preset.ToString();
            clip.MorphTargetBindings = new[] { new MorphTargetBinding(AnimationUtility.CalculateTransformPath(c.Local(renderer.transform), c.Asset.transform), index, 1) };
            c.Vrm.Vrm.Expression.AddClip(preset, clip);
        }
        private static Transform PhysBoneRoot(Component source)
        {
            var root = Read(source, "rootTransform") as Transform;


            return root != null ? root : source.transform;
        }
        private static VRM10SpringBoneCollider Collider(ConversionContext c, Component source, Dictionary<Component, VRM10SpringBoneCollider> cache)
        {
            if (source == null || !PhysicsActive(c, source)) return null;
            if (cache.TryGetValue(source, out var existing)) return existing;
            var root = PhysBoneRoot(source);
            var localRoot = c.Local(root);
            if (localRoot == null)
            {
                c.Warnings.Add($"{source.name} 的碰撞体位于头像之外，已跳过。");
                return null;
            }
            var shape = String(source, "shapeType");
            if (shape != "Sphere" && shape != "Capsule") { c.Warnings.Add($"{source.name} 的 {shape} 碰撞体无法转换为 VRM 球体或胶囊体，已跳过。"); return null; }
            var collider = localRoot.gameObject.AddComponent<VRM10SpringBoneCollider>();
            // 袖口用内部碰撞把骨链末端限制在手臂附近，外部碰撞的推力方向相反。
            var inside = Bool(source, "insideBounds");
            collider.ColliderType = shape == "Capsule"
                ? (inside ? VRM10SpringBoneColliderTypes.CapsuleInside : VRM10SpringBoneColliderTypes.Capsule)
                : (inside ? VRM10SpringBoneColliderTypes.SphereInside : VRM10SpringBoneColliderTypes.Sphere);
            collider.Radius = Mathf.Max(0, Number(source, "radius"));
            var position = Read(source, "position") is Vector3 p ? p : Vector3.zero;
            var rotation = Read(source, "rotation") is Quaternion q ? q : Quaternion.identity;
            var axis = rotation * Vector3.up * Mathf.Max(0, Number(source, "height") / 2 - collider.Radius);
            collider.Offset = shape == "Capsule" ? position - axis : position; collider.Tail = position + axis;
            cache[source] = collider; return collider;
        }
        private static void Spring(ConversionContext c, Component source, Dictionary<Component, VRM10SpringBoneCollider> cache,
            HashSet<Transform> roots, HashSet<Transform> claimed)
        {
            var root = PhysBoneRoot(source);
            if (c.Local(root) == null) { c.Warnings.Add($"{source.name} 的弹簧根节点位于头像外。"); return; }
            if (claimed.Contains(c.Local(root))) { c.Warnings.Add($"{source.name} 的根节点 {root.name} 已有物理组件，跳过重复预设。"); return; }
            var ignored = new HashSet<Transform>(List(source, "ignoreTransforms").OfType<Transform>());


            foreach (var other in roots.Where(t => t != root && t.IsChildOf(root))) ignored.Add(other);
            if (Read(source, "ignoreOtherPhysBones") is bool ignoreOthers && !ignoreOthers && roots.Any(t => t != root && t.IsChildOf(root)))
                c.Warnings.Add($"{source.name} 存在嵌套的 PhysBone。VRM 不支持重复模拟，已分开处理。");
            var group = c.Local(root).gameObject.AddComponent<VRM10SpringBoneColliderGroup>(); group.Name = source.name;
            foreach (var collider in List(source, "colliders").OfType<Component>())
            { var converted = Collider(c, collider, cache); if (converted != null) group.Colliders.Add(converted); }
            if (group.Colliders.Count > 0) c.Vrm.SpringBone.ColliderGroups.Add(group);
            var paths = new List<List<Transform>>();
            var depths = new Dictionary<Transform, int>();
            var mode = String(source, "multiChildType");
            if (mode == "Average") c.Warnings.Add($"{source.name} 的 Multi-Child Average 由 First 近似。");
            if (Number(source, "gravityFalloff") != 0 && Number(source, "gravity") != 0)
                c.Warnings.Add($"{source.name} 的 Gravity Falloff 按静止姿势烘焙，VRM 无法随角度调整。");
            void Visit(Transform t, List<Transform> path)
            {
                if (ignored.Contains(t) || c.Local(t) == null) return;
                if (claimed.Contains(c.Local(t))) { c.Warnings.Add($"{source.name} 的关节 {t.name} 已有物理组件，跳过重复关节。"); if (path.Count > 0) paths.Add(path); return; }
                depths[t] = t == root ? 0 : depths[t.parent] + 1;
                var next = new List<Transform>(path) { t };
                var children = t.Cast<Transform>().Where(x => !ignored.Contains(x) && c.Local(x) != null).ToArray();
                if (children.Length == 0) paths.Add(next);
                else if (children.Length == 1) Visit(children[0], next);
                else if (mode == "Ignore")
                {


                    if (next.Count > 1) paths.Add(next);
                    foreach (var child in children) Visit(child, new List<Transform>());
                }
                else
                {
                    Visit(children[0], next);
                    foreach (var child in children.Skip(1)) Visit(child, new List<Transform>());
                }
            }
            Visit(root, new List<Transform>());
            var maxDepth = depths.Count > 0 ? depths.Values.Max() : 0;
            foreach (var path in paths)
            {
                var spring = new Vrm10InstanceSpringBone.Spring(source.name + "/" + paths.IndexOf(path));
                var ratios = new float[path.Count];
                if (group.Colliders.Count > 0) spring.ColliderGroups.Add(group);
                for (var i = 0; i < path.Count; i++)
                {
                    var local = c.Local(path[i]);
                    var joint = local.GetComponent<VRM10SpringBoneJoint>() ?? local.gameObject.AddComponent<VRM10SpringBoneJoint>();
                    var ratio = maxDepth > 0 ? (float)depths[path[i]] / maxDepth : 0;
                    ratios[i] = ratio;
                    float Value(string name, float fallback = 0)
                    {
                        var curve = Read(source, name + "Curve") as AnimationCurve;
                        return Number(source, name, fallback) * (curve != null && curve.length > 0 ? curve.Evaluate(ratio) : 1);
                    }
                    joint.m_stiffnessForce = Mathf.Max(0, Value("pull", 0.2f) * 4 + Value("stiffness"));
                    joint.m_dragForce = Mathf.Clamp01(1 - Value("spring", 0.5f));
                    var gravity = Value("gravity");
                    joint.m_gravityPower = Mathf.Abs(gravity) * (1 - Mathf.Clamp01(Value("gravityFalloff")));
                    joint.m_gravityDir = gravity < 0 ? Vector3.up : Vector3.down;
                    joint.m_jointRadius = Mathf.Max(0, Value("radius"));
                    spring.Joints.Add(joint);
                }
                var endpoint = Read(source, "endpointPosition") is Vector3 end ? end : Vector3.zero;


                var leaf = path.Last();
                var hasChildren = leaf.Cast<Transform>().Any(x => !ignored.Contains(x) && c.Local(x) != null);
                if (endpoint.sqrMagnitude > 0 && !hasChildren)
                {
                    var endNode = new GameObject(leaf.name + " End").transform; endNode.SetParent(c.Local(leaf), false); endNode.localPosition = endpoint;
                    spring.Joints.Add(endNode.gameObject.AddComponent<VRM10SpringBoneJoint>());
                }
                if (spring.Joints.Count > 1)
                {
                    foreach (var joint in spring.Joints) claimed.Add(joint.transform);
                    // 仅记录实际写入的链。合成端点没有对应的源关节。
                    c.SpringSources.Add(c.Vrm.SpringBone.Springs.Count, (source, ratios));
                    c.Vrm.SpringBone.Springs.Add(spring);
                }
                else c.Warnings.Add($"{source.name} 的 {leaf.name} 缺少弹簧段，请添加子骨骼或设置 Endpoint Position。");
            }
        }
    }
}
