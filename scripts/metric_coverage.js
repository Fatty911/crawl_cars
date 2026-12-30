"use strict";

// Observe the China catalogue after identity reconciliation and OEM checks.
// Availability of another source link is independent of field coverage.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const ASSET = "data/metric-coverage.json";
const MAX_BYTES = 8 * 1024 * 1024;
const providers = new Map([["汽车之家","autohome"], ["懂车帝","dongchedi"], ["易车","yiche"]]);
const bounds = {
  "最小转弯半径(m)": [2, 15],
  "6万公里保养总成本预估(元)": [0, 1000000],
  "风阻系数(Cd)": [0.1, 1.5],
  "前备厢容积(L)": [0, 2000],
};
const columns = Object.keys(bounds);
const perMetric = make => Object.fromEntries(columns.map(column => [column, make()]));
const anchors = sku => Object.entries(sku.links).sort().map(([provider, id]) =>
  JSON.stringify([sku.series, sku.year, provider, id]));
const edition = sku => createHash("sha256").update(JSON.stringify([anchors(sku), sku.brand, sku.trim, sku.price])).digest("base64url");

function baseline(priorSite) {
  if (!priorSite) return null;
  const manifest = JSON.parse(fs.readFileSync(path.join(priorSite, "data/manifest.json")));
  const entries = (manifest.files.additionalDataAssets || []).filter(e => e.path === ASSET);
  if (!entries.length) return null; // Older releases had no metric coverage.
  const file = path.join(priorSite, ASSET);
  const stat = fs.lstatSync(file);
  assert.ok(entries.length === 1 && stat.isFile() && stat.size <= MAX_BYTES && stat.size === entries[0].size,
    "参数覆盖率基线清单或文件异常");
  const bytes = fs.readFileSync(file);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), entries[0].sha256);
  const prior = JSON.parse(bytes);
  if (prior.schema !== 1 || JSON.stringify(prior.columns) !== JSON.stringify(columns)) return null;
  assert.ok(prior.cohort && typeof prior.cohort === "object" && !Array.isArray(prior.cohort) && Array.isArray(prior.gaps));
  for (const [key, state] of Object.entries(prior.cohort)) {
    assert.ok(/^[A-Za-z0-9_-]{43}$/.test(key) && typeof state === "string" && /^[VMC]{4}$/.test(state));
  }
  // Unconflicted incomplete rows already carry their identity and missing
  // fields in the gap plan. Rebuild their state instead of storing it twice.
  const seen = new Set();
  for (const sku of prior.gaps) {
    const key = edition(sku);
    assert.ok(!seen.has(key) && Array.isArray(sku.missing) && sku.missing.length &&
      sku.missing.every(column => columns.includes(column)), "重复或不可识别的缺口计划");
    seen.add(key);
    const state = prior.cohort[key] ?? columns.map(c => sku.missing.includes(c) ? "M" : "V").join("");
    assert.ok(columns.every((c,i) => (state[i] === "M") === sku.missing.includes(c)));
    prior.cohort[key] = state;
  }
  assert.equal(Object.keys(prior.cohort).length, prior.identifiableRows);
  return prior.cohort;
}

function identity(hooks, row) {
  const text = value => String(value ?? "").trim();
  const brand = text(row["品牌"]), series = text(row["车系"]), year = hooks.modelYear(row);
  const trim = text(row["车型名称"]);
  if (!/^(19|20)\d\d$/.test(year) || [brand, series, trim].some(v =>
    !v || v === "-" || v.length > 160 || /https?:\/\/|[\x00-\x1f]/i.test(v))) return null;
  const links = {};
  for (const {source, id} of hooks.sources(row)) {
    const provider = providers.get(source);
    if (!provider) continue;
    if (links[provider] || !/^[1-9]\d{0,11}$/.test(id)) return null;
    links[provider] = String(id);
  }
  if (!Object.keys(links).length) return null;
  const prices = new Set(hooks.numericObservations("官方指导价", row["官方指导价"]));
  const price = prices.size === 1 ? String(prices.values().next().value) : "";
  return {brand, series, year, trim, price, links};
}

function measure(hooks, rawRows, prior = null) {
  const rows = hooks.state.rows;
  const metrics = perMetric(() => ({valid:0, missing:0, conflict:0, filled:0, bySource:{"懂车帝":0, "太平洋汽车":0}}));
  const previous = prior && {compared:0, lost:perMetric(() => 0), recovered:perMetric(() => 0),
    beforeValid:perMetric(() => 0), afterValid:perMetric(() => 0)};
  const gaps = [], cohort = {};
  let identifiableRows = 0;
  const identities = rows.map(row => identity(hooks, row));
  const owners = hooks.uniqueIndex(identities.filter(Boolean).flatMap(anchors), key => key);

  rows.forEach((row, index) => {
    const notes = hooks.fieldNotes(row), missing = [];
    let state = "";
    for (const column of columns) {
      const note = notes.get(column), count = metrics[column];
      const numbers = new Set(hooks.numericObservations(column, row[column]));
      const [lo, hi] = bounds[column], value = numbers.values().next().value;
      if (hooks.flagged(note) || numbers.size > 1) {
        count.conflict++;
        state += "C";
      } else if (!Number.isFinite(value) || value < lo || value > hi || note?.resolution?.kind === "series-reference") {
        count.missing++;
        missing.push(column);
        state += "M";
      } else {
        count.valid++;
        state += "V";
        if (note?.supplementFilled) {
          const sources = new Set();
          for (const item of note.supplements || []) {
            if (!Object.hasOwn(count.bySource, item.source)) continue;
            const readings = hooks.numericObservations(column, item.value);
            if (readings?.length === 1 && readings[0] === value) sources.add(item.source);
          }
          if (sources.size) count.filled++;
          for (const source of sources) count.bySource[source]++;
        }
      }
    }
    // Never schedule a collision. A split, merge, changed anchor set or a
    // different edition is not proof that a previously observed fact vanished.
    const sku = identities[index];
    if (!sku) return;
    if (!anchors(sku).every(key => owners.get(key))) return;
    identifiableRows++;
    if (missing.length) gaps.push({...sku, missing});
    const key = edition(sku);
    if (!missing.length || state.includes("C")) cohort[key] = state;
    if (!prior || !Object.hasOwn(prior, key)) return;
    previous.compared++;
    columns.forEach((column, i) => {
      if (prior[key][i] === "V") previous.beforeValid[column]++;
      if (state[i] === "V") previous.afterValid[column]++;
      if (prior[key][i] === "V" && state[i] === "M") previous.lost[column]++;
      if (prior[key][i] === "M" && state[i] === "V") previous.recovered[column]++;
    });
  });
  for (const count of Object.values(metrics)) {
    count.coverage = rows.length ? count.valid / rows.length : null;
  }
  return {schema:1, columns, rawRows, renderedRows:rows.length, identifiableRows,
    metrics, collection:hooks.state.metricFeed?.collection ?? null, previous, gaps, cohort};
}

// Count the whole rendered CN catalogue. Missing, an explicit negative,
// and a positive flag without a named item are different observations.
// Score the actual filter criteria, rather than the number of source links on a trim.
function conditionAudit(hooks) {
  const {state}=hooks;
  const rules=new Map(state.config.conditions.map(c=>[c.id,c]));
  const ordered=hooks.conditionOrder();
  const mapping={
    exclude_hima:"品牌",exclude_non_plug:"能源类型",exclude_rear_torsion_beam:"后悬挂形式",
    rear_wheel_steering:"后轮转向",remote_control:"远程控制",seat_memory:"座椅记忆",
    mirror_memory:"外后视镜记忆",city_navigation:"NOA城市领航",sentry_mode:"哨兵模式/千里眼"
  };
  const ranking=hooks.filterPriority(ordered.core,ordered.common,id=>[id]);
  const criteria=[];
  for(const [id,{tier,index}] of ranking) {
    const rule=rules.get(id);
    if(!rule) continue;
    const field=mapping[id] || rule.field || rule.fields?.[0];
    if(!field) continue;
    criteria.push({id,label:rule.label || id,tier,index,field,applicable:0,matched:0,single:0,conflict:0,
      missing:0,unbound:0,unsupported:0,manufacturer:0});
  }
  const brandTotals=[new Map(),new Map()];
  function observe(row,notes,rawOrigins) {
    const unresolved=[false,false];
    let first;
    for (const c of criteria) {
      if (c.id==="bev_heat_pump" && hooks.energyClass(row["能源类型"])!=="bev") continue;
      if (c.id==="ev_range" && ["ice","hev"].includes(hooks.energyClass(row["能源类型"]))) continue;
      const capability=hooks.capability(row,c.id);
      const note=notes.get(c.field);
      let status,sources=new Set();
      if (capability!==undefined) {
        if(!capability) status="missing";
        else {
          sources=capability.sources;
          if(capability.negative) status=capability.positive ? "conflict" : "unsupported";
        }
      } else if (note?.cabin?.id===c.id) {
        if (hooks.flagged(note)) status="conflict";
        else if (note.cabin.grade==="absent") status="unsupported";
        else sources=new Set(note.cabin.sources);
      } else if (c.id==="exclude_hima") {
        // A brand exclusion is a policy. Its evidence is the linked model identity.
        sources=new Set(hooks.sources(row).map(link=>link.source).filter(s=>providers.has(s)));
        if (!row["品牌"]) status="missing";
      } else {
        // The underlying field remains disputed for every other criterion.
        if (hooks.flagged(note) && note.filterAgreement?.id!==c.id) status="conflict";
        else if (row[c.field]==null || /^(?:[-－—]+|暂无|未知|待查|未提供|未公布|N\/A)?$/i.test(String(row[c.field]).trim())) status="missing";
        if (!status) {
          if (note?.facts?.length) {
            for (const fact of note.facts) if(providers.has(fact.source)||fact.source==="太平洋汽车") sources.add(fact.source);
          } else {
            for (const [i,fields] of rawOrigins.entries()) if (fields.has(c.field)) sources.add(hooks.originNames[i]);
          }
          if (note?.official?.trimVerified && (note.status==="车企核实" ||
              (note.resolution?.kind==="official-backfill" && hooks.fieldStatus(row,c.field)==="多源一致"))) {
            sources.add("车企");
          }
          for (const source of hooks.profileMatches?.(row,c.field)?.keys() || []) {
            if (providers.has(source) || source==="太平洋汽车") sources.add(source);
          }
        }
      }
      if (sources.has("车企")) c.manufacturer++;
      status ||= sources.size>1 ? "matched" : sources.size ? "single" : "unbound";
      c.applicable++;
      c[status]++;
      if (status==="conflict" || status==="single" || status==="unbound") {
        if (c.id==="exclude_hima") continue;
        unresolved[c.tier]=true;
        // A single platform report is a reason to check other suppliers first.
        if (!first) first={tier:c.tier,index:c.index,source:status==="single" ? [...sources][0] : null};
      }
    }
    for(const [tier,needed] of unresolved.entries()) {
      if (needed && row["品牌"]) {
        const map=brandTotals[tier];
        map.set(row["品牌"],(map.get(row["品牌"])||0)+1);
      }
    }
    return first;
  }
  return {criteria,brandTotals,observe};
}

function auditFields(hooks, cycle=0) {
  const rows=hooks.state.rows, pending=new Map();
  const conditions=conditionAudit(hooks), priorityBySeries=new Map();
  const brands=new Map(), radiusBrands=new Map(), manufacturerFields={trims:0,highlights:0,entries:0,matched:0,filled:0,differences:0};
  const radiusReview={matches:0,disagreements:0,stillSingle:0,byPlatform:{}};
  const columns=new Map(hooks.state.columns.map(field=>[field,{field,observed:0,missing:0,
    flagOnly:0,unresolved:0,ungraded:0,conflict:0}]));
  const schedule=(row, reason, criterion)=>{
    const name=row["车系"],brand=row["品牌"];
    if (![brand,name].every(v=>typeof v==="string" && v.length>0 && v.length<=120 &&
          !/[\x00-\x1f]|:\/\//.test(v))) return;
    for(const link of hooks.sources(row)) {
      const source=providers.get(link.source);
      if(!source) continue;
      const key=JSON.stringify([source,brand,name]);
      if(!pending.has(key)) pending.set(key,[source,brand,name,0]);
      pending.get(key)[3]+=reason;
      if (criterion) {
        const weight=criterion.tier*100+criterion.index;
        const rank=weight*2+Number(link.source===criterion.source);
        priorityBySeries.set(key,Math.min(priorityBySeries.get(key)??Infinity,rank));
      }
    }
  };
  for(const row of rows) {
    const notes=hooks.fieldNotes(row);
    const first=conditions.observe(row,notes,(hooks.fieldOrigins(row)||[]).map(fields=>new Set(fields)));
    if(first) schedule(row,1,first);
    // Count the trim once, regardless of how many of its attributes are
    // supported by a single non-DCD platform. Keep the radius cohort separate.
    const singles=new Map();
    const sourceNames=Array.from(providers.keys());
    (hooks.fieldOrigins(row) || []).forEach((keys,i)=>{
      for(const key of keys) singles.set(key,singles.has(key) ? null : sourceNames[i]);
    });
    for(const [key,note] of notes) {
      if (note.official || note.resolution || hooks.flagged(note)) { singles.delete(key); continue; }
      const found=new Set((note.facts || []).map(f=>f.source).filter(s=>providers.has(s) || s==="太平洋汽车"));
      if(found.size) singles.set(key,found.size===1 ? found.values().next().value : null);
    }
    for(const [key,source] of singles) {
      if(!source || source==="懂车帝" || !columns.has(key) || !row["品牌"] ||
         /^(?:品牌|厂商|车型名称|车系|年款|上市时间|上市状态|数据来源|官方指导价|经销商参考价|.*(?:ID|链接))$/.test(key) ||
         row[key]==null || /^(?:[-－—]+|未知|待查|未提供|暂无)?$/.test(String(row[key]).trim())) continue;
      brands.set(row["品牌"],(brands.get(row["品牌"])||0)+1);
      break;
    }
    const panel=hooks.manufacturerPanel?.(row);
    if (panel?.trim.highlights) {
      manufacturerFields.highlights++;
    } else if (panel) {
      manufacturerFields.trims++;
      manufacturerFields.entries+=panel.entries.length;
      const stats=hooks.countOutcomes(panel.checks.values(),item=>item.outcome);
      for(const key of Object.keys(stats)) manufacturerFields[key]+=stats[key];
    }
    let priority=0;
    for(const key of Object.keys(row)) {
      const col=columns.get(key);
      if(!col) continue;
      const v=row[key], note=notes.get(key);
      if (v==null || /^(?:[-－—]+|未知|待查|未提供|未公布|待公布|暂无|N\/A|null|nan)?$/i.test(String(v).trim())) continue;
      if (hooks.flagged(note)) col.conflict++;
      if (/^(?:●|○|标配|选配|选装|支持|有)$/.test(v)) col.flagOnly++;
      if (Object.hasOwn(bounds,key) && hooks.fieldStatus(row,key)==="待补证") {
        col.unresolved++;
        priority++;
      }
      if (key==="最小转弯半径(m)" && note?.facts?.length) {
        const names=new Set(note.facts.map(f=>f.source).filter(s=>providers.has(s) || s==="太平洋汽车"));
        if (names.size===1) {
          const platform=names.values().next().value;
          const counts=radiusReview.byPlatform[platform] ||= {matches:0,disagreements:0,stillSingle:0};
          const status=hooks.fieldStatus(row,key);
          const outcome=status===platform ? "stillSingle" :
            note.official?.trimVerified && status==="多源一致" ? "matches" :
            note.official?.trimVerified && hooks.flagged(note) ? "disagreements" : null;
          if (outcome) { counts[outcome]++; radiusReview[outcome]++; }
          if (outcome==="stillSingle" && platform!=="懂车帝" && typeof row["品牌"]==="string") {
            radiusBrands.set(row["品牌"],(radiusBrands.get(row["品牌"])||0)+1);
          }
        }
      }
      if (/^(?:前|后)轮胎规格$/.test(key) || key==="手机互联映射") {
        const text=hooks.renderValue(key,v,row);
        if (!text || text==="-") continue;
        if (/^？/m.test(text)) { col.ungraded++; priority+=2; }
      }
      col.observed++;
    }
    for (const key of ["前轮胎规格","后轮胎规格","手机互联映射"]) {
      if (hooks.renderValue(key,row[key],row)==="-") priority+=key==="手机互联映射" ? 1 : 3;
    }
    if(priority) schedule(row,priority);
  }
  const fields=[...columns.values()];
  for (const field of fields) {
    field.missing=rows.length-field.observed;
    field.missingRate=rows.length ? field.missing/rows.length : null;
  }
  fields.sort((a,b)=>a.missing-b.missing || a.field.localeCompare(b.field,"zh-Hans"));
  // A hole in an almost complete column is more actionable than an
  // optional field that is inapplicable to most cars (e.g. engine vs BEV).
  const sparse=fields.filter(x=>x.missing && x.missingRate<=0.05).slice(0,48);
  for(const row of rows) {
    let weight=0;
    for(const {field} of sparse) {
      if(/^(前|后)轮胎规格$/.test(field) || field==="手机互联映射") continue;
      if(row[field]==null || /^(?:[-－—]+|未知|待查|未提供|未公布|待公布|暂无|N\/A|null|nan)?$/i.test(String(row[field]).trim())) {
        weight++;
      }
    }
    if(weight) schedule(row,Math.min(weight,4));
  }
  for (const [key,entry] of pending) {
    const rank=priorityBySeries.get(key);
    const strength=Math.min(999,entry[3]);
    entry[3]=rank===undefined ? strength : Math.max(1,900-rank)*1000+strength;
  }
  const byRank=[...pending.values()].sort((a,b)=>b[3]-a[3] || a[2].localeCompare(b[2],"zh-Hans"));
  // The existing scheduler resolves names in each approved local catalog.
  // Bound the feedback independently of the number of empty cells.
  const priorities=[...providers.values()].flatMap(source=>{
    const candidates=byRank.filter(x=>x[0]===source);
    return hooks.rankedWindow(candidates,{limit:64,fixed:32,cycle});
  });
  const rank=counts=>Array.from(counts).sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0],"zh-Hans"));
  return {schema:1,renderedRows:rows.length,fields,priorities,radiusReview,brandPriority:rank(brands),
    filterConditions:conditions.criteria,filterBrands:conditions.brandTotals.map(rank),
    radiusBrandPriority:rank(radiusBrands),manufacturerFields};
}

function publish(hooks, rawRows, site, priorSite) {
  const report = measure(hooks, rawRows, baseline(priorSite));
  // Rotate a bounded part of the queue with each accepted batch, including
  // series outside the first screen of high-volume gaps.
  const turn=priorSite ? JSON.parse(fs.readFileSync(path.join(priorSite,"data/manifest.json"),"utf8"))
    .files?.additionalDataAssets?.find(e=>e.path==="data/field-coverage.json") : null;
  let cycle=0;
  if (turn) {
    const previous=fs.readFileSync(path.join(priorSite,turn.path));
    assert.ok(previous.length===turn.size && previous.length<=MAX_BYTES &&
      createHash("sha256").update(previous).digest("hex")===turn.sha256,"字段覆盖率基线与清单不符");
    const prior=JSON.parse(previous);
    if(Number.isSafeInteger(prior.cycle) && prior.cycle>=0) cycle=(prior.cycle+1)%1000000;
  }
  const audit={...auditFields(hooks,cycle),cycle,trimFeedSha256:hooks.state.trimFeedSha256 ?? null};
  const fieldBytes=Buffer.from(JSON.stringify(audit));
  assert.ok(fieldBytes.length<=MAX_BYTES,"配置覆盖率报告超过 8 MiB");
  fs.writeFileSync(path.join(site,"data/field-coverage.json"),fieldBytes);
  report.fieldPriorities=audit.priorities;
  const payload = Buffer.from(JSON.stringify(report));
  assert.ok(payload.length <= MAX_BYTES, "参数覆盖率报告超过 8 MiB，不能截断缺口计划");
  fs.writeFileSync(path.join(site, ASSET), payload);
  const prior = report.previous;
  const lines = ["### 车型参数覆盖率", "",
    "原始记录 " + rawRows + " 行，全部展示车款 " + report.renderedRows + " 款，唯一定位 " +
      report.identifiableRows + " 款，待补 " + report.gaps.length + " 款。",
    prior ? "与上一版可比 " + prior.compared + " 款。" : "首次统计或口径不同，本轮不比较。", "",
    "|参数|有效|缺失|冲突|覆盖率|补入|懂车帝|太平洋汽车|同款有效数变化|由空补齐|转为空值|",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|"];
  for (const [column, m] of Object.entries(report.metrics)) {
    const pct = m.coverage === null ? "—" : (100 * m.coverage).toFixed(2) + "%";
    const trend = prior ? prior.beforeValid[column] + " → " + prior.afterValid[column] : "—";
    lines.push("|" + [column, m.valid, m.missing, m.conflict, pct, m.filled, m.bySource["懂车帝"],
      m.bySource["太平洋汽车"], trend, prior?.recovered[column] ?? "—", prior?.lost[column] ?? "—"].join("|") + "|");
    if (prior?.lost[column]) {
      process.stderr.write("::warning title=参数覆盖回退::" + column + " 有 " + prior.lost[column] + " 款从有效转为空值\n");
    }
  }
  lines.push("", "同一车款多家提供相同补充值时，每个来源各计一次，补入总量只计一次。", "");
  const missing=audit.fields.reduce((n,c)=>n+c.unresolved,0);
  const review=audit.radiusReview;
  const book=audit.manufacturerFields;
  for (const [i,label] of ["核心条件","常见条件"].entries()) {
    lines.push("### "+label+"核验","","|筛选条件|多源一致|单源|冲突或待核|缺少直接证据|来源待核|明确不支持|车企支持|",
      "|---|---:|---:|---:|---:|---:|---:|---:|");
    for (const item of audit.filterConditions.filter(v=>v.tier===i)) {
      lines.push("|"+[item.label,item.matched,item.single,item.conflict,item.missing,item.unbound,
        item.unsupported,item.manufacturer].join("|")+"|");
    }
    lines.push("");
  }
  lines.push("车企原表匹配 "+book.trims+" 款，原表 "+book.entries+" 项。新增比对一致 "+book.matched+
    " 项，补齐 "+book.filled+" 项，差异待核 "+book.differences+" 项。","");
  lines.push("单平台转弯半径与车企同款参数一致 "+review.matches+" 款，存在分歧 "+review.disagreements+
             " 款，仍为单平台 "+review.stillSingle+" 款。","");
  const ungraded=audit.fields.reduce((n,c)=>n+c.ungraded,0);
  lines.push("已按空值率排序核对 "+audit.fields.length+" 列，参数待补证 "+missing+" 格，轮胎等级待核 "+ungraded+" 格。","");
  if (missing || ungraded) process.stderr.write("::warning title=配置补证::参数待补证 "+missing+" 格，轮胎等级待核 "+ungraded+" 格\n");
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n"));
}

module.exports = {measure, publish};
