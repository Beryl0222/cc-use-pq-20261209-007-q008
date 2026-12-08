import {type Replayed} from "../intake/replay.js";
import {requireThat} from "../format/frames.js";
import {entries,fields,key,order,text,unique} from "../format/records.js";
import {runFile} from "./audit.js";

interface Brief {
  heat:string;
  label:string;
  officials:string[];
  bibs:string[];
}

export function briefing(raw:unknown):Brief{
  const row=fields(raw,["heat","label","officials","bibs"]);
  const officials=entries(row.officials,60).map(value=>key(value));
  const bibs=entries(row.bibs,1000).map(value=>key(value));
  requireThat(officials.length&&bibs.length,"jury_selection",0,"复核请求须含裁判和选手");
  unique(officials,value=>value,"jury_repeat");
  unique(bibs,value=>value,"bib_repeat");
  return {heat:key(row.heat),label:text(row.label),officials,bibs};
}

export function juryOffice(replay:Replayed,request:Brief){
  const heat=replay.meet.course.heat(request.heat);
  for(const official of request.officials){
    replay.meet.course.instrument(official,heat.id,"jury",undefined,0);
  }
  const nominated=new Set(request.officials);
  const accepted=[];
  const unsigned=[];
  const outside=[];
  for(const bib of request.bibs){
    const file=runFile(replay,heat.id,bib);
    if(file.run.ruling&&nominated.has(file.run.ruling.official)){
      accepted.push({
        bib,decision:file.run.ruling.decision,reason:file.run.ruling.reason,
        official:file.run.ruling.official,evidence:file.evidence,elapsed:file.run.elapsed
      });
    }else if(file.run.ruling){
      outside.push({bib,official:file.run.ruling.official,proof:file.run.ruling.proof});
    }else{
      const {elapsed,status,nextGate}=file.run;
      unsigned.push({bib,elapsed,status,nextGate,evidence:file.evidence});
    }
  }
  const groupSort=(a:{bib:string},b:{bib:string})=>order(a.bib,b.bib);
  return {heat:heat.id,label:request.label,officials:[...nominated].sort(order),accepted:accepted.sort(groupSort),
    unsigned:unsigned.sort(groupSort),outside:outside.sort(groupSort),tapeComplete:!replay.failure};
}

export function handoff(replay:Replayed,heatA:string,heatB:string){
  const first=replay.meet.course.heat(heatA);
  const second=replay.meet.course.heat(heatB);
  requireThat(first.order===1&&second.order===2,"handoff_heat",0,"须按先后轮次查阅起跑资格");
  const qualified=[];
  const pending=[];
  const closed=[];
  for(const applicant of replay.meet.course.skiers()){
    const result=replay.meet.attempts.for(first.id,applicant.bib);
    const target=applicant.allowed.has(second.id);
    const {name,bib,group}=applicant;
    if(target&&result.status==="finished"){
      const next=replay.meet.attempts.for(second.id,bib);
      qualified.push({name,bib,group,elapsed:result.elapsed,verdict:result.ruling!.proof,next:next.status});
    }else if(target&&!result.ruling){
      pending.push({name,bib,group,reason:result.status,next:result.nextGate});
    }else{
      closed.push({name,bib,group,reason:target?result.status:"not_entered",proof:result.ruling?.proof??null});
    }
  }
  qualified.sort((a,b)=>a.elapsed!-b.elapsed!||order(a.bib,b.bib));
  return {from:first.id,to:second.id,qualified,pending,closed};
}
