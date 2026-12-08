import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {compare,receiptPage,reviewQueue,runFile,summary} from "../src/office/audit.js";
import {deviceWindow,groupClearance,stationReport} from "../src/office/stations.js";
import {briefing,handoff,juryOffice} from "../src/office/officials.js";
import {resultAudit,scoreCard} from "../src/office/steward.js";
import {board,certify,preview,verify} from "../src/office/notice.js";
import {loadCourse,replay} from "../src/intake/replay.js";
import {extract,within,writeNew} from "../src/intake/proof.js";
import {pack} from "../src/intake/pack.js";
import {blank,clock,complete,file,first,inFolder,pulse,selection,slope,tape,verdict} from "./fixture.js";

test("接收、完整成绩、公告和原字节在不同分块下一致",()=>inFolder(async dir=>{
  const registration=await file(dir,"course.json",JSON.stringify(slope()));
  const path=await file(dir,"score.ski",tape(complete()));
  const course=await loadCourse(registration);
  const small=await replay(path,course,1);
  const large=await replay(path,course,4096);
  assert.deepEqual(summary(small),summary(large));
  const show=certify(small,selection);
  assert.deepEqual(show,certify(large,selection));
  assert.equal(verify(large,show).published,2);
  const details=runFile(small,"Second","A12");
  const evidence=await extract(path,large,details.evidence);
  assert.equal(details.track.length,3);
  assert.equal(evidence.length,5);
  assert.ok(evidence.some(row=>(row.event as {kind:string}).kind==="clock"));
  assert.ok(evidence.some(row=>(row.event as {kind:string}).kind==="verdict"));
  assert.ok(evidence.every(row=>row.receiptStatus==="accepted"));
  assert.equal(board(small,selection).digest,show.digest);
}));

test("残缺末帧可以诊断但拒绝发布",()=>inFolder(async dir=>{
  const data=tape(complete());
  const path=await file(dir,"truncated",data.subarray(0,data.length-4));
  const course=blank();
  await assert.rejects(replay(path,course,31),{code:"frame_partial"});
  const salvage=await replay(path,course,31,true);
  const another=await replay(path,course,1,true);
  assert.deepEqual(summary(salvage),summary(another));
  assert.equal(salvage.failure?.code,"frame_partial");
  assert.equal(salvage.meet.attempts.for("Second","B21").status,"awaiting_review");
  assert.equal(preview(salvage,selection).blocked,true);
  assert.throws(()=>certify(salvage,selection),{code:"notice_partial"});
  assert.equal(reviewQueue(salvage,"Second").judges[0].bib,"B21");
}));

test("文件完整仍可能没有可发布的选手范围",()=>inFolder(async dir=>{
  const path=await file(dir,"first",tape(first()));
  const report=await replay(path,blank(),54);
  assert.equal(preview(report,{...selection,heat:"First"}).blocked,false);
  assert.equal(certify(report,{...selection,heat:"First"}).ranking.length,2);
  assert.throws(()=>certify(report,selection),{code:"notice_pending"});
  assert.throws(()=>certify(report,{...selection,group:"Missing"}),{code:"group"});
  assert.equal(certify(report,{...selection,group:"Youth",heat:"First"}).ranking.length,0);
}));

test("公告依赖当时的原件和赛道并拒绝内容替换",()=>inFolder(async dir=>{
  const path=await file(dir,"input",tape(complete()));
  const report=await replay(path,blank(),101);
  const notice=certify(report,selection);
  const tampered=structuredClone(notice);
  tampered.ranking[0].rank=7;
  assert.throws(()=>verify(report,tampered),{code:"notice_digest"});
  const tuples=complete();
  const later=await file(dir,"repeat",tape([...tuples,tuples[0]]));
  const changed=await replay(later,blank(),7);
  assert.throws(()=>verify(changed,notice),{code:"notice_source"});
  const updated=slope();
  updated.heats[1].label="改名次轮";
  const second=await replay(path,await loadCourse(await file(dir,"new-course",JSON.stringify(updated))),34);
  assert.throws(()=>verify(second,notice),{code:"notice_course"});
  assert.equal(verify(report,notice).digest,notice.digest);
}));

test("证据只回读实际接收的对应字节区间",()=>inFolder(async dir=>{
  const data=tape(first());
  const path=await file(dir,"bytes",data);
  const report=await replay(path,blank(),17);
  const chosen=report.meet.history()[3].proof;
  assert.equal(within(report,chosen.from+1,chosen.to-1).length,1);
  assert.equal((await extract(path,report,[chosen]))[0].receipt.from,chosen.from);
  await assert.rejects(extract(path,report,[{...chosen,sha256:"1".repeat(64)}]),{code:"proof_mismatch"});
  const modified=Buffer.from(data);
  modified[chosen.payloadFrom]^=1;
  await file(dir,"bytes",modified);
  await assert.rejects(extract(path,report,[chosen]),{code:"frame_digest",offset:chosen.from});
  assert.throws(()=>within(report,chosen.to,chosen.from),{code:"range"});
}));

test("收件翻页按记录位置接续并可筛设备",()=>inFolder(async dir=>{
  const path=await file(dir,"full",tape(complete()));
  const report=await replay(path,blank(),11);
  const all=report.meet.history().filter(row=>row.device==="Laser");
  let offset=0;
  const accumulated=[];
  for(;;){
    const result=receiptPage(report,offset,3,"Laser");
    accumulated.push(...result.items);
    if(result.next===null) break;
    assert.ok(result.next>offset);
    offset=result.next;
  }
  assert.deepEqual(accumulated,all);
  assert.throws(()=>receiptPage(report,0,201),{code:"number"});
}));

test("比较不同来件只报告发生变化的序号和选手",()=>inFolder(async dir=>{
  const rows=complete();
  const differing=[...rows];
  differing[15]=pulse(12,"B21","Start",17200,"Second");
  const old=await replay(await file(dir,"old",tape(rows)),blank(),7);
  const next=await replay(await file(dir,"next",tape(differing)),blank(),19);
  const changes=compare(old,next);
  assert.deepEqual(changes.items.map(row=>[row.id,row.change]),[["Laser/12","different"]]);
  const audit=resultAudit(old,next,"Second");
  assert.equal(audit.changes[0].bib,"B21");
  assert.deepEqual(audit.changes[0].change,["elapsed","track"]);
  assert.equal(audit.changes[0].marks[0].gate,"Start");
  assert.equal(audit.changes.length,1);
}));

test("门点、校时、裁定与次轮资格各能回到真实记载",()=>inFolder(async dir=>{
  const rows=complete();
  const path=await file(dir,"full",tape(rows));
  const report=await replay(path,blank(),83);
  const stations=stationReport(report,"First");
  assert.deepEqual(stations.map(row=>row.recorded),[2,2,2]);
  assert.equal(stations[1].earliest?.bib,"A12");
  assert.equal(deviceWindow(report,"Laser","Second").pulses.length,6);
  assert.throws(()=>deviceWindow(report,"Backup","Second"),{code:"device_empty"});
  assert.deepEqual(groupClearance(report,"First").groups[1].closed,["C31"]);
  const jury=juryOffice(report,briefing({heat:"First",label:"赛后签收",officials:["Chief"],bibs:["A12","C31"]}));
  assert.equal(jury.accepted.length,0);
  assert.deepEqual(jury.outside.map(row=>row.bib),["A12","C31"]);
  assert.equal(handoff(report,"First","Second").qualified.length,2);
  assert.deepEqual(scoreCard(report,"First").groups.map(row=>row.place),[1,2]);
}));

test("设备文本从逐行导出转换时按顺序核查且拒绝坏行",()=>inFolder(async dir=>{
  const rows=complete();
  const text=rows.map(row=>JSON.stringify(row)).join("\r\n");
  const source=await file(dir,"device.txt",text);
  const produced=await pack(source,blank());
  assert.equal(produced.rows,rows.length);
  assert.deepEqual(produced.data,tape(rows));
  const path=await file(dir,"timing.ski",produced.data);
  assert.equal((await replay(path,blank(),917)).sha256,produced.sha256);
  const invalid=await file(dir,"wrong.txt",JSON.stringify(pulse(3,"A12","Blue",2000))+"\n");
  await assert.rejects(pack(invalid,blank()),{code:"seq_order"});
  const blankInput=await file(dir,"blank.txt","\n");
  await assert.rejects(pack(blankInput,blank()),{code:"pack_empty"});
}));

test("目标公告不可覆盖并能保存中文原字节",()=>inFolder(async dir=>{
  const path=await file(dir,"report",tape(first()));
  const report=await replay(path,blank(),1);
  const rendered=board(report,{...selection,heat:"First",reference:"预备 <首轮> & 通知"});
  assert.ok(rendered.html.includes("预备 &lt;首轮&gt; &amp; 通知"));
  const target=await file(dir,"already","固定材料");
  await assert.rejects(writeNew(target,rendered.html),{code:"output_taken"});
  assert.equal(await readFile(target,"utf8"),"固定材料");
  const destination=target+"-new";
  await writeNew(destination,rendered.html);
  assert.equal(await readFile(destination,"utf8"),rendered.html);
}));
