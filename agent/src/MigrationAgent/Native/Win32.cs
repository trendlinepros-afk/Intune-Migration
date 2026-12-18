using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using MigrationAgent.Core;

namespace MigrationAgent.Native
{
    internal static class Win32
    {
        // ---------------- Sessions ----------------
        [DllImport("wtsapi32.dll", SetLastError = true)]
        private static extern bool WTSQueryUserToken(int sessionId, out IntPtr token);

        [DllImport("wtsapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] // W version: WTS_SESSION_INFO holds LPWStr
        private static extern bool WTSEnumerateSessions(IntPtr hServer, int reserved, int version, out IntPtr ppSessionInfo, out int count);

        [DllImport("wtsapi32.dll")]
        private static extern void WTSFreeMemory(IntPtr p);

        [DllImport("wtsapi32.dll", SetLastError = true)]
        private static extern bool WTSLogoffSession(IntPtr hServer, int sessionId, bool wait);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct WTS_SESSION_INFO
        {
            public int SessionId;
            [MarshalAs(UnmanagedType.LPWStr)] public string WinStationName;
            public int State;
        }
        private const int WTSActive = 0;
        private const int WTSDisconnected = 4;

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr h);

        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool DuplicateTokenEx(IntPtr existing, uint access, IntPtr attrs, int impersonationLevel, int tokenType, out IntPtr newToken);

        [DllImport("userenv.dll", SetLastError = true)]
        private static extern bool CreateEnvironmentBlock(out IntPtr env, IntPtr token, bool inherit);

        [DllImport("userenv.dll", SetLastError = true)]
        private static extern bool DestroyEnvironmentBlock(IntPtr env);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct STARTUPINFO
        {
            public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
            public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
            public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }

        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool CreateProcessAsUser(IntPtr token, string app, string cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags,
            IntPtr env, string dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);

        public sealed class SessionInfo
        {
            public int SessionId;
            public string UserSid;
            public string UserName;
            public bool Active;
        }

        /// <summary>All interactive sessions that have a signed-in user.</summary>
        public static List<SessionInfo> GetUserSessions()
        {
            var list = new List<SessionInfo>();
            if (!WTSEnumerateSessions(IntPtr.Zero, 0, 1, out var buf, out var count)) return list;
            try
            {
                var size = Marshal.SizeOf(typeof(WTS_SESSION_INFO));
                for (var i = 0; i < count; i++)
                {
                    var si = (WTS_SESSION_INFO)Marshal.PtrToStructure(buf + i * size, typeof(WTS_SESSION_INFO));
                    if (si.SessionId == 0) continue;
                    if (si.State != WTSActive && si.State != WTSDisconnected) continue;
                    if (!WTSQueryUserToken(si.SessionId, out var tok)) continue;
                    try
                    {
                        using (var id = new WindowsIdentity(tok))
                            list.Add(new SessionInfo { SessionId = si.SessionId, UserSid = id.User?.Value, UserName = id.Name, Active = si.State == WTSActive });
                    }
                    finally { CloseHandle(tok); }
                }
            }
            finally { WTSFreeMemory(buf); }
            return list;
        }

        public static bool Logoff(int sessionId) => WTSLogoffSession(IntPtr.Zero, sessionId, true);

        /// <summary>Start a process on the desktop of a user session (called from the SYSTEM service).</summary>
        public static int StartInSession(int sessionId, string exe, string args)
        {
            if (!WTSQueryUserToken(sessionId, out var userToken)) throw new Win32Exception(Marshal.GetLastWin32Error(), "WTSQueryUserToken failed");
            IntPtr primary = IntPtr.Zero, env = IntPtr.Zero;
            try
            {
                const uint MAXIMUM_ALLOWED = 0x02000000;
                if (!DuplicateTokenEx(userToken, MAXIMUM_ALLOWED, IntPtr.Zero, 2 /*Impersonation*/, 1 /*Primary*/, out primary))
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "DuplicateTokenEx failed");
                CreateEnvironmentBlock(out env, primary, false);
                var si = new STARTUPINFO { cb = Marshal.SizeOf(typeof(STARTUPINFO)), lpDesktop = @"winsta0\default" };
                const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400, CREATE_NEW_CONSOLE = 0x00000010;
                var cmd = $"\"{exe}\" {args}";
                if (!CreateProcessAsUser(primary, exe, cmd, IntPtr.Zero, IntPtr.Zero, false, CREATE_UNICODE_ENVIRONMENT | CREATE_NEW_CONSOLE, env,
                        System.IO.Path.GetDirectoryName(exe), ref si, out var pi))
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateProcessAsUser failed");
                CloseHandle(pi.hThread);
                CloseHandle(pi.hProcess);
                return pi.dwProcessId;
            }
            finally
            {
                if (env != IntPtr.Zero) DestroyEnvironmentBlock(env);
                if (primary != IntPtr.Zero) CloseHandle(primary);
                CloseHandle(userToken);
            }
        }

        // ---------------- Power ----------------
        [StructLayout(LayoutKind.Sequential)]
        public struct SYSTEM_POWER_STATUS
        {
            public byte ACLineStatus, BatteryFlag, BatteryLifePercent, SystemStatusFlag;
            public int BatteryLifeTime, BatteryFullLifeTime;
        }
        [DllImport("kernel32.dll")]
        public static extern bool GetSystemPowerStatus(out SYSTEM_POWER_STATUS s);

        // ---------------- Domain join info ----------------
        [DllImport("netapi32.dll", CharSet = CharSet.Unicode)]
        private static extern int NetGetJoinInformation(string server, out IntPtr name, out int status);
        [DllImport("netapi32.dll")]
        private static extern int NetApiBufferFree(IntPtr buffer);

        /// <summary>Returns (joinStatus, name): 2 = workgroup, 3 = domain.</summary>
        public static (int status, string name) GetJoinInfo()
        {
            if (NetGetJoinInformation(null, out var p, out var status) != 0) return (0, "");
            try { return (status, Marshal.PtrToStringUni(p)); }
            finally { NetApiBufferFree(p); }
        }

        // ---------------- Privileges (needed to load/unload offline registry hives) ----------------
        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool LookupPrivilegeValue(string system, string name, out long luid);
        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool AdjustTokenPrivileges(IntPtr token, bool disableAll, ref TOKEN_PRIVILEGES newState, int len, IntPtr prev, IntPtr retLen);
        [StructLayout(LayoutKind.Sequential, Pack = 4)]
        private struct TOKEN_PRIVILEGES { public int Count; public long Luid; public int Attr; }
        [DllImport("kernel32.dll")]
        private static extern IntPtr GetCurrentProcess();

        public static void EnablePrivilege(string name)
        {
            if (!OpenProcessToken(GetCurrentProcess(), 0x0020 | 0x0008, out var tok)) return;
            try
            {
                if (!LookupPrivilegeValue(null, name, out var luid)) return;
                var tp = new TOKEN_PRIVILEGES { Count = 1, Luid = luid, Attr = 2 };
                AdjustTokenPrivileges(tok, false, ref tp, 0, IntPtr.Zero, IntPtr.Zero);
            }
            finally { CloseHandle(tok); }
        }

        public static void EnableBackupRestorePrivileges()
        {
            foreach (var p in new[] { "SeBackupPrivilege", "SeRestorePrivilege", "SeTakeOwnershipPrivilege", "SeSecurityPrivilege" })
            {
                try { EnablePrivilege(p); } catch (Exception e) { Log.Debug($"privilege {p}: {e.Message}"); }
            }
        }
    }
}
