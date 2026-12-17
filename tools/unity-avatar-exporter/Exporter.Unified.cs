#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using UnityEngine;

namespace AvatarAnimatorExporter
{
    public static partial class Exporter
    {
        public static string ExportUnified(ExportRequest request)
        {
            LastSummary = null;
            try
            {
                using var output = new UnifiedOutput(request);
                return RunExport(request, false, output);
            }
            catch (Exception error)
            {
                Debug.LogException(error);
                return error is TargetInvocationException ? error.GetBaseException().Message : error.Message;
            }
        }

        // 三个文件同卷暂存。先发布 VRM 和报告，最后发布 Bundle；任何替换失败都逆序撤销。
        sealed partial class UnifiedOutput : IDisposable
        {
            readonly string directory;
            readonly string stage;
            readonly string[] files;
            bool keepBackups;
            public string Vrm => files[0];
            string Report => files[1];
            public string Bundle => files[2];

            public UnifiedOutput(ExportRequest request)
            {
                var name = Path.GetFileNameWithoutExtension(request.prefabPath);
                var path = Path.GetFullPath(request.outputPath);
                if (string.IsNullOrEmpty(name) || Path.GetFileName(path) != name + ".bundle.json")
                    throw new InvalidOperationException("统一导出的 Bundle 文件名必须与头像 prefab 同名");
                directory = Path.GetDirectoryName(path);
                stage = Path.Combine(directory, ".avatar-export-" + Guid.NewGuid().ToString("N"));
                files = new[] { Path.Combine(stage, name + ".vrm"), Path.Combine(stage, name + ".diagnostics.json"),
                    Path.Combine(stage, name + ".bundle.json") };
                Directory.CreateDirectory(stage);
            }

            string Destination(string file) => Path.Combine(directory, Path.GetFileName(file));

            public void Publish()
            {
                foreach (var file in files)
                {
                    if (!File.Exists(file) || new FileInfo(file).Length == 0)
                        throw new InvalidOperationException("统一导出缺少文件：" + file);
                    if (Directory.Exists(Destination(file)))
                        throw new IOException("输出目标已是目录：" + Destination(file));
                }
                var published = new Stack<string>();
                try
                {
                    foreach (var file in files)
                    {
                        var target = Destination(file);
                        if (File.Exists(target))
                        {
                            try { File.Replace(file, target, file + ".bak"); }
                            catch
                            {
                                // 文件系统可能已挪走旧目标，但未完成新文件的改名。
                                if (File.Exists(file + ".bak")) published.Push(file);
                                throw;
                            }
                        }
                        else File.Move(file, target);
                        published.Push(file);
                    }
                }
                catch (Exception failure)
                {
                    var errors = new List<Exception> { failure };
                    while (published.Count > 0)
                    {
                        var file = published.Pop();
                        var target = Destination(file);
                        try
                        {
                            if (!File.Exists(file + ".bak")) File.Move(target, file);
                            else if (File.Exists(target)) File.Replace(file + ".bak", target, null);
                            else File.Move(file + ".bak", target);
                        }
                        catch (Exception error) { errors.Add(error); }
                    }
                    if (errors.Count == 1) throw;
                    keepBackups = true;
                    throw new AggregateException("部分文件回滚失败，已保留恢复目录：" + stage, errors);
                }
            }

            public void Dispose()
            {
                if (keepBackups) return;
                try
                {
                    foreach (var file in files)
                    {
                        File.Delete(file);
                        File.Delete(file + ".bak");
                    }
                    Directory.Delete(stage);
                }
                catch (Exception e) { Debug.LogWarning("临时导出目录未完全清理：" + stage + "，" + e.Message); }
            }
        }
    }
}
#endif
