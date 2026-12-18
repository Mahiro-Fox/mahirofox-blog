// 改编自 Mochiya Avatar Tools c3745f3c01，MIT 许可见同目录 LICENSE.txt。
using System;
using System.Collections.Generic;
using System.Linq;
using UniVRM10;
using UnityEditor;
using UnityEngine;
using Object = UnityEngine.Object;

namespace Mochiya.AvatarTools.Editor
{
    internal sealed class ConversionContext
    {
        public GameObject Source, Asset;
        public Vrm10Instance Vrm;
        public List<Object> Allocated;
        public Dictionary<Object, Object> Map;
        public List<string> Warnings;
        public HashSet<string> ActivatedPaths;
        public Dictionary<int, (Component source, float[] ratios)> SpringSources;
        public Transform Local(Transform node) =>
            node != null && Map.TryGetValue(node, out var value) ? value as Transform : null;
    }

    public sealed class ConvertedAvatar : IDisposable
    {
        readonly List<Object> allocated = new List<Object>();
        readonly List<string> warnings = new List<string>();
        public GameObject Root { get; private set; }
        public string Report => string.Join("\n", warnings);
        public Dictionary<int, (Component source, float[] ratios)> SpringSources { get; } =
            new Dictionary<int, (Component, float[])>();
        public string[][] SpringPaths => Root.GetComponent<Vrm10Instance>().SpringBone.Springs
            .Select(s => s.Joints.Select(j => AnimationUtility.CalculateTransformPath(j.transform, Root.transform)).ToArray())
            .ToArray();

        private ConvertedAvatar() { }

        public void Dispose()
        {
            if (Root != null) Object.DestroyImmediate(Root);
            foreach (var item in allocated)
                if (item != null) Object.DestroyImmediate(item);
            allocated.Clear();
        }

        public void Export(string path, IEnumerable<Material> materials) =>
            VrmExporter.Export(Root, path, materials, warnings);

        internal static bool HasValidHumanoid(GameObject root)
        {
            var animator = root != null ? root.GetComponent<Animator>() : null;
            if (animator == null || animator.avatar == null || !animator.avatar.isValid || !animator.avatar.isHuman) return false;
            var required = new[] { HumanBodyBones.Hips, HumanBodyBones.Spine, HumanBodyBones.Head,
                HumanBodyBones.LeftUpperArm, HumanBodyBones.LeftLowerArm, HumanBodyBones.LeftHand,
                HumanBodyBones.RightUpperArm, HumanBodyBones.RightLowerArm, HumanBodyBones.RightHand,
                HumanBodyBones.LeftUpperLeg, HumanBodyBones.LeftLowerLeg, HumanBodyBones.LeftFoot,
                HumanBodyBones.RightUpperLeg, HumanBodyBones.RightLowerLeg, HumanBodyBones.RightFoot };
            var seen = new HashSet<Transform>();
            try
            {
                foreach (var name in required)
                {
                    var bone = animator.GetBoneTransform(name);
                    if (bone == null || !bone.IsChildOf(root.transform) || !seen.Add(bone)) return false;
                }
            }
            catch (InvalidOperationException) { return false; }
            if (root.GetComponentsInChildren<SkinnedMeshRenderer>(true).Any(mesh =>
                mesh.bones.Any(bone => bone != null && !bone.IsChildOf(root.transform)))) return false;
            return true;
        }

        public static ConvertedAvatar Convert(GameObject source, IEnumerable<AnimationClip> clips)
        {
            if (!HasValidHumanoid(source))
                throw new InvalidOperationException("VRM 需要有效的人形骨架，请检查骨骼映射和蒙皮引用。");
            var result = new ConvertedAvatar();
            var allocated = result.allocated;
            try
            {
                // 只复制导出需要的组件，防止作者脚本在副本上再次执行。
                var duplicate = result.Root = new GameObject(source.name);
                duplicate.SetActive(false);
                duplicate.transform.SetPositionAndRotation(source.transform.position, source.transform.rotation);
                duplicate.transform.localScale = source.transform.lossyScale;
                var map = new Dictionary<Object, Object> { [source] = duplicate, [source.transform] = duplicate.transform };
                foreach (var t in source.GetComponentsInChildren<Transform>(true))
                {
                    if (t == source.transform) continue;
                    var go = new GameObject(t.name);
                    go.transform.SetParent((Transform)map[t.parent], false);
                    go.transform.localPosition = t.localPosition; go.transform.localRotation = t.localRotation; go.transform.localScale = t.localScale;
                    go.SetActive(t.gameObject.activeSelf);
                    map[t] = go.transform; map[t.gameObject] = go;
                }
                var copied = new List<Component>();
                GameObject rootGeometry = null;
                foreach (var component in source.GetComponentsInChildren<Component>(true))
                {
                    if (component == null || !map.TryGetValue(component.gameObject, out var mapped)) continue;
                    var type = component.GetType();
                    if (!(component is Renderer || component is MeshFilter || component is VRM10SpringBoneCollider ||
                          component is VRM10SpringBoneColliderGroup || component is VRM10SpringBoneJoint ||
                          type.Namespace == "UniVRM10" && type.Name.EndsWith("Constraint", StringComparison.Ordinal))) continue;
                    if (component is Renderer && !(component is MeshRenderer || component is SkinnedMeshRenderer)) continue;
                    var destination = (GameObject)mapped;
                    if (destination == duplicate && (component is Renderer || component is MeshFilter))
                    {
                        if (rootGeometry == null)
                        {
                            rootGeometry = new GameObject(source.name + " Geometry");
                            rootGeometry.transform.SetPositionAndRotation(source.transform.position, source.transform.rotation);
                            rootGeometry.transform.localScale = source.transform.lossyScale;
                            rootGeometry.transform.SetParent(duplicate.transform, true);
                        }
                        destination = rootGeometry;
                    }
                    var copy = destination.AddComponent(type);
                    EditorUtility.CopySerialized(component, copy);
                    copied.Add(copy); map[component] = copy;
                }

                foreach (var component in copied) RemapReferences(component, map, source.transform, result.warnings);
                var animator = duplicate.AddComponent<Animator>();
                animator.avatar = source.GetComponent<Animator>().avatar;
                animator.applyRootMotion = false;
                var instance = duplicate.AddComponent<Vrm10Instance>();
                instance.UpdateType = Vrm10Instance.UpdateTypes.None;
                Action finalizeVrmPaths = null;
                var original = source.GetComponent<Vrm10Instance>();
                instance.Vrm = original != null && original.Vrm != null ? Object.Instantiate(original.Vrm) : ScriptableObject.CreateInstance<VRM10Object>();
                allocated.Add(instance.Vrm);
                instance.Vrm.name = duplicate.name;
                instance.Vrm.Meta = CompleteMetadata(source, instance.Vrm.Meta);
                if (original != null && original.Vrm != null)
                    finalizeVrmPaths = CopyOwnedVrmBindings(source.transform, duplicate.transform, original.Vrm, instance.Vrm, map, allocated);
                if (original != null)
                {
                    foreach (var group in original.SpringBone.ColliderGroups)
                        if (group != null && map.TryGetValue(group, out var cloned)) instance.SpringBone.ColliderGroups.Add((VRM10SpringBoneColliderGroup)cloned);
                    foreach (var spring in original.SpringBone.Springs)
                    {
                        var joints = spring.Joints.Where(j => j != null && map.ContainsKey(j)).Select(j => (VRM10SpringBoneJoint)map[j]).ToList();
                        if (joints.Count == 0) continue;
                        instance.SpringBone.Springs.Add(new Vrm10InstanceSpringBone.Spring(spring.Name) {
                            Joints = joints, ColliderGroups = spring.ColliderGroups.Where(g => g != null && map.ContainsKey(g)).Select(g => (VRM10SpringBoneColliderGroup)map[g]).ToList(),
                            Center = spring.Center != null && map.TryGetValue(spring.Center, out var center) ? (Transform)center : null });
                    }
                }
                VrcAvatarReader.Convert(new ConversionContext {
                    Source = source, Asset = duplicate, Vrm = instance, Map = map,
                    Allocated = allocated, Warnings = result.warnings,
                    ActivatedPaths = VrcAvatarReader.ActivatedPaths(clips),
                    SpringSources = result.SpringSources
                }, source.GetComponentsInChildren<Component>(true).Where(x => x != null).ToArray());
                finalizeVrmPaths?.Invoke();
                duplicate.hideFlags = HideFlags.HideInHierarchy | HideFlags.DontSave;
                return result;
            }
            catch
            {
                result.Dispose();
                throw;
            }
        }

        internal static VRM10ObjectMeta CompleteMetadata(GameObject root, VRM10ObjectMeta source)
        {

            var meta = source != null ? JsonUtility.FromJson<VRM10ObjectMeta>(JsonUtility.ToJson(source)) : new VRM10ObjectMeta();
            if (string.IsNullOrWhiteSpace(meta.Name)) meta.Name = root.name;
            if (string.IsNullOrWhiteSpace(meta.Version)) meta.Version = "1.0";
            meta.Authors = meta.Authors?.Where(x => !string.IsNullOrWhiteSpace(x)).ToList() ?? new List<string>();
            if (meta.Authors.Count == 0) meta.Authors.Add("Unknown");
            return meta;
        }

        private static Action CopyOwnedVrmBindings(Transform source, Transform destination, VRM10Object original, VRM10Object copy,
            Dictionary<Object, Object> map, List<Object> allocated)
        {
            Renderer Resolve(string path)
            {
                var node = string.IsNullOrEmpty(path) ? source : source.Find(path);
                var renderer = node != null ? node.GetComponent<Renderer>() : null;
                return renderer != null && map.TryGetValue(renderer, out var owned) ? (Renderer)owned : null;
            }
            var materials = new HashSet<string>(map.Values.OfType<Renderer>().SelectMany(r => r.sharedMaterials).Where(m => m != null).Select(m => m.name));
            var finalize = new List<Action>();
            copy.Expression = new VRM10ObjectExpression();
            foreach (var entry in original.Expression.Clips)
            {
                if (entry.Clip == null) continue;
                var bindings = entry.Clip.MorphTargetBindings.Select(b => (binding: b, renderer: Resolve(b.RelativePath))).Where(x => x.renderer != null).ToArray();
                var colors = entry.Clip.MaterialColorBindings.Where(b => materials.Contains(b.MaterialName)).ToArray();
                var uvs = entry.Clip.MaterialUVBindings.Where(b => materials.Contains(b.MaterialName)).ToArray();
                if (bindings.Length + colors.Length + uvs.Length == 0) continue;
                var clip = Object.Instantiate(entry.Clip); allocated.Add(clip);
                clip.MaterialColorBindings = colors; clip.MaterialUVBindings = uvs;
                copy.Expression.AddClip(entry.Preset, clip);

                finalize.Add(() => clip.MorphTargetBindings = bindings.Select(x => new MorphTargetBinding(
                    AnimationUtility.CalculateTransformPath(x.renderer.transform, destination), x.binding.Index, x.binding.Weight)).ToArray());
            }
            var firstPerson = original.FirstPerson.Renderers.Select(b => (binding: b, renderer: Resolve(b.Renderer))).Where(x => x.renderer != null).ToArray();
            copy.FirstPerson = new VRM10ObjectFirstPerson();
            finalize.Add(() => copy.FirstPerson.Renderers = firstPerson.Select(x => new RendererFirstPersonFlags {
                Renderer = AnimationUtility.CalculateTransformPath(x.renderer.transform, destination), FirstPersonFlag = x.binding.FirstPersonFlag }).ToList());
            return () => { foreach (var action in finalize) action(); };
        }

        private static void RemapReferences(Component component, Dictionary<Object, Object> map, Transform source, List<string> warnings)
        {
            var serialized = new SerializedObject(component);
            var iterator = serialized.GetIterator();
            while (iterator.Next(true))
            {
                if (iterator.propertyType != SerializedPropertyType.ObjectReference || iterator.propertyPath == "m_Script") continue;
                var value = iterator.objectReferenceValue;
                if (value == null) continue;
                if (map.TryGetValue(value, out var replacement)) iterator.objectReferenceValue = replacement;
                else if (value is Component c && c.transform.IsChildOf(source) || value is GameObject go && go.transform.IsChildOf(source))
                {
                    iterator.objectReferenceValue = null;
                    warnings.Add($"{component.name} 的 {iterator.propertyPath} 引用了未导出的对象，已忽略。");
                }
            }
            serialized.ApplyModifiedPropertiesWithoutUndo();
        }
    }
}
