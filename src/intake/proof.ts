import {constants} from "node:fs";
import {link,open,unlink} from "node:fs/promises";
import {randomUUID} from "node:crypto";
import {basename,dirname,join} from "node:path";
import {FrameReader,TapeFault,hash,type Frame,type Receipt,requireThat,maxBody} from "../format/frames.js";
import {entries,fields,integer,json} from "../format/records.js";
import {type Replayed,unchanged} from "./replay.js";

function hex(raw:unknown, at:number){
  requireThat(typeof raw==="string"&&/^[0-9a-f]{64}$/.test(raw),"digest",at,"摘要格式不正确");
  return raw;
}

function receipt(raw:unknown,length:number):Receipt{
  const row=fields(raw,["from","to","payloadFrom","payloadTo","channel","sha256"]);
  const from=integer(row.from,0,length);
  const to=integer(row.to,from+1,length);
  const payloadFrom=integer(row.payloadFrom,from,to);
  const payloadTo=integer(row.payloadTo,payloadFrom+1,to);
  requireThat(to-from<=maxBody+40,"proof_size",from,"证据范围超出单条记录限额");
  return {from,to,payloadFrom,payloadTo,channel:integer(row.channel,1,3),sha256:hex(row.sha256,from)};
}

export async function extract(path:string,replay:Replayed,raw:unknown,sourceRole?:string){
  const requested=entries(raw,128).map(row=>receipt(row,replay.bytes));
  const file=await open(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
  try{
    const before=await file.stat();
    requireThat(before.isFile()&&before.size===replay.bytes,"proof_file",0,"来件长度已变化，无法复查");
    const result=[];
    for(const item of requested){
      const data=Buffer.alloc(item.to-item.from);
      let filled=0;
      while(filled<data.length){
        const {bytesRead}=await file.read(data,filled,data.length-filled,item.from+filled);
        requireThat(bytesRead>0,"proof_file",item.from,"原件已截短");
        filled+=bytesRead;
      }
      const reader=new FrameReader();
      const frames:Frame[]=[];
      try{
        reader.push(data,p=>frames.push(p));
        reader.finish();
      }catch(error){
        if(error instanceof TapeFault) throw new TapeFault(error.code,error.offset+item.from,error.message);
        throw error;
      }
      requireThat(frames.length===1,"proof_count",item.from,"证据必须对应一条完整记录");
      const [frame]=frames;
      const {receipt:proof}=frame;
      requireThat(proof.to===data.length&&item.payloadFrom===item.from+proof.payloadFrom&&
        item.payloadTo===item.from+proof.payloadTo&&item.channel===proof.channel&&item.sha256===proof.sha256,
        "proof_mismatch",item.from,"证据的字节范围或摘要不符");
      const known=replay.meet.range(item.from,item.to,sourceRole).find(record=>
        record.proof.from===item.from&&record.proof.to===item.to&&record.proof.sha256===item.sha256&&record.proof.channel===item.channel);
      if(known){
        result.push({receipt:item,event:json(frame.text,item.payloadFrom),receiptStatus:known.state});
        continue;
      }
      const held=replay.meet.heldRange(item.from,item.to,sourceRole).find(row=>
        row.proof.from===item.from&&row.proof.to===item.to&&row.proof.sha256===item.sha256&&row.proof.channel===item.channel);
      requireThat(held,"proof_unreceived",item.from,"没有相应已接收记录");
      result.push({receipt:item,event:json(frame.text,item.payloadFrom),receiptStatus:"quarantine",
        quarantineReason:held.reason,ranges:held.ranges});
    }
    const after=await file.stat();
    requireThat(unchanged(before,after,replay.bytes),"proof_changed",0,"原件在证据复查期间变更");
    return result;
  }finally{
    await file.close();
  }
}

export async function writeNew(path:string, data:Uint8Array|string){
  const directory=dirname(path);
  const pending=join(directory,"."+basename(path)+"."+randomUUID()+".pending");
  const handle=await open(pending,"wx",0o600);
  try{
    try{
      await handle.writeFile(data);
      await handle.sync();
    }finally{
      await handle.close();
    }
    try{
      await link(pending,path);
    }catch(error){
      if((error as NodeJS.ErrnoException).code==="EEXIST") throw new TapeFault("output_taken",0,"目标报告已存在");
      throw error;
    }
    const parent=await open(directory,"r");
    try{
      await parent.sync();
    }finally{
      await parent.close();
    }
  }finally{
    await unlink(pending);
  }
}

export function seal(raw:unknown){
  return hash(JSON.stringify(raw));
}

export function within(replay:Replayed,from:number,to:number){
  requireThat(Number.isSafeInteger(from)&&Number.isSafeInteger(to)&&from>=0&&from<to&&to<=replay.bytes,
    "range",0,"请选择文件里的有效字节范围");
  return replay.meet.range(from,to).map(row=>({device:row.device,seq:row.seq,heat:row.heat,
    state:row.state,kind:row.kind,proof:row.proof,original:row.original}));
}
