using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using MigrationAgent.Core;
using MigrationAgent.Migration;
using Newtonsoft.Json.Linq;

namespace MigrationAgent.Ui
{
    /// <summary>
    /// Runs as the newly signed-in user right after their first sign-in. Does the things that must happen in
    /// the user's own context: bookmarks into their browsers, drive mappings, printers, OneDrive.
    /// Writes result.json back to the hand-off folder for the service to report.
    /// </summary>
    internal static class PostLogon
    {
        public static int Run(string handoffDir)
        {
            var lines = new List<string>();
            var warnings = false;
            var imported = 0;
            try
            {
                var plan = JObject.Parse(File.ReadAllText(Path.Combine(handoffDir, "plan.json")));
                var profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                Thread.Sleep(8000); // let Explorer and startup apps settle

                // ---- bookmarks
                foreach (var b in (JArray)plan["bookmarks"] ?? new JArray())
                {
                    var browser = (string)b["browser"];
                    var profileName = (string)b["profile"];
                    var file = (string)b["file"];
                    try
                    {
                        if (browser == "firefox") continue; // Firefox profiles are kept (in place) or copied whole (copy mode)
                        var root = browser == "edge" ? @"AppData\Local\Microsoft\Edge\User Data" : browser == "chrome" ? @"AppData\Local\Google\Chrome\User Data" : @"AppData\Local\BraveSoftware\Brave-Browser\User Data";
                        var exe = browser == "edge" ? "msedge" : browser == "chrome" ? "chrome" : "brave";
                        CloseBrowser(exe);
                        var dest = Path.Combine(profile, root, profileName);
                        var before = Browsers.CountChromium(Path.Combine(dest, "Bookmarks"));
                        var msg = Browsers.MergeChromium(File.ReadAllText(file), dest);
                        var after = Browsers.CountChromium(Path.Combine(dest, "Bookmarks"));
                        imported += Math.Max(0, after - before);
                        lines.Add($"{Pretty(browser)} ({profileName}): {msg}");
                    }
                    catch (Exception e) { warnings = true; lines.Add($"{Pretty(browser)} bookmarks: {e.Message}"); }
                }

                var inPlace = (bool?)plan["inPlace"] ?? true;
                if (inPlace)
                {
                    // the profile (and its drive and printer connections) was handed over as-is
                    var nd = ((JArray)plan["drives"] ?? new JArray()).Count;
                    var np = ((JArray)plan["printers"] ?? new JArray()).Count;
                    if (nd + np > 0) lines.Add($"{nd} network drive(s) and {np} printer(s) kept from the previous account");
                    plan["drives"] = new JArray();
                    plan["printers"] = new JArray();
                    plan["defaultPrinter"] = null;
                }

                // ---- mapped drives
                var existingDrives = new HashSet<string>(DriveInfo.GetDrives().Select(d => d.Name.Substring(0, 1)), StringComparer.OrdinalIgnoreCase);
                var drives = (JArray)plan["drives"] ?? new JArray();
                var mapped = 0;
                foreach (var d in drives)
                {
                    var letter = ((string)d["letter"] ?? "").Trim().TrimEnd(':');
                    var path = (string)d["remotePath"];
                    if (string.IsNullOrEmpty(letter) || string.IsNullOrEmpty(path)) continue;
                    if (existingDrives.Contains(letter)) { mapped++; continue; }
                    var r = Proc.Run(Proc.Sys("net.exe"), $"use {letter}: {Proc.Quote(path)} /persistent:yes", 60);
                    if (r.Ok) mapped++;
                    else { warnings = true; lines.Add($"Drive {letter}: could not connect to {path} (the user may need to sign in to it)"); }
                }
                if (drives.Count > 0) lines.Add($"{mapped}/{drives.Count} network drives connected");

                // ---- printers
                var printers = ((JArray)plan["printers"] ?? new JArray()).Select(p => (string)p).Where(p => !string.IsNullOrEmpty(p)).ToList();
                if (printers.Count > 0)
                {
                    var ok = 0;
                    foreach (var p in printers)
                    {
                        var r = Proc.PowerShell($"(New-Object -ComObject WScript.Network).AddWindowsPrinterConnection('{p.Replace("'", "''")}')", 180);
                        if (r.Ok) ok++; else { warnings = true; lines.Add($"Printer {p}: could not be added"); }
                    }
                    lines.Add($"{ok}/{printers.Count} printers connected");
                }
                var def = (string)plan["defaultPrinter"];
                if (!string.IsNullOrEmpty(def))
                {
                    var r = Proc.PowerShell($"(New-Object -ComObject WScript.Network).SetDefaultPrinter('{def.Replace("'", "''")}')", 60);
                    if (r.Ok) lines.Add($"Default printer: {def}");
                }

                // ---- OneDrive
                if ((bool?)plan["setupOneDrive"] == true)
                {
                    var od = new[]
                    {
                        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Microsoft\OneDrive\OneDrive.exe"),
                        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft OneDrive\OneDrive.exe"),
                    }.FirstOrDefault(File.Exists);
                    if (od != null)
                    {
                        try { Process.Start(od, "/background"); lines.Add("OneDrive started - it signs in with the work account automatically when the tenant allows it"); }
                        catch { }
                    }
                }
                lines.Insert(0, imported > 0 ? $"{imported} bookmarks imported" : "Bookmarks already in place");
            }
            catch (Exception e)
            {
                warnings = true;
                lines.Add("Sign-in helper error: " + e.Message);
            }

            var result = new { lines, warnings, bookmarksImported = imported.ToString(), finishedUtc = DateTime.UtcNow.ToString("o") };
            try { File.WriteAllText(Path.Combine(handoffDir, "result.json"), J.Serialize(result, true)); } catch { }
            return 0;
        }

        private static string Pretty(string b) => b == "edge" ? "Edge" : b == "chrome" ? "Chrome" : b == "brave" ? "Brave" : b;

        /// <summary>Bookmarks can only be written while the browser is closed. Background (startup boost) processes are closed too.</summary>
        private static void CloseBrowser(string exe)
        {
            var mySession = Process.GetCurrentProcess().SessionId;
            var procs = Process.GetProcessesByName(exe).Where(p => { try { return p.SessionId == mySession; } catch { return false; } }).ToList();
            if (procs.Count == 0) return;
            foreach (var p in procs) try { p.CloseMainWindow(); } catch { }
            Thread.Sleep(5000);
            foreach (var p in Process.GetProcessesByName(exe).Where(p => { try { return p.SessionId == mySession; } catch { return false; } }))
                try { p.Kill(); } catch { }
            Thread.Sleep(2000);
        }
    }
}
