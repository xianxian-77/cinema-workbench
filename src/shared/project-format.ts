import type { ProductionProject, ProjectAspectRatio } from "./production-types";

export const projectAspectRatios = ["16:9", "9:16"] as const;

export const projectFormats = {
  "16:9": { label: "横屏", width: 1920, height: 1080, exportPreset: "landscape" },
  "9:16": { label: "竖屏", width: 1080, height: 1920, exportPreset: "portrait" },
  "1:1": { label: "方形", width: 1080, height: 1080, exportPreset: "square" },
} as const;

export function projectAspectRatio(project: Pick<ProductionProject, "aspectRatio" | "exportPreset">): ProjectAspectRatio {
  return project.aspectRatio || (project.exportPreset === "portrait" ? "9:16" : project.exportPreset === "square" ? "1:1" : "16:9");
}

export function validCanvasSize(value:unknown):value is {width:number;height:number} {
  if(!value||typeof value!=='object')return false;
  const {width,height}=value as {width:number;height:number};
  return width!==height&&[width,height].every(v=>Number.isInteger(v)&&v>=64&&v<=8192&&v%2===0);
}
export function projectFormat(project: Pick<ProductionProject, "aspectRatio" | "exportPreset" | "canvasSize">) {
  const aspectRatio = projectAspectRatio(project);
  return { aspectRatio, ...projectFormats[aspectRatio],...(validCanvasSize(project.canvasSize)?project.canvasSize:{}) };
}
