import type {ReactNode} from 'react';
import type {FrameStageSheet} from '../../../shared/frame-types';
import {frameStageSheetSections} from '../../../shared/frame-stage-sheet-format';

export function StageBreakdownSheet({sheet,actions}:{sheet:FrameStageSheet;actions:ReactNode}){
  return <article className="shot-sheet stage-breakdown-sheet">
    <div className="shot-bar"><i/><i/><i/><span>分场</span></div>
    <div className="stage-breakdown-body">
      {frameStageSheetSections(sheet).map(section=><section key={section.title}><h3>{section.title}</h3>
        {'text' in section?<p>{section.text}</p>:!section.entries.length&&section.emptyText?<p>{section.emptyText}</p>:section.entries.map((entry,index)=><div className="stage-breakdown-entry" key={index}>
          {entry.title&&<h4>{entry.title}</h4>}
          <dl>{entry.fields.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        </div>)}
      </section>)}
    </div>
    {actions&&<footer className="shot-foot">{actions}</footer>}
  </article>;
}
