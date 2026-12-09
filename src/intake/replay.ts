import {TapeFault,requireThat} from "../format/frames.js";
import {event,json} from "../format/records.js";
import {Course} from "../race/course.js";
import {Meet} from "../race/meet.js";
import {RecoveryPlan,readRecovery} from "../race/recovery.js";
import {openInput,streamTape,unchanged,type StreamResult} from "./stream.js";

export interface Replayed extends StreamResult {
  meet:Meet;
}

export {unchanged};

async function readSmall(path:string,limit:number,faultCode:string){
  const file=await openInput(path);
  try{
    const before=await file.stat();
    requireThat(before.isFile()&&before.size<=limit,faultCode,0,"登记文件须为容量受限的普通文件");
    const buffer=Buffer.alloc(before.size+1);
    let length=0;
    while(length<buffer.length){
      const {bytesRead}=await file.read(buffer,length,buffer.length-length,length);
      if(!bytesRead) break;
      length+=bytesRead;
    }
    const contents=buffer.subarray(0,length);
    const after=await file.stat();
    requireThat(contents.length<=limit&&unchanged(before,after,contents.length),faultCode+"_changed",0,"文件在读取期间变更");
    let source:string;
    try{
      source=new TextDecoder("utf-8",{fatal:true}).decode(contents);
    }catch{
      throw new TapeFault(faultCode+"_utf8",0,"文件含无效文字");
    }
    return source;
  }finally{
    await file.close();
  }
}

export async function loadCourse(path:string){
  const source=await readSmall(path,1024*1024,"course_file");
  return new Course(json(source,0));
}

export async function loadRecovery(path:string,course:Course){
  const source=await readSmall(path,256*1024,"recovery_file");
  return new RecoveryPlan(readRecovery(json(source,0),course));
}

export async function replay(path:string,course:Course, chunk:number, diagnostic=false,
    plan:RecoveryPlan|null=null):Promise<Replayed>{
  const meet=new Meet(course,plan);
  const result=await streamTape(path,chunk,diagnostic,frame=>meet.apply(event(frame)));
  return {meet,...result};
}
