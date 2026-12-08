import {type Receipt,requireThat} from "../format/frames.js";
import {type Clock,type Pulse,order} from "../format/records.js";

interface Period {
  first:number;
  last:number;
  offset:number;
  proof:Receipt;
}

export interface Calibrated {
  at:number;
  clock:Receipt;
}

const indexKey=(device:string,heat:string)=>device+"/"+heat;

export class ClockBook {
  private readonly windows=new Map<string,Period[]>();
  private readonly highwater=new Map<string,number>();

  define(event:Clock){
    const id=indexKey(event.device,event.heat);
    const list=this.windows.get(id)??[];
    const last=list.at(-1);
    const at=event.receipt.from;
    requireThat(list.length<256,"clock_limit",at,"一台设备的校时段超过容量");
    requireThat(!last||last.last<=event.from,"clock_overlap",at,"校时有效段相交或顺序倒退");
    requireThat(event.from>(this.highwater.get(id)??-1),"clock_late",at,"校时不能修改已经接收的计时");
    requireThat(event.from+event.offset>=0&&Number.isSafeInteger(event.until+event.offset),
      "clock_domain",at,"校时后超出正式时钟范围");
    this.windows.set(id,[...list,{first:event.from,last:event.until,offset:event.offset,proof:event.receipt}]);
  }

  convert(pulse:Pulse):Calibrated{
    const id=indexKey(pulse.device,pulse.heat);
    const list=this.windows.get(id)??[];
    let low=0;
    let high=list.length;
    while(low<high){
      const mid=Math.floor((low+high)/2);
      if(list[mid].first<=pulse.tick) low=mid+1;
      else high=mid;
    }
    const matching=list[low-1];
    requireThat(matching&&matching.last>pulse.tick,"clock_missing",pulse.receipt.from,"计时刻度不在任何校时段");
    return {at:pulse.tick+matching.offset,clock:matching.proof};
  }

  observed(pulse:Pulse){
    const id=indexKey(pulse.device,pulse.heat);
    this.highwater.set(id,Math.max(pulse.tick,this.highwater.get(id)??-1));
  }

  report(){
    return [...this.windows].sort(([a],[b])=>order(a,b)).map(([id,periods])=>{
      const [device,heat]=id.split("/");
      return {device,heat,through:this.highwater.get(id)??null,periods};
    });
  }
}
