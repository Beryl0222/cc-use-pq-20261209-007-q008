import {type Receipt,requireThat} from "../format/frames.js";
import {type Pulse,type Verdict} from "../format/records.js";
import {type Calibrated} from "./clocks.js";
import {type Course,type Heat} from "./course.js";

export interface Mark {
  gate:string;
  device:string;
  tick:number;
  at:number;
  proof:Receipt;
  calibration:Receipt;
}

export interface Ruling {
  decision:Verdict["decision"];
  reason:string;
  proof:Receipt;
  official:string;
}

interface Run {
  marks:Mark[];
  ruling:Ruling|null;
}

export type RunStatus="waiting"|"on_course"|"awaiting_review"|"finished"|"dnf"|"dns"|"dsq";

export interface RunView {
  bib:string;
  heat:string;
  status:RunStatus;
  marks:readonly Mark[];
  ruling:Ruling|null;
  elapsed:number|null;
  nextGate:string|null;
  remaining:number;
}

const empty:Run={marks:[],ruling:null};
const runKey=(heat:Heat,bib:string)=>heat.id+"/"+bib;

function view(heat:Heat,bib:string,run:Run):RunView{
  const {marks,ruling}=run;
  const complete=marks.length===heat.gates.length;
  const status:RunStatus=ruling?
    ruling.decision==="clear"?"finished":ruling.decision:
    complete?"awaiting_review":marks.length?"on_course":"waiting";
  return {
    heat:heat.id,bib,status,marks:[...marks],ruling,
    elapsed:complete?marks.at(-1)!.at-marks[0].at:null,
    nextGate:ruling?null:heat.gates[marks.length]?.id??null,
    remaining:Math.max(0,heat.gates.length-marks.length)
  };
}

export class Attempts {
  private readonly runs=new Map<string,Run>();

  constructor(readonly course:Course){}

  pulse(pulse:Pulse, time:Calibrated){
    const at=pulse.receipt.from;
    const heat=this.course.heat(pulse.heat,at);
    this.course.admit(pulse.heat,pulse.bib,at);
    this.course.instrument(pulse.device,pulse.heat,"sensor",pulse.gate,at);
    const id=runKey(heat,pulse.bib);
    const current=this.runs.get(id)??empty;
    requireThat(!current.ruling,"run_closed",at,"本轮成绩已经裁定");
    if(heat.order===2&&!current.marks.length){
      const first=this.for(this.course.heats[0].id,pulse.bib);
      requireThat(first.status==="finished","qualify",at,"未完成首轮裁定，不能接受第二轮起跑");
    }
    const gate=heat.gates[current.marks.length];
    requireThat(gate&&gate.id===pulse.gate,"gate_sequence",at,"门点信号与参赛者当前赛道进度不匹配");
    requireThat(heat.opens<=time.at&&time.at<heat.closes,"heat_time",at,"校时后计时落在比赛时间段之外");
    const prior=current.marks.at(-1);
    if(prior){
      const interval=time.at-prior.at;
      requireThat(gate.minimum<=interval&&interval<=gate.maximum,"split_time",at,"门点之间行进时长超出赛道界限");
    }
    const mark={gate:gate.id,device:pulse.device,tick:pulse.tick,at:time.at,
      proof:pulse.receipt,calibration:time.clock};
    this.runs.set(id,{ruling:null,marks:[...current.marks,mark]});
  }

  rule(event:Verdict){
    const at=event.receipt.from;
    const heat=this.course.heat(event.heat,at);
    this.course.admit(event.heat,event.bib,at);
    this.course.instrument(event.device,event.heat,"jury",undefined,at);
    const id=runKey(heat,event.bib);
    const current=this.runs.get(id)??empty;
    requireThat(!current.ruling,"verdict_duplicate",at,"本轮已有裁判结果");
    const complete=current.marks.length===heat.gates.length;
    switch(event.decision){
      case "clear":
        requireThat(complete,"verdict_marks",at,"未有全部门点，不能认定完整成绩");
        break;
      case "dns":
        requireThat(!current.marks.length,"verdict_started",at,"已有起跑记录，不能认定为未出发");
        break;
      case "dnf":
        requireThat(current.marks.length&&!complete,"verdict_finished",at,"未完赛须已起跑且未完整抵达终点");
        break;
      case "dsq":
        requireThat(current.marks.length,"verdict_marks",at,"无起跑记录，不能取消本轮成绩");
        break;
    }
    const ruling={decision:event.decision,reason:event.reason,proof:event.receipt,official:event.device};
    this.runs.set(id,{marks:current.marks,ruling});
  }

  for(heatId:string,bib:string){
    const heat=this.course.heat(heatId);
    this.course.admit(heatId,bib,0);
    return view(heat,bib,this.runs.get(runKey(heat,bib))??empty);
  }

  all(heatId:string){
    const heat=this.course.heat(heatId);
    return this.course.skiers().filter(skier=>skier.allowed.has(heat.id)).map(skier=>this.for(heat.id,skier.bib));
  }

  next(heatId:string){
    const expected=new Map<string,string[]>();
    for(const run of this.all(heatId)){
      if(run.nextGate){
        const bids=expected.get(run.nextGate)??[];
        bids.push(run.bib);
        expected.set(run.nextGate,bids);
      }
    }
    return this.course.heat(heatId).gates.map(gate=>({id:gate.id,label:gate.label,bibs:expected.get(gate.id)??[]}));
  }
}
