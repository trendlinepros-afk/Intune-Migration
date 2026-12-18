export type GlobalRole = 'none' | 'global_admin' | 'global_tech' | 'global_readonly';
export type TenantRole = 'admin' | 'tech' | 'readonly';

export interface Me {
  id: string;
  username: string;
  displayName: string;
  globalRole: GlobalRole;
  isGlobal: boolean;
  mustChangePassword: boolean;
  access: { tenantId: string; role: TenantRole; tenantName: string }[];
}

export interface TenantStats {
  migrated: number; total: number; online: number; byState: Record<string, number> }

export interface Tenant {
  id: string;
  name: string;
  notes: string;
  archived: boolean;
  createdAt: string;
  brandingName: string;
  brandingColor: string;
  brandingLogo: string | null;
  supportText: string;
  entraTenantId: string;
  graphClientId: string;
  graphSecretSet: boolean;
  entraSyncedAt: string | null;
  enrollmentToken?: string;
  role: TenantRole;
  stats: TenantStats;
}

export interface ProfileVersion {
  id: string;
  profileId: string;
  version: number;
  config: any;
  notes: string;
  ppkg: { name: string; sha256: string; size: number } | null;
  createdAt: string;
  createdBy: string | null;
  deviceCount: number;
}

export interface Profile {
  id: string;
  name: string;
  description: string;
  archived: boolean;
  createdAt: string;
  versions: ProfileVersion[];
}

export interface Mapping {
  id: string;
  sourceSid: string;
  sourceUsername: string;
  sourcePath: string;
  targetUpn: string;
  targetObjectId: string;
  targetSid: string;
  matchMethod: 'none' | 'auto' | 'manual' | 'csv';
  enabled: boolean;
}

export interface Check { key: string; name: string; status: 'pass' | 'warn' | 'fail' | 'info'; message: string; details?: any }

export interface Device {
  id: string;
  tenantId: string;
  tenantName: string;
  hostname: string;
  serial: string;
  manufacturer: string;
  model: string;
  osName: string;
  osBuild: string;
  joinType: string;
  domainName: string;
  agentVersion: string;
  state: string;
  stateDetail: string;
  online: boolean;
  lastSeenAt: string | null;
  lastIp: string | null;
  createdAt: string;
  uninstalledAt: string | null;
  profileVersionId: string | null;
  profileName: string | null;
  profileVersion: number | null;
  profileId: string | null;
  readiness: { ready: boolean; checks: Check[] } | null;
  readinessAt: string | null;
  mappings: Mapping[];
  currentStep: string | null;
  progress: { done: number; total: number; failed: number } | null;
  hasRecoveryAdmin: boolean;
  recoveryAdminUser: string | null;
}

export interface Step { key: string; name: string; status: string; message: string; details: any; startedAt: string | null; finishedAt: string | null }

export interface Migration {
  id: string;
  status: string;
  currentStep: string;
  error: string | null;
  summary: any;
  mappings: any[];
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  startedBy: string | null;
  profileName: string | null;
  profileVersion: number | null;
  steps: Step[];
}

export interface DeviceDetail extends Device {
  inventory: any;
  migrations: Migration[];
  commands: { id: string; type: string; status: string; createdAt: string; deliveredAt: string | null; completedAt: string | null; result: any; createdBy: string | null }[];
}

export interface EntraUser { object_id: string; upn: string; display_name: string; mail: string; enabled: boolean; source: string }
