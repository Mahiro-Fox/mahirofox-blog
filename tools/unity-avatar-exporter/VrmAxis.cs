#if UNITY_EDITOR
using UnityEngine;

namespace AvatarAnimatorExporter
{
    /// <summary>
    /// Unity（左手系）→ glTF / three（右手系）的换算，**只在序列化处做一次**。
    /// 曲线和约束偏移共用这一套，别在两处各写一遍。
    /// </summary>
    public static class VrmAxis
    {
        public static Vector3 Position(Vector3 v) => new Vector3(-v.x, v.y, v.z);

        public static Quaternion Rotation(Quaternion q) => new Quaternion(q.x, -q.y, -q.z, q.w);
    }
}
#endif
