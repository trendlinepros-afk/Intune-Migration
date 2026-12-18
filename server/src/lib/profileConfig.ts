import { z } from 'zod';

/**
 * Migration profile configuration. This object is stored (immutable) on every profile version
 * and sent verbatim to the agent when a migration starts. The Windows agent mirrors this shape
 * in agent/src/MigrationAgent/Models/ProfileConfig.cs - keep them in sync.
 */

const bool = (d: boolean) => z.boolean().default(d);

export const browserOptions = z.object({
  enabled: bool(true),
  bookmarks: bool(true),
  history: bool(true),
  extensions: bool(true),
  settings: bool(true),
}).default({});

export const profileConfigSchema = z.object({
  scenario: z.enum(['auto', 'local_to_entra', 'domain_to_entra', 'entra_to_entra']).default('auto'),
  mode: z.enum(['in_place', 'copy']).default('in_place'),

  join: z.object({
    leaveDomain: bool(true),
    leaveSourceEntra: bool(true),
    waitForJoinMinutes: z.number().int().min(1).max(120).default(20),
    requireMdmEnrollment: bool(true),
  }).default({}),

  safety: z.object({
    fullBackup: z.enum(['auto', 'always', 'never']).default('auto'),
    backupPath: z.string().default(''),
    keepBackupDays: z.number().int().min(0).max(3650).default(30),
    createRecoveryAdmin: bool(true),
    blockOnEfs: bool(true),
    requireAcPower: bool(false),
    minBatteryPercent: z.number().int().min(0).max(100).default(40),
    minFreeSpaceGb: z.number().int().min(1).max(500).default(5),
    verifyFileCounts: bool(true),
  }).default({}),

  userExperience: z.object({
    showProgressWindow: bool(true),
    notifyBeforeStart: bool(true),
    notifyCountdownMinutes: z.number().int().min(0).max(120).default(5),
    blockSignInDuringMigration: bool(true),
    setLastLoggedOnUser: bool(true),
    showCompletionSummary: bool(true),
    completionMessage: z.string().default('Your computer has been moved to your work account. Sign in with your work email address and password.'),
  }).default({}),

  data: z.object({
    desktop: bool(true),
    documents: bool(true),
    downloads: bool(true),
    pictures: bool(true),
    music: bool(true),
    videos: bool(true),
    favorites: bool(true),
    customPaths: z.array(z.string()).default([]),
    excludePatterns: z.array(z.string()).default(['*.tmp', '~$*', 'Thumbs.db']),
  }).default({}),

  browsers: z.object({
    edge: browserOptions,
    chrome: browserOptions,
    firefox: browserOptions,
    brave: browserOptions,
    exportBookmarksHtml: bool(true),
    importIntoNewProfile: bool(true),
    passwordStrategy: z.enum(['sync']).default('sync'),
  }).default({}),

  settings: z.object({
    mappedDrives: bool(true),
    printers: bool(true),
    defaultPrinter: bool(true),
    wifiProfiles: bool(true),
    vpnProfiles: bool(true),
    desktopShortcuts: bool(true),
    taskbarPins: bool(true),
    outlookSignatures: bool(true),
    officeRecentFiles: bool(true),
    customDictionary: bool(true),
    stickyNotes: bool(true),
    quickAccess: bool(true),
    wallpaper: bool(true),
    regionalSettings: bool(true),
    defaultApps: bool(true),
    rdpConnections: bool(true),
    teamsBackgrounds: bool(true),
    userCertificates: bool(false),
  }).default({}),

  postMigration: z.object({
    setupOneDrive: bool(true),
    escrowBitLocker: bool(true),
    removeOldCachedAccounts: bool(false),
    cleanupRecoveryAdmin: bool(true),
    autoUninstallAgent: bool(false),
  }).default({}),
});

export type ProfileConfig = z.infer<typeof profileConfigSchema>;

export function defaultProfileConfig(): ProfileConfig {
  return profileConfigSchema.parse({});
}

/** UI catalog: labels and explanations for every option, grouped into wizard sections. */
export const catalog = {
  sections: [
    {
      key: 'scenario',
      title: 'Migration type',
      description: 'Where the user accounts are coming from. "Auto-detect" lets the agent work it out from how the PC is set up today.',
    },
    {
      key: 'data',
      title: 'Files & folders',
      description: 'In-place mode keeps every file in the user folder automatically. These options decide what is copied in Copy mode, and what is counted for verification.',
      items: [
        ['desktop', 'Desktop'], ['documents', 'Documents'], ['downloads', 'Downloads'], ['pictures', 'Pictures'],
        ['music', 'Music'], ['videos', 'Videos'], ['favorites', 'Internet Explorer / Edge legacy Favorites'],
      ],
    },
    {
      key: 'browsers',
      title: 'Web browsers',
      description: 'Bookmarks are always exported to a safety file before anything changes, then imported into the new profile automatically.',
      browsers: [['edge', 'Microsoft Edge'], ['chrome', 'Google Chrome'], ['firefox', 'Mozilla Firefox'], ['brave', 'Brave']],
      browserItems: [['bookmarks', 'Bookmarks / favorites'], ['history', 'Browsing history'], ['extensions', 'Extensions'], ['settings', 'Settings & homepage']],
    },
    {
      key: 'settings',
      title: 'Settings & personalization',
      items: [
        ['mappedDrives', 'Mapped network drives', 'Drive letters like S: and H: pointing at file shares.'],
        ['printers', 'Network printers', 'Printer connections the user added.'],
        ['defaultPrinter', 'Default printer'],
        ['wifiProfiles', 'Wi-Fi networks', 'Saved Wi-Fi networks and passwords (machine-wide).'],
        ['vpnProfiles', 'Built-in Windows VPN connections'],
        ['desktopShortcuts', 'Desktop shortcuts'],
        ['taskbarPins', 'Taskbar pins & Start layout'],
        ['outlookSignatures', 'Outlook email signatures'],
        ['officeRecentFiles', 'Office recent files list'],
        ['customDictionary', 'Office custom dictionary'],
        ['stickyNotes', 'Sticky Notes'],
        ['quickAccess', 'File Explorer Quick Access pins'],
        ['wallpaper', 'Wallpaper & theme'],
        ['regionalSettings', 'Regional, language & time zone'],
        ['defaultApps', 'Default apps (which program opens which file)'],
        ['rdpConnections', 'Saved Remote Desktop connections'],
        ['teamsBackgrounds', 'Teams custom backgrounds'],
        ['userCertificates', 'Personal certificates', 'Only certificates that were marked as exportable can be moved.'],
      ],
    },
  ],
  notMigratable: [
    ['Saved browser passwords', 'Windows locks these to the old account. Users should turn on browser sync (Edge / Chrome / Firefox account) before the migration. Firefox passwords are kept.'],
    ['Windows Hello PIN / fingerprint / face', 'Security rules require these to be set up again on the new account.'],
    ['Windows Credential Manager entries', 'Saved logins for file shares and some apps are tied to the old account and must be entered again.'],
    ['EFS-encrypted files', 'Files encrypted with Windows EFS would become unreadable. The migration is blocked until they are decrypted.'],
    ['Some app licences', 'Apps that license against the Windows user may ask to be activated again.'],
  ],
};

export const migrationSteps = [
  ['precheck', 'Final safety checks'],
  ['notify_user', 'Notify user'],
  ['recovery_admin', 'Create recovery admin account'],
  ['backup_registry', 'Back up profile registry'],
  ['export_user_data', 'Export bookmarks & settings'],
  ['inventory_files', 'Count files for verification'],
  ['full_backup', 'Full profile backup'],
  ['leave_source', 'Leave old domain / tenant'],
  ['join_entra', 'Join Entra ID & enroll in Intune'],
  ['restart', 'Restart computer'],
  ['reassign_profile', 'Move profile to new account'],
  ['prepare_logon', 'Prepare first sign-in'],
  ['await_logon', 'Waiting for user to sign in'],
  ['post_logon', 'Import bookmarks, drives & printers'],
  ['verify', 'Verify nothing was lost'],
  ['cleanup', 'Clean up'],
] as const;
