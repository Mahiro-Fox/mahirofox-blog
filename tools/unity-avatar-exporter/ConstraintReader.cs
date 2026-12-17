#if UNITY_EDITOR
using System;
using UnityEditor;
using UnityEngine;

namespace AvatarAnimatorExporter
{
    // =====================================================================
    // 约束（VRChat Parent / Position / Rotation / Scale / Aim）
    // =====================================================================

    /// <summary>
    /// 导出头像上的 VRChat 约束。
    ///
    /// **为什么必须导出**：koharu 的书 `Book_center` 挂的是 `VRCParentConstraint → Hand.R`，
    /// AFK 动画只写 `khr_book_root` 的显隐、从不写它的位移，书能被"拿在手里"全靠约束在
    /// LateUpdate 里把它搬到手上。不导出就是「书留在原点、人在旁边看书」。
    ///
    /// **偏移语义**（对着 koharu 实测）：`ParentPositionOffset` 是目标在**源物体局部空间**里的
    /// 位置，`ParentRotationOffset` 是同一空间里的欧拉角；用
    /// `world = source.matrixWorld * offset` 求值，再换算回目标父节点的局部空间。
    /// 坐标换算与曲线同一套（`VrmAxis`），只在序列化这一处做。
    ///
    /// 对 VRC SDK 零编译期依赖：类型名 + SerializedObject 读取，SDK 版本变了也不会编译失败。
    /// </summary>
    public static class ConstraintReader
    {
        const int MaxSources = 16;

        public static void Write(Transform root, JsonWriter w, ExportContext ctx)
        {
            foreach (var t in root.GetComponentsInChildren<Transform>(true))
            {
                foreach (var component in t.GetComponents<Component>())
                {
                    if (component == null) continue;
                    var kind = KindOf(component.GetType().Name);
                    if (kind == null) continue;

                    var so = new SerializedObject(component);
                    var sources = so.FindProperty("Sources");
                    if (sources == null)
                    {
                        // Unity 内置约束（ParentConstraint 之类）用 m_Sources 数组；
                        // VRChat 头像不会用它们，记一笔别假装导出了
                        ctx.unsupportedConstraints++;
                        ExportContext.ctxCount(ctx.unsupportedProps, component.GetType().Name);
                        continue;
                    }

                    // 约束可以挂在独立的控制对象上。优先使用构建后重定向的目标。
                    var target = so.FindProperty("TargetTransform")?.objectReferenceValue as Transform;
                    if (target == null) target = t;
                    if (!target.IsChildOf(root))
                    {
                        ctx.unsupportedConstraints++;
                        ctx.constraintIssues.Add((AnimationUtility.CalculateTransformPath(t, root), $"{kind} 目标在头像外：{target.name}"));
                        continue;
                    }
                    var targetPath = AnimationUtility.CalculateTransformPath(target, root);
                    ctx.constraintPaths.Add((targetPath, kind + " target"));
                    if (kind == "aim" || kind == "scale")
                        ctx.constraintIssues.Add((targetPath, $"网页尚未求解 {kind} 约束"));
                    if (so.FindProperty("SolveInLocalSpace")?.boolValue == true ||
                        so.FindProperty("FreezeToWorld")?.boolValue == true)
                        ctx.constraintIssues.Add((targetPath, $"{kind} 局部空间求解或世界冻结尚未还原"));
                    var isActive = so.FindProperty("IsActive");
                    var weight = so.FindProperty("GlobalWeight");

                    w.BeginObject()
                        .Key("target").Value(targetPath)
                        .Key("kind").Value(kind)
                        .Key("active").Value((isActive == null || isActive.boolValue) && (!(component is Behaviour behaviour) || behaviour.enabled))
                        .Key("weight").Value(weight == null ? 1f : weight.floatValue);

                    WriteAffects(w, "affectsPos", so, "AffectsPositionX", "AffectsPositionY", "AffectsPositionZ");
                    WriteAffects(w, "affectsRot", so, "AffectsRotationX", "AffectsRotationY", "AffectsRotationZ");

                    // PositionConstraint 在目标父空间应用一次偏移，不能读取各源的父约束偏移。
                    if (kind == "position")
                    {
                        var offset = so.FindProperty("PositionOffset");
                        var rest = so.FindProperty("PositionAtRest");
                        if (offset != null) WriteVector3(w, "positionOffset", offset.vector3Value, true);
                        if (rest != null) WriteVector3(w, "positionAtRest", rest.vector3Value, true);
                    }

                    // 旋转约束的偏移由所有源共用，不在 ParentRotationOffset 里。
                    if (kind == "rotation")
                    {
                        var offset = so.FindProperty("RotationOffset");
                        var rest = so.FindProperty("RotationAtRest");
                        if (offset != null && rest != null)
                        {
                            WriteQuaternion(w, "rotationOffset", VrmAxis.Rotation(Quaternion.Euler(offset.vector3Value)));
                            WriteQuaternion(w, "rotationAtRest", VrmAxis.Rotation(Quaternion.Euler(rest.vector3Value)));
                        }
                    }

                    if (kind == "aim")
                    {
                        var aim = so.FindProperty("AimAxis");
                        var up = so.FindProperty("UpAxis");
                        if (aim != null) WriteVector3(w, "aimAxis", aim.vector3Value, true);
                        if (up != null) WriteVector3(w, "upAxis", up.vector3Value, true);
                    }

                    w.Key("sources").BeginArray();
                    for (var i = 0; i < MaxSources; i++)
                    {
                        var transformProp = so.FindProperty($"Sources.source{i}.SourceTransform");
                        var source = transformProp == null
                            ? null
                            : transformProp.objectReferenceValue as Transform;
                        if (source == null) continue;
                        if (!source.IsChildOf(root))
                        {
                            ctx.constraintIssues.Add((targetPath, $"{kind} 源 [{i}] 在头像外：{source.name}"));
                            continue;
                        }

                        var sourceWeight = so.FindProperty($"Sources.source{i}.Weight");
                        var posProp = so.FindProperty($"Sources.source{i}.ParentPositionOffset");
                        var rotProp = so.FindProperty($"Sources.source{i}.ParentRotationOffset");

                        var offsetPos = posProp == null ? Vector3.zero : posProp.vector3Value;
                        var offsetEuler = rotProp == null ? Vector3.zero : rotProp.vector3Value;
                        var offsetRot = Quaternion.Euler(offsetEuler);

                        var sourcePath = AnimationUtility.CalculateTransformPath(source, root);
                        ctx.constraintPaths.Add((sourcePath, kind + " source → " + targetPath));
                        w.BeginObject()
                            .Key("path").Value(sourcePath)
                            .Key("weight").Value(sourceWeight == null ? 1f : sourceWeight.floatValue);
                        WriteVector3(w, "pos", VrmAxis.Position(offsetPos), false);
                        WriteQuaternion(w, "rot", VrmAxis.Rotation(offsetRot));
                        w.EndObject();
                        ctx.constraintSources++;
                    }
                    w.EndArray();
                    w.EndObject();
                    ctx.constraintCount++;
                }
            }
        }

        static void WriteAffects(JsonWriter w, string key, SerializedObject so,
            string x, string y, string z)
        {
            var px = so.FindProperty(x);
            var py = so.FindProperty(y);
            var pz = so.FindProperty(z);
            if (px == null || py == null || pz == null) return;
            w.Key(key).BeginArray()
                .Value(px.boolValue).Value(py.boolValue).Value(pz.boolValue)
                .EndArray();
        }

        static void WriteVector3(JsonWriter w, string key, Vector3 v, bool convert)
        {
            if (convert) v = VrmAxis.Position(v);
            w.Key(key).BeginArray().Value(v.x).Value(v.y).Value(v.z).EndArray();
        }

        static void WriteQuaternion(JsonWriter w, string key, Quaternion q)
        {
            w.Key(key).BeginArray().Value(q.x).Value(q.y).Value(q.z).Value(q.w).EndArray();
        }

        /// <summary>类型名 → 运行时认识的 kind；不是约束就返回 null</summary>
        static string KindOf(string typeName)
        {
            if (string.IsNullOrEmpty(typeName) || !typeName.EndsWith("Constraint", StringComparison.Ordinal))
                return null;
            if (typeName.Contains("ParentConstraint")) return "parent";
            if (typeName.Contains("PositionConstraint")) return "position";
            if (typeName.Contains("RotationConstraint")) return "rotation";
            if (typeName.Contains("ScaleConstraint")) return "scale";
            if (typeName.Contains("AimConstraint")) return "aim";
            return null;
        }
    }
}
#endif
