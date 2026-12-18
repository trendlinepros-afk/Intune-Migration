using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using MigrationAgent.Core;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace MigrationAgent.Migration
{
    internal sealed class BrowserProfile
    {
        public string BrowserKey { get; set; }     // edge | chrome | brave | firefox
        public string BrowserName { get; set; }
        public string ProfileName { get; set; }    // folder name, e.g. Default / Profile 1 / abcd.default-release
        public string Dir { get; set; }
        public int BookmarkCount { get; set; }
        public bool IsChromium => BrowserKey != "firefox";
    }

    /// <summary>Finds browser profiles, exports bookmarks to safety files, and merges them back in after migration.</summary>
    internal static class Browsers
    {
        public const string ImportFolderName = "Imported from previous account";

        private static readonly (string key, string name, string rel)[] Chromium =
        {
            ("edge", "Microsoft Edge", @"AppData\Local\Microsoft\Edge\User Data"),
            ("chrome", "Google Chrome", @"AppData\Local\Google\Chrome\User Data"),
            ("brave", "Brave", @"AppData\Local\BraveSoftware\Brave-Browser\User Data"),
        };

        public static List<BrowserProfile> Discover(string userProfileDir)
        {
            var list = new List<BrowserProfile>();
            foreach (var (key, name, rel) in Chromium)
            {
                var root = Path.Combine(userProfileDir, rel);
                if (!Directory.Exists(root)) continue;
                foreach (var dir in SafeDirs(root))
                {
                    var dn = Path.GetFileName(dir);
                    if (!(dn == "Default" || dn.StartsWith("Profile ", StringComparison.Ordinal))) continue;
                    var bm = Path.Combine(dir, "Bookmarks");
                    list.Add(new BrowserProfile { BrowserKey = key, BrowserName = name, ProfileName = dn, Dir = dir, BookmarkCount = File.Exists(bm) ? CountChromium(bm) : 0 });
                }
            }
            var ff = Path.Combine(userProfileDir, @"AppData\Roaming\Mozilla\Firefox\Profiles");
            if (Directory.Exists(ff))
                foreach (var dir in SafeDirs(ff))
                    if (File.Exists(Path.Combine(dir, "places.sqlite")))
                        list.Add(new BrowserProfile { BrowserKey = "firefox", BrowserName = "Mozilla Firefox", ProfileName = Path.GetFileName(dir), Dir = dir, BookmarkCount = -1 });
            return list;
        }

        private static IEnumerable<string> SafeDirs(string root)
        {
            try { return Directory.GetDirectories(root); } catch { return new string[0]; }
        }

        public static int CountChromium(string bookmarksFile)
        {
            try { return Urls(JObject.Parse(ReadShared(bookmarksFile))).Count; }
            catch { return 0; }
        }

        /// <summary>Read a file even if the browser has it open.</summary>
        public static string ReadShared(string path)
        {
            using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var sr = new StreamReader(fs, Encoding.UTF8)) return sr.ReadToEnd();
        }

        public static List<string> Urls(JObject doc)
        {
            var urls = new List<string>();
            void Walk(JToken n)
            {
                if (n == null) return;
                if ((string)n["type"] == "url") urls.Add((string)n["url"]);
                foreach (var c in n["children"] ?? new JArray()) Walk(c);
            }
            foreach (var r in (doc["roots"] as JObject)?.Properties() ?? Enumerable.Empty<JProperty>())
                if (r.Value is JObject) Walk(r.Value);
            return urls;
        }

        /// <summary>Copy every browser's bookmark data into the safety backup. Returns a summary for the portal.</summary>
        public static List<object> Export(string userProfileDir, string destRoot, BrowserSet opts)
        {
            var summary = new List<object>();
            foreach (var bp in Discover(userProfileDir))
            {
                var o = opts.For(bp.BrowserKey);
                if (!o.Enabled) continue;
                var dest = Path.Combine(destRoot, bp.BrowserKey, Sanitize(bp.ProfileName));
                Directory.CreateDirectory(dest);
                try
                {
                    if (bp.IsChromium)
                    {
                        var bm = Path.Combine(bp.Dir, "Bookmarks");
                        if (File.Exists(bm))
                        {
                            var json = ReadShared(bm);
                            File.WriteAllText(Path.Combine(dest, "Bookmarks.json"), json, new UTF8Encoding(false));
                            if (opts.ExportBookmarksHtml)
                                File.WriteAllText(Path.Combine(dest, $"{bp.BrowserKey}-{Sanitize(bp.ProfileName)}-bookmarks.html"), ToNetscapeHtml(JObject.Parse(json)), new UTF8Encoding(false));
                        }
                        // small, useful extras (preferences hold the homepage / startup pages)
                        foreach (var f in new[] { "Preferences", "Secure Preferences" })
                            CopyShared(Path.Combine(bp.Dir, f), Path.Combine(dest, f));
                    }
                    else
                    {
                        foreach (var f in new[] { "places.sqlite", "places.sqlite-wal", "favicons.sqlite", "prefs.js" })
                            CopyShared(Path.Combine(bp.Dir, f), Path.Combine(dest, f));
                        var bb = Path.Combine(bp.Dir, "bookmarkbackups");
                        if (Directory.Exists(bb))
                        {
                            Directory.CreateDirectory(Path.Combine(dest, "bookmarkbackups"));
                            foreach (var f in Directory.GetFiles(bb)) CopyShared(f, Path.Combine(dest, "bookmarkbackups", Path.GetFileName(f)));
                        }
                    }
                    File.WriteAllText(Path.Combine(dest, "source.txt"), bp.Dir);
                    summary.Add(new { browser = bp.BrowserName, profile = bp.ProfileName, bookmarks = bp.BookmarkCount, exported = true });
                }
                catch (Exception e)
                {
                    Log.Warn($"Could not export {bp.BrowserName} ({bp.ProfileName}): {e.Message}");
                    summary.Add(new { browser = bp.BrowserName, profile = bp.ProfileName, bookmarks = bp.BookmarkCount, exported = false, error = e.Message });
                }
            }
            return summary;
        }

        private static void CopyShared(string src, string dst)
        {
            if (!File.Exists(src)) return;
            using (var i = new FileStream(src, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var o = File.Create(dst)) i.CopyTo(o);
        }

        private static string Sanitize(string s) => string.Concat(s.Select(c => Path.GetInvalidFileNameChars().Contains(c) ? '_' : c));

        // ---------------- Netscape bookmark HTML (importable by every browser) ----------------
        public static string ToNetscapeHtml(JObject doc)
        {
            var sb = new StringBuilder();
            sb.AppendLine("<!DOCTYPE NETSCAPE-Bookmark-file-1>");
            sb.AppendLine("<META HTTP-EQUIV=\"Content-Type\" CONTENT=\"text/html; charset=UTF-8\">");
            sb.AppendLine("<TITLE>Bookmarks</TITLE>");
            sb.AppendLine("<H1>Bookmarks</H1>");
            sb.AppendLine("<DL><p>");
            var roots = doc["roots"] as JObject;
            if (roots != null)
            {
                var titles = new Dictionary<string, string> { { "bookmark_bar", "Favorites bar" }, { "other", "Other bookmarks" }, { "synced", "Mobile bookmarks" } };
                foreach (var r in roots.Properties())
                {
                    if (!(r.Value is JObject node) || !(node["children"] is JArray ch) || ch.Count == 0) continue;
                    var title = titles.TryGetValue(r.Name, out var t) ? t : (string)node["name"] ?? r.Name;
                    sb.AppendLine($"    <DT><H3{(r.Name == "bookmark_bar" ? " PERSONAL_TOOLBAR_FOLDER=\"true\"" : "")}>{WebUtility.HtmlEncode(title)}</H3>");
                    sb.AppendLine("    <DL><p>");
                    foreach (var c in ch) WriteNode(sb, c, 2);
                    sb.AppendLine("    </DL><p>");
                }
            }
            sb.AppendLine("</DL><p>");
            return sb.ToString();
        }

        private static void WriteNode(StringBuilder sb, JToken n, int depth)
        {
            var pad = new string(' ', depth * 4);
            var name = WebUtility.HtmlEncode((string)n["name"] ?? "");
            if ((string)n["type"] == "url")
            {
                sb.AppendLine($"{pad}<DT><A HREF=\"{WebUtility.HtmlEncode((string)n["url"] ?? "")}\" ADD_DATE=\"{ChromeTimeToUnix((string)n["date_added"])}\">{name}</A>");
            }
            else
            {
                sb.AppendLine($"{pad}<DT><H3 ADD_DATE=\"{ChromeTimeToUnix((string)n["date_added"])}\">{name}</H3>");
                sb.AppendLine($"{pad}<DL><p>");
                foreach (var c in n["children"] ?? new JArray()) WriteNode(sb, c, depth + 1);
                sb.AppendLine($"{pad}</DL><p>");
            }
        }

        private static long ChromeTimeToUnix(string v)
        {
            // Chromium: microseconds since 1601-01-01
            if (!long.TryParse(v, out var us) || us <= 0) return 0;
            return Math.Max(0, us / 1000000 - 11644473600L);
        }

        // ---------------- Merge into a (possibly new) profile ----------------
        /// <summary>
        /// Adds the bookmarks from <paramref name="sourceJson"/> into the Chromium profile folder <paramref name="destDir"/>.
        /// Nothing already in the destination is changed or removed. Returns a description of what happened.
        /// </summary>
        public static string MergeChromium(string sourceJson, string destDir)
        {
            var src = JObject.Parse(sourceJson);
            var srcUrls = Urls(src);
            if (srcUrls.Count == 0) return "no bookmarks to import";
            Directory.CreateDirectory(destDir);
            var destFile = Path.Combine(destDir, "Bookmarks");

            if (!File.Exists(destFile))
            {
                src.Remove("checksum");
                WriteBookmarks(destFile, src);
                return $"restored {srcUrls.Count} bookmarks";
            }

            var dest = JObject.Parse(ReadShared(destFile));
            var have = new HashSet<string>(Urls(dest), StringComparer.Ordinal);
            var missing = srcUrls.Count(u => !have.Contains(u));
            if (missing == 0) return $"all {srcUrls.Count} bookmarks already present";
            if (ContainsImportFolder(dest)) return "previously imported";

            var nextId = MaxId(dest) + 1;
            var folder = new JObject
            {
                ["type"] = "folder",
                ["name"] = ImportFolderName,
                ["id"] = (nextId++).ToString(),
                ["guid"] = Guid.NewGuid().ToString(),
                ["date_added"] = ((DateTime.UtcNow - new DateTime(1601, 1, 1)).Ticks / 10).ToString(),
                ["date_modified"] = "0",
                ["children"] = new JArray(),
            };
            var roots = (JObject)src["roots"];
            var titles = new Dictionary<string, string> { { "bookmark_bar", "Favorites bar" }, { "other", "Other favorites" }, { "synced", "Mobile" } };
            foreach (var r in roots.Properties())
            {
                if (!(r.Value is JObject node) || !(node["children"] is JArray ch) || ch.Count == 0) continue;
                var sub = new JObject
                {
                    ["type"] = "folder",
                    ["name"] = titles.TryGetValue(r.Name, out var t) ? t : r.Name,
                    ["id"] = (nextId++).ToString(),
                    ["guid"] = Guid.NewGuid().ToString(),
                    ["date_added"] = folder["date_added"],
                    ["date_modified"] = "0",
                    ["children"] = new JArray(),
                };
                foreach (var c in ch) ((JArray)sub["children"]).Add(Renumber(c.DeepClone(), ref nextId));
                ((JArray)folder["children"]).Add(sub);
            }
            var other = dest["roots"]?["other"] as JObject;
            if (other == null) throw new Exception("Destination bookmarks file has no 'other' folder");
            if (!(other["children"] is JArray oc)) { oc = new JArray(); other["children"] = oc; }
            oc.Add(folder);
            dest.Remove("checksum");
            File.Copy(destFile, destFile + ".before-import", true);
            WriteBookmarks(destFile, dest);
            return $"added {missing} missing bookmarks into the '{ImportFolderName}' folder";
        }

        private static bool ContainsImportFolder(JObject doc)
        {
            var other = doc["roots"]?["other"]?["children"] as JArray;
            return other != null && other.Any(c => (string)c["type"] == "folder" && (string)c["name"] == ImportFolderName);
        }

        private static JToken Renumber(JToken n, ref long nextId)
        {
            n["id"] = (nextId++).ToString();
            n["guid"] = Guid.NewGuid().ToString();
            if (n["children"] is JArray ch)
                foreach (var c in ch) Renumber(c, ref nextId);
            return n;
        }

        private static long MaxId(JObject doc)
        {
            long max = 0;
            void Walk(JToken n)
            {
                if (n == null) return;
                if (long.TryParse((string)n["id"], out var id) && id > max) max = id;
                foreach (var c in n["children"] ?? new JArray()) Walk(c);
            }
            foreach (var r in (doc["roots"] as JObject)?.Properties() ?? Enumerable.Empty<JProperty>()) if (r.Value is JObject) Walk(r.Value);
            return max;
        }

        private static void WriteBookmarks(string path, JObject doc)
        {
            var tmp = path + ".tmp";
            File.WriteAllText(tmp, doc.ToString(Formatting.Indented), new UTF8Encoding(false));
            if (File.Exists(path)) File.Replace(tmp, path, null, true); else File.Move(tmp, path);
        }
    }
}
