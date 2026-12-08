import {type RunView} from "./attempts.js";
import {type Meet} from "./meet.js";
import {order} from "../format/records.js";

interface Classified {
  bib:string;
  name:string;
  nation:string;
  group:string;
  time:number;
  rank:number;
}

function ranked(rows:Omit<Classified,"rank">[]){
  const ordered=[...rows].sort((a,b)=>a.time-b.time||order(a.bib,b.bib));
  let previous=-1;
  let rank=0;
  return ordered.map((row,index)=>{
    if(row.time!==previous){
      rank=index+1;
      previous=row.time;
    }
    return {...row,rank};
  });
}

function meta({bib,name,nation,group}:{bib:string;name:string;nation:string;group:string}){
  return {bib,name,nation,group};
}

function pending(run:RunView){
  return run.status==="waiting"||run.status==="on_course"||run.status==="awaiting_review";
}

export function heatResults(meet:Meet,heat:string, group?:string){
  const race=meet.course.heat(heat);
  const results=meet.attempts.all(heat).filter(run=>!group||meet.course.skier(run.bib).group===group);
  const finish=[];
  const other=[];
  for(const run of results){
    const skier=meta(meet.course.skier(run.bib));
    if(run.status==="finished"){
      finish.push({...skier,time:run.elapsed!,proof:run.ruling!.proof});
    }else{
      other.push({...skier,status:run.status,remaining:run.remaining,nextGate:run.nextGate,reason:run.ruling?.reason??null});
    }
  }
  return {heat:race.id,group:group??null,ranking:ranked(finish),other,
    complete:results.length>0&&results.every(run=>!pending(run))};
}

export function overall(meet:Meet, group?:string){
  const [first,second]=meet.course.heats;
  const finish=[];
  const other=[];
  const blockers=[];
  for(const skier of meet.course.skiers()){
    if(group&&group!==skier.group) continue;
    const a=meet.attempts.for(first.id,skier.bib);
    const b=skier.allowed.has(second.id)?meet.attempts.for(second.id,skier.bib):null;
    const person=meta(skier);
    if(a.status==="finished"&&b?.status==="finished"){
      finish.push({...person,time:a.elapsed!+b.elapsed!,heats:[a.elapsed,b.elapsed],proofs:[a.ruling!.proof,b.ruling!.proof]});
    }else{
      const firstPending=pending(a);
      const secondPending=a.status==="finished"&&b&&pending(b);
      if(firstPending||secondPending){
        blockers.push({bib:skier.bib,heat:firstPending?first.id:second.id,reason:firstPending?a.status:b!.status});
      }
      const status=a.status!=="finished"?a.status:b?.status??"not_entered";
      other.push({...person,status,first:a.status,second:b?.status??null});
    }
  }
  return {race:meet.course.meet,group:group??null,ranking:ranked(finish),other,blockers};
}

export function splitTimes(run:RunView){
  let start:number|undefined;
  let prior:number|undefined;
  return run.marks.map(mark=>{
    start??=mark.at;
    prior??=mark.at;
    const entry={gate:mark.gate,cumulative:mark.at-start,segment:mark.at-prior,origin:mark.proof,
      calibration:mark.calibration,device:mark.device};
    prior=mark.at;
    return entry;
  });
}

export function compareHeats(meet:Meet,first:string,second:string, bib:string){
  const a=splitTimes(meet.attempts.for(first,bib));
  const b=splitTimes(meet.attempts.for(second,bib));
  const gateTimes=new Map(b.map(row=>[row.gate,row]));
  const compared:Array<{gate:string;previous:number|null;next:number|null;delta:number|null;
    previousProof:typeof a[number]["origin"]|null;nextProof:typeof a[number]["origin"]|null}>=a.map(row=>{
    const other=gateTimes.get(row.gate);
    gateTimes.delete(row.gate);
    return {gate:row.gate,previous:row.cumulative,next:other?.cumulative??null,
      delta:other?other.cumulative-row.cumulative:null,
      previousProof:row.origin,nextProof:other?.origin??null};
  });
  for(const row of gateTimes.values()){
    compared.push({gate:row.gate,previous:null,next:row.cumulative,delta:null,
      previousProof:null,nextProof:row.origin});
  }
  return compared;
}
