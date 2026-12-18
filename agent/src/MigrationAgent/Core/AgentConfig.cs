using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json;

namespace MigrationAgent.Core
{
    /// <summary>Persistent agent identity. The agent key is protected with machine-scope DPAPI.</summary>
    internal sealed class AgentConfig
    {
        public string ServerUrl { get; set; }
        public string DeviceId { get; set; }
        public string ProtectedKey { get; set; }
        public string TenantName { get; set; }

        [JsonIgnore]
        public string AgentKey
        {
            get
            {
                if (string.IsNullOrEmpty(ProtectedKey)) return null;
                var bytes = ProtectedData.Unprotect(Convert.FromBase64String(ProtectedKey), Entropy, DataProtectionScope.LocalMachine);
                return Encoding.UTF8.GetString(bytes);
            }
            set
            {
                ProtectedKey = Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(value), Entropy, DataProtectionScope.LocalMachine));
            }
        }

        private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("MigrationAgent/v1");

        public static AgentConfig Load()
        {
            if (!File.Exists(Paths.ConfigFile)) return null;
            return JsonConvert.DeserializeObject<AgentConfig>(File.ReadAllText(Paths.ConfigFile));
        }

        public void Save() => Fs.WriteAllTextAtomic(Paths.ConfigFile, JsonConvert.SerializeObject(this, Formatting.Indented));
    }

    internal sealed class EnrollInfo
    {
        [JsonProperty("serverUrl")] public string ServerUrl { get; set; }
        [JsonProperty("enrollmentToken")] public string EnrollmentToken { get; set; }
        [JsonProperty("profileId")] public string ProfileId { get; set; }

        public static EnrollInfo Load() => File.Exists(Paths.EnrollFile) ? JsonConvert.DeserializeObject<EnrollInfo>(File.ReadAllText(Paths.EnrollFile)) : null;
    }

    internal static class Fs
    {
        /// <summary>Write a file so that a crash or power loss never leaves a half-written file behind.</summary>
        public static void WriteAllTextAtomic(string path, string content)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            var tmp = path + ".tmp";
            using (var fs = new FileStream(tmp, FileMode.Create, FileAccess.Write, FileShare.None))
            using (var sw = new StreamWriter(fs, new UTF8Encoding(false)))
            {
                sw.Write(content);
                sw.Flush();
                fs.Flush(true);
            }
            // a reader (e.g. the main loop loading the journal) or antivirus can hold the file open for a moment
            for (var i = 0; ; i++)
            {
                try
                {
                    if (File.Exists(path))
                        File.Replace(tmp, path, null, true);
                    else
                        File.Move(tmp, path);
                    return;
                }
                catch (IOException) when (i < 20) { System.Threading.Thread.Sleep(100 * (i + 1)); }
                catch (UnauthorizedAccessException) when (i < 20) { System.Threading.Thread.Sleep(100 * (i + 1)); }
            }
        }

        public static string Sha256File(string path)
        {
            using (var sha = SHA256.Create())
            using (var fs = File.OpenRead(path))
            {
                var h = sha.ComputeHash(fs);
                var sb = new StringBuilder();
                foreach (var b in h) sb.Append(b.ToString("x2"));
                return sb.ToString();
            }
        }

        public static string Sha256(byte[] data)
        {
            using (var sha = SHA256.Create())
            {
                var h = sha.ComputeHash(data);
                var sb = new StringBuilder();
                foreach (var b in h) sb.Append(b.ToString("x2"));
                return sb.ToString();
            }
        }
    }
}
