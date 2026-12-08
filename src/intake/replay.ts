import {constants, type Stats} from "node:fs";
import {open} from "node:fs/promises";
import {createHash} from "node:crypto";
import {FrameReader,TapeFault,maxTape,requireThat} from "../format/frames.js";
import {event,integer,json} from "../format/records.js";
import {Course} from "../race/course.js";
import {Meet} from "../race/meet.js";

export interface Replayed {
  meet:Meet;
  bytes:number;
  through:number;
  peakPayload:number;
  sha256:string;
  failure:{code:string;offset:number;message:string}|null;
}

export function unchanged(before:Stats,after:Stats,bytes:number){
  return before.isFile()&&after.isFile()&&before.dev===after.dev&&before.ino===after.ino&&
    before.size===bytes&&after.size===bytes&&before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs;
}

const openInput=(path:string)=>open(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);

export async function loadCourse(path:string){
  const file=await openInput(path);
  try{
    const before=await file.stat();
    const limit=1024*1024;
    requireThat(before.isFile()&&before.size<=limit,"course_file",0,"赛道登记须为容量受限的普通文件");
    const buffer=Buffer.alloc(before.size+1);
    let length=0;
    while(length<buffer.length){
      const {bytesRead}=await file.read(buffer,length,buffer.length-length,length);
      if(!bytesRead) break;
      length+=bytesRead;
    }
    const contents=buffer.subarray(0,length);
    const after=await file.stat();
    requireThat(contents.length<=limit&&unchanged(before,after,contents.length),"course_changed",0,"赛道登记在读取期间变更");
    let source:string;
    try{
      source=new TextDecoder("utf-8",{fatal:true}).decode(contents);
    }catch{
      throw new TapeFault("course_utf8",0,"赛道登记含无效文字");
    }
    return new Course(json(source,0));
  }finally{
    await file.close();
  }
}

export async function replay(path:string,course:Course, chunk:number, diagnostic=false):Promise<Replayed>{
  const chunkSize=integer(chunk,1,256*1024);
  const file=await openInput(path);
  try{
    const before=await file.stat();
    requireThat(before.isFile()&&before.size<=maxTape,"tape_file",0,"记录须为容量受限的普通文件");
    const buffer=Buffer.alloc(chunkSize);
    const digest=createHash("sha256");
    const reader=new FrameReader();
    const meet=new Meet(course);
    let cursor=0;
    let failure:Replayed["failure"]=null;
    function remember(error:unknown){
      if(!diagnostic||!(error instanceof TapeFault)) throw error;
      failure={code:error.code,offset:error.offset,message:error.message};
    }
    for(;;){
      const {bytesRead}=await file.read(buffer,0,buffer.length,cursor);
      if(!bytesRead) break;
      cursor+=bytesRead;
      requireThat(cursor<=maxTape,"tape_growth",cursor,"计时来件超过容量");
      const block=buffer.subarray(0,bytesRead);
      digest.update(block);
      if(!failure){
        try{
          reader.push(block,raw=>meet.apply(event(raw)));
        }catch(error){
          remember(error);
        }
      }
    }
    const after=await file.stat();
    requireThat(unchanged(before,after,cursor),"tape_changed",cursor,"记录在读取期间变更");
    if(!failure){
      try{
        reader.finish();
      }catch(error){
        remember(error);
      }
    }
    return {meet,bytes:cursor,through:reader.position,peakPayload:reader.peakPayload,sha256:digest.digest("hex"),failure};
  }finally{
    await file.close();
  }
}
