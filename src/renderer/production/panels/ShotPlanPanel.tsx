import {useProductionData, useProductionEditing, useProductionNavigation} from '../shared';
import { useState } from "react";
import { Clapperboard, Search } from "lucide-react";
import { Button } from "../shared";
import { shotStatus, shotStatusLabels, type ShotStatus } from "../project-status";
import { ShotEditor } from "./ShotEditor";
import { ShotSequence } from "../ShotSequence";
import { dirtyScope, shotSwitchMessage, shouldPreserveEditingEntry } from "../selection-guard";

export function ShotPlanPanel() {
  const {project, tasks} = useProductionData(), {hasUnsaved, hasUnsavedScope} = useProductionEditing(), {goToStage, selectedShotId, selectShot} = useProductionNavigation();
  const [localSelectedId, setLocalSelectedId] = useState(project.shots[0]?.id || "");
  const selectedId = selectedShotId || localSelectedId;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ShotStatus | "all">("all");
  const filterShots = (nextQuery: string, nextFilter: ShotStatus | "all") => project.shots.filter((shot) =>
    `${shot.title} ${shot.scriptSegment} ${shot.scene || ""}`.toLowerCase().includes(nextQuery.trim().toLowerCase()) &&
    (nextFilter === "all" || shotStatus(project, shot, tasks) === nextFilter),
  ).sort((first, second) => first.order - second.order);
  /**
   * 只有镜头自身的编辑才算"当前镜头有未保存修改"。
   * 资产页或剪辑页的未保存修改不应该用"当前镜头"的提示文案来拦人。
   */
  const shotDirty = () => hasUnsavedScope?.(dirtyScope.shot) ?? hasUnsaved();
  const filtered = filterShots(query, filter);
  /**
   * 当前镜头被筛选排除、但它自己仍有未保存修改时，
   * 继续把它保留在列表首位并保持选中。
   * 否则筛选会卸载 ShotEditor，直接丢掉用户正在写的草稿。
   */
  const editingShot = project.shots.find((shot) => shot.id === selectedId);
  const keepEditingShot = shouldPreserveEditingEntry({
    hasEntry: !!editingShot,
    stillVisible: filtered.some((shot) => shot.id === editingShot?.id),
    entryDirty: shotDirty(),
  });
  const visible = keepEditingShot && editingShot ? [editingShot, ...filtered] : filtered;
  const selected = visible.find((shot) => shot.id === selectedId) || visible[0];
  const select = (id: string) => {
    if (selected?.id !== id && shotDirty() && !window.confirm(shotSwitchMessage)) return false;
    setLocalSelectedId(id);
    selectShot?.(id);
    return true;
  };
  /**
   * 筛选变化时，如果当前镜头被筛掉但仍有未保存修改，
   * 保留当前选择，避免每输入一个字符就弹放弃确认。
   */
  const applyFilter = (nextQuery: string, nextFilter: ShotStatus | "all") => {
    const nextVisible = filterShots(nextQuery, nextFilter);
    const nextSelected = nextVisible.find((shot) => shot.id === selected?.id) || nextVisible[0];
    if (nextSelected?.id !== selected?.id && !select(nextSelected?.id || "")) return;
    setQuery(nextQuery);
    setFilter(nextFilter);
  };
  if (!project.shots.length) {
    return (
      <div className="production-empty">
        <Clapperboard size={32} />
        <h2>暂无镜头</h2>
        <Button onClick={() => goToStage(0)}>拆解剧本</Button>
      </div>
    );
  }
  return (
    <>
      <div className="production-shot-toolbar">
        <label className="search-field"><Search size={16}/><input aria-label="搜索镜头" placeholder="搜索镜头或场景" value={query} onChange={(event) => applyFilter(event.target.value, filter)}/></label>
        <select aria-label="按镜头状态筛选" value={filter} onChange={(event) => applyFilter(query, event.target.value as ShotStatus | "all")}><option value="all">全部状态 · {project.shots.length}</option>{Object.entries(shotStatusLabels).map(([status, label]) => <option key={status} value={status}>{label} · {project.shots.filter((shot) => shotStatus(project, shot, tasks) === status).length}</option>)}</select>
      </div>
      {keepEditingShot && <p className="production-note" role="status">当前镜头有未保存修改，已保留在列表首位。</p>}
      <ShotSequence shots={visible} selectedId={selected?.id} onSelect={select} detailsId="production-shot-details" summary={`${visible.length}/${project.shots.length} 个镜头 · ${project.shots.reduce((sum, shot) => sum + shot.duration, 0)} 秒 · 已复核 ${project.shots.filter((shot) => shot.reviewState === "reviewed").length}`}/>
      <div id="production-shot-details">
        {selected ? <ShotEditor key={selected.id} shot={selected} /> : <div className="production-empty"><h2>没有符合筛选条件的镜头</h2><Button onClick={() => applyFilter("", "all")}>清除筛选</Button></div>}
      </div>
    </>
  );
}
