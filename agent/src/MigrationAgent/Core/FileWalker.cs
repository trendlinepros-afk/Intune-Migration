using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;

namespace MigrationAgent.Core
{
    internal sealed class WalkResult
    {
        public long Files { get; set; }
        public long Bytes { get; set; }
        public long Dirs { get; set; }
        public long Unreadable { get; set; }
        public long Encrypted { get; set; }
        public long CloudOnly { get; set; }
        public List<string> EncryptedSamples { get; set; } = new List<string>();
        public bool Complete { get; set; } = true;
    }

    /// <summary>
    /// Walks a folder tree without following junctions/symlinks (profiles contain legacy junctions such as
    /// "Application Data" that point back into themselves). Never opens file contents, so OneDrive
    /// cloud-only files are not downloaded.
    /// </summary>
    internal static class FileWalker
    {
        private const FileAttributes RecallOnDataAccess = (FileAttributes)0x00400000;
        private const FileAttributes RecallOnOpen = (FileAttributes)0x00040000;

        public static readonly string[] SkipDirNames =
        {
            "Temp", "INetCache", "Temporary Internet Files", "CrashDumps", "WER",
        };

        public static WalkResult Measure(string root, TimeSpan budget, bool detectEncrypted = false, Func<string, bool> skipDir = null)
        {
            var r = new WalkResult();
            if (!Directory.Exists(root)) return r;
            var sw = Stopwatch.StartNew();
            var stack = new Stack<DirectoryInfo>();
            stack.Push(new DirectoryInfo(root));
            while (stack.Count > 0)
            {
                if (sw.Elapsed > budget) { r.Complete = false; break; }
                var dir = stack.Pop();
                IEnumerable<FileSystemInfo> entries;
                try { entries = dir.EnumerateFileSystemInfos().ToList(); }
                catch { r.Unreadable++; continue; }
                foreach (var e in entries)
                {
                    FileAttributes a;
                    try { a = e.Attributes; } catch { r.Unreadable++; continue; }
                    if ((a & FileAttributes.ReparsePoint) != 0 && (a & FileAttributes.Directory) != 0) continue; // junction / symlink dir
                    if ((a & FileAttributes.Directory) != 0)
                    {
                        if (skipDir != null && skipDir(e.FullName)) continue;
                        r.Dirs++;
                        stack.Push((DirectoryInfo)e);
                        continue;
                    }
                    r.Files++;
                    if ((a & (RecallOnDataAccess | RecallOnOpen | FileAttributes.Offline)) != 0) r.CloudOnly++;
                    else { try { r.Bytes += ((FileInfo)e).Length; } catch { } }
                    if (detectEncrypted && (a & FileAttributes.Encrypted) != 0)
                    {
                        r.Encrypted++;
                        if (r.EncryptedSamples.Count < 20) r.EncryptedSamples.Add(e.FullName);
                    }
                }
            }
            return r;
        }

        /// <summary>Per-folder file counts used to prove nothing went missing.</summary>
        public static Dictionary<string, WalkResult> Manifest(IEnumerable<string> folders, TimeSpan budgetEach)
        {
            var d = new Dictionary<string, WalkResult>(StringComparer.OrdinalIgnoreCase);
            foreach (var f in folders.Distinct(StringComparer.OrdinalIgnoreCase))
                if (Directory.Exists(f)) d[f] = Measure(f, budgetEach);
            return d;
        }

        public static bool IsCacheDir(string fullPath)
        {
            var name = Path.GetFileName(fullPath);
            return SkipDirNames.Any(s => s.Equals(name, StringComparison.OrdinalIgnoreCase));
        }
    }
}
