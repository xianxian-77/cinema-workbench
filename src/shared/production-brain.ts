export type ProductionBrainArtifactKind =
  | "framework"
  | "story"
  | "shots"
  | "asset"
  | "program"
  | "video"
  | "edit";

export interface ProductionBrainDecision {
  id: string;
  summary: string;
  evidenceIds: string[];
  createdAt: string;
}

export interface ProductionBrainAction {
  id: string;
  label: string;
  artifactKind: ProductionBrainArtifactKind;
  artifactId?: string;
  status: "pending" | "in_progress" | "blocked" | "completed";
}

export interface ProductionBrainState {
  schemaVersion: 1;
  revision: number;
  projectId: string;
  episodeId?: string;
  goal: string;
  activeIntent: string;
  decisions: ProductionBrainDecision[];
  relevantArtifactIds: string[];
  excludedArtifactIds: string[];
  nextActions: ProductionBrainAction[];
  unresolved: string[];
  updatedAt: string;
  reconciliation?: {
    missingArtifactIds: string[];
    missingEvidenceIds: string[];
    invalidActionIds: string[];
  };
}
