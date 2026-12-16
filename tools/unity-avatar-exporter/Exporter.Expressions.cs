#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.Globalization;
using UnityEngine;

namespace AvatarAnimatorExporter
{
    public static partial class Exporter
    {
        /// <summary>
        /// 口型同步配置（`VRCAvatarDescriptor.lipSync` / `VisemeBlendShapes`）。
        /// 对 SDK 零编译期依赖，字段名按 VRChat SDK3 的公开字段取。
        /// </summary>
        static void WriteLipSync(JsonWriter w, MonoBehaviour descriptor)
        {
            var type = descriptor.GetType();
            var modeField = type.GetField("lipSync");
            var visemeField = type.GetField("VisemeBlendShapes");

            var mode = modeField == null ? "None" : modeField.GetValue(descriptor).ToString();
            var shapes = visemeField == null ? null : visemeField.GetValue(descriptor) as string[];

            w.Key("lipsync").BeginObject()
                .Key("mode").Value(mode)
                .Key("visemes").BeginArray();
            if (shapes != null)
                foreach (var shape in shapes) w.Value(shape ?? string.Empty);
            w.EndArray().EndObject();
        }

        // ---------- 功能轮盘（Expressions Menu） ----------

        /// <summary>
        /// VRChat 功能轮盘。eku 实测 15 页 / 70 控件 / 最深三层，控件类型只有
        /// 按钮 / 开关 / 子菜单 / 两种轴摇杆 / 径向滑杆，都是「写一个或几个参数」，运行时不需要
        /// 任何额外能力。菜单资产的字段名按 VRChat SDK3 公开字段反射读取，零编译期依赖；
        /// 图标按用户要求不导出（页面用文字 + emoji）。
        /// </summary>
        static void WriteMenu(JsonWriter w, MonoBehaviour descriptor)
        {
            w.Key("menu");
            var type = descriptor.GetType();
            var menu = ReadField(type, descriptor, "expressionsMenu");
            if (menu == null)
            {
                // 没配菜单（`customExpressions` 关着）：网页端退回参数分组面板
                w.Null();
                return;
            }

            // 先按 BFS 给页面编号：父页要引用子页的 id，必须整张图先落地
            var order = new List<object>();
            var names = new List<string>();
            var idOf = new Dictionary<int, int>();
            var pending = new Queue<KeyValuePair<object, string>>();
            pending.Enqueue(new KeyValuePair<object, string>(menu, UnityName(menu)));

            while (pending.Count > 0)
            {
                var item = pending.Dequeue();
                var key = InstanceId(item.Key);
                if (idOf.ContainsKey(key)) continue;
                idOf[key] = order.Count;
                order.Add(item.Key);
                names.Add(item.Value);

                foreach (var control in ControlsOf(item.Key))
                {
                    // 只有 SubMenu 类型才是真正的子页（作者常在 Toggle 上挂一个空 subMenu 复用参数，
                    // eku 的 Backlit OFF 就是这种脏数据，按类型判定才不会多出一堆空页）
                    if (ControlTypeName(control) != "SubMenu") continue;
                    var sub = ReadField(control.GetType(), control, "subMenu");
                    if (sub == null || idOf.ContainsKey(InstanceId(sub))) continue;
                    pending.Enqueue(new KeyValuePair<object, string>(sub, ControlName(control)));
                }
            }

            w.BeginObject()
                .Key("root").Value("m0")
                .Key("pages").BeginArray();

            for (var i = 0; i < order.Count; i++)
            {
                w.BeginObject()
                    .Key("id").Value("m" + i)
                    .Key("name").Value(names[i])
                    .Key("controls").BeginArray();

                foreach (var control in ControlsOf(order[i]))
                    WriteMenuControl(w, control, idOf);

                w.EndArray().EndObject();
            }

            w.EndArray();

            // 菜单自己声明的参数表：类型 / 默认值。控件写的就是这些参数，
            // 而它们不一定出现在动画控制器里（`FC` 之外的 `Skill`、`Takt` 之类）。
            w.Key("params").BeginArray();
            var expressionParams = ReadField(type, descriptor, "expressionParameters");
            var list = expressionParams == null
                ? null
                : ReadField(expressionParams.GetType(), expressionParams, "parameters") as Array;
            if (list != null)
            {
                foreach (var param in list)
                {
                    var paramType = param.GetType();
                    w.BeginObject()
                        .Key("name").Value(StringField(paramType, param, "name"))
                        .Key("type").Value(ParamTypeName(ReadField(paramType, param, "valueType")))
                        .Key("default").Value(NumberField(paramType, param, "defaultValue"))
                        .Key("saved").Value(BoolField(paramType, param, "saved"))
                        .Key("synced").Value(BoolField(paramType, param, "networkSynced"))
                        .EndObject();
                }
            }
            w.EndArray().EndObject();
        }

        static void WriteMenuControl(JsonWriter w, object control, Dictionary<int, int> idOf)
        {
            var type = control.GetType();
            var kind = ControlTypeName(control);
            var param = ParameterName(ReadField(type, control, "parameter"));
            var subParams = ReadField(type, control, "subParameters") as Array;

            w.BeginObject()
                .Key("name").Value(ControlName(control))
                .Key("type").Value(kind);

            // 按钮 / 开关 / 摇杆写 `param`；径向滑杆与摇杆真正写的是 `subParameters`
            if (!string.IsNullOrEmpty(param)) w.Key("param").Value(param);
            // 按钮 / 开关写 `value`；子菜单与三种滑杆/摇杆不用这个字段（SDK 里就是占位）
            if (kind != "SubMenu" && kind != "RadialPuppet" && !kind.EndsWith("Puppet"))
                w.Key("value").Value(NumberField(type, control, "value"));

            if (kind == "SubMenu")
            {
                var sub = ReadField(type, control, "subMenu");
                int id;
                if (sub != null && idOf.TryGetValue(InstanceId(sub), out id))
                    w.Key("page").Value("m" + id);
            }

            if (subParams != null && subParams.Length > 0)
            {
                // SDK 的 `subParameters` 数组长度固定为 1/2/4，没用到的那几格是空名字
                var names = new List<string>();
                foreach (var item in subParams)
                {
                    var sub = ParameterName(item);
                    if (!string.IsNullOrEmpty(sub)) names.Add(sub);
                }
                if (names.Count > 0)
                {
                    w.Key("subParams").BeginArray();
                    foreach (var sub in names) w.Value(sub);
                    w.EndArray();
                }
            }

            w.EndObject();
        }

        static System.Collections.IList ControlsOf(object menu) =>
            ReadField(menu.GetType(), menu, "controls") as System.Collections.IList;

        static string ControlName(object control) =>
            StringField(control.GetType(), control, "name");

        static string ControlTypeName(object control)
        {
            var raw = ReadField(control.GetType(), control, "type");
            return raw == null ? "Button" : raw.ToString();
        }

        /// <summary>`Control.Parameter` 是个只有 `name` 的结构体，空名字表示「不写参数」。</summary>
        static string ParameterName(object parameter)
        {
            if (parameter == null) return string.Empty;
            return StringField(parameter.GetType(), parameter, "name");
        }

        static string ParamTypeName(object valueType)
        {
            var name = valueType == null ? "Float" : valueType.ToString();
            switch (name)
            {
                case "Int": return "int";
                case "Bool": return "bool";
                default: return "float";
            }
        }

        static object ReadField(Type type, object target, string name)
        {
            var field = type.GetField(name);
            return field == null ? null : field.GetValue(target);
        }

        static string StringField(Type type, object target, string name) =>
            ReadField(type, target, name) as string ?? string.Empty;

        static float NumberField(Type type, object target, string name)
        {
            var raw = ReadField(type, target, name);
            return raw == null ? 0f : Convert.ToSingle(raw, CultureInfo.InvariantCulture);
        }

        static bool BoolField(Type type, object target, string name) =>
            ReadField(type, target, name) is bool value && value;

        static int InstanceId(object unityObject) =>
            ((UnityEngine.Object)unityObject).GetInstanceID();

        static string UnityName(object unityObject) =>
            ((UnityEngine.Object)unityObject).name;
    }
}
#endif
