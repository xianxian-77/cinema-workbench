import React, { useEffect } from "react";
import {
  BookOpen,
  Film,
  HardDrive,
  Images,
  Layers3,
  LoaderCircle,
  Plus,
  Settings2,
  WandSparkles,
} from "lucide-react";
import type {
  Bootstrap,
  CheckState,
  SkillRecord,
  SkillRelease,
  TrainingJob,
} from "../../shared/types";

export type Page = "projects" | "create" | "jobs" | "skills" | "images" | "library" | "settings";
export type SettingsDestination = 'model' | 'services' | 'storage' | 'movies' | 'runtime';
export type Notification = { kind: "success" | "error" | "info"; message: string };
export type RunAction = <T>(
  name: string,
  operation: () => Promise<T>,
) => Promise<T | undefined>;
export type SharedProps = {
  data: Bootstrap;
  refresh: () => Promise<void>;
  run: RunAction;
  busy: string;
  navigate: (page: Page, section?: SettingsDestination) => void;
};

export const pages: { id: Page; title: string; icon: typeof Plus; hint: string }[] = [
  {id: "projects", title: "创作台", icon: Film, hint: "从故事到成片"},
  {
    id: "create",
    title: "风格研究",
    icon: WandSparkles,
    hint: "把参考变成项目风格",
  },
  {
    id: "jobs",
    title: "任务中心",
    icon: Layers3,
    hint: "查看生成与分析进度",
  },
  {
    id: "skills",
    title: "风格资产",
    icon: BookOpen,
    hint: "项目可复用的风格方法",
  },
  {
    id: "images",
    title: "图片资产库",
    icon: Images,
    hint: "项目图片与共享文件夹",
  },
  {
    id: "library",
    title: "团队资料库",
    icon: HardDrive,
    hint: "共享风格与制作资料",
  },
  {
    id: "settings",
    title: "设置",
    icon: Settings2,
    hint: "模型、存储与本地环境",
  },
];
export const navigationGroups = [
  { label: "创作", items: pages.slice(0, 3) },
  { label: "资料", items: pages.slice(3, 6) },
  { label: "工具", items: pages.slice(6) },
];
export const statusNames: Record<TrainingJob["status"], string> = {
  queued: "等待开始",
  running: "训练中",
  stopped: "已停止",
  failed: "需要处理",
  review: "待复核",
  completed: "已完成",
};
export const checkNames: Record<CheckState, string> = {
  unverified: "未验证",
  passed: "已通过",
  failed: "未通过",
};
export const unsavedSections = new Set<string>();
export function useUnsavedChanges(section: string, dirty: boolean) {
  useEffect(() => {
    if (dirty) unsavedSections.add(section);
    else unsavedSections.delete(section);
    return () => { unsavedSections.delete(section); };
  }, [section, dirty]);
}
export const time = (value: string) =>
  new Date(value).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
export const filename = (value: string) => value.split(/[\\/]/).pop() || value;
export const duration = (seconds: number) =>
  `${Math.floor(seconds / 60)
    .toString()
    .padStart(2, "0")}:${Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0")}`;
export const bytes = (value: number) =>
  value < 1024
    ? `${value} B`
    : value < 1024 * 1024
      ? `${(value / 1024).toFixed(1)} KB`
      : `${(value / 1024 / 1024).toFixed(1)} MB`;
export const isImage = (path: string) => /\.(png|jpe?g|webp|gif)$/i.test(path);
export const isText = (path: string) =>
  /\.(md|txt|json|yaml|yml|py|js|mjs|ts|css|html|csv|svg)$/i.test(path);
export const configured = (data: Bootstrap) =>
  !!(
    data.settings?.provider?.baseUrl &&
    data.settings?.provider?.model &&
    data.settings?.provider?.hasKey
  );

export function Badge({
  children,
  tone = "neutral",
}: {
  children: React.ReactNode;
  tone?: string;
}) {
  return <span className={`badge ${tone}`}>{children}</span>;
}
export function Spinner({ label }: { label?: string }) {
  return (
    <span className="spinner-label">
      <LoaderCircle className="spin" size={15} />
      {label}
    </span>
  );
}
export function Empty({
  icon: Icon = BookOpen,
  title,
  detail,
  children,
}: {
  icon?: typeof BookOpen;
  title: string;
  detail: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-symbol">
        <Icon size={29} strokeWidth={1.5} />
      </div>
      <h3>{title}</h3>
      <p>{detail}</p>
      {children}
    </div>
  );
}
export function Field({
  label,
  hint,
  children,
  className = "",
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <label className={`field ${className}`}>
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}
export function Quality({ skill }: { skill: SkillRecord | SkillRelease }) {
  return (
    <div className="quality-row">
      <Badge
        tone={
          skill.quality.structure === "passed"
            ? "green"
            : skill.quality.structure === "failed"
              ? "red"
              : ""
        }
      >
        结构{checkNames[skill.quality.structure]}
      </Badge>
      <Badge tone={skill.quality.behavior === "passed" ? "green" : ""}>
        行为{checkNames[skill.quality.behavior]}
      </Badge>
      <Badge tone={skill.quality.human === "approved" ? "green" : "amber"}>
        {skill.quality.human === "approved" ? "人工已复核" : "待人工复核"}
      </Badge>
      {skill.quality.coverage === "partial" && <Badge>阶段版</Badge>}
    </div>
  );
}
export function SectionHeading({
  number,
  title,
  detail,
  children,
}: {
  number?: string;
  title: string;
  detail?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="section-heading">
      <div className="section-title">
        {number && <span className="step-number">{number}</span>}
        <div>
          <h2>{title}</h2>
          {detail && <p>{detail}</p>}
        </div>
      </div>
      {children}
    </div>
  );
}
