import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {encode} from "../src/format/frames.js";
import {Course} from "../src/race/course.js";
import {RecoveryPlan,readRecovery} from "../src/race/recovery.js";

/**
 * 恢复演练的时刻安排（正式时钟毫秒）：
 *  首轮 First: 1000..10001，次轮 Second: 15000..30000
 *  Laser 在 10001..15000 之间短时断电，恢复后序号从 1 重新计数。
 */
export const outage={powerLostAt:10_002,resumedAt:15_000};

export function recoveryNote(){
  return {
    note:"Laser 分段计时器短时断电后恢复，序号从一开始",
    recoveries:[
      {device:"Laser",powerLostAt:outage.powerLostAt,resumedAt:outage.resumedAt,
        reason:"供电短时中断，设备重启",authorizedBy:"Jury"}
    ]
  };
}

export function plan(course:Course){
  return new RecoveryPlan(readRecovery(recoveryNote(),course));
}

/** 断电前：Laser 周期 0 的校时与 A12 首轮门点，随后裁判确认。 */
export function beforeOutage(){
  return [
    {channel:3,record:{kind:"clock",device:"Laser",seq:1,heat:"First",bib:"Clock",
      offset:0,from:0,until:10_002}},
    {channel:1,record:{kind:"pulse",device:"Laser",seq:2,heat:"First",bib:"A12",gate:"Start",tick:1500}},
    {channel:1,record:{kind:"pulse",device:"Laser",seq:3,heat:"First",bib:"A12",gate:"Blue",tick:2000}},
    {channel:1,record:{kind:"pulse",device:"Laser",seq:4,heat:"First",bib:"A12",gate:"Finish",tick:2700}},
    {channel:2,record:{kind:"verdict",device:"Jury",seq:1,heat:"First",bib:"A12",decision:"clear",
      reason:"现场核对通过"}}
  ];
}

/** 恢复后：Laser 周期 1 以新校时（序号 1）开场，覆盖次轮时刻。 */
export function afterOutage(){
  return [
    {channel:3,record:{kind:"clock",device:"Laser",seq:1,heat:"Second",bib:"Clock",
      offset:0,from:15_000,until:40_000}},
    {channel:1,record:{kind:"pulse",device:"Laser",seq:2,heat:"Second",bib:"A12",gate:"Start",tick:15_100}},
    {channel:1,record:{kind:"pulse",device:"Laser",seq:3,heat:"Second",bib:"A12",gate:"Blue",tick:16_000}},
    {channel:1,record:{kind:"pulse",device:"Laser",seq:4,heat:"Second",bib:"A12",gate:"Finish",tick:17_000}},
    {channel:2,record:{kind:"verdict",device:"Jury",seq:2,heat:"Second",bib:"A12",decision:"clear",
      reason:"次轮核对通过"}}
  ];
}

/** 旧文件里本来未送完的信号：A12 周期 0 的 Blue/Finish（时刻早于断电）。 */
export function oldMissing(){
  return [
    {channel:1,record:{kind:"pulse",device:"Laser",seq:3,heat:"First",bib:"A12",gate:"Blue",tick:2000}},
    {channel:1,record:{kind:"pulse",device:"Laser",seq:4,heat:"First",bib:"A12",gate:"Finish",tick:2700}}
  ];
}

/** 旧文件中的原记录重传：与已确认的周期 0 记录逐字节相同。 */
export function oldRetransmit(){
  return [
    {channel:1,record:{kind:"pulse",device:"Laser",seq:2,heat:"First",bib:"A12",gate:"Start",tick:1500}}
  ];
}

export const recoveryTape=(rows:ReadonlyArray<{record:unknown;channel:number}>)=>
  Buffer.concat(rows.map(row=>encode(row.record,row.channel)));

export async function inFolder<T>(run:(dir:string)=>Promise<T>){
  const dir=await mkdtemp(join(tmpdir(),"ski-recovery-"));
  try{
    return await run(dir);
  }finally{
    await rm(dir,{recursive:true,force:true});
  }
}

export async function file(dir:string,name:string,value:string|Uint8Array){
  const path=join(dir,name);
  await writeFile(path,value);
  return path;
}
