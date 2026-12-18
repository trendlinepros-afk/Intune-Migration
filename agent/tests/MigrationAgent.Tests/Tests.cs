using System;
using System.IO;
using System.Linq;
using MigrationAgent.Core;
using MigrationAgent.Migration;
using Newtonsoft.Json.Linq;
using Xunit;

public class SidTests
{
    [Fact]
    public void EntraSid_uses_little_endian_guid_bytes()
    {
        // GUID bytes 01..10 (ToByteArray order) -> four little-endian uint32 values
        var g = new Guid(Enumerable.Range(1, 16).Select(i => (byte)i).ToArray());
        Assert.Equal("04030201-0605-0807-090a-0b0c0d0e0f10", g.ToString());
        Assert.Equal("S-1-12-1-67305985-134678021-202050057-269422093", Sids.EntraSidFromObjectId(g.ToString()));
    }

    [Fact]
    public void EntraSid_is_deterministic_and_well_formed()
    {
        var sid = Sids.EntraSidFromObjectId("3b9c7a2e-5d41-4c8a-9e3f-1a2b3c4d5e6f");
        Assert.StartsWith("S-1-12-1-", sid);
        Assert.Equal(8, sid.Split('-').Length);
        Assert.Equal(sid, Sids.EntraSidFromObjectId("3B9C7A2E-5D41-4C8A-9E3F-1A2B3C4D5E6F"));
    }

    [Fact]
    public void EntraSid_matches_server_implementation()
    {
        // Same vector is asserted in server/test/sid.test.ts
        Assert.Equal("S-1-12-1-1000110638-1284136257-1029652382-1868451132", Sids.EntraSidFromObjectId("3b9c7a2e-5d41-4c8a-9e3f-5f3d3c4d5e6f"));
    }
}

public class BookmarkTests
{
    private static string Sample(params (string name, string url)[] items)
    {
        var children = new JArray(items.Select((x, i) => new JObject { ["type"] = "url", ["name"] = x.name, ["url"] = x.url, ["id"] = (10 + i).ToString(), ["date_added"] = "13300000000000000" }));
        return new JObject
        {
            ["checksum"] = "abc",
            ["roots"] = new JObject
            {
                ["bookmark_bar"] = new JObject { ["type"] = "folder", ["name"] = "Bookmarks bar", ["id"] = "1", ["children"] = children },
                ["other"] = new JObject { ["type"] = "folder", ["name"] = "Other", ["id"] = "2", ["children"] = new JArray() },
                ["synced"] = new JObject { ["type"] = "folder", ["name"] = "Mobile", ["id"] = "3", ["children"] = new JArray() },
            },
            ["version"] = 1,
        }.ToString();
    }

    private static string TempDir() { var d = Path.Combine(Path.GetTempPath(), "bm-" + Guid.NewGuid().ToString("N")); Directory.CreateDirectory(d); return d; }

    [Fact]
    public void Restores_into_empty_profile()
    {
        var dir = TempDir();
        var msg = Browsers.MergeChromium(Sample(("A", "https://a.example"), ("B", "https://b.example")), dir);
        Assert.Contains("restored 2", msg);
        var doc = JObject.Parse(File.ReadAllText(Path.Combine(dir, "Bookmarks")));
        Assert.Null(doc["checksum"]);
        Assert.Equal(2, Browsers.Urls(doc).Count);
    }

    [Fact]
    public void Merge_never_removes_existing_and_adds_missing_in_folder()
    {
        var dir = TempDir();
        File.WriteAllText(Path.Combine(dir, "Bookmarks"), Sample(("Work", "https://work.example")));
        var msg = Browsers.MergeChromium(Sample(("A", "https://a.example"), ("Work", "https://work.example")), dir);
        Assert.Contains("added 1 missing", msg);
        var doc = JObject.Parse(File.ReadAllText(Path.Combine(dir, "Bookmarks")));
        var urls = Browsers.Urls(doc);
        Assert.Contains("https://work.example", urls);
        Assert.Contains("https://a.example", urls);
        var folder = doc["roots"]["other"]["children"].First(c => (string)c["name"] == Browsers.ImportFolderName);
        Assert.NotNull(folder);
        // ids are unique
        var ids = doc.Descendants().OfType<JProperty>().Where(p => p.Name == "id").Select(p => (string)p.Value).ToList();
        Assert.Equal(ids.Count, ids.Distinct().Count());
        Assert.True(File.Exists(Path.Combine(dir, "Bookmarks.before-import")));
    }

    [Fact]
    public void Merge_is_idempotent()
    {
        var dir = TempDir();
        File.WriteAllText(Path.Combine(dir, "Bookmarks"), Sample(("Work", "https://work.example")));
        var src = Sample(("A", "https://a.example"));
        Browsers.MergeChromium(src, dir);
        var second = Browsers.MergeChromium(src, dir);
        Assert.Contains("already present", second);
    }

    [Fact]
    public void Netscape_export_contains_links()
    {
        var html = Browsers.ToNetscapeHtml(JObject.Parse(Sample(("A & B", "https://a.example/?x=1&y=2"))));
        Assert.Contains("<!DOCTYPE NETSCAPE-Bookmark-file-1>", html);
        Assert.Contains("A &amp; B", html);
        Assert.Contains("https://a.example/?x=1&amp;y=2", html);
    }
}

public class FileWalkerTests
{
    [Fact]
    public void Counts_files_and_bytes()
    {
        var d = Path.Combine(Path.GetTempPath(), "fw-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path.Combine(d, "sub"));
        File.WriteAllText(Path.Combine(d, "a.txt"), "hello");
        File.WriteAllText(Path.Combine(d, "sub", "b.txt"), "world!");
        var r = FileWalker.Measure(d, TimeSpan.FromSeconds(10));
        Assert.Equal(2, r.Files);
        Assert.Equal(11, r.Bytes);
        Assert.True(r.Complete);
    }
}
