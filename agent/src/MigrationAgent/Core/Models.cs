using System.Collections.Generic;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Newtonsoft.Json.Serialization;

namespace MigrationAgent.Core
{
    internal static class J
    {
        public static readonly JsonSerializerSettings Settings = new JsonSerializerSettings
        {
            ContractResolver = new CamelCasePropertyNamesContractResolver { NamingStrategy = new CamelCaseNamingStrategy { ProcessDictionaryKeys = false } },
            NullValueHandling = NullValueHandling.Include,
        };
        public static string Serialize(object o, bool indent = false) => JsonConvert.SerializeObject(o, indent ? Formatting.Indented : Formatting.None, Settings);
        public static T Deserialize<T>(string s) => JsonConvert.DeserializeObject<T>(s, Settings);
        public static T Convert<T>(JToken t) => t == null ? default : t.ToObject<T>(JsonSerializer.Create(Settings));
    }

    // ---- Profile configuration (mirror of server/src/lib/profileConfig.ts) ----
    internal sealed class ProfileConfig
    {
        public string Scenario { get; set; } = "auto";
        public string Mode { get; set; } = "in_place";
        public JoinOptions Join { get; set; } = new JoinOptions();
        public SafetyOptions Safety { get; set; } = new SafetyOptions();
        public UxOptions UserExperience { get; set; } = new UxOptions();
        public DataOptions Data { get; set; } = new DataOptions();
        public BrowserSet Browsers { get; set; } = new BrowserSet();
        public SettingsOptions Settings { get; set; } = new SettingsOptions();
        public PostOptions PostMigration { get; set; } = new PostOptions();
        public bool InPlace => Mode != "copy";
    }

    internal sealed class JoinOptions
    {
        public bool LeaveDomain { get; set; } = true;
        public bool LeaveSourceEntra { get; set; } = true;
        public int WaitForJoinMinutes { get; set; } = 20;
        public bool RequireMdmEnrollment { get; set; } = true;
    }

    internal sealed class SafetyOptions
    {
        public string FullBackup { get; set; } = "auto";
        public string BackupPath { get; set; } = "";
        public int KeepBackupDays { get; set; } = 30;
        public bool CreateRecoveryAdmin { get; set; } = true;
        public bool BlockOnEfs { get; set; } = true;
        public bool RequireAcPower { get; set; }
        public int MinBatteryPercent { get; set; } = 40;
        public int MinFreeSpaceGb { get; set; } = 5;
        public bool VerifyFileCounts { get; set; } = true;
    }

    internal sealed class UxOptions
    {
        public bool ShowProgressWindow { get; set; } = true;
        public bool NotifyBeforeStart { get; set; } = true;
        public int NotifyCountdownMinutes { get; set; } = 5;
        public bool BlockSignInDuringMigration { get; set; } = true;
        public bool SetLastLoggedOnUser { get; set; } = true;
        public bool ShowCompletionSummary { get; set; } = true;
        public string CompletionMessage { get; set; } = "";
    }

    internal sealed class DataOptions
    {
        public bool Desktop { get; set; } = true;
        public bool Documents { get; set; } = true;
        public bool Downloads { get; set; } = true;
        public bool Pictures { get; set; } = true;
        public bool Music { get; set; } = true;
        public bool Videos { get; set; } = true;
        public bool Favorites { get; set; } = true;
        public List<string> CustomPaths { get; set; } = new List<string>();
        public List<string> ExcludePatterns { get; set; } = new List<string>();
    }

    internal sealed class BrowserOptions
    {
        public bool Enabled { get; set; } = true;
        public bool Bookmarks { get; set; } = true;
        public bool History { get; set; } = true;
        public bool Extensions { get; set; } = true;
        public bool Settings { get; set; } = true;
    }

    internal sealed class BrowserSet
    {
        public BrowserOptions Edge { get; set; } = new BrowserOptions();
        public BrowserOptions Chrome { get; set; } = new BrowserOptions();
        public BrowserOptions Firefox { get; set; } = new BrowserOptions();
        public BrowserOptions Brave { get; set; } = new BrowserOptions();
        public bool ExportBookmarksHtml { get; set; } = true;
        public bool ImportIntoNewProfile { get; set; } = true;
        public string PasswordStrategy { get; set; } = "sync";

        public BrowserOptions For(string key)
        {
            switch (key) { case "edge": return Edge; case "chrome": return Chrome; case "firefox": return Firefox; case "brave": return Brave; }
            return new BrowserOptions { Enabled = false };
        }
    }

    internal sealed class SettingsOptions
    {
        public bool MappedDrives { get; set; } = true;
        public bool Printers { get; set; } = true;
        public bool DefaultPrinter { get; set; } = true;
        public bool WifiProfiles { get; set; } = true;
        public bool VpnProfiles { get; set; } = true;
        public bool DesktopShortcuts { get; set; } = true;
        public bool TaskbarPins { get; set; } = true;
        public bool OutlookSignatures { get; set; } = true;
        public bool OfficeRecentFiles { get; set; } = true;
        public bool CustomDictionary { get; set; } = true;
        public bool StickyNotes { get; set; } = true;
        public bool QuickAccess { get; set; } = true;
        public bool Wallpaper { get; set; } = true;
        public bool RegionalSettings { get; set; } = true;
        public bool DefaultApps { get; set; } = true;
        public bool RdpConnections { get; set; } = true;
        public bool TeamsBackgrounds { get; set; } = true;
        public bool UserCertificates { get; set; }
    }

    internal sealed class PostOptions
    {
        public bool SetupOneDrive { get; set; } = true;
        public bool EscrowBitLocker { get; set; } = true;
        public bool RemoveOldCachedAccounts { get; set; }
        public bool CleanupRecoveryAdmin { get; set; } = true;
        public bool AutoUninstallAgent { get; set; }
    }

    internal sealed class UserMapping
    {
        public string SourceSid { get; set; }
        public string SourceUsername { get; set; }
        public string SourcePath { get; set; }
        public string TargetUpn { get; set; }
        public string TargetObjectId { get; set; }
        public string TargetSid { get; set; }
        public bool Enabled { get; set; }
    }

    internal sealed class PpkgInfo
    {
        public string Name { get; set; }
        public string Sha256 { get; set; }
        public long Size { get; set; }
    }

    internal sealed class StartMigrationPayload
    {
        public string MigrationId { get; set; }
        public string ProfileVersionId { get; set; }
        public string ProfileName { get; set; }
        public ProfileConfig Profile { get; set; }
        public List<UserMapping> Mappings { get; set; } = new List<UserMapping>();
        public PpkgInfo Ppkg { get; set; }
        public Branding Branding { get; set; } = new Branding();
    }

    internal sealed class Branding
    {
        public string Name { get; set; } = "IT Support";
        public string Color { get; set; } = "#2563eb";
        public string SupportText { get; set; } = "";
    }

    internal sealed class ReadinessPayload
    {
        public ProfileConfig Profile { get; set; }
        public string ProfileVersionId { get; set; }
        public bool HasPpkg { get; set; }
        public List<UserMapping> Mappings { get; set; } = new List<UserMapping>();
    }

    internal sealed class Command
    {
        public string Id { get; set; }
        public string Type { get; set; }
        public JObject Payload { get; set; }
    }

    internal sealed class UpdateInfo
    {
        public string Version { get; set; }
        public string Sha256 { get; set; }
        public long Size { get; set; }
        public string Url { get; set; }
    }

    internal sealed class HeartbeatResponse
    {
        public int PollSeconds { get; set; } = 30;
        public List<Command> Commands { get; set; } = new List<Command>();
        public UpdateInfo Update { get; set; }
    }

    internal sealed class Check
    {
        public string Key { get; set; }
        public string Name { get; set; }
        public string Status { get; set; } // pass | warn | fail | info
        public string Message { get; set; }
        public object Details { get; set; }
        public static Check Pass(string k, string n, string m) => new Check { Key = k, Name = n, Status = "pass", Message = m };
        public static Check Warn(string k, string n, string m) => new Check { Key = k, Name = n, Status = "warn", Message = m };
        public static Check Fail(string k, string n, string m) => new Check { Key = k, Name = n, Status = "fail", Message = m };
        public static Check Info(string k, string n, string m) => new Check { Key = k, Name = n, Status = "info", Message = m };
    }
}
