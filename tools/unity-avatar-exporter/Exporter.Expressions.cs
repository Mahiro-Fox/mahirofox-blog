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
        static string WriteMenu(JsonWriter w, MonoBehaviour descriptor)
        {
            w.Key("menu");
            var type = descriptor.GetType();
            var menu = ReadField(type, descriptor, "expressionsMenu");
            var expressionParams = ReadField(type, descriptor, "expressionParameters");
            if (menu == null)
            {
                w.Null();
                // 无轮盘也可能有 MA 生成的表达式参数，保留默认值和保存策略。
                return expressionParams == null ? "无表达式菜单和参数" :
                    "无轮盘，" + WriteExpressionParams(w, "expressionParams", expressionParams);
            }

            IndexMenu(menu, out var order, out var names, out var idOf);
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

            var parameterSummary = WriteExpressionParams(w, "params", expressionParams);
            w.EndObject();
            return $"轮盘 {order.Count} 页，{parameterSummary}";
        }

        // 构建统计和导出共用同一套 BFS，共享子页和循环引用只算一次。
        static void IndexMenu(object menu, out List<object> order, out List<string> names,
            out Dictionary<int, int> idOf)
        {
            order = new List<object>();
            names = new List<string>();
            idOf = new Dictionary<int, int>();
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
        }

        static string WriteExpressionParams(JsonWriter w, string key, object expressionParams)
        {
            var count = 0;
            var saved = 0;
            var synced = 0;
            w.Key(key).BeginArray();
            var list = expressionParams == null
                ? null
                : ReadField(expressionParams.GetType(), expressionParams, "parameters") as Array;
            if (list != null)
            {
                foreach (var param in list)
                {
                    if (param == null) continue;
                    var paramType = param.GetType();
                    var name = StringField(paramType, param, "name");
                    if (string.IsNullOrEmpty(name)) continue;
                    var save = BoolField(paramType, param, "saved");
                    var sync = BoolField(paramType, param, "networkSynced");
                    count++;
                    if (save) saved++;
                    if (sync) synced++;
                    w.BeginObject()
                        .Key("name").Value(name)
                        .Key("type").Value(ParamTypeName(ReadField(paramType, param, "valueType")))
                        .Key("default").Value(NumberField(paramType, param, "defaultValue"))
                        .Key("saved").Value(save)
                        .Key("synced").Value(sync)
                        .EndObject();
                }
            }
            w.EndArray();
            return $"表达式参数 {count} 个（保存 {saved}，同步 {synced}）";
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

            // 子菜单与 Puppet 的主参数只在打开期间生效，轴值另写 subParameters。
            if (!string.IsNullOrEmpty(param)) w.Key("param").Value(param);
            if (!string.IsNullOrEmpty(param) || kind == "Button" || kind == "Toggle")
                w.Key("value").Value(NumberField(type, control, "value"));

            if (kind == "SubMenu")
            {
                var sub = ReadField(type, control, "subMenu");
                int id;
                if (sub != null && idOf.TryGetValue(InstanceId(sub), out id))
                    w.Key("page").Value("m" + id);
            }

            if (kind.EndsWith("Puppet") && subParams != null && subParams.Length > 0)
            {
                // 保留空轴的位置，避免未绑定 X 时将 Y 错配给 X。
                w.Key("subParams").BeginArray();
                foreach (var item in subParams) w.Value(ParameterName(item));
                w.EndArray();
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
