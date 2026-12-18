using System;
using System.Diagnostics;
using System.IO;
using System.Text;

namespace MigrationAgent.Core
{
    internal sealed class ProcResult
    {
        public int ExitCode { get; set; }
        public string Output { get; set; }
        public bool TimedOut { get; set; }
        public bool Ok => ExitCode == 0 && !TimedOut;
    }

    internal static class Proc
    {
        public static string System32 => Environment.GetFolderPath(Environment.SpecialFolder.System);
        public static string Sys(string exe) => Path.Combine(System32, exe);

        public static ProcResult Run(string file, string args, int timeoutSeconds = 300, bool logCommand = true)
        {
            if (logCommand) Log.Debug($"exec: {file} {args}");
            var psi = new ProcessStartInfo(file, args)
            {
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
                WorkingDirectory = System32,
            };
            var sb = new StringBuilder();
            using (var p = new Process { StartInfo = psi })
            {
                p.OutputDataReceived += (s, e) => { if (e.Data != null) lock (sb) sb.AppendLine(e.Data); };
                p.ErrorDataReceived += (s, e) => { if (e.Data != null) lock (sb) sb.AppendLine(e.Data); };
                p.Start();
                p.BeginOutputReadLine();
                p.BeginErrorReadLine();
                if (!p.WaitForExit(timeoutSeconds * 1000))
                {
                    try { p.Kill(); } catch { }
                    return new ProcResult { ExitCode = -1, Output = sb.ToString(), TimedOut = true };
                }
                p.WaitForExit();
                return new ProcResult { ExitCode = p.ExitCode, Output = sb.ToString() };
            }
        }

        /// <summary>Run a PowerShell script block (Windows PowerShell 5.1, always present on Windows 10/11).</summary>
        public static ProcResult PowerShell(string script, int timeoutSeconds = 300)
        {
            var encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes("$ProgressPreference='SilentlyContinue';$ErrorActionPreference='Stop';" + script));
            var ps = Path.Combine(System32, @"WindowsPowerShell\v1.0\powershell.exe");
            return Run(ps, $"-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand {encoded}", timeoutSeconds, logCommand: false);
        }

        public static string Quote(string s) => "\"" + s.Replace("\"", "\\\"") + "\"";
    }
}
