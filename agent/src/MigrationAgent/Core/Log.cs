using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace MigrationAgent.Core
{
    internal sealed class LogEntry
    {
        public string ts { get; set; }
        public string level { get; set; }
        public string message { get; set; }
        public string migrationId { get; set; }
    }

    /// <summary>Writes to a local rolling log file and queues entries for upload to the portal.</summary>
    internal static class Log
    {
        private static readonly object Gate = new object();
        private static readonly ConcurrentQueue<LogEntry> Outbox = new ConcurrentQueue<LogEntry>();
        public static string CurrentMigrationId { get; set; }
        public static bool ConsoleEcho { get; set; }
        private const long MaxBytes = 10 * 1024 * 1024;

        public static void Info(string m) => Write("info", m);
        public static void Warn(string m) => Write("warn", m);
        public static void Error(string m) => Write("error", m);
        public static void Error(string m, Exception e) => Write("error", $"{m}: {e.GetType().Name}: {e.Message}", e);

        /// <summary>Local-only detail (not sent to the portal).</summary>
        public static void Debug(string m) => WriteFile("debug", m, null);

        private static void Write(string level, string message, Exception e = null)
        {
            WriteFile(level, message, e);
            Outbox.Enqueue(new LogEntry { ts = DateTime.UtcNow.ToString("o"), level = level, message = message, migrationId = CurrentMigrationId });
            while (Outbox.Count > 5000 && Outbox.TryDequeue(out _)) { }
        }

        private static void WriteFile(string level, string message, Exception e)
        {
            var line = $"{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff} [{level.ToUpperInvariant()}] {message}";
            if (e != null) line += Environment.NewLine + e;
            if (ConsoleEcho) Console.WriteLine(line);
            try
            {
                lock (Gate)
                {
                    Directory.CreateDirectory(Paths.LogDir);
                    var file = Path.Combine(Paths.LogDir, "agent.log");
                    var fi = new FileInfo(file);
                    if (fi.Exists && fi.Length > MaxBytes)
                    {
                        var old = Path.Combine(Paths.LogDir, "agent.1.log");
                        if (File.Exists(old)) File.Delete(old);
                        File.Move(file, old);
                    }
                    File.AppendAllText(file, line + Environment.NewLine, Encoding.UTF8);
                }
            }
            catch { /* logging must never crash the agent */ }
        }

        public static List<LogEntry> Drain(int max)
        {
            var list = new List<LogEntry>();
            while (list.Count < max && Outbox.TryDequeue(out var e)) list.Add(e);
            return list;
        }

        public static void Requeue(IEnumerable<LogEntry> entries)
        {
            foreach (var e in entries) Outbox.Enqueue(e);
        }
    }
}
