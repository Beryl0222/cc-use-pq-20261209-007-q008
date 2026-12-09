import {constants} from "node:fs";
import {open} from "node:fs/promises";
import {createHash} from "node:crypto";
import {encode,FrameReader,maxBody,maxTape,requireThat,TapeFault} from "../format/frames.js";
import {event,fields,json} from "../format/records.js";
import {type Course} from "../race/course.js";
import {Meet,soleSource} from "../race/meet.js";
import {unchanged} from "./stream.js";
import type {RecoveryPlan} from "../race/recovery.js";

const jsonLimit=8*1024*1024;
const linesLimit=75_000;

export async function pack(source:string,course:Course,plan:RecoveryPlan|null=null){
  const file=await open(source,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
  let read=0;
  let line=0;
  let bodyBytes=0;
  let pending=Buffer.alloc(0);
  const chunks:Buffer[]=[];
  const readback=new FrameReader();
  const meet=new Meet(course,plan);
  const digest=createHash("sha256");
  const textDecoder=new TextDecoder("utf-8",{fatal:true});
  function consume(raw:Buffer,offset:number){
    line++;
    requireThat(line<=linesLimit,"pack_count",offset,"设备文本行数过多");
    if(raw.at(-1)===13) raw=raw.subarray(0,-1);
    if(!raw.length) return;
    requireThat(raw.length<=maxBody+50,"pack_line",offset,"设备文本行太长");
    let decoded:string;
    try{
      decoded=textDecoder.decode(raw);
    }catch{
      throw new TapeFault("pack_utf8",offset,"设备文本含非 UTF-8 数据");
    }
    const row=fields(json(decoded,offset),["channel","record"],offset);
    requireThat(row.channel===1||row.channel===2||row.channel===3,"pack_channel",offset,"设备文本的通道无效");
    const next=encode(row.record,row.channel);
    bodyBytes+=next.length;
    requireThat(bodyBytes<=maxTape,"pack_size",offset,"生成的计时来件超过允许容量");
    readback.push(next,frame=>meet.apply(event(frame),soleSource));
    digest.update(next);
    chunks.push(next);
  }
  try{
    const before=await file.stat();
    requireThat(before.isFile()&&before.size<=jsonLimit,"pack_file",0,"设备导出须为容量受限的普通文件");
    const stream=file.createReadStream({autoClose:false,highWaterMark:32*1024,start:0});
    for await(const uptake of stream){
      const buffer=uptake as Buffer;
      read+=buffer.length;
      requireThat(read<=jsonLimit,"pack_file",read,"设备导出超过允许容量");
      let at=0;
      for(;;){
        const end=buffer.indexOf(10,at);
        if(end<0) break;
        const tail=buffer.subarray(at,end);
        const row=pending.length?Buffer.concat([pending,tail]):tail;
        consume(row,read-buffer.length+at-pending.length);
        pending=Buffer.alloc(0);
        at=end+1;
      }
      if(at<buffer.length){
        const remaining=buffer.subarray(at);
        requireThat(pending.length+remaining.length<=maxBody+51,"pack_line",read-remaining.length,"设备文本行太长");
        pending=Buffer.concat([pending,remaining]);
      }
    }
    const after=await file.stat();
    requireThat(unchanged(before,after,read),"pack_changed",read,"设备文本在读取期间变化");
    if(pending.length) consume(pending,read-pending.length);
    readback.finish();
    requireThat(chunks.length,"pack_empty",0,"文本没有完整计时记录");
    return {data:Buffer.concat(chunks),sha256:digest.digest("hex"),rows:chunks.length,bytes:bodyBytes,
      quarantine:meet.quarantine()};
  }finally{
    await file.close();
  }
}
