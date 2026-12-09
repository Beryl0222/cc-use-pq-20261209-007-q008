import {constants,type Stats} from "node:fs";
import {open} from "node:fs/promises";
import {createHash} from "node:crypto";
import {FrameReader,TapeFault,maxTape,requireThat,type Frame} from "../format/frames.js";
import {integer} from "../format/records.js";

export interface TapeFailure {
  code:string;
  offset:number;
  message:string;
}

export function unchanged(before:Stats,after:Stats,bytes:number){
  return before.isFile()&&after.isFile()&&before.dev===after.dev&&before.ino===after.ino&&
    before.size===bytes&&after.size===bytes&&before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs;
}

export const openInput=(path:string)=>open(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);

export interface StreamResult {
  bytes:number;
  through:number;
  peakPayload:number;
  sha256:string;
  failure:TapeFailure|null;
}

/** 逐帧读取一份来件；帧级失败只在诊断模式下记录并停止解帧，其余字节仍计入摘要。 */
export async function streamTape(path:string,chunk:number,diagnostic:boolean,
    consume:(frame:Frame)=>void):Promise<StreamResult>{
  const chunkSize=integer(chunk,1,256*1024);
  const file=await openInput(path);
  try{
    const before=await file.stat();
    requireThat(before.isFile()&&before.size<=maxTape,"tape_file",0,"记录须为容量受限的普通文件");
    const buffer=Buffer.alloc(chunkSize);
    const digest=createHash("sha256");
    const reader=new FrameReader();
    let cursor=0;
    let failure:TapeFailure|null=null;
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
          reader.push(block,consume);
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
    return {bytes:cursor,through:reader.position,peakPayload:reader.peakPayload,
      sha256:digest.digest("hex"),failure};
  }finally{
    await file.close();
  }
}
