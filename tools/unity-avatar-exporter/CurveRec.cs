#if UNITY_EDITOR
using System.Collections.Generic;
using UnityEngine;

namespace AvatarAnimatorExporter
{
    // 同一条通道的多个分量（x/y/z/w），合并成一条曲线记录
    public sealed class CurveGroup
    {
        readonly string path;
        readonly string channel;
        readonly string target;
        readonly Dictionary<string, AnimationCurve> components = new Dictionary<string, AnimationCurve>();

        public CurveGroup(string path, string channel, string target)
        {
            this.path = path;
            this.channel = channel;
            this.target = target;
        }

        public void Add(string component, AnimationCurve curve)
        {
            components[component ?? string.Empty] = curve;
        }

        public CurveRec Build()
        {
            // 材质标量属性（如 _Cutoff）没有 .r 后缀，按一个分量处理
            var scalarChannel = channel == "mat" && components.ContainsKey(string.Empty);
            var order = scalarChannel ? new List<string> { string.Empty } : ChannelOrder(channel);

            var curves = new List<AnimationCurve>();
            foreach (var c in order)
            {
                if (components.TryGetValue(c, out var curve) && curve.length > 0) curves.Add(curve);
                else curves.Add(Constant(c == "w" ? 1f : 0f));
            }

            var times = UnionTimes(curves);
            if (times.Length == 0) return null;

            return CurveRec.Vector(path, channel, target, order.Count, curves, times);
        }

        static AnimationCurve Constant(float value)
        {
            var c = new AnimationCurve();
            c.AddKey(0f, value);
            c.AddKey(1f, value);
            return c;
        }

        static List<string> ChannelOrder(string channel)
        {
            switch (channel)
            {
                case "rot": return new List<string> { "x", "y", "z", "w" };
                case "pos":
                case "scale":
                case "euler": return new List<string> { "x", "y", "z" };
                case "mat": return new List<string> { "r", "g", "b", "a" };
                default: return new List<string> { string.Empty };
            }
        }

        static float[] UnionTimes(List<AnimationCurve> curves)
        {
            var all = new List<float>();
            foreach (var curve in curves)
                foreach (var k in curve.keys) all.Add(k.time);
            all.Sort();

            var result = new List<float>();
            foreach (var t in all)
                if (result.Count == 0 || t - result[result.Count - 1] > 1e-4f)
                    result.Add(t);
            return result.ToArray();
        }
    }

    // =====================================================================
    // 曲线记录
    // =====================================================================

    public sealed class CurveRec
    {
        public string path;
        public string channel;
        public string target;
        public string mode;
        public float[] times;
        public float[] values;
        public float[] inTangents;
        public float[] outTangents;

        public static CurveRec Scalar(string path, string channel, AnimationCurve curve, bool step,
            string target = null, float scale = 1f)
        {
            var keys = curve.keys;
            var allSame = true;
            for (var i = 1; i < keys.Length; i++)
                if (Mathf.Abs(keys[i].value - keys[0].value) > 1e-6f) { allSame = false; break; }

            var times = new List<float>();
            var values = new List<float>();

            if (allSame)
            {
                times.Add(keys[0].time);
                values.Add(keys[0].value * scale);
            }
            else
            {
                foreach (var k in keys)
                {
                    times.Add(k.time);
                    values.Add(k.value * scale);
                }
            }

            return Raw(path, channel, target, step ? "step" : "linear",
                times.ToArray(), values.ToArray(), 1);
        }

        public static CurveRec Vector(string path, string channel, string target, int arity,
            List<AnimationCurve> curves, float[] times)
        {
            var values = new float[times.Length * arity];
            var inT = new float[times.Length * arity];
            var outT = new float[times.Length * arity];
            var cubic = false;

            for (var i = 0; i < times.Length; i++)
            {
                for (var c = 0; c < arity; c++)
                {
                    var curve = curves[c];
                    var idx = i * arity + c;
                    values[idx] = curve.Evaluate(times[i]);

                    var slope = SlopeAt(curve, times[i]);
                    inT[idx] = slope;
                    outT[idx] = slope;

                    // 只有位置/缩放走 Hermite；旋转用 nlerp 更稳，避免稀疏关键帧下的过冲
                    if ((channel == "pos" || channel == "scale") && Mathf.Abs(slope) > 1e-4f)
                        cubic = true;
                }
            }

            if (channel == "euler")
            {
                var rot = new float[times.Length * 4];
                for (var i = 0; i < times.Length; i++)
                {
                    var q = Quaternion.Euler(values[i * 3], values[i * 3 + 1], values[i * 3 + 2]);
                    rot[i * 4] = q.x;
                    rot[i * 4 + 1] = q.y;
                    rot[i * 4 + 2] = q.z;
                    rot[i * 4 + 3] = q.w;
                }

                return Raw(path, "rot", null, "linear", times, rot, 4);
            }

            if (channel == "rot")
            {
                for (var i = 0; i < times.Length; i++) Normalize(values, i * 4);
                return Raw(path, "rot", null, "linear", times, values, 4);
            }

            return Raw(path, channel, target, cubic ? "cubic" : "linear", times, values, arity,
                cubic ? inT : null, cubic ? outT : null);
        }

        static void Normalize(float[] values, int offset)
        {
            var x = values[offset];
            var y = values[offset + 1];
            var z = values[offset + 2];
            var w = values[offset + 3];
            var len = Mathf.Sqrt(x * x + y * y + z * z + w * w);
            if (len < 1e-6f)
            {
                values[offset] = 0;
                values[offset + 1] = 0;
                values[offset + 2] = 0;
                values[offset + 3] = 1;
                return;
            }

            values[offset] = x / len;
            values[offset + 1] = y / len;
            values[offset + 2] = z / len;
            values[offset + 3] = w / len;
        }

        static float SlopeAt(AnimationCurve curve, float time)
        {
            var keys = curve.keys;
            for (var i = 0; i < keys.Length; i++)
                if (Mathf.Abs(keys[i].time - time) < 1e-4f)
                    return (keys[i].inTangent + keys[i].outTangent) * 0.5f;

            const float d = 1e-3f;
            return (curve.Evaluate(time + d) - curve.Evaluate(time - d)) / (2 * d);
        }

        public static CurveRec Raw(string path, string channel, string target, string mode,
            float[] times, float[] values, int arity,
            float[] inT = null, float[] outT = null)
        {
            return new CurveRec
            {
                path = path ?? string.Empty,
                channel = channel,
                target = target,
                mode = mode,
                times = times,
                values = values,
                inTangents = inT,
                outTangents = outT,
            };
        }

        /// <summary>
        /// Unity（左手系）→ glTF / three（右手系）的坐标换算，**在序列化这一处统一做**：
        /// 位移 (x, y, z) → (−x, y, z)，旋转 (x, y, z, w) → (x, −y, −z, w)，缩放不动。
        /// 依据：koharu.vrm 里每个骨骼节点与 Unity 同名骨骼实测都满足这两条
        /// （`UpperArm.L` 位移 x 符号相反、`Shoulder.L` 旋转 y/z 符号相反，见 docs §6.6）。
        /// 漏掉的后果是「腿和躯干看着对、手臂折进胸口、翅膀朝上、手指畸形」——
        /// 因为腿和脊柱的旋转基本只绕 X 轴，取反 y/z 不变；手臂是绕 Z 的，符号一错就反向。
        /// </summary>
        static float VrmSign(string channel, int component)
        {
            if (channel == "rot") return component == 0 || component == 3 ? 1f : -1f;
            if (channel == "pos") return component == 0 ? -1f : 1f;
            return 1f;
        }

        static int ChannelStride(string channel)
        {
            if (channel == "rot") return 4;
            if (channel == "pos" || channel == "scale") return 3;
            return 0;
        }

        public void Write(JsonWriter w)
        {
            var stride = ChannelStride(channel);
            w.BeginObject().Key("path").Value(path).Key("ch").Value(channel);
            if (!string.IsNullOrEmpty(target)) w.Key("target").Value(target);
            w.Key("mode").Value(mode).Key("t").BeginArray();
            foreach (var t in times) w.Value(t);
            w.EndArray().Key("v").BeginArray();
            if (stride > 0)
            {
                for (var i = 0; i < values.Length; i++)
                    w.Value(values[i] * VrmSign(channel, i % stride));
            }
            else
            {
                foreach (var v in values) w.Value(v);
            }
            w.EndArray();

            if (inTangents != null)
            {
                w.Key("i").BeginArray();
                foreach (var v in inTangents) w.Value(v);
                w.EndArray().Key("o").BeginArray();
                foreach (var v in outTangents) w.Value(v);
                w.EndArray();
            }

            w.EndObject();
        }
    }
}
#endif
