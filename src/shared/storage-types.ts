export interface ProjectFileCheck {
  label: string;
  path: string;
  state: "verified" | "missing" | "external" | "unsafe";
  bytes?: number;
  sha256?: string;
  detail?: string;
}
export interface ProjectBackupInfo {
  id: string;
  projectId: string;
  title: string;
  createdAt: string;
  path: string;
  files: number;
  bytes: number;
  omitted: number;
  projectUpdatedAt: string;
  episodeCount?: number;
  channel?: 'backup' | 'release';
  versionLabel?: string;
}
export interface ProjectStorageCheck {
  projectId: string;
  projectRoot: string;
  metadataPath: string;
  checkedAt: string;
  files: ProjectFileCheck[];
  nas: { connected: boolean; root: string; detail: string; blockerCode?: string };
  backups: ProjectBackupInfo[];
}
