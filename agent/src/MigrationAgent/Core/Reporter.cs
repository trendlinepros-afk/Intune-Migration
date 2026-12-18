using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace MigrationAgent.Core
{
    /// <summary>
    /// Persistent, ordered queue of reports for the portal. Migration progress is never lost if the network
    /// drops or the PC restarts - reports are delivered in order once the portal is reachable again.
    /// </summary>
    internal static class Reporter
    {
        private sealed class Item { public string Path { get; set; } public JToken Body { get; set; } }
        private static readonly object Gate = new object();
        private static string QueueFile => System.IO.Path.Combine(Paths.StateDir, "report-queue.json");
        public static PortalClient Client { get; set; }

        public static void Enqueue(string path, object body)
        {
            lock (Gate)
            {
                var q = Read();
                q.Add(new Item { Path = path, Body = JToken.FromObject(body, Newtonsoft.Json.JsonSerializer.Create(J.Settings)) });
                Write(q);
            }
            Flush();
        }

        public static void Flush()
        {
            if (Client == null) return;
            lock (Gate)
            {
                var q = Read();
                while (q.Count > 0)
                {
                    try { Client.Post(q[0].Path, q[0].Body, attempts: 1); }
                    catch (PortalException e) when (e.Status >= 400 && e.Status < 500)
                    {
                        Log.Debug($"Report {q[0].Path} rejected ({e.Status}): {e.Message} - dropping");
                    }
                    catch (Exception e)
                    {
                        Log.Debug($"Report delivery deferred: {e.Message}");
                        break;
                    }
                    q.RemoveAt(0);
                    Write(q);
                }
            }
        }

        public static int Pending { get { lock (Gate) return Read().Count; } }

        private static List<Item> Read()
        {
            try { return File.Exists(QueueFile) ? J.Deserialize<List<Item>>(File.ReadAllText(QueueFile)) ?? new List<Item>() : new List<Item>(); }
            catch { return new List<Item>(); }
        }

        private static void Write(List<Item> q) => Fs.WriteAllTextAtomic(QueueFile, J.Serialize(q));

        public static void FlushLogs()
        {
            if (Client == null) return;
            var batch = Log.Drain(200);
            if (batch.Count == 0) return;
            foreach (var g in batch.GroupBy(e => e.migrationId))
            {
                try { Client.Post("/api/agent/logs", new { migrationId = g.Key, entries = g.Select(e => new { e.ts, e.level, e.message }).ToList() }, attempts: 1); }
                catch { Log.Requeue(g); return; }
            }
        }
    }
}
