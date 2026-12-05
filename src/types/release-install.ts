export interface ReleaseImage {
  tag: string;
  digest: string;
  arch: string;
  notes: string;
}

export interface InstallerStatus {
  enabled: boolean;
  arch?: string;
  phase: 'idle' | 'checking' | 'downloading' | 'loading' | 'restarting' | 'verifying' | 'restoring' | 'installed' | 'rolled_back' | 'failed' | 'recovery_failed';
  tag?: string;
  message?: string;
  percent?: number;
}
