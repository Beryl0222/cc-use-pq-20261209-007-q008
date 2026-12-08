import test from "node:test";
import assert from "node:assert/strict";
import {Course} from "../src/race/course.js";
import {FrameReader} from "../src/format/frames.js";
import {event} from "../src/format/records.js";
import {Meet} from "../src/race/meet.js";
import {compareHeats,heatResults,overall,splitTimes} from "../src/race/standings.js";
import {slope,blank,clock,pulse,verdict,tape,first,complete} from "./fixture.js";

function state(rows:ReadonlyArray<{channel:number;record:unknown}>,meet=new Meet(blank())){
  const reader=new FrameReader();
  reader.push(tape(rows),frame=>meet.apply(event(frame)));
  reader.finish();
  return meet;
}

test("同一份登记的无关列表重排不影响指纹",()=>{
  const raw=slope();
  const copy=structuredClone(raw);
  copy.skiers.reverse();
  copy.devices.reverse();
  copy.heats.reverse();
  copy.devices[0].permits.reverse();
  assert.equal(new Course(raw).digest,new Course(copy).digest);
  copy.heats[0].gates[1].minimum++;
  assert.notEqual(new Course(raw).digest,new Course(copy).digest);
});

test("无门点设备或无裁判的场次登记不成立",()=>{
  const x=slope();
  x.devices=x.devices.filter(row=>row.kind!=="jury");
  assert.throws(()=>new Course(x),{code:"jury_missing"});
  const y=slope();
  y.devices[0].permits[0].gates=["Blue","Finish"];
  assert.throws(()=>new Course(y),{code:"gate_uncovered"});
  const z=slope();
  z.skiers[2].allowed=["Second"];
  assert.throws(()=>new Course(z),{code:"entry"});
});

test("合并统计只将完成并确认的两轮排进总榜",()=>{
  const meet=state(complete());
  const all=overall(meet);
  assert.deepEqual(all.ranking.map(({bib,time,rank})=>[bib,time,rank]),[["A12",2700,1],["B21",2700,1]]);
  assert.deepEqual(all.other.map(({bib,status})=>[bib,status]),[["C31","dns"]]);
  assert.deepEqual(all.blockers,[]);
  assert.equal(heatResults(meet,"First").complete,true);
  assert.deepEqual(heatResults(meet,"Second").ranking.map(row=>[row.rank,row.bib]),[[1,"B21"],[2,"A12"]]);
  assert.equal(overall(meet,"Youth").ranking.length,0);
});

test("等待确认、正在滑行和未起跑不能算完赛",()=>{
  const meet=state(first().slice(0,4));
  const firstRun=meet.attempts.for("First","A12");
  assert.equal(firstRun.status,"awaiting_review");
  assert.equal(firstRun.elapsed,1200);
  assert.equal(firstRun.nextGate,null);
  assert.equal(meet.attempts.for("First","B21").status,"waiting");
  assert.ok(overall(meet).blockers.some(block=>block.reason==="awaiting_review"));
  assert.equal(heatResults(meet,"First").ranking.length,0);
});

test("首轮尚未裁定时不接受第二轮起跑",()=>{
  const initial=[...first().slice(0,4),clock(5,"Second")];
  const meet=state(initial);
  assert.throws(()=>state([pulse(6,"A12","Start",17_000,"Second")],meet),{code:"qualify"});
  assert.equal(meet.attempts.for("Second","A12").status,"waiting");
  assert.equal(meet.devices().find(d=>d.id==="Laser")?.last,5);
  state([verdict(1,"A12","clear"),pulse(6,"A12","Start",17_000,"Second")],meet);
  assert.equal(meet.attempts.for("Second","A12").status,"on_course");
});

test("设备重复不生成第二次脉冲，字节不同的同号被拒绝",()=>{
  const open=pulse(2,"A12","Start",1500);
  const meet=state([clock(1),open,open]);
  assert.deepEqual(meet.history().map(r=>r.state),["accepted","accepted","repeat"]);
  assert.equal(meet.history()[2].original.sha256,meet.history()[1].proof.sha256);
  assert.equal(meet.attempts.for("First","A12").marks.length,1);
  assert.throws(()=>state([pulse(2,"A12","Start",1700)],meet),{code:"seq_conflict"});
  assert.throws(()=>state([pulse(4,"A12","Blue",1700)],meet),{code:"seq_order"});
  assert.equal(meet.devices()[0].last,2);
});

test("错误门点和时间界限拒收后不消耗序号",()=>{
  const meet=state([clock(1),pulse(2,"A12","Start",1500)]);
  assert.throws(()=>state([pulse(3,"A12","Finish",2500)],meet),{code:"gate_sequence"});
  assert.throws(()=>state([pulse(3,"A12","Blue",1510)],meet),{code:"split_time"});
  assert.throws(()=>state([pulse(3,"A12","Blue",10001)],meet),{code:"heat_time"});
  assert.equal(meet.attempts.for("First","A12").nextGate,"Blue");
  state([pulse(3,"A12","Blue",1800)],meet);
  assert.equal(meet.attempts.for("First","A12").nextGate,"Finish");
  assert.equal(meet.devices()[0].last,3);
});

test("补入第二个校时段不影响已出现的证据",()=>{
  const meet=state([clock(1,"First","Laser",1000,2500,-100),pulse(2,"A12","Start",1600)]);
  assert.throws(()=>state([clock(3,"First","Laser",2000,2600)],meet),{code:"clock_overlap"});
  assert.throws(()=>state([pulse(3,"A12","Blue",2500)],meet),{code:"clock_missing"});
  state([clock(3,"First","Laser",2500,3500,-200),pulse(4,"A12","Blue",2500)],meet);
  const marks=splitTimes(meet.attempts.for("First","A12"));
  assert.deepEqual(marks.map(row=>row.cumulative),[0,800]);
  assert.notEqual(marks[0].calibration.sha256,marks[1].calibration.sha256);
  assert.equal(meet.clocks.report()[0].through,2500);
});

test("未出发、未完赛和判取消各自约束可接收的信号",()=>{
  const meet=state([clock(1),pulse(2,"A12","Start",1500)]);
  assert.throws(()=>state([verdict(1,"A12","dns")],meet),{code:"verdict_started"});
  assert.throws(()=>state([verdict(1,"A12","clear")],meet),{code:"verdict_marks"});
  state([verdict(1,"A12","dnf"),verdict(2,"B21","dns"),pulse(3,"C31","Start",2000),verdict(3,"C31","dsq")],meet);
  assert.equal(meet.attempts.for("First","A12").status,"dnf");
  assert.equal(meet.attempts.for("First","B21").status,"dns");
  assert.equal(meet.attempts.for("First","C31").status,"dsq");
  assert.equal(heatResults(meet,"First").complete,true);
  assert.throws(()=>state([pulse(4,"A12","Blue",1700)],meet),{code:"run_closed"});
});

test("门点权限与校时同时限制备机能接手的记录",()=>{
  const meet=state([clock(1),clock(1,"First","Backup",1000,10000,-200),pulse(2,"A12","Start",1500)]);
  assert.throws(()=>state([pulse(2,"B21","Start",1600,"First","Backup")],meet),{code:"device_gate"});
  state([pulse(2,"A12","Blue",1900,"First","Backup")],meet);
  const marks=meet.attempts.for("First","A12").marks;
  assert.equal(marks[1].device,"Backup");
  assert.equal(marks[1].at,1700);
  assert.equal(marks[1].calibration.sha256,meet.history()[1].proof.sha256);
});

test("跨轮门点复核显示双方信号的源位置",()=>{
  const meet=state(complete());
  const comparison=compareHeats(meet,"First","Second","B21");
  assert.deepEqual(comparison.map(row=>[row.gate,row.delta]),[["Start",0],["Blue",-100],["Finish",100]]);
  for(const result of comparison){
    assert.ok(result.previousProof&&result.nextProof);
    assert.notEqual(result.previousProof.from,result.nextProof.from);
  }
});
