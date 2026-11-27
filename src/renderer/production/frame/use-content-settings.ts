import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import {useProductionData} from '../shared';
import {storyInputProblem} from '../../../shared/script-input';
import {useCallback, useEffect, useRef, useState} from 'react';
import type {FrameContentSettings} from '../../../shared/frame-types';

import {call, text, useDirty} from '../shared';
import {projectFrame} from './model';
import {frameWeights,pacingSeconds,pacingStageLabels} from './pacing';

export function contentSettings(value: Partial<FrameContentSettings> | undefined, scope: 'script' | 'breakdown'): FrameContentSettings {
  return {count: Number.isInteger(value?.count)&&value!.count!>=1&&value!.count!<=FRAME_PRODUCT_CAPACITY.candidateCount ? value!.count! : 1, targetDurationSec: value?.targetDurationSec === undefined ? scope === 'script' ? 90 : null : value.targetDurationSec, density: value?.density === 'relaxed' ? 'relaxed' : value?.density === 'brisk' || (value?.density as string) === 'dense' ? 'brisk' : 'balanced', pacing: {stage_weights: frameWeights(value?.pacing?.stage_weights)}};
}
/** Zero-weight stages are skipped at zero seconds, matching the main process. */
export function contentSettingsNotice(settings: FrameContentSettings): string {
  const duration = settings.targetDurationSec;
  const allocations = duration !== null ? pacingSeconds(duration, settings.pacing.stage_weights) : settings.pacing.stage_weights;
  const labels = pacingStageLabels(allocations.length);
  const empty = allocations.flatMap((seconds, i) => seconds === 0 ? [labels[i]] : []);
  return empty.length ? `${empty.join('、')}未分配时长，将按零秒跳过。` : '';
}
export function contentSettingsProblem(settings: FrameContentSettings, scope: 'script' | 'breakdown'): string {
  const duration = settings.targetDurationSec;
  const [min, max] = [1, FRAME_PRODUCT_CAPACITY.targetDurationSec];
  if(duration !== null && (!Number.isInteger(duration) || duration < min || duration > max))return `目标时长请输入 ${min}–${max} 秒的整数，或留空${scope === 'script' ? '按 90 秒创作' : '自动估算'}。`;
  return '';
}
/** Existing settings may be saved with text edits without rewriting legacy pacing. */
export function contentSettingsSaveProblem(settings:FrameContentSettings,scope:'script'|'breakdown',_savedSettings:FrameContentSettings):string {
  return contentSettingsProblem(settings,scope);
}
type SavedInput = {settings: FrameContentSettings; notes?: string; idea?: string};

/** Settings save independently of generation; queued writes never race a submit. */
export function useContentSettings(scope: 'script' | 'breakdown') {
  const {project} = useProductionData(), frame = projectFrame(project);
  const incoming: SavedInput = {settings: contentSettings(scope === 'script' ? frame?.scriptSettings : frame?.breakdownSettings || (frame?.scriptSettings ? {...frame.scriptSettings,count:1} : undefined), scope), ...(scope === 'script' ? {notes: frame?.scriptNotes || '', idea: project.brief} : {})};
  const incomingKey = JSON.stringify(incoming);
  const [value, setValue] = useState(incoming), [savedKey, setSavedKey] = useState(incomingKey);
  const [saving, setSaving] = useState(false), [error, setError] = useState('');
  const current = useRef(value), saved = useRef(savedKey), mounted = useRef(true), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const queue = useRef<Promise<boolean>>(Promise.resolve(true));
  current.current = value;
  const key = JSON.stringify(value), ideaProblem = (value.idea || '').trim() ? storyInputProblem(value.idea || '') : '';
  const problem = contentSettingsSaveProblem(value.settings, scope, (JSON.parse(savedKey) as SavedInput).settings) || ideaProblem;
  useDirty(`frame-${scope}-settings`, key !== savedKey);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false; clearTimeout(timer.current);};}, []);
  useEffect(() => {
    if (JSON.stringify(current.current) === saved.current) {
      setValue(incoming); saved.current = incomingKey; setSavedKey(incomingKey);
    }
  }, [incomingKey]);
  const save = useCallback(async (override?: Partial<SavedInput>) => {
    clearTimeout(timer.current);
    const snapshot = {...current.current, ...override}, snapshotKey = JSON.stringify(snapshot);
    const validation = contentSettingsSaveProblem(snapshot.settings, scope, (JSON.parse(saved.current) as SavedInput).settings) || ((snapshot.idea || '').trim() ? storyInputProblem(snapshot.idea || '') : '');
    if (validation) {setError(validation); return false;}
    const operation = queue.current.then(async () => {
      if (saved.current === snapshotKey) return true;
      if (mounted.current) {setSaving(true); setError('');}
      try {
        await call('frame.script.settings', {projectId: project.id, scope, ...snapshot});
        saved.current = snapshotKey;
        if (mounted.current) {if (override) {current.current = snapshot; setValue(snapshot);} setSavedKey(snapshotKey); setError('');}
        return true;
      } catch (error) {if (mounted.current) setError(text(error)); return false;}
      finally {if (mounted.current) setSaving(false);}
    });
    queue.current = operation;
    return operation;
  }, [project.id, scope]);
  useEffect(() => {
    clearTimeout(timer.current);
    if (key !== savedKey && !problem) timer.current = setTimeout(() => {void save();}, 450);
    return () => clearTimeout(timer.current);
  }, [key, savedKey, problem, save]);
  return {
    settings: value.settings,
    notes: value.notes || '',
    idea: value.idea || '',
    changed: key !== savedKey,
    setSettings: (settings: FrameContentSettings) => {setError(''); setValue(previous => ({...previous, settings}));},
    setNotes: (notes: string) => {setError(''); setValue(previous => ({...previous, notes}));},
    setIdea: (idea: string) => {setError(''); setValue(previous => ({...previous, idea}));},
    save, problem: problem || error,
    status: saving ? '正在保存设置…' : problem || error ? '设置尚未保存' : key !== savedKey ? '等待保存设置…' : '设置已保存',
  };
}
