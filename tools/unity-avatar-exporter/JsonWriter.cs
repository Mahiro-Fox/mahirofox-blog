#if UNITY_EDITOR
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using UnityEngine;

namespace AvatarAnimatorExporter
{
    // =====================================================================
    // JSON 写入
    // =====================================================================

    public sealed class JsonWriter
    {
        readonly StringBuilder sb;
        public JsonWriter(int capacity = 1 << 20) { sb = new StringBuilder(capacity); }
        readonly Stack<bool> first = new Stack<bool>();
        bool afterKey;

        public JsonWriter BeginObject() { Separator(); sb.Append('{'); first.Push(true); return this; }
        public JsonWriter EndObject() { sb.Append('}'); first.Pop(); return this; }
        public JsonWriter BeginArray() { Separator(); sb.Append('['); first.Push(true); return this; }
        public JsonWriter EndArray() { sb.Append(']'); first.Pop(); return this; }

        public JsonWriter Key(string key)
        {
            Separator();
            sb.Append('"').Append(Escape(key)).Append("\":");
            afterKey = true;
            return this;
        }

        public JsonWriter Value(string v)
        {
            Separator();
            sb.Append('"').Append(Escape(v ?? string.Empty)).Append('"');
            return this;
        }

        public JsonWriter Value(float v)
        {
            Separator();
            if (float.IsNaN(v) || float.IsInfinity(v)) v = 0f;
            if (Mathf.Abs(v) < 1e-7f) v = 0f;
            sb.Append(v.ToString("0.######", CultureInfo.InvariantCulture));
            return this;
        }

        // AAO 用相邻的 float 区分状态，阈值不能按普通曲线的六位小数精度写出。
        public JsonWriter Threshold(float v)
        {
            Separator();
            if (float.IsNaN(v) || float.IsInfinity(v)) v = 0f;
            sb.Append(((double)v).ToString("R", CultureInfo.InvariantCulture));
            return this;
        }

        public JsonWriter Value(int v)
        {
            Separator();
            sb.Append(v.ToString(CultureInfo.InvariantCulture));
            return this;
        }

        public JsonWriter Value(bool v)
        {
            Separator();
            sb.Append(v ? "true" : "false");
            return this;
        }

        public JsonWriter Null()
        {
            Separator();
            sb.Append("null");
            return this;
        }

        void Separator()
        {
            if (afterKey) { afterKey = false; return; }
            if (first.Count == 0) return;
            if (!first.Peek()) sb.Append(',');
            first.Pop();
            first.Push(false);
        }

        static string Escape(string s)
        {
            var outSb = new StringBuilder(s.Length + 8);
            foreach (var c in s)
            {
                switch (c)
                {
                    case '"': outSb.Append("\\\""); break;
                    case '\\': outSb.Append("\\\\"); break;
                    case '\n': outSb.Append("\\n"); break;
                    case '\r': outSb.Append("\\r"); break;
                    case '\t': outSb.Append("\\t"); break;
                    default:
                        if (c < 0x20) outSb.Append("\\u").Append(((int)c).ToString("x4"));
                        else outSb.Append(c);
                        break;
                }
            }

            return outSb.ToString();
        }

        public override string ToString() => sb.ToString();
    }
}
#endif
