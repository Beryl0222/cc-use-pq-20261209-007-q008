import {type Replayed} from "../intake/replay.js";
import {type Receipt,requireThat} from "../format/frames.js";
import {integer,order,unique} from "../format/records.js";
import {splitTimes} from "../race/standings.js";

export function summary(replay:Replayed){
  const {meet,bytes,through,peakPayload,sha256,failure}=replay;
  const received=meet.history();
  const quarantine=meet.quarantine();
  return {meet:meet.course.meet,input:{bytes,through,peakPayload,sha256,failure},
    received:received.length,
    accepted:received.filter(row=>row.state==="accepted").length,
    repeated:received.filter(row=>row.state==="repeat").length,
    legacy:received.filter(row=>row.state==="legacy").length,
    quarantine:quarantine.length,
    quarantineReasons:[...new Set(quarantine.map(row=>row.reason))].sort(),
    devices:meet.devices(),heats:meet.course.heats.map(h=>{
      const counts:Record<string,number>={};
      for(const run of meet.attempts.all(h.id)){
        counts[run.status]=(counts[run.status]??0)+1;
      }
      return {heat:h.id,counts,
        quarantine:quarantine.filter(row=>row.heat===h.id).length};
    })};
}

export function runFile(replay:Replayed,heat:string,bib:string){
  const value=replay.meet.attempts.for(heat,bib);
  const track=splitTimes(value);
  const evidence=uniqueEvidence(track.flatMap(row=>[row.origin,row.calibration]).concat(value.ruling?[value.ruling.proof]:[]));
  const {marks,...rest}=value;
  return {run:rest,track,evidence,marks};
}

function uniqueEvidence(items:Receipt[]){
  const index=new Map<number,Receipt>();
  for(const receipt of items) index.set(receipt.from,receipt);
  return [...index.values()].sort((a,b)=>a.from-b.from);
}

export function reviewQueue(replay:Replayed,heat:string){
  const runs=replay.meet.attempts.all(heat);
  const waiting=[];
  const judges=[];
  for(const run of runs){
    switch(run.status){
      case "waiting":
        waiting.push(run.bib);
        break;
      case "on_course":
        waiting.push(run.bib);
        break;
      case "awaiting_review":
        judges.push({bib:run.bib,elapsed:run.elapsed,finish:run.marks.at(-1)!.proof});
        break;
    }
  }
  return {heat,waiting,judges,stations:replay.meet.attempts.next(heat)};
}

export function quarantineRows(replay:Replayed,heat?:string,group?:string){
  let rows=replay.meet.quarantine();
  if(heat) rows=rows.filter(row=>row.heat===heat);
  if(group) rows=rows.filter(row=>{
    if(row.kind==="clock") return false;
    return replay.meet.course.skier(row.bib).group===group;
  });
  return rows;
}

export function receiptPage(replay:Replayed,after:number,limit:number,device?:string){
  const begin=integer(after,0,replay.bytes);
  const maximum=integer(limit,1,200);
  const rows=replay.meet.history();
  let lo=0;
  let hi=rows.length;
  while(lo<hi){
    const mid=Math.floor((lo+hi)/2);
    if(rows[mid].proof.from<begin) lo=mid+1;
    else hi=mid;
  }
  const selected=[];
  let left=lo;
  for(;left<rows.length&&selected.length<maximum;left++){
    const item=rows[left];
    if(!device||device===item.device) selected.push(item);
  }
  return {items:selected,next:left<rows.length?rows[left].proof.from:null};
}

export function compare(first:Replayed,second:Replayed){
  requireThat(first.meet.course.digest===second.meet.course.digest,"comparison_course",0,"比较的来件须采用同一份登记");
  requireThat(!first.failure&&!second.failure,"comparison_input",0,"只能比较有完整收件记录的文件");
  const identity=(row:{device:string;seq:number;cycle:number})=>
    row.cycle===0?row.device+"/"+row.seq:row.device+"#"+row.cycle+"/"+row.seq;
  const indexed=(source:Replayed)=>unique(source.meet.history().filter(x=>x.state==="accepted"),identity,"comparison_identity");
  const a=indexed(first);
  const b=indexed(second);
  const items=[];
  for(const id of [...new Set([...a.keys(),...b.keys()])].sort(order)){
    const one=a.get(id);
    const two=b.get(id);
    if(!one||!two){
      items.push({id,change:one?"missing":"added",first:one?.proof??null,second:two?.proof??null});
    }else if(one.proof.channel!==two.proof.channel||one.proof.sha256!==two.proof.sha256){
      items.push({id,change:"different",first:one.proof,second:two.proof});
    }
  }
  return {first:first.sha256,second:second.sha256,items};
}
