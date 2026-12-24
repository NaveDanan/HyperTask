import { useEffect, useState } from 'react';
import { Check, FileCode2 } from 'lucide-react';
import { useTr } from '@/i18n';
import type { HyperAppActivity } from '@shared/HyperApps';
import type { HyperAgentEvent,HyperAgentPlan } from '@shared/HyperAgent';
import {HyperAgentPlanCard} from '@/features/hyper-agent/HyperAgentPlanCard';
export interface HyperAppConstructionFile { path: string; bytes?: number; content?: string }
export function HyperAppConstructionPanel({ activity, files, started, events=[],plan }: { activity:HyperAppActivity[]; files:HyperAppConstructionFile[]; started:number; events?:HyperAgentEvent[];plan?:HyperAgentPlan }) {
  const { tr, plural }=useTr(); const [elapsed,setElapsed]=useState(0);
  useEffect(()=>{const timer=setInterval(()=>setElapsed(Math.floor((Date.now()-started)/1000)),1000);return()=>clearInterval(timer);},[started]);
  const latest=activity.at(-1), phase=latest==='finish'?2:latest==='validate'||latest==='repair'?1:0;
  const note=events.filter(event=>event.kind==='note').at(-1)?.text?.split(/\n|[.!?]\s/)[0]?.slice(0,140);
  const retry=events.filter(event=>event.kind==='retry.scheduled'||event.kind==='step.started').at(-1);
  const retryIn=retry?.kind==='retry.scheduled'&&retry.retryAt>Date.now()?Math.max(1,Math.ceil((retry.retryAt-Date.now())/1000)):0;
  return <div className="ha-construction">
    {plan&&<HyperAgentPlanCard plan={plan}/>}
    <ol className="ha-phases" aria-label={tr('hyperApps.activity')}>
      {['phaseBuild','phaseCheck','phaseReady'].map((key,index)=><li key={key} data-state={index===phase?'active':index<phase?'done':'pending'} aria-current={index===phase?'step':undefined}>{index<phase?<Check aria-hidden="true"/>:<span aria-hidden="true"/>}{tr('hyperApps.'+key)}</li>)}
    </ol>
    <small role="status">{plural('hyperApps.elapsedBuild',elapsed,{namedArgs:{seconds:String(elapsed)}})}</small>
    {note&&!/HyperAgent|app_(?:write|read|check|finish)/.test(note)&&<p dir="auto">{note}</p>}
    {retryIn>0&&<p role="status">{plural('hyperApps.retryingIn',retryIn,{namedArgs:{seconds:String(retryIn)}})}</p>}
    {!!files.length&&<ul className="ha-file-rows">{files.map(file=><li key={file.path}><details><summary><FileCode2 aria-hidden="true"/><bdi>{file.path}</bdi>{file.bytes!==undefined&&<small>{(file.bytes/1024).toFixed(1)} KB</small>}<Check aria-hidden="true"/></summary>{file.content&&<pre tabIndex={0}>{file.content}</pre>}</details></li>)}</ul>}
  </div>;
}
