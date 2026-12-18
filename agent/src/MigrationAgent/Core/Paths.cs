using System;
using System.IO;
using System.Reflection;

namespace MigrationAgent.Core
{
    internal static class Paths
    {
        public const string ServiceName = "MigrationAgent";
        public const string ServiceDisplayName = "Intune Migration Agent";

        public static string InstallDir => Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
        public static string ExePath => Assembly.GetExecutingAssembly().Location;

        public static readonly string DataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "MigrationAgent");
        public static string ConfigFile => Path.Combine(DataDir, "config.json");
        public static string EnrollFile => Path.Combine(DataDir, "enroll.json");
        public static string JournalFile => Path.Combine(DataDir, "journal.json");
        public static string ProcessedCommandsFile => Path.Combine(DataDir, "processed-commands.json");
        public static string LogDir => Path.Combine(DataDir, "logs");
        public static string StateDir => Path.Combine(DataDir, "state");
        public static string UiDir => Path.Combine(DataDir, "ui");
        public static string UiStatusFile => Path.Combine(UiDir, "status.json");
        public static string InboxDir => Path.Combine(DataDir, "inbox");
        public static string UpdatesDir => Path.Combine(DataDir, "updates");
        public static string PackagesDir => Path.Combine(DataDir, "packages");

        /// <summary>Small, always-local safety backups (registry, hives, bookmarks). Never removed by uninstall.</summary>
        public static string SafetyDir(string migrationId) => Path.Combine(DataDir, "backups", migrationId);

        public static string Version
        {
            get
            {
                var v = Assembly.GetExecutingAssembly().GetName().Version;
                return v.Revision > 0 ? $"{v.Major}.{v.Minor}.{v.Build}.{v.Revision}" : $"{v.Major}.{v.Minor}.{v.Build}";
            }
        }

        public static void EnsureDirs()
        {
            foreach (var d in new[] { DataDir, LogDir, StateDir, UiDir, InboxDir, UpdatesDir, PackagesDir })
                Directory.CreateDirectory(d);
        }
    }
}
