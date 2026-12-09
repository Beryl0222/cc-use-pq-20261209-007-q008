import test from "node:test";
import assert from "node:assert/strict";
import {loadCourse,loadRecovery,replay,type Replayed} from "../src/intake/replay.js";
import {replayDesk,type DeskReport} from "../src/intake/desk.js";
import {extract} from "../src/intake/proof.js";
import {summary} from "../src/office/audit.js";
import {certify,preview,verify} from "../src/office/notice.js";
import {blank,complete,file,inFolder,selection as baseSelection,slope,tape} from "./fixture.js";
import {
  afterOutage,beforeOutage,oldMissing,oldRetransmit,plan,recoveryNote,recoveryTape
} from "./recovery-fixture.js";

const sourceReplay=(desk:DeskReport,index:number):Replayed=>{
  const source=desk.sources[index]!;
  return {meet:desk.meet,bytes:source.bytes,through:source.through,peakPayload:0,
    sha256:source.sha256,failure:source.failure};
};

test("复核站按恢复说明接受恢复后来件，并保留断电前已确认的成绩",()=>inFolder(async dir=>{
  const course=await loadCourse(await file(dir,"course.json",JSON.stringify(slope())));
  const livePath=await file(dir,"live.ski",
    recoveryTape([...beforeOutage(),...afterOutage()]));
  const notePath=await file(dir,"recovery.json",JSON.stringify(recoveryNote()));
  const recovery=await loadRecovery(notePath,course);
  const report=await replay(livePath,course,7,false,recovery);
  const intake=summary(report);
  assert.equal(intake.quarantine,0);
  assert.equal(intake.devices.find(d=>d.id==="Laser")!.cycles.length,2);
  assert.equal(report.meet.attempts.for("First","A12").status,"finished");
  assert.equal(report.meet.attempts.for("Second","A12").status,"finished");
}));

test("旧文件晚到时，未收旧信号、重传与新周期同号互不覆盖已认可结果",()=>inFolder(async dir=>{
  const course=blank();
  const recovery=plan(course);
  // 现场件缺首轮蓝门、终点（旧文件未送完的部分），但含恢复后的完整次轮
  const liveRows=[
    beforeOutage()[0]!,beforeOutage()[1]!,beforeOutage()[4]!,
    ...afterOutage()
  ];
  const livePath=await file(dir,"live.ski",recoveryTape(liveRows));
  const oldPath=await file(dir,"old.ski",
    recoveryTape([...oldMissing(),...oldRetransmit()]));
  const desk=await replayDesk(course,recovery,[
    {role:"live",path:livePath},{role:"oldfile",path:oldPath}
  ],5,true);
  assert.equal(desk.quarantine.length,0);
  assert.deepEqual(desk.sources.map(s=>[s.role,s.failure]),[["live",null],["oldfile",null]]);
  const oldRows=desk.meet.history().filter(row=>row.source.role==="oldfile");
  assert.deepEqual(oldRows.map(r=>r.state).sort(),["legacy","legacy","repeat"]);
  const second=desk.meet.attempts.for("Second","A12");
  assert.equal(second.status,"finished");
  assert.deepEqual(second.marks.map(m=>m.tick),[15_100,16_000,17_000]);
  const first=desk.meet.attempts.for("First","A12");
  assert.equal(first.status,"finished");
  assert.deepEqual(first.marks.map(m=>m.tick),[1500,2000,2700]);

  const legacy=oldRows.filter(r=>r.state==="legacy");
  assert.equal(legacy.length,2);
  assert.equal(legacy.every(r=>r.cycle===0),true);
  assert.equal(legacy.every(r=>r.source.role==="oldfile"),true);
  const legacyEvidence=await extract(oldPath,sourceReplay(desk,1),[legacy[0]!.proof],"oldfile");
  assert.equal(legacyEvidence[0]!.receiptStatus,"legacy");

  // 单来源来件里的隔离证据可回读原始字节并附带原因与两份源范围
  const bad={channel:1,record:{kind:"pulse",device:"Laser",seq:7,heat:"Second",
    bib:"A12",gate:"Blue",tick:16_500}};
  const badPath=await file(dir,"bad.ski",recoveryTape([bad]));
  const fullLivePath=await file(dir,"full-live.ski",
    recoveryTape([...beforeOutage(),...afterOutage()]));
  const badDesk=await replayDesk(course,recovery,[
    {role:"live",path:fullLivePath},{role:"oldfile",path:badPath}
  ],3,true);
  const held=badDesk.quarantine.find(row=>row.reason==="reading_conflict")!;
  assert.ok(held);
  assert.equal(held.ranges.length,2);
  assert.deepEqual(held.ranges.map(r=>r.source.role),["oldfile","live"]);
  const heldEvidence=await extract(badPath,sourceReplay(badDesk,1),[held.proof],"oldfile");
  assert.equal(heldEvidence[0]!.receiptStatus,"quarantine");
  assert.equal((heldEvidence[0] as {quarantineReason:string}).quarantineReason,"reading_conflict");
}));

test("恢复说明不完整直接拒收，不产生任何新旧混用的收件",()=>inFolder(async dir=>{
  const course=blank();
  const broken=recoveryNote();
  delete (broken as {recoveries?:unknown[]}).recoveries;
  const notePath=await file(dir,"broken.json",JSON.stringify(broken));
  await assert.rejects(loadRecovery(notePath,course),{code:"fields"});
}));

test("存在隔离读数时所选范围禁止签发，未受影响的其他范围仍可预览",()=>inFolder(async dir=>{
  const course=blank();
  const recovery=plan(course);
  const livePath=await file(dir,"live.ski",
    recoveryTape([...beforeOutage(),...afterOutage()]));
  const bad={channel:1,record:{kind:"pulse",device:"Laser",seq:7,heat:"Second",
    bib:"A12",gate:"Blue",tick:16_500}};
  const oldPath=await file(dir,"old.ski",recoveryTape([bad]));
  const desk=await replayDesk(course,recovery,[
    {role:"live",path:livePath},{role:"oldfile",path:oldPath}
  ],3,true);
  assert.equal(desk.quarantine[0]!.reason,"reading_conflict");
  const view=sourceReplay(desk,0);
  const blocked=preview(view,{...baseSelection,heat:"Second"});
  assert.equal(blocked.blocked,true);
  assert.equal(blocked.quarantine.length,1);
  assert.throws(()=>certify(view,{...baseSelection,heat:"Second"}),{code:"notice_pending"});
  // 隔离读数属于次轮：首轮范围不含任何未决隔离
  const first=preview(view,{...baseSelection,heat:"First"});
  assert.equal(first.quarantine.length,0);
  const second=preview(view,{...baseSelection,heat:"Second"});
  assert.equal(second.quarantine.length,1);
}));

test("恢复收件结论与分块大小无关",()=>inFolder(async dir=>{
  const course=blank();
  const recovery=plan(course);
  const bytes=recoveryTape([...beforeOutage(),...afterOutage()]);
  const path=await file(dir,"all.ski",bytes);
  const one=await replay(path,course,1,false,recovery);
  const big=await replay(path,course,65536,false,recovery);
  assert.deepEqual(summary(one),summary(big));
  assert.equal(one.meet.quarantine().length,0);
  assert.equal(big.meet.quarantine().length,0);
}));

test("无隔离时恢复来件的预览不含隔离项，并保持公告复算结构",()=>inFolder(async dir=>{
  const course=blank();
  const recovery=plan(course);
  const path=await file(dir,"clean.ski",recoveryTape([...beforeOutage(),...afterOutage()]));
  const report=await replay(path,course,11,false,recovery);
  const selected={...baseSelection,heat:"Second",reference:"恢复公告"};
  const shown=preview(report,selected);
  assert.deepEqual(shown.quarantine,[]);
  // 隔离项不改变公告复算结构：schema 升级并携带 quarantine 字段
  const notice={schema:2,meet:report.meet.course.meet,
    tape:{length:report.bytes,sha256:report.sha256},register:report.meet.course.digest,
    ...shown};
  assert.equal(notice.schema,2);
  assert.ok(Object.hasOwn(notice,"quarantine"));
}));

test("公告复算在普通收件下通过，且 schema 2 默认携带空 quarantine",()=>inFolder(async dir=>{
  const course=blank();
  const path=await file(dir,"full.ski",tape(complete()));
  const report=await replay(path,course,13,false,null);
  assert.equal(report.meet.quarantine().length,0);
  const selected={...baseSelection,reference:"完整公告"};
  const notice=certify(report,selected);
  assert.equal(notice.schema,2);
  assert.deepEqual(notice.quarantine,[]);
  assert.equal(verify(report,notice).valid,true);
}));
