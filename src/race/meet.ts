import {type Receipt,requireThat,TapeFault} from "../format/frames.js";
import {type Event,order} from "../format/records.js";
import {Attempts} from "./attempts.js";
import {ClockBook} from "./clocks.js";
import {Course} from "./course.js";
import {type RecoveryPlan} from "./recovery.js";

interface CycleState {
  last:number;
  seen:Map<number,Receipt>;
  started:boolean;
}

export interface SourceRef {
  role:string;
  index:number;
  sha256:string;
}

export const soleSource:SourceRef={role:"input",index:0,sha256:""};

export interface Received {
  device:string;
  seq:number;
  heat:string;
  kind:Event["kind"];
  state:"accepted"|"repeat"|"legacy";
  cycle:number;
  source:SourceRef;
  proof:Receipt;
  original:Receipt;
}

export interface QuarantineRow {
  reason:string;
  device:string;
  seq:number;
  heat:string;
  bib:string;
  kind:Event["kind"];
  cycle:number|null;
  source:SourceRef;
  proof:Receipt;
  ranges:Array<{source:SourceRef;proof:Receipt}>;
}

interface HeldRow extends QuarantineRow {
  event:Event;
}

interface DeviceState {
  cycles:Map<number,CycleState>;
}

const blankCycle=():CycleState=>({last:0,seen:new Map(),started:false});

/** 可随后续来件补齐而消除的隔离原因；冲突类原因永不自动重放。 */
const retryable=new Set([
  "clock_missing","recovery_start",      // 周期或校时尚未补齐
  "seq_order",                           // 中间序号可能由旧文件补入
  "qualify","gate_sequence","split_time","heat_time", // 前置门点或前轮成绩可能稍后补齐
  "verdict_marks","verdict_started"      // 完整门点状态可能稍后补齐
]);

export class Meet {
  readonly attempts:Attempts;
  readonly clocks=new ClockBook();
  private readonly serials=new Map<string,DeviceState>();
  private readonly log:Received[]=[];
  private readonly held:HeldRow[]=[];

  constructor(readonly course:Course,readonly plan:RecoveryPlan|null=null){
    this.attempts=new Attempts(course);
  }

  private device(device:string){
    let state=this.serials.get(device);
    if(!state){
      state={cycles:new Map()};
      this.serials.set(device,state);
    }
    return state;
  }

  private cycleOf(device:string,cycle:number){
    const state=this.device(device);
    let current=state.cycles.get(cycle);
    if(!current){
      current=blankCycle();
      state.cycles.set(cycle,current);
    }
    return current;
  }

  private latestCycle(device:string){
    const state=this.device(device);
    let latest=-1;
    for(const cycle of state.cycles.keys()) latest=Math.max(latest,cycle);
    return latest;
  }

  /** 无恢复说明时保留原有的单周期严格序号语义。 */
  private applyLegacy(event:Event,source:SourceRef){
    const {device,seq,heat,kind,receipt}=event;
    const at=receipt.from;
    const state=this.cycleOf(device,0);
    const prior=state.seen.get(seq);
    const message={device,seq,heat,kind,cycle:0,source,proof:receipt};
    if(prior){
      requireThat(prior.sha256===receipt.sha256&&prior.channel===receipt.channel,
        "seq_conflict",at,"同一设备序号已有不同记录");
      this.log.push({...message,state:"repeat",original:prior});
      return;
    }
    requireThat(seq===state.last+1,"seq_order",at,"设备序号有跳跃或倒退");
    this.dispatch(event,0);
    state.last=seq;
    state.seen.set(seq,receipt);
    this.log.push({...message,state:"accepted",original:receipt});
  }

  private hold(reason:string,event:Event,cycle:number|null,source:SourceRef,
      ranges:QuarantineRow["ranges"]):HeldRow{
    const row:HeldRow={
      reason,device:event.device,seq:event.seq,heat:event.heat,bib:event.bib,kind:event.kind,
      cycle,source,proof:event.receipt,ranges,event
    };
    this.held.push(row);
    return row;
  }

  private openCycle(event:Event,source:SourceRef,cycle:number,reason:string,ranges:QuarantineRow["ranges"]){
    const {device,seq,receipt}=event;
    const state=this.device(device);
    requireThat(cycle<this.plan!.cycles(device),"recovery_unknown",receipt.from,
      "恢复说明没有授权该设备的下一个供电周期");
    requireThat(cycle===this.latestCycle(device)+1,reason,receipt.from,
      "供电周期必须按恢复说明依次开启");
    const registered=this.course.deviceOf(device);
    const expected=registered?.kind==="jury"?"verdict":"clock";
    if(event.kind!==expected||seq!==1){
      this.hold("recovery_start",event,cycle,source,ranges);
      return false;
    }
    try{
      if(event.kind==="clock"){
        this.course.instrument(device,event.heat,"sensor",undefined,receipt.from);
        this.clocks.define(event,cycle);
      }else{
        this.attempts.rule(event);
      }
    }catch(error){
      if(error instanceof TapeFault){
        this.hold(error.code,event,cycle,source,ranges);
        return false;
      }
      throw error;
    }
    const fresh=blankCycle();
    fresh.started=true;
    fresh.last=1;
    fresh.seen.set(1,receipt);
    state.cycles.set(cycle,fresh);
    this.log.push({device,seq:1,heat:event.heat,kind:event.kind,state:"accepted",
      cycle,source,proof:receipt,original:receipt});
    return true;
  }

  /** 依据校时窗反查脉冲所属周期；多周期同时命中则归属不明。 */
  private pulseCycle(event:Extract<Event,{kind:"pulse"}>,source:SourceRef):number|null{
    const {device,heat,receipt}=event;
    const state=this.device(device);
    const hits:number[]=[];
    for(const cycle of state.cycles.keys()){
      try{
        const calibrated=this.clocks.convert(event,cycle);
        if(this.plan!.cycleAt(device,calibrated.at)===cycle) hits.push(cycle);
      }catch(error){
        if(!(error instanceof TapeFault&&error.code==="clock_missing")) throw error;
      }
    }
    if(hits.length===1) return hits[0]!;
    if(hits.length>1){
      const ranges=hits.map(cycle=>{
        const period=this.clocks.report().find(row=>row.device===device&&row.heat===heat&&row.cycle===cycle)!;
        return {source:this.origin(period.periods.at(-1)!.proof).source,proof:period.periods.at(-1)!.proof};
      });
      this.hold("clock_ambiguous",event,null,source,ranges);
    }
    return null;
  }

  /** 无恢复说明设备的脉冲：缺前置门点的旧信号允许稍后补齐后重放。 */
  private placeLegacyPulse(event:Extract<Event,{kind:"pulse"}>,source:SourceRef){
    const {device,seq,receipt}=event;
    const cycleState=this.cycleOf(device,0);
    const prior=cycleState.seen.get(seq);
    if(prior){
      if(prior.sha256!==receipt.sha256||prior.channel!==receipt.channel){
        this.hold("seq_conflict",event,0,source,[{source,proof:receipt},this.origin(prior)]);
        return;
      }
      const run=this.attempts.for(event.heat,event.bib);
      if(run.marks.some(mark=>mark.gate===event.gate)){
        this.log.push({device,seq,heat:event.heat,kind:"pulse",state:"repeat",
          cycle:0,source,proof:receipt,original:prior});
        return;
      }
      // 同文记录此前只占了序号、未落成门点：作为补送的旧信号补齐缺口
    }
    if(this.awaitQualification(event,source,0)) return;
    const gap=seq>cycleState.last+1;
    try{
      this.dispatch(event,0);
    }catch(error){
      if(error instanceof TapeFault){
        const previous=this.attempts.for(event.heat,event.bib).marks.at(-1);
        this.hold(error.code,event,0,source,
          previous?[{source,proof:receipt},this.origin(previous.proof)]
            :[{source,proof:receipt}]);
        return;
      }
      throw error;
    }
    if(prior){
      this.log.push({device,seq,heat:event.heat,kind:"pulse",state:"legacy",
        cycle:0,source,proof:receipt,original:receipt});
    }else if(gap){
      this.log.push({device,seq,heat:event.heat,kind:"pulse",state:"legacy",
        cycle:0,source,proof:receipt,original:receipt});
    }else{
      this.log.push({device,seq,heat:event.heat,kind:"pulse",state:"accepted",
        cycle:0,source,proof:receipt,original:receipt});
    }
    cycleState.last=Math.max(cycleState.last,seq);
    cycleState.seen.set(seq,receipt);
  }

  /** 次轮起跑前，前轮必须已裁定；未满足时按可重放原因隔离。 */
  private awaitQualification(event:Extract<Event,{kind:"pulse"}>,source:SourceRef,cycle:number){
    const heat=this.course.heat(event.heat,event.receipt.from);
    if(heat.order!==2||event.gate!=="Start") return false;
    const first=this.attempts.for(this.course.heats[0]!.id,event.bib);
    if(first.status==="finished") return false;
    this.hold("qualify",event,cycle,source,[{source,proof:event.receipt}]);
    return true;
  }

  private placePulse(event:Extract<Event,{kind:"pulse"}>,source:SourceRef){
    const {device,seq,receipt}=event;
    const state=this.device(device);
    if(seq===1){
      const next=this.latestCycle(device)+1;
      if(next<this.plan!.cycles(device)&&!state.cycles.has(next)){
        this.hold("recovery_start",event,next,source,[{source,proof:receipt}]);
        return;
      }
    }
    const cycle=this.pulseCycle(event,source);
    if(cycle===null){
      this.hold("clock_missing",event,null,source,[{source,proof:receipt}]);
      return;
    }
    const cycleState=state.cycles.get(cycle)!;
    const prior=cycleState.seen.get(seq);
    if(prior){
      if(prior.sha256!==receipt.sha256||prior.channel!==receipt.channel){
        this.hold("seq_conflict",event,cycle,source,[
          {source,proof:receipt},this.origin(prior),
        ]);
        return;
      }
      const run=this.attempts.for(event.heat,event.bib);
      if(run.marks.some(mark=>mark.gate===event.gate)){
        this.log.push({device,seq,heat:event.heat,kind:"pulse",state:"repeat",
          cycle,source,proof:receipt,original:prior});
        return;
      }
      // 同文记录此前只占了序号（曾因前置条件不足被隔离）：落到下方重放补齐门点
      if(this.awaitQualification(event,source,cycle)) return;
    }else{
      if(this.awaitQualification(event,source,cycle)) return;
    }
    const latest=this.latestCycle(device);
    if(cycle<latest){
      // 归属更早周期的补送信号：补建该周期缺失的门点，绝不触碰新周期已认可的进度
      const run=this.attempts.for(event.heat,event.bib);
      if(run.marks.some(mark=>mark.gate===event.gate)){
        cycleState.last=Math.max(cycleState.last,seq);
        cycleState.seen.set(seq,receipt);
        this.log.push({device,seq,heat:event.heat,kind:"pulse",state:"legacy",
          cycle,source,proof:receipt,original:receipt});
        return;
      }
      try{
        this.attempts.pulse(event,this.clocks.convert(event,cycle));
      }catch(error){
        if(error instanceof TapeFault){
          const previous=run.marks.at(-1);
          this.hold(error.code,event,cycle,source,
            previous?[{source,proof:receipt},this.origin(previous.proof)]
              :[{source,proof:receipt}]);
          return;
        }
        throw error;
      }
      this.clocks.observed(event,cycle);
      cycleState.last=Math.max(cycleState.last,seq);
      cycleState.seen.set(seq,receipt);
      this.log.push({device,seq,heat:event.heat,kind:"pulse",state:"legacy",
        cycle,source,proof:receipt,original:receipt});
      return;
    }
    const calibrated=this.clocks.convert(event,cycle);
    const run=this.attempts.for(event.heat,event.bib);
    const occupied=run.marks.find(mark=>mark.gate===event.gate);
    if(occupied){
      this.hold("reading_conflict",event,cycle,source,[
        {source,proof:receipt},this.origin(occupied.proof),
      ]);
      return;
    }
    try{
      this.attempts.pulse(event,calibrated);
    }catch(error){
      if(error instanceof TapeFault){
        const previous=run.marks.at(-1);
        this.hold(error.code,event,cycle,source,
          previous?[{source,proof:receipt},this.origin(previous.proof)]
            :[{source,proof:receipt}]);
        return;
      }
      throw error;
    }
    this.clocks.observed(event,cycle);
    cycleState.last=seq;
    cycleState.seen.set(seq,receipt);
    this.log.push({device,seq,heat:event.heat,kind:"pulse",state:"accepted",
      cycle,source,proof:receipt,original:receipt});
  }

  private placeClock(event:Extract<Event,{kind:"clock"}>,source:SourceRef){
    const {device,seq,receipt}=event;
    const formal=event.from+event.offset;
    const cycle=this.plan!.cycleAt(device,formal);
    if(cycle<0){
      this.hold("recovery_gap",event,null,source,[{source,proof:receipt}]);
      return;
    }
    const state=this.device(device);
    const started=state.cycles.get(cycle);
    if(!started||!started.started){
      this.openCycle(event,source,cycle,"recovery_order",[{source,proof:receipt}]);
      return;
    }
    const prior=started.seen.get(seq);
    if(prior){
      if(prior.sha256===receipt.sha256&&prior.channel===receipt.channel){
        this.log.push({device,seq,heat:event.heat,kind:"clock",state:"repeat",
          cycle,source,proof:receipt,original:prior});
        return;
      }
      this.hold("seq_conflict",event,cycle,source,[
        {source,proof:receipt},this.origin(prior)]);
      return;
    }
    const latest=this.latestCycle(device);
    if(cycle<latest){
      try{
        this.clocks.define(event,cycle);
      }catch(error){
        if(error instanceof TapeFault){
          this.hold(error.code,event,cycle,source,[{source,proof:receipt}]);
          return;
        }
        throw error;
      }
      started.last=Math.max(started.last,seq);
      started.seen.set(seq,receipt);
      this.log.push({device,seq,heat:event.heat,kind:"clock",state:"legacy",
        cycle,source,proof:receipt,original:receipt});
      return;
    }
    try{
      this.clocks.define(event,cycle);
    }catch(error){
      if(error instanceof TapeFault){
        this.hold(error.code,event,cycle,source,[{source,proof:receipt}]);
        return;
      }
      throw error;
    }
    started.last=seq;
    started.seen.set(seq,receipt);
    this.log.push({device,seq,heat:event.heat,kind:"clock",state:"accepted",
      cycle,source,proof:receipt,original:receipt});
  }

  private placeVerdict(event:Extract<Event,{kind:"verdict"}>,source:SourceRef){
    const {device,seq,receipt}=event;
    const state=this.device(device);
    const latest=this.latestCycle(device);
    if(latest<0){
      this.openCycle(event,source,0,"seq_order",[{source,proof:receipt}]);
      return;
    }
    for(const [cycle,cycleState] of state.cycles){
      const prior=cycleState.seen.get(seq);
      if(!prior) continue;
      if(prior.sha256===receipt.sha256&&prior.channel===receipt.channel){
        this.log.push({device,seq,heat:event.heat,kind:"verdict",state:"repeat",
          cycle,source,proof:receipt,original:prior});
        return;
      }
      this.hold("seq_conflict",event,cycle,source,[
        {source,proof:receipt},this.origin(prior)]);
      return;
    }
    const latestState=state.cycles.get(latest)!;
    if(seq===1&&!latestState.seen.has(1)&&this.plan!.cycles(device)>state.cycles.size){
      this.openCycle(event,source,latest+1,"seq_order",[{source,proof:receipt}]);
      return;
    }
    if(seq!==latestState.last+1){
      this.hold("seq_order",event,latest,source,[{source,proof:receipt}]);
      return;
    }
    try{
      this.attempts.rule(event);
    }catch(error){
      if(error instanceof TapeFault){
        const ruling=this.attempts.for(event.heat,event.bib).ruling;
        this.hold(error.code,event,latest,source,
          ruling?[{source,proof:receipt},this.origin(ruling.proof)]
            :[{source,proof:receipt}]);
        return;
      }
      throw error;
    }
    latestState.last=seq;
    latestState.seen.set(seq,receipt);
    this.log.push({device,seq,heat:event.heat,kind:"verdict",state:"accepted",
      cycle:latest,source,proof:receipt,original:receipt});
  }

  private origin(proof:Receipt){
    const found=this.log.find(row=>row.proof.from===proof.from&&row.proof.to===proof.to);
    return {source:found?.source??soleSource,proof};
  }

  private placeLegacyVerdict(event:Extract<Event,{kind:"verdict"}>,source:SourceRef){
    const {device,seq,receipt}=event;
    const cycleState=this.cycleOf(device,0);
    const prior=cycleState.seen.get(seq);
    if(prior){
      if(prior.sha256===receipt.sha256&&prior.channel===receipt.channel){
        this.log.push({device,seq,heat:event.heat,kind:"verdict",state:"repeat",
          cycle:0,source,proof:receipt,original:prior});
        return;
      }
      this.hold("seq_conflict",event,0,source,[{source,proof:receipt},this.origin(prior)]);
      return;
    }
    try{
      this.attempts.rule(event);
    }catch(error){
      if(error instanceof TapeFault){
        const ruling=this.attempts.for(event.heat,event.bib).ruling;
        this.hold(error.code,event,0,source,
          ruling?[{source,proof:receipt},this.origin(ruling.proof)]
            :[{source,proof:receipt}]);
        return;
      }
      throw error;
    }
    cycleState.last=Math.max(cycleState.last,seq);
    cycleState.seen.set(seq,receipt);
    this.log.push({device,seq,heat:event.heat,kind:"verdict",state:"accepted",
      cycle:0,source,proof:receipt,original:receipt});
  }

  private placeLegacyClock(event:Extract<Event,{kind:"clock"}>,source:SourceRef){
    const {device,seq,receipt}=event;
    const cycleState=this.cycleOf(device,0);
    const prior=cycleState.seen.get(seq);
    if(prior){
      if(prior.sha256===receipt.sha256&&prior.channel===receipt.channel){
        this.log.push({device,seq,heat:event.heat,kind:"clock",state:"repeat",
          cycle:0,source,proof:receipt,original:prior});
        return;
      }
      this.hold("seq_conflict",event,0,source,[{source,proof:receipt},this.origin(prior)]);
      return;
    }
    try{
      this.course.instrument(device,event.heat,"sensor",undefined,receipt.from);
      this.clocks.define(event,0);
    }catch(error){
      if(error instanceof TapeFault){
        this.hold(error.code,event,0,source,[{source,proof:receipt}]);
        return;
      }
      throw error;
    }
    cycleState.last=Math.max(cycleState.last,seq);
    cycleState.seen.set(seq,receipt);
    this.log.push({device,seq,heat:event.heat,kind:"clock",state:"accepted",
      cycle:0,source,proof:receipt,original:receipt});
  }

  private applyPlanned(event:Event,source:SourceRef){
    this.course.heat(event.heat,event.receipt.from);
    if(!this.plan!.has(event.device)){
      if(event.kind==="clock") this.placeLegacyClock(event,source);
      else if(event.kind==="verdict") this.placeLegacyVerdict(event,source);
      else this.placeLegacyPulse(event,source);
      this.reassess();
      return;
    }
    if(event.kind==="clock") this.placeClock(event,source);
    else if(event.kind==="verdict") this.placeVerdict(event,source);
    else this.placePulse(event,source);
    this.reassess();
  }

  /**
   * 新帧可能补开周期、补齐校时或前置进度：重放仍在隔离区且原因可消除的读数。
   * 每轮把全部可重放记录各试一次；只有隔离总数真正下降才算进展，再带新前置
   * 条件重扫，让门点依赖链依次解开。冲突类原因永不自动重放，因此必然终止。
   */
  private reassess(){
    let progressed=true;
    let guard=0;
    while(progressed){
      requireThat(guard++<this.held.length+2,"reassess_limit",0,"隔离重放轮次超出限制");
      progressed=false;
      const startCount=this.held.length;
      const candidates=[...this.held];
      for(const row of candidates){
        if(!retryable.has(row.reason)) continue;
        const index=this.held.findIndex(candidate=>candidate.proof.from===row.proof.from);
        if(index<0) continue;
        this.held.splice(index,1);
        if(row.event.kind==="clock") this.placeClock(row.event,row.source);
        else if(row.event.kind==="verdict") this.placeVerdict(row.event,row.source);
        else this.placePulse(row.event,row.source);
      }
      if(this.held.length<startCount) progressed=true;
    }
  }

  apply(event:Event,source:SourceRef=soleSource){
    const at=event.receipt.from;
    requireThat(this.log.length+this.held.length<75_000,"event_limit",at,"单次计时来件超过记录数限制");
    this.course.heat(event.heat,at);
    if(!this.plan){
      this.applyLegacy(event,source);
      return;
    }
    this.applyPlanned(event,source);
  }

  private dispatch(event:Event,cycle:number){
    if(event.kind==="clock"){
      this.course.instrument(event.device,event.heat,"sensor",undefined,event.receipt.from);
      this.clocks.define(event,cycle);
    }else if(event.kind==="verdict"){
      this.attempts.rule(event);
    }else{
      const time=this.clocks.convert(event,cycle);
      this.attempts.pulse(event,time);
      this.clocks.observed(event,cycle);
    }
  }

  history(){
    return [...this.log];
  }

  quarantine():QuarantineRow[]{
    return this.held.map(({event,...row})=>({...row}));
  }

  devices(){
    return [...this.serials].sort(([a],[b])=>order(a,b)).map(([id,record])=>{
      const latest=Math.max(...record.cycles.keys());
      const lastState=record.cycles.get(latest)!;
      return {
        id,last:lastState.last,
        unique:[...record.cycles.values()].reduce((sum,cycle)=>sum+cycle.seen.size,0),
        lastProof:lastState.seen.get(lastState.last),
        cycles:[...record.cycles.entries()].sort(([a],[b])=>a-b).map(([cycle,state])=>({
          cycle,last:state.last,unique:state.seen.size,started:state.started,
          lastProof:state.seen.get(state.last)
        }))
      };
    });
  }

  range(from:number,to:number,sourceRole?:string){
    const touched:Received[]=[];
    for(const row of this.log){
      // 多来源各自从零计偏移，按来源过滤时不能用全局偏移提前结束
      if(sourceRole===undefined&&row.proof.from>=to) break;
      if(row.proof.to>from&&(sourceRole===undefined||row.source.role===sourceRole)) touched.push(row);
    }
    return touched.filter(row=>row.proof.from<to);
  }

  heldRange(from:number,to:number,sourceRole?:string){
    return this.held.filter(row=>row.proof.to>from&&row.proof.from<to&&
      (sourceRole===undefined||row.source.role===sourceRole));
  }
}
