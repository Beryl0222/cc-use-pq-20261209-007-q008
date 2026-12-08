import {type Receipt,requireThat} from "../format/frames.js";
import {type Event,order} from "../format/records.js";
import {Attempts} from "./attempts.js";
import {ClockBook} from "./clocks.js";
import {Course} from "./course.js";

interface Sequence {
  last:number;
  seen:Map<number,Receipt>;
}

export interface Received {
  device:string;
  seq:number;
  heat:string;
  kind:Event["kind"];
  state:"accepted"|"repeat";
  proof:Receipt;
  original:Receipt;
}

export class Meet {
  readonly attempts:Attempts;
  readonly clocks=new ClockBook();
  private readonly serials=new Map<string,Sequence>();
  private readonly log:Received[]=[];

  constructor(readonly course:Course){
    this.attempts=new Attempts(course);
  }

  apply(event:Event){
    const {device,seq,heat,kind,receipt}=event;
    const at=receipt.from;
    requireThat(this.log.length<75_000,"event_limit",at,"单次计时来件超过记录数限制");
    this.course.heat(heat,at);
    const state=this.serials.get(device)??{last:0,seen:new Map<number,Receipt>()};
    const prior=state.seen.get(seq);
    const message={device,seq,heat,kind,proof:receipt};
    if(prior){
      requireThat(prior.sha256===receipt.sha256&&prior.channel===receipt.channel,
        "seq_conflict",at,"同一设备序号已有不同记录");
      this.log.push({...message,state:"repeat",original:prior});
      return;
    }
    requireThat(seq===state.last+1,"seq_order",at,"设备序号有跳跃或倒退");
    if(kind==="clock"){
      this.course.instrument(device,heat,"sensor",undefined,at);
      this.clocks.define(event);
    }else if(kind==="verdict"){
      this.attempts.rule(event);
    }else{
      const time=this.clocks.convert(event);
      this.attempts.pulse(event,time);
      this.clocks.observed(event);
    }
    state.last=seq;
    state.seen.set(seq,receipt);
    this.serials.set(device,state);
    this.log.push({...message,state:"accepted",original:receipt});
  }

  history(){
    return [...this.log];
  }

  devices(){
    return [...this.serials].sort(([a],[b])=>order(a,b)).map(([id,record])=>({
      id,last:record.last,unique:record.seen.size,lastProof:record.seen.get(record.last)
    }));
  }

  range(from:number,to:number){
    const touched:Received[]=[];
    for(const row of this.log){
      if(row.proof.from>=to) break;
      if(row.proof.to>from) touched.push(row);
    }
    return touched;
  }
}
