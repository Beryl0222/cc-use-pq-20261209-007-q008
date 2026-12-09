import {createHash} from "node:crypto";
import {type Frame,requireThat} from "../format/frames.js";
import {event} from "../format/records.js";
import {Course} from "../race/course.js";
import {Meet,type SourceRef} from "../race/meet.js";
import type {Replayed} from "./replay.js";
import {streamTape} from "./stream.js";
import {RecoveryPlan} from "../race/recovery.js";

export interface DeskInput {
  role:string;
  path:string;
}

export interface DeskReport {
  meet:Meet;
  sources:Array<{role:string;index:number;path:string;bytes:number;sha256:string;
    through:number;failure:Replayed["failure"]}>;
  quarantine:ReturnType<Meet["quarantine"]>;
  digest:string;
}

const roleText=(raw:string)=>{
  requireThat(/^[A-Za-z0-9_-]{1,40}$/.test(raw),"desk_role",0,"来源角色名只能含字母数字、下划线或连字符");
  return raw;
};

/**
 * 多来源收件：每一份来件都带明确来源标识，逐帧解出后按恢复周期归入同一 Meet。
 * 来源顺序不影响归属结论；无法确认归属的读数进入隔离区并保留两份源范围，
 * 其余可确认赛段照常推进。
 */
export async function replayDesk(course:Course,plan:RecoveryPlan,inputs:DeskInput[],
    chunk:number,diagnostic:boolean):Promise<DeskReport>{
  requireThat(inputs.length>=1&&inputs.length<=8,"desk_inputs",0,"复核站收件来源数量须在 1 至 8 份之间");
  const roles=new Set<string>();
  for(const input of inputs){
    roleText(input.role);
    requireThat(!roles.has(input.role),"desk_role",0,"来源角色名重复："+input.role);
    roles.add(input.role);
  }
  const meet=new Meet(course,plan);
  const sources:DeskReport["sources"]=[];
  const combined=createHash("sha256");
  for(let index=0;index<inputs.length;index++){
    const input=inputs[index]!;
    const source:SourceRef={role:input.role,index,sha256:""};
    const result=await streamTape(input.path,chunk,diagnostic,(frame:Frame)=>meet.apply(event(frame),source));
    source.sha256=result.sha256;
    combined.update(Buffer.from(input.role+"\0"+result.sha256+"\0"));
    sources.push({role:input.role,index,path:input.path,...result});
  }
  return {meet,sources,quarantine:meet.quarantine(),digest:combined.digest("hex")};
}
