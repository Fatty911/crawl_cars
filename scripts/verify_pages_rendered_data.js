"use strict";
/**
 * verify_pages_rendered_data.js — 部署后数据验证：用 app.js 的真实渲染逻辑
 * （vm 加载 + CARS_TEST_HOOKS）解析部署产物，断言最终数据符合预期。
 *
 * 用法: node scripts/verify_pages_rendered_data.js <latest.json 路径> [预期行数]
 * 失败 exit 1 → workflow 中止（坏数据不发布）。
 */
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const dataPath = process.argv[2] || "site/data/latest.json";
const minRows = Number(process.argv[3] || 10000);

// ---- 最小 DOM mock（与 tests/pages_ui.test.js 相同模式）----
class FakeElement {
  constructor(tagName = "div") {
    this.children = [];
    this.className = "";
    this.classList = { contains: () => false };
    this.dataset = {};
    this.disabled = false;
    this.hidden = false;
    this.listeners = {};
    this._textContent = "";
    this.value = "";
    this.validity = { valid: true };
    this.attributes = {};
    this.parentNode = null;
    this.tagName = String(tagName).toUpperCase();
  }
  get textContent() { return this._textContent; }
  set textContent(v) { this._textContent = String(v); this.children = []; }
  appendChild(c) { this.children.push(c); return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; }
  addEventListener(type, handler) { this.listeners[type] = handler; }
  removeEventListener() {}
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] == null ? null : String(this.attributes[k]); }
  removeAttribute(k) { delete this.attributes[k]; }
  focus() {}
  closest() { return null; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  getBoundingClientRect() { return { width: 0, height: 0, top: 0, left: 0 }; }
}

function loadAppHooks() {
  const elements = {};
  const ids = ["dataMeta", "dataTable", "cardList", "filterPanel", "activeFilters",
    "brandFilter", "seriesFilter", "searchInput", "resultCount", "resultList",
    "columnPanel", "downloadList", "centerBrandFilter", "centerSeriesFilter",
    "saveFilterBtn", "restoreFilterBtn", "exportCsvBtn", "exportJsonBtn"];
  ids.forEach((id) => { elements[id] = new FakeElement("div"); });
  elements.searchInput = new FakeElement("input");
  const documentStub = {
    getElementById: (id) => elements[id] || new FakeElement("div"),
    createElement: (t) => new FakeElement(t),
    createDocumentFragment: () => new FakeElement(),
    createTextNode: (text) => ({ textContent: String(text) }),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    body: new FakeElement("body"),
    documentElement: new FakeElement("html"),
  };
  const context = {
    Blob,
    TextDecoder,
    TextEncoder,
    Uint8Array,
    URL: { createObjectURL: () => "blob:test", revokeObjectURL() {} },
    atob,
    btoa,
    crypto: require("node:crypto").webcrypto,
    document: documentStub,
    fetch: () => new Promise(() => {}),
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    navigator: { clipboard: { writeText: () => Promise.resolve() }, userAgent: "verify" },
    console,
    window: {}
  };
  context.window.window = context.window;
  context.window.crypto = require("node:crypto").webcrypto;
  context.window.document = documentStub;
  const appPath = path.join(__dirname, "..", "docs", "app.js");
  const source = fs.readFileSync(appPath, "utf8").replace(
    /\}\(\)\);\s*$/,
    `window.CARS_TEST_HOOKS = {
      initializeRows: initializeRows,
      admittedVehicle, rowMatchesDefaultRowType, publishedEvidence, encodeEvidence, attachPublishedEvidence,
      finishInventory, beijingMonth,
      manufacturerPanel: row=>row[OEM_PANEL],
      conditionOrder() {
        const core=centerLayout.order;
        const available=state.config.conditions.map(c=>c.id);
        const common=Array.from(new Set([...centerConditionIds(),...available])).filter(id=>!core.includes(id));
        return {core,common};
      },
      capability:(row,id)=>Object.hasOwn(FILTER_FEATURES,id) ? capabilityVerdict(row,id) : undefined,
      energyClass:energyClassOf, originNames:FIELD_PROVIDERS, filterPriority:CarsCore.filterPriority,
      rankedWindow: CarsCore.rankedWindow, countOutcomes: CarsCore.countOutcomes,
      fieldOrigins: row=>row[AUDIT].origins,
      profileMatches:(row,field)=>row[AUDIT].profileMatches?.get(field),
      groupRowsBySeries: groupRowsBySeries,
      getFilteredRows: getFilteredRows,
      normEnumValue: normEnumValue,
      mergeYicheSkuSlugs,
      skuDetails, modelYear, skuEnergy, rowIsOnSale, currentYearMonthKey,
      fieldNotes: row=>row[AUDIT].notes, flagged, numericObservations, uniqueIndex: CarsCore.uniqueIndex,
      fieldStatus(row, column) {
        const note=row[AUDIT].notes.get(column), td={dataset:{},title:""};
        showFieldSource(td,note,row,column);
        return td.dataset.fieldSource;
      },
      renderValue: formatTableCellDisplayText,
      evidenceFor: (row,key)=>row[EQUIPMENT_FACTS]?.get(key),
      sources: row=>row[SKU_SOURCE_LINKS] || skuSourceLinks(row),
      navigation: row=>row[ROAD_FACTS]?.lines.join("|") || row["导航辅助驾驶"],
      state: state
    };
  }());`
  );
  try {
    vm.runInNewContext(source, context, { filename: appPath });
  } catch (e) {
    process.stderr.write("VM ERROR: "+(e && e.message)+"\n");
    process.exit(2);
  }
  if (!context.window.CARS_TEST_HOOKS) {
    process.stderr.write("hooks missing; window keys: "+Object.keys(context.window).slice(0, 20).join(",")+"\n");
    process.exit(2);
  }
  return context.window.CARS_TEST_HOOKS;
}

// ---- 验证 ----
const hooks = loadAppHooks();
const rows = JSON.parse(fs.readFileSync(dataPath, "utf8"));
const site=path.resolve(path.dirname(dataPath),"..");
const scoped=readConfig("data/manifest.json",null)?.inventoryScope;
assert.ok(Array.isArray(rows) && rows.length>0 && (scoped ? scoped.inputRows : rows.length) >= minRows,
  `行数不足: ${rows.length} < ${minRows}`);

function readConfig(file, fallback) {
  const name=path.join(site,file);
  return fs.existsSync(name) ? JSON.parse(fs.readFileSync(name,"utf8")) : fallback;
}
hooks.state.config=readConfig("frontend-filter-conditions.json",require("../config/filter_conditions.json"));
hooks.state.yicheSkuSlugs=hooks.mergeYicheSkuSlugs(
  readConfig("yiche-sku-series.json",require("../docs/yiche-sku-series.json")),
  readConfig("yiche-sku-series-additions.json",require("../docs/yiche-sku-series-additions.json")));
hooks.state.marketReferences=readConfig("dealer-references.json",require("../docs/dealer-references.json"));
hooks.state.computeFeed=readConfig("assist-options.json",require("../docs/assist-options.json"));
hooks.state.makerFeed=readConfig("oem-snapshot.json",require("../docs/oem-snapshot.json"));
hooks.state.marketFeed=readConfig("data/market-observations.json",[])[0];
hooks.state.equipmentSnapshot=readConfig("equipment-snapshot.json",require("../docs/equipment-snapshot.json"));
// During remerge the daily OEM table is restored before this measurement,
// but overlay_pages_frontend.py installs it only after the data is sealed.
// Use the same bounded input for that build. Never import the working
// directory's cache when validating an extracted or already published site.
function unpackBook(packed) {
  assert.ok(typeof packed.gzip==="string" && packed.gzip.length<=2000000);
  const bytes=require("node:zlib").gunzipSync(Buffer.from(packed.gzip,"base64"),{maxOutputLength:16*1024*1024});
  assert.equal(require("node:crypto").createHash("sha256").update(bytes).digest("hex"),packed.sha256);
  return JSON.parse(bytes);
}
function auditTrimFeed() {
  const staged=path.join(site,"oem-trims-live.json");
  const inBuild=process.argv[4]==="--sku-links" && site===path.resolve("site") &&
    !fs.existsSync(path.join(site,"data/manifest.json"));
  const file=fs.existsSync(staged) ? staged : inBuild ? path.resolve(".oem-state/trims.json") : null;
  if (!file || !fs.existsSync(file)) return null;
  const stat=fs.lstatSync(file);
  if (!stat.isFile() || stat.size>2000000 || fs.lstatSync(path.dirname(file)).isSymbolicLink()) return null;
  const bytes=fs.readFileSync(file), feed=JSON.parse(bytes);
  if (feed?.version!==1 || !Array.isArray(feed.documents)) return null;
  delete feed.sheets;
  if (feed.fieldBook) feed.sheets=unpackBook(feed.fieldBook);
  hooks.state.trimFeedSha256=require("node:crypto").createHash("sha256").update(bytes).digest("hex");
  return feed;
}
hooks.state.trimFeeds=[readConfig("oem-trims.json",null),auditTrimFeed()];
hooks.state.energyLabels=readConfig("energy-labels.json",null);
hooks.state.trimObservations=readConfig("trim-observations.json",null);
hooks.state.catalogueFeed=readConfig("catalogue-observations.json",null);
function conditionBook(file) {
  const inBuild=process.argv[4]==="--sku-links" && site===path.resolve("site") &&
    !fs.existsSync(path.join(site,"data/manifest.json"));
  const packed=readConfig(file,inBuild ? require("../docs/"+file) : null);
  return packed ? unpackBook(packed) : null;
}
hooks.state.conditionFeed=conditionBook("condition-observations.json");
hooks.state.conditionProfiles=conditionBook("condition-profiles.json");
hooks.state.radiusFeed=readConfig("oem-radius.json",null);
hooks.state.officialBrands=readConfig("oem-brands.json",
  process.argv[4]==="--sku-links" && site===path.resolve("site") && !fs.existsSync(path.join(site,"data/manifest.json"))
    ? require("../docs/oem-brands.json") : null);
const feed=readConfig("data/metric-observations.json",null);
if (feed !== null) {
  assert.ok(Array.isArray(feed) && feed.length===1 && feed[0] && typeof feed[0]==="object" && !Array.isArray(feed[0]),
    "补充参数证据必须为单对象数组");
}
hooks.state.metricFeed=feed?.[0] ?? null;
if (scoped) {
  require("./public_inventory.js").verify(hooks,site,rows,readConfig("data/manifest.json"));
} else {
  hooks.initializeRows(rows);
}
if (process.argv[4] === "--sku-links") {
  const report = require("./sku_link_gaps.js").measure(hooks, process.argv[5]);
  require("./metric_coverage.js").publish(hooks, rows.length, site, process.argv[5]);
  fs.writeFileSync(path.join(site, "data/sku-link-gaps.json"), JSON.stringify(report));
  if (process.argv[6]==="--public") {
    require("./public_inventory.js").write(hooks,rows.length,path.resolve(process.argv[7]),process.argv[5]);
  }
  const { counts, selectedCounts, previous } = report;
  process.stdout.write(JSON.stringify({ counts, selectedCounts, previous }) + "\n");
  process.exit(0);
}
const relations=require("./attribute_relations.js");
const audit=relations.inspect(hooks.state.rows,hooks.navigation);
relations.checkPreservation(audit,rows,hooks.state.rows,hooks.sources,hooks.state.config.columnAliases || {},hooks.navigation);
relations.checkGrades(audit,hooks.state.rows,hooks.renderValue,hooks.evidenceFor);
relations.report(audit);
const filteredRows = hooks.getFilteredRows();
const groups = hooks.groupRowsBySeries(filteredRows);


const byName = {};
groups.forEach((g) => { byName[g.name] = g.rows.length; });

// 关键系列行数范围（dedupe 后）——数据自然演进在容差内不阻断部署
// min 防止渲染/分组失效导致行数暴跌，max 防止 dedupe 失效导致行数爆炸
const EXPECTED_SERIES_RANGE = {
  "别克至境E7": { min: 1, max: 8 },
  "领克900":  { min: 5, max: 45 },
  "乐道L90":  { min: 8, max: 70 }
};
let seriesFail = false;
Object.keys(EXPECTED_SERIES_RANGE).forEach((name) => {
  const actual = byName[name];
  const { min, max } = EXPECTED_SERIES_RANGE[name];
  if (actual < min || actual > max) {
    seriesFail = true;
    process.stderr.write(`系列 ${name}: 预期 ${min}-${max} 行, 实际 ${actual} 行\n`);
  }
});
if (seriesFail) { process.exit(1); }

// 能源类型无来源前缀（样本 200 条）
let prefixCount = 0;
let checked = 0;
rows.forEach((r) => {
  const v = r["能源类型"];
  if (v == null) { return; }
  checked += 1;
  if (checked > 200) { return; }
  const norm = hooks.normEnumValue(String(v));
  if (/[:：]/.test(norm)) { prefixCount += 1; }
});
assert.ok(prefixCount === 0,
  `能源类型经 normEnumValue 后仍含来源前缀 ${prefixCount} 条`);

// 数据来源无重复标签（同标签重复 >=3 次视为异常）
let dupSources = 0;
rows.forEach((r) => {
  const label = String(r["数据来源"] || "");
  const parts = label.split("、");
  const seen = new Set();
  parts.forEach((p) => { if (p) seen.add(p); });
  if (seen.size > 0 && parts.length - seen.size >= 3) { dupSources += 1; }
});
assert.ok(dupSources === 0, `数据来源重复标签行 ${dupSources} 条`);

process.stdout.write(`✅ 部署数据验证通过: ${rows.length} 行, 系列 ${Object.keys(EXPECTED_SERIES_RANGE).join("/")} 在预期范围内, 能源类型/数据来源干净\n`);
