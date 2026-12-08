import {createHash, timingSafeEqual} from "node:crypto";

const tag=Buffer.from([0x53,0x4b,0x31]);
const prefixSize=8;
const hashSize=32;
export const maxBody=8192;
export const maxTape=48*1024*1024;
export const hash=(data:string|Uint8Array)=>createHash("sha256").update(data).digest("hex");

export class TapeFault extends Error {
  constructor(readonly code:string, readonly offset:number, message:string) {
    super(message);
    this.name="TapeFault";
  }
}

export function requireThat(value:unknown, code:string, offset:number, message:string):asserts value {
  if(!value) throw new TapeFault(code,offset,message);
}

export interface Receipt {
  from:number;
  to:number;
  payloadFrom:number;
  payloadTo:number;
  sha256:string;
  channel:number;
}

export interface Frame {
  receipt:Receipt;
  text:string;
}

function prefix(count:number, channel:number){
  const block=Buffer.alloc(prefixSize);
  tag.copy(block);
  block[3]=channel;
  block.writeUInt32BE(count,4);
  return block;
}

function readPrefix(block:Buffer, position:number){
  requireThat(block.subarray(0,3).equals(tag),"frame_version",position,"记录格式标识无效");
  const channel=block[3];
  requireThat(channel>=1&&channel<=3,"frame_channel",position+3,"记录通道未登记");
  const count=block.readUInt32BE(4);
  requireThat(count>=2&&count<=maxBody,"frame_size",position+4,"记录正文长度越界");
  return {channel,count};
}

function sum(head:Uint8Array,payload:Uint8Array){
  return createHash("sha256").update(head).update(payload).digest();
}

export function encode(data:unknown,channel:number){
  const body=Buffer.from(JSON.stringify(data),"utf8");
  requireThat(channel===1||channel===2||channel===3,"frame_channel",3,"无法编码未知通道");
  requireThat(body.length>=2&&body.length<=maxBody,"frame_size",4,"记录正文长度越界");
  const head=prefix(body.length,channel);
  return Buffer.concat([head,body,sum(head,body)]);
}

const decoder=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});

export class FrameReader {
  private head=Buffer.alloc(prefixSize);
  private body=Buffer.alloc(maxBody);
  private tail=Buffer.alloc(hashSize);
  private used=0;
  private phase:"head"|"body"|"tail"="head";
  private count=0;
  private channel=0;
  private ended=false;
  private offset=0;
  private frameStart=0;
  private peak=0;

  get position(){ return this.offset; }
  get peakPayload(){ return this.peak; }

  private fill(target:Buffer, limit:number, data:Buffer, at:number){
    const size=Math.min(limit-this.used,data.length-at);
    data.copy(target,this.used,at,at+size);
    this.used+=size;
    this.offset+=size;
    return size;
  }

  push(data:Buffer, consume:(frame:Frame)=>void){
    requireThat(!this.ended,"frame_closed",this.offset,"本次读入已停止");
    let at=0;
    try {
      while(at<data.length){
        if(this.phase==="head"){
          at+=this.fill(this.head,prefixSize,data,at);
          if(this.used===prefixSize){
            const {count,channel}=readPrefix(this.head,this.frameStart);
            this.count=count;
            this.channel=channel;
            this.used=0;
            this.phase="body";
          }
        }else if(this.phase==="body"){
          at+=this.fill(this.body,this.count,data,at);
          this.peak=Math.max(this.used,this.peak);
          if(this.used===this.count){
            this.used=0;
            this.phase="tail";
          }
        }else{
          at+=this.fill(this.tail,hashSize,data,at);
          if(this.used===hashSize){
            const payload=this.body.subarray(0,this.count);
            requireThat(timingSafeEqual(this.tail,sum(this.head,payload)),"frame_digest",this.frameStart,"记录校验失败");
            const payloadFrom=this.frameStart+prefixSize;
            let text:string;
            try {
              text=decoder.decode(payload);
            }catch{
              throw new TapeFault("frame_utf8",payloadFrom,"记录正文含残缺或非法文字");
            }
            const receipt={
              from:this.frameStart,
              to:this.offset,
              payloadFrom,
              payloadTo:payloadFrom+this.count,
              sha256:hash(payload),
              channel:this.channel
            };
            this.phase="head";
            this.used=0;
            this.frameStart=this.offset;
            consume({receipt,text});
          }
        }
      }
    }catch(error){
      this.ended=true;
      throw error;
    }
  }

  finish(){
    requireThat(!this.ended,"frame_closed",this.offset,"本次读入已停止");
    this.ended=true;
    requireThat(this.phase==="head"&&this.used===0,"frame_partial",this.frameStart,"最后一条记录不完整");
  }
}
