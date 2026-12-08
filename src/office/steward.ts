import {type Replayed} from "../intake/replay.js";
import {type RunView} from "../race/attempts.js";
import {requireThat,type Receipt} from "../format/frames.js";
import {order} from "../format/records.js";

function outcome(a:RunView,b:RunView){
  const changed=[];
  if(a.status!==b.status) changed.push("status");
  if(a.elapsed!==b.elapsed) changed.push("elapsed");
  if(a.ruling?.decision!==b.ruling?.decision||a.ruling?.reason!==b.ruling?.reason) changed.push("verdict");
  const previous=new Map(a.marks.map(mark=>[mark.gate,mark]));
  const marks:Array<{gate:string;previous:Receipt|null;next:Receipt|null;oldTime:number|null;newTime:number|null}>=[];
  for(const next of b.marks){
    const prior=previous.get(next.gate);
    previous.delete(next.gate);
    if(!prior||prior.at!==next.at||prior.device!==next.device||prior.proof.sha256!==next.proof.sha256||
      prior.calibration.sha256!==next.calibration.sha256){
      marks.push({gate:next.gate,previous:prior?.proof??null,next:next.proof,oldTime:prior?.at??null,newTime:next.at});
    }
  }
  for(const gone of previous.values()){
    marks.push({gate:gone.gate,previous:gone.proof,next:null,oldTime:gone.at,newTime:null});
  }
  if(marks.length) changed.push("track");
  return {bib:a.bib,change:changed,marks,oldStatus:a.status,newStatus:b.status,
    previousJury:a.ruling?.proof??null,nextJury:b.ruling?.proof??null};
}

export function resultAudit(previous:Replayed,next:Replayed, heat:string){
  requireThat(previous.meet.course.digest===next.meet.course.digest,"audit_course",0,"成绩比较须使用同一份赛道登记");
  requireThat(!previous.failure&&!next.failure,"audit_input",0,"只能比较具备完整收件的成绩");
  const base=previous.meet.attempts.all(heat);
  const after=next.meet.attempts.all(heat);
  const rows=base.map((run,i)=>outcome(run,after[i])).filter(result=>result.change.length);
  return {heat,previous:previous.sha256,next:next.sha256,changes:rows};
}

export function scoreCard(replay:Replayed,heat:string){
  const enrolled=replay.meet.attempts.all(heat);
  const entries=enrolled.flatMap(run=>{
    if(run.status!=="finished"||!run.ruling) return [];
    return [{bib:run.bib,millis:run.elapsed!,verdict:run.ruling.proof}];
  }).sort((a,b)=>a.millis-b.millis||order(a.bib,b.bib));
  const blocks=[];
  let current:{first:number;time:number;bib:string[]} | undefined;
  for(const result of entries){
    if(!current||result.millis!==current.time){
      current={first:(current?current.first+current.bib.length:1),time:result.millis,bib:[]};
      blocks.push(current);
    }
    current.bib.push(result.bib);
  }
  return {heat,entries,groups:blocks.map(block=>({place:block.first,time:block.time,members:block.bib})),
    atLeastOneUnsettled:enrolled.some(row=>!row.ruling),hasPartialTape:replay.failure!==null};
}
