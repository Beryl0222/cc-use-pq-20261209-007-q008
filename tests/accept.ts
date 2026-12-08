import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {join} from "node:path";
import {complete,file,inFolder,slope,tape} from "./fixture.js";

const run=promisify(execFile);
await inFolder(async dir=>{
  const course=await file(dir,"course.json",JSON.stringify(slope()));
  const tapePath=await file(dir,"device.ski",tape(complete()));
  const base=["dist/src/cli.js"];
  const params=["--course",course,"--input",tapePath];
  async function command(task:string,data:string[],chunk=11){
    const r=await run(process.execPath,[...base,task,...params,"--chunk",String(chunk),...data]);
    return JSON.parse(r.stdout);
  }
  const intake=await command("intake",[],1);
  const bulk=await command("intake",[],8192);
  assert.deepEqual(intake,bulk);
  const result=await command("ranking",[]);
  assert.deepEqual(result.ranking.map((r:{bib:string;rank:number})=>[r.bib,r.rank]),[["A12",1],["B21",1]]);
  const timeline=await command("timeline",["--heat","Second","--bib","B21"]);
  assert.equal(timeline.run.status,"finished");
  const request=await file(dir,"request.json",JSON.stringify({receipts:timeline.evidence}));
  const proof=await command("proof",["--request",request]);
  assert.equal(proof.length,5);
  const notice=join(dir,"notice.json");
  const generated=await command("notice",["--reference","合成赛道公告","--output",notice]);
  const checked=await command("verify",["--notice",notice],1);
  assert.equal(checked.digest,generated.digest);
  assert.equal(checked.published,2);
  const board=await command("board",["--reference","合成赛道公告","--output",join(dir,"board.html")]);
  assert.equal(board.digest,generated.digest);
  assert.ok(intake.received>=15);
  console.log(JSON.stringify({meet:intake.meet,received:intake.received,ranked:checked.published,
    proofRows:proof.length,notice:checked.digest}));
});
