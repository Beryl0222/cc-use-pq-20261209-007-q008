import {hash,requireThat} from "../format/frames.js";
import {entries,fields,integer,key,order,text,unique} from "../format/records.js";

export interface Gate {
  id:string;
  minimum:number;
  maximum:number;
  label:string;
}

export interface Heat {
  id:string;
  label:string;
  order:number;
  opens:number;
  closes:number;
  gates:Gate[];
}

interface Device {
  id:string;
  permits:Map<string,Set<string>>;
  kind:"sensor"|"jury";
}

export interface Skier {
  bib:string;
  name:string;
  nation:string;
  group:string;
  allowed:Set<string>;
}

function gate(raw:unknown):Gate{
  const row=fields(raw,["id","label","minimum","maximum"]);
  const minimum=integer(row.minimum,0,100_000);
  return {
    id:key(row.id),label:text(row.label),minimum,
    maximum:integer(row.maximum,minimum,300_000)
  };
}

function heat(raw:unknown):Heat{
  const row=fields(raw,["id","label","opens","closes","order","gates"]);
  const opens=integer(row.opens,0,2_000_000_000_000);
  const gates=entries(row.gates,80).map(gate);
  requireThat(gates.length>=2&&gates[0].id==="Start"&&gates.at(-1)?.id==="Finish","gates",0,"赛道须包含起点和终点");
  requireThat(gates[0].minimum===0&&gates[0].maximum===0,"gate_origin",0,"起点不设置分段时长");
  requireThat(gates.slice(1).every(g=>g.minimum>0),"gate_order",0,"后续门点须有正行进时间");
  unique(gates,g=>g.id,"gate");
  return {id:key(row.id),label:text(row.label),opens,closes:integer(row.closes,opens+1,2_000_000_000_001),
    order:integer(row.order,1,2),gates};
}

function permits(raw:unknown, heats:Map<string,Heat>){
  const rows=entries(raw,2).map(raw=>{
    const row=fields(raw,["heat","gates"]);
    const heatId=key(row.heat);
    const heat=heats.get(heatId);
    requireThat(heat,"heat",0,"设备权限指向未知场次");
    const gateIds=entries(row.gates,80).map(id=>key(id));
    unique(gateIds,g=>g,"permit_gate");
    requireThat(gateIds.every(id=>heat.gates.some(g=>g.id===id)),"permit_gate",0,"设备权限指向未知门点");
    return {heat:heatId,gates:new Set(gateIds)};
  });
  return new Map([...unique(rows,r=>r.heat,"permit_heat")].map(([id,row])=>[id,row.gates]));
}

function device(raw:unknown, heats:Map<string,Heat>):Device {
  const row=fields(raw,["id","kind","permits"]);
  const {kind}=row;
  requireThat(kind==="sensor"||kind==="jury","device_type",0,"器材登记类型无效");
  const rules=permits(row.permits,heats);
  requireThat(rules.size,"permit_empty",0,"设备至少须覆盖一个场次");
  requireThat([...rules.values()].every(v=>kind==="jury"?!v.size:v.size>0),"device_permit",0,"门点权限只能分给计时设备");
  return {id:key(row.id),kind,permits:rules};
}

function skier(raw:unknown, heats:Map<string,Heat>):Skier {
  const row=fields(raw,["bib","name","nation","group","allowed"]);
  const allowed=entries(row.allowed,2).map(id=>key(id));
  unique(allowed,item=>item,"skier_heat");
  const all=[...heats.values()].sort((a,b)=>a.order-b.order);
  requireThat(allowed.length&&allowed.includes(all[0].id)&&allowed.every(id=>heats.has(id)),
    "entry",0,"选手须报名第一轮，且只能报名于登记场次");
  return {bib:key(row.bib),name:text(row.name),nation:key(row.nation),group:key(row.group),allowed:new Set(allowed)};
}

function canonicalDevices(devices:Iterable<Device>){
  return [...devices].sort((a,b)=>order(a.id,b.id)).map(d=>({
    id:d.id,kind:d.kind,permits:[...d.permits].sort(([a],[b])=>order(a,b))
      .map(([heat,gates])=>({heat,gates:[...gates].sort(order)}))
  }));
}

function canonicalSkier(value:Skier){
  return {...value,allowed:[...value.allowed].sort(order)};
}

export class Course {
  readonly meet:string;
  readonly heats:readonly Heat[];
  readonly digest:string;
  private readonly byHeat:Map<string,Heat>;
  private readonly byDevice:Map<string,Device>;
  private readonly byBib:Map<string,Skier>;

  constructor(raw:unknown){
    const record=fields(raw,["meet","heats","devices","skiers"]);
    this.meet=key(record.meet);
    this.heats=entries(record.heats,2).map(heat).sort((a,b)=>a.order-b.order);
    requireThat(this.heats.length===2&&this.heats[0].order===1&&this.heats[1].order===2&&
      this.heats[0].closes<=this.heats[1].opens,"heat_sequence",0,"两轮比赛顺序或时间段无效");
    this.byHeat=unique(this.heats,h=>h.id,"heat");
    const devices=entries(record.devices,500).map(row=>device(row,this.byHeat));
    this.byDevice=unique(devices,d=>d.id,"device");
    this.byBib=unique(entries(record.skiers,1000).map(row=>skier(row,this.byHeat)),s=>s.bib,"bib");
    requireThat(this.byBib.size,"roster",0,"须至少登记一位参赛者");
    for(const heat of this.heats){
      requireThat(devices.some(device=>device.kind==="jury"&&device.permits.has(heat.id)),
        "jury_missing",0,"每轮须有已登记裁判");
      for(const gate of heat.gates){
        requireThat(devices.some(device=>device.kind==="sensor"&&device.permits.get(heat.id)?.has(gate.id)),
          "gate_uncovered",0,"赛道门点缺少已登记设备");
      }
    }
    const skiers=this.skiers().map(canonicalSkier);
    this.digest=hash(JSON.stringify({meet:this.meet,heats:this.heats,devices:canonicalDevices(devices),skiers}));
  }

  skiers(){
    return [...this.byBib.values()].sort((a,b)=>order(a.bib,b.bib));
  }

  heat(id:string,at=0){
    const value=this.byHeat.get(id);
    requireThat(value,"heat_unknown",at,"未知场次");
    return value;
  }

  deviceOf(id:string){
    return this.byDevice.get(id)??null;
  }

  skier(bib:string,at=0){
    const value=this.byBib.get(bib);
    requireThat(value,"bib_unknown",at,"选手未报名");
    return value;
  }

  admit(heat:string,bib:string,at:number){
    const row=this.skier(bib,at);
    requireThat(row.allowed.has(heat),"bib_heat",at,"选手不在此轮起跑名单");
    return row;
  }

  instrument(id:string,heat:string,kind:Device["kind"],gate:string|undefined,at:number){
    const device=this.byDevice.get(id);
    requireThat(device&&device.kind===kind,"device_role",at,"设备没有此类记录权限");
    const permit=device.permits.get(heat);
    requireThat(permit&&(gate===undefined||permit.has(gate)),"device_gate",at,"设备未登记本场次或门点");
    return device;
  }
}
