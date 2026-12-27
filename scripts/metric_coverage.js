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

function publish(hooks, rawRows, site, priorSite) {
  const report = measure(hooks, rawRows, baseline(priorSite));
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
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n"));
}

module.exports = {measure, publish};
