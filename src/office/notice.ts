import {requireThat} from "../format/frames.js";
import {fields,integer,key,text} from "../format/records.js";
import {type Replayed} from "../intake/replay.js";
import {seal} from "../intake/proof.js";
import {heatResults,overall} from "../race/standings.js";
import {quarantineRows} from "./audit.js";

export interface Selection {
  group:string|null;
  heat:string|null;
  reference:string;
}

export function selection(raw:unknown):Selection{
  const fieldsValue=fields(raw,["reference","group","heat"]);
  const {reference,group,heat}=fieldsValue;
  return {reference:text(reference),group:group===null?null:key(group),heat:heat===null?null:key(heat)};
}

export function preview(replay:Replayed,selected:Selection){
  requireThat(!selected.group||replay.meet.course.skiers().some(skier=>skier.group===selected.group),
    "group",0,"登记中没有此组");
  const held=quarantineRows(replay,selected.heat??undefined,selected.group??undefined);
  const blockedByQuarantine=held.length>0;
  if(selected.heat){
    const results=heatResults(replay.meet,selected.heat,selected.group??undefined);
    return {selected,blocked:!results.complete||blockedByQuarantine,ranking:results.ranking,other:results.other,
      blockers:results.other.filter(row=>!["dns","dnf","dsq"].includes(row.status)),quarantine:held};
  }
  const results=overall(replay.meet,selected.group??undefined);
  return {selected,blocked:results.blockers.length>0||blockedByQuarantine,ranking:results.ranking,other:results.other,
    blockers:results.blockers,quarantine:held};
}

export function certify(replay:Replayed,selected:Selection){
  requireThat(!replay.failure,"notice_partial",replay.through,"计时来件不完整，不能签发成绩公告");
  const current=preview(replay,selected);
  requireThat(!current.blocked,"notice_pending",0,"仍有人等待裁定，不能签发成绩公告");
  requireThat(current.ranking.length||current.other.length,"notice_empty",0,"所选公告范围没有参赛者");
  const report={
    schema:2,meet:replay.meet.course.meet,tape:{length:replay.bytes,sha256:replay.sha256},
    register:replay.meet.course.digest,
    ...current
  };
  return {...report,digest:seal(report)};
}

export function verify(replay:Replayed,raw:unknown){
  const report=fields(raw,["schema","meet","tape","register","selected","blocked","ranking","other","blockers","quarantine","digest"]);
  const input=fields(report.tape,["length","sha256"]);
  requireThat(report.schema===2&&report.meet===replay.meet.course.meet,"notice_meet",0,"公告赛事或格式不符");
  requireThat(integer(input.length,0,48*1024*1024)===replay.bytes&&input.sha256===replay.sha256,
    "notice_source",0,"公告所指的计时来件不同");
  requireThat(report.register===replay.meet.course.digest,"notice_course",0,"公告当时采用的赛道登记不同");
  const expected=certify(replay,selection(report.selected));
  const {digest,...data}=report;
  requireThat(typeof digest==="string"&&digest===seal(data)&&digest===expected.digest&&
    JSON.stringify(expected)===JSON.stringify(report),"notice_digest",0,"成绩公告内容无法复算");
  return {valid:true,digest:expected.digest,published:expected.ranking.length};
}

function cell(raw:unknown){
  return String(raw).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
}

export function board(replay:Replayed,selected:Selection){
  const note=certify(replay,selected);
  const heading=cell(note.selected.reference);
  const html=[
    '<!DOCTYPE html>',
    '<html lang="zh"><meta charset="utf-8"><title>'+heading+"</title>",
    '<h1>'+heading+'</h1><p>成绩公告编号 '+note.digest+"</p>",
    '<table><thead><tr><th>名次</th><th>选手</th><th>地区</th><th>时间（毫秒）</th></tr></thead><tbody>',
    ...note.ranking.map(r=>'<tr><td>'+r.rank+"</td><td>"+cell(r.name)+"</td><td>"+cell(r.nation)+"</td><td>"+r.time+"</td></tr>"),
    "</tbody></table>",
    "<ul>"+note.other.map(r=>"<li>"+cell(r.name)+"："+cell(r.status)+"</li>").join("")+"</ul></html>"
  ].join("\n");
  return {reference:note.selected.reference,digest:note.digest,rows:note.ranking.length,html};
}
