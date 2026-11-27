import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, CircleHelp, Film, Image, PackageCheck } from 'lucide-react';
import type { ProductionProjectSummary, WorkspaceTaskSummary, WorkspaceUsage } from '../../shared/production-types';
import { durationLabel, sameWorkspaceDay, taskKindNames, taskRangesForDay, taskTimeRanges, workspaceMonth } from './workspace-model';
import {call} from './shared';

export function TaskUsageCalendar({tasks, projects, onTask, remote=false}: {tasks: WorkspaceTaskSummary[]; projects: ProductionProjectSummary[]; onTask: (task: WorkspaceTaskSummary) => void; remote?:boolean}) {
  const [day, setDay] = useState(() => new Date());
  const [now, setNow] = useState(Date.now);
  const [activeRange, setActiveRange] = useState('');
  useEffect(() => {
    const tick = () => {if (document.visibilityState === 'visible') setNow(Date.now());};
    const timer = window.setInterval(tick, 60000);
    document.addEventListener('visibilitychange', tick);
    return () => {window.clearInterval(timer); document.removeEventListener('visibilitychange', tick);};
  }, []);
  const ranges = useMemo(() => remote?[]:taskTimeRanges(tasks, now), [tasks, now,remote]);
  const days = workspaceMonth(day);
  const dayStart = new Date(day); dayStart.setHours(0, 0, 0, 0);
  const dayEnd = new Date(dayStart); dayEnd.setDate(dayEnd.getDate() + 1);
  const monthEnd=new Date(days.at(-1)!);monthEnd.setDate(monthEnd.getDate()+1);
  const boundaries=[...days.map(date=>date.getTime()),monthEnd.getTime()];
  const scope=JSON.stringify([boundaries,dayStart.getTime()]);
  const [usage,setUsage]=useState<{scope:string;value:WorkspaceUsage}|null>(null);
  const [loading,setLoading]=useState(false),[error,setError]=useState('');
  const request=useRef(0);
  const usageRef=useRef(usage);usageRef.current=usage;
  const attempted=useRef({offset:0,count:20});
  const loadUsage=async(offset=0,count=20)=>{
    const generation=++request.current;setLoading(true);setError('');
    attempted.current={offset,count};
    try{
      let value:WorkspaceUsage|undefined;
      const rows:WorkspaceUsage['ranges']=[];
      do{
        value=await call('workbench.usage',{boundaries,dayStart:dayStart.getTime(),offset:offset+rows.length,limit:Math.min(100,count-rows.length)});
        if(generation!==request.current)return;
        rows.push(...value.ranges);
      }while(value.hasMore&&value.ranges.length&&rows.length<count);
      if(generation!==request.current)return;
      setUsage(previous=>({scope,value:{...value!,ranges:offset&&previous?.scope===scope?[...previous.value.ranges,...rows]:rows}}));
    }catch(failure){if(generation===request.current)setError(failure instanceof Error?failure.message:String(failure));}
    finally{if(generation===request.current)setLoading(false);}
  };
  useEffect(()=>{
    if(!remote)return;
    const previous=usageRef.current;
    void loadUsage(0,previous?.scope===scope?Math.max(20,previous.value.ranges.length):20);
    return ()=>{request.current++;};
  },[scope,remote,tasks,now]);
  const current=usage?.scope===scope?usage.value:undefined;
  const selected = remote?current?.ranges||[]:taskRangesForDay(ranges, day);
  const selectedDay=current?.days.find(date=>date.start===dayStart.getTime());
  const selectedTotal=remote?selectedDay?.milliseconds||0:selected.reduce((sum,range)=>sum+range.end-range.start,0);
  const missing=remote?selectedDay?.missing||0:tasks.filter(task=>task.status!=='queued'&&sameWorkspaceDay(task.updatedAt,day)&&!(task.events||[]).some(event=>['running','pending'].includes(event.status))).length;
  const dayLength = dayEnd.getTime() - dayStart.getTime();
  const changeMonth = (offset: number) => setDay(new Date(day.getFullYear(), day.getMonth() + offset, 1));
  const time = (at: number) => at === dayEnd.getTime() ? '24:00' : new Date(at).toLocaleTimeString('zh-CN', {hour: '2-digit', minute: '2-digit', hour12: false});
  const title = (task: WorkspaceTaskSummary) => projects.find(project => project.id === task.projectId)?.title || '项目';
  return <section className="desk-usage" aria-labelledby="usage-heading">
    <div className="desk-section-heading"><h2 id="usage-heading">制作用量</h2><span/></div>
    <div className="usage-month-heading"><strong>{day.getFullYear()} / {String(day.getMonth() + 1).padStart(2, '0')}</strong><button type="button" className="desk-icon" aria-label="上个月" title="上个月" onClick={() => changeMonth(-1)}><ChevronLeft size={17}/></button><button type="button" className="desk-icon" aria-label="下个月" title="下个月" onClick={() => changeMonth(1)}><ChevronRight size={17}/></button><button type="button" className="usage-today" onClick={() => setDay(new Date())}>今天</button></div>
    <div className="usage-calendar" role="group" aria-label="按日期查看制作任务耗时">
      {['一', '二', '三', '四', '五', '六', '日'].map(name => <span className="usage-weekday" key={name} aria-hidden="true">{name}</span>)}
      {days.map(date => {
        const total = remote?current?.days.find(value=>value.start===date.getTime())?.milliseconds||0:taskRangesForDay(ranges, date).reduce((sum, range) => sum + range.end - range.start, 0);
        const level = !total ? 0 : total <= 1800000 ? 1 : total <= 7200000 ? 2 : 3;
        const label = `${date.toLocaleDateString('zh-CN', {month: 'long', day: 'numeric', weekday: 'long'})}，任务耗时 ${durationLabel(total)}`;
        return <button type="button" key={date.toISOString()} className={`usage-day usage-level-${level} ${date.getMonth() !== day.getMonth() ? 'outside-month' : ''}`} aria-label={label} title={label} aria-pressed={sameWorkspaceDay(date, day)} aria-current={sameWorkspaceDay(date, new Date()) ? 'date' : undefined} onClick={() => setDay(date)}><b>{date.getDate()}</b></button>;
      })}
    </div>
    <div className="usage-legend" aria-label="日历颜色图例：0、30 分钟以内、2 小时以内、超过 2 小时">{['0', '≤30m', '≤2h', '>2h'].map((value, level) => <span key={value}><i className={`usage-level-${level}`}/>{value}</span>)}</div>
    <div className="usage-selected-date"><div><strong>{day.getMonth() + 1} 月 {day.getDate()} 日</strong><span>{['周日', '周一', '周二', '周三', '周四', '周五', '周六'][day.getDay()]}</span></div><b title="各任务运行时长合计；并行任务分别计入">{durationLabel(selectedTotal)}</b></div>
    <div className="usage-time-axis" aria-hidden="true"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>
    <div className="usage-time-chart" role="group" aria-label="当天任务运行时间段，横轴为零点到二十四点">
      {(['image', 'video', 'export'] as const).map(kind => {
        const Icon = kind === 'image' ? Image : kind === 'video' ? Film : PackageCheck;
        const rows = selected.filter(range => range.task.kind === kind);
        return <div className={`usage-kind usage-kind-${kind}`} key={kind}><div className="usage-kind-icon" title={taskKindNames[kind]}><Icon size={18} aria-label={taskKindNames[kind]}/></div><div className="usage-kind-tracks">{rows.length ? rows.map((range, index) => {
          const label = `${title(range.task)} · ${taskKindNames[kind]}，${time(range.start)} 至 ${time(range.end)}，${durationLabel(range.end - range.start)}`;
          return <div className="usage-track" key={`${range.task.id}-${index}`}><button type="button" className="usage-time-bar" style={{left: `${(range.start - dayStart.getTime()) / dayLength * 100}%`, width: `${(range.end - range.start) / dayLength * 100}%`}} onClick={() => onTask(range.task)} onFocus={() => setActiveRange(label)} onBlur={() => setActiveRange('')} onMouseEnter={() => setActiveRange(label)} onMouseLeave={() => setActiveRange('')} aria-label={label} title={label}/></div>;
        }) : <div className="usage-track usage-track-empty"/>}</div></div>;
      })}
    </div>
    {activeRange && <p className="usage-range-caption" role="status">{activeRange}</p>}
    {error&&<p role="alert">暂未取得运行记录：{error}<button type="button" className="desk-text-button" onClick={()=>void loadUsage(attempted.current.offset,attempted.current.count)}>重试</button></p>}
    {loading&&!current&&<p role="status">正在读取运行记录…</p>}
    {!selected.length&&!loading&&!error && <p className="usage-empty">当天没有可统计的运行记录</p>}
    {remote&&current?.hasMore&&<button type="button" className="desk-text-button" disabled={loading} onClick={()=>void loadUsage(current.ranges.length)}>{loading?'正在读取…':`加载更多运行记录 · 共 ${current.total} 段`}</button>}
    {!!missing && <p className="usage-missing"><CircleHelp size={14}/>{missing} 项任务缺少起止记录，未计入</p>}
  </section>;
}
