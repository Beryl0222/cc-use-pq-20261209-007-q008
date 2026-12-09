import {readFile,stat} from "node:fs/promises";
import {maxTape,TapeFault,requireThat} from "./format/frames.js";
import {fields,integer,json,key,text} from "./format/records.js";
import {loadCourse,loadRecovery,replay} from "./intake/replay.js";
import {replayDesk} from "./intake/desk.js";
import {extract,within,writeNew} from "./intake/proof.js";
import {compareHeats,heatResults,overall} from "./race/standings.js";
import {compare,quarantineRows,receiptPage,reviewQueue,runFile,summary} from "./office/audit.js";
import {board,certify,preview,selection,verify} from "./office/notice.js";
import {pack} from "./intake/pack.js";
import {briefing,handoff,juryOffice} from "./office/officials.js";
import {resultAudit,scoreCard} from "./office/steward.js";
import {deviceWindow,groupClearance,stationReport} from "./office/stations.js";

const shared=["--course","--input","--chunk","--recovery"];
const publication=["--group","--heat","--reference"];
const commands:Record<string,string[]>={
  pack:["--output"],jury:["--request"],handoff:["--heat","--other-heat"],scorecard:["--heat"],audit:["--heat","--other"],
  intake:[],timeline:["--heat","--bib"],
  ranking:["--heat","--group"],next:["--heat"],
  stations:["--heat"],device:["--heat","--device"],
  groups:["--heat"],compare:["--other"],splits:["--heat","--other-heat","--bib"],
  receipts:["--device","--after","--limit"],locate:["--from","--to"],
  proof:["--request"],preview:publication,notice:[...publication,"--output"],
  board:[...publication,"--output"],verify:["--notice"],
  desk:["--inputs"],quarantine:["--heat","--group"]
};

const help=[
  "雪道计时复核站",
  "",
  "用法：npm start -- 命令 --course 赛道.json --input 计时.ski [--chunk 字节数]",
  "",
  "pack --output 计时.ski  把设备逐行导出转换成来件",
  "jury --request 复核请求.json  查阅指定裁判的材料",
  "handoff --heat 首轮 --other-heat 次轮  查阅次轮起跑资格",
  "scorecard --heat 轮次  查看同成绩的分组",
  "audit --heat 轮次 --other 来件  对照两份完整成绩",
  "intake  收件和失败位置",
  "timeline --heat 轮次 --bib 号码  门点进度和来件范围",
  "ranking [--heat 轮次] [--group 小组]  单轮或两轮成绩",
  "next --heat 轮次  门点提示与等待裁定的选手",
  "stations --heat 轮次  门点观测及设备汇总",
  "device --heat 轮次 --device 设备  校时及按时刻排序的计时",
  "groups --heat 轮次  小组的完成和待办",
  "splits --heat 轮次 --other-heat 另一轮 --bib 号码  两轮共有门点对照",
  "compare --other 来件  两份完整来件的设备序号对照",
  "receipts [--after 字节] [--limit 条数] [--device 设备]  收件翻页",
  "locate --from 字节 --to 字节  定位与区间相交的已收记录",
  "proof --request 请求.json  复查已收记录的原始内容",
  "preview --reference 名称 [--heat 轮次] [--group 小组]  签发前预览",
  "notice --reference 名称 [--heat 轮次] [--group 小组] --output 公告.json",
  "board --reference 名称 [--heat 轮次] [--group 小组] --output 公示.html",
  "verify --notice 公告.json  用原始计时和赛道复算公告",
  "desk --inputs 角色=文件,角色=文件 [--recovery 恢复说明.json]  多来源按供电周期合并收件",
  "quarantine [--heat 轮次] [--group 小组] [--recovery 恢复说明.json]  列出归属不明的读数与两份源范围",
  "（--recovery 为已校验的断电恢复说明；缺省时沿用单周期严格收件）"
].join("\n");

class Options {
  private readonly args=new Map<string,string>();

  constructor(raw:string[],allowed:string[]){
    for(let index=0;index<raw.length;index+=2){
      const tag=raw[index];
      const value=raw[index+1];
      requireThat(allowed.includes(tag)&&value&&!value.startsWith("--")&&!this.args.has(tag),
        "option",0,"选项无效、缺值或重复："+tag);
      this.args.set(tag,value);
    }
  }

  optional(tag:string){ return this.args.get(tag); }

  value(tag:string){
    const value=this.args.get(tag);
    requireThat(value,"option",0,"缺少 "+tag);
    return value;
  }

  identifier(tag:string){ return key(this.value(tag)); }

  optionalId(tag:string){
    const value=this.optional(tag);
    return value?key(value):undefined;
  }

  number(tag:string,lo:number,hi:number,fallback?:number){
    const value=this.optional(tag);
    if(value===undefined&&fallback!==undefined) return fallback;
    requireThat(value&&/^\d{1,12}$/.test(value),"option",0,"选项需要十进制非负整数："+tag);
    return integer(Number(value),lo,hi);
  }

  selected(){
    return selection({reference:text(this.value("--reference")),heat:this.optionalId("--heat")??null,
      group:this.optionalId("--group")??null});
  }
}

async function document(path:string,max=8*1024*1024){
  const info=await stat(path);
  requireThat(info.isFile()&&info.size<=max,"document",0,"请求或公告须为容量受限的文件");
  const raw=await readFile(path);
  requireThat(raw.length<=max,"document",0,"请求或公告超过容量");
  let decoded:string;
  try{
    decoded=new TextDecoder("utf-8",{fatal:true}).decode(raw);
  }catch{
    throw new TapeFault("document_utf8",0,"请求或公告包含非法文字");
  }
  return json(decoded,0);
}

export async function dispatch(command:string, raw:string[]){
  requireThat(Object.hasOwn(commands,command),"command",0,"未知命令："+command);
  const opts=new Options(raw,[...shared,...commands[command]]);
  const course=await loadCourse(opts.value("--course"));
  const path=opts.value("--input");
  const chunk=opts.number("--chunk",1,256*1024,8192);
  const diagnostic=new Set(["intake","timeline","next","stations","device","groups","receipts","locate","proof","preview","quarantine"]);
  const recoveryPath=opts.optional("--recovery");
  const plan=recoveryPath?await loadRecovery(recoveryPath,course):null;
  if(command==="pack"){
    const tape=await pack(path,course,plan);
    await writeNew(opts.value("--output"),tape.data);
    return {sha256:tape.sha256,rows:tape.rows,bytes:tape.bytes,quarantine:tape.quarantine};
  }
  if(command==="desk"){
    const raw=opts.value("--inputs");
    const inputs=raw.split(",").filter(part=>part.length).map(part=>{
      const split=part.indexOf("=");
      requireThat(split>0,"option",0,"--inputs 须为 角色=文件 的逗号列表");
      return {role:part.slice(0,split),path:part.slice(split+1)};
    });
    requireThat(plan,"recovery_missing",0,"desk 多来源收件必须提供恢复说明");
    const report=await replayDesk(course,plan,inputs,chunk,true);
    return {digest:report.digest,sources:report.sources.map(({path:file,...rest})=>rest),
      quarantine:report.quarantine};
  }
  const report=await replay(path,course,chunk,diagnostic.has(command),plan);
  const {meet}=report;
  switch(command){
    case "jury":
      return juryOffice(report,briefing(await document(opts.value("--request"),65536)));
    case "handoff":
      return handoff(report,opts.identifier("--heat"),opts.identifier("--other-heat"));
    case "scorecard":
      return scoreCard(report,opts.identifier("--heat"));
    case "audit":
      return resultAudit(report,await replay(opts.value("--other"),course,chunk),opts.identifier("--heat"));
    case "intake":
      return summary(report);
    case "timeline":
      return runFile(report,opts.identifier("--heat"),opts.identifier("--bib"));
    case "ranking":{
      const heat=opts.optionalId("--heat");
      const group=opts.optionalId("--group");
      return heat?heatResults(meet,heat,group):overall(meet,group);
    }
    case "next":
      return reviewQueue(report,opts.identifier("--heat"));
    case "stations":
      return stationReport(report,opts.identifier("--heat"));
    case "device":
      return deviceWindow(report,opts.identifier("--device"),opts.identifier("--heat"));
    case "groups":
      return groupClearance(report,opts.identifier("--heat"));
    case "splits":
      return compareHeats(meet,opts.identifier("--heat"),opts.identifier("--other-heat"),opts.identifier("--bib"));
    case "compare":
      return compare(report,await replay(opts.value("--other"),course,chunk));
    case "receipts":
      return receiptPage(report,opts.number("--after",0,maxTape,0),opts.number("--limit",1,200,30),opts.optionalId("--device"));
    case "locate":
      return within(report,opts.number("--from",0,maxTape),opts.number("--to",1,maxTape));
    case "proof":{
      const request=fields(await document(opts.value("--request"),65536),["receipts"]);
      return extract(path,report,request.receipts);
    }
    case "preview":
      return {result:preview(report,opts.selected()),failure:report.failure};
    case "notice":{
      const notice=certify(report,opts.selected());
      await writeNew(opts.value("--output"),JSON.stringify(notice,null,2)+"\n");
      return {digest:notice.digest,rows:notice.ranking.length};
    }
    case "board":{
      const note=board(report,opts.selected());
      await writeNew(opts.value("--output"),note.html+"\n");
      return {digest:note.digest,rows:note.rows};
    }
    case "verify":
      return verify(report,await document(opts.value("--notice")));
    case "quarantine":
      return {heat:opts.optionalId("--heat"),group:opts.optionalId("--group"),
        rows:quarantineRows(report,opts.optionalId("--heat")??undefined,
          opts.optionalId("--group")??undefined)};
    default:
      throw new TapeFault("command",0,"未知命令");
  }
}

const [command,...options]=process.argv.slice(2);
if(command===undefined||command==="--help"){
  console.log(help);
}else{
  try{
    const result=await dispatch(command,options);
    console.log(JSON.stringify(result,null,2));
  }catch(error){
    const message=error instanceof Error?error.message:String(error);
    if(error instanceof TapeFault){
      console.error(JSON.stringify({error:error.code,offset:error.offset,message}));
      process.exitCode=2;
    }else{
      console.error(JSON.stringify({error:"io",message}));
      process.exitCode=1;
    }
  }
}
