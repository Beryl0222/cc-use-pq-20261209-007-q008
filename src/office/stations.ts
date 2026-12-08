import {type Replayed} from "../intake/replay.js";
import {requireThat} from "../format/frames.js";
import {order} from "../format/records.js";

export function stationReport(replay:Replayed,heat:string){
  const lane=replay.meet.course.heat(heat);
  const observed=replay.meet.attempts.all(lane.id);
  return lane.gates.map(gate=>{
    const histogram=new Map<string,number>();
    const expected=[];
    const marks=[];
    for(const run of observed){
      const mark=run.marks.find(record=>record.gate===gate.id);
      if(mark){
        marks.push({bib:run.bib,at:mark.at,proof:mark.proof,device:mark.device});
        histogram.set(mark.device,(histogram.get(mark.device)??0)+1);
      }
      if(run.nextGate===gate.id) expected.push(run.bib);
    }
    marks.sort((a,b)=>a.at-b.at||order(a.bib,b.bib));
    return {gate:gate.id,label:gate.label,recorded:marks.length,waiting:expected,
      devices:[...histogram].sort(([a],[b])=>order(a,b)),earliest:marks[0]??null,latest:marks.at(-1)??null};
  });
}

export function deviceWindow(replay:Replayed,device:string,heat:string){
  replay.meet.course.heat(heat);
  const calibration=replay.meet.clocks.report().find(clock=>clock.device===device&&clock.heat===heat);
  const pulses=[];
  for(const run of replay.meet.attempts.all(heat)){
    for(const mark of run.marks){
      if(mark.device===device) pulses.push({bib:run.bib,gate:mark.gate,tick:mark.tick,
        time:mark.at,proof:mark.proof,calibration:mark.calibration});
    }
  }
  pulses.sort((a,b)=>a.tick-b.tick||a.proof.from-b.proof.from);
  requireThat(calibration||pulses.length,"device_empty",0,"在此轮没有收到对应设备的校时或门点记录");
  return {device,heat,calibration:calibration??null,pulses};
}

export function groupClearance(replay:Replayed,heat:string){
  const station=replay.meet.course.heat(heat);
  const groups=new Map<string,{flight:string;waiting:string[];complete:string[];closed:string[]}>();
  for(const run of replay.meet.attempts.all(heat)){
    const name=replay.meet.course.skier(run.bib).group;
    const current=groups.get(name)??{flight:name,waiting:[],complete:[],closed:[]};
    if(run.status==="finished"){
      current.complete.push(run.bib);
    }else if(run.ruling){
      current.closed.push(run.bib);
    }else{
      current.waiting.push(run.bib);
    }
    groups.set(name,current);
  }
  return {heat:station.id,groups:[...groups.values()].sort((a,b)=>order(a.flight,b.flight))};
}
