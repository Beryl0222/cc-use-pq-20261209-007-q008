import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {encode,FrameReader,maxBody,type Frame} from "../src/format/frames.js";
import {event} from "../src/format/records.js";
import {clock,first,pulse,tape,verdict} from "./fixture.js";

function read(bytes:Buffer,cuts:number[]){
  const frames:Frame[]=[];
  const reader=new FrameReader();
  let from=0;
  for(const to of [...cuts,bytes.length]){
    reader.push(bytes.subarray(from,to),result=>frames.push(result));
    from=to;
  }
  reader.finish();
  return {frames,through:reader.position,peak:reader.peakPayload};
}

function fault(bytes:Buffer,cuts:number[]){
  const reader=new FrameReader();
  const frames:Frame[]=[];
  let from=0;
  let error:unknown;
  try{
    for(const to of [...cuts,bytes.length]){
      reader.push(bytes.subarray(from,to),result=>frames.push(result));
      from=to;
    }
    reader.finish();
  }catch(caught){
    error=caught;
  }
  assert.ok(error&&typeof error==="object");
  const value=error as {code:string;offset:number};
  assert.throws(()=>reader.push(Buffer.from("x"),()=>{}),{code:"frame_closed"});
  return {code:value.code,offset:value.offset,frames,through:reader.position};
}

test("任意单个切点覆盖头、汉字和摘要",()=>{
  const bytes=tape([clock(1),pulse(2,"A12","Start",10),verdict(1,"A12","dns","First","Jury","因降雪未出发")]);
  const whole=read(bytes,[]);
  for(let cut=0;cut<=bytes.length;cut++){
    const actual=read(bytes,[cut]);
    assert.deepEqual(actual,whole);
  }
  const last=whole.frames.at(-1)!;
  assert.equal(event(last).kind,"verdict");
  assert.equal(last.receipt.to,bytes.length);
  const {payloadFrom,payloadTo}=last.receipt;
  assert.equal(bytes.subarray(payloadFrom,payloadTo).toString("utf8"),last.text);
  assert.equal(last.receipt.sha256,createHash("sha256").update(last.text).digest("hex"));
});

test("逐字节完整成绩和多条同一块一致",()=>{
  const bytes=tape(first());
  const incremental=read(bytes,[...bytes.keys()]);
  assert.deepEqual(incremental,read(bytes,[]));
  assert.equal(incremental.frames.length,10);
  assert.equal(incremental.through,bytes.length);
  assert.ok(incremental.peak>0&&incremental.peak<maxBody);
  for(let index=1;index<incremental.frames.length;index++){
    assert.equal(incremental.frames[index-1].receipt.to,incremental.frames[index].receipt.from);
  }
});

test("末帧缺头、缺正文或缺校验值始终保留前缀",()=>{
  const prefix=tape([clock(1)]);
  const last=tape([verdict(1,"A12","dns")]);
  for(const width of [1,7,18,last.length-1]){
    const bytes=Buffer.concat([prefix,last.subarray(0,width)]);
    const failure=fault(bytes,[]);
    assert.deepEqual(failure,fault(bytes,[...bytes.keys()]));
    assert.equal(failure.code,"frame_partial");
    assert.equal(failure.offset,prefix.length);
    assert.equal(failure.frames.length,1);
  }
});

test("校验失败和通道错误指向确切位置",()=>{
  const prefix=tape([clock(1)]);
  const data=Buffer.concat([prefix,tape([pulse(2,"A12","Start",1500)])]);
  data[data.length-3]^=1;
  const hash=fault(data,[...data.keys()]);
  assert.equal(hash.code,"frame_digest");
  assert.equal(hash.offset,prefix.length);
  assert.deepEqual(hash,fault(data,[]));
  data[prefix.length+3]=7;
  const wrongChannel=fault(data,[prefix.length+3,prefix.length+20]);
  assert.equal(wrongChannel.code,"frame_channel");
  assert.equal(wrongChannel.offset,prefix.length+3);
  data[prefix.length]=0;
  assert.equal(fault(data,[]).code,"frame_version");
});

test("超大报文在读入固定头后拒绝",()=>{
  const original=tape([clock(1)]);
  const data=Buffer.from(original);
  data.writeUInt32BE(maxBody+1,4);
  const issue=fault(data,[]);
  assert.equal(issue.code,"frame_size");
  assert.equal(issue.offset,4);
  assert.equal(issue.through,8);
  assert.deepEqual(issue.frames,[]);
});

test("合法校验和的非 UTF-8 正文报位置错误",()=>{
  const data=Buffer.from(encode({value:"茶"},1));
  const offset=data.indexOf(Buffer.from("茶"));
  assert.ok(offset>=8);
  data[offset+1]=0x20;
  createHash("sha256").update(data.subarray(0,data.length-32)).digest().copy(data,data.length-32);
  const issue=fault(data,[offset+1,offset+2]);
  assert.equal(issue.code,"frame_utf8");
  assert.equal(issue.offset,8);
  assert.deepEqual(issue,fault(data,[]));
});

test("多余字段和错误通道在解帧后拒绝",()=>{
  const clockRecord=clock(1);
  const misplaced=read(encode(clockRecord.record,2),[]).frames[0];
  assert.throws(()=>event(misplaced),{code:"fields"});
  const data=read(encode({...clockRecord.record,extra:true},3),[]).frames[0];
  assert.throws(()=>event(data),{code:"fields"});
  const original=read(encode({...clockRecord.record,until:0},3),[]).frames[0];
  assert.throws(()=>event(original),{code:"number"});
  assert.throws(()=>encode({},7),{code:"frame_channel"});
});

test("限制最大正文后按实际长度输出而不占用下一帧",()=>{
  const one=encode({blob:"x".repeat(maxBody-11)},1);
  const two=encode({blob:"终"},1);
  const data=Buffer.concat([one,two]);
  const {frames,peak}=read(data,[1,7,9,one.length-1,one.length+1]);
  assert.equal(frames.length,2);
  assert.equal(frames[1].receipt.from,one.length);
  assert.equal(peak,maxBody);
  assert.throws(()=>encode({blob:"x".repeat(maxBody)},1),{code:"frame_size"});
});
