#if UNITY_EDITOR
using System;
using UnityEditor;
using UnityEngine;

namespace AvatarAnimatorExporter
{
    [CustomEditor(typeof(AvatarExporterProfile))]
    public sealed class AvatarExporterProfileEditor : Editor
    {
        static readonly Color IdleBg = new Color(0.5f, 0.5f, 0.5f, 0.1f);
        static readonly Color HoverBg = new Color(0.24f, 0.52f, 0.9f, 0.22f);
        static readonly Color RejectBg = new Color(0.85f, 0.3f, 0.3f, 0.22f);
        static readonly Color EdgeColor = new Color(0.5f, 0.5f, 0.5f, 0.4f);

        AvatarExporterProfile profile;
        SerializedProperty prefabProp;
        SerializedProperty modeProp;
        string validation;
        bool validationFailed;
        GUIStyle titleStyle;
        GUIStyle subStyle;

        void OnEnable()
        {
            profile = (AvatarExporterProfile)target;
            prefabProp = serializedObject.FindProperty("prefab");
            modeProp = serializedObject.FindProperty("mode");
        }

        public override void OnInspectorGUI()
        {
            serializedObject.Update();

            EditorGUI.BeginChangeCheck();
            DrawDropZone();
            EditorGUILayout.Space(8);
            EditorGUILayout.PropertyField(prefabProp, new GUIContent("头像 prefab"));
            EditorGUILayout.PropertyField(modeProp, new GUIContent("导出模式", modeProp.tooltip));
            if (EditorGUI.EndChangeCheck()) validation = null;
            serializedObject.ApplyModifiedProperties();

            var problem = Validate();
            if (problem != null) EditorGUILayout.HelpBox(problem, MessageType.Warning);

            EditorGUILayout.Space(6);
            using (new EditorGUI.DisabledScope(problem != null || EditorApplication.isPlayingOrWillChangePlaymode))
            {
                if (GUILayout.Button("验证构建（不写 Bundle）"))
                {
                    try
                    {
                        validation = Exporter.ValidateBuild(profile.ToRequest());
                        validationFailed = false;
                    }
                    catch (Exception e)
                    {
                        Debug.LogException(e);
                        validation = "验证失败：" + e.Message;
                        validationFailed = true;
                    }
                }
                if (!string.IsNullOrEmpty(validation))
                    EditorGUILayout.HelpBox(validation, validationFailed ? MessageType.Error : MessageType.Info);
                if (GUILayout.Button("统一导出 Bundle + VRM + 诊断报告", GUILayout.Height(32))) RunExport(true);
                if (GUILayout.Button("仅导出 Bundle")) RunExport(false);
            }

            if (!string.IsNullOrEmpty(profile.lastPath))
            {
                EditorGUILayout.Space(4);
                EditorGUILayout.LabelField(
                    profile.lastSucceeded ? "已导出到" : "上次导出的位置",
                    EditorStyles.miniBoldLabel);
                EditorGUILayout.SelectableLabel(
                    profile.lastPath,
                    EditorStyles.textField,
                    GUILayout.Height(EditorGUIUtility.singleLineHeight));
            }

            if (!string.IsNullOrEmpty(profile.lastResult))
                EditorGUILayout.HelpBox(
                    profile.lastResult,
                    profile.lastSucceeded ? MessageType.Info : MessageType.Error);
        }

        /// <summary>拖拽区：接 Project 面板里的 .prefab，接了就写进 prefab 字段。</summary>
        void DrawDropZone()
        {
            if (titleStyle == null)
            {
                titleStyle = new GUIStyle(EditorStyles.boldLabel)
                {
                    alignment = TextAnchor.MiddleCenter,
                };
                subStyle = new GUIStyle(EditorStyles.miniLabel)
                {
                    alignment = TextAnchor.MiddleCenter,
                    wordWrap = true,
                };
            }

            var rect = GUILayoutUtility.GetRect(0f, 76f, GUILayout.ExpandWidth(true));
            var hover = rect.Contains(Event.current.mousePosition);

            if (
                hover
                && (
                    Event.current.type == EventType.DragUpdated
                    || Event.current.type == EventType.DragPerform
                )
            )
            {
                var candidate = FirstPrefab(DragAndDrop.objectReferences);
                DragAndDrop.visualMode =
                    candidate != null ? DragAndDropVisualMode.Copy : DragAndDropVisualMode.Rejected;

                if (candidate != null && Event.current.type == EventType.DragPerform)
                {
                    DragAndDrop.AcceptDrag();
                    prefabProp.objectReferenceValue = candidate;
                    serializedObject.ApplyModifiedProperties();
                }

                Event.current.Use();
            }

            var rejecting = hover && DragAndDrop.visualMode == DragAndDropVisualMode.Rejected;
            EditorGUI.DrawRect(rect, !hover ? IdleBg : (rejecting ? RejectBg : HoverBg));
            EditorGUI.DrawRect(new Rect(rect.x, rect.y, rect.width, 1f), EdgeColor);
            EditorGUI.DrawRect(new Rect(rect.x, rect.yMax - 1f, rect.width, 1f), EdgeColor);
            EditorGUI.DrawRect(new Rect(rect.x, rect.y, 1f, rect.height), EdgeColor);
            EditorGUI.DrawRect(new Rect(rect.xMax - 1f, rect.y, 1f, rect.height), EdgeColor);

            var picked = profile.prefab != null;
            var title = picked ? $"已选择：{profile.prefab.name}" : "把头像 prefab 拖到这里";
            var sub = picked
                ? PrefabPathLabel()
                : "从 Project 面板拖一个 .prefab 进来，或点下面输入框右侧的圆点";

            EditorGUI.LabelField(
                new Rect(rect.x + 10f, rect.y + 22f, rect.width - 20f, 20f), title, titleStyle);
            EditorGUI.LabelField(
                new Rect(rect.x + 10f, rect.y + 44f, rect.width - 20f, 20f), sub, subStyle);

            if (Event.current.type == EventType.DragExited) Repaint();
        }

        string PrefabPathLabel()
        {
            if (profile.prefab == null) return null;
            return AssetDatabase.Contains(profile.prefab)
                ? AssetDatabase.GetAssetPath(profile.prefab)
                : "（场景里的对象，导出前请换成 Project 里的 prefab）";
        }

        string Validate()
        {
            if (profile.prefab == null) return "还没选头像 prefab：把 .prefab 拖进上面的框。";
            if (!AssetDatabase.Contains(profile.prefab))
                return "拖的是场景对象，请拖 Project 面板里的 prefab 资源。";
            if (PrefabUtility.GetPrefabAssetType(profile.prefab) == PrefabAssetType.NotAPrefab)
                return "这个资产不是 prefab。";
            return null;
        }

        void RunExport(bool unified)
        {
            validation = null;
            string error;
            try
            {
                var request = profile.ToRequest();
                error = unified ? Exporter.ExportUnified(request) : Exporter.Export(request);
            }
            catch (Exception e)
            {
                Debug.LogException(e);
                error = e.Message;
            }

            profile.lastSucceeded = error == null;
            profile.lastPath = string.IsNullOrEmpty(profile.PrefabPath)
                ? null
                : Exporter.DefaultOutputPath(profile.PrefabPath);
            profile.lastResult = error == null
                ? $"导出成功 · {DateTime.Now:HH:mm:ss} · {Exporter.LastSummary}"
                : $"导出失败：{error}";
            EditorUtility.SetDirty(profile);
            Repaint();
        }

        /// <summary>从拖拽内容里挑第一个「项目内的 prefab 资源」。</summary>
        static GameObject FirstPrefab(UnityEngine.Object[] refs)
        {
            if (refs == null) return null;
            foreach (var reference in refs)
            {
                var go = reference as GameObject;
                if (go == null) continue;
                if (!AssetDatabase.Contains(go)) continue;
                if (PrefabUtility.GetPrefabAssetType(go) == PrefabAssetType.NotAPrefab) continue;
                return go;
            }

            return null;
        }
    }
}
#endif
