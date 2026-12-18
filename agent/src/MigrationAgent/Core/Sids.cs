using System;
using System.Security.Principal;

namespace MigrationAgent.Core
{
    internal static class Sids
    {
        /// <summary>
        /// Windows SID of an Entra ID (Azure AD) user: S-1-12-1-a-b-c-d where a..d are the object id GUID bytes read as
        /// four little-endian uint32 values. This lets the agent prepare the profile before the user ever signs in.
        /// </summary>
        public static string EntraSidFromObjectId(string objectId)
        {
            var g = Guid.Parse(objectId);
            var b = g.ToByteArray();
            return $"S-1-12-1-{BitConverter.ToUInt32(b, 0)}-{BitConverter.ToUInt32(b, 4)}-{BitConverter.ToUInt32(b, 8)}-{BitConverter.ToUInt32(b, 12)}";
        }

        public static string TryTranslate(string sid)
        {
            try { return new SecurityIdentifier(sid).Translate(typeof(NTAccount)).Value; }
            catch { return null; }
        }

        public static bool IsEntraSid(string sid) => sid.StartsWith("S-1-12-1-", StringComparison.OrdinalIgnoreCase);
        public static bool IsDomainOrLocalUser(string sid) => sid.StartsWith("S-1-5-21-", StringComparison.OrdinalIgnoreCase);

        public static byte[] ToBinary(string sid)
        {
            var s = new SecurityIdentifier(sid);
            var b = new byte[s.BinaryLength];
            s.GetBinaryForm(b, 0);
            return b;
        }

        public static string MachineSidPrefix()
        {
            try
            {
                var admin = new NTAccount(Environment.MachineName, "Administrator");
                var sid = (SecurityIdentifier)admin.Translate(typeof(SecurityIdentifier));
                return sid.AccountDomainSid?.Value;
            }
            catch
            {
                // the built-in admin may have been renamed: use any local account's domain SID
                using (var ctx = new System.DirectoryServices.AccountManagement.PrincipalContext(System.DirectoryServices.AccountManagement.ContextType.Machine))
                using (var u = new System.DirectoryServices.AccountManagement.UserPrincipal(ctx))
                using (var search = new System.DirectoryServices.AccountManagement.PrincipalSearcher(u))
                {
                    foreach (var p in search.FindAll()) return p.Sid.AccountDomainSid?.Value;
                }
                return null;
            }
        }
    }
}
