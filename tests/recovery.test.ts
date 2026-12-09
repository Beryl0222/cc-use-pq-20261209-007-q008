import test from "node:test";
import assert from "node:assert/strict";
import {FrameReader} from "../src/format/frames.js";
import {event} from "../src/format/records.js";
import {Meet,soleSource} from "../src/race/meet.js";
import {blank} from "./fixture.js";
import {
  afterOutage,beforeOutage,oldMissing,oldRetransmit,outage,plan,recoveryNote,
  recoveryTape
} from "./recovery-fixture.js";
import {RecoveryPlan,readRecovery} from "../src/race/recovery.js";

function desk(rows:ReadonlyArray<{channel:number;record:unknown}>,
    meet:Meet,source=soleSource){
  const reader=new FrameReader();
  reader.push(recoveryTape(rows),frame=>meet.apply(event(frame),source));
  reader.finish();
  return meet;
}

function planned(){
  const course=blank();
  return new Meet(course,plan(course));
}

test("恢复说明字段、授权方与时段重叠都被严格校验",()=>{
  const course=blank();
  assert.throws(()=>readRecovery({note:"x"},course),{code:"fields"});
  const badAuthority=recoveryNote();
  badAuthority.recoveries[0]!.authorizedBy="Laser";
  assert.throws(()=>readRecovery(badAuthority,course),{code:"recovery_authority"});
  const unknown=recoveryNote();
  unknown.recoveries[0]!.device="Ghost";
  assert.throws(()=>readRecovery(unknown,course),{code:"recovery_device"});
  const backwards=recoveryNote();
  backwards.recoveries[0]!.resumedAt=1;
  assert.throws(()=>readRecovery(backwards,course),{code:"recovery_interval"});
  const empty=recoveryNote();
  (empty as {recoveries:unknown[]}).recoveries=[];
  assert.throws(()=>readRecovery(empty,course),{code:"recovery_empty"});
});

test("周期归属按恢复说明的正式时钟边界划分，断电间隙返回隔离周期",()=>{
  const p=plan(blank());
  assert.equal(p.cycleAt("Laser",1500),0);
  assert.equal(p.cycleAt("Laser",outage.powerLostAt),-1);
  assert.equal(p.cycleAt("Laser",12_000),-1);
  assert.equal(p.cycleAt("Laser",outage.resumedAt),1);
  assert.equal(p.cycleAt("Laser",20_000),1);
  assert.equal(p.cycleAt("Laser",outage.powerLostAt-1),0);
  assert.equal(p.cycleAt("Jury",99_999),0);
  assert.equal(p.cycles("Laser"),2);
});

test("恢复后的序号一被接受为新周期，旧门点与起跑时间保留",()=>{
  const meet=planned();
  desk(beforeOutage(),meet);
  desk(afterOutage(),meet);
  const states=meet.history().map(r=>[r.device,r.seq,r.state,r.cycle,r.kind]);
  assert.deepEqual(states.filter(r=>r[0]==="Laser"&&r[1]===1),
    [["Laser",1,"accepted",0,"clock"],["Laser",1,"accepted",1,"clock"]]);
  const first=meet.attempts.for("First","A12");
  const second=meet.attempts.for("Second","A12");
  assert.equal(first.status,"finished");
  assert.equal(second.status,"finished");
  assert.equal(first.elapsed,1200);
  assert.equal(second.elapsed,1900);
  assert.deepEqual(first.marks.map(m=>m.calibration.sha256===second.marks[0]!.calibration.sha256),
    [false,false,false]);
  const device=meet.devices().find(d=>d.id==="Laser")!;
  assert.equal(device.cycles.length,2);
  assert.deepEqual(device.cycles.map(c=>[c.cycle,c.last,c.unique]),[[0,4,4],[1,4,4]]);
  assert.equal(meet.quarantine().length,0);
});

test("重叠校时段由恢复说明的正式时钟边界唯一归属，不落到错误周期",()=>{
  const meet=planned();
  desk([{channel:3,record:{kind:"clock",device:"Laser",seq:1,heat:"First",bib:"Clock",
    offset:0,from:0,until:30_000}}],meet);
  desk([{channel:3,record:{kind:"clock",device:"Laser",seq:1,heat:"Second",bib:"Clock",
    offset:-14_000,from:29_000,until:30_000}}],meet);
  // tick 29500：周期 0 换算 29500 落在恢复后时段（与周期 0 不符）；周期 1 换算 15500 落在周期 1
  const pulse={channel:1,record:{kind:"pulse",device:"Laser",seq:2,heat:"Second",
    bib:"A12",gate:"Start",tick:29_500}};
  desk([pulse],meet);
  const held=meet.quarantine().find(q=>q.kind==="pulse");
  // 唯一归属到周期 1；因首轮尚未裁定而隔离，绝不错绑周期 0 的校时段
  assert.ok(held);
  assert.equal(held!.cycle,1);
  assert.equal(held!.reason,"qualify");
  assert.equal(meet.attempts.for("Second","A12").marks.length,0);
});

test("无恢复说明时恢复后的序号一仍按旧规则拒绝，行为不变",()=>{
  const meet=new Meet(blank());
  desk(beforeOutage(),meet);
  assert.throws(()=>desk(afterOutage(),meet),{code:"seq_conflict"});
});

test("校时按周期隔离：新周期脉冲不会错绑断电前的校时段",()=>{
  const meet=planned();
  desk(beforeOutage(),meet);
  const newClock=afterOutage()[0]!;
  desk([newClock],meet);
  const stray={channel:1,record:{kind:"pulse",device:"Laser",seq:2,heat:"Second",
    bib:"A12",gate:"Start",tick:12_000}};
  desk([stray],meet);
  const held=meet.quarantine();
  assert.equal(held.length,1);
  assert.equal(held[0]!.reason,"clock_missing");
  assert.equal(meet.attempts.for("Second","A12").status,"waiting");
  const report=meet.clocks.report().filter(r=>r.device==="Laser");
  assert.deepEqual(report.map(r=>r.cycle),[0,1]);
});

test("旧文件补到的未收信号记为遗留，不改变新周期已认可的门点",()=>{
  const meet=planned();
  // 现场只收到校时、起跑和蓝门，首轮裁判确认因门点不全先隔离；
  // 恢复后的次轮读数因首轮未裁定先全部隔离，等待前置条件补齐
  desk([beforeOutage()[0]!,beforeOutage()[1]!,beforeOutage()[2]!,beforeOutage()[4]!],meet);
  desk(afterOutage(),meet);
  assert.equal(meet.attempts.for("Second","A12").status,"waiting");
  // 旧文件补来蓝门重传与原本未收到的终点
  desk(oldMissing(),meet,{role:"oldfile",index:1,sha256:"old"});
  const history=meet.history().filter(r=>r.source.role==="oldfile");
  assert.deepEqual(history.map(r=>r.state),["repeat","legacy"]);
  assert.deepEqual(history.map(r=>r.cycle),[0,0]);
  const first=meet.attempts.for("First","A12");
  assert.equal(first.status,"finished");
  assert.deepEqual(first.marks.map(m=>[m.gate,m.tick]),[["Start",1500],["Blue",2000],["Finish",2700]]);
  // 前置条件补齐后，隔离的有效次轮读数经多轮重放全部成立，门点证据仍是恢复后的原件
  const secondAfter=meet.attempts.for("Second","A12");
  assert.equal(secondAfter.status,"finished");
  assert.deepEqual(secondAfter.marks.map(m=>m.tick),[15_100,16_000,17_000]);
  assert.deepEqual(secondAfter.marks.map(m=>m.device),["Laser","Laser","Laser"]);
  assert.equal(meet.quarantine().length,0);
});

test("无法满足赛道规则的读数始终隔离并留下原因与源范围，其他赛段照常完成",()=>{
  const meet=planned();
  desk(beforeOutage(),meet);
  desk(afterOutage(),meet);
  // 新周期里同序号蓝门的异文读数：按同号冲突隔离，并保留新件与原记录两份源范围
  const conflicting={channel:1,record:{kind:"pulse",device:"Laser",seq:3,heat:"Second",
    bib:"A12",gate:"Blue",tick:15_150}};
  desk([conflicting],meet,{role:"oldfile",index:1,sha256:"old"});
  const conflict=meet.quarantine().find(row=>row.reason==="seq_conflict");
  assert.ok(conflict);
  assert.equal(conflict!.bib,"A12");
  assert.equal(conflict!.ranges.length,2);

  // 同号且同文的重传只登记重复，不产生第二个门点
  const retransmit={channel:1,record:{kind:"pulse",device:"Laser",seq:3,heat:"Second",
    bib:"A12",gate:"Blue",tick:16_000}};
  desk([retransmit],meet,{role:"oldfile",index:1,sha256:"old"});
  assert.ok(meet.history().some(row=>row.state==="repeat"&&row.seq===3&&row.cycle===1));

  // 未占用序号却指向已被占用的门点：按读数冲突隔离，不覆盖已认可的门点
  const occupied={channel:1,record:{kind:"pulse",device:"Laser",seq:7,heat:"Second",
    bib:"A12",gate:"Blue",tick:16_500}};
  desk([occupied],meet,{role:"oldfile",index:1,sha256:"old"});
  const overlap=meet.quarantine().find(row=>row.reason==="reading_conflict");
  assert.ok(overlap);
  assert.equal(overlap!.ranges.length,2);

  const valid=meet.attempts.for("Second","A12");
  assert.equal(valid.status,"finished");
  assert.deepEqual(valid.marks.map(m=>m.tick),[15_100,16_000,17_000]);

  // 未占用门点但分段时长越界：按赛道分段规则隔离，不影响他人
  const starter={channel:1,record:{kind:"pulse",device:"Laser",seq:5,heat:"First",
    bib:"B21",gate:"Start",tick:1500}};
  const badSplit={channel:1,record:{kind:"pulse",device:"Laser",seq:6,heat:"First",
    bib:"B21",gate:"Blue",tick:1550}};
  desk([starter,badSplit],meet,{role:"oldfile",index:1,sha256:"old"});
  const split=meet.quarantine().find(row=>row.reason==="split_time");
  assert.ok(split);
  assert.equal(split!.bib,"B21");
  assert.equal(meet.attempts.for("Second","A12").status,"finished");
});

test("原记录重传只登记为重复，字节不同的同序号冲突进入隔离",()=>{
  const meet=planned();
  desk(beforeOutage(),meet);
  desk(afterOutage(),meet);
  desk(oldRetransmit(),meet,{role:"oldfile",index:1,sha256:"old"});
  const repeated=meet.history().filter(r=>r.source.role==="oldfile");
  assert.deepEqual(repeated.map(r=>[r.state,r.cycle]),[["repeat",0]]);
  const conflicting={channel:1,record:{kind:"pulse",device:"Laser",seq:2,heat:"First",
    bib:"A12",gate:"Start",tick:1700}};
  desk([conflicting],meet,{role:"oldfile",index:1,sha256:"old"});
  const held=meet.quarantine();
  assert.equal(held.length,1);
  assert.equal(held[0]!.reason,"seq_conflict");
  assert.equal(held[0]!.ranges.length,2);
  assert.notEqual(held[0]!.ranges[0]!.source.role,held[0]!.ranges[1]!.source.role);
  assert.equal(meet.attempts.for("First","A12").marks[0]!.tick,1500);
});

test("新周期里的同序号信号按校时归属，不与旧周期同号混淆",()=>{
  const meet=planned();
  desk(beforeOutage(),meet);
  desk(afterOutage(),meet);
  const again=afterOutage()[1]!;
  desk([again],meet);
  const repeats=meet.history().filter(r=>r.device==="Laser"&&r.seq===2);
  assert.deepEqual(repeats.map(r=>[r.state,r.cycle]),[["accepted",0],["accepted",1],["repeat",1]]);
  assert.equal(meet.attempts.for("Second","A12").marks.length,3);
});

test("落在断电间隙的校时不开启周期并被隔离，其他赛段继续工作",()=>{
  const meet=planned();
  desk(beforeOutage(),meet);
  const gapClock={channel:3,record:{kind:"clock",device:"Laser",seq:1,heat:"Second",
    bib:"Clock",offset:0,from:12_000,until:14_000}};
  desk([gapClock],meet);
  const held=meet.quarantine();
  assert.equal(held.length,1);
  assert.equal(held[0]!.reason,"recovery_gap");
  assert.equal(meet.devices().find(d=>d.id==="Laser")!.cycles.length,1);
  desk(afterOutage(),meet);
  assert.equal(meet.attempts.for("Second","A12").status,"finished");
});

test("恢复首帧不是校时序号一时拒绝开启周期，但隔离不影响后续确认",()=>{
  const meet=planned();
  desk(beforeOutage(),meet);
  const badStart={channel:1,record:{kind:"pulse",device:"Laser",seq:1,heat:"Second",
    bib:"A12",gate:"Start",tick:15_100}};
  desk([badStart],meet);
  assert.equal(meet.quarantine()[0]!.reason,"recovery_start");
  desk(afterOutage(),meet);
  assert.equal(meet.attempts.for("Second","A12").status,"finished");
});

test("读数归属无法确认时记录原因与两份源范围，其余赛段照常推进",()=>{
  const meet=planned();
  desk(beforeOutage(),meet);
  desk(afterOutage(),meet);
  const duplicateGate={channel:1,record:{kind:"pulse",device:"Laser",seq:5,heat:"Second",
    bib:"A12",gate:"Start",tick:15_200}};
  desk([duplicateGate],meet,{role:"oldfile",index:1,sha256:"old"});
  const held=meet.quarantine();
  assert.equal(held.length,1);
  assert.equal(held[0]!.reason,"reading_conflict");
  assert.equal(held[0]!.ranges.length,2);
  assert.deepEqual(held[0]!.ranges.map(r=>r.source.role),["oldfile","input"]);
  const other=meet.attempts.for("Second","A12");
  assert.equal(other.status,"finished");
  assert.equal(other.marks[0]!.tick,15_100);
});

test("同一设备第二次断电再恢复时开启第三周期，前两周期证据各自保留",()=>{
  const course=blank();
  const note=recoveryNote();
  note.recoveries.push({device:"Laser",powerLostAt:20_000,resumedAt:22_000,
    reason:"二次供电中断",authorizedBy:"Jury"});
  const multi=new RecoveryPlan(readRecovery(note,course));
  const meet=new Meet(course,multi);
  desk(beforeOutage(),meet);
  desk(afterOutage(),meet);
  const thirdClock={channel:3,record:{kind:"clock",device:"Laser",seq:1,heat:"Second",
    bib:"Clock",offset:0,from:22_000,until:40_000}};
  desk([thirdClock],meet);
  const device=meet.devices().find(d=>d.id==="Laser")!;
  assert.deepEqual(device.cycles.map(c=>c.cycle),[0,1,2]);
  assert.equal(multi.cycleAt("Laser",23_000),2);
  assert.equal(multi.cycleAt("Laser",21_000),-1);
  // 已确认的两轮成绩不受第三次周期开启影响
  assert.equal(meet.attempts.for("First","A12").status,"finished");
  assert.equal(meet.attempts.for("Second","A12").status,"finished");
});

test("任何读取切分都得到相同的周期归属结论",()=>{
  const bytes=recoveryTape([...beforeOutage(),...afterOutage()]);
  for(const cut of [1,7,8,40,bytes.length-1]){
    const meet=planned();
    const reader=new FrameReader();
    reader.push(bytes.subarray(0,cut),frame=>meet.apply(event(frame)));
    reader.push(bytes.subarray(cut),frame=>meet.apply(event(frame)));
    reader.finish();
    assert.equal(meet.quarantine().length,0,`切点 ${cut} 出现隔离`);
    assert.equal(meet.attempts.for("Second","A12").status,"finished",`切点 ${cut} 次轮未完成`);
    assert.deepEqual(meet.history().map(r=>r.state),
      ["accepted","accepted","accepted","accepted","accepted",
        "accepted","accepted","accepted","accepted","accepted"]);
  }
});

test("先读旧文件再读恢复后来件，归属与进度结论一致",()=>{
  const reversed=planned();
  desk(oldMissing(),reversed,{role:"oldfile",index:0,sha256:"old"});
  desk(beforeOutage(),reversed);
  desk(afterOutage(),reversed,{role:"live",index:1,sha256:"live"});
  const canonical=planned();
  desk(beforeOutage(),canonical);
  desk(afterOutage(),canonical);
  desk(oldMissing(),canonical,{role:"oldfile",index:1,sha256:"old"});
  // 顺序不同只影响旧信号先到那一刻的标签（accepted/legacy），最终状态一致
  assert.equal(reversed.quarantine().length,0);
  assert.equal(canonical.quarantine().length,0);
  for(const [heat,bib] of [["First","A12"],["Second","A12"]] as const){
    const a=reversed.attempts.for(heat,bib);
    const b=canonical.attempts.for(heat,bib);
    assert.equal(a.status,b.status);
    assert.equal(a.status,"finished");
    assert.deepEqual(a.marks.map(m=>[m.gate,m.tick,m.at]),b.marks.map(m=>[m.gate,m.tick,m.at]));
    assert.deepEqual(a.marks.map(m=>m.calibration.sha256),b.marks.map(m=>m.calibration.sha256));
  }
});
