import {type Frame, type Receipt, TapeFault, requireThat} from "./frames.js";

export function fields(raw:unknown, keys:readonly string[], at=0){
  requireThat(raw!==null&&typeof raw==="object"&&!Array.isArray(raw),"shape",at,"需要一项记录对象");
  const item=raw as {[key:string]:unknown};
  requireThat(Object.keys(item).length===keys.length&&keys.every(key=>Object.hasOwn(item,key)),
    "fields",at,"记录字段与登记合同不一致");
  return item;
}

export function key(raw:unknown, at=0){
  requireThat(typeof raw==="string"&&/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(raw),"id",at,"编号格式无效");
  return raw;
}

export function text(raw:unknown, at=0, maximum=150){
  requireThat(typeof raw==="string"&&raw.trim()&&Array.from(raw).length<=maximum&&
    !/[\u0000-\u001f\u007f]/u.test(raw)&&raw.normalize("NFC")===raw,"text",at,"说明为空或不是有效文字");
  return raw;
}

export function integer(raw:unknown, minimum:number, maximum:number, at=0){
  requireThat(typeof raw==="number"&&Number.isSafeInteger(raw)&&raw>=minimum&&raw<=maximum,"number",at,"整数超出允许范围");
  return raw;
}

export function entries(raw:unknown, maximum:number, at=0){
  requireThat(Array.isArray(raw)&&raw.length<=maximum,"list",at,"清单不是数组或超过限制");
  return raw as unknown[];
}

export function unique<T>(list:readonly T[], identify:(item:T)=>string, label:string, at=0){
  const map=new Map<string,T>();
  for(const item of list){
    const id=identify(item);
    requireThat(!map.has(id),label,at,"列表包含重复编号");
    map.set(id,item);
  }
  return map;
}

export const order=(a:string,b:string)=>a<b?-1:a>b?1:0;

export function json(data:string, at:number):unknown{
  try{
    return JSON.parse(data);
  }catch{
    throw new TapeFault("json",at,"正文不是有效 JSON");
  }
}

interface Base {
  device:string;
  seq:number;
  heat:string;
  bib:string;
  receipt:Receipt;
}

export interface Pulse extends Base {
  kind:"pulse";
  gate:string;
  tick:number;
}

export interface Verdict extends Base {
  kind:"verdict";
  decision:"clear"|"dnf"|"dsq"|"dns";
  reason:string;
}

export interface Clock extends Base {
  kind:"clock";
  offset:number;
  from:number;
  until:number;
}

export type Event=Pulse|Verdict|Clock;

export function event(frame:Frame):Event{
  const {receipt}=frame;
  const at=receipt.payloadFrom;
  const value=json(frame.text,at) as {kind?:unknown}|null;
  const shared=["kind","device","seq","heat","bib"];
  const base=(row:Record<string,unknown>)=>({
    device:key(row.device,at),seq:integer(row.seq,1,2_000_000_000,at),
    heat:key(row.heat,at),bib:key(row.bib,at),receipt
  });
  switch(receipt.channel){
    case 1:{
      const row=fields(value,[...shared,"gate","tick"],at);
      requireThat(row.kind==="pulse","kind",at,"计时通道只收门点脉冲");
      return {...base(row),kind:"pulse",gate:key(row.gate,at),tick:integer(row.tick,0,2_000_000_000_000,at)};
    }
    case 2:{
      const row=fields(value,[...shared,"decision","reason"],at);
      const {decision}=row;
      requireThat(row.kind==="verdict","kind",at,"裁判通道只收确认结果");
      requireThat(decision==="clear"||decision==="dnf"||decision==="dsq"||decision==="dns",
        "decision",at,"裁判结果未知");
      return {...base(row),kind:"verdict",decision,reason:text(row.reason,at,240)};
    }
    case 3:{
      const row=fields(value,[...shared,"offset","from","until"],at);
      const from=integer(row.from,0,2_000_000_000_000,at);
      const until=integer(row.until,1,2_000_000_000_001,at);
      requireThat(row.kind==="clock"&&row.bib==="Clock","kind",at,"校时记录须使用设备校时通道");
      requireThat(from<until,"interval",at,"校时适用时间段无效");
      return {...base(row),kind:"clock",offset:integer(row.offset,-600_000,600_000,at),from,until};
    }
    default:
      throw new TapeFault("channel",at,"未知记录通道");
  }
}
