using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Threading;
using Newtonsoft.Json.Linq;

namespace MigrationAgent.Core
{
    internal sealed class PortalException : Exception
    {
        public int Status { get; }
        public PortalException(int status, string message) : base(message) { Status = status; }
    }

    /// <summary>HTTPS client for the portal. Every call retries transient failures; nothing in a migration depends on the portal being reachable.</summary>
    internal sealed class PortalClient
    {
        private readonly HttpClient _http;
        public string BaseUrl { get; }
        private readonly string _auth;

        static PortalClient()
        {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12 | (SecurityProtocolType)12288 /* Tls13 where available */;
        }

        public PortalClient(string baseUrl, string deviceId = null, string agentKey = null)
        {
            BaseUrl = baseUrl.TrimEnd('/');
            _http = new HttpClient { Timeout = TimeSpan.FromSeconds(100) };
            _http.DefaultRequestHeaders.UserAgent.ParseAdd($"MigrationAgent/{Paths.Version}");
            if (deviceId != null) _auth = $"Agent {deviceId}:{agentKey}";
        }

        private HttpRequestMessage Req(HttpMethod m, string path, object body = null)
        {
            var r = new HttpRequestMessage(m, BaseUrl + path);
            if (_auth != null) r.Headers.TryAddWithoutValidation("Authorization", _auth);
            if (body != null) r.Content = new StringContent(J.Serialize(body), Encoding.UTF8, "application/json");
            return r;
        }

        public JToken Post(string path, object body, int attempts = 3) => Send(HttpMethod.Post, path, body ?? new { }, attempts);
        public JToken Get(string path, int attempts = 3) => Send(HttpMethod.Get, path, null, attempts);

        private JToken Send(HttpMethod method, string path, object body, int attempts)
        {
            Exception last = null;
            for (var i = 0; i < attempts; i++)
            {
                try
                {
                    using (var res = _http.SendAsync(Req(method, path, body)).GetAwaiter().GetResult())
                    {
                        var text = res.Content.ReadAsStringAsync().GetAwaiter().GetResult();
                        if (res.IsSuccessStatusCode) return string.IsNullOrWhiteSpace(text) ? null : JToken.Parse(text);
                        var msg = text;
                        try { msg = (string)JObject.Parse(text)["error"] ?? text; } catch { }
                        var code = (int)res.StatusCode;
                        if (code >= 400 && code < 500 && code != 408 && code != 429) throw new PortalException(code, msg);
                        last = new PortalException(code, msg);
                    }
                }
                catch (PortalException e) when (e.Status >= 400 && e.Status < 500 && e.Status != 408 && e.Status != 429) { throw; }
                catch (Exception e) { last = e; }
                if (i < attempts - 1) Thread.Sleep(TimeSpan.FromSeconds(Math.Min(30, 2 * Math.Pow(2, i))));
            }
            throw last ?? new Exception("Request failed");
        }

        /// <summary>Download to a file and verify its SHA-256. The file is deleted if verification fails.</summary>
        public void Download(string path, string dest, string expectedSha256, int attempts = 4)
        {
            Exception last = null;
            for (var i = 0; i < attempts; i++)
            {
                try
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(dest));
                    var tmp = dest + ".part";
                    using (var res = _http.SendAsync(Req(HttpMethod.Get, path), HttpCompletionOption.ResponseHeadersRead).GetAwaiter().GetResult())
                    {
                        if (!res.IsSuccessStatusCode) throw new PortalException((int)res.StatusCode, $"Download failed ({(int)res.StatusCode})");
                        using (var s = res.Content.ReadAsStreamAsync().GetAwaiter().GetResult())
                        using (var f = File.Create(tmp)) s.CopyTo(f);
                    }
                    var actual = Fs.Sha256File(tmp);
                    if (!string.Equals(actual, expectedSha256, StringComparison.OrdinalIgnoreCase))
                    {
                        File.Delete(tmp);
                        throw new Exception($"Downloaded file failed integrity check (expected {expectedSha256}, got {actual})");
                    }
                    if (File.Exists(dest)) File.Delete(dest);
                    File.Move(tmp, dest);
                    return;
                }
                catch (Exception e) { last = e; Thread.Sleep(TimeSpan.FromSeconds(5 * (i + 1))); }
            }
            throw last;
        }
    }
}
