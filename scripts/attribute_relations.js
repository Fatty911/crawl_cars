"use strict";

// Chinese catalogue checks. Directional implications are audit expectations,
// not permission to manufacture an equipment value or to infer the converse.
const rules = [
  ["感应前备厢", "电动前备厢", "递进"],
  ["感应后备厢", "电动后备厢", "递进"],
  ["电动前备厢位置记忆", "电动前备厢", "递进"],
  ["电动后备厢位置记忆", "电动后备厢", "递进"],
  ["城市领航", "高速领航", "递进"],
  ["无钥匙进入范围", "无钥匙进入", "分项"],
  ["手机无线充电功率", "手机无线充电", "分项"],
  ["车窗一键升降", "电动车窗", "递进"],
  ["车窗防夹手功能", "电动车窗", "关联"],
  ["记忆泊车", "自动泊车", "关联"],
  ["遥控泊车", "自动泊车", "关联"],
  ["自动代客泊车", "自动泊车", "关联"],
  ["车道居中保持", "车道保持辅助系统", "关联"],
  ["后排独立空调", "第二排空调", "关联"],
  ["后轮转向角度(°)", "整体主动转向系统", "关联"],
  ["舱外激光雷达自适应清洗", "激光雷达数量(个)", "关联"],
  ["激光雷达线数(线)", "激光雷达数量(个)", "关联"]
];

const dimension = new Set(["手机无线充电功率","后轮转向角度(°)","激光雷达数量(个)","激光雷达线数(线)"]);
const absent = /^(?:不支持|未配备|无|否|不提供|没有|×)$/;
const unknown = /^(?:[?？\-—－]+|待查|未知|未公布|未提供|暂无|待定|待开通|待核|暂无价格|N\/A|null|undefined)$/i;

function observations(row, key) {
  const result = new Set();
  function record(value, road) {
    for (let part of String(value ?? "").split(/[|｜\n、/／]/)) {
      part = part.trim().replace(/^(?:汽车之家|懂车帝|易车)[:：]\s*/, "");
      if (!part || unknown.test(part) || /^[?？]/.test(part) || /未开通|暂不支持|待开放|未激活/.test(part)) continue;
      if (road && !road.test(part)) continue;
      if (absent.test(part) || /^(?:×|不支持|未配备)/.test(part)) { result.add("no"); continue; }
      const option = /^(?:○|◯|选配|选装)|[（(]选[配装][）)]$/.test(part);
      const standard = /^(?:●|标配|标准配置)|[（(]标配[）)]$/.test(part);
      if (road && !option && !standard && !/^支持/.test(part)) continue;
      if (dimension.has(key)) {
        const n = /^(?:[●○]\s*)?±?(\d+(?:\.\d+)?)\s*(?:个|线|°|W|瓦)?$/i.exec(part);
        if (!n) continue;
        if (Number(n[1])===0) { result.add("no"); continue; }
      }
      result.add(option ? "optional" : standard ? "standard" : "yes");
    }
  }
  if (key==="城市领航" || key==="高速领航") {
    const city=key==="城市领航";
    record(row[city ? "NOA城市领航" : "高速辅助驾驶"]);
    record(row["导航辅助驾驶"],city ? /城市|城区/ : /高速|高快/);
  } else {
    record(row[key]);
  }
  return result;
}

function classify(left, right) {
  if (!left.size || (left.has("no") && left.size===1)) return "";
  if (left.has("no") || right.has("no")) return "denied";
  if (!right.size) return "missing";
  if (left.has("standard") && right.has("optional") && right.size===1) return "tier";
  return "consistent";
}

function inspect(rows, navigation = row=>row["导航辅助驾驶"]) {
  const results=rules.map(([from,to,kind])=>({from,to,kind,consistent:0,missing:0,denied:0,tier:0,examples:[]}));
  const losses=[];
  for (const row of rows) {
    const values=new Map();
    const vehicle=Object.create(row);
    vehicle["导航辅助驾驶"]=navigation(row);
    const read=key=>{
      if (!values.has(key)) values.set(key,observations(vehicle,key));
      return values.get(key);
    };
    for (const rule of results) {
      const outcome=classify(read(rule.from),read(rule.to));
      if (!outcome) continue;
      rule[outcome]++;
      if (outcome!=="consistent" && rule.examples.length<4) {
        rule.examples.push([outcome,row["车系"],row["车型名称"]]);
      }
    }
    // Enforce the rendered schema, while still allowing disputed observations
    // within one dimension (e.g. two different roof types).
    const styles=String(row["车身结构"] || "").split("|");
    const frames=String(row["车体结构"] || "").split("|");
    if (styles.some(v=>/^(?:(?:非|半)?承载式|车架式|空间框架式)$/.test(v) || /^\d+(?:门|座)/.test(v)) ||
        frames.some(v=>/^(?:\d+门|\d+(?:\/\d+)?座|SUV|MPV|三厢车|两厢车|掀背车|旅行车|硬顶跑车|敞篷车)/i.test(v))) {
      losses.push([row["车系"],row["车型名称"],"车身形式、门座或承载方式串列"]);
    }
    for (const field of ["前排车内开门方式","后排车内开门方式"]) {
      if (String(row[field] || "").split("|").some(part=>
        /^(?:(?:汽车之家|懂车帝|易车)[:：])?(?:[●○◯]|支持|标配|选配|选装|有|是)(?:\s*暂无价格)?$/.test(part.trim()))) {
        losses.push([row["车系"],row["车型名称"],field+" 仅剩配置状态"]);
      }
    }
    // The UI constructs both projections from one observation. Unlike a
    // provider disagreement, a missing parent here is a processing error.
    if ((read("无钥匙进入范围").size && !row["无钥匙进入"]) ||
        /前排|第一排|驾驶位|全车|四门|后排|主驾/.test(row["无钥匙进入"] || "")) {
      losses.push([row["车系"],row["车型名称"],"无钥匙进入状态/范围"]);
    }
  }
  return {results,losses};
}

// A relationship is a check, not a source of positive facts. Only a
// proven loss in this transformation blocks publishing an existing archive.
function checkPreservation(audit, originals, rows, links, aliases, navigation) {
  const index=new Map();
  function id(row) {
    if (!row["车系"] || !row["年款"] || !row["官方指导价"]) return [];
    return links(row).map(l=>[l.source,l.id,row["车系"],row["年款"],row["官方指导价"]].join("|"));
  }
  for (const row of rows) {
    for (const key of id(row)) index.set(key,index.has(key) ? null : row);
  }
  const hard=rules.filter(r=>r[2]==="递进");
  function support(set) { return set.size>0 && !set.has("no"); }
  const keys=new Set(hard.flatMap(pair=>pair.slice(0,2)).concat(["导航辅助驾驶","NOA城市领航","高速辅助驾驶"]));
  const reverse={};
  for (const key of keys) for (const alias of aliases[key]||[]) reverse[alias]=key;
  for (const row of originals) {
    const targets=new Set(id(row).map(key=>index.get(key)).filter(Boolean));
    if (targets.size!==1) continue;
    const source=Object.create(null);
    for (const field of Object.keys(row)) {
      const key=reverse[field] || field;
      if (keys.has(key)) source[key]=[source[key],row[field]].filter(Boolean).join("|");
    }
    const [match]=targets;
    const projected=Object.create(match);
    projected["导航辅助驾驶"]=navigation(match);
    for (const [from,to] of hard) {
      if (!support(observations(source,from)) || !support(observations(source,to))) continue;
      for (const key of [from,to]) {
        const result=observations(projected,key);
        if (!result.size || (result.size===1 && result.has("no"))) {
          audit.losses.push([row["车系"],row["车型名称"],"丢失 "+key]);
        }
      }
    }
  }
}

// Check the actual rendered value as well as the raw-to-projection link.
// A missing grade on a named, verified option is a processing regression.
function checkGrades(audit,rows,render,observationsFor) {
  const level="辅助驾驶级别", thermal="电池温度管理";
  const stats={checked:0,options:0};
  for (const row of rows) {
    for (const key of ["快充接口位置","慢充接口位置","高压快充平台",level,thermal]) {
      const grades=observationsFor(row,key) || [];
      if (!row[key] && !grades.length) continue;
      const text=render(key,row[key],row);
      const lines=text.split("\n");
      stats.checked++;
      if (key===thermal) {
        if (lines.some(line=>line!=="-" && !/^(?:●|○|×|？)\s*\S/.test(line))) {
          audit.losses.push([row["车系"],row["车型名称"],"温控功能缺少标选配"]);
        }
      } else if (lines.some(line=>/^●|未标明/.test(line))) {
        audit.losses.push([row["车系"],row["车型名称"],key+" 错用配置标记"]);
      }
      if (key!==level && key!==thermal) continue;
      for (const grade of grades) {
        for (const member of grade.optional) {
          const term=String(member).replace(/^(L[0-5])级$/i,"$1").replace(/^液冷$/,"液态冷却");
          if (key===level ? !/^L[0-5]$/i.test(term) : !/^(?:低温加热|电池预加热|液态冷却|冷媒冷却|风冷|冷媒直冷|直冷)$/.test(term)) continue;
          stats.options++;
          if (!lines.some(line=>line.replace(/（[^）]*）$/,"").toLowerCase()===("○ "+term).toLowerCase())) {
            audit.losses.push([row["车系"],row["车型名称"],key+" 选配标记丢失 "+term]);
          }
        }
      }
    }
  }
  audit.grades=stats;
}

function report(audit) {
  const lines=["### 配置关系检查","","|类别|前项 → 后项|相符|后项未确认|否定或冲突|标配仅对应选配|",
    "|---|---|---:|---:|---:|---:|"];
  for (const r of audit.results) {
    lines.push("|"+[r.kind,r.from+" → "+r.to,r.consistent,r.missing,r.denied,r.tier].join("|")+"|");
    if (r.examples.length) process.stdout.write(r.from+" → "+r.to+" 抽样 "+JSON.stringify(r.examples)+"\n");
  }
  lines.push("", "关联项用于提醒核查。未确认不等同于不支持，未从强项自动填写弱项。");
  if (audit.grades) lines.push("", "已检查 "+audit.grades.checked+" 个规格和温控单元格，其中核对了 "+
    audit.grades.options+" 条具名选配证据。");
  process.stdout.write(lines.join("\n")+"\n");
  if (process.env.GITHUB_STEP_SUMMARY) {
    require("node:fs").appendFileSync(process.env.GITHUB_STEP_SUMMARY,lines.join("\n")+"\n");
  }
  if (audit.losses.length) throw Error("配置字段处理错误 "+audit.losses.length+" 条 "+JSON.stringify(audit.losses.slice(0,5)));
}

module.exports={inspect, report, observations, classify, checkPreservation, checkGrades, rules};
