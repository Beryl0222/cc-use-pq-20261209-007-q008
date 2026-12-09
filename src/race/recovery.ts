import {requireThat} from "../format/frames.js";
import {entries,fields,integer,key,text} from "../format/records.js";
import {type Course} from "./course.js";

export interface RecoveryEntry {
  device:string;
  powerLostAt:number;
  resumedAt:number;
  reason:string;
  authorizedBy:string;
}

export interface RecoveryNote {
  note:string;
  entries:RecoveryEntry[];
}

const timeLimit=2_000_000_000_001;

/**
 * 供电周期划分只依据已校验的恢复说明：周期 0 为首次供电，之后每条恢复说明
 * 开启下一个周期。正式时钟落在断电间隙内的读数无法归属，返回 -1 隔离。
 */
export class RecoveryPlan {
  private readonly byDevice=new Map<string,RecoveryEntry[]>();

  constructor(readonly source:RecoveryNote){
    const grouped=new Map<string,RecoveryEntry[]>();
    for(const entry of source.entries){
      const list=grouped.get(entry.device)??[];
      list.push(entry);
      grouped.set(entry.device,list);
    }
    for(const [device,list] of grouped){
      list.sort((a,b)=>a.powerLostAt-b.powerLostAt);
      for(let i=0;i<list.length;i++){
        if(i>0){
          requireThat(list[i-1].resumedAt<=list[i].powerLostAt,
            "recovery_order",0,"同一设备的断电恢复时段重叠或次序颠倒："+device);
        }
      }
      this.byDevice.set(device,list);
    }
  }

  has(device:string){
    return this.byDevice.has(device);
  }

  for(device:string):readonly RecoveryEntry[]{
    return this.byDevice.get(device)??[];
  }

  /** 该设备依据恢复说明允许存在的周期总数（首次供电加每次恢复）。 */
  cycles(device:string){
    return this.for(device).length+1;
  }

  /** 正式时钟毫秒归属的周期号；落入断电间隙返回 -1；无恢复说明的设备恒为 0。 */
  cycleAt(device:string,at:number):number{
    const list=this.byDevice.get(device);
    if(!list) return 0;
    if(at<list[0].powerLostAt) return 0;
    for(let i=0;i<list.length;i++){
      const entry=list[i]!;
      if(at>=entry.resumedAt){
        const next=list[i+1];
        if(!next||at<next.powerLostAt) return i+1;
      }
    }
    return -1;
  }
}

export function readRecovery(raw:unknown,course:Course):RecoveryNote{
  const row=fields(raw,["note","recoveries"]);
  const note=text(row.note,0,240);
  const list=entries(row.recoveries,64).map((item,at)=>{
    const entry=fields(item,["device","powerLostAt","resumedAt","reason","authorizedBy"],at);
    const device=key(entry.device,at);
    const registered=course.deviceOf(device);
    requireThat(registered,"recovery_device",at,"恢复说明指向未登记设备："+device);
    const authority=key(entry.authorizedBy,at);
    const official=course.deviceOf(authority);
    requireThat(official&&official.kind==="jury","recovery_authority",at,
      "恢复说明的授权方须为登记裁判设备："+authority);
    const powerLostAt=integer(entry.powerLostAt,0,timeLimit,at);
    const resumedAt=integer(entry.resumedAt,1,timeLimit,at);
    requireThat(powerLostAt<resumedAt,"recovery_interval",at,"断电时刻须早于恢复时刻");
    return {device,powerLostAt,resumedAt,reason:text(entry.reason,at,240),authorizedBy:authority};
  });
  requireThat(list.length,"recovery_empty",0,"恢复说明须至少包含一台设备的恢复依据");
  const seen=new Set<string>();
  for(const entry of list){
    const token=[entry.device,entry.powerLostAt,entry.resumedAt].join("/");
    requireThat(!seen.has(token),"recovery_repeat",0,"恢复说明包含重复的设备恢复时段");
    seen.add(token);
  }
  return {note,entries:list};
}
