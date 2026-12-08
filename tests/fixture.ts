import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {encode} from "../src/format/frames.js";
import {Course} from "../src/race/course.js";

export function slope(){
  const gates=[
    {id:"Start",label:"起点",minimum:0,maximum:0},
    {id:"Blue",label:"蓝门",minimum:100,maximum:9000},
    {id:"Finish",label:"终点",minimum:100,maximum:9000}
  ];
  return {
    meet:"Crystal",
    heats:[
      {id:"First",label:"首轮",order:1,opens:1000,closes:10001,gates:structuredClone(gates)},
      {id:"Second",label:"次轮",order:2,opens:15000,closes:30000,gates:structuredClone(gates)}
    ],
    devices:[
      {id:"Laser",kind:"sensor",permits:[
        {heat:"First",gates:["Start","Blue","Finish"]},
        {heat:"Second",gates:["Start","Blue","Finish"]}
      ]},
      {id:"Backup",kind:"sensor",permits:[
        {heat:"First",gates:["Blue","Finish"]},
        {heat:"Second",gates:["Blue","Finish"]}
      ]},
      {id:"Jury",kind:"jury",permits:[{heat:"First",gates:[]},{heat:"Second",gates:[]}]},
      {id:"Chief",kind:"jury",permits:[{heat:"First",gates:[]},{heat:"Second",gates:[]}]}
    ],
    skiers:[
      {bib:"A12",name:"杨小雪",nation:"CN",group:"Open",allowed:["First","Second"]},
      {bib:"B21",name:"江冬青",nation:"CN",group:"Open",allowed:["First","Second"]},
      {bib:"C31",name:"岳初霜",nation:"CN",group:"Youth",allowed:["First"]}
    ]
  };
}

export const selection={reference:"水晶坡赛果",group:null,heat:null};
export const clock=(seq:number,heat="First",device="Laser",from=0,until=40_000,offset=0)=>({
  channel:3,record:{kind:"clock",device,seq,heat,bib:"Clock",offset,from,until}
});
export const pulse=(seq:number,bib:string,gate:string,tick:number,heat="First",device="Laser")=>({
  channel:1,record:{kind:"pulse",device,seq,heat,bib,gate,tick}
});
export const verdict=(seq:number,bib:string,decision:string,heat="First",device="Jury",reason="现场核对通过")=>({
  channel:2,record:{kind:"verdict",device,seq,heat,bib,decision,reason}
});

export const tape=(rows:ReadonlyArray<{record:unknown;channel:number}>)=>Buffer.concat(rows.map(row=>encode(row.record,row.channel)));
export const blank=()=>new Course(slope());

export function first(){
  return [
    clock(1),
    pulse(2,"A12","Start",1500),pulse(3,"A12","Blue",2000),pulse(4,"A12","Finish",2700),
    verdict(1,"A12","clear"),
    pulse(5,"B21","Start",3100),pulse(6,"B21","Blue",3700),pulse(7,"B21","Finish",4400),
    verdict(2,"B21","clear"),
    verdict(3,"C31","dns","First","Jury","未到起点")
  ];
}

export function complete(){
  return [
    ...first(),
    clock(8,"Second","Laser",14_900,40_000,100),
    pulse(9,"A12","Start",15100,"Second"),pulse(10,"A12","Blue",15700,"Second"),pulse(11,"A12","Finish",16600,"Second"),
    verdict(4,"A12","clear","Second"),
    pulse(12,"B21","Start",17100,"Second"),pulse(13,"B21","Blue",17600,"Second"),pulse(14,"B21","Finish",18500,"Second"),
    verdict(5,"B21","clear","Second")
  ];
}

export async function inFolder<T>(run:(dir:string)=>Promise<T>){
  const dir=await mkdtemp(join(tmpdir(),"ski-check-"));
  try{
    return await run(dir);
  }finally{
    await rm(dir,{recursive:true,force:true});
  }
}

export async function file(dir:string,name:string,value:string|Uint8Array){
  const path=join(dir,name);
  await writeFile(path,value);
  return path;
}
