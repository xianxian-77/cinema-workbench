import type { AutomationPolicy, ProjectAspectRatio, ProjectSkillBinding } from "../../shared/production-types";
import type { FrameContentSettings } from "../../shared/frame-types";
import type { FrameCreativeSettings } from "../../shared/frame-screenplay";
import type { FrameCreativeReference } from "../../shared/frame-references";

export interface CreateProjectReference {
  path: string;
  name: string;
  note: string;
  type: FrameCreativeReference['type'];
  designMode?: FrameCreativeReference['designMode'];
}
export interface CreateProjectFrameConfig {
  settings: FrameContentSettings;
  /** Legacy archive data; new generation uses the story, notes and Skill. */
  creative?: FrameCreativeSettings;
  notes: string;
  references?: CreateProjectReference[];
}

export interface CreateProjectDraft {
  importedScriptName?:string;
  workflow?: "frame-v1" | "legacy";
  title: string;
  brief: string;
  styleGoal: string;
  skillId: string;
  skillBindings?: Pick<ProjectSkillBinding, "id" | "version" | "role">[];
  aspectRatio: ProjectAspectRatio;
  automationPolicy?: AutomationPolicy;
  frameConfig?: CreateProjectFrameConfig;
}

export type CreateProjectIntent = "generate" | "import";
