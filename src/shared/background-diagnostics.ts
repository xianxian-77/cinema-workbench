export interface BackgroundDiagnostic {
  source: string;
  category: string;
  code?: string;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
}
