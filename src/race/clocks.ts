import {type Receipt,requireThat} from "../format/frames.js";
import {type Clock,type Pulse,order} from "../format/records.js";

interface Period {
  first:number;
  last:number;
  offset:number;
  proof:Receipt;
  cycle:number;
}

export interface Calibrated {
  at:number;
  clock:Receipt;
  cycle:number;
}

const indexKey=(device:string,heat:string)=>device+"/"+heat;
const cycleKey=(device:string,heat:string,cycle:number)=>indexKey(device,heat)+"#"+cycle;

export class ClockBook {
  private readonly windows=new Map<string,Period[]>();
  private readonly highwater=new Map<string,number>();

  define(event:Clock,cycle:number){
    const key=cycleKey(event.device,event.heat,cycle);
    const list=this.windows.get(key)??[];
    const last=list.at(-1);
    const at=event.receipt.from;
    requireThat(list.length<256,"clock_limit",at,"一台设备的校时段超过容量");
    requireThat(!last||last.last<=event.from,"clock_overlap",at,"校时有效段相交或顺序倒退");
    requireThat(event.from>(this.highwater.get(key)??-1),"clock_late",at,"校时不能修改已经接收的计时");
    requireThat(event.from+event.offset>=0&&Number.isSafeInteger(event.until+event.offset),
      "clock_domain",at,"校时后超出正式时钟范围");
    this.windows.set(key,[...list,{first:event.from,last:event.until,offset:event.offset,proof:event.receipt,cycle}]);
  }

  convert(pulse:Pulse,cycle:number):Calibrated{
    const key=cycleKey(pulse.device,pulse.heat,cycle);
    const list=this.windows.get(key)??[];
    let low=0;
    let high=list.length;
    while(low<high){
      const mid=Math.floor((low+high)/2);
      if(list[mid].first<=pulse.tick) low=mid+1;
      else high=mid;
    }
    const matching=list[low-1];
    requireThat(matching&&matching.last>pulse.tick,"clock_missing",pulse.receipt.from,
      "计时刻度不在恢复周期的有效校时段内");
    return {at:pulse.tick+matching.offset,clock:matching.proof,cycle};
  }

  observed(pulse:Pulse,cycle:number){
    const key=cycleKey(pulse.device,pulse.heat,cycle);
    this.highwater.set(key,Math.max(pulse.tick,this.highwater.get(key)??-1));
  }

  report(){
    return [...this.windows].sort(([a],[b])=>order(a,b)).map(([key,periods])=>{
      const [index]=key.split("#");
      const [device,heat]=index!.split("/");
      return {device:device!,heat:heat!,cycle:periods[0]!.cycle,
        through:this.highwater.get(key)??null,periods};
    });
  }
}
