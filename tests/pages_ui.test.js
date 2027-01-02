"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

test("header evidence stays internal without hiding unrelated double-underscore fields", () => {
  const hooks = loadAppForTest().hooks;
  assert.equal(hooks.shouldHideColumn("__header_normalization_evidence", []), true);
  assert.equal(hooks.shouldHideColumn("__custom_equipment", []), false);
});

test("display columns render grouped by category without series coverage sort or counts", () => {
  const { hooks, elements } = loadAppForTest();
  hooks.state.columns = ["品牌", "自定义特征"];
  hooks.state.visibleColumns = new Set(["品牌"]);
  hooks.state.rows = [
    { "品牌": "小鹏汽车", "车系": "小鹏G6", "自定义特征": "●" },
    { "品牌": "比亚迪", "车系": "海豹", "自定义特征": "●" },
  ];
  hooks.renderColumnList();
  const labels = descendants(elements.get("columnList")).filter((node) => node.tagName === "SPAN" && node.className !== "column-group-title");
  assert.deepEqual(labels.map((node) => node.textContent), ["品牌", "自定义特征"]);
  assert.equal(descendants(elements.get("columnList")).some((node) => node.textContent === "看车款"), false);
});

test("rare and common surround-view fields share a category without losing source values", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  const row = {"180°透明底盘":"○", "透明底盘/540°影像":"●", "透明底盘_540度影像":"支持"};
  for (const column of Object.keys(row)) {
    assert.equal(hooks.columnPath(column).minor, "全景影像与底盘透视");
  }
  const source = {...row, ["180°透明底盘系统"]: "汽车之家:○ 3000元|易车:不支持", ["底盘透视"]: "懂车帝:●"};
  const [normalized] = hooks.normalizeRowColumns([source]);
  assert.ok(normalized["底盘透视"].includes("懂车帝:●"));
  assert.ok(normalized["底盘透视"].includes("支持"));
  assert.ok(normalized["底盘透视"].includes("○"));
  assert.ok(normalized["底盘透视"].includes("汽车之家:○ 3000元"));
  assert.ok(normalized["底盘透视"].includes("易车:不支持"));
  assert.equal(normalized["透明底盘/540°影像"], undefined);
  assert.equal(normalized["透明底盘_540度影像"], undefined);
  assert.equal(normalized["180°透明底盘"], undefined);
  assert.equal(normalized["180°透明底盘系统"], undefined);
  assert.equal(source["180°透明底盘"], "○");
  for (const alias of ["180°透明底盘", "180°透明底盘系统", "180°透明底盘_2", "底盘透视_2", "透明底盘_2"]) {
    const [optional] = hooks.normalizeRowColumns([{[alias]: "○"}]);
    assert.equal(optional["底盘透视"], "○");
    assert.equal(hooks.columnPath("底盘透视").minor, "全景影像与底盘透视");
  }
});

test("instrument display sizes consolidate inch aliases and preserve real differences", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  const rows = hooks.normalizeRowColumns([
    {"液晶仪表尺寸": "汽车之家:12.30", "液晶仪表尺寸(in)": "12.3英寸|懂车帝:10.25 in"},
    {"液晶仪表尺寸": "●", "液晶仪表尺寸(in)": "10.25"},
    {"液晶仪表尺寸": "—", "液晶仪表尺寸(in)": "○"},
    {"液晶仪表尺寸(in)": "8.88|8.880"},
    {"液晶仪表尺寸": "25.4cm", "液晶仪表尺寸(in)": "10.25"},
  ]);
  assert.equal(rows[0]["液晶仪表尺寸(in)"], "汽车之家:12.3|懂车帝:10.25");
  assert.equal(rows[1]["液晶仪表尺寸(in)"], "10.25");
  assert.equal(rows[2]["液晶仪表尺寸(in)"], undefined);
  assert.equal(rows[3]["液晶仪表尺寸(in)"], "8.88");
  assert.equal(rows[4]["液晶仪表尺寸(in)"], "10.25");
  assert.equal(rows[4]["液晶仪表尺寸"], "25.4cm");
  assert.ok(rows.slice(0, 4).every((row) => !Object.hasOwn(row, "液晶仪表尺寸")));
});

test("instrument size accepts explicit lists without guessing ambiguous measurements", () => {
  const { hooks } = loadAppForTest();
  const rows = hooks.normalizeRowColumns([
    {"液晶仪表尺寸": "汽车之家:3.5英寸 / 9.2英寸 / 10.25英寸|懂车帝:3.50+10.25+9.2"},
    {"液晶仪表尺寸": "7英寸／12.3英寸", "液晶仪表尺寸(in)": "7.00|12.30"},
    {"液晶仪表尺寸": "10.25英寸 / 32cm"},
    {"液晶仪表尺寸": "12 / 3英寸（副屏）"},
    {"液晶仪表尺寸": "10.25英寸 / 12.3英寸|未知", "液晶仪表尺寸(in)": "10.25 in"},
  ]);
  assert.equal(rows[0]["液晶仪表尺寸(in)"], "汽车之家:3.5|汽车之家:9.2|汽车之家:10.25");
  assert.equal(rows[1]["液晶仪表尺寸(in)"], "7|12.3");
  assert.equal(rows[2]["液晶仪表尺寸(in)"], undefined);
  assert.equal(rows[2]["液晶仪表尺寸"], "10.25英寸 / 32cm");
  assert.equal(rows[3]["液晶仪表尺寸"], "12 / 3英寸（副屏）");
  assert.equal(rows[4]["液晶仪表尺寸(in)"], "10.25|12.3");
  assert.ok([rows[0], rows[1], rows[4]].every(row => !Object.hasOwn(row, "液晶仪表尺寸")));
});

test("audited spelling aliases preserve source values and leave different packages separate", () => {
  const { hooks } = loadAppForTest();
  const original = {
    "MBUX 智能人机交互系统实景穿越导航": "●",
    "MBUX 智能人机交互系统实景穿越导航_2": "汽车之家:○ 4100元|○ 4700元",
    "MBUX智能人机交互系统实景穿越导航_2": "懂车帝:不支持|●",
    "AMG 扰流板": "○",
    "AMG扰流板": "○",
    "AMG 外观组件_1": "运动排气系统",
    "AMG外观组件_1": "红色制动卡钳"
  };
  const [row] = hooks.normalizeRowColumns([original]);
  assert.equal(row["MBUX智能人机交互系统实景穿越导航"], "●");
  assert.equal(row["MBUX智能人机交互系统实景穿越导航_2"], "懂车帝:不支持|懂车帝:●|汽车之家:○ 4100元|汽车之家:○ 4700元");
  assert.equal(row["AMG扰流板"], "○");
  assert.equal(row["AMG 外观组件_1"], "运动排气系统");
  assert.equal(row["AMG外观组件_1"], "红色制动卡钳");
  assert.ok(!Object.hasOwn(row, "AMG 扰流板"));
  assert.ok(Object.hasOwn(original, "AMG 扰流板"));
});

test("sensor count aliases combine measurements and preserve unquantified observations", () => {
  const { hooks } = loadAppForTest();
  const [row, zero] = hooks.normalizeRowColumns([
    {"车内摄像头数量":"1个 / 2个","车内摄像头数量(个)":"2.0",
     "激光雷达数量":"汽车之家:1个|懂车帝:●|待查","激光雷达数量(个)":"易车:2",
     "激光雷达数量(2)":"○ 暂无价格","摄像头数量":"5个"},
    {"毫米波雷达数量":"0个","超声波雷达数量":"4 / 8","车外摄像头数量":"5个"},
  ]);
  assert.equal(row["车内摄像头数量(个)"], "2|1");
  assert.equal(row["车内摄像头数量"], undefined);
  assert.equal(row["激光雷达数量(个)"], "易车:2|汽车之家:1");
  assert.equal(row["激光雷达数量"], "懂车帝:●|懂车帝:待查");
  assert.equal(row["激光雷达数量(2)"], "○ 暂无价格");
  assert.equal(row["摄像头数量"], "5个");
  assert.equal(zero["毫米波雷达数量(个)"], "0");
  assert.equal(zero["超声波雷达数量"], "4 / 8");
  assert.equal(zero["车外摄像头数量(个)"], "5");
});

test("sensor count ranges keep numeric controls and exclude unquantified records", () => {
  const { hooks, elements } = loadAppForTest();
  const column = "激光雷达数量(个)";
  const base = row("汽车之家", 2026, "样本");
  const sample = (name, value) => ({...base, "车型名称": name, "车系": name, [column]: value});
  hooks.state.config = {conditions: [], defaultVisibleColumns: [column]};
  hooks.initializeRows([
    sample("混合证据", "汽车之家:2|懂车帝:支持|待查"),
    sample("仅支持", "支持"),
    sample("明确零个", "0"),
    sample("两种数值", "2|3"),
    sample("歧义文本", "2|4 / 8"),
  ]);
  hooks.state.saleScope = "all";
  hooks.state.visibleColumns = new Set([column]);
  hooks.renderTableHead();
  assert.equal(descendants(elements.get("tableHead")).filter(x => x.tagName === "INPUT" && x.type === "number").length, 2);

  hooks.state.columnFilters = {[column]: {operator: "range", min: "2", max: "2"}};
  assert.deepEqual(Array.from(hooks.getFilteredRows(), x => x["车型名称"]), ["混合证据"]);
  hooks.state.columnFilters = {[column]: {operator: "range", min: "0", max: "0"}};
  assert.deepEqual(Array.from(hooks.getFilteredRows(), x => x["车型名称"]), ["明确零个"]);
});

test("verified placeholder-only source columns reappear as soon as a source provides an observation", () => {
  const {hooks} = loadAppForTest();
  hooks.state.config = {conditions: [], defaultVisibleColumns: []};
  const base = row("汽车之家", 2026, "数据样本");
  hooks.initializeRows([
    {...base, "camera_count_v4": "待查", "battery_brand_v4": "懂车帝:未知|易车:暂无", "自定义字段_v4": "待查"},
    {...base, "车型名称": "第二款", "camera_count_v4": "—", "battery_brand_v4": "N/A"},
  ]);
  assert.ok(!hooks.state.columns.includes("camera_count_v4"));
  assert.ok(!hooks.state.columns.includes("battery_brand_v4"));
  assert.ok(hooks.state.columns.includes("自定义字段_v4"));

  hooks.initializeRows([
    {...base, "camera_count_v4": "易车:0", "battery_brand_v4": "汽车之家:待查|懂车帝:宁德时代"},
  ]);
  assert.ok(hooks.state.columns.includes("camera_count_v4"));
  assert.ok(hooks.state.columns.includes("battery_brand_v4"));
});

test("new provider ID columns remain internal", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = { hiddenByDefault: [], defaultVisibleColumns: [] };
  for (const column of ["车款ID_汽车之家", "车款ID_懂车帝", "车款ID_易车"]) {
    assert.equal(hooks.shouldHideColumn(column, []), true);
  }
});

test("Pages hides diagnostic IDs and identity fields without hiding unknown equipment", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = { hiddenByDefault: [], dropIfUniformPositive: [], defaultVisibleColumns: [] };
  assert.equal(hooks.shouldHideColumn("懂车帝车型ID", []), true);
  for (const col of ["车型ID","车系ID","车款ID","懂车帝车系ID","汽车之家车型ID","易车车型ID",
      "数据来源","核验来源","源车型名称","交叉核验","品牌","车系","年款"]) {
    assert.equal(hooks.shouldHideColumn(col,[]),true,col);
  }
  ["厂商", "某陌生配置列", "__custom_equipment"]
    .forEach((column) => {
      assert.equal(hooks.shouldHideColumn(column, []), false, column);
    });
});

function chunkFixture(parts) {
  const files = new Map();
  const chunks = parts.map((rows, index) => {
    const bytes = Buffer.from(JSON.stringify(rows), "utf8");
    const path = "data/latest." + index + ".json";
    files.set(path, bytes);
    return { path, rowCount: rows.length, size: bytes.length,
      sha256: require("node:crypto").createHash("sha256").update(bytes).digest("hex") };
  });
  return { files, manifest: { rowCount: parts.reduce((sum, rows) => sum + rows.length, 0),
    files: { latestJsonChunks: chunks } } };
}

function chunkResponse(bytes) {
  return { ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
}

function marketFixture(rows) {
  const raw = Buffer.from(JSON.stringify(rows));
  const zipped = require("node:zlib").gzipSync(raw);
  const digest = data => require("node:crypto").createHash("sha256").update(data).digest("hex");
  const path = "data/market-observations.json";
  const original = {path, size:raw.length, sha256:digest(raw)};
  const item = {path:path + ".gz", compression:"gzip", size:zipped.length, sha256:digest(zipped),
    originalPath:path, originalSize:raw.length, originalSha256:original.sha256};
  return {raw, zipped, original, item, manifest:{files:{additionalDataAssets:[item]}, compressedDownloads:[item]}};
}

test("market observations survive native, mirrored gzip and HTTP-decoded delivery", async () => {
  const app = loadAppForTest();
  const evidence = {"易车|1|甲|乙|2026":{"经销商参考价":["2026-12-24", "batch", "10.8万"]}};
  const {raw, zipped, original, item, manifest} = marketFixture([evidence]);
  assert.equal(await app.hooks.loadMarket({files:{}}), null);
  for (const [source, path, bytes] of [
    [{files:{additionalDataAssets:[original]}},original.path,raw],
    [manifest,item.path,zipped], [manifest,item.path,raw]
  ]) {
    app.setFetch(async url => { assert.equal(url, path); return chunkResponse(bytes); });
    assert.deepEqual(JSON.parse(JSON.stringify(await app.hooks.loadMarket(source))), evidence);
  }
});

test("market evidence rejects broken transport, ambiguous manifests and invalid originals", async () => {
  for (const problem of ["missing", "duplicate", "path", "digest", "size", "originalDigest",
                          "originalSize", "truncated", "decodedTamper", "shape", "offline"]) {
    const app = loadAppForTest();
    const {raw, zipped, original, item, manifest} = marketFixture(problem === "shape" ? [[],{}] : [{a:{}}]);
    if (problem === "missing") manifest.files.additionalDataAssets = [];
    if (problem === "duplicate") manifest.files.additionalDataAssets.push(original);
    if (problem === "path") item.path = "data/other.gz";
    if (problem === "digest") item.sha256 = "0".repeat(64);
    if (problem === "size") item.size += 1;
    if (problem === "originalDigest") item.originalSha256 = "0".repeat(64);
    if (problem === "originalSize") item.originalSize += 1;
    app.setFetch(async () => {
      if (problem === "offline") return {ok:false, status:404};
      if (problem === "truncated") return chunkResponse(zipped.subarray(0, -1));
      if (problem === "decodedTamper") return chunkResponse(Buffer.from(raw.toString().replace("a","b")));
      return chunkResponse(zipped);
    });
    await assert.rejects(app.hooks.loadMarket(manifest), problem);
  }
});

test("published chunks retain raw sequence despite out-of-order completion and use at most four fetches", async () => {
  const app = loadAppForTest();
  const rows = Array.from({ length: 13 }, (_, index) => ({ id: index, "原始字段": "车型" + index }));
  const fixture = chunkFixture(rows.map((row) => [row]));
  let active = 0;
  let maximum = 0;
  const completion = [];
  app.setFetch(async (path) => {
    active += 1;
    maximum = Math.max(maximum, active);
    const index = Number(path.match(/\.(\d+)\.json$/)[1]);
    await new Promise((resolve) => setTimeout(resolve, index === 0 ? 30 : 1));
    active -= 1;
    completion.push(index);
    return chunkResponse(fixture.files.get(path));
  });
  const loaded = await app.hooks.loadPublishedRows(fixture.manifest);
  assert.deepEqual(JSON.parse(JSON.stringify(loaded)), rows);
  assert.equal(maximum, 4);
  assert.notEqual(completion[0], 0);
  assert.equal(app.hooks.state.rows.length, 0, "loader does not initialize partial UI rows");
});

test("chunked and single-file datasets produce identical display rows and source counts", async () => {
  const raw = [
    row("汽车之家", 2025, "甲车 2025款"),
    row("懂车帝", 2025, "甲车 2025款"),
    row("易车", "", "易车无年款"),
    row("懂车帝", 2020, "过旧车型")
  ];
  const normal = loadAppForTest();
  normal.hooks.initializeRows(raw);
  const chunked = loadAppForTest();
  const fixture = chunkFixture([raw.slice(0, 1), raw.slice(1, 3), raw.slice(3)]);
  chunked.setFetch(async (path) => chunkResponse(fixture.files.get(path)));
  chunked.hooks.initializeRows(await chunked.hooks.loadPublishedRows(fixture.manifest));
  assert.deepEqual(JSON.parse(JSON.stringify(chunked.hooks.state.rows)), JSON.parse(JSON.stringify(normal.hooks.state.rows)));
  normal.hooks.renderResultsOnly();
  chunked.hooks.renderResultsOnly();
  for (const id of ["totalCount", "dongchediCount", "autohomeCount", "yicheCount"]) {
    assert.equal(chunked.elements.get(id).textContent, normal.elements.get(id).textContent);
  }
});

test("published loader keeps normal single-file hosting behavior", async () => {
  const app = loadAppForTest();
  const expected = [{ id: 1 }];
  let requested;
  app.setFetch(async (path) => { requested = path; return { ok: true, json: async () => expected }; });
  assert.equal(await app.hooks.loadPublishedRows({ files: { latestJson: "data/full.json" } }), expected);
  assert.equal(requested, "data/full.json");
});

test("published loader rejects missing, corrupted, truncated, and count-mismatched chunks", async (t) => {
  for (const kind of ["missing", "hash", "size", "partCount", "totalCount", "duplicate", "noCrypto", "nonArray"]) {
    await t.test(kind, async () => {
      const app = loadAppForTest();
      const fixture = chunkFixture([[{ id: 0 }], [{ id: 1 }]]);
      let bytes = fixture.files.get("data/latest.0.json");
      if (kind === "hash") { fixture.manifest.files.latestJsonChunks[0].sha256 = "0".repeat(64); }
      if (kind === "size") { fixture.manifest.files.latestJsonChunks[0].size += 1; }
      if (kind === "partCount") {
        fixture.manifest.files.latestJsonChunks[0].rowCount = 2;
        fixture.manifest.rowCount = 3;
      }
      if (kind === "totalCount") { fixture.manifest.rowCount = 99; }
      if (kind === "duplicate") { fixture.manifest.files.latestJsonChunks[1].path = "data/latest.0.json"; }
      if (kind === "noCrypto") { app.setCrypto({}); }
      if (kind === "nonArray") {
        bytes = Buffer.from("{}");
        const descriptor = fixture.manifest.files.latestJsonChunks[0];
        descriptor.size = bytes.length;
        descriptor.sha256 = require("node:crypto").createHash("sha256").update(bytes).digest("hex");
      }
      app.setFetch(async (path) => {
        if (kind === "missing" && path === "data/latest.1.json") { return { ok: false, status: 404 }; }
        return chunkResponse(path === "data/latest.0.json" ? bytes : fixture.files.get(path));
      });
      await assert.rejects(app.hooks.loadPublishedRows(fixture.manifest));
      assert.equal(app.hooks.state.rows.length, 0);
    });
  }
});

test("chunked full JSON download uses unmodified published rows instead of normalized UI rows", async () => {
  const app = loadAppForTest();
  const raw = [{ "车型名称": "甲", "上市时间": "2026-02", "原始字段": "证据" },
    { "车型名称": "乙", "上市时间": "2018.06" },
    { "车型名称": "丙", "上市时间": "2026.02", "能源类型": "纯电动", "纯电续航(km)": "300" }];
  app.hooks.state.manifest = { files: { latestJsonChunks: [{ path: "data/latest.0.json" }] } };
  app.hooks.state.publishedRawRows = raw;
  app.hooks.state.rows = [{ "车型名称": "normalized subset" }];
  app.hooks.renderDownloads();
  const link = app.elements.get("downloadList").children.find((child) => child.textContent === "完整 JSON");
  assert.ok(link);
  link.dispatch("click");
  assert.equal(app.downloads.length, 1);
  assert.deepEqual(JSON.parse(await app.downloads[0].text()), [raw[0]]);
  app.elements.get("downloadList").children.find(el => el.textContent === "完整 CSV").dispatch("click");
  assert.doesNotMatch(await app.downloads[1].text(), /乙|丙/);
});


function descendants(element) {
  return [element].concat(...(element.children || []).map(descendants));
}

class FakeElement {
  constructor(tagName = "div") {
    this.children = [];
    this.className = "";
    this.classList = { contains: (name) => this.className.split(/\s+/).includes(name) };
    this.dataset = {};
    this.disabled = false;
    this.hidden = false;
    this.listeners = {};
    this._textContent = "";
    this.value = "";
    this.validity = { valid: true };
    this.attributes = {};
    this.style = {};
    this.parentNode = null;
    this.tagName = String(tagName).toUpperCase();
  }

  get textContent() { return this._textContent; }
  set textContent(value) {
    this._textContent = String(value);
    this.children = [];
  }

  addEventListener(type, listener) { this.listeners[type] = listener; }
  click() {}
  closest(selector) {
    if (selector.startsWith(".") && this.classList.contains(selector.slice(1))) { return this; }
    return this.parentNode ? this.parentNode.closest(selector) : null;
  }
  querySelectorAll() { return []; }
  remove() {
    if (this.parentNode) {
      this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
    }
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name]; }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  dispatch(type, event = {}) {
    this.listeners[type](Object.assign({ preventDefault() {}, target: this }, event));
  }
}

// Historical examples span Jan 2024 through Dec 2026. Keep their observation
// month fixed; rolling-window and live-data tests still use their own clocks.
class December2026 extends Date {
  static now() { return Date.UTC(2026,11,31,4); }
  constructor(...args) { super(...(args.length ? args : [December2026.now()])); }
}

function loadAppForTest(Clock = Date) {
  const elements = new Map();
  const downloads = [];
  const frames = [];
  const document = {
    body: new FakeElement(),
    createDocumentFragment: () => new FakeElement(),
    createElement: (tagName) => new FakeElement(tagName),
    createTextNode: (text) => ({ textContent: text }),
    getElementById(id) {
      if (!elements.has(id)) {
        elements.set(id, new FakeElement());
      }
      return elements.get(id);
    }
  };
  const context = {
    Date: Clock,
    Blob,
    DecompressionStream,
    Response,
    TextDecoder,
    TextEncoder,
    Uint8Array,
    URL: { createObjectURL: (blob) => { downloads.push(blob); return "blob:test"; }, revokeObjectURL() {} },
    atob,
    btoa,
    crypto,
    document,
    fetch: () => new Promise(() => {}),
    localStorage: { getItem: () => null, removeItem() {}, setItem() {} },
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    window: { requestAnimationFrame: (fn) => frames.push(fn) }
  };
  context.window.window = context.window;
  context.window.crypto = crypto;

  const appPath = path.join(__dirname, "..", "docs", "app.js");
  const source = fs.readFileSync(appPath, "utf8").replace(
    /\}\(\)\);\s*$/,
    `window.CARS_TEST_HOOKS = {
      comparisonKey,comparisonGroups,comparisonReading,
      marketEvidence, pairedCatalogue, renderEquipmentText, renderFactCell, gridBounds, gridText, skuProviderConflict: skuProviderConflict,
      skuDetails, disputeBlock, capabilityFacts: row=>row[AUDIT].capabilities, marketKey: MARKET, restoreRangeCycles,
      modelPanel, profileMatches: (row,key)=>row[AUDIT].profileMatches?.get(key),
      atomicSources: typeof atomicSources === "function" ? atomicSources : undefined,
      fieldNotes: row => row[AUDIT].notes, flagged, capabilityVerdict, officialCapability, combineMakerFeeds, loadMakerFeed,
      publishedGuidePrice, officialCycleRange,
      getFilteredRows: getFilteredRows,
      keepListingMonth, beijingMonth, refreshListingMonth, shortRangeBev, admittedVehicle,
      groupRowsBySeries: groupRowsBySeries,
      sortSeriesGroups: sortSeriesGroups,
      renderCards: renderCards,
      initializeRows: initializeRows,
      loadMarket: loadMarket,
      loadPublishedRows: loadPublishedRows,
      loadFilterConfig: loadFilterConfig,
      renderDownloads: renderDownloads,
      renderEverything: renderEverything,
      renderResultsOnly: renderResultsOnly,
      renderSelectedTags: renderSelectedTags,
      snapshotFilters: snapshotFilters,
      applySnapshot: applySnapshot,
      getFilteredRows: getFilteredRows,
      keepListingMonth, beijingMonth, refreshListingMonth, shortRangeBev,
      conditionMatches: (row, condition) => filterByConditions([row], [condition]).length === 1,
      defaultRangeFilters: DEFAULT_RANGE_FILTERS,
      normalizeRowColumns: normalizeRowColumns,
      isEquipmentColumn: isEquipmentColumn,
      shouldHideColumn: shouldHideColumn,
      classifySkuColumns: classifySkuColumns,
      getFilterTaxonomy: getFilterTaxonomy,
      desktopConditionGroups: desktopConditionGroups,
      selectedCountForCategory: selectedCountForCategory,
      activateMobileCategory: activateMobileCategory,
      restoreDefaultFilters: restoreDefaultFilters,
      clearAllFilters: clearAllFilters,
      formatDataTimestamp: formatDataTimestamp,
      parseAwsRawReleaseTimestamp: parseAwsRawReleaseTimestamp,
      renderDataMeta: renderDataMeta,
      renderTableBody: renderTableBody,
      renderTableHead: renderTableHead,
      enumPanel: () => enumPopup && enumPopup.panel,
      enumTerms, enumChoices, columnType, isNumericColumn, numericObservations,
      visibleResultColumns: visibleResultColumns,
      tableColumnWidthClass: tableColumnWidthClass,
      isDenseTableValueColumn: isDenseTableValueColumn,
      planTableLayout: planTableLayout,
      syncRowScrollCaps: syncRowScrollCaps,
      compactList: compactList,
      formatColumnHeaderText: formatColumnHeaderText,
      formatTableCellDisplayText: formatTableCellDisplayText,
      formatTableModelDisplayName: formatTableModelDisplayName,
      computeTableColumnWidthMap: computeTableColumnWidthMap,
      syncTableHeaderOffsets: syncTableHeaderOffsets,
      renderColumnList: renderColumnList,
      renderFilters: renderFilters,
      availableFieldFilterColumns: availableFieldFilterColumns,
      numericStepForColumn: numericStepForColumn,
      renderCenterFilters: renderCenterFilters,
      columnPath: columnPath,
      conditionTagLabel: conditionTagLabel,
      normEnumValue: normEnumValue,
      exportCurrentCsv: exportCurrentCsv,
      exportCurrentJson: exportCurrentJson,
      skuPrice: skuPrice,
      state: state
    };
  }());`
  );
  vm.runInNewContext(source, context, { filename: appPath });
  return { elements, hooks: context.window.CARS_TEST_HOOKS, downloads,
    setFetch(fn) { context.fetch = fn; },
    enableFeedNetwork() {
      context.window.setTimeout = setTimeout;
      context.window.clearTimeout = clearTimeout;
      context.AbortController = AbortController;
    },
    setCrypto(value) { context.window.crypto = value; },
    setMatchMedia(matches) { context.window.matchMedia = () => ({ matches, addEventListener() {} }); },
    flushFrames() { let count = 0; while (frames.length) { assert.ok(++count < 10000); frames.shift()(); } },
    pendingFrames() { return frames.length; }
  };
}


test("data generation time formats to minute precision", () => {
  const { elements, hooks } = loadAppForTest();
  // 2026-08-10 11:43 UTC -> local minute precision, no seconds
  const out = hooks.formatDataTimestamp("2026-08-10T11:43:47.546481+00:00");
  assert.match(out, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/, "YYYY-MM-DD HH:mm");
  assert.ok(!/:\d{2}:\d{2}/.test(out), "no seconds in output");
  assert.equal(hooks.formatDataTimestamp(""), "", "empty iso -> empty");
  assert.equal(hooks.formatDataTimestamp("not-a-date"), "", "invalid iso -> empty");
  assert.equal(hooks.parseAwsRawReleaseTimestamp("aws-raw-20261113T230500Z"), "2026-11-13T23:05:00Z");

  hooks.state.manifest = {
    date: "20261113",
    updatedAt: "2026-11-27T10:12:44.119512+00:00",
    provenance: { awsRawRelease: "aws-raw-20261113T230500Z" },
    publication: { frontendUpdatedAt: "2026-11-28T03:00:00+00:00" },
  };
  hooks.renderDataMeta(hooks.state.manifest, 19174);
  const text = descendants(elements.get("dataMeta")).map((node) => node.textContent).join("|");
  assert.match(text, /数据爬取时间/);
  assert.match(text, /数据处理时间/);
  assert.match(text, /前端格式变化时间/);
  assert.match(text, /综合核验 19174 款车型/);
});
test("Pages combines equivalent measurement values without mixing driving cycles", () => {
  const { hooks } = loadAppForTest();
  const raw = [
    Object.assign(row("懂车帝", 2026, "甲配置"), {
      "车系": "数值样本", "纯电续航(km)": "WLTC:163|163|215 CLTC:640|640", "百公里加速(s)": "7|7.0|7.00"
    }),
    Object.assign(row("懂车帝", 2026, "乙配置"), {
      "车系": "数值样本", "纯电续航(km)": "WLTC:170/230/170|CLTC:163", "百公里加速(s)": "7.00/7.2"
    }),
    Object.assign(row("懂车帝", 2026, "另一个系列"), {
      "车系": "保留样本", "纯电续航(km)": "WLTC:待公布|CLTC:640", "百公里加速(s)": "约7秒"
    }),
    Object.assign(row("懂车帝", 2026, "有来源前缀"), {
      "车系": "保留样本", "纯电续航(km)": "懂车帝: WLTC： 170/170.0|易车:CLTC:170",
      "百公里加速(s)": "懂车帝: 7秒|易车:7.00s"
    }),
  ];
  const original = JSON.stringify(raw);
  hooks.initializeRows(raw);
  const [a, b, c, d] = hooks.state.rows;
  assert.equal(a["纯电续航(km)"], "WLTC:163/215 · CLTC:640");
  assert.equal(b["纯电续航(km)"], "WLTC:170/230 · CLTC:163");
  assert.equal(a["百公里加速(s)"], "7");
  assert.equal(b["百公里加速(s)"], "7/7.2");
  assert.equal(c["纯电续航(km)"], "WLTC:待公布|CLTC:640");
  assert.equal(c["百公里加速(s)"], "约7秒");
  assert.equal(d["纯电续航(km)"], "懂车帝:WLTC:170 · 易车:CLTC:170");
  assert.equal(d["百公里加速(s)"], "懂车帝:7");
  const groups = hooks.groupRowsBySeries(hooks.state.rows).filter((group) => group.name === "数值样本");
  const cards = hooks.renderCards(groups);
  assert.match(cards[0].meta, /WLTC:163\/215\/170\/230 · CLTC:640\/163/);
  assert.match(cards[0].meta, /百公里加速\(s\): 7-7\.2/);
  assert.equal(JSON.stringify(raw), original);
});

test("SKU expands in cards and table with exact source links only", () => {
  const { hooks, elements } = loadAppForTest();
  hooks.state.yicheSkuSlugs = { "测试品牌|链接样本": "jmev-468" };
  const common = { "车系": "链接样本", "跨源归并ID": "links-fixture" };
  hooks.initializeRows([
    Object.assign(row("汽车之家+易车", 2026, "同一车款"), common, { "车款ID": "174772", "车款ID_汽车之家": "76720", "12.3英寸": "●",
      "智慧驾驶包(整包选装)_1": "抬头显示" }),
    Object.assign(row("仅易车", 2026, "同一车款"), common, { "车款ID_易车": "174772",
      "智慧驾驶包(整包选装)_2": "○ 6000元", "易车车型链接": "https://car.yiche.com.evil.invalid/jmev-468/m174772/peizhi/" }),
    Object.assign(row("懂车帝", 2026, "同一车款"), common, { "懂车帝车型ID": "256585",
      "选装包列表": { "舒适包": { "描述": "座椅通风", "状态": "选装" } },
      "某陌生配置列": "实际属性" }),
  ]);
  assert.equal(hooks.state.rows.length, 1);
  const columns = Array.from(hooks.state.columns);
  for (const value of ["12.3英寸", "智慧驾驶包(整包选装)_1", "智慧驾驶包(整包选装)_2", "选装包列表", "易车车型链接"]) {
    assert.ok(!columns.includes(value), value);
  }
  assert.ok(columns.includes("某陌生配置列"));
  const groups = hooks.groupRowsBySeries(hooks.state.rows);
  hooks.state.expandedSeries.add(groups[0].key);
  hooks.renderCards(groups);
  const cardDetails = descendants(elements.get("cardList")).find((node) => node.className === "sku-details");
  assert.equal(cardDetails.children[0].textContent, "来源链接");
  const title = descendants(elements.get("cardList")).find(node=>node.className==="sku-toggle");
  assert.equal(title.tagName,"BUTTON");
  assert.equal(title.getAttribute("aria-expanded"),"false");
  hooks.state.mode = "table";
  hooks.renderTableBody(hooks.state.rows);
  for (const root of [elements.get("cardList"), elements.get("tableBody")]) {
    const details = descendants(root).find((node) => node.className === "sku-details");
    assert.ok(details);
    assert.equal(descendants(details).filter((node) => node.tagName === "A").length, 0);
    details.open = true;
    details.dispatch("toggle");
    details.dispatch("toggle");
    const links = descendants(details).filter((node) => node.tagName === "A");
    assert.deepEqual(links.map((node) => node.href).sort(), [
      "https://car.autohome.com.cn/config/spec/76720.html",
      "https://car.yiche.com/jmev-468/m174772/peizhi/",
      "https://www.dongchedi.com/auto/params-carIds-256585",
    ]);
    assert.ok(links.every((node) => node.rel === "noopener noreferrer"));
    assert.equal(details.children.length, 2);
    assert.ok(!descendants(details).some((node) => /舒适包|智慧驾驶包|抬头显示/.test(node.textContent)));
  }
});

test("package-only circle and dash columns stay hidden, preserving real attributes", () => {
  const { hooks, elements } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  const dependency = "1外后视镜记忆、防炫目功能：须与记忆座椅和自动防眩目内后视镜一起选";
  const first = Object.assign(row("懂车帝", 2026, "有选装"), {
    [dependency]: "○",
    "灯光扩展包": "●", "定制迎宾投影": "●", "真实布尔属性": "●",
    "零重力座椅": "第一排",
    "选装包列表": { "灯光扩展包": { "描述": "包含：定制迎宾投影、零重力座椅" } },
  });
  const second = Object.assign(row("懂车帝", 2026, "无选装"), {
    [dependency]: "-",
    "灯光扩展包": "-", "定制迎宾投影": "-", "真实布尔属性": "-", "零重力座椅": "●",
  });
  hooks.initializeRows([first, second]);
  const cols = Array.from(hooks.state.columns);
  assert.ok(!cols.includes("灯光扩展包"));
  assert.ok(!cols.includes("定制迎宾投影"));
  assert.ok(!cols.includes(dependency));
  assert.ok(cols.includes("真实布尔属性"));
  assert.ok(cols.includes("零重力座椅"));
  const groups = hooks.groupRowsBySeries(hooks.state.rows);
  hooks.state.expandedSeries.add(groups[0].key);
  hooks.renderCards(groups);
  const details = descendants(elements.get("cardList")).filter((node) => node.className === "sku-details");
  assert.equal(details.length, 2);
  for (const item of details) { item.open = true; item.dispatch("toggle"); }
  assert.ok(details.every((item) => !descendants(item).some((node) => node.className === "sku-option-packages")));
});

test("source-labelled package markers do not promote package content to attributes", () => {
  const { hooks } = loadAppForTest();
  const rows = [
    { "选装包列表": { "灯光扩展包": { "描述": "包含：定制迎宾投影、专属照地灯、真实属性、跨车系通用功能" } },
      "定制迎宾投影": "懂车帝:●", "专属照地灯": "汽车之家:○ 3000元", "真实属性": "汽车之家:前排",
      "独立布尔属性": "懂车帝:●", "跨车系通用功能": "懂车帝:●" },
    { "定制迎宾投影": "易车:-", "专属照地灯": "易车:无", "真实属性": "易车:●" },
    { "车系": "另一个车系", "跨车系通用功能": "懂车帝:●" },
  ];
  assert.equal(hooks.shouldHideColumn("跨车系通用功能", rows), false);
  assert.equal(hooks.shouldHideColumn("定制迎宾投影", rows), true);
  assert.equal(hooks.shouldHideColumn("专属照地灯", rows), true);
  assert.equal(hooks.shouldHideColumn("真实属性", rows), false);
  assert.equal(hooks.shouldHideColumn("独立布尔属性", rows), false);
  assert.equal(rows[0]["专属照地灯"], "汽车之家:○ 3000元");
});

test("named package editions and spaced legacy package pairs stay out of display columns", () => {
  const { hooks } = loadAppForTest();
  const rows = [
    { ...row("仅易车", 2026, "套件样本"), "奥迪全方位辅助包 高端版": "○", "辅助驾驶包 Pro(绑定选择泊车辅助高级版)": "○|选配",
      "豪华冬季包  _1": "前后排座椅加热,方向盘加热", "豪华冬季包  _2": "○ 3500元",
      "奥迪手机盒子": "○", "背包 收纳空间": "4L", "纯文本字段 _2": "第二项" },
    { ...row("仅汽车之家", 2026, "对照样本"), "奥迪全方位辅助包 高端版": "选配", "合法属性(高端版)": "●" },
  ];
  hooks.initializeRows(rows);
  const columns = hooks.state.columns;
  for (const name of ["奥迪全方位辅助包 高端版", "辅助驾驶包 Pro(绑定选择泊车辅助高级版)",
    "豪华冬季包  _1", "豪华冬季包  _2"]) {
    assert.equal(columns.includes(name), false, name);
  }
  for (const name of ["奥迪手机盒子", "背包 收纳空间", "纯文本字段 _2", "合法属性(高端版)"]) {
    assert.equal(columns.includes(name), true, name);
  }
});

test("numeric variants priced as options do not become independent property columns", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = { defaultVisibleColumns: ["扬声器数量"], hiddenByDefault: [], conditions: [] };
  const samples = {
    "扬声器数量(个)(27)": "○ 15800元",
    "副驾驶屏幕尺寸(14)": "汽车之家:○ 暂无价格",
    "激光雷达数量(2)": "○ 暂无价格",
    "激光雷达数量(1)": "支持|○ 暂无价格",
    "激光雷达数量(3)": "○ 5000元|●",
    "外置扬声器数量(3)": "○ 5000元",
    "扬声器数量": "12",
  };
  const rows = [samples, {"激光雷达数量(2)": "-", "扬声器数量(个)(27)": "—"}];
  for (const column of ["扬声器数量(个)(27)", "副驾驶屏幕尺寸(14)", "激光雷达数量(2)"]) {
    assert.equal(hooks.shouldHideColumn(column, rows), true, column);
  }
  for (const column of ["激光雷达数量(1)", "激光雷达数量(3)", "外置扬声器数量(3)", "扬声器数量"]) {
    assert.equal(hooks.shouldHideColumn(column, rows), false, column);
  }
});

test("concrete audio and wheel choices with only optional observations stay out of display columns", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = { defaultVisibleColumns: ["扬声器数量"], hiddenByDefault: [], conditions: [] };
  const choices = {
    "14扬声器哈曼卡顿音响":"○",
    "23扬声器":"选配",
    "音响品牌(劲浪)":"○ 暂无价格",
    "5辐V型设计车轮":"选配",
    "前19英寸，后20英寸锻造轮圈，双辐式样825M型，双色":"○|选配",
  };
  const preserved = {
    "扬声器数量":"14",
    "40W外置扬声器":"●",
    "定制轮毂颜色":"选配",
    "20扬声器高级定制音响":"选配|标配",
    "NEVO Sound天枢源声音响系统":"●",
  };
  const rows = [{...choices,...preserved}];
  for (const column of Object.keys(choices)) assert.equal(hooks.shouldHideColumn(column, rows), true, column);
  for (const column of Object.keys(preserved)) assert.equal(hooks.shouldHideColumn(column, rows), false, column);
});

test("branded audio option spellings use the same evidence rule without hiding standard equipment", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = {defaultVisibleColumns: ["音响品牌"], hiddenByDefault: []};
  const optional = {
    "Bang & Olufsen 豪华音响系统带头枕音响": "○",
    "Bang&Olufsen豪华音响系统+头枕音响": "○|选配",
    "Bowers & Wilkins环绕式音响系统": "易车:○ 暂无价格",
  };
  const retained = {
    "音响品牌": "Bang & Olufsen",
    "Bang & Olufsen豪华音响系统": "○|标配",
    "Bang & Olufsen扬声器数量": "14",
    "NEVO Sound天枢源声音响系统": "●",
  };
  const rows = [{...optional, ...retained}];
  for (const column of Object.keys(optional)) assert.equal(hooks.shouldHideColumn(column, rows), true, column);
  for (const column of Object.keys(retained)) assert.equal(hooks.shouldHideColumn(column, rows), false, column);
});

test("option-only numbered safety systems and home charger packages stay out of display columns", () => {
  const hooks = loadAppForTest().hooks;
  hooks.state.config = { hiddenByDefault: [], defaultVisibleColumns: [], conditions: [] };
  const rows = [
    {"360°全场景安全系统1":"选配", "360°全场景安全系统2":"选装", "7kW智能家充桩套餐_30米_":"选配",
     "21英寸星芒轮毂武士黑版":"选配", "21寸六芒星驰样式":"○", "普通套餐":"选配",
     "180°透明底盘":"●", "360°全景透明影像系统_2":"●", "21英寸光幅轮毂":"●",
     "360°全场景安全系统3":"选配"},
    {"360°全场景安全系统3":"●", "21英寸光幅轮毂":"选配", "7kW智能家充桩套餐_30米_":"-"},
  ];
  const columns = new Set(Object.keys(rows[0]).filter((name) => hooks.shouldHideColumn(name, rows)));
  ["360°全场景安全系统1", "360°全场景安全系统2", "7kW智能家充桩套餐_30米_",
   "21英寸星芒轮毂武士黑版", "21寸六芒星驰样式"].forEach((name) => assert.equal(columns.has(name), true, name));
  ["普通套餐", "180°透明底盘", "360°全景透明影像系统_2", "21英寸光幅轮毂",
   "360°全场景安全系统3"].forEach((name) => assert.equal(columns.has(name), false, name));
});

test("sized option values without package metadata stay out of display columns", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  const choices = {
    "19英寸AMG双五辐轻合金车轮": "○|选配",
    "19英寸M轻合金轮圈": "○|选配",
    "21英寸光幅轮毂": "选配",
    "5幅Y型金属磨砂灰色车轮": "○|选配",
    "12.3寸全彩液晶仪表": "○",
    "7座_2": "选装",
  };
  hooks.initializeRows([
    Object.assign(row("易车", 2026, "有选装"), choices, {
      "180°透明底盘": "○", "轮圈尺寸(英寸)": "19", "座位数(个)": "7",
      "21英寸星芒轮毂": "●", "21英寸实测轮圈": "21",
    }),
    Object.assign(row("汽车之家", 2026, "无选装"), {
      "19英寸AMG双五辐轻合金车轮": "-", "21英寸星芒轮毂": "选装",
      "21英寸实测轮圈": "选配",
    }),
  ]);
  const columns = Array.from(hooks.state.columns);
  for (const name of Object.keys(choices)) assert.ok(!columns.includes(name), name);
  for (const name of ["底盘透视", "轮圈尺寸(英寸)", "座位数(个)", "21英寸星芒轮毂", "21英寸实测轮圈"]) {
    assert.ok(columns.includes(name), name);
  }
});

test("SKU details identify the provider whose exact link is unavailable", () => {
  const { hooks, elements } = loadAppForTest();
  hooks.initializeRows([
    Object.assign(row("汽车之家+懂车帝(车系级)", 2026, "双源样本"), { "车款ID": "76720" }),
  ]);
  const groups = hooks.groupRowsBySeries(hooks.state.rows);
  hooks.state.expandedSeries.add(groups[0].key);
  hooks.renderCards(groups);
  const item = descendants(elements.get("cardList")).find((node) => node.className === "sku-details");
  item.open = true;
  item.dispatch("toggle");
  const content = descendants(item);
  assert.equal(hooks.state.rows[0]["交叉核验"], "多源记录");
  assert.ok(!descendants(elements.get("cardList")).some((node) => node.className === "verified-badge"));
  assert.deepEqual(content.filter((node) => node.tagName === "A").map((node) => node.href),
    ["https://car.autohome.com.cn/config/spec/76720.html"]);
  assert.ok(content.some((node) => node.textContent === "懂车帝 · 暂无可确认的车款链接"));
});

test("dual-source badge requires exact SKU links from two distinct providers", () => {
  const { hooks, elements } = loadAppForTest();
  hooks.initializeRows([
    {...row("汽车之家+懂车帝", 2026, "有两家车款链接"), "车款ID_汽车之家": "76720", "车款ID_懂车帝": "125324"},
    {...row("汽车之家+易车", 2026, "没有车款链接")},
  ]);
  assert.equal(hooks.state.rows[0]["交叉核验"], "双源核验");
  assert.equal(hooks.state.rows[1]["交叉核验"], "多源记录");
  const groups = hooks.groupRowsBySeries(hooks.state.rows);
  groups.forEach(group => hooks.state.expandedSeries.add(group.key));
  hooks.renderCards(groups);
  const badges = descendants(elements.get("cardList")).filter(node => node.className === "verified-badge");
  assert.equal(badges.length, 1);
  const linked = descendants(elements.get("cardList")).find(node => node.className === "sku-details");
  linked.open = true;
  linked.dispatch("toggle");
  assert.equal(descendants(linked).filter(node => node.tagName === "A").length, 2);
});

test("conflicting source links in one annotated SKU do not count towards verification", () => {
  const { hooks, elements } = loadAppForTest();
  const first = {...row("汽车之家+懂车帝", 2026, "组合车款"), "跨源归并ID": "test-conflict",
    "汽车之家车款ID": "76720", "懂车帝车型ID": "125324"};
  const second = {...first, "汽车之家车款ID": "76721"};
  for (const records of [[first, second], [second, first]]) {
    hooks.initializeRows(records);
    assert.equal(hooks.state.rows.length, 1);
    assert.equal(hooks.state.rows[0]["交叉核验"], "多源记录");
    const groups = hooks.groupRowsBySeries(hooks.state.rows);
    hooks.state.expandedSeries.add(groups[0].key);
    hooks.renderCards(groups);
    const details = descendants(elements.get("cardList")).find(node => node.className === "sku-details");
    details.open = true;
    details.dispatch("toggle");
    assert.deepEqual(descendants(details).filter(node => node.tagName === "A").map(node => node.href),
      ["https://www.dongchedi.com/auto/params-carIds-125324"]);
    assert.ok(descendants(details).some(node => node.textContent === "汽车之家 · 暂无可确认的车款链接"));
  }
});

test("911 Cabriolet does not borrow the hardtop's Dongchedi SKU ID or sale status", () => {
  const { hooks, elements } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  const wrong = {...row("汽车之家+懂车帝", 2026, "保时捷911 2026款 Carrera Cabriolet 3.0T"),
    "品牌": "保时捷", "车系": "保时捷911", "车款ID": "75254", "懂车帝车型ID": "252828",
    "车款ID_懂车帝": "252828", "上市状态_懂车帝": "在售"};
  const hardtop = {...wrong, "车型名称": "2026款 Carrera 3.0T", "车款ID": "75250"};
  const correct = {...wrong, "懂车帝车型ID": "252832", "车款ID_懂车帝": "252832"};
  hooks.initializeRows([wrong, hardtop]);
  for (const item of hooks.state.rows) {
    const isCabriolet = item["车型名称"].includes("Cabriolet");
    assert.equal(item["交叉核验"], isCabriolet ? "多源记录" : "双源核验");
    assert.equal(item["懂车帝车型ID"], isCabriolet ? undefined : "252828");
    assert.equal(item["上市状态_懂车帝"], isCabriolet ? undefined : "在售");
  }
  const groups = hooks.groupRowsBySeries(hooks.state.rows);
  hooks.state.expandedSeries.add(groups[0].key);
  hooks.renderCards(groups);
  for (const detail of descendants(elements.get("cardList")).filter(node => node.className === "sku-details")) {
    detail.open = true;
    detail.dispatch("toggle");
    const links = descendants(detail).filter(node => node.tagName === "A").map(node => node.href);
    if (links.includes("https://car.autohome.com.cn/config/spec/75254.html")) {
      assert.deepEqual(links, ["https://car.autohome.com.cn/config/spec/75254.html"]);
    }
  }
  hooks.initializeRows([correct]);
  assert.equal(hooks.state.rows[0]["懂车帝车型ID"], "252832");
  assert.equal(hooks.state.rows[0]["交叉核验"], "双源核验");
  assert.equal(wrong["懂车帝车型ID"], "252828");
});

test("conflicting legacy Dongchedi IDs cannot attach to the same annotated cluster", () => {
  const { hooks } = loadAppForTest();
  const annotation = { "跨源归并ID": "linked-cohort" };
  const max = {...row("仅懂车帝", 2026, "Max"), ...annotation, "懂车帝车型ID": "253768", "官方指导价": "28.99万"};
  const plus = {...row("仅懂车帝", 2026, "Max Plus"), ...annotation, "懂车帝车型ID": "262910", "官方指导价": "26.99万"};
  const autohome = {...row("仅汽车之家", 2026, "Max Plus"), ...annotation, "车款ID_汽车之家": "79167", "官方指导价": "26.99万"};
  for (const rows of [[max, plus, autohome], [autohome, plus, max], [plus, autohome, max]]) {
    hooks.initializeRows(rows);
    assert.equal(hooks.state.rows.length, 3);
    assert.ok(hooks.state.rows.every(r => r["交叉核验"] === "单源数据"));
  }
});

test("frontend preserves distinct provider SKU identities even when names and generic IDs match", () => {
  const { hooks } = loadAppForTest();
  const first = { ...row("仅汽车之家", 2026, "测试款"), "车款ID": "76215", "车款ID_汽车之家": "76215" };
  const other = { ...row("仅懂车帝", 2026, "测试款"), "车款ID": "76215", "车款ID_懂车帝": "76215" };
  const ambiguous = { ...row("汽车之家+懂车帝", 2026, "测试款"), "车款ID": "76215" };
  for (const rows of [[first, ambiguous, other], [ambiguous, other, first]]) {
    hooks.initializeRows(rows);
    assert.equal(hooks.state.rows.length, 3);
  }

  const distinct = { ...other, "车款ID": "162153", "车款ID_懂车帝": "162153" };
  const legacy = row("汽车之家+懂车帝", 2026, "测试款");
  for (const rows of [[first, distinct], [first, legacy, distinct], [distinct, legacy, first]]) {
    hooks.initializeRows(rows);
    assert.equal(hooks.state.rows.length, rows.length);
  }
  const annotated = "跨源归并ID";
  hooks.initializeRows([{ ...first, [annotated]: "verified-1" }, { ...distinct, [annotated]: "verified-1" }]);
  assert.equal(hooks.state.rows.length, 1);

  hooks.initializeRows([first, { ...first, "车款ID_汽车之家": "76216" }]);
  assert.equal(hooks.state.rows.length, 2);

  hooks.initializeRows([first, { ...first }]);
  assert.equal(hooks.state.rows.length, 1);
});

test("SKU links reject a conflicting source ID and do not use an ambiguous mixed ID", () => {
  const { hooks, elements } = loadAppForTest();
  hooks.initializeRows([
    Object.assign(row("汽车之家+懂车帝+易车", 2026, "来源ID冲突"), {
      "车款ID": "174772", "车款ID_汽车之家": "76720", "汽车之家车款ID": "76721",
      "车款ID_易车": "174772", "易车车型ID": "174773",
      "易车车型链接": "https://car.yiche.com/jmev-468/m174772/peizhi/",
    }),
    Object.assign(row("汽车之家+易车", 2026, "来源ID缺失"), { "车款ID": "174772" }),
  ]);
  const groups = hooks.groupRowsBySeries(hooks.state.rows);
  hooks.state.expandedSeries.add(groups[0].key);
  hooks.renderCards(groups);
  const details = descendants(elements.get("cardList")).filter((node) => node.className === "sku-details");
  assert.equal(details.length, 2);
  for (const item of details) {
    item.open = true;
    item.dispatch("toggle");
    assert.ok(!descendants(item).some((node) => node.tagName === "A"));
    assert.ok(descendants(item).some((node) => node.textContent === "汽车之家 · 暂无可确认的车款链接"));
    assert.ok(descendants(item).some((node) => node.textContent === "易车 · 暂无可确认的车款链接"));
  }
});

test("core energy, dimensions and rear-wheel steering have the requested defaults", () => {
  const { hooks, elements } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  hooks.initializeRows([Object.assign(row("懂车帝", 2026, "尺寸样本"), {
    "能源类型": "纯电动", "长*宽*高(mm)": "5000*1900*1500"
  })]);
  const conditions = Object.fromEntries(hooks.state.config.conditions.map(c => [c.id, c]));
  assert.equal(hooks.state.featureFilters.energy_type, undefined);
  assert.equal(hooks.state.rangeFilters.vehicle_length, undefined);
  assert.ok(hooks.conditionMatches({ "长(mm)": "5001mm" }, conditions.vehicle_length));
  hooks.renderCenterFilters();
  const center = elements.get("centerConditionList");
  const lengthToggle = () => descendants(center).find(node =>
    node.type === "checkbox" && node.dataset.conditionId === "vehicle_length");
  const toggle = lengthToggle();
  assert.equal(toggle.checked, false);
  toggle.checked = true;
  center.dispatch("change", { target: toggle });
  assert.equal(hooks.state.rangeFilters.vehicle_length.max, "5000");
  assert.equal(hooks.state.rangeFilters.vehicle_height.max, "1600");
  assert.ok(!hooks.state.featureFilters.rear_wheel_steering);
  assert.ok(hooks.conditionMatches(hooks.state.rows[0], conditions.vehicle_length));
  assert.ok(hooks.conditionMatches(hooks.state.rows[0], conditions.vehicle_height));
  assert.equal(hooks.conditionMatches({ "长(mm)": "5001mm" }, conditions.vehicle_length), false);
  hooks.restoreDefaultFilters();
  assert.equal(lengthToggle().checked, false);
  assert.equal(hooks.state.rangeFilters.vehicle_length, undefined);
  assert.equal(hooks.state.rangeFilters.curb_weight.max, "2200");
  assert.equal(hooks.state.rangeFilters.vehicle_height.max, "1600");
  for (const height of ["1501", "1510", "1600"]) {
    assert.ok(hooks.conditionMatches({ "高(mm)": height }, conditions.vehicle_height));
  }
  assert.equal(hooks.conditionMatches({ "高(mm)": "1601" }, conditions.vehicle_height), false);
  assert.equal(hooks.conditionMatches({}, conditions.vehicle_height), false);
  assert.ok(hooks.conditionMatches({ "能源类型": "增程式" }, conditions.energy_type));
  hooks.state.featureFilters.energy_type = ["bev"];
  assert.ok(hooks.conditionMatches({ "能源类型": "纯电动|纯电" }, conditions.energy_type));
  assert.equal(hooks.conditionMatches({ "能源类型": "增程式纯电动" }, conditions.energy_type), false);
  assert.equal(hooks.conditionMatches({ "能源类型": "纯电动|汽油" }, conditions.energy_type), false);
  hooks.restoreDefaultFilters();
  hooks.renderCenterFilters();
  const inputs = descendants(elements.get("centerConditionList")).filter(node => node.type === "checkbox" && node.dataset.conditionId === "energy_type");
  assert.equal(inputs.filter(node => node.checked).map(node => node.dataset.conditionChoice).join(","), "");
  const rangeExtender = inputs.find(node => node.dataset.conditionChoice === "erev");
  rangeExtender.checked = true;
  elements.get("centerConditionList").dispatch("change", { target: rangeExtender });
  assert.ok(hooks.conditionMatches({ "能源类型": "增程式纯电动" }, conditions.energy_type));
  hooks.state.featureFilters.rear_wheel_steering = true;
  assert.ok(hooks.conditionMatches({ "主动后轮转向": "●" }, conditions.rear_wheel_steering));
  assert.equal(hooks.conditionMatches({ "后轮转向": "选装" }, conditions.rear_wheel_steering), true);
  assert.equal(hooks.conditionMatches({ "四轮驱动": "●" }, conditions.rear_wheel_steering), false);
});

test("an allowed range gap still requires all reported classes to be selected and later equipment to match", () => {
  const { hooks } = loadAppForTest();
  const { state } = hooks;
  state.saleScope = "all";
  state.config = { conditions: [
    { id: "turning_radius", type: "range", field: "半径(m)", allowMissing: true },
    { id: "drive_mode", type: "pagesChoice", field: "驱动方式" },
    { id: "rear_wheel_steering", type: "pagesEquipment", fields: ["后轮转向"] }
  ] };
  state.rangeFilters = { turning_radius: { max: "5.5" } };
  state.featureFilters = { drive_mode: ["awd"], rear_wheel_steering: true };
  const sample = (drive, radius = "-", steering = "●") =>
    ({ "驱动方式": drive, "半径(m)": radius, "后轮转向": steering });
  state.rows = [
    sample("易车:四驱|前置四驱"),
    sample("四驱／前驱"),
    sample("前驱|四驱"),
    sample(""),
    sample("四驱", "待核实"),
    sample("四驱", "-", "不支持")
  ];
  const drives = () => Array.from(hooks.getFilteredRows(), item => item["驱动方式"]);
  assert.deepEqual(drives(), ["易车:四驱|前置四驱"]);
  state.featureFilters.drive_mode = ["awd", "fwd"];
  assert.deepEqual(drives(), ["易车:四驱|前置四驱", "四驱／前驱", "前驱|四驱"]);
  state.featureFilters.drive_mode = [];
  assert.deepEqual(drives(), ["易车:四驱|前置四驱", "四驱／前驱", "前驱|四驱", ""]);
});

test("numeric SKU columns and field filters use inclusive bounds and preserve old equality", () => {
  const { hooks, elements } = loadAppForTest();
  hooks.initializeRows([
    Object.assign(row("懂车帝", 2026, "矮"), { "样本值(mm)": "1495mm" }),
    Object.assign(row("懂车帝", 2026, "中"), { "样本值(mm)": "1500" }),
    Object.assign(row("懂车帝", 2026, "高"), { "样本值(mm)": "1505" }),
    Object.assign(row("懂车帝", 2026, "空"), { "样本值(mm)": "-" }),
  ]);
  hooks.state.saleScope = "all";
  hooks.state.visibleColumns = new Set(["车型名称", "样本值(mm)"]);
  hooks.renderTableHead();
  const inputs = descendants(elements.get("tableHead")).filter(node => node.tagName === "INPUT");
  const numeric = inputs.filter(node => node.dataset.column === "样本值(mm)");
  assert.deepEqual(numeric.map(node => node.dataset.columnBound), ["min", "max"]);
  assert.equal(inputs.filter(node => node.dataset.column === "车型名称").length, 1);
  const names = () => Array.from(hooks.getFilteredRows(), x => x["车型名称"]).sort();
  const selectedField = elements.get("fieldSelect");
  selectedField.value = numeric[0].dataset.column;
  selectedField.dispatch("change");
  numeric[0].value = "1495";
  elements.get("tableHead").dispatch("input", { target: numeric[0] });
  numeric[1].value = "1500";
  elements.get("tableHead").dispatch("input", { target: numeric[1] });
  assert.equal(elements.get("fieldMin").value, "1495");
  assert.equal(elements.get("fieldMax").value, "1500");
  assert.deepEqual(names(), ["中", "矮"]);
  const field = elements.get("fieldSelect");
  field.value = "样本值(mm)";
  field.dispatch("change");
  assert.ok(!elements.get("fieldMin").hidden && !elements.get("fieldMax").hidden);
  elements.get("fieldMin").value = "";
  elements.get("fieldMax").value = "1495";
  elements.get("applyFieldFilter").dispatch("click");
  assert.deepEqual(names(), ["矮"]);
  hooks.state.columnFilters["样本值(mm)"] = { operator: "equals", value: "1500" };
  assert.deepEqual(names(), ["中"]);
});

test("real range aliases retain their cycle and card control reflects inherited price", () => {
  const { hooks, elements } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  const raw = [
    Object.assign(row("懂车帝", 2026, "元境智行版"), { "车系": "极狐 阿尔法T5", "能源类型": "增程式",
      "纯电续航(km)": "CLTC:215 / WLTC:163", "WLTC纯电续航里程(km)": "163",
      "纯电续航(CLTC)": "215", "纯电续航里程(km)": "163" }),
    Object.assign(row("易车", 2026, "230 Pro"), { "车系": "风云T9L", "能源类型": "插电式混合动力",
      "纯电续航(km)": "CLTC:230 / WLTC:170", "CLTC纯电续航(km)": "230",
      "WLTC纯电续航(km)": "170", "WLTC纯电续航里程(km)": "170" }),
    Object.assign(row("易车", 2026, "200 四驱"), { "车系": "风云T9L", "能源类型": "插电式混合动力",
      "纯电续航(km)": "CLTC:200 / WLTC:140", "CLTC纯电续航(km)": "200",
      "WLTC纯电续航(km)": "140", "WLTC纯电续航里程(km)": "140" }),
    Object.assign(row("懂车帝", 2026, "保留工况差异"), { "车系": "测试工况", "能源类型": "增程式",
      "纯电续航(km)": "CLTC:170 / WLTC:163|163", "WLTC纯电续航里程(km)": "170" }),
  ];
  const expected = ["CLTC:215 · WLTC:163", "CLTC:230 · WLTC:170", "CLTC:200 · WLTC:140", "CLTC:170 · WLTC:163/170"];
  hooks.initializeRows(raw);
  assert.deepEqual(Array.from(hooks.state.rows, (item) => item["纯电续航(km)"]), expected);
  const groups = hooks.groupRowsBySeries(hooks.state.rows);
  const cards = hooks.renderCards(groups);
  const t9 = groups.findIndex((group) => group.name === "风云T9L");
  assert.match(cards[t9].meta, /CLTC:230\/200 · WLTC:170\/140/);
  assert.equal(elements.get("cardSortSelect").value, "官方指导价:asc");
  assert.equal(hooks.state.cardSort, null);
  hooks.state.sortField = "车系";
  hooks.renderCards(groups);
  assert.equal(elements.get("cardSortSelect").value, "default");
  hooks.state.cardSort = { field: "纯电续航(km)", dir: "desc" };
  hooks.renderCards(groups);
  assert.equal(elements.get("cardSortSelect").value, "纯电续航(km):desc");
});

test("card sort by price orders series groups", () => {
  const { hooks } = loadAppForTest();
  hooks.initializeRows([
    Object.assign(row("汽车之家+懂车帝", 2025, "甲系列 2025款"), { "车系": "甲系列", "官方指导价": "20.5", "百公里加速(s)": "5.2", "纯电续航(km)": "600" }),
    Object.assign(row("汽车之家", 2025, "乙系列 2025款"), { "车系": "乙系列", "官方指导价": "12.8", "百公里加速(s)": "6.9", "纯电续航(km)": "400" }),
    Object.assign(row("懂车帝", 2025, "丙系列 2025款"), { "车系": "丙系列", "官方指导价": "30.0", "百公里加速(s)": "3.9", "纯电续航(km)": "700" }),
  ]);
  let groups = hooks.groupRowsBySeries(hooks.getFilteredRows());
  hooks.state.cardSort = { field: "官方指导价", dir: "asc" };
  groups = hooks.sortSeriesGroups(groups);
  assert.equal(groups[0].name.includes("乙"), true);
  assert.equal(groups[2].name.includes("丙"), true);
  hooks.state.cardSort = { field: "百公里加速(s)", dir: "asc" };
  groups = hooks.sortSeriesGroups(groups);
  assert.equal(groups[0].name.includes("丙"), true);
  hooks.state.cardSort = null;
  groups = hooks.groupRowsBySeries(hooks.getFilteredRows());
  assert.equal(groups[0].rows[0]["数据来源"].includes("汽车之家"), true);
});

test("series grouping preserves input order and uses the first best price for tie-breaking", () => {
  const { hooks } = loadAppForTest();
  const rows = [
    { 车系: "B", 车型名称: "M9", 官方指导价: "-" },
    { 车系: "A", 车型名称: "M2", 官方指导价: "12万" },
    { 车系: "B", 车型名称: "M3", 官方指导价: "120000元|18万" },
    { 车系: "B", 车型名称: "M1", 官方指导价: "12万" }
  ];
  const price = { field: "官方指导价", dir: "desc" };
  const model = { field: "车型名称", dir: "asc" };
  hooks.state.sortLevels = [model, price];
  const unranked = hooks.groupRowsBySeries(rows);
  assert.deepEqual(Array.from(unranked, group => group.name), ["B", "A"]);
  assert.equal(unranked[0].representative, rows[0]);
  assert.equal(unranked[0].price, null);

  hooks.state.sortLevels = [price, model];
  const ranked = hooks.groupRowsBySeries(rows);
  assert.deepEqual(Array.from(ranked, group => group.name), ["A", "B"]);
  assert.equal(ranked[1].price, 12);
  assert.equal(ranked[1].representative, rows[2]);
  assert.equal(ranked[1].order, 0);
  assert.deepEqual(Array.from(ranked[1].rows), [rows[0], rows[2], rows[3]]);
});

test("missing prices tie on both models and series so the next sort level decides", () => {
  const { hooks } = loadAppForTest();
  const sample = (series, name, price) => ({ ...row("示例", 2026, name), 车系: series, 官方指导价: price });
  hooks.state.rows = [sample("A", "Y", "-"), sample("B", "X", "0万"), sample("C", "Z", "10万")];
  hooks.state.sortLevels = [{ field: "官方指导价", dir: "desc" }, { field: "车型名称", dir: "asc" }];
  assert.deepEqual(Array.from(hooks.getFilteredRows(), item => item.车型名称), ["Z", "X", "Y"]);
  assert.deepEqual(Array.from(hooks.groupRowsBySeries(hooks.state.rows), group => group.name), ["C", "B", "A"]);
});

test("card sorting keeps zero and puts missing values last within and across series", () => {
  const { hooks } = loadAppForTest();
  const field = "纯电续航(km)";
  const groups = hooks.groupRowsBySeries([
    { 车系: "A" }, { 车系: "B", [field]: "-" }, { 车系: "B", [field]: 0 },
    { 车系: "B", [field]: 80 }, { 车系: "C", [field]: 90 }
  ]);
  for (const dir of ["asc", "desc"]) {
    hooks.state.cardSort = { field, dir };
    const sorted = hooks.sortSeriesGroups(groups);
    assert.deepEqual(Array.from(sorted, group => group.name), dir === "asc" ? ["B", "C", "A"] : ["C", "B", "A"]);
    const mixed = sorted.find(group => group.name === "B");
    assert.deepEqual(Array.from(mixed.rows, item => item[field]), dir === "asc" ? [0, 80, "-"] : [80, 0, "-"]);
    assert.equal(mixed.representative, mixed.rows[0]);
  }
});

test("official price is the default for models and series, with unknowns last", () => {
  const { hooks } = loadAppForTest();
  hooks.initializeRows([
    Object.assign(row("汽车之家+易车+懂车帝", 2026, "多源贵车"), { "车系": "贵车系", "官方指导价": "20.00万" }),
    Object.assign(row("懂车帝", 2026, "单源便宜车"), { "车系": "低价车系", "官方指导价": "90000元" }),
    Object.assign(row("懂车帝", 2026, "另一车款"), { "车系": "低价车系", "官方指导价": "15万" }),
    Object.assign(row("懂车帝", 2026, "未定价车"), { "车系": "未定价车系", "官方指导价": "0万" })
  ]);
  const names = () => Array.from(hooks.getFilteredRows(), (item) => item["车型名称"]);
  const groups = () => hooks.groupRowsBySeries(hooks.getFilteredRows());
  assert.deepEqual(names(), ["单源便宜车", "另一车款", "多源贵车", "未定价车"]);
  assert.deepEqual(Array.from(groups(), (group) => group.name), ["低价车系", "贵车系", "未定价车系"]);
  assert.equal(groups()[0].representative["车型名称"], "单源便宜车");

  hooks.state.sortDir = "desc";
  assert.deepEqual(names(), ["多源贵车", "另一车款", "单源便宜车", "未定价车"]);
  const manual = hooks.snapshotFilters();
  hooks.state.cardSort = { field: "数据来源", dir: "desc" };
  hooks.restoreDefaultFilters();
  assert.equal(hooks.state.cardSort, null);
  assert.deepEqual(names(), ["单源便宜车", "另一车款", "多源贵车", "未定价车"]);
  hooks.applySnapshot(manual);
  assert.deepEqual(names(), ["多源贵车", "另一车款", "单源便宜车", "未定价车"]);
  hooks.state.sortField = "";
  hooks.state.sortLevels = [];
  assert.equal(names()[0], "多源贵车", "clearing a sort retains the relevance order");
});

test("per-source range aliases merge only for electrified rows and never treat 999 as a range", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = Object.assign({}, hooks.state.config, {
    columnAliases: {
      "纯电续航(km)": ["纯电续航里程(km)", "WLTC纯电续航里程(km)", "CLTC纯电续航(km)"]
    }
  });
  hooks.initializeRows([
    Object.assign(row("懂车帝", 2026, "纯电别名"), { "能源类型": "纯电动", "纯电续航(km)": "0", "纯电续航里程(km)": "560" }),
    Object.assign(row("懂车帝", 2026, "插混别名"), { "能源类型": "插电式混合动力", "纯电续航(km)": "0", "纯电续航里程(km)": "155" }),
    Object.assign(row("懂车帝", 2026, "燃油哨兵"), { "能源类型": "汽油", "纯电续航(km)": "0", "WLTC纯电续航里程(km)": "999" }),
    Object.assign(row("懂车帝", 2026, "燃油伪里程"), { "能源类型": "汽油", "纯电续航(km)": "0", "纯电续航里程(km)": "400" })
  ]);
  const byName = {};
  hooks.state.rows.forEach((item) => { byName[item["车型名称"]] = item; });
  assert.equal(Number(byName["纯电别名"]["纯电续航(km)"]), 560);
  assert.equal(Number(byName["插混别名"]["纯电续航(km)"]), 155);
  assert.ok(!(Number(byName["燃油哨兵"]["纯电续航(km)"]) >= 150), "999 sentinel stays unknown");
  assert.notEqual(String(byName["燃油哨兵"]["纯电续航(km)"] || ""), "999");
  assert.ok(!(Number(byName["燃油伪里程"]["纯电续航(km)"]) >= 150), "fuel-only rows never gain electric range from aliases");
});

function row(source, year, name) {
  // Generic filter fixtures meet the center's mandatory startup requirement.
  return {...rowWithoutStartup(source, year, name), "远程启动": "●"};
}

function rowWithoutStartup(source, year, name) {
  return {
    "数据来源": source,
    "品牌": "测试品牌",
    "车系": "测试车系",
    "车型名称": name,
    // Explicit synthetic evidence: generic filter fixtures are known in-sale and priced.
    "易车上市状态": "approved",
    "官方指导价": "20万",
    "年款": String(year)
  };
}

test("Pages only uses the deduplicated three-year display set for source coverage and totals", () => {
  const { elements, hooks } = loadAppForTest(December2026);

  assert.equal(typeof hooks.atomicSources, "function");
  assert.deepEqual(
    Array.from(hooks.atomicSources("汽车之家+懂车帝(车系级)")).sort(),
    ["懂车帝", "汽车之家"].sort()
  );
  assert.deepEqual(Array.from(hooks.atomicSources("合作数据源")), ["合作数据源"]);
  assert.deepEqual(
    Array.from(hooks.atomicSources("合作数据源+懂车帝")).sort(),
    ["合作数据源", "懂车帝"].sort()
  );

  hooks.initializeRows([
    row("仅懂车帝", 2023, "旧款"),
    row("汽车之家+懂车帝+易车(车系级)", 2024, "双源款"),
    row("仅懂车帝", 2025, "懂车帝款"),
    row("合作数据源+易车", 2024, "未知来源合并款"),
    row("仅懂车帝", 2024, "未知来源合并款"),
    { "数据来源": "仅易车", "品牌": "测试品牌", "车系": "测试车系", "车型名称": "易车无年款款" },
    row("仅懂车帝", 2025, "分行双源款"),
    row("仅汽车之家+易车", 2025, "分行双源款")
  ]);
  hooks.renderResultsOnly();

  assert.equal(hooks.state.rows.length, 5);
  assert.equal(
    JSON.stringify(hooks.state.rows.map((item) => item["车型名称"]).sort()),
    JSON.stringify(["分行双源款", "双源款", "懂车帝款", "易车无年款款", "未知来源合并款"].sort())
  );

  const verified = hooks.state.rows.find((item) => item["车型名称"] === "双源款");
  assert.equal(verified["交叉核验"], "多源记录");
  assert.deepEqual(
    verified["数据来源"].split(" + ").sort(),
    ["懂车帝", "汽车之家", "易车"].sort()
  );
  assert.equal(verified["核验来源"], "-");

  const unknown = hooks.state.rows.find((item) => item["车型名称"] === "未知来源合并款");
  assert.equal(unknown["交叉核验"], "多源记录");
  assert.deepEqual(
    unknown["数据来源"].split(" + ").sort(),
    ["合作数据源", "懂车帝", "易车"].sort()
  );
  assert.equal(unknown["核验来源"], "-");

  const splitSource = hooks.state.rows.find((item) => item["车型名称"] === "分行双源款");
  assert.equal(splitSource["交叉核验"], "多源记录");
  assert.deepEqual(
    splitSource["数据来源"].split(" + ").sort(),
    ["懂车帝", "汽车之家", "易车"].sort()
  );
  assert.equal(splitSource["核验来源"], "-");

  assert.equal(elements.get("visibleCount").textContent, "4", "unknown sale status is excluded only from the default scope");
  hooks.state.saleScope = "all";
  assert.equal(hooks.getFilteredRows().length, 5, "all recorded rows remain available");
  assert.equal(elements.get("totalCount").textContent, "5");
  assert.equal(elements.get("verifiedCount").textContent, "0");
  assert.equal(elements.get("dongchediCount").textContent, "4");
  assert.equal(elements.get("autohomeCount").textContent, "2");
  assert.equal(elements.get("yicheCount").textContent, "4");

  hooks.state.search = "不存在的车型";
  hooks.renderResultsOnly();
  assert.equal(elements.get("visibleCount").textContent, "0");
  assert.equal(elements.get("totalCount").textContent, "5");
  assert.equal(elements.get("verifiedCount").textContent, "0");
  assert.equal(elements.get("dongchediCount").textContent, "4");
  assert.equal(elements.get("autohomeCount").textContent, "2");
  assert.equal(elements.get("yicheCount").textContent, "4");
});

test("Pages groups only rows carrying the same audited cross-source component id", () => {
  const { hooks } = loadAppForTest();
  const autohome = Object.assign(row("仅汽车之家", 2026, "皓影 2026款 e:HEV 四驱尊耀版"), {
    "车系": "皓影",
    "车款ID": "77904",
    "跨源归并ID": "visible-f-v1:test"
  });
  const yiche = Object.assign(row("仅易车", 2026, "26款 e:HEV 2.0L 四驱锐·尊耀版"), {
    "车系": "皓影",
    "车款ID": "189503",
    "跨源归并ID": "visible-f-v1:test"
  });
  const unrelated = Object.assign(row("仅懂车帝", 2026, "锐·混动 2.0L 四驱至尊版"), {
    "车系": "皓影"
  });

  hooks.initializeRows([autohome, yiche, unrelated]);

  assert.equal(hooks.state.rows.length, 2);
  const merged = hooks.state.rows.find((item) => item["交叉核验"] === "多源记录");
  assert.deepEqual(Array.from(hooks.atomicSources(merged["数据来源"])).sort(), ["易车", "汽车之家"].sort());
  assert.equal(merged["跨源归并ID"], "visible-f-v1:test");
  assert.equal(hooks.state.rows.find((item) => item["交叉核验"] === "单源数据")["车型名称"], unrelated["车型名称"]);
});

test("display merge joins an annotated row with its unannotated same-key twin", () => {
  // 线上 182656 的实况：同一个 车款ID + 同一个车型名称，易车把它同时挂在两个车系名下，
  // 并且只有其中一行带跨源归并ID。旧写法先按"带不带注解"分桶，主键规则只作用在不带注解的桶里，
  // 于是这两张卡永不并，展示层留下同主键的两行（线上验收不变式正是断这条）。
  const { hooks } = loadAppForTest();
  const annotated = Object.assign(row("仅易车", 2025, "25款 改款 GLE 400 e 4MATIC"), {
    "车系": "奔驰GLE 插电混动",
    "车款ID": "182656",
    "跨源归并ID": "visible-f-v3:test",
    "OTA升级": "●"
  });
  const plain = Object.assign(row("仅易车", 2025, "25款 改款 GLE 400 e 4MATIC"), {
    "车系": "奔驰GLE 插电混动(进口)",
    "车款ID": "182656",
    "OTA升级": "●|车机OTA"
  });

  hooks.initializeRows([annotated, plain]);

  assert.equal(hooks.state.rows.length, 1,
    "同主键两行必须并成一条：一行带归并注解、一行不带，不是把它们分开的理由");
  assert.equal(hooks.state.rows[0]["车款ID"], "182656");
});

test("a uniquely matching on-sale observation can join an existing verified SKU", () => {
  const { hooks } = loadAppForTest();
  const shared = { "能源类型": "增程式", "座位数(个)": "6", "官方指导价": "21.98万" };
  const base = {
    "车款ID": "77357", "车款ID_汽车之家": "77357", "城市领航辅助": "●", "哨兵模式": "●"
  };
  const older = Object.assign(row("汽车之家+懂车帝", 2026, "测试车系 2026款 增程400尊享版 六座"), shared, base);
  const duplicate = Object.assign({}, older, { "数据来源": "仅汽车之家" });
  const fresh = Object.assign(row("仅懂车帝", 2026, "增程400尊享版 六座"), shared, {
    "懂车帝车型ID": "257872", "上市状态_懂车帝": "在售"
  });
  hooks.initializeRows([older, duplicate, fresh]);
  assert.equal(hooks.state.rows.length, 1);
  const [merged] = hooks.state.rows;
  assert.equal(merged["车款ID"], "77357");
  assert.equal(merged["懂车帝车型ID"], "257872");
  assert.equal(merged["上市状态_懂车帝"], "在售");
  assert.equal(merged["哨兵模式"], "●");
});

test("on-sale evidence stays separate with conflicting, missing, or ambiguous SKU identity", () => {
  const { hooks } = loadAppForTest();
  const shared = { "能源类型": "增程式", "座位数(个)": "6", "官方指导价": "21.98万" };
  const base = Object.assign(row("汽车之家+懂车帝", 2026, "测试车系 2026款 增程400尊享版 六座"), shared, {
    "车款ID": "77357", "车款ID_汽车之家": "77357"
  });
  const duplicate = Object.assign({}, base, { "数据来源": "仅汽车之家" });
  const fresh = Object.assign(row("仅懂车帝", 2026, "增程400尊享版 六座"), shared, {
    "懂车帝车型ID": "257872", "上市状态_懂车帝": "在售"
  });
  for (const change of [
    { "座位数(个)": "7" }, { "座位数(个)": "-" }, { "官方指导价": "22.98万" }, { "年款": "2025" },
  ]) {
    hooks.initializeRows([base, duplicate, Object.assign({}, fresh, change)]);
    assert.equal(hooks.state.rows.length, 2, JSON.stringify(change));
  }
  const rival = Object.assign({}, base, { "车款ID": "77358", "车款ID_汽车之家": "77358" });
  hooks.initializeRows([base, duplicate, rival, Object.assign({}, rival, { "数据来源": "仅汽车之家" }), fresh]);
  assert.equal(hooks.state.rows.length, 3);
  hooks.initializeRows([base, duplicate, fresh, Object.assign({}, fresh, { "懂车帝车型ID": "257873" })]);
  assert.equal(hooks.state.rows.find(item => item["车款ID"] === "77357")["上市状态_懂车帝"], undefined);
});

test("verified Yuzhong 08 Max Plus pair excludes the distinct Max in its published group", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  const common = { ...row("仅懂车帝", 2026, "Max Plus"), "品牌": "大众", "车系": "与众08",
    "跨源归并ID": "published-mixed", "官方指导价": "26.99万", "能源类型": "纯电动",
    "纯电续航(km)": "700", "座位数(个)": "5", "轴距(mm)": "3030", "电动机总功率(kW)": "370" };
  const dcd = {...common, "懂车帝车型ID": "262910", "上市状态_懂车帝": "在售"};
  const max = {...common, "车型名称": "Max", "官方指导价": "28.99万", "懂车帝车型ID": "253768"};
  const ah = {...common, "数据来源": "仅汽车之家", "车款ID_汽车之家": "79167"};
  for (const rows of [[dcd, max, ah], [max, ah, dcd], [ah, dcd, max]]) {
    hooks.initializeRows(rows);
    assert.equal(hooks.state.rows.length, 2);
    const plus = hooks.state.rows.find(r => r["车款ID_汽车之家"] === "79167");
    assert.equal(plus["懂车帝车型ID"], "262910");
    assert.equal(plus["交叉核验"], "双源核验");
    assert.ok(hooks.state.rows.some(r => r["懂车帝车型ID"] === "253768" && r["车型名称"] === "Max"));
  }
  hooks.initializeRows([ah, {...dcd, "官方指导价": "27.99万"}, max]);
  assert.equal(hooks.state.rows.length, 3);
});

test("verified cross-source EV pair joins one trim and keeps separate powertrains", () => {
  const { hooks } = loadAppForTest();
  const metadata = { "能源类型": "纯电动", "官方指导价": "21.58万", "座位数(个)": "5",
    "轴距(mm)": "2920", "电动机总功率(kW)": "170", "纯电续航(km)": "CLTC:705" };
  hooks.state.config.verifiedEvSkuPairs = [{
    brand: "测试品牌", autohomeId: "75198", dongchediId: "252747", autohomeSeries: "汉",
    dongchediSeries: "汉EV", modelYear: "2025", msrp: "21.58", seats: 5, rangeKm: 705, wheelbaseMm: 2920, motorKw: 170
  }];
  const left = Object.assign(row("仅汽车之家", 2025, "2025款 EV 705KM激光雷达旗舰型"), metadata, {
    "车系": "汉", "车款ID_汽车之家": "75198", "车款ID": "75198", "哨兵模式": "●"
  });
  const right = Object.assign(row("仅懂车帝", 2025, "长续航智驾版705KM激光雷达旗舰型"), metadata, {
    "车系": "汉EV", "懂车帝车型ID": "252747", "上市状态_懂车帝": "在售"
  });
  const hybrid = Object.assign({}, left, { "车款ID_汽车之家": "75192", "车款ID": "75192",
    "能源类型": "插电式混合动力", "车型名称": "2025款 DM-i 245KM旗舰型" });
  hooks.initializeRows([left, right, hybrid]);
  assert.equal(hooks.state.rows.length, 2);
  const joined = hooks.state.rows.find(row => row["车系"] === "汉EV");
  assert.equal(joined["车款ID_汽车之家"], "75198");
  assert.equal(joined["懂车帝车型ID"], "252747");
  assert.equal(joined["哨兵模式"], "●");
  assert.equal(hooks.state.rows.find(row => row["车系"] === "汉")["能源类型"], "插电式混合动力");
  const leftBattery = Object.assign({}, left, { "电池能量(kWh)": "130.15" });
  const rightBattery = Object.assign({}, right, { "电池容量(kWh)": "130.1" });
  hooks.initializeRows([leftBattery, rightBattery]);
  assert.equal(hooks.state.rows.length, 2);
  hooks.state.config.verifiedEvSkuPairs[0].batteryKwh = [130.15, 130.1];
  hooks.initializeRows([leftBattery, rightBattery]);
  assert.equal(hooks.state.rows.length, 1);
  assert.equal(hooks.state.rows[0]["电池能量(kWh)"], "130.15");
  assert.equal(hooks.state.rows[0]["电池容量(kWh)"], "130.1");
  hooks.initializeRows([leftBattery, Object.assign({}, rightBattery, { "电池容量(kWh)": "130.16" })]);
  assert.equal(hooks.state.rows.length, 2);
  for (const change of [{ "电动机总功率(kW)": "240" }, { "纯电续航(km)": "CLTC:635" },
    { "轴距(mm)": "2900" }, { "能源类型": "插电式混合动力" }]) {
    hooks.initializeRows([left, Object.assign({}, right, change)]);
    assert.equal(hooks.state.rows.length, 2, JSON.stringify(change));
  }
});

test("Pages page jump rejects invalid values and clamps valid integers", () => {
  const { elements, hooks } = loadAppForTest();
  const rows = Array.from({ length: 250 }, (_, index) => row("仅懂车帝", 2026, "车型" + index));
  const pageJump = elements.get("pageJump");

  hooks.initializeRows(rows);
  hooks.renderResultsOnly();
  assert.equal(elements.get("pageInfo").textContent, "第 1 / 3 页");

  pageJump.value = "2.5";
  pageJump.validity = { valid: false };
  elements.get("goPage").dispatch("click");
  assert.equal(hooks.state.page, 1);
  assert.equal(pageJump.value, "1");

  pageJump.value = "";
  elements.get("goPage").dispatch("click");
  assert.equal(hooks.state.page, 1);
  assert.equal(pageJump.value, "1");

  pageJump.value = "3";
  pageJump.validity = { valid: true };
  elements.get("goPage").dispatch("click");
  assert.equal(hooks.state.page, 3);

  pageJump.value = "99";
  pageJump.validity = { valid: false };
  elements.get("goPage").dispatch("click");
  assert.equal(hooks.state.page, 3);

  pageJump.value = "2";
  pageJump.validity = { valid: true };
  pageJump.dispatch("keydown", { key: "Enter" });
  assert.equal(hooks.state.page, 2);
});

const liveDataPath = process.env.CARS_LIVE_DATA;
// 这条原来是**死通道**：`skip: !CARS_LIVE_DATA` 而 CI 从不设这个变量 ⇒ 它一次也没跑过；
// 而且断言写死在某一天的快照上（2992/137/全懂车帝），现网早已是 1.4 万+ 行、三源 ⇒
// 就算把 env 设上它也只会红在"数字与今天不同"，而不是红在"数据不符合预期"。
// 现在断**不变式**：计数自洽、年款在范围内、同一车款ID 不许留两条同归一名的行、三源至少各有人看见。
test("live Pages data satisfies the acceptance invariants (not a frozen snapshot)", { skip: !liveDataPath }, () => {
  const { elements, hooks } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, '../config/filter_conditions.json'), 'utf8'));
  const raw = JSON.parse(fs.readFileSync(liveDataPath, "utf8"));
  const rows = Array.isArray(raw) ? raw : raw.rows;
  assert.ok(Array.isArray(rows) && rows.length > 0, "读到的不是非空行数组 ⇒ 取数面坏了，不许出结论");

  hooks.initializeRows(rows);
  hooks.renderResultsOnly();

  const visible = Number(String(elements.get("visibleCount").textContent).replace(/\D/g, ""));
  const total = Number(String(elements.get("totalCount").textContent).replace(/\D/g, ""));
  // 展示层的契约不是"总数==输入行数"：`initializeRows` 会先 `mergeVerifiedRows`（跨源同一条目的合并）
  // 再按 `keepListingMonth` 收窄年份（近三年口径）。我第一版就是断在"总数==输入行数"上，
  // 红了之后去读 `docs/app.js:2540-2545` 才发现是**我的判据自造契约**，不是应用丢行。
  assert.ok(total > 0 && visible >= 0 && visible <= total,
    `可见 ${visible} / 总 ${total} 不自洽`);
  delete hooks.state.featureFilters.drive_mode;
  hooks.renderResultsOnly();
  const visibleWithoutAwd = Number(String(elements.get("visibleCount").textContent).replace(/\D/g, ""));
  assert.ok(visibleWithoutAwd > 0 && visibleWithoutAwd <= total,
    `取消四驱后可见 ${visibleWithoutAwd} / 总 ${total} 不自洽`);
  hooks.restoreDefaultFilters();
  assert.equal(total, hooks.state.rows.length,
    "展示层自报的总数与它自己手里的行数不一致 ⇒ 标签与口径不同源");
  assert.ok(hooks.state.rows.length <= rows.length,
    `展示层比输入还多（${hooks.state.rows.length} > ${rows.length}）⇒ 有凭空造的行`);
  const merged = rows.length - hooks.state.rows.length;
  assert.ok(merged < rows.length,
    `展示后剩 0 行（输入 ${rows.length} 行全被吞）⇒ 这才是丢光，不是收窄`);
  console.log(`面：输入 ${rows.length} 行 → 展示 ${hooks.state.rows.length} 行（合并/年份收窄共 -${merged}）`);

  const years = rows.map((r) => Number(r["年款"])).filter((n) => Number.isFinite(n));
  assert.ok(years.length > 0, "一行年款都解析不出来 ⇒ 年轴无读数");
  // 不断"最小年款等于某一年"：面上允许停售/更早的车（爬取范围与展示切换是两件事），
  // 写死一年就会在爬取范围一变时假红。这里只要求"年份都是四位数"，并让它把范围报出来。
  assert.ok(years.every((y) => y >= 1900 && y <= 2100),
    `年款里出现不可解析的值（min=${Math.min(...years)} max=${Math.max(...years)}）`);

  const norm = (s) => String(s || "").replace(/\s+/g, "").toLowerCase();
  // 通用 ID 不带来源命名空间。同 ID 同名的行只有在平台身份
  // 阻止归并时才可保留，避免把不同来源的数字 ID 当成同一个 SKU。
  const skuBuckets = new Map();
  for (const r of hooks.state.rows) {
    const id = String(r["车款ID"] || "").trim();
    if (!id || id === "-") continue;
    const key = id + "\u0000" + norm(r["车型名称"]);
    const priorRows = skuBuckets.get(key) || [];
    for (const prior of priorRows) {
      assert.ok(hooks.skuProviderConflict(prior, r, false),
        `展示层仍有可归并的同 ID 同名车款（${id}）`);
    }
    priorRows.push(r);
    skuBuckets.set(key, priorRows);
  }
  const perSource = { 懂车帝: 0, 汽车之家: 0, 易车: 0 };
  for (const r of hooks.state.rows) {
    const lab = String(r["数据来源"] || "");
    for (const s of Object.keys(perSource)) if (lab.includes(s)) perSource[s] += 1;
  }
  for (const [s, n] of Object.entries(perSource)) {
    assert.ok(n > 0, `面上完全没有来源 ${s} ⇒ 三源退化成一/两源，这是覆盖缺陷不是显示差异`);
  }
  const dch = Number(String(elements.get("dongchediCount").textContent).replace(/\D/g, ""));
  assert.ok(dch === perSource["懂车帝"],
    `展示层懂车帝计数 ${dch} 与面上 ${perSource["懂车帝"]} 不符 ⇒ 标签与口径不同源`);
});

test("Pages does not expose dedicated brand or series filters", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "docs", "index.html"), "utf8");
  const css = fs.readFileSync(path.join(__dirname, "..", "docs", "styles.css"), "utf8");
  assert.doesNotMatch(html, /id="(?:brandFilter|centerBrandFilter)"/);
  assert.doesNotMatch(html, /id="(?:seriesFilter|centerSeriesFilter)"/);
  assert.ok(html.indexOf('class="summary-strip"') < html.indexOf('id="filterCenter"'));
  assert.match(html, /核心条件/);
  assert.match(html, /匹配车系/);
  assert.match(css, /\.summary-strip\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/s);
  assert.match(css, /\.center-filters\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s);
});


test("Pages custom sort supports multiple levels, keyword order, natural numeric order and snapshots", () => {
  const { hooks } = loadAppForTest();
  hooks.initializeRows([
    Object.assign(row("仅懂车帝", 2026, "A 10"), { "能源类型": "增程", "官方指导价": "30万" }),
    Object.assign(row("仅懂车帝", 2026, "A 2"), { "能源类型": "纯电", "官方指导价": "20万" }),
    Object.assign(row("仅懂车帝", 2026, "A 1"), { "能源类型": "插混", "官方指导价": "25万" }),
    Object.assign(row("仅懂车帝", 2026, "B 1"), { "能源类型": "燃油", "官方指导价": "10万" })
  ]);
  hooks.state.sortLevels = [
    { field: "能源类型", dir: "asc", customOrder: "插混, 纯电, 增程" },
    { field: "车型名称", dir: "asc", customOrder: "" }
  ];
  assert.deepEqual(JSON.parse(JSON.stringify(hooks.getFilteredRows().map((item) => item["车型名称"]))), ["A 1", "A 2", "A 10", "B 1"]);

  hooks.state.sortLevels = [{ field: "官方指导价", dir: "asc", customOrder: "" }];
  assert.deepEqual(JSON.parse(JSON.stringify(hooks.getFilteredRows().map((item) => item["官方指导价"]))), ["10万", "20万", "25万", "30万"]);

  hooks.state.sortLevels = [{ field: "能源类型", dir: "asc", customOrder: "纯电" }];
  const before = hooks.getFilteredRows().map((item) => item["车型名称"]);
  const snap = hooks.snapshotFilters();
  hooks.state.sortLevels = [];
  hooks.applySnapshot(snap);
  assert.deepEqual(JSON.parse(JSON.stringify(hooks.getFilteredRows().map((item) => item["车型名称"]))), JSON.parse(JSON.stringify(before)));
});

test("Pages filter center groups models by series and uses price extrema as representatives", () => {
  const { elements, hooks } = loadAppForTest();
  hooks.initializeRows([
    Object.assign(row("仅懂车帝", 2026, "S1 高配"), { "品牌": "A", "车系": "S1", "官方指导价": "30万" }),
    Object.assign(row("仅懂车帝", 2026, "S1 低配"), { "品牌": "A", "车系": "S1", "官方指导价": "20万" }),
    Object.assign(row("仅懂车帝", 2026, "S2 高配"), { "品牌": "A", "车系": "S2", "官方指导价": "15万" }),
    Object.assign(row("仅懂车帝", 2026, "S2 低配"), { "品牌": "A", "车系": "S2", "官方指导价": "10万" }),
    Object.assign(row("仅懂车帝", 2026, "无价款"), { "品牌": "A", "车系": "S3", "官方指导价": "0万" }),
    Object.assign(row("仅懂车帝", 2025, "独立车型"), { "品牌": "B", "车系": "", "官方指导价": "-" })
  ]);

  hooks.state.sortLevels = [{ field: "官方指导价", dir: "asc", customOrder: "" }];
  let groups = hooks.groupRowsBySeries(hooks.getFilteredRows());
  assert.deepEqual(Array.from(groups, (group) => group.name), ["S2", "S1", "独立车型", "S3"]);
  assert.equal(groups[0].representative["车型名称"], "S2 低配");
  assert.equal(groups[1].representative["车型名称"], "S1 低配");
  assert.equal(groups[2].price, null);
  assert.match(groups[2].key, /^model\|B\|独立车型\|2025$/);

  hooks.renderResultsOnly();
  assert.equal(elements.get("centerVisibleCount").textContent, "4");
  assert.equal(elements.get("cardList").children.length, 4);
  assert.equal(elements.get("tableBody").children.length, 6);
  let firstCard = elements.get("cardList").children[0];
  let toggle = firstCard.children[0];
  assert.equal(toggle.children[0].textContent, "S2");
  assert.equal(toggle.children[1].textContent, "2 款车型符合条件");
  // 默认收起；点击展开后显示每车型差异行
  assert.equal(toggle.getAttribute("aria-expanded"), "false");

  toggle.dispatch("click");
  firstCard = elements.get("cardList").children[0];
  toggle = firstCard.children[0];
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(firstCard.children[2].children.length, 2);
  assert.deepEqual(Array.from(firstCard.children[2].children, (item) => item.children[0].children[0].textContent), ["2026款 低配", "2026款 高配"]);

  hooks.state.search = "S1";
  hooks.renderResultsOnly();
  assert.equal(hooks.state.expandedSeries.size, 0);

  hooks.state.search = "";
  hooks.state.sortLevels = [{ field: "官方指导价", dir: "desc", customOrder: "" }];
  groups = hooks.groupRowsBySeries(hooks.getFilteredRows());
  assert.deepEqual(Array.from(groups, (group) => group.name), ["S1", "S2", "独立车型", "S3"]);
  assert.equal(groups[0].representative["车型名称"], "S1 高配");
  assert.equal(groups[1].representative["车型名称"], "S2 高配");

  hooks.renderResultsOnly();
  hooks.state.cardLimit = 1;
  hooks.renderResultsOnly();
  assert.equal(elements.get("cardList").children.length, 1);
  assert.equal(elements.get("loadMoreCards").hidden, false);
});

test("Pages defaults to filter center and shares filters with table result set", () => {
  const { elements, hooks } = loadAppForTest();
  hooks.state.config.conditions = [{ id: "remote", label: "远程启动", type: "feature", fields: ["远程启动"], keywords: ["支持"] }];
  hooks.initializeRows([
    Object.assign(row("汽车之家+懂车帝", 2026, "甲"), { "品牌": "A", "车系": "S1", "远程启动": "支持" }),
    Object.assign(row("仅懂车帝", 2026, "乙"), { "品牌": "A", "车系": "S2", "远程启动": "-" }),
    Object.assign(row("仅懂车帝", 2026, "丙"), { "品牌": "B", "车系": "S3", "远程启动": "支持" })
  ]);
  hooks.renderResultsOnly();
  assert.equal(hooks.state.mode, "center");
  hooks.state.brand = "A";
  hooks.state.featureFilters.remote = true;
  hooks.renderResultsOnly();
  assert.deepEqual(JSON.parse(JSON.stringify(hooks.getFilteredRows().map((item) => item["车型名称"]))), ["甲"]);
  assert.equal(elements.get("centerVisibleCount").textContent, "1");

  elements.get("centerMode").dispatch("click");
  assert.equal(elements.get("filterCenter").hidden, false);
  assert.equal(elements.get("tableRegion").hidden, true);
  // 口径变更（负责人 10-16）：切到"数据表/高级模式"必须**保留筛选栏与筛选条件**，
  // 旧语义"整个 #filterCenter 隐藏"作废；改为断言筛选栏仍在、车系卡片专属块让位。
  elements.get("tableMode").dispatch("click");
  assert.equal(elements.get("filterCenter").hidden, false);
  assert.equal(elements.get("tableRegion").hidden, false);
  assert.equal(elements.get("cardList").hidden, true);
  assert.equal(elements.get("cardToolbar").hidden, true);
  // 数据表模式的位置契约：workspace 带 mode-table（CSS 把 table 放回主栏），保留结果数。
  assert.ok(String(elements.get("workspace").className).split(/\s+/).includes("mode-table"));
  assert.equal(elements.get("centerHero").hidden, false);

  const html = fs.readFileSync(path.join(__dirname, "..", "docs", "index.html"), "utf8");
  const css = fs.readFileSync(path.join(__dirname, "..", "docs", "styles.css"), "utf8");
  // shim 的 getElementById 会自动造元素，光靠 JS 断言钉不住 HTML 接线；这里直接断源码。
  assert.match(html, /<main class="workspace" id="workspace">/);
  assert.match(html, /class="center-hero" id="centerHero"/);
  assert.doesNotMatch(html, /table-region advanced-hidden/);
  assert.doesNotMatch(css, /\.advanced-hidden\s*,\s*\.center-hidden/);
  assert.ok(css.includes(".workspace.mode-table .table-region { grid-column: 1; }"),
    "数据表模式必须把表格显式放回主栏（否则会被自动排进 310px 侧栏列）");
  assert.ok(css.includes(".workspace.mode-table .side-panel { grid-column: 2; }"),
    "数据表模式侧栏必须留在右栏");
});

test("Side panels collapse independently and the filter bar survives the mode switch", () => {
  const { elements, hooks } = loadAppForTest();
  hooks.state.config.conditions = [{ id: "remote", label: "远程启动", type: "feature", fields: ["远程启动"], keywords: ["支持"] }];
  hooks.initializeRows([
    Object.assign(row("汽车之家+懂车帝", 2026, "甲"), { "品牌": "A", "车系": "S1", "远程启动": "支持" }),
    Object.assign(row("仅懂车帝", 2026, "乙"), { "品牌": "A", "车系": "S2", "远程启动": "-" })
  ]);
  hooks.renderResultsOnly();

  // 右侧两栏各自可折叠：默认展开 → 收起 → 再展开；两栏互不影响
  assert.equal(elements.get("fieldFilterBody").hidden, false);
  elements.get("toggleFieldFilterPanel").dispatch("click");
  assert.equal(elements.get("fieldFilterBody").hidden, true);
  assert.equal(elements.get("toggleFieldFilterPanel").getAttribute("aria-expanded"), "false");
  elements.get("toggleFieldFilterPanel").dispatch("click");
  assert.equal(elements.get("fieldFilterBody").hidden, false);
  elements.get("toggleHistoryPanel").dispatch("click");
  assert.equal(elements.get("historyBody").hidden, true);
  assert.equal(elements.get("fieldFilterBody").hidden, false);

  // 切到数据表：已选条件与结果集都不许变
  hooks.state.featureFilters.remote = true;
  const before = hooks.getFilteredRows().map((item) => item["车型名称"]);
  elements.get("tableMode").dispatch("click");
  assert.deepEqual(hooks.getFilteredRows().map((item) => item["车型名称"]), before);
  assert.equal(elements.get("filterCenter").hidden, false);
  assert.equal(elements.get("cardList").hidden, true);
  elements.get("centerMode").dispatch("click");
  assert.equal(elements.get("cardList").hidden, false);
  assert.equal(String(elements.get("workspace").className).split(/\s+/).includes("mode-table"), false);
  assert.equal(elements.get("centerHero").hidden, false);
});

test("Sale scope is always visible, defaults to evidenced in-sale, and preserves all recorded scope", () => {
  const {elements, hooks} = loadAppForTest();
  hooks.initializeRows([
    Object.assign(row("汽车之家+易车", 2026, "已上市在售"), {"上市时间":"2025.09"}),
    Object.assign(row("易车", 2026, "未来上市"), {"上市时间":"2099.03"}),
    Object.assign(row("懂车帝", 2026, "状态未知"), {"易车上市状态":"", "上市时间":"2025.01"}),
    Object.assign(row("易车", 2026, "已停售"), {"易车上市状态":"停售", "上市时间":"2025.01"})
  ]);
  assert.equal(elements.get("saleScopeSection").hidden, false);
  assert.equal(hooks.state.saleScope, "onSale");
  assert.equal(hooks.getFilteredRows().map(r => r["车型名称"]).join(","), "已上市在售");
  elements.get("saleScopeAll").dispatch("click");
  assert.equal(hooks.getFilteredRows().length, 3, "future launches are outside both scopes");
  assert.equal(elements.get("saleScopeAll").className, "segment active");
  elements.get("saleScopeOnSale").dispatch("click");
  assert.equal(hooks.getFilteredRows().length, 1);
  hooks.initializeRows([row("易车", 2026, "唯一在售")]);
  assert.equal(elements.get("saleScopeSection").hidden, false, "constant approval must not hide the user control");
  assert.equal(hooks.state.saleScope, "onSale");
});


test("Pages enables the ten distinct core filters by default and after reset", () => {
  const { elements, hooks } = loadAppForTest();
  hooks.state.config.conditions = [
    { id: "zero_to_hundred", label: "百公里加速", type: "range", field: "百公里加速(s)" },
    { id: "ev_range", label: "纯电续航", type: "range", field: "纯电续航(km)" },
    { id: "city_navigation", label: "NOA城市领航", type: "feature", fields: ["NOA城市领航"], keywords: ["支持"] },
    { id: "remote_start", label: "远程启动", type: "feature", fields: ["远程启动"], keywords: ["支持"] },
    { id: "remote_control", label: "手机远程控制", type: "feature", fields: ["远程控制"], keywords: ["支持"] },
    { id: "bluetooth_key", label: "蓝牙/数字钥匙", type: "feature", fields: ["蓝牙/数字钥匙"], keywords: ["支持"] },
    { id: "seat_memory", label: "座椅记忆", type: "feature", fields: ["座椅记忆"], keywords: ["支持"] },
    { id: "mirror_memory", label: "外后视镜记忆", type: "feature", fields: ["外后视镜记忆"], keywords: ["支持"] },
    { id: "rain_sensor_wiper", label: "雨量感应式雨刷", type: "feature", fields: ["雨量感应式雨刷"], keywords: ["支持"] },
    { id: "auto_headlight", label: "自动头灯", type: "feature", fields: ["自动大灯"], keywords: ["支持"] }
  ];
  hooks.state.config.centerConditionGroups = [
    { id: "performance", label: "性能/续航", conditionIds: ["zero_to_hundred", "ev_range"] },
    { id: "smart", label: "核心配置", conditionIds: ["city_navigation", "remote_start", "remote_control", "bluetooth_key", "seat_memory", "mirror_memory"] },
    { id: "comfort", label: "舒适/便利", conditionIds: ["rain_sensor_wiper", "auto_headlight"] }
  ];
  const passing = Object.assign(row("仅懂车帝", 2026, "默认通过"), {
    "百公里加速(s)": "6.9",
    "纯电续航(km)": "180",
    "NOA城市领航": "支持",
    "远程启动": "支持",
    "远程控制": "支持",
    "蓝牙/数字钥匙": "支持",
    "座椅记忆": "支持",
    "外后视镜记忆": "支持",
    "手机App远程控制 - 远程控制": "支持",
    "雨量感应式雨刷": "支持",
    "自动大灯": "支持"
  });
  const failing = Object.assign(row("仅懂车帝", 2026, "默认不过"), passing, { "车型名称": "默认不过", "百公里加速(s)": "8.0" });

  hooks.initializeRows([passing, failing]);
  hooks.renderEverything();

  assert.deepEqual(Object.keys(hooks.state.featureFilters).sort(), [
    "auto_headlight", "bluetooth_key", "city_navigation", "mirror_memory", "rain_sensor_wiper", "remote_control", "remote_start", "seat_memory"
  ].sort());
  assert.deepEqual(JSON.parse(JSON.stringify(hooks.state.rangeFilters)), { zero_to_hundred: { min: "", max: "" }, ev_range: { min: "", max: "" } });
  // Without hardcoded range defaults, both rows pass initially
  assert.deepEqual(JSON.parse(JSON.stringify(hooks.getFilteredRows().map((item) => item["车型名称"]))), ["默认通过", "默认不过"]);
  // Set range values manually to verify filtering still works
  hooks.state.rangeFilters.zero_to_hundred = { min: "", max: "7" };
  assert.deepEqual(JSON.parse(JSON.stringify(hooks.getFilteredRows().map((item) => item["车型名称"]))), ["默认通过"]);
  hooks.state.rangeFilters.zero_to_hundred = { min: "", max: "" };
  assert.equal(elements.get("selectedTags").children.map((tag) => tag.textContent).join("|"), "百公里加速|纯电续航|NOA城市领航|远程启动|手机远程控制|蓝牙/数字钥匙|座椅记忆|外后视镜记忆|雨量感应式雨刷|自动头灯");
  // All conditions are in centerConditionGroups, so sidebar conditionList fragment has no items
  assert.equal(elements.get("conditionList").children[0].children.length, 0);
  // Queries follow property nodes through the new category/section/property hierarchy.
  const allConditionItems = () => [elements.get("coreConditionList"), elements.get("centerConditionList")]
    .flatMap(root => descendants(root).filter(item => item.className === "center-condition-item"));
  const centerItems = allConditionItems();
  assert.equal(centerItems.length, 10);
  assert.equal(centerItems.filter((item) => item.children[0] && item.children[0].children[0] && item.children[0].children[0].checked).length, 10);

  hooks.state.rangeFilters = {};
  hooks.state.featureFilters = {};
  elements.get("resetFilters").dispatch("click");
  assert.deepEqual(JSON.parse(JSON.stringify(hooks.state.rangeFilters)), { zero_to_hundred: { min: "", max: "" }, ev_range: { min: "", max: "" } });
  assert.equal(Object.keys(hooks.state.featureFilters).length, 8);
  assert.equal(elements.get("conditionList").children[0].children.length, 0);
  const centerItemsAfterReset = allConditionItems();
  assert.equal(centerItemsAfterReset.filter((item) => item.children[0] && item.children[0].children[0] && item.children[0].children[0].checked).length, 10);
});

test("Pages default visible columns include listing time and range/enum filter columns while excluding boolean filters", () => {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "config", "filter_conditions.json"), "utf8"));
  ["能源类型", "官方指导价", "上市时间", "百公里加速(s)", "纯电续航(km)", "最高车速(km/h)", "长(mm)", "高(mm)", "整备质量(kg)", "最小转弯半径(m)", "风阻系数(Cd)"].forEach((column) => {
    assert.ok(config.defaultVisibleColumns.includes(column), column);
  });
  ["NOA城市领航", "远程启动", "远程控制", "蓝牙/数字钥匙", "座椅记忆", "外后视镜记忆", "热泵管理系统", "热泵空调"].forEach((column) => {
    assert.ok(!config.defaultVisibleColumns.includes(column), column + " boolean filter should be excluded");
  });
  assert.ok(config.defaultVisibleColumns.indexOf("官方指导价") < config.defaultVisibleColumns.indexOf("上市时间"));
});


test("Pages range defaults keep acceleration at most 7, speed at least 180, and EV range at least 200 without a cap", () => {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "docs", "filter_conditions.json"), "utf8"));
  const ranges = Object.fromEntries(config.conditions.filter((condition) => condition.type === "range").map((condition) => [
    condition.id,
    { min: condition.defaultMin, max: condition.defaultMax }
  ]));
  assert.deepEqual(ranges.zero_to_hundred, { min: "0", max: "7" });
  assert.deepEqual(ranges.top_speed, { min: "180", max: "" });
  assert.deepEqual(ranges.ev_range, { min: "200", max: "" });
  assert.deepEqual(ranges.turning_radius, { min: "", max: "5.7" });
  assert.deepEqual(ranges.drag_coefficient, { min: "", max: "0.25" });

  const { hooks } = loadAppForTest();
  assert.deepEqual(JSON.parse(JSON.stringify(hooks.defaultRangeFilters)), {
    msrp: { min: "", max: "35" },
    zero_to_hundred: { min: "0", max: "7" },
    top_speed: { min: "180", max: "" },
    ev_range: { min: "200", max: "" },
    curb_weight: { min: "", max: "2200" },
    turning_radius: { min: "", max: "5.7" },
    drag_coefficient: { min: "", max: "0.25" }
  });
});

test("Pages never hides configured default-visible or legitimate equipment-related attribute columns", () => {
  const { hooks } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "docs", "filter_conditions.json"), "utf8"));
  hooks.state.config = config;
  assert.ok(config.defaultVisibleColumns.includes("前轮胎规格"));
  assert.ok(config.defaultVisibleColumns.includes("后轮胎规格"));
  assert.equal(config.defaultVisibleColumns.includes("前轮胎规格尺寸"), false);
  assert.equal(config.defaultVisibleColumns.includes("后轮胎规格尺寸"), false);
  config.defaultVisibleColumns.forEach((column) => {
    assert.equal(hooks.shouldHideColumn(column, []), false, column);
  });
  ["前轮胎规格", "后轮胎规格", "安全轮胎", "扬声器数量", "车顶行李架"].forEach((column) => {
    assert.equal(hooks.shouldHideColumn(column, []), false, column);
  });
});

test("Pages identifies legacy option-package columns only from structured package data", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = { hiddenByDefault: [], dropIfUniformPositive: [] };
  const rows = [{
    "冬季包_1": "方向盘加热",
    "选装包列表": JSON.stringify({ "冬季包": { "描述": "方向盘加热", "状态": "选装" } }),
    "冬季包": "方向盘加热",
    "安全轮胎_1": "支持",
    "零重力座椅": "第一排",
    "零重力座椅_1": "支持一键躺平及按摩",
    "零重力座椅_2": "○ 6000元",
    "不明字段_1": "前视",
    "不明字段_2": "后视",
    "camera_count_v4_1": "前视",
    "camera_count_v4_2": "后视",
    "camera_count_v4_3": "环视",
    "扬声器数量": "12"
  }];
  assert.equal(hooks.shouldHideColumn("冬季包_1", rows), true);
  assert.equal(hooks.shouldHideColumn("冬季包", rows), true);
  assert.equal(hooks.shouldHideColumn("安全轮胎_1", rows), false);
  assert.equal(hooks.shouldHideColumn("零重力座椅", rows), false);
  assert.equal(hooks.shouldHideColumn("零重力座椅_1", rows), true);
  assert.equal(hooks.shouldHideColumn("不明字段_1", rows), false);
  assert.equal(hooks.shouldHideColumn("camera_count_v4_1", rows), false);
  assert.equal(hooks.shouldHideColumn("扬声器数量", rows), false);
});

test("Pages canonicalizes value columns and aliases without dropping conflicts", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = {
    columnAliases: {
      "前轮胎规格": ["前轮胎规格尺寸"],
      "轴距(mm)": ["轴距[mm]"]
    }
  };
  const rows = hooks.normalizeRowColumns([{
    "音响品牌": "Bose",
    "音响品牌 - Harman Kardon": "支持",
    "前轮胎规格": "235/50 R19",
    "前轮胎规格尺寸": "245/45 R20",
    "轴距(mm)": "2800",
    " 轴距[mm] ": "2810"
  }]);
  assert.equal(rows[0]["音响品牌"], "Bose|Harman Kardon");
  assert.equal(rows[0]["前轮胎规格"], "235/50 R19|245/45 R20");
  assert.equal(rows[0]["轴距(mm)"], "2800|2810");
  assert.equal("音响品牌 - Harman Kardon" in rows[0], false);
  assert.equal("前轮胎规格尺寸" in rows[0], false);
  assert.equal(" 轴距[mm] " in rows[0], false);
});


test("Pages config uses existing canonical dimension names and never aliases 0-50 acceleration to 0-100", () => {
  for (const configPath of ["config/filter_conditions.json", "docs/filter_conditions.json"]) {
    const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", configPath), "utf8"));
    ["长(mm)", "宽(mm)", "高(mm)"].forEach((column) => assert.ok(config.defaultVisibleColumns.includes(column), `${configPath}: ${column}`));
    ["长度(mm)", "宽度(mm)", "高度(mm)"].forEach((column) => assert.equal(config.defaultVisibleColumns.includes(column), false, `${configPath}: ${column}`));
    assert.equal(config.columnAliases["百公里加速(s)"].includes("官方0—50Km/h加速时间(s)"), false);
    assert.ok(config.columnAliases["最高车速(km/h)"].includes("最高车速[km/h]"));
    assert.ok(config.columnAliases["轴距(mm)"].includes("轴距[mm]"));
    assert.ok(config.columnAliases["电池温控(加热)"].includes("battery_temperature_management_system_heating_v3"));
    assert.ok(config.columnAliases["电池组质保"].includes("battery_warranty_v3"));
  }
});


test("Pages mobile layout keeps text readable, controls touchable, and the wide table scrollable", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "docs", "index.html"), "utf8");
  const css = fs.readFileSync(path.join(__dirname, "..", "docs", "styles.css"), "utf8").replace(/\r\n?/g, "\n");
  const viewport = html.match(/<meta\s+name="viewport"\s+content="([^"]+)"/i);
  assert.ok(viewport);
  assert.equal(viewport[1], "width=device-width, initial-scale=1");
  assert.match(css, /body\s*\{[^}]*-webkit-text-size-adjust:\s*100%/s);
  assert.doesNotMatch(css, /\b(?:zoom|transform)\s*:/);

  const mobileStart = css.lastIndexOf("@media (max-width: 640px)");
  assert.notEqual(mobileStart, -1);
  const mobile = css.slice(mobileStart);
  function declarations(source, selector) {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = source.match(new RegExp(escaped + "\\s*\\{([^}]*)\\}", "s"));
    assert.ok(match, `missing declarations for ${selector}`);
    return match[1];
  }
  function pixels(block, property) {
    const match = block.match(new RegExp(property + "\\s*:\\s*([0-9.]+)px"));
    assert.ok(match, `missing ${property}`);
    return Number(match[1]);
  }

  assert.ok(pixels(declarations(mobile, "body"), "font-size") >= 16);
  assert.ok(pixels(declarations(mobile, ".brand-block h1"), "font-size") >= 24);
  assert.ok(pixels(declarations(mobile, ".brand-block p"), "font-size") >= 14);
  assert.ok(pixels(declarations(mobile, ".center-hero p"), "font-size") >= 16);
  assert.ok(pixels(declarations(mobile, ".summary-label"), "font-size") >= 14);
  assert.ok(pixels(declarations(mobile, ".card-meta"), "font-size") >= 15);


  assert.ok(pixels(declarations(mobile, ".selected-tags span"), "font-size") >= 15);
  assert.ok(pixels(declarations(mobile, "th,\n  td"), "font-size") >= 14);

  const buttons = declarations(mobile, "\n  button");
  assert.ok(pixels(buttons, "font-size") >= 16);
  assert.ok(pixels(buttons, "min-height") >= 44);
  const controls = declarations(mobile, ".segment,\n  .text-button,\n  .icon-button,\n  .pager button,\n  .field-filter button,\n  .range-controls button,\n  .link-button,\n  .sort-level button,\n  input:not([type=\"checkbox\"]),\n  select,\n  textarea");
  assert.ok(pixels(controls, "font-size") >= 16);
  assert.ok(pixels(controls, "min-height") >= 44);
  const tableWrap = declarations(mobile, ".table-wrap");
  assert.match(tableWrap, /overflow-x:\s*auto/);
  assert.match(tableWrap, /-webkit-overflow-scrolling:\s*touch/);
  assert.match(declarations(mobile, ".toolbar"), /display:\s*grid/);
  assert.match(declarations(mobile, ".toolbar .text-button"), /grid-column:\s*span 2/);
  assert.match(declarations(mobile, ".center-condition-item"), /max-width:\s*100%/);
  assert.match(declarations(mobile, ".center-range-label"), /flex-wrap:\s*wrap/);

  assert.equal(pixels(declarations(css.slice(0, mobileStart), ".brand-block h1"), "font-size"), 22);
  assert.equal(pixels(declarations(css.slice(0, mobileStart), "th,\ntd"), "font-size"), 13);
});


test("Pages canonicalizes only evidenced legacy heat-pump duplicates and the quick-charge schema key", () => {
  const { hooks } = loadAppForTest();
  for (const configPath of ["config/filter_conditions.json", "docs/filter_conditions.json"]) {
    const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", configPath), "utf8"));
    assert.deepEqual(config.columnAliases["热泵空调"], [
      "热泵管理系统",
      "CO2热泵空调包",
      "CO2热泵空调系统",
      "CO2热泵空调系统_1",
      "CO2热泵空调系统_2",
      "CO2热泵空调包_1",
      "CO2热泵空调包_2"
    ]);
    assert.ok(config.columnAliases["快充接口"].includes("quick_charge_interface_v3"));
  }

  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "docs", "filter_conditions.json"), "utf8"));
  const rows = hooks.normalizeRowColumns([{
    "CO2热泵空调系统_1": "是",
    "CO2热泵空调系统_2": "是",
    "CO2热泵空调包_1": "支持",
    "CO2热泵空调包_2": "支持",
    "quick_charge_interface_v3": "●",
    "安全轮胎_1": "支持"
  }]);
  assert.equal(rows[0]["热泵空调"], "是|支持");
  assert.equal(rows[0]["快充接口"], "●");
  ["CO2热泵空调系统_1", "CO2热泵空调系统_2", "CO2热泵空调包_1", "CO2热泵空调包_2", "quick_charge_interface_v3"].forEach((legacy) => {
    assert.equal(legacy in rows[0], false);
  });
  assert.equal(rows[0]["安全轮胎_1"], "支持");
});


test("Pages mobile filter center exposes a config-driven major/minor taxonomy", () => {
  const configPath = path.join(__dirname, "..", "config", "filter_conditions.json");
  const docsPath = path.join(__dirname, "..", "docs", "filter_conditions.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const docsConfig = JSON.parse(fs.readFileSync(docsPath, "utf8"));
  assert.deepEqual(config, docsConfig, "deploy and Pages filter schemas must stay identical");
  assert.ok(Array.isArray(config.filterTaxonomy));
  assert.ok(Array.isArray(config.desktopConditionGroups));
  assert.deepEqual(config.filterTaxonomy.map((category) => category.label), [
    "基本信息", "动力参数", "辅助/操控", "外部/防盗", "座椅", "灯光", "玻璃/后视镜", "智能硬件", "底盘与操控", "内饰与舒适"
  ]);
  const assignments = [];
  config.filterTaxonomy.forEach((category) => {
    assert.ok(category.id);
    assert.ok(category.label);
    assert.ok(Array.isArray(category.sections) && category.sections.length > 0);
    category.sections.forEach((section) => {
      assert.ok(section.id);
      assert.ok(section.label);
      assert.ok(Array.isArray(section.conditionIds));
      if (section.conditionIds.length) { assert.ok(section.desktopGroupId); }
      else { assert.ok((section.columns || section.columnPatterns || []).length > 0); }
      section.conditionIds.forEach((id) => assignments.push(id));
    });
  });
  const conditionIds = config.conditions.map((condition) => condition.id).sort();
  assert.deepEqual(assignments.slice().sort(), conditionIds);
  assert.equal(new Set(assignments).size, assignments.length, "every condition belongs to exactly one minor section");
  const pagesOnly = ["rain_sensor_wiper", "auto_headlight"];
  assert.deepEqual(config.conditions.filter((condition) => pagesOnly.includes(condition.id)).map((condition) => condition.type), [
    "pagesFeature", "pagesFeature"
  ], "Pages-only controls must not silently expand the merge-data filter contract");
});

test("Pages mobile filter center has semantic rail, minor pane, live result actions, and safe-area layout", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "docs", "index.html"), "utf8");
  const css = fs.readFileSync(path.join(__dirname, "..", "docs", "styles.css"), "utf8");
  const app = fs.readFileSync(path.join(__dirname, "..", "docs", "app.js"), "utf8");
  assert.match(html, /id="mobileRestoreDefaults"[^>]*>恢复默认</);
  assert.match(html, /id="mobileViewResults"[^>]*aria-controls="cardList"/);
  assert.match(html, /id="mobileResultCount"/);
  assert.match(app, /CarsCore\.renderFilterGroups\(document, els\.centerConditionList/);
  assert.match(app, /major-category-rail/);
  assert.match(app, /CarsCore\.columnTree\(document, els\.columnList/);
  assert.match(app, /CarsCore\.renderSortEditor\(document,els/);
  assert.match(app, /CarsCore\.renderGrid\(document,els,rows,visibleColumns/);
  assert.match(app, /renderRows\(doc,body,slice,(?:columns|ordered)/);
  assert.match(app, /CarsCore\.columnHeaders\(document,els\.tableHead,visibleColumns/);
  assert.match(app, /minor-content-pane/);
  assert.match(app, /aria-selected/);
  assert.match(app, /aria-controls/);
  assert.match(app, /CarsCore\.bindFilterTabs\(els\.centerConditionList, activateMobileCategory\)/);
  assert.match(app, /scrollIntoView/);
  assert.match(css, /@media \(max-width: 720px\)/);
  assert.match(css, /\.mobile-filter-layout\s*\{[^}]*grid-template-columns:\s*(?:9[0-9]|10[0-4])px\s+minmax\(0,\s*1fr\)/s);
  assert.match(css, /\.mobile-filter-actions\s*\{[^}]*position:\s*fixed[^}]*padding-bottom:\s*calc\([^)]*env\(safe-area-inset-bottom\)/s);
  assert.match(css, /\.center-region\s*\{[^}]*padding-bottom:\s*calc\(/s);
  assert.match(css, /\.major-category-button\s*\{[^}]*min-height:\s*(?:4[4-9]|[5-9][0-9])px/s);
  assert.match(css, /\.minor-content-pane\s*\{[^}]*min-width:\s*0/s);
  assert.match(css, /\.mobile-option-grid[^}]*:has\(input:checked\)\s*\{[^}]*border-color:\s*var\(--accent\)[^}]*background:\s*var\(--accent-soft\)/s);
});

test("Pages mobile category activation and badges use the same filter state", () => {
  const { hooks } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "docs", "filter_conditions.json"), "utf8"));
  hooks.state.config = config;
  assert.equal(typeof hooks.selectedCountForCategory, "function");
  assert.equal(typeof hooks.activateMobileCategory, "function");
  hooks.state.rangeFilters = {
    zero_to_hundred: { min: "0", max: "7" },
    top_speed: { min: "180", max: "" },
    ev_range: { min: "150", max: "" }
  };
  hooks.state.featureFilters = { city_navigation: true, auto_headlight: true };
  const taxonomy = hooks.getFilterTaxonomy();
  const power = taxonomy.find((category) => category.id === "power");
  const assist = taxonomy.find((category) => category.id === "assist");
  const lighting = taxonomy.find((category) => category.id === "lighting");
  assert.equal(hooks.selectedCountForCategory(power), 3);
  assert.equal(hooks.selectedCountForCategory(assist), 1);
  assert.equal(hooks.selectedCountForCategory(lighting), 1);
  hooks.activateMobileCategory("lighting", false);
  assert.equal(hooks.state.mobileCategoryId, "lighting");
});

test("Pages restore-default semantics are schema-driven for range and energy controls", () => {
  const { elements, hooks } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "docs", "filter_conditions.json"), "utf8"));
  hooks.state.config = config;
  hooks.state.rangeFilters = { ev_range: { min: "999", max: "1000" } };
  hooks.state.featureFilters = {};
  hooks.state.search = "temporary";
  assert.equal(typeof hooks.restoreDefaultFilters, "function");
  hooks.restoreDefaultFilters();
  assert.deepEqual(JSON.parse(JSON.stringify(hooks.state.rangeFilters)), {
    msrp: { min: "", max: "35" },
    zero_to_hundred: { min: "0", max: "7" },
    ev_range: { min: "200", max: "" },
    top_speed: { min: "180", max: "" },
    turning_radius: { min: "", max: "5.7" },
    drag_coefficient: { min: "", max: "0.25" },
    vehicle_height: { min: "", max: "1600" },
    curb_weight: { min: "", max: "2200" }
  });
  assert.equal(hooks.state.featureFilters.energy_type, undefined);
  assert.equal(hooks.state.search, "");
  assert.equal(elements.get("globalSearch").value, "");
  assert.equal(Object.keys(hooks.state.featureFilters).length,
    config.conditions.filter((condition) => (condition.type === "pagesChoice" && (condition.defaultValues || []).length > 0) ||
      ["feature", "pagesFeature", "pagesEquipment", "pagesExclusion"].includes(condition.type) && condition.defaultEnabled !== false).length);
});

test("Pages first load renders and applies acceleration, speed, and EV range defaults", () => {
  const { elements, hooks } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "docs", "filter_conditions.json"), "utf8"));
  hooks.state.config = config;
  function model(name, acceleration, speed, range, weight = 1900) {
    const result = Object.assign(row("仅懂车帝", 2026, name), {
      "百公里加速(s)": String(acceleration),
      "最高车速(km/h)": String(speed),
      "纯电续航(km)": String(range),
      "整备质量(kg)": String(weight),
      "最小转弯半径": "5.2",
      "能源类型": "纯电动",
      "驱动方式": "双电机四驱",
      "长x宽x高(mm)": "4900x1900x1450"
    });
    config.conditions.filter((condition) => ["feature", "pagesFeature"].includes(condition.type)).forEach((condition) => {
      result[condition.fields[0]] = condition.requireKeyword ? condition.keywords[0] : "支持";
    });
    return result;
  }
  hooks.initializeRows([
    model("全部通过", 6.9, 181, 301),
    model("加速失败", 7.1, 181, 301),
    model("车速失败", 6.9, 179, 301),
    model("续航失败", 6.9, 181, 149)
  ]);
  hooks.renderEverything();
  assert.deepEqual(JSON.parse(JSON.stringify(hooks.getFilteredRows().map((item) => item["车型名称"]))), ["全部通过"]);
  const tags = elements.get("selectedTags").children.map((tag) => tag.textContent);
  assert.ok(tags.includes("百公里加速 ≤7"));
  assert.ok(tags.includes("最高车速 ≥180"));
  assert.ok(tags.includes("纯电续航 ≥200"));
  const values = {};
  descendants(elements.get("centerConditionList")).forEach((input) => {
    if (input.dataset && input.dataset.side) values[input.dataset.conditionId + ":" + input.dataset.side] = input.value;
  });
  assert.equal(values["zero_to_hundred:max"], "7");
  assert.equal(values["top_speed:min"], "180");
  assert.equal(values["ev_range:min"], "200");
  assert.equal(values["ev_range:max"], "");
});

test("Pages hides the side condition section when every condition lives in the filter center", () => {
  const { elements, hooks } = loadAppForTest();
  const html = fs.readFileSync(path.join(__dirname, "..", "docs", "index.html"), "utf8");
  assert.match(html, /<section id="advancedConditionSection" hidden>/);

  hooks.state.config.conditions = [
    { id: "zero_to_hundred", label: "百公里加速", type: "range", field: "百公里加速(s)" },
    { id: "ev_range", label: "纯电续航", type: "range", field: "纯电续航(km)" },
    { id: "city_navigation", label: "NOA城市领航", type: "feature", fields: ["NOA城市领航"], keywords: ["支持"] }
  ];
  hooks.state.config.centerConditionGroups = [
    { id: "core", label: "核心条件", conditionIds: ["zero_to_hundred", "ev_range", "city_navigation"] }
  ];
  hooks.initializeRows([row("仅懂车帝", 2026, "样例")]);
  hooks.renderEverything();
  assert.equal(elements.get("advancedConditionSection").hidden, true);
  assert.equal(elements.get("conditionList").children[0].children.length, 0);

  hooks.state.config.conditions.push({ id: "heat_pump", label: "热泵管理系统", type: "feature", fields: ["热泵管理系统"], keywords: ["支持"] });
  hooks.renderEverything();
  assert.equal(elements.get("advancedConditionSection").hidden, false);
  assert.equal(elements.get("conditionList").children[0].children.length, 1);
});

test("series card: common attrs in one meta line, differing attrs per model row", () => {
  const { hooks } = loadAppForTest();
  const layoutGroups = [
    {
      key: "S1",
      name: "系列一",
      representative: { "品牌": "甲", "级别": "中型SUV", "车型名称": "代表车" },
      rows: [
        { "车型名称": "A 1", "年款": 2025, "品牌": "甲", "级别": "中型SUV", "能源类型": "纯电", "官方指导价": "20万", "百公里加速(s)": "5.5", "驱动方式": "四驱", "纯电续航(km)": "600" },
        { "车型名称": "A 2 2026款", "年款": 2026, "品牌": "甲", "级别": "中型SUV", "能源类型": "增程", "官方指导价": "30万", "百公里加速(s)": "6.0", "驱动方式": "后驱", "纯电续航(km)": "200" }
      ]
    }
  ];
  hooks.state.expandedSeries = new Set(["S1"]);
  const snapshots = hooks.renderCards(layoutGroups);
  assert.ok(snapshots.length === 1, "一个车系一张卡片");
  assert.ok(snapshots[0].meta.indexOf("品牌: 甲") !== -1, "卡片 meta 含共性属性品牌（单值一行）");
  assert.ok(snapshots[0].meta.indexOf("级别: 中型SUV") !== -1, "卡片 meta 含共性属性级别（单值一行）");
  assert.ok(snapshots[0].meta.indexOf("能源类型: 纯电动|增程式") !== -1, "能源类型有差异 -> 汇总枚举（同义词已归一）");
  assert.ok(snapshots[0].meta.indexOf("官方指导价: 20-30万") !== -1, "价格有差异 -> 范围");
  assert.ok(snapshots[0].meta.indexOf("百公里加速(s): 5.5-6") !== -1, "加速有差异 -> 范围");
  assert.ok(snapshots[0].meta.indexOf("纯电续航(km): 200-600") !== -1, "续航有差异 -> 范围");
  assert.ok(snapshots[0].rows.length === 2, "展开区每个车型一行");

  // 全一致时按共性显示单值（动态判定）
  const singleGroups = [
    {
      key: "S2",
      name: "系列二",
      representative: { "品牌": "乙", "级别": "中大型车", "车型名称": "代表车" },
      rows: [
        { "车型名称": "B 1", "品牌": "乙", "级别": "中大型车", "能源类型": "纯电", "官方指导价": "25万", "百公里加速(s)": "6.0", "纯电续航(km)": "500" },
        { "车型名称": "B 2", "品牌": "乙", "级别": "中大型车", "能源类型": "纯电", "官方指导价": "25万", "百公里加速(s)": "6.0", "纯电续航(km)": "500" }
      ]
    }
  ];
  const singleSnap = hooks.renderCards(singleGroups);
  assert.ok(singleSnap[0].meta.indexOf("能源类型: 纯电") !== -1 && singleSnap[0].meta.indexOf("纯电/") === -1, "能源全一致 -> 单值");
  assert.ok(singleSnap[0].meta.indexOf("官方指导价: 25万") !== -1 && singleSnap[0].meta.indexOf("-") === -1 || singleSnap[0].meta.indexOf("25万") !== -1, "价格全一致 -> 单值");
  assert.ok(snapshots[0].rows[0].indexOf("2025款 A 1") !== -1, "年款统一前置（2025款）");
  assert.ok(snapshots[0].rows[1].indexOf("A 2 2026款") !== -1, "年款作为型号结尾（2026款）");
  assert.ok(snapshots[0].rows[0].indexOf("年款:") === -1, "年款不再作为独立属性 chip");
  assert.ok(snapshots[0].rows[0].indexOf("2025款 2025款") === -1, "年款后缀不重复");
  assert.ok(snapshots[0].rows[1].indexOf("2026款 2026款") === -1, "名称已含年款时后缀被抑制（真阳性）");
  assert.ok(snapshots[0].rows[0].indexOf("驱动方式") !== -1, "车型行含驱动方式");
  assert.ok(snapshots[0].rows[0].indexOf("纯电续航(km)") !== -1, "车型行含续航");
  assert.ok(snapshots[0].rows[0].indexOf("纯电") !== -1, "车型行含能源值");
  assert.ok(snapshots[0].rows[1].indexOf("增程") !== -1, "第二车型行含不同能源值");
});

test("display normalization: energy synonyms, pipe ranges, brand/series merge", () => {
  const { hooks } = loadAppForTest();
  // 1) brand + series merge: 阿维塔 07 vs 阿维塔07, 小鹏 vs 小鹏汽车
  hooks.initializeRows([
    Object.assign(row("汽车之家", 2026, "阿维塔 07 增程版"), { "品牌": "阿维塔", "车系": "阿维塔 07", "官方指导价": "21.99万" }),
    Object.assign(row("懂车帝", 2026, "阿维塔07 纯电版"), { "品牌": "阿维塔", "车系": "阿维塔07", "官方指导价": "24.99万" }),
    Object.assign(row("汽车之家", 2026, "G6 增程版"), { "品牌": "小鹏", "车系": "G6", "官方指导价": "17.68万" }),
    Object.assign(row("懂车帝", 2026, "G6 纯电版"), { "品牌": "小鹏汽车", "车系": "G6", "官方指导价": "18.68万" })
  ]);
  let groups = hooks.groupRowsBySeries(hooks.getFilteredRows());
  const keys = Array.from(groups, (g) => g.key);
  assert.ok(keys.filter((k) => k.includes("阿维塔")).length === 1, "空格差异车系应合并为一张卡");
  assert.ok(keys.filter((k) => k.includes("G6")).length === 1, "品牌同义词车系应合并为一张卡");
  assert.equal(Array.from(groups, (g) => g.rows.length).sort().join(","), "2,2");

  // 2) summary: energy synonyms + source prefixes + pipe ranges + 999 drop
  const groups2 = [
    {
      key: "S1", name: "S1",
      representative: { "品牌": "甲", "级别": "中型SUV", "车型名称": "代表" },
      rows: [
        { "车型名称": "A 1", "品牌": "甲", "级别": "中型SUV", "能源类型": "插电混合", "官方指导价": "19.99万", "纯电续航(km)": "230|163|230|163" },
        { "车型名称": "A 2", "品牌": "甲", "级别": "中型SUV", "能源类型": "懂车帝:插电式混合动力|易车:插电混合", "官方指导价": "19.99万", "纯电续航(km)": "999" }
      ]
    }
  ];
  const snap = hooks.renderCards(groups2);
  assert.ok(snap[0].meta.indexOf("能源类型: 插电式混合动力") !== -1, "同义词+来源前缀归一为单一写法");
  assert.ok(snap[0].meta.indexOf("插电混合/") === -1, "不应出现未归一写法");
  assert.ok(snap[0].meta.indexOf("纯电续航(km): 163-230") !== -1, "管道多值去重后显示范围");
  assert.ok(snap[0].meta.indexOf("999") === -1, "999 占位不应显示");
});

test("SKU display merge unifies name formats within one SPU and keeps powertrain conflicts apart", () => {
  const app = loadAppForTest();
  const base = {
    "品牌": "别克", "车系": "别克至境E7", "年款": "2026",
    "官方指导价": "19.99万", "纯电续航(km)": "CLTC:230 / WLTC:163",
    "能源类型": "插电式混合动力", "发动机": "1.5T 156马力 L4 涡轮增压",
    "驱动方式": "前置前驱"
  };
  const a = Object.assign(row("汽车之家", 2026, "26款 1.5T 230km 1600 超满配Turbo版"), base, { "车款ID": "186452" });
  const b = Object.assign(row("懂车帝", 2026, "别克至境E7 2026款 1600 超满配Turbo版"), base, { "车款ID": "76217" });
  app.hooks.initializeRows([a, b]);
  assert.equal(app.hooks.state.rows.length, 1, "同一 SKU 的两种命名必须并成一行");
  assert.equal(app.hooks.state.rows[0]["车型名称"], "2026款 1.5T 230km 1600 超满配Turbo版");
  assert.ok(String(app.hooks.state.rows[0]["源车型名称"]).includes("26款 1.5T 230km"));
  assert.ok(String(app.hooks.state.rows[0]["源车型名称"]).includes("别克至境E7 2026款"));

  const c = Object.assign(row("汽车之家", 2026, "26款 2.0T 230km 1600 超满配Turbo版"), base, {
    "车款ID": "900001", "发动机": "2.0T 200马力 L4 涡轮增压"
  });
  app.hooks.initializeRows([a, c]);
  assert.equal(app.hooks.state.rows.length, 2, "动力不同（1.5T vs 2.0T）不许合并");
});

test("Display columns put low-frequency source-specific columns into a separate group", () => {
  const app = loadAppForTest();
  const rows = [];
  for (let i = 0; i < 100; i += 1) {
    rows.push({ "车系": "S" + i, "静享驾乘包": i === 0 ? "●" : "" });
  }
  const groups = app.hooks.classifySkuColumns(["车系", "静享驾乘包"], rows);
  assert.deepEqual(JSON.parse(JSON.stringify(groups.attribute)), ["车系"]);
  assert.deepEqual(JSON.parse(JSON.stringify(groups.option)), ["静享驾乘包"]);
});

test("SKU display merge keeps same 车款ID + same name rows together even when source prices conflict", () => {
  // 线上实测形状（车款ID 171437）：一行是单源价 `11.98万`，另一行是聚合串 `懂车帝:10.89万|易车:11.98万`；
  // 只取第一个数字会把聚合行读成 10.89 ⇒ 与 11.98 判成互斥 ⇒ 展示层留下两行 ⇒ 线上验收不变式直接红。
  const app = loadAppForTest(December2026);
  const base = {
    "品牌": "捷途", "车系": "捷途X70", "年款": "2024",
    "能源类型": "汽油", "发动机": "1.5T 156马力 L4", "排量(L)": "1.5", "纯电续航(km)": "0"
  };
  const a = Object.assign(row("易车", 2024, "24款 1.5T 双离合跃享版 5座"), base, {
    "车款ID": "171437", "官方指导价": "11.98万"
  });
  const b = Object.assign(row("懂车帝+易车", 2024, "24款 1.5T 双离合跃享版 5座"), base, {
    "车款ID": "171437", "官方指导价": "懂车帝:10.89万|易车:11.98万"
  });
  app.hooks.initializeRows([a, b]);
  assert.equal(app.hooks.state.rows.length, 1, "同 车款ID 同名必须是同一行（线上验收不变式）");
  assert.ok(String(app.hooks.state.rows[0]["数据来源"]).includes("懂车帝"), "两家来源都要留在来源列");
  assert.ok(String(app.hooks.state.rows[0]["数据来源"]).includes("易车"));
});

test("SKU display merge does not chain conflicting SKUs through a bridging row", () => {
  // step 家族票 P1 的复现形状：A(58.98万/2.0T) + B(缺价缺动力) + C(62.98万/2.4L) 曾被桥接行 B 合成 1 行、C 静默消失。
  // 完全链接下 C 自成一簇；这里钉"不是 1 行"且两档价格都还在面上。
  const app = loadAppForTest(December2026);
  const common = {
    "品牌": "测试品牌", "车系": "桥接车系", "年款": "2024", "能源类型": "汽油",
    "纯电续航(km)": "0", "驱动方式": "前置前驱"
  };
  const a = Object.assign(row("汽车之家", 2024, "2024款 2.0T 豪华版"), common, {
    "车款ID": "900011", "官方指导价": "58.98万", "发动机": "2.0T 200马力 L4"
  });
  const b = Object.assign(row("懂车帝", 2024, "2024款 豪华版"), common, { "车款ID": "" });
  const c = Object.assign(row("易车", 2024, "2024款 2.4L 豪华版"), common, {
    "车款ID": "900013", "官方指导价": "62.98万", "发动机": "2.4L 180马力 L4"
  });
  app.hooks.initializeRows([a, b, c]);
  const rows = app.hooks.state.rows;
  assert.notEqual(rows.length, 1, "互斥的 A~C 不许被桥接行 B 合掉（1 行 = C 静默消失）");
  const prices = rows.map((r) => String(r["官方指导价"] || "")).join(" | ");
  assert.ok(prices.includes("62.98万"), "2.4L 那一档的价格必须仍在面上");
  assert.ok(prices.includes("58.98万"), "2.0T 那一档的价格必须仍在面上");
});


test("current saved Song L, Avatr 06 and YU7 records merge equivalent names before any visibility filter", () => {
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/user_sku_current_records.json"), "utf8"));
  assert.equal(fixture.source_sha256, "28d606eda93a7f7ff246586931dd9a4721bca1fbf02238662956a89d3cdee6c8");
  const {hooks} = loadAppForTest();
  const original = JSON.stringify(fixture.rows);
  hooks.initializeRows(fixture.rows);
  hooks.state.saleScope = "all";
  hooks.state.rangeFilters = {};
  hooks.state.featureFilters = {};
  const pairs = [
    ["阿维塔06 2025款 Max纯电版", "25款 纯电版 650km 后驱Max"],
    ["阿维塔06 2025款 Pro纯电版", "25款 纯电版 650km 后驱Pro"],
    ["阿维塔06 2025款 Elite纯电版", "25款 纯电版 650km 后驱Elite"],
    ["阿维塔06 2025款 Max增程版", "25款 增程版 230km 后驱Max"],
    ["阿维塔06 2025款 Pro增程版", "25款 增程版 230km 后驱Pro"],
    ["阿维塔06 2025款 Ultra增程版", "25款 增程版 330km 后驱Ultra"],
    ["小米YU7 2025款 四驱Pro版", "25款 770km 四驱Pro"],
    ["小米YU7 2025款 四驱Max版", "25款 760km 四驱Max"],
    ["宋L EV 2025款 智驾版 602km 激光雷达四驱型", "25款 智驾版 602km 四驱激光雷达型"]
  ];
  for (const names of pairs) {
    assert.ok(names.every(name => fixture.rows.some(r => r["车型名称"] === name)));
    const merged = hooks.state.rows.filter(r => names.every(name => String(r["源车型名称"]).split(" / ").includes(name)));
    assert.equal(merged.length, 1, names.join(" versus "));
  }
  assert.equal(JSON.stringify(fixture.rows), original, "raw observations are immutable");
  for (const energy of ["纯电动", "增程式"]) {
    assert.ok(hooks.state.rows.some(r => r["车系"] === "阿维塔06" && /Max/.test(r["车型名称"]) && r["能源类型"] === energy));
  }
  assert.ok(hooks.state.rows.some(r => r["车系"] === "小米YU7" && /38.99/.test(r["官方指导价"])), "over-budget GT is retained before filtering");
});

test("semantic SKU equivalence retains known battery, motor, sensor, drive and intelligent-driving differences", () => {
  const {hooks} = loadAppForTest();
  const base = Object.assign(row("汽车之家", 2026, "测试车系 Pro版"), {"能源类型":"纯电动", "纯电续航(km)":"600", "驱动方式":"后驱"});
  for (const [field, a, b] of [["电池容量(kWh)","70","80"], ["电动机总功率(kW)","200","250"], ["激光雷达数量","0","1"], ["激光雷达数量",0,"1个"], ["激光雷达数量",0,1], ["驱动电机数",0,1], ["驱动方式","后驱","四驱"]]) {
    hooks.initializeRows([Object.assign({},base,{[field]:a}), Object.assign({},base,{"车型名称":"测试车系 Pro",[field]:b})]);
    assert.equal(hooks.state.rows.length, 2, field);
    if (a === 0) {
      const displayed = field === "激光雷达数量" ? "激光雷达数量(个)" : field;
      assert.equal(hooks.state.rows[0][displayed], "0", "known numeric zero count survives display merging");
    }
  }
  hooks.initializeRows([Object.assign({},base,{"官方指导价":"35.8万"}), Object.assign({},base,{"车型名称":"测试车系 Pro", "官方指导价":"35.800000000000001万"})]);
  assert.equal(hooks.state.rows.length,2,"identity price comparison must not round distinct decimal observations");
  hooks.initializeRows([Object.assign({},base,{"官方指导价":"35.8万"}), Object.assign({},base,{"车型名称":"测试车系 Pro", "官方指导价":"358000元"})]);
  assert.equal(hooks.state.rows.length,1,"equivalent monetary units remain the same observed price");
  hooks.initializeRows([base, Object.assign({},base,{"车型名称":"测试车系 智驾Pro版"})]);
  assert.equal(hooks.state.rows.length, 2, "same-price intelligent-driving variant remains distinct");
});

test("energy and exact decimal prices agree in cards, table and current exports without erasing conflicts", async () => {
  const {hooks,elements,downloads} = loadAppForTest();
  hooks.state.config = {conditions:[], hiddenByDefault:[],dropIfUniformPositive:[],defaultVisibleColumns:["车型名称","能源类型","官方指导价"]};
  const raw = [
    Object.assign(row("汽车之家",2026,"等价值"), {"车系":"等价值","能源类型":"纯电动|易车:纯电","官方指导价":"35.80万|35.8万|358000元"}),
    Object.assign(row("汽车之家",2026,"冲突值"), {"车系":"冲突值","能源类型":"汽车之家:纯电动|易车:增程式纯电动","官方指导价":"汽车之家:33.80万|33.8万|易车:35.80万"}),
    Object.assign(row("汽车之家",2026,"精确值"), {"车系":"精确值","官方指导价":"35.8万|35.800000000000001万"})
  ];
  const before = JSON.stringify(raw);
  assert.equal(hooks.normEnumValue("纯电动|易车:纯电"),"纯电动","existing one-argument deployment-checker call remains compatible");
  hooks.initializeRows(raw);
  const equal = hooks.state.rows.find(r=>r["车系"]==="等价值");
  const conflict = hooks.state.rows.find(r=>r["车系"]==="冲突值");
  assert.equal(equal["能源类型"],"纯电动");
  assert.equal(equal["官方指导价"],"35.8万");
  assert.match(conflict["能源类型"],/纯电动/);
  assert.match(conflict["能源类型"],/增程式/);
  assert.match(conflict["官方指导价"],/汽车之家:33\.8万\|易车:35\.8万/);
  assert.match(hooks.state.rows.find(r=>r["车系"]==="精确值")["官方指导价"],/35\.800000000000001万/);
  const cards = hooks.renderCards(hooks.groupRowsBySeries(hooks.state.rows));
  const conflictCard = cards.find(c=>c.meta.includes("增程式"));
  assert.ok(conflictCard && conflictCard.meta.includes("纯电动"), "summary must not reduce a conflict to the dominant energy family");
  hooks.state.mode="table";
  hooks.renderTableBody(hooks.state.rows);
  const text = descendants(elements.get("tableBody")).map(e=>e.textContent).join(" ");
  assert.ok(text.includes("纯电动") && text.includes("增程式") && !text.includes("35.80万"));
  hooks.exportCurrentJson();
  const exported=JSON.parse(await downloads[0].text());
  assert.equal(exported.find(r=>r["车系"]==="等价值")["官方指导价"],"35.8万");
  hooks.exportCurrentCsv();
  const csv=await downloads[1].text();
  assert.ok(csv.includes("纯电动") && csv.includes("增程式") && !csv.includes("35.80万"));
  assert.equal(JSON.stringify(raw),before);
});

test("default price is an adjustable SKU filter, excludes unknown and conflicting above-budget observations, and resets honestly", () => {
  const {hooks,elements}=loadAppForTest();
  const config=JSON.parse(fs.readFileSync(path.join(__dirname,"../config/filter_conditions.json"),"utf8"));
  hooks.state.config=Object.assign({},config,{conditions:config.conditions.filter(c=>c.id==="msrp"),defaultAllowedLevels:null});
  const prices=["34.9万","35万","35.01万","0","-","31万|36万","350000元"];
  hooks.initializeRows(prices.map((price,i)=>Object.assign(row("易车",2026,"价格款"+i),{"官方指导价":price})));
  assert.equal(hooks.state.saleScope,"onSale");
  assert.equal(hooks.state.rangeFilters.msrp.max,"35");
  assert.equal(hooks.getFilteredRows().length,3);
  assert.equal(hooks.groupRowsBySeries(hooks.getFilteredRows())[0].rows.length,3,"filter SKU before SPU summary");
  assert.equal(hooks.state.rows.length,7,"default is not a data deletion rule");
  assert.ok([undefined,"未提供"].includes(hooks.state.rows.find(r=>r["车型名称"]==="价格款3")["官方指导价"]),"zero placeholder is not displayed as a positive 0万元 price");
  hooks.state.rangeFilters.msrp={min:"",max:""};
  assert.equal(hooks.getFilteredRows().length,7,"clearing both bounds also shows unknown prices");
  hooks.state.rangeFilters.msrp={min:"",max:"40"};
  assert.equal(hooks.getFilteredRows().length,5);
  hooks.state.saleScope="all";
  elements.get("resetFilters").dispatch("click");
  assert.equal(hooks.state.saleScope,"onSale");
  assert.equal(hooks.state.rangeFilters.msrp.max,"35");
  assert.equal(hooks.getFilteredRows().length,3);
  hooks.initializeRows([Object.assign(row("易车",2026,"带单位零占位"),{"官方指导价":"0万"})]);
  assert.equal(hooks.state.rows[0]["官方指导价"],"未提供");
  assert.equal(hooks.getFilteredRows().length,0);
});

test("Beijing launch month rolls across December, independent of model year and source order", () => {
  const { hooks } = loadAppForTest();
  const dec = hooks.beijingMonth(new Date("2026-12-31T15:59:59Z"));
  const jan = hooks.beijingMonth(new Date("2026-12-31T16:00:00Z"));
  assert.equal(jan, dec + 1);
  assert.equal(hooks.keepListingMonth({ 年款: "2026", 上市时间: "2023-12-31" }, dec), false);
  assert.equal(hooks.keepListingMonth({ 年款: "2023", 上市时间: "2024-01-01" }, dec), true);
  const car = { "年款": "2026", "上市时间": "汽车之家:2024-01-31|易车:2024.02" };
  assert.ok(hooks.keepListingMonth(car, dec));
  assert.ok(!hooks.keepListingMonth(car, jan));
  assert.ok(!hooks.keepListingMonth({ ...car, 上市时间: "易车:2024.02|汽车之家:2024-01-31" }, jan));
  assert.ok(hooks.keepListingMonth({ 年款: "2020", 上市时间: "2024年2月" }, jan));
  assert.ok(!hooks.keepListingMonth({ ...car, 上市时间: "2027/02" }, jan));
});

test("an open table refreshes at the Beijing month boundary without clearing user filters", () => {
  let time = "2026-12-31T15:59:59Z";
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [time])); }
  }
  const { hooks } = loadAppForTest(Clock);
  const raw = ["2024-01", "2024-02", "2027-01"].map(month =>
    ({ ...row("易车", 2026, "车 " + month), 上市时间: month }));
  hooks.state.publishedRawRows = raw;
  hooks.state.manifest = {files: {}};
  hooks.initializeRows(raw);
  hooks.state.mode = "table";
  hooks.state.search = "车";
  assert.deepEqual(Array.from(hooks.state.rows, r => r.上市时间), ["2024-01", "2024-02"]);
  time = "2026-12-31T16:00:00Z";
  hooks.refreshListingMonth();
  assert.deepEqual(Array.from(hooks.state.rows, r => r.上市时间), ["2024-02", "2027-01"]);
  assert.equal(hooks.state.mode, "table");
  assert.equal(hooks.state.search, "车");
});

test("short BEVs never enter either mode, regardless of sale scope or clearing filters", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = {conditions: [], columnAliases: {"纯电续航(km)": ["CLTC纯电续航(km)"]}};
  const car = (name, km, energy="纯电动") => ({...row("易车", 2026, name), "能源类型":energy,
    "上市时间":"2026.01", "纯电续航(km)":km});
  hooks.initializeRows([car("边界", "300.00"), car("短", "CLTC:299 / WLTC:230"), car("长", "300.1"),
    car("多标", "易车:CLTC:350|懂车帝:WLTC:298"), car("增程", "200", "增程式纯电动"),
    car("插混", "120", "插电式混合动力"), car("未知", "待查"), car("哨兵", "999"),
    {...car("别名", "", "BEV"), "CLTC纯电续航(km)": "260"},
    car("历史", "300|999"), car("同值","纯电续航未知|250 km")]);
  for (const mode of ["center", "table"]) {
    hooks.state.mode = mode;
    hooks.state.saleScope = "all";
    hooks.state.featureFilters = {}; hooks.state.rangeFilters = {};
    assert.deepEqual(Array.from(hooks.getFilteredRows(), r => r["车型名称"]).sort(),
      ["长","多标","增程","插混","未知","哨兵"].sort());
  }
});

test("missing listing month retains the rolling year fallback", () => {
  const {hooks}=loadAppForTest();
  const year=new Date().getFullYear();
  hooks.initializeRows([row("汽车之家",year-3,"更早"),row("汽车之家",year-2,"下界"),row("汽车之家",year,"当年")]);
  assert.equal(hooks.state.rows.length,2);
  assert.ok(!hooks.state.rows.some(r=>r["车型名称"]==="更早"));
});

test("pagination disappears for a single page and returns when results or page size change", () => {
  const {hooks:h,elements} = loadAppForTest();
  h.initializeRows(["甲", "乙", "丙"].map(name => row("易车",2026,name)));
  h.clearAllFilters();
  h.state.mode = "table";
  const pager=elements.get("tablePager");
  h.state.pageSize=3;
  h.renderResultsOnly();
  assert.equal(pager.hidden,true);
  h.state.pageSize=2;
  h.renderResultsOnly();
  assert.equal(pager.hidden,false);
  elements.get("nextPage").dispatch("click");
  assert.equal(h.state.page,2);
  h.state.search="甲";
  h.renderResultsOnly();
  assert.equal(pager.hidden,true);
  assert.equal(h.state.page,1);
  h.state.search="未命中";
  h.renderResultsOnly();
  assert.equal(pager.hidden,true);
  h.state.search="";
  h.renderResultsOnly();
  assert.equal(pager.hidden,false);
  elements.get("tableDisplayMode").dispatch("change",{target:{value:"all"}});
  assert.equal(pager.hidden,true);
});

test("shared search defers composition and custom priorities follow levels when reordered", () => {
  const {hooks:h,elements:e}=loadAppForTest();
  h.initializeRows([row("易车",2026,"SKU A"),row("易车",2026,"SKU B")]);
  const input=e.get("globalSearch");
  input.dispatch("compositionstart");
  input.value="s"; input.dispatch("input");
  assert.equal(h.state.search,"");
  input.value="SKU"; input.dispatch("compositionend");
  assert.equal(h.state.search,"SKU");
  e.get("tableMode").dispatch("click");
  const add=e.get("addSortLevel");
  e.get("clearSortLevels").onclick();
  add.onclick(); add.onclick();
  const controls=descendants(e.get("customSortLevels").children[1]);
  const value=controls.find(n=>n.dataset.role==="customOrder");
  value.value="B,A";value.dispatch("input");
  controls.find(n=>n.dataset.role==="up").dispatch("click");
  assert.equal(h.state.sortLevels[0].customOrder,"B,A");
  e.get("clearSortLevels").onclick();
  assert.equal(h.state.sortLevels.length,0);
});

test("SKU table supports arbitrary positive page size and untruncated all mode, cancels stale batches and keeps snapshots", () => {
  const app=loadAppForTest(); const {hooks,elements}=app;
  hooks.initializeRows(Array.from({length:1207},(_,i)=>row("易车",2026,"SKU "+String(i).padStart(4,"0"))));
  hooks.state.mode="table";
  elements.get("pageSize").value="37";
  elements.get("applyPageSize").dispatch("click");
  assert.equal(hooks.state.pageSize,37);
  assert.equal(elements.get("tableBody").children.length,37);
  assert.equal(elements.get("pageInfo").textContent,"第 1 / 33 页");
  for (const bad of ["0","-1","2.5","NaN",""]) {
    elements.get("pageSize").value=bad;
    elements.get("pageSize").dispatch("change");
  }
  assert.equal(hooks.state.pageSize,37);
  elements.get("tableDisplayMode").dispatch("change",{target:{value:"all"}});
  assert.ok(app.pendingFrames()>0,"large single-page rendering yields to the browser");
  assert.equal(elements.get("pageJump").disabled,true);
  app.flushFrames();
  assert.equal(elements.get("tableBody").children.length,1207,"no fixed 500-row truncation");
  assert.equal(elements.get("tableBody").getAttribute("aria-busy"),"false");
  hooks.renderResultsOnly();
  assert.ok(app.pendingFrames()>0);
  hooks.state.search="SKU 0000";
  hooks.renderResultsOnly();
  app.flushFrames();
  assert.equal(elements.get("tableBody").children.length,1,"cancelled old frames cannot append stale results");
  const saved=hooks.snapshotFilters();
  assert.equal(saved.tableDisplayMode,"all");
  assert.equal(saved.pageSize,37);
  hooks.applySnapshot(saved);
  app.flushFrames();
  assert.equal(hooks.state.tableDisplayMode,"all");
  elements.get("tableDisplayMode").dispatch("change",{target:{value:"paged"}});
  assert.equal(hooks.state.page,1);
  assert.equal(elements.get("pageSize").disabled,false);
});

test("all table headers, column chooser and field filters share category/section/property order including unknown fields", () => {
  const {hooks,elements}=loadAppForTest();
  hooks.state.config=JSON.parse(fs.readFileSync(path.join(__dirname,"../config/filter_conditions.json"),"utf8"));
  hooks.initializeRows([Object.assign(row("易车",2026,"分类验证"),{"能源类型":"纯电动","电池容量(kWh)":"80","某陌生配置列":"证据","580km尊贵型":"支持","__custom_equipment":"保留","6万公里保养总成本预估":"4200元","4G/5G网络":"5G"})]);
  hooks.state.visibleColumns=new Set(hooks.state.columns);
  hooks.renderTableHead(); hooks.renderColumnList(); hooks.renderFilters(); hooks.state.mode="table"; hooks.renderTableBody(hooks.state.rows);
  const header=elements.get("tableHead").children;
  assert.equal(header[0].className,"table-major-row");
  assert.equal(header[1].className,"table-minor-row");
  assert.equal(header[2].className,"table-column-row");
  const tableCols = Array.from(hooks.visibleResultColumns(hooks.state.rows));
  assert.equal(header[2].children.length, tableCols.length);
  assert.equal(header[0].children.reduce((n,c)=>n+c.colSpan,0), tableCols.length);
  assert.equal(header[1].children.reduce((n,c)=>n+c.colSpan,0), tableCols.length);
  assert.deepEqual(header[2].children.map(c=>c.children[0].children[0].textContent), tableCols.map((c) => hooks.formatColumnHeaderText(c)));
  assert.ok(tableCols.indexOf("能源类型") < tableCols.indexOf("6万公里保养总成本预估(元)"));
  const options=descendants(elements.get("fieldSelect")).filter(e=>e.tagName==="OPTION");
  const expectedFieldOptions = Array.from(hooks.availableFieldFilterColumns());
  assert.deepEqual(options.map(e=>e.value), expectedFieldOptions);
  assert.equal(expectedFieldOptions.includes("能源类型"), false);
  assert.equal(expectedFieldOptions.includes("官方指导价"), false);
  const checkboxes=descendants(elements.get("columnList")).filter(e=>e.tagName==="INPUT" && !e.dataset.groupLevel);
  assert.deepEqual(checkboxes.map(e=>e.dataset.column),Array.from(hooks.state.columns));
  const cells=elements.get("tableBody").children[0].children;
  tableCols.forEach((column, i) => {
    const summary = descendants(cells[i]).find((node) => node.tagName === "SUMMARY");
    assert.equal((summary || cells[i]).textContent, column === "车型名称" ? "测试品牌 测试车系 2026款 分类验证" :
      String(hooks.state.rows[0][column] == null ? "-" : hooks.state.rows[0][column]));
  });
  assert.equal(hooks.columnPath("某陌生配置列").major,"未分类/待确认");
  assert.match(hooks.columnPath("580km尊贵型").minor,/疑似属性值/);
  assert.equal(hooks.columnPath("6万公里保养总成本预估(元)").major,"基本信息");
  assert.equal(hooks.columnPath("4G/5G网络").major,"智能硬件");
  assert.doesNotMatch(hooks.columnPath("4G/5G网络").minor,/疑似|待确认/);
  assert.ok(hooks.state.columns.includes("__custom_equipment"));
});

test("range tags omit zero lower bound and format two-sided bounds cleanly", () => {
  const {hooks}=loadAppForTest();
  const condition={id:"zero_to_hundred",type:"range",label:"百公里加速"};
  hooks.state.rangeFilters.zero_to_hundred={min:"0.00",max:"7"};
  assert.equal(hooks.conditionTagLabel(condition),"百公里加速 ≤7");
  for(const min of ["2","-1"]) {
    hooks.state.rangeFilters.zero_to_hundred={min,max:"7"};
    assert.equal(hooks.conditionTagLabel(condition), min + " ≤ 百公里加速 ≤ 7");
  }
});


test("Canonical sale status still respects the future listing-time cutoff", () => {
  const { hooks } = loadAppForTest();
  hooks.initializeRows([
    Object.assign(row("汽车之家", 2026, "未来在售"), { "上市状态": "在售", "上市时间": "2099.03" }),
    Object.assign(row("汽车之家", 2026, "已到在售"), { "上市状态": "在售", "上市时间": "2025.01" }),
    Object.assign(row("汽车之家", 2026, "冲突状态"), { "上市状态": "冲突", "上市时间": "2025.01" }),
    Object.assign(row("汽车之家+易车", 2026, "逐源未知"), { "上市状态_汽车之家": "未知", "上市时间": "2025.01" })
  ]);
  assert.equal(hooks.getFilteredRows().map((r) => r["车型名称"]).join(","), "已到在售");
});


test("merged sale status preserves negative and unknown evidence in both source orders", () => {
  const {hooks}=loadAppForTest();
  const base=row("易车",2026,"同一SKU销售冲突");
  for(const negative of ["停售","off_sale","0","已上市"]) {
    for(const statuses of [["approved",negative],[negative,"approved"]]) {
      const original=statuses.map(status=>Object.assign({},base,{"易车上市状态":status}));
      const before=JSON.stringify(original);
      hooks.initializeRows(original);
      assert.equal(hooks.state.rows.length,1);
      assert.ok(hooks.state.rows[0]["易车上市状态"].includes(negative));
      assert.equal(hooks.getFilteredRows().length,0,"one source approval must not mask contrary evidence");
      hooks.state.saleScope="all";
      assert.equal(hooks.getFilteredRows().length,1,"conflicting record remains available in all scope");
      hooks.state.saleScope="onSale";
      assert.equal(JSON.stringify(original),before);
    }
  }
  hooks.initializeRows([base,Object.assign({},base,{"易车上市状态":""})]);
  assert.equal(hooks.getFilteredRows().length,1,"absent observation does not contradict a recorded approval");
});


test("sticky header offsets follow measured row heights including mobile buttons, fractional heights and hidden tables", () => {
  const {hooks,elements}=loadAppForTest();
  hooks.initializeRows([row("易车",2026,"表头高度")]);
  hooks.renderTableHead();
  assert.equal(elements.get("tableHead").getAttribute("data-measured"),"false","unmeasured fallback is ordinary table flow");
  const rows=elements.get("tableHead").children;
  const heights=[28.59375,28.59375,61,57];
  rows.forEach((row,i)=>row.getBoundingClientRect=()=>({height:heights[i]}));
  hooks.syncTableHeaderOffsets();
  assert.equal(elements.get("tableHead").getAttribute("data-measured"),"true");
  assert.equal(rows[0].children[0].style.top,"0px");
  assert.equal(rows[1].children[0].style.top,"28.59375px");
  assert.equal(rows[2].children[0].style.top,"57.1875px");
  assert.equal(rows[3].children[0].style.top,"118.1875px","mobile filter row cannot overlap a 61px title row");
  heights[2]=42;
  hooks.syncTableHeaderOffsets();
  assert.equal(rows[3].children[0].style.top,"99.1875px","viewport/font changes update offsets");
  heights[0]=0;
  hooks.syncTableHeaderOffsets();
  assert.equal(rows[3].children[0].style.top,"99.1875px","hidden rows cannot overwrite a valid offset with zero");
});

test("annotated or interval MSRP observations cannot silently disable the SKU price-conflict guard", () => {
  const {hooks}=loadAppForTest();
  for (const [first, second] of [["15.98万起","12.98万"],["12.98-15.98万","13.98万"],["15.98万(共3款)","16.98万"]]) {
    hooks.initializeRows([
      Object.assign(row("汽车之家",2026,"后驱 Pro"),{"官方指导价":first}),
      Object.assign(row("易车",2026,"Pro版 后驱"),{"官方指导价":second})
    ]);
    assert.equal(hooks.state.rows.length,2,first+" cannot become missing price evidence");
    assert.ok(hooks.state.rows.some(r=>r["官方指导价"]===first),"retained observation must not be guessed into a precise price");
  }
});

test("non-energy summary normalization removes only known source prefixes and preserves measurement cycles", () => {
  const {hooks}=loadAppForTest();
  assert.equal(hooks.normEnumValue("汽车之家:多连杆独立悬架","后悬挂形式"),"多连杆独立悬架");
  assert.equal(hooks.normEnumValue("易车:CLTC:643","纯电续航(km)"),"CLTC:643");
  assert.equal(hooks.normEnumValue("CLTC:643","纯电续航(km)"),"CLTC:643");
  assert.equal(hooks.normEnumValue("WLTC:643","纯电续航(km)"),"WLTC:643");
  assert.equal(hooks.normEnumValue("自定义:真实值","真实属性"),"自定义:真实值");
});

test("noncanonical equality-guard price keys never become NaN numeric representative prices", () => {
  const {hooks}=loadAppForTest();
  assert.equal(hooks.skuPrice({"官方指导价":"12.98-15.98万"}),null);
  assert.equal(hooks.skuPrice({"官方指导价":"15.98万(共3款)|16.98万"}),16.98);
  assert.equal(hooks.skuPrice({"官方指导价":"35.80万|358000元"}),35.8);
});

test("custom ordering compares complete class sets without rewriting source reports", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = { conditions: [] };
  hooks.state.saleScope = "all";
  for (const [field, mixed, single, group, individual] of [
    ["能源类型", "易车:纯电动|增程式|纯电", "纯电动", "增程|纯电", "纯电"],
    ["驱动方式", "前置四驱|懂车帝:特殊驱动|双电机四驱", "双电机四驱", "特殊驱动|四驱", "四驱"]
  ]) {
    hooks.state.rows = [{ [field]: single }, { [field]: mixed }];
    const ordered = customOrder => {
      hooks.state.sortLevels = [{ field, dir: "asc", customOrder }];
      return Array.from(hooks.getFilteredRows(), item => item[field]);
    };
    assert.deepEqual(ordered(group + "," + individual), [mixed, single]);
    assert.deepEqual(ordered(individual + "," + group), [single, mixed]);
  }
});

test("custom energy ordering distinguishes HEV from PHEV and retains mixed-energy observations", () => {
  const {hooks}=loadAppForTest();
  hooks.initializeRows([
    Object.assign(row("易车",2026,"A-PHEV"),{"能源类型":"插电式混合动力"}),
    Object.assign(row("易车",2026,"Z-HEV"),{"能源类型":"油电混合"}),
    Object.assign(row("易车",2026,"B-BEV"),{"能源类型":"纯电动"}),
    Object.assign(row("易车",2026,"C-mixed"),{"能源类型":"纯电动|增程式"})
  ]);
  hooks.state.sortLevels=[{field:"能源类型",dir:"asc",customOrder:"油电混合,插电式混合动力,纯电,增程"}];
  assert.deepEqual(Array.from(hooks.getFilteredRows(),r=>r["车型名称"]),["Z-HEV","A-PHEV","B-BEV","C-mixed"]);
  hooks.state.sortLevels=[{field:"能源类型",dir:"asc",customOrder:"增程,纯电,插混,油电"}];
  assert.deepEqual(Array.from(hooks.getFilteredRows(),r=>r["车型名称"]),["B-BEV","A-PHEV","Z-HEV","C-mixed"]);
});

test("Pages maps every configured default-visible column into a real category instead of the pending bucket", () => {
  const { hooks } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "docs", "filter_conditions.json"), "utf8"));
  hooks.state.config = config;
  const pending = config.defaultVisibleColumns.filter((column) => hooks.columnPath(column).major === "未分类/待确认");
  assert.deepEqual(pending, [], "规范列名必须落进现存主/次分类，不得整批落进待确认桶");
  config.defaultVisibleColumns.forEach((column) => {
    assert.doesNotMatch(hooks.columnPath(column).minor, /待核验|待归类/, column);
  });
  assert.equal(hooks.columnPath("长(mm)").major, "外部/防盗");
  assert.equal(hooks.columnPath("宽(mm)").major, "外部/防盗");
  assert.equal(hooks.columnPath("高(mm)").major, "外部/防盗");
  assert.equal(hooks.columnPath("换挡形式").major, "底盘与操控");
  assert.equal(hooks.columnPath("最小转弯半径(m)").major, "底盘与操控");
  assert.equal(hooks.columnPath("最大快充功率(kw)").major, "动力参数");
  assert.equal(hooks.columnPath("VTOL最大对外放电功率").major, "动力参数");
  assert.equal(hooks.columnPath("零整比").major, "基本信息");
  // 陌生列和疑似属性值列仍须留在待确认桶，不能靠硬塞已知类达标
  assert.equal(hooks.columnPath("某陌生配置列").major, "未分类/待确认");
  assert.equal(hooks.columnPath("580km尊贵型").minor.indexOf("疑似属性值"), 0);
});

test("mobile filter center never receives a section whose condition ids all fail to resolve", () => {
  const { elements, hooks, setMatchMedia } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "docs", "filter_conditions.json"), "utf8"));
  hooks.state.config = JSON.parse(JSON.stringify(config));
  const power = hooks.state.config.filterTaxonomy.find((category) => category.id === "power");
  power.sections.push({ id: "ghost", label: "幽灵小节", conditionIds: ["ghost_condition"], columnPatterns: ["幽灵"] });
  const mixed = hooks.state.config.filterTaxonomy.find((category) => category.id === "assist");
  mixed.sections[0].conditionIds = mixed.sections[0].conditionIds.concat(["ghost_sibling"]);
  const realConditions = hooks.state.config.conditions.map((condition) => condition.id);
  setMatchMedia(true);
  hooks.initializeRows([Object.assign(row("易车", 2026, "移动端分类"), { "百公里加速(s)": "6.5", "最高车速(km/h)": "200", "纯电续航(km)": "500" })]);
  hooks.renderCenterFilters();
  const list = elements.get("centerConditionList");
  assert.ok(descendants(list).some((node) => node.className === "mobile-filter-layout"), "应走移动端分类布局");
  const sections = descendants(list).filter((node) => node.className === "mobile-minor-section");
  assert.ok(sections.length > 0, "移动端至少渲染一个真实小节");
  sections.forEach((section) => {
    const items = descendants(section).filter((node) => node.className === "center-condition-item");
    assert.ok(items.length > 0, "全悬空小节不得进入移动端：" + section.children[0].textContent);
    items.forEach((item) => assert.ok(realConditions.includes(item.dataset.conditionId), "渲染出的条件必须真实可解析"));
  });
  const titles = sections.map((section) => section.children[0].textContent);
  assert.equal(titles.includes("幽灵小节"), false);
  const assistSection = sections.find((section) => section.children[0].textContent === mixed.sections[0].label);
  assert.ok(assistSection, "同一大类里还有可解析条件的小节必须保留");
  const assistItems = descendants(assistSection).filter((node) => node.className === "center-condition-item");
  assert.deepEqual(assistItems.map((item) => item.dataset.conditionId), mixed.sections[0].conditionIds.filter((id) => realConditions.includes(id)));
});

test("unsubmitted page size draft survives search, column and async renders until the user submits", () => {
  const { elements, hooks } = loadAppForTest();
  hooks.initializeRows(Array.from({ length: 260 }, (_, index) => row("易车", 2026, "草稿 " + index)));
  hooks.state.mode = "table";
  hooks.renderResultsOnly();
  const input = elements.get("pageSize");
  assert.equal(input.value, "100");
  // 用户键入先改的是真实 DOM 值；应用若登记了草稿会收到 input 事件，没登记也要能守住这个值
  input.value = "37";
  if (typeof input.listeners.input === "function") { input.dispatch("input"); }
  elements.get("globalSearch").dispatch("input", { target: { value: "草稿" } });
  assert.equal(input.value, "37", "搜索渲染不得抹掉未提交的每页条数草稿");
  assert.equal(hooks.state.pageSize, 100, "草稿未提交前生效的仍是旧页大小");
  elements.get("columnList").dispatch("change", { target: { tagName: "INPUT", checked: true, dataset: { column: "品牌" } } });
  assert.equal(input.value, "37", "列勾选渲染不得抹掉草稿");
  hooks.renderResultsOnly();
  assert.equal(input.value, "37", "异步刷新渲染不得抹掉草稿");
  input.dispatch("keydown", { key: "Enter" });
  assert.equal(hooks.state.pageSize, 37);
  assert.equal(input.value, "37");
  input.value = "0";
  input.dispatch("change");
  assert.equal(hooks.state.pageSize, 37, "非法值仍按原逻辑回退");
  assert.equal(input.value, "37");
  hooks.renderResultsOnly();
  assert.equal(input.value, "37", "提交后渲染回写当前页大小");
});

test("live saved dataset classifies canonical schema columns instead of the pending bucket", { skip: !liveDataPath }, () => {
  const { hooks } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "docs", "filter_conditions.json"), "utf8"));
  hooks.state.config = config;
  const raw = JSON.parse(fs.readFileSync(liveDataPath, "utf8"));
  const rows = Array.isArray(raw) ? raw : raw.rows;
  const normalized = hooks.normalizeRowColumns(rows);
  const columns = new Set();
  normalized.forEach((item) => Object.keys(item).forEach((column) => columns.add(column)));
  const pending = Array.from(columns).filter((column) => hooks.columnPath(column).major === "未分类/待确认");
  config.defaultVisibleColumns.filter((column) => columns.has(column)).forEach((column) => {
    assert.equal(hooks.columnPath(column).major === "未分类/待确认", false, "真实数据里的默认展示列落入待确认：" + column);
  });
  ["长(mm)", "宽(mm)", "高(mm)", "换挡形式", "最小转弯半径(m)", "最大快充功率(kw)", "VTOL最大对外放电功率", "零整比"].forEach((column) => {
    assert.ok(columns.has(column), "真实数据里应有该规范列：" + column);
    assert.equal(hooks.columnPath(column).major === "未分类/待确认", false, column);
  });
  assert.equal(hooks.columnPath("可拓展生态设备：副驾50W无线风冷快充").major, "未分类/待确认",
    "真正陌生的选装包/属性值列仍须留在待确认桶");
  assert.ok(pending.length < columns.size, "整批列不得全部落进待确认桶");
  process.stdout.write(`分类面：真实 ${columns.size} 列，其中待确认 ${pending.length} 列\n`);
});

test("canonical category patterns reject appended values while retaining real unit-bearing properties", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "docs", "filter_conditions.json"), "utf8"));
  ["长(mm)加长版", "电子式换挡", "最小转弯半径4.8m", "最大快充功率250kW",
    "VTOL最大对外放电功率6kW", "零整比经济适用", "141L电动前备箱", "高性能版", "某陌生配置列"]
    .forEach((column) => assert.equal(hooks.columnPath(column).major, "未分类/待确认",
      "属性值式或陌生标题必须可见待确认，不能被新放宽的模式冒认为属性：" + column));
  ["长(mm)", "宽(mm)", "高(mm)", "换挡形式", "最小转弯半径", "最小转弯半径(m)",
    "最大快充功率(kw)", "最大快充功率(kW)", "VTOL最大对外放电功率", "VTOL最大对外放电功率(kW)", "零整比"]
    .forEach((column) => assert.notEqual(hooks.columnPath(column).major, "未分类/待确认",
      "收紧边界不能丢掉规范属性或明确单位：" + column));
});

function strictFilterContext(id, Clock = Date) {
  const app = loadAppForTest(Clock);
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "config", "filter_conditions.json"), "utf8"));
  const condition = config.conditions.find((item) => item.id === id);
  assert.ok(condition, "配置里缺少严格筛选：" + id);
  app.hooks.state.config = config;
  app.hooks.state.featureFilters[id] = true;
  return { hooks: app.hooks, condition, config };
}

test("phone control requires actual operations, with independent source evidence", () => {
  const { hooks, condition } = strictFilterContext("remote_control");
  const matches = (row) => hooks.conditionMatches(row, condition);
  [
    [{ "手机App远程控制": "车辆监控|服务预约" }, false],
    [{ "手机App远程控制": "车况查询|车辆定位|寻车" }, false],
    [{ "手机APP远程功能": "车辆监控|服务预约" }, false],
    [{ "手机APP远程功能": "●" }, false],
    [{ "手机App远程控制": "车门控制|车辆监控" }, true],
    [{ "手机APP远程功能": "车窗控制|空调控制|车辆启动|充电控制" }, true],
    [{ "远程控制功能": "标配" }, true],
    [{ "手机远程控制": "●（标配）" }, true],
    [{ "远程控制": "支持（车辆监控）" }, false],
    [{ "手机App远程控制": "不支持车门控制" }, false],
    [{ "手机App远程控制": "车门控制|选装" }, true],
    [{ "手机远程控制": "●（选装）" }, true],
    [{ "销售说明": "手机APP远程控制|车门控制" }, false],
    [{ "手机App远程控制": "车辆监控|服务预约", "远程控制": "空调控制" }, true],
    [{ "手机App远程控制": "不支持", "手机APP远程功能": "车门控制" }, true]
  ].forEach(([input, expected]) => assert.equal(matches(input), expected, JSON.stringify(input)));
});

test("remote start needs its own equipment or a typed explicit startup action", () => {
  const { hooks, condition: control, config } = strictFilterContext("remote_control");
  const start = config.conditions.find((item) => item.id === "remote_start");
  hooks.state.featureFilters.remote_start = true;
  assert.equal(hooks.conditionMatches({ "远程启动": "●" }, start), true);
  assert.equal(hooks.conditionMatches({ "远程启动": "●" }, control), false);
  assert.equal(hooks.conditionMatches({ "手机App远程控制": "车门控制" }, control), true);
  assert.equal(hooks.conditionMatches({ "手机App远程控制": "车门控制" }, start), false);
  assert.equal(hooks.conditionMatches({ "手机APP远程功能": "车辆启动" }, control), true);
  assert.equal(hooks.conditionMatches({ "手机APP远程功能": "车辆启动" }, start), true);
  assert.equal(hooks.conditionMatches({ "远程启动功能": "选装" }, start), true);
  assert.equal(hooks.conditionMatches({ "远程启动": "不支持", "销售说明": "车辆启动" }, start), false);
});

test("merged phone control retains source columns and recognizes optional operations", () => {
  const { hooks, condition } = strictFilterContext("remote_control");
  const original = Object.assign(row("易车", 2026, "独立控制来源"), {
    "级别": "中型车", "手机App远程控制": "车辆监控|服务预约", "手机APP远程功能": "车门控制"
  });
  const raw = [Object.freeze(original)];
  const before = JSON.stringify(raw);
  hooks.state.publishedRawRows = raw;
  hooks.initializeRows(raw);
  assert.equal(hooks.state.rows.length, 1);
  assert.equal(hooks.state.rows[0]["手机App远程控制"], "车辆监控|服务预约");
  assert.equal(hooks.state.rows[0]["手机APP远程功能"], "车门控制");
  assert.equal(hooks.state.columns.includes("手机App远程控制"), true);
  assert.equal(hooks.state.columns.includes("手机APP远程功能"), true);
  assert.equal(hooks.conditionMatches(hooks.state.rows[0], condition), true);
  assert.equal(hooks.state.publishedRawRows, raw);
  assert.equal(JSON.stringify(raw), before);
  const optional = { "手机App远程控制 - 远程控制": "选装" };
  const normalized = hooks.normalizeRowColumns([optional])[0];
  assert.equal(normalized["手机App远程控制 - 远程控制"], "选装");
  assert.equal(hooks.conditionMatches(normalized, condition), true);
  assert.equal(hooks.conditionMatches(hooks.normalizeRowColumns([
    { "手机App远程控制 - 车门控制": "●" }
  ])[0], condition), true);
});

test("saved column preferences follow verified spelling aliases", () => {
  const { hooks } = loadAppForTest();
  hooks.initializeRows([{ ...row("仅汽车之家", 2026, "样本"), "底盘透视": "●" }]);
  const alias = "180°透明底盘";
  const canonical = "底盘透视";
  const filter = Object.freeze({ operator: "contains", value: "●" });
  const snapshot = Object.freeze({
    saleScope: "all",
    visibleColumns: Object.freeze([alias, canonical, "不存在"]),
    columnFilters: Object.freeze({ [alias]: filter }),
    sortField: alias,
    sortLevels: Object.freeze([{ field: alias, dir: "desc" }, { field: canonical, dir: "asc" }]),
  });
  const original = JSON.stringify(snapshot);
  hooks.applySnapshot(snapshot);
  assert.deepEqual(Array.from(hooks.state.visibleColumns), [canonical]);
  assert.equal(hooks.state.columnFilters[canonical], filter);
  assert.equal(hooks.state.columnFilters[alias], undefined);
  assert.equal(hooks.getFilteredRows().length, 1);
  assert.equal(hooks.state.sortField, canonical);
  assert.deepEqual(JSON.parse(JSON.stringify(hooks.state.sortLevels)), [{ field: canonical, dir: "desc" }]);
  assert.equal(JSON.stringify(snapshot), original);

  const explicitFilter = { operator: "contains", value: "○" };
  hooks.applySnapshot({ columnFilters: { [alias]: filter, [canonical]: explicitFilter } });
  assert.equal(hooks.state.columnFilters[canonical], explicitFilter);
});

test("restoring history ignores columns removed from the display inventory", () => {
  const { hooks } = loadAppForTest();
  const pkg = "奥迪全方位辅助包 高端版";
  const price = "官方指导价";
  hooks.initializeRows([
    { ...row("仅易车", 2026, "有套件"), [pkg]: "○", [price]: "28万" },
    { ...row("仅易车", 2026, "无套件"), [pkg]: "-", [price]: "20万" },
  ]);
  const saved = Object.freeze({
    saleScope: "all",
    visibleColumns: Object.freeze([pkg, price]),
    columnFilters: Object.freeze({[pkg]: {operator: "contains", value: "○"}}),
    sortField: pkg,
    sortDir: "desc",
    sortLevels: Object.freeze([{field: pkg, dir: "desc"}]),
  });
  assert.ok(!hooks.state.columns.includes(pkg));
  const original = JSON.stringify(saved);
  hooks.applySnapshot(saved);
  assert.equal(hooks.getFilteredRows().length, 2);
  assert.deepEqual(Array.from(hooks.state.visibleColumns), [price]);
  assert.deepEqual(Object.keys(hooks.state.columnFilters), []);
  assert.equal(hooks.state.sortField, price);
  assert.equal(hooks.state.sortDir, "asc");
  assert.equal(hooks.state.sortLevels.length, 0);
  assert.equal(JSON.stringify(saved), original);
  hooks.applySnapshot({ ...saved, visibleColumns: [pkg], sortLevels: [{field: price, dir: "desc"}] });
  assert.ok(hooks.state.visibleColumns.has(price));
  assert.equal(hooks.state.sortField, "");
  assert.equal(hooks.state.sortLevels[0].dir, "desc");
  hooks.applySnapshot({visibleColumns: []});
  assert.equal(hooks.state.visibleColumns.size, 0);
});

test("historical phone control switches migrate by OR without mutating snapshot input", () => {
  const { hooks } = strictFilterContext("remote_control");
  hooks.initializeRows([]);
  [
    { remote_control: false, app_remote_control: false },
    { remote_control: true, app_remote_control: false },
    { remote_control: false, app_remote_control: true },
    { remote_control: true, app_remote_control: true },
    { app_remote_control: true },
    { app_remote_control: false },
    { remote_control: false }
  ].forEach((old) => {
    const featureFilters = Object.freeze(Object.assign({ remote_start: true, bluetooth_key: false }, old));
    const snapshot = Object.freeze({ featureFilters });
    const before = JSON.stringify(snapshot);
    const expected = Boolean(old.remote_control || old.app_remote_control);
    hooks.applySnapshot(snapshot);
    assert.equal(hooks.state.featureFilters.remote_control, expected);
    assert.equal(Object.hasOwn(hooks.state.featureFilters, "app_remote_control"), false);
    assert.equal(hooks.state.featureFilters.remote_start, true);
    assert.equal(hooks.state.featureFilters.bluetooth_key, false);
    assert.notEqual(hooks.state.featureFilters, featureFilters);
    hooks.state.featureFilters.remote_control = !expected;
    assert.equal(JSON.stringify(snapshot), before);
  });
});

test("phone control has one condition, taxonomy assignment and UI item", () => {
  const { hooks, config } = strictFilterContext("remote_control");
  const { elements, hooks: ui } = loadAppForTest();
  assert.equal(config.conditions.filter((item) => item.id === "remote_control").length, 1);
  assert.equal(config.conditions.some((item) => item.id === "app_remote_control"), false);
  const assigned = config.filterTaxonomy.flatMap((major) => major.sections.flatMap((section) => section.conditionIds));
  assert.equal(assigned.filter((id) => id === "remote_control").length, 1);
  assert.equal(assigned.includes("app_remote_control"), false);
  ui.state.config = config;
  ui.initializeRows([]);
  ui.renderEverything();
  const controls = descendants(elements.get("centerConditionList"));
  assert.equal(controls.filter((item) => item.className === "center-condition-item" && item.dataset.conditionId === "remote_control").length, 1);
  assert.equal(controls.some((item) => item.dataset && item.dataset.conditionId === "app_remote_control"), false);
  assert.equal(Object.hasOwn(ui.state.featureFilters, "app_remote_control"), false);
  assert.equal(hooks.state.featureFilters.remote_control, true);
});

test("city navigation requires dedicated or typed urban driving evidence, never highway or marketing", () => {
  const { hooks, condition } = strictFilterContext("city_navigation");
  [
    [{ "车系": "摩卡PHEV", "车型名称": "Hi4 Max版 四驱长续航", "导航辅助驾驶": "高快领航" }, false],
    [{ "导航辅助驾驶": "高速NOA|高速NOP|高速领航" }, false],
    [{ "导航辅助驾驶": "高快领航|城市领航" }, true],
    [{ "导航辅助驾驶": "懂车帝:高快领航|易车:城市领航" }, true],
    [{ "导航辅助驾驶": "城区NOA" }, true],
    [{ "辅助驾驶路段": "城市路段 / 高速路段" }, false],
    [{ "辅助驾驶路段": "●高速路段 / 城市路段" }, false],
    [{ "辅助驾驶路段": "汽车之家:●城市路段 / 高速路段|易车:○城市路段" }, true],
    [{ "辅助驾驶路段 - 城市路段": "●" }, true],
    [{ "NOA城市领航": "●", "辅助驾驶路段": "易车:○城市路段 / ●高速路段" }, true],
    [{ "NOA城市领航": "●", "辅助驾驶路段 - 城市路段": "不支持" }, false],
    [{ "辅助驾驶路段": "●城市路段 / ○高速路段" }, true],
    [{ "NOA城市领航": "●", "辅助驾驶路段": "不支持高速路段" }, true],
    [{ "导航辅助驾驶": "城市领航", "辅助驾驶路段": "城市路段（选配）" }, true],
    [{ "导航辅助驾驶": "高速导航驾驶辅助 / 城市导航驾驶辅助" }, true],
    [{ "导航辅助驾驶": "城区导航驾驶辅助" }, true],
    [{ "导航辅助驾驶": "高速导航驾驶辅助" }, false],
    [{ "导航辅助驾驶": "城市导航驾驶辅助（选装）" }, true],
    [{ "辅助驾驶路段": "●城市路段 / 高速路段" }, true],
    [{ "辅助驾驶路段": "○城市路段 / 高速路段" }, true],
    [{ "辅助驾驶路段": "不支持城市路段 / 高速路段" }, false],
    [{ "辅助驾驶路段": "高速路段" }, false],
    [{ "辅助驾驶路段": "●" }, false],
    [{ "辅助驾驶路段": "城市路段（选装）" }, true],
    [{ "辅助驾驶路段": "城区路段", "NOA城市领航": "不支持" }, false],
    [{ "导航辅助驾驶": "城市地图|城市导航" }, false],
    [{ "地图导航": "城市领航", "销售说明": "NOA城市领航" }, false],
    [{ "NOA城市领航": "●" }, true],
    [{ "城市领航辅助": "支持" }, true],
    [{ "NOA城市领航": "未知" }, false],
    [{ "NOA城市领航": "选装" }, true],
    [{ "导航辅助驾驶": "城市领航（选装）" }, true],
    [{ "NOA城市领航": "不支持", "导航辅助驾驶": "城市领航" }, false],
    [{ "NOA城市领航": "未知", "导航辅助驾驶": "城市领航" }, true]
  ].forEach(([input, expected]) => assert.equal(hooks.conditionMatches(input, condition), expected, JSON.stringify(input)));
});

test("city aliases retain both explicit denials and optional status", () => {
  const { hooks, condition } = strictFilterContext("city_navigation");
  const original = Object.freeze(Object.assign(row("懂车帝", 2026, "城市否定冲突"), {
    "城市领航辅助": "不支持", "导航辅助驾驶": "高快领航|城市领航"
  }));
  const before = JSON.stringify(original);
  hooks.initializeRows([original]);
  assert.equal(hooks.state.rows[0]["城市领航辅助"], "不支持");
  assert.equal(hooks.conditionMatches(hooks.state.rows[0], condition), false);
  assert.equal(JSON.stringify(original), before);
  ["选装", "不支持", "○"].forEach((value) => {
    const normalized = hooks.normalizeRowColumns([{ "导航辅助驾驶 - 城市领航": value }])[0];
    assert.equal(hooks.conditionMatches(normalized, condition), value !== "不支持", value);
  });
  const standard = hooks.normalizeRowColumns([{ "导航辅助驾驶 - 城市领航": "●" }])[0];
  assert.equal(hooks.conditionMatches(standard, condition), true);
  const denied = hooks.normalizeRowColumns([{
    "NOA城市领航 - 城市领航": "不支持", "导航辅助驾驶": "城市领航"
  }])[0];
  assert.equal(hooks.conditionMatches(denied, condition), false, "dedicated one-hot denial cannot be rescued by generic navigation");
});

test("SKU display merging preserves typed negative evidence without changing raw identities", () => {
  const { hooks, condition, config } = strictFilterContext("city_navigation");
  const inputs = [
    Object.assign(row("汽车之家", 2026, "同一车型"), { "车款ID": "887766", "NOA城市领航": "●", "远程控制": "支持" }),
    Object.assign(row("懂车帝", 2026, "同一车型"), { "车款ID": "887766", "NOA城市领航": "不支持", "远程控制": "选装", "手机APP远程功能": "空调控制" })
  ];
  const before = JSON.stringify(inputs);
  hooks.initializeRows(inputs);
  assert.equal(hooks.state.rows.length, 1, "the same SKU still merges once");
  assert.equal(hooks.state.rows[0]["车款ID"], "887766");
  assert.equal(hooks.conditionMatches(hooks.state.rows[0], condition), false);
  hooks.state.featureFilters.remote_control = true;
  const control = config.conditions.find((item) => item.id === "remote_control");
  assert.equal(hooks.conditionMatches(hooks.state.rows[0], control), true, "independent standard operation survives the optional source");
  delete hooks.state.rows[0]["手机APP远程功能"];
  assert.equal(hooks.conditionMatches(hooks.state.rows[0], control), true, "both providers report availability");
  assert.equal(JSON.stringify(inputs), before);
});

test("sentry mode requires dedicated affirmative evidence instead of camera or recorder fields", () => {
  const { hooks, condition } = strictFilterContext("sentry_mode");
  const matches = (row) => hooks.conditionMatches(row, condition);
  assert.equal(matches({ "摄像头": "哨兵模式" }), false);
  assert.equal(matches({ "行车记录仪": "支持千里眼" }), false);
  assert.equal(matches({ "哨兵模式": "●" }), true);
  assert.equal(matches({ "哨兵模式/千里眼": "标配" }), true);
  assert.equal(matches({ "千里眼": "是" }), true);
  assert.equal(matches({ "哨兵(千里眼)模式": "支持" }), true);
  assert.equal(matches({ "哨兵（千里眼）模式": "懂车帝:支持|易车:待查" }), true,
    "未知来源段不能抹掉另一来源的明确肯定");
  assert.equal(matches({ "哨兵模式": "待查" }), false);
  assert.equal(matches({ "哨兵模式": "○" }), true);
  assert.equal(matches({ "哨兵模式": "选装" }), true);
  assert.equal(matches({ "哨兵模式": "无" }), false);
});

test("tire pressure display accepts options but rejects alarms, generic dots and packages", () => {
  const { hooks, condition } = strictFilterContext("tire_pressure_display");
  const matches = (row) => hooks.conditionMatches(row, condition);
  assert.equal(matches({ "胎压监测系统": "●" }), false, "笼统的监测●不能证明胎压显示");
  assert.equal(matches({ "胎压监测系统": "胎压报警" }), false);
  assert.equal(matches({ "胎压报警": "●" }), false);
  assert.equal(matches({ "胎压监测功能": "支持胎压监测" }), false);
  assert.equal(matches({ "胎压显示": "选装" }), true);
  assert.equal(matches({ "胎压显示": "选配" }), true);
  assert.equal(matches({ "胎压显示": "○" }), true);
  assert.equal(matches({ "精品礼包": "胎压显示+脚垫" }), false, "礼包复合字段不能证明单项已配备");
});

test("tire pressure display accepts explicit generic values and rejects source conflicts", () => {
  const { hooks, condition } = strictFilterContext("tire_pressure_display");
  const matches = (row) => hooks.conditionMatches(row, condition);
  assert.equal(matches({ "胎压监测系统": "胎压显示" }), true);
  assert.equal(matches({ "胎压监测功能": "懂车帝:胎压显示|易车:未知" }), true);
  assert.equal(matches({ "胎压显示": "●" }), true);
  assert.equal(matches({ "胎压显示功能": "标配" }), true);
  assert.equal(matches({ "胎压监测系统": "懂车帝:胎压显示|易车:不支持" }), false);
  assert.equal(matches({ "胎压显示": "懂车帝:●|易车:选装" }), true);
});

test("phone-key negative evidence survives initializeRows and stays isolated by technology", () => {
  const { hooks, condition } = strictFilterContext("bluetooth_key");
  [
    [{ "手机蓝牙钥匙": "不支持", "遥控钥匙类型": "手机蓝牙钥匙" }, false],
    [{ "UWB钥匙": "选装", "遥控钥匙类型": "UWB数字钥匙" }, true],
    [{ "手机蓝牙钥匙": "不支持", "UWB钥匙": "●" }, true],
    [{ "UWB钥匙": "不支持", "手机蓝牙钥匙": "●" }, true],
    [{ "手机蓝牙钥匙": "不支持", "UWB钥匙": "不支持", "遥控钥匙类型": "手机蓝牙钥匙|UWB数字钥匙" }, false],
    [{ "蓝牙/数字钥匙": "NFC钥匙|数字钥匙" }, false],
    [{ "蓝牙": "●" }, false]
  ].forEach(([fields, expected]) => {
    const source = Object.freeze(Object.assign(row("懂车帝", 2026, "钥匙管线反例"), fields));
    const before = JSON.stringify(source);
    hooks.initializeRows([source]);
    assert.equal(hooks.state.rows.length, 1);
    assert.equal(hooks.conditionMatches(hooks.state.rows[0], condition), expected, JSON.stringify(fields));
    ["手机蓝牙钥匙", "UWB钥匙"].forEach((field) => {
      if (Object.hasOwn(fields, field)) assert.equal(hooks.state.rows[0][field], fields[field], "dedicated evidence must survive preparation");
    });
    assert.equal(JSON.stringify(source), before);
  });
});

test("typed App startup actions survive initializeRows without admitting unrelated phone operations", () => {
  const { hooks, condition, config } = strictFilterContext("remote_start");
  const control = config.conditions.find((item) => item.id === "remote_control");
  [
    [{ "手机APP远程功能": "车辆启动" }, true],
    [{ "手机App远程控制": "发动机启动" }, true],
    [{ "手机App远程控制": "远程启动|车况查询" }, true],
    [{ "手机App远程控制": "远程控制" }, false],
    [{ "手机App远程控制": "●" }, false],
    [{ "手机APP远程功能": "支持" }, false],
    [{ "手机App远程控制": "车门控制" }, false],
    [{ "手机App远程控制": "车辆监控|服务预约" }, false],
    [{ "手机App远程控制": "车辆启动|选装" }, true],
    [{ "远程启动功能": "不支持", "手机APP远程功能": "车辆启动" }, false],
    [{ "远程启动": "选装", "手机App远程控制": "发动机启动" }, true],
    [{ "销售说明": "车辆启动" }, false],
    [{ "手机App远程控制 - 车辆启动": "●" }, true],
    [{ "手机App远程控制 - 车辆启动": "选装" }, true]
  ].forEach(([fields, expected]) => {
    const source = Object.freeze(Object.assign(rowWithoutStartup("懂车帝", 2026, "启动管线反例"), fields));
    const before = JSON.stringify(source);
    hooks.initializeRows([source]);
    hooks.state.featureFilters.remote_control = true;
    assert.equal(hooks.conditionMatches(hooks.state.rows[0], condition), expected, JSON.stringify(fields));
    if (fields["手机App远程控制"] === "发动机启动") {
      assert.equal(hooks.conditionMatches(hooks.state.rows[0], control), true, "an explicit App startup is also an actual phone operation");
    }
    assert.equal(JSON.stringify(source), before);
  });
});

test("phone key accepts either Bluetooth or UWB and requires technology evidence", () => {
  const { hooks, condition } = strictFilterContext("bluetooth_key");
  const matches = (row) => hooks.conditionMatches(row, condition);
  assert.equal(matches({ "蓝牙/数字钥匙": "手机蓝牙钥匙|NFC钥匙" }), true);
  assert.equal(matches({ "遥控钥匙类型": "懂车帝:UWB数字钥匙" }), true);
  assert.equal(matches({ "UWB钥匙": "选装", "手机蓝牙钥匙": "●" }), true);
  assert.equal(matches({ "UWB钥匙": "不支持", "蓝牙/数字钥匙": "UWB数字钥匙" }), false);
  assert.equal(matches({ "蓝牙/数字钥匙": "NFC钥匙|数字钥匙" }), false);
  assert.equal(matches({ "蓝牙/数字钥匙": "支持" }), false);
  assert.equal(matches({ "销售说明": "UWB数字钥匙" }), false);
  assert.equal(matches({ "蓝牙": "●" }), false);
  assert.equal(matches({ "遥控钥匙类型": "遥控钥匙 / 蓝牙钥匙" }), true);
  assert.equal(matches({ "遥控钥匙类型": "○ 暂无价格|手机蓝牙钥匙" }), true);
  assert.equal(matches({ "遥控钥匙类型": "懂车帝:○ 暂无价格|手机蓝牙钥匙|易车:UWB数字钥匙" }), true);
  assert.equal(matches({ "蓝牙/数字钥匙": "○|手机蓝牙钥匙|●|UWB数字钥匙" }), true);
  assert.equal(matches({ "蓝牙/数字钥匙": "汽车之家:遥控钥匙 / 蓝牙钥匙|懂车帝:●|○ 599元" }), true);

  hooks.initializeRows([Object.assign(row("易车", 2026, "UWB 钥匙"), {
    "级别": "中型车", "UWB钥匙": "●"
  })]);
  assert.equal(matches(hooks.state.rows[0]), true);
});

test("BEV heat pump filtering requires dedicated affirmative evidence", () => {
  const { hooks, condition } = strictFilterContext("bev_heat_pump");
  const matches = (row) => hooks.conditionMatches(row, condition);
  assert.equal(matches({ "能源类型": "纯电动", "热泵空调": "●" }), true);
  assert.equal(matches({ "能源类型": "懂车帝:纯电动", "热泵管理系统": "支持" }), true);
  assert.equal(matches({ "能源类型": "纯电动", "CO2热泵空调包": "标配" }), true);
  assert.equal(matches({ "能源类型": "纯电动", "热泵空调": "无" }), false);
  assert.equal(matches({ "能源类型": "纯电动", "热泵空调": "○" }), true);
  assert.equal(matches({ "能源类型": "纯电动", "热泵空调": "待查" }), false);
  assert.equal(matches({ "能源类型": "纯电动" }), false);
  assert.equal(matches({ "能源类型": "纯电动", "220V后备箱电源+热泵空调礼包": "支持" }), false,
    "复合礼包字段不能单独证明热泵空调");
  assert.equal(matches({ "能源类型": "纯电动", "热泵空调": "懂车帝:标配|易车:选装" }), true);
});

test("known non-BEV energy types are exempt without heat pump evidence", () => {
  const { hooks, condition } = strictFilterContext("bev_heat_pump");
  const matches = (energy) => hooks.conditionMatches({ "能源类型": energy }, condition);
  ["插电式混合动力", "增程式", "增程式纯电动", "油电混合", "汽油", "柴油", "48V轻混", "氢燃料"]
    .forEach((energy) => assert.equal(matches(energy), true, energy + " 不应被热泵条件误限"));
  assert.equal(matches("懂车帝:增程式纯电动"), true, "增程式纯电动是增程，不能读成 BEV");
});

test("mixed BEV energy cannot bypass heat pump while unknown energy needs explicit evidence", () => {
  const { hooks, condition } = strictFilterContext("bev_heat_pump");
  const matches = (energy, heat) => hooks.conditionMatches(
    Object.assign({ "能源类型": energy }, heat ? { "热泵空调": heat } : {}), condition);
  assert.equal(matches("纯电动|插电式混合动力"), false);
  assert.equal(matches("纯电动/插电式混合动力"), false);
  assert.equal(matches("纯电动|插电式混合动力", "●"), true);
  assert.equal(matches("增程式纯电动|纯电动"), false, "混合来源含 BEV 不能借增程绕过");
  assert.equal(matches("未知"), false);
  assert.equal(matches("待查"), false);
  assert.equal(matches("未知", "●"), true);
  assert.equal(matches("", "●"), true, "缺失能源类型时只接受明确热泵肯定");
  assert.equal(matches(""), false);
});

test("strict filters reject source-positive/source-negative conflicts while retaining unknown plus positive", () => {
  const sentry = strictFilterContext("sentry_mode");
  assert.equal(sentry.hooks.conditionMatches({ "哨兵模式": "懂车帝:支持|易车:待查" }, sentry.condition), true);
  assert.equal(sentry.hooks.conditionMatches({ "哨兵模式": "懂车帝:未知|易车:●" }, sentry.condition), true);
  assert.equal(sentry.hooks.conditionMatches({ "哨兵模式": "懂车帝:支持|易车:无" }, sentry.condition), false);
  assert.equal(sentry.hooks.conditionMatches({ "哨兵模式": "懂车帝:○|易车:待查" }, sentry.condition), true);
  const tire = strictFilterContext("tire_pressure_display");
  assert.equal(tire.hooks.conditionMatches({ "胎压监测系统": "懂车帝:胎压显示|易车:未知" }, tire.condition), true);
  assert.equal(tire.hooks.conditionMatches({ "胎压监测系统": "懂车帝:胎压显示|易车:不支持" }, tire.condition), false);
  assert.equal(tire.hooks.conditionMatches({ "胎压监测系统": "懂车帝:胎压显示|易车:选装" }, tire.condition), true);
  const heat = strictFilterContext("bev_heat_pump");
  assert.equal(heat.hooks.conditionMatches({ "能源类型": "纯电动", "热泵空调": "懂车帝:标配|易车:待查" }, heat.condition), true);
  assert.equal(heat.hooks.conditionMatches({ "能源类型": "纯电动", "热泵空调": "懂车帝:标配|易车:○" }, heat.condition), true);
});

test("three strict filters default on, remain independently disableable, and keep both configs and taxonomy aligned", () => {
  const app = loadAppForTest();
  const hooks = app.hooks;
  const configPath = path.join(__dirname, "..", "config", "filter_conditions.json");
  const docsPath = path.join(__dirname, "..", "docs", "filter_conditions.json");
  const configText = fs.readFileSync(configPath, "utf8");
  assert.equal(configText, fs.readFileSync(docsPath, "utf8"), "两份筛选配置必须逐字相同");
  const config = JSON.parse(configText);
  const ids = ["sentry_mode", "tire_pressure_display", "bev_heat_pump"];
  ids.forEach((id) => {
    const condition = config.conditions.find((item) => item.id === id);
    assert.ok(condition, "缺少新条件：" + id);
    assert.equal(condition.type, "feature");
    assert.equal(condition.defaultEnabled, true);
    hooks.state.config = config;
    hooks.state.featureFilters[id] = true;
    assert.equal(hooks.conditionMatches({}, condition), false, id + " 开启时无证据应拒绝");
    hooks.state.featureFilters[id] = false;
    assert.equal(hooks.conditionMatches({}, condition), true, id + " 关闭后应放行");
  });
  const assist = config.filterTaxonomy.find((category) => category.id === "assist");
  const safety = assist.sections.find((section) => section.id === "safety");
  assert.equal(safety.label, "安全与制动辅助");
  assert.deepEqual(safety.conditionIds, ["sentry_mode", "tire_pressure_display"]);
  assert.deepEqual(assist.sections.find((section) => section.id === "navigation").conditionIds, ["city_navigation"]);
  const climate = config.filterTaxonomy.find((category) => category.id === "interior")
    .sections.find((section) => section.id === "climate");
  assert.equal(climate.label, "空调与空气");
  assert.deepEqual(climate.conditionIds, ["bev_heat_pump"]);
  assert.ok(config.conditions.some((condition) => condition.id === "auto_headlight" && condition.label === "自动头灯"),
    "旧条件与标题必须保留");
  hooks.state.config = config;
  hooks.initializeRows([Object.assign(row("易车", 2026, "默认三项"), { "级别": "中型车" })]);
  ids.forEach((id) => assert.equal(hooks.state.featureFilters[id], true, "加载配置后应默认勾选：" + id));
  hooks.state.rangeFilters = {};
  hooks.state.featureFilters = { sentry_mode: true, tire_pressure_display: true, bev_heat_pump: true };
  assert.equal(hooks.getFilteredRows().length, 0, "默认三项应共同参与共享结果路径");
  hooks.state.featureFilters = {};
  assert.equal(hooks.getFilteredRows().length, 1, "三项全部关闭后同一车型应放行");
});

test("strict equipment evidence rejects negative compounds before feature words", () => {
  const sentry = strictFilterContext("sentry_mode");
  assert.equal(sentry.hooks.conditionMatches({ "哨兵模式": "不具备哨兵模式" }, sentry.condition), false);
  const tire = strictFilterContext("tire_pressure_display");
  assert.equal(tire.hooks.conditionMatches({ "胎压监测功能": "不带胎压显示" }, tire.condition), false);
  const heat = strictFilterContext("bev_heat_pump");
  assert.equal(heat.hooks.conditionMatches({ "能源类型": "纯电动", "热泵空调": "未标配" }, heat.condition), false);
});

test("legacy desktop groups include each strict condition exactly once in its real group", () => {
  const { hooks } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "config", "filter_conditions.json"), "utf8"));
  hooks.state.config = config;
  const groups = hooks.desktopConditionGroups();
  assert.deepEqual(groups.map((group) => group.id), ["performance", "smart", "comfort"]);
  const expected = {
    sentry_mode: ["smart"],
    tire_pressure_display: ["smart"],
    bev_heat_pump: ["comfort"]
  };
  Object.keys(expected).forEach((id) => {
    const owners = groups.filter((group) => group.conditionIds.includes(id)).map((group) => group.id);
    assert.deepEqual(owners, expected[id], id + " 必须且只能出现在实际 legacy desktop 分组一次");
  });
  assert.equal(new Set(groups.flatMap((group) => group.conditionIds)).size,
    groups.reduce((total, group) => total + group.conditionIds.length, 0),
    "legacy desktop 分组内不得重复分配条件");
});
test("common observed property headers use exact existing three-level taxonomy paths", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "config", "filter_conditions.json"), "utf8"));
  const paths = {
    "厂商": "basic/identity",
    "经销商参考价": "basic/budget",
    "整车质保": "basic/ownership",
    "整车保修期限": "basic/ownership",
    "最大功率(kW)": "power/energy",
    "最大扭矩(N·m)": "power/energy",
    "最大净功率(kW)": "power/energy",
    "供油方式": "power/energy",
    "配气机构": "power/energy",
    "缸盖材料": "power/energy",
    "缸体材料": "power/energy",
    "助力类型": "chassis/running",
    "驻车制动类型": "chassis/running"
  };
  Object.entries(paths).forEach(([column, expected]) => {
    assert.equal(hooks.columnPath(column).id, expected, column);
  });
});

test("property taxonomy does not classify raw values or merge dealer and manufacturer facts", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "config", "filter_conditions.json"), "utf8"));
  ["350", "铝合金", "电子液压助力", "三年或10万公里"].forEach((value) => {
    assert.ok(hooks.columnPath(value).id.startsWith("unclassified/"), value);
  });
  // Synthetic values exercise field separation; these are not source observations.
  const original = { "品牌": "合成品牌", "厂商": "合成厂商", "官方指导价": "35.80万", "经销商参考价": "33.8万" };
  const normalized = hooks.normalizeRowColumns([original])[0];
  Object.entries(original).forEach(([column, value]) => assert.equal(normalized[column], value));
});

test("earlier broad category patterns never outrank a later exact declared column", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = {
    conditions: [],
    filterTaxonomy: [
      { id: "outer", label: "外层", sections: [{ id: "body", label: "车身", columnPatterns: ["^车窗|^车门"] }] },
      { id: "inner", label: "内层", sections: [{ id: "glazing", label: "玻璃", columns: ["车窗防夹手功能"] }] }
    ]
  };
  assert.equal(hooks.columnPath("车窗防夹手功能").id, "inner/glazing");
  assert.equal(hooks.columnPath("车窗装饰条").id, "outer/body", "未声明项仍走原正则");
  assert.equal(hooks.columnPath("车门开启方式").id, "outer/body");
});
test("later exact condition fields outrank broad patterns while exact ties keep configured order", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = {
    conditions: [
      { id: "remote_start", type: "feature", field: "远程启动", fields: ["远程启动", "发动机远程启动"] },
      { id: "msrp", type: "range", field: "官方指导价" }
    ],
    filterTaxonomy: [
      { id: "power", label: "动力", sections: [{ id: "energy", label: "动力与能源", columnPatterns: ["^发动机|远程"] }] },
      { id: "external", label: "外部", sections: [{ id: "remote", label: "远程与钥匙", conditionIds: ["remote_start"], columnPatterns: ["钥匙"] }] },
      { id: "basic", label: "基本信息", sections: [{ id: "budget", label: "价格", conditionIds: ["msrp"] }] }
    ]
  };
  assert.equal(hooks.columnPath("发动机远程启动").id, "external/remote", "条件 fields 精确命中优先于前面类别正则");
  assert.equal(hooks.columnPath("远程启动").id, "external/remote", "条件 field 精确命中同样优先");
  assert.equal(hooks.columnPath("官方指导价").id, "basic/budget", "较后 section 的条件 field 生效");
  assert.equal(hooks.columnPath("发动机型号").id, "power/energy", "无精确声明时仍按原正则顺序");
  assert.equal(hooks.columnPath("远程钥匙").id, "power/energy", "正则阶段仍按原顺序先到先得");
  const tie = loadAppForTest();
  tie.hooks.state.config = {
    conditions: [],
    filterTaxonomy: [
      { id: "first", label: "先", sections: [{ id: "one", label: "先声明", columns: ["远程启动"] }] },
      { id: "second", label: "后", sections: [{ id: "two", label: "后声明", columns: ["远程启动"] }] }
    ]
  };
  assert.equal(tie.hooks.columnPath("远程启动").id, "first/one", "同级精确命中仍保留配置原顺序");
});
test("the 36 observed property headers resolve through exact declared sections and both config mirrors stay byte-identical", () => {
  const configBytes = fs.readFileSync(path.join(__dirname, "..", "config", "filter_conditions.json"));
  const docsBytes = fs.readFileSync(path.join(__dirname, "..", "docs", "filter_conditions.json"));
  assert.ok(configBytes.equals(docsBytes), "两份配置镜像必须字节一致");
  const config = JSON.parse(configBytes.toString("utf8"));
  const { hooks } = loadAppForTest();
  hooks.state.config = config;
  const expected = {
    "数据来源": "basic/source",
    "车体结构": "external/body",
    "车身结构": "external/body",
    "车门开启方式": "external/body",
    "前制动器类型": "chassis/running",
    "后制动器类型": "chassis/running",
    "驱动形式": "chassis/running",
    "转向类型": "chassis/running",
    "变速箱类型": "chassis/running",
    "挡位数": "chassis/running",
    "ABS防抱死": "assist/safety",
    "驾驶辅助影像": "assist/navigation",
    "巡航系统": "assist/navigation",
    "近光灯": "lighting/headlights",
    "远光灯": "lighting/headlights",
    "日间行车灯": "lighting/headlights",
    "大灯延时关闭": "lighting/headlights",
    "扬声器数量": "hardware/cockpit",
    "车内化妆镜": "interior/convenience",
    "后排杯架": "interior/convenience",
    "无钥匙启动": "external/remote",
    "车内中控锁": "external/remote",
    "车窗防夹手功能": "glass/glazing",
    "内后视镜功能": "glass/mirrors",
    "车内PM2.5过滤装置": "interior/climate",
    "排量(L)": "power/energy",
    "排量(mL)": "power/energy",
    "气缸排列形式": "power/energy",
    "最大马力(Ps)": "power/energy",
    "气缸数": "power/energy",
    "环保标准": "power/energy",
    "燃油标号": "power/energy",
    "发动机型号": "power/energy",
    "进气形式": "power/energy",
    "最大功率转速(rpm)": "power/energy",
    "最大扭矩转速(rpm)": "power/energy"
  };
  assert.equal(Object.keys(expected).length, 36, "36 个真实属性");
  const declared = new Map();
  config.filterTaxonomy.forEach((category) => (category.sections || []).forEach((section) => {
    (section.columns || []).forEach((column) => declared.set(column, category.id + "/" + section.id));
  }));
  Object.keys(expected).forEach((column) => {
    assert.equal(declared.get(column), expected[column], "必须在 section.columns 精确声明：" + column);
  });
  Object.entries(expected).forEach(([column, target]) => {
    assert.equal(hooks.columnPath(column).id, expected[column], column);
    assert.equal(hooks.columnPath(column).major, config.filterTaxonomy.find((category) => category.id === target.split("/")[0]).label, column);
  });
  assert.equal(config.filterTaxonomy.length, 10, "不新增类别");
  config.filterTaxonomy.forEach((category) => assert.ok((category.sections || []).length > 0, category.id));
});
test("declared property names never promote observed values and keep row facts intact", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "config", "filter_conditions.json"), "utf8"));
  ["非承载式", "承载式", "碟式", "通风盘式", "涡轮增压", "2.0", "国VI", "92号", "支持", "●", "8", "L", "6喇叭", "自动防眩目", "1997"]
    .forEach((value) => assert.equal(hooks.columnPath(value).major, "未分类/待确认", value));
  assert.match(hooks.columnPath("2.0").minor, /疑似属性值/, "数字取值仍标疑似");
  assert.match(hooks.columnPath("支持").minor, /疑似属性值/);
  assert.equal(hooks.columnPath("车窗防夹手功能").id, "glass/glazing");
  assert.equal(hooks.columnPath("车窗装饰条").id, "external/body", "只声明精确名，不靠新正则扩散");
  const energy = hooks.state.config.filterTaxonomy.find((category) => category.id === "power")
    .sections.find((section) => section.id === "energy");
  assert.equal(energy.columns.filter((column) => column === "排量(L)").length, 1, "排量(L) 独立声明一次");
  assert.equal(energy.columns.filter((column) => column === "排量(mL)").length, 1, "排量(mL) 独立声明一次");
  assert.equal(energy.columns.includes("排量"), false, "单位不合并");
  assert.equal(JSON.stringify(hooks.state.config.conditions).includes("无钥匙启动"), false, "无钥匙启动不是远程启动");
  const remoteStart = hooks.state.config.conditions.find((condition) => condition.id === "remote_start");
  assert.deepEqual(remoteStart.fields, ["远程启动", "远程启动功能", "发动机远程启动"], "核心条件不改");
  assert.equal(hooks.state.config.hiddenByDefault.includes("ABS防抱死"), true, "隐藏默认值不改");
  assert.equal(hooks.state.config.defaultVisibleColumns.includes("无钥匙启动"), false, "默认展示列不改");
  const original = { "排量(L)": "2.0", "排量(mL)": "1997", "官方指导价": "35.80万", "环保标准": "国VI",
    "燃油标号": "92号", "进气形式": "涡轮增压", "无钥匙启动": "标配", "车窗防夹手功能": "标配" };
  const normalized = hooks.normalizeRowColumns([Object.assign({}, original)])[0];
  Object.entries(original).forEach(([column, value]) => assert.equal(normalized[column], value, column));
});


test("native HTML colSpan zero clamping cannot add phantom columns to the three-level header", () => {
  const descriptor = Object.getOwnPropertyDescriptor(FakeElement.prototype, "colSpan");
  const spans = new WeakMap();
  // Native production th.colSpan clamps the old assignment 0 to 1; the old fake did not.
  Object.defineProperty(FakeElement.prototype, "colSpan", {
    configurable: true,
    get() { return spans.has(this) ? spans.get(this) : 1; },
    set(value) { spans.set(this, Math.max(1, Number(value) || 1)); }
  });
  try {
    const fixtures = [
      { columns: ["厂商", "车型名称", "车窗防夹手功能"], major: [["基本信息", 2], ["玻璃/后视镜", 1]] },
      { columns: ["厂商", "车型名称", "车内化妆镜", "后排杯架"], major: [["基本信息", 2], ["内饰与舒适", 2]] },
      { columns: [], major: [] }
    ];
    fixtures.forEach(({columns, major}) => {
      const app = loadAppForTest();
      app.hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "config", "filter_conditions.json"), "utf8"));
      app.hooks.state.columns = columns;
      app.hooks.state.visibleColumns = new Set(columns);
      app.hooks.renderTableHead();
      const rows = app.elements.get("tableHead").children;
      assert.equal(rows.length, 4);
      assert.deepEqual(rows[0].children.map(cell => [cell.textContent, cell.colSpan]), major);
      for (const index of [0, 1]) {
        assert.equal(rows[index].children.reduce((sum, cell) => sum + cell.colSpan, 0), columns.length,
          "every grouping row must cover exactly the real leaf-column count");
      }
      assert.equal(rows[2].children.length, columns.length);
      assert.equal(rows[3].children.length, columns.length);
    });
  } finally {
    if (descriptor) Object.defineProperty(FakeElement.prototype, "colSpan", descriptor);
    else delete FakeElement.prototype.colSpan;
  }
});

test("only exact labelled list prices and same-cycle electric mileage can corroborate filters",()=>{
  const {hooks:h}=catalogueApp();
  assert.equal(h.publishedGuidePrice("厂商建议零售价格(人民币)","349,800"),"34.98");
  assert.equal(h.publishedGuidePrice("建议零售价","¥109,800"),"10.98");
  assert.equal(h.publishedGuidePrice("官方指导价","10.98万元"),"10.98");
  for(const label of ["限时指导价(元)","经销商参考价","价格","优惠后官方指导价"]) {
    assert.equal(h.publishedGuidePrice(label,"109800元"),"");
  }
  for(const raw of ["10.98万起","¥10.98万","10.98万—12.98万","109800"]) {
    assert.equal(h.publishedGuidePrice("官方指导价",raw),"");
  }
  assert.equal(h.officialCycleRange("CLTC综合工况纯电续驶里程(km)","210","erev"),"CLTC:210");
  assert.equal(h.officialCycleRange("WLTC纯电续航(km)","180km","phev"),"WLTC:180");
  assert.equal(h.officialCycleRange("CLTC综合工况续航里程(km)","1280","erev"),"");
  assert.equal(h.officialCycleRange("CLTC综合工况续航里程(km)","500","bev"),"CLTC:500");
  assert.equal(h.officialCycleRange("CLTC纯电续航里程(km)","230/245","bev"),"");
  assert.equal(h.officialCycleRange("续航里程(km)","680","bev"),"");
});

test("the rear exclusion verifies only explicit independent structures from distinct suppliers",()=>{
  const {hooks:h}=catalogueApp();
  for (const [claim,ok] of [["易车:双叉臂式独立悬架",true],["易车:整体桥式非独立悬架",false],
      ["易车:纵臂扭转梁式非独立悬挂",false],["懂车帝:双叉臂式独立悬架",false]]) {
    h.initializeRows([{...row("懂车帝+易车",2026,"后悬测试"),后悬挂形式:"懂车帝:多连杆式独立悬架|"+claim}]);
    const note=h.fieldNotes(h.state.rows[0]).get("后悬挂形式");
    assert.equal(note?.filterAgreement?.id==="exclude_rear_torsion_beam",ok,claim);
    if (ok) {
      assert.ok(h.flagged(note));
      assert.equal(note.facts.length,2);
    }
  }
});

test("identified non-independent rear structures agree only on the torsion beam filter",()=>{
  const {hooks:h}=catalogueApp(),field="后悬挂形式";
  const solid="懂车帝:整体桥式非独立悬架",links="易车:多连杆式非独立悬挂";
  const noteFor=terms=>{
    h.initializeRows([{...row("懂车帝+易车+汽车之家",2026,"后桥样本"),[field]:terms.join("|")}]);
    return h.fieldNotes(h.state.rows[0]).get(field);
  };
  for (const pair of [[solid,links],[links,solid],["懂车帝:四连杆螺旋弹簧非独立悬架",links]]) {
    const note=noteFor(pair);
    assert.equal(note.filterAgreement?.id,"exclude_rear_torsion_beam");
    assert.match(note.filterAgreement.explanation,/非独立.*具体结构仍待核/);
    assert.ok(h.flagged(note));
    assert.equal(note.resolution,undefined);
    assert.deepEqual([...note.facts].map(f=>f.source+":"+f.text).sort(),[...pair].sort());
  }
  for (const terms of [[solid,"懂车帝:多连杆非独立悬架"],[solid,"易车:非独立悬架"],
      [solid,"易车:五连杆式独立悬架"],[solid,"易车:钢板弹簧非独立悬架"],
      [links,"懂车帝:拖曳臂式非独立悬架"],[solid,links,"汽车之家:扭力梁式非独立悬架"],
      [solid,links,"汽车之家:纵臂扭转梁式非独立悬挂"]]) {
    assert.equal(noteFor(terms)?.filterAgreement,undefined,terms.join("|"));
  }
});

test("drive type keeps motor count and layout, without collapsing a conflicting driven axle",()=>{
  const {hooks:h}=catalogueApp();
  const make=(origin,drive)=>({...row(origin,2026,"示例四驱"),驱动方式:drive,能源类型:"插电式混合动力"});
  for (const [term,ok] of [["三电机四驱",true],["后置后驱",false]]) {
    h.initializeRows([make("汽车之家+懂车帝","汽车之家:前置四驱|懂车帝:"+term)]);
    const note=h.fieldNotes(h.state.rows[0]).get("驱动方式");
    assert.equal(!!note.driveScope,ok);
    assert.ok(note.facts.some(f=>f.text===term));
    assert.ok(note.facts.some(f=>f.text==="前置四驱"));
    if (!ok) assert.ok(h.flagged(note));
  }
});

test("a stale sibling annotation is repaired only with three exact and independent native records",()=>{
  const {hooks:h}=catalogueApp();
  const body={"长(mm)":"4600","宽(mm)":"1800","高(mm)":"1520","轴距(mm)":"2660","整备质量(kg)":"1630"};
  const make=(provider,id,name,date,group)=>({...rowWithoutStartup("仅"+provider,2026,name),
    ["车款ID_"+provider]:id,能源类型:"纯电动",上市时间:date,跨源归并ID:group,...body,
    ...(provider==="易车" ? {易车车型链接:"https://car.yiche.com/series/m"+id+"/peizhi/"} : {})});
  const original=make("易车","123","2026款 卓越型","2026.03","visible-f-v1:old");
  const other=make("汽车之家","422","2026款 运动型","2026-08-18","visible-f-v1:old");
  const correct=make("易车","124","运动型","2026.08","");
  const archive=[original,other,correct].map(r=>{
    const source=r.数据来源.slice(1);
    return {source,id:r["车款ID_"+source],seriesId:"12",name:r.车型名称,price:"20",series:r.车系,year:r.年款,
      values:body,sha256:"a".repeat(64)};
  });
  const run=(records,input)=>{
    h.state.conditionFeed={version:1,observedOn:"2026-10-02",records};
    h.initializeRows(input);
    const row=h.state.rows.find(r=>r["车款ID_汽车之家"]==="422");
    return row["车款ID_易车"];
  };
  const inputs=[original,other,correct].map(Object.freeze);
  assert.equal(run(archive,inputs),"124");
  assert.equal(run([...archive].reverse(),[...inputs].reverse()),"124");
  assert.equal(run(archive.slice(0,2),inputs),"123");
  assert.equal(run(archive,[original,other,{...correct,上市时间:"2026.09"}]),"123");
  assert.equal(run(archive,[original,other,{...correct,"长(mm)":"4680"}]),"123");
  assert.equal(other.跨源归并ID,"visible-f-v1:old");
  const echo={...other,数据来源:"汽车之家+易车",车款ID:"422",车款ID_汽车之家:"",跨源归并ID:""};
  assert.equal(run(archive,[...inputs,echo]),"124");
  assert.equal(h.state.rows.length,2);
  assert.equal(run(archive,[...inputs,{...echo,官方指导价:"21万"}]),"124");
  assert.equal(h.state.rows.length,3);
});

test("dated native filter readings corroborate separate listings without merging their source IDs",()=>{
  const {hooks:h}=catalogueApp();
  const dim={"长(mm)":"4610","宽(mm)":"1810","高(mm)":"1560","轴距(mm)":"2720"};
  const spec={上市时间:"2026-03",能源类型:"纯电动",驱动方式:"后置后驱","整备质量(kg)":"1750","座位数(个)":"5"};
  const donor={...rowWithoutStartup("仅汽车之家",2026,"测试车系 2026款 560 Pro"),...dim,...spec,车款ID_汽车之家:"12321"};
  const peer={...row("仅懂车帝",2026,"2026款 560Pro"),...dim,...spec,车款ID_懂车帝:"32123",自动大灯:"●"};
  const record={source:"汽车之家",id:"12321",seriesId:"202",series:"测试车系",year:"2026",price:"20",name:"560 Pro",
    sha256:"a".repeat(64),values:{...dim,手机App远程控制:"○车辆启动|●空调控制",自动大灯:"●"}};
  function run(cars,refs=[record]){
    h.state.conditionFeed={version:1,observedOn:"2026-10-04",records:refs};
    h.initializeRows(cars);
    const hit=h.state.rows.find(r=>r.车款ID_懂车帝==="32123");
    assert.ok(hit);
    return id=>h.capabilityVerdict(hit,id);
  }
  for (const order of [[donor,peer],[peer,donor]]) {
    const verdict=run(order);
    assert.equal(h.state.rows.length,2);
    assert.equal(verdict("auto_headlight").status,"多源一致");
    const check=verdict("remote_start");
    assert.equal(check.status,"多源一致");
    assert.equal(check.sources.size,2);
    const fact=check.facts.find(f=>f.source==="汽车之家");
    assert.equal(fact.text,"○车辆启动|●空调控制");
    assert.equal(fact.proof.day,"2026-10-04");
    assert.equal(fact.proof.id,"12321");
    assert.match(fact.proof.url,/\/12321\.html$/);
    assert.ok(!h.state.rows.find(r=>r.车款ID_懂车帝==="32123").车款ID_汽车之家);
  }
  const absent=[{...record,values:{...dim,远程启动:"不支持"}}];
  assert.equal(run([peer,donor],absent)("remote_start").status,"冲突");
  const no=items=>assert.equal(run(items)("remote_start").status,"单源提供");
  for(const patch of [ {"车型名称":"改款 560 Pro"},{上市时间:"2026-04"},{"轴距(mm)":""},{"座位数(个)":"7"},
    {官方指导价:"20.5万"},{"整备质量(kg)":"1751"},{品牌:"不同品牌"},{能源类型:"增程式"},{驱动方式:"前置前驱"} ]) {
    no([{...donor,...patch},peer]);
  }
  no([peer,donor,{...donor,车款ID_汽车之家:"12322"}]);
  no([{...donor,"纯电续航(km)":"CLTC:560 · WLTC:421"},{...peer,"纯电续航(km)":"CLTC:560 · WLTC:430"}]);
  no([{...donor,"纯电续航(km)":"CLTC:560 · WLTC:421"},{...peer,"纯电续航(km)":"CLTC:421 · WLTC:560"}]);
  no([{...donor,"纯电续航(km)":"CLTC:560"},{...peer,"纯电续航(km)":"WLTC:560"}]);
  no([{...donor,"纯电续航(km)":"CLTC:560|650"},{...peer,"纯电续航(km)":"CLTC:650|560"}]);
  const reversed=run([{...donor,"纯电续航(km)":"CLTC:560 · WLTC:421"},{...peer,"纯电续航(km)":"WLTC:421 · CLTC:560"}]);
  assert.equal(reversed("remote_start").status,"多源一致");
  for (const column of ["电池容量(kWh)","电池能量(kWh)"]) {
    no([{...donor,[column]:"75"},{...peer,[column]:"75|85"}]);
    no([{...donor,[column]:"65|75"},{...peer,[column]:"75|85"}]);
  }
  no([{...donor,"电池能量(kWh)":"75"},{...peer,"电池容量(kWh)":"75|85"}]);
  no([{...donor,"电池能量(kWh)":"75","电池容量(kWh)":"85"},{...peer,"电池容量(kWh)":"75"}]);
  no([{...donor,"激光雷达数量":"1|3"},{...peer,"激光雷达数量(个)":"1"}]);
  no([{...donor,"电动机总功率(kW)":"180"},{...peer,"电动机总功率(kW)":"200"}]);
  no([{...donor,"激光雷达数量(个)":"1"},{...peer,"激光雷达数量(个)":"3"}]);
  no([{...donor,"电池能量(kWh)":"65"},{...peer,"电池能量(kWh)":"75"}]);
  assert.equal(run([donor,peer],[])("remote_start").status,"单源提供");
  assert.equal(run([donor,peer],[{...record,name:"560 Max"}])("remote_start").status,"单源提供");
  assert.equal(run([donor,peer],[{...record,values:{...dim,手机App远程控制:"●空调控制"}}])("remote_start").status,"单源提供");
});

test("bound independent PCauto editions may reconcile grade aliases but not revisions or repeated owners",()=>{
  const {hooks:h}=catalogueApp();
  const dimensions={"长(mm)":"4780","宽(mm)":"1870","高(mm)":"1610","轴距(mm)":"2880"};
  const spec={上市时间:"2026-04",能源类型:"纯电动",驱动方式:"后置后驱","整备质量(kg)":"1820","座位数(个)":"5"};
  const pc={id:"1003",seriesId:"806",series:"测试车系",name:"智享版",year:"2026",day:"2026-10-20",
    sha256:"d".repeat(64),price:"20",features:{远程启动:"○"},values:{},dimensions,
    profile:{...spec,"CLTC纯电续航(km)":"610"}};
  const a={...row("仅汽车之家",2026,"2026款 智享版"),...dimensions,...spec,车款ID_汽车之家:"401","纯电续航(km)":"CLTC:610"};
  const b={...rowWithoutStartup("仅懂车帝",2026,"2026款 纯电版 610km 后驱智享版"),...dimensions,...spec,
    车款ID_懂车帝:"510","纯电续航(km)":"CLTC:610"};
  const ref={source:"汽车之家",id:"401",seriesId:"102",series:"测试车系",year:"2026",price:"20",name:"智享版",
    sha256:"1".repeat(64),values:{...dimensions,远程启动:"●",热泵空调:"○"}};
  function check(cars,records=[pc]) {
    h.state.conditionFeed={version:1,observedOn:"2026-11-10",records:[ref]};
    h.state.conditionProfiles={version:1,records};
    h.initializeRows(cars);
    return h.capabilityVerdict(h.state.rows.find(r=>r.车款ID_懂车帝==="510"),"remote_start");
  }
  for (const cars of [[a,b],[b,a]]) {
    const checkResult=check(cars);
    assert.equal(checkResult.status,"多源一致");
    assert.deepEqual([...checkResult.sources].sort(),["太平洋汽车","汽车之家"].sort());
    assert.equal(checkResult.facts.filter(f=>f.source==="太平洋汽车").length,1);
  }
  assert.ok(!check([a,b],[])?.sources.has("汽车之家"));
  assert.ok(!check([a,{...b,车型名称:"2026款 改款 纯电版 610km 后驱智享版"}])?.sources.has("汽车之家"));
  assert.ok(!check([a,b,{...a,车款ID_汽车之家:"402"}])?.sources.has("汽车之家"));
});

test("a dated PCauto column separates a repeated legacy ID from the owner's native ID",()=>{
  const {hooks:h}=catalogueApp();
  const dimensions={"长(mm)":"4900","宽(mm)":"1810","高(mm)":"1470","轴距(mm)":"2850"};
  const profile={上市时间:"2026-05",能源类型:"纯电动",驱动方式:"前置前驱","整备质量(kg)":"1580","座位数(个)":"5"};
  const spec={...dimensions,...profile,车款ID:"9012","纯电续航(km)":"CLTC:520 · WLTC:410"};
  const original=Object.freeze({...row("仅汽车之家",2026,"2026款 520Pro"),...spec,车款ID_汽车之家:"9012"});
  const echo=Object.freeze({...row("懂车帝 + 汽车之家 + 易车",2026,"2026款 520Pro"),...spec,车款ID_懂车帝:"8021"});
  const ref={id:"9033",seriesId:"806",series:"测试车系",name:"520Pro",year:"2026",day:"2026-10-20",
    sha256:"d".repeat(64),price:"20",features:{远程启动:"●",自动大灯:"○"},values:{},dimensions,profile};
  const direct={source:"汽车之家",id:"9012",seriesId:"100",series:"测试车系",year:"2026",price:"20",
    name:"520Pro",sha256:"b".repeat(64),values:{...dimensions,远程启动:"●",自动大灯:"●"}};
  function verify(cars,records=[ref]) {
    h.state.conditionProfiles={version:1,records};
    h.state.conditionFeed={version:1,observedOn:"2026-10-20",records:[direct]};
    h.initializeRows(cars);
    const target=h.state.rows.find(r=>r.车款ID_懂车帝);
    assert.ok(target);
    return h.capabilityVerdict(target,"auto_headlight");
  }
  for (const rows of [[original,echo],[echo,original]]) {
    const check=verify(rows);
    assert.equal(h.state.rows.length,2);
    assert.equal(check?.status,"多源一致");
    assert.deepEqual([...check.sources].sort(),["汽车之家","太平洋汽车"].sort());
    assert.equal(check.facts.find(f=>f.source==="汽车之家").proof.id,"9012");
    assert.equal(check.facts.find(f=>f.source==="太平洋汽车").text,"○");
    assert.equal(h.state.rows.find(r=>r.车款ID_懂车帝).车款ID_汽车之家,undefined);
  }
  assert.ok(!verify([original,echo],[])?.sources.has("汽车之家"));
  for (const patch of [{数据来源:"仅懂车帝"},{数据来源:"懂车帝 + 非汽车之家 + 易车"},{数据来源:"懂车帝 + 汽车之家(车系级) + 易车"},
    {车款ID_懂车帝:"9012"},{"电池容量(kWh)":"70|81"},{"纯电续航(km)":"CLTC:410 · WLTC:520"}]) {
    assert.ok(!verify([original,{...echo,...patch}])?.sources.has("汽车之家"),JSON.stringify(patch));
  }
  for (const change of [{车型名称:"2026款 520Pro 改款"},{"整备质量(kg)":"1600"},{上市时间:"2026-06"}]) {
    assert.ok(!verify([original,{...echo,...change}])?.sources.has("汽车之家"),JSON.stringify(change));
  }
  assert.ok(!verify([original,echo,{...original,车款ID_汽车之家:"9013",车款ID:"9013"}])?.sources.has("汽车之家"));
  assert.equal(original.车款ID,"9012");
  assert.equal(echo.车款ID,"9012");
});

test("48V model profile matching reconciles only the independently confirmed fuel spelling",()=>{
  const {hooks:h}=catalogueApp();
  const dimensions={"长(mm)":"4780","宽(mm)":"1870","高(mm)":"1610","轴距(mm)":"2880"};
  const spec={上市时间:"2026-04",驱动方式:"后置后驱","整备质量(kg)":"1820","座位数(个)":"5"};
  const car={...row("仅汽车之家",2026,"2026款 豪华型"),...dimensions,...spec,车款ID_汽车之家:"7001"};
  const ref={id:"5002",seriesId:"806",series:"测试车系",name:"豪华型",year:"2026",day:"2026-10-20",
    sha256:"d".repeat(64),price:"20",features:{远程启动:"○"},values:{},dimensions,
    profile:{...spec,能源类型:"汽油",发动机特有技术:"48V+启发电机"}};
  function read(fuel,patch={},profile={}){
    h.state.conditionProfiles={version:1,records:[{...ref,profile:{...ref.profile,...profile}}]};
    h.initializeRows([{...car,能源类型:fuel,...patch}]);
    return h.capabilityVerdict(h.state.rows[0],"remote_start").status;
  }
  const dual="48V轻混系统|汽油+48V轻混系统";
  for(const val of [dual,"懂车帝:48V轻混系统|汽车之家:汽油+48V轻混系统","汽油+48V轻混系统|48V轻混"]) {
    assert.equal(read(val),"多源一致",val);
  }
  for(const val of ["汽油|汽油+48V轻混系统","轻混|汽油+48V轻混系统","48V轻混系统|柴油+48V轻混系统",dual+"|柴油+48V轻混系统",
    dual+"|纯电动",dual+"|增程式"]) assert.equal(read(val),"单源提供",val);
  const diesel={能源类型:"柴油"};
  assert.equal(read("柴油+48V轻混系统|48V轻混",{},diesel),"多源一致");
  assert.equal(read("柴油+48V轻混系统|48V轻混",{燃油标号:"95号汽油"},diesel),"单源提供");
  assert.equal(read(dual,{上市时间:"2026-05"}),"单源提供");
  assert.equal(read(dual,{"整备质量(kg)":"1830"}),"单源提供");
  assert.equal(read(dual,{驱动方式:"前置前驱"}),"单源提供");
  assert.equal(read(dual,{车型名称:"2026款 运动型"}),"单源提供");
  assert.equal(read(dual+"|来源待核"),"单源提供");
  assert.equal(read(dual,{},{能源类型:"油电混合动力"}),"单源提供");
  assert.equal(read(dual,{燃料形式:"柴油"}),"单源提供");
  assert.equal(read(dual,{},{发动机特有技术:""}),"单源提供");
  assert.equal(read(dual,{},{能源类型:"柴油"}),"单源提供");
  const original=Object.freeze({...car,能源类型:"48V轻混系统"});
  const compound=Object.freeze({...car,车款ID_汽车之家:"7002",能源类型:dual});
  for (const input of [[original,compound],[compound,original]]) {
    h.state.conditionProfiles={version:1,records:[ref]};
    h.initializeRows(input);
    const checks=new Map(h.state.rows.map(r=>[r.车款ID_汽车之家,h.capabilityVerdict(r,"remote_start")]));
    assert.equal(checks.size,2);
    assert.equal(checks.get("7001").status,"多源一致");
    assert.equal(checks.get("7002").status,"单源提供");
  }
  h.state.conditionProfiles={version:1,records:[ref,{...ref,id:"5003"}]};
  h.initializeRows([compound]);
  assert.equal(h.capabilityVerdict(h.state.rows[0],"remote_start").status,"单源提供");
});

test("urban navigation keeps the provider, optional grade and explicit denials of the actual scope",()=>{
  const {hooks:h}=catalogueApp();
  const condition=h.state.config.conditions.find(c=>c.id==="city_navigation");
  h.state.featureFilters={city_navigation:true};
  const size={"长(mm)":"4560","宽(mm)":"1750","高(mm)":"1560","轴距(mm)":"2830"};
  function run(values,change={}) {
    h.state.conditionFeed={version:1,observedOn:"2026-10-12",records:[{
      source:"太平洋汽车",seriesId:"721",id:"1142",series:"测试车系",year:"2026",name:"智享版",price:"20",
      sha256:"a".repeat(64),values:{...size,...values}}]};
    h.initializeRows([{...rowWithoutStartup("仅汽车之家",2026,"2026款 智享版"),车款ID_汽车之家:"1234",...size,...change}]);
    const r=h.state.rows[0];
    return [r,h.capabilityVerdict(r,"city_navigation"),h.conditionMatches(r,condition)];
  }
  const option={导航辅助驾驶:"●高速导航驾驶辅助|○城市导航驾驶辅助"};
  const [r,proof,passes]=run(option);
  assert.equal(r.NOA城市领航,"○");
  assert.equal(passes,true);
  assert.equal(proof.status,"单源提供");
  assert.equal(proof.facts[0].proof.id,"1142");
  assert.equal(proof.facts[0].optional,true);
  const [both,check]=run(option,{城市NOA:"标配"});
  assert.equal(check.status,"多源一致");
  assert.equal(both.NOA城市领航,"○");
  const [,denied,include]=run(option,{城市领航辅助:"不支持"});
  assert.equal(denied.status,"冲突");
  assert.equal(include,false);
  for (const extra of [{导航辅助驾驶:"●高速导航驾驶辅助"},{辅助驾驶路段:"城市路段"},
      {导航辅助驾驶:"城市道路"},{导航辅助驾驶:"●城市领航（待开通）"},{导航辅助驾驶:"●城区停车"}]) {
    assert.equal(run(extra)[2],false,JSON.stringify(extra));
  }
  assert.equal(run(option,{"宽(mm)":"1700"})[2],false);
  const date="2026-10-13",tag="aws-raw-20261013T091000Z";
  h.state.marketFeed={"汽车之家|1234|测试品牌|测试车系|2026":{辅助驾驶路段:[date,tag,"●城市路段 / ○高速路段"]}};
  const [mixed,sources]=run(option,{数据来源:"汽车之家+易车",车款ID_易车:"908"});
  assert.equal(sources.status,"多源一致");
  assert.equal(sources.facts.find(f=>f.source==="汽车之家").proof.day,date);
  assert.equal(mixed.NOA城市领航,"○");
});

test("dated profiles use the correct grade, channel and edition without folding source IDs",()=>{
  const {hooks:h}=catalogueApp();
  const body={"长(mm)":"4600","宽(mm)":"1800","高(mm)":"1520","轴距(mm)":"2660"};
  const car={...rowWithoutStartup("仅汽车之家",2026,"测试车系 2026款 甲"),...body,车款ID_汽车之家:"3412",
    上市时间:"2026-05",能源类型:"纯电动",驱动方式:"前置前驱","整备质量(kg)":"1650","座位数(个)":"5",
    "百公里加速(s)":"7.2","最高车速(km/h)":"171",手机App远程控制:"○车辆启动"};
  const profile={上市时间:"2026-05",能源类型:"纯电动",驱动方式:"前置前驱","整备质量(kg)":"1650",
    "官方0-100km/h加速(s)":"7.20","座位数(个)":"5","最高车速(km/h)":"172"};
  const ref={id:"77",name:"甲",series:"测试车系",seriesId:"42",year:"2026",price:"20",day:"2026-09-10",
    sha256:"a".repeat(64),features:{远程启动:"×",手机App远程控制:"●车门控制",自动大灯:"○"},profile,dimensions:body,values:{}};
  const load=(patch={},change={})=>{
    h.state.conditionProfiles={version:1,records:[{...ref,...patch}]};
    h.initializeRows([{...car,...change}]);
    return h.state.rows[0];
  };
  const row=load();
  const c=h.capabilityVerdict(row,"remote_start");
  assert.equal(c.status,"单源提供");
  assert.equal(c.negative,false);
  assert.ok(c.facts.find(f=>f.proof?.switchOnly));
  assert.equal(h.profileMatches(row,"百公里加速(s)").get("太平洋汽车").id,"77");
  assert.equal(h.profileMatches(row,"最高车速(km/h)"),undefined);
  assert.equal(h.profileMatches(row,"官方指导价").size,1);
  const rear=value=>h.profileMatches(load({profile:{...profile,后悬挂形式:value}},
    {后悬挂形式:"五连杆式独立悬架"}),"后悬挂形式");
  assert.equal(rear("五连杆独立悬挂").get("太平洋汽车").value,"五连杆独立悬挂");
  for (const value of ["四连杆独立悬挂","五连杆非独立悬架","扭力梁式非独立悬挂","多连杆式独立悬架"]) {
    assert.equal(rear(value),undefined,value);
  }
  const family=value=>{
    const car=load({profile:{...profile,后悬挂形式:value}},{后悬挂形式:"多连杆式独立悬架"});
    assert.equal(car.后悬挂形式,"多连杆式独立悬架");
    return h.profileMatches(car,"后悬挂形式")?.get("太平洋汽车");
  };
  for (const value of ["三连杆式独立悬架","四连杆独立悬挂","五连杆式独立悬架","六连杆独立悬架"]) {
    assert.equal(family(value).value,value);
  }
  for (const value of ["五连杆非独立悬架","扭力梁式非独立悬挂","双叉臂式独立悬架",
      "多连杆","五连杆式独立悬架|四连杆式独立悬架","非五连杆式独立悬架"]) {
    assert.equal(family(value),undefined,value);
  }
  h.state.conditionFeed={version:1,observedOn:ref.day,records:[{...ref,source:"汽车之家",id:"3412",
    values:{...body,后悬挂形式:"四连杆式独立悬架"}}]};
  assert.equal(family("五连杆式独立悬架"),undefined);
  assert.equal(family("四连杆独立悬挂").id,"77");
  h.state.conditionFeed=null;
  assert.equal(h.capabilityVerdict(load({features:{远程启动:"×",手机App远程控制:"×"}}),"remote_start").status,"冲突");
  assert.equal(h.capabilityVerdict(load({},{远程启动:"●"}),"remote_start").status,"冲突");
  for(const extra of [{能源类型:"汽油"},{驱动方式:"后置后驱"},{"座位数(个)":"7"}]) {
    assert.equal(h.capabilityVerdict(load({profile:{...profile,...extra}}),"auto_headlight"),null);
  }
  assert.equal(h.capabilityVerdict(load({profile:{...profile,"电动机总功率(kW)":"122"}},{"电动机总功率(kW)":"160"}),"auto_headlight"),null);
  const plug={profile:{...profile,能源类型:"插电混动"}};
  const phev=load(plug,{能源类型:"插电式混合动力"});
  assert.equal(h.profileMatches(phev,"能源类型").get("太平洋汽车").value,"插电混动");
  assert.equal(phev.能源类型,"插电式混合动力");
  for (const fuel of ["增程式","油电混合","汽油","纯电动","插电式混合动力|油电混合"]) {
    assert.equal(h.profileMatches(load(plug,{能源类型:fuel}),"能源类型"),undefined,fuel);
  }
  const gasoline={...profile,能源类型:"汽油"};
  const starter={profile:{...gasoline,发动机特有技术:"48V+启发电机"}};
  const mild=load(starter,{能源类型:"48V轻混系统"});
  assert.equal(h.capabilityVerdict(mild,"auto_headlight").positive,true);
  assert.equal(h.profileMatches(mild,"能源类型").get("太平洋汽车").value,"汽油 · 发动机特有技术 48V+启发电机");
  for(const other of ["纯电动","汽油","油电混动","柴油+48V轻混系统"]) {
    assert.equal(h.capabilityVerdict(load(starter,{能源类型:other}),"auto_headlight"),null);
  }
  assert.equal(h.capabilityVerdict(load({profile:gasoline},{能源类型:"48V轻混系统"}),"auto_headlight"),null);
  for(const patch of [{profile:{...profile,上市时间:"2026-04"}},{dimensions:{...body,"宽(mm)":"1810"}},
      {name:"甲运动"},{seriesId:"031"},{day:"2039-12-01"},{editionId:"other/4"},{price:"20.01"}]) {
    assert.equal(h.capabilityVerdict(load(patch),"auto_headlight"),null,JSON.stringify(patch));
  }
  const alias={series:"海豹06",name:"DM-i 230智享型",profile:{...profile,能源类型:"插电式混合动力","CLTC纯电续航(km)":"230"}};
  const alt={品牌:"比亚迪",车系:"海豹06DM",车型名称:"海豹06 2026款 DM-i 230KM 智享型",
    能源类型:"插电式混合动力","纯电续航(km)":"CLTC:230"};
  assert.equal(h.capabilityVerdict(load(alias,alt),"auto_headlight").status,"单源提供");
  for(const change of [{品牌:"其它"},{驱动方式:"前置四驱"},{"座位数(个)":"7"},{"整备质量(kg)":"1630"},
      {车型名称:"海豹06 2026款 DM-i 230KM 舒享型"},{"纯电续航(km)":"WLTC:230"}]) {
    assert.equal(h.capabilityVerdict(load(alias,{...alt,...change}),"auto_headlight"),null);
  }
});

test("an EV at the same price cannot hide a plug-in edition in the factory catalogue",()=>{
  const {hooks:h}=catalogueApp();
  const shape={"长(mm)":"5100","宽(mm)":"1999","高(mm)":"1505","轴距(mm)":"3030","整备质量(kg)":"2145"};
  const input={...rowWithoutStartup("仅汽车之家",2026,"2026款 DM-i 1.5T 400km 前驱尊贵型"),
    品牌:"比亚迪",车系:"测试DM",能源类型:"插电式混合动力",驱动方式:"前置前驱","纯电续航(km)":"CLTC:400 · WLTC:300",
    ...shape,远程启动:"●"};
  const booth=(id,series,name,code)=>({id:"byd:"+id,series,title:series,year:"",sha256:code.repeat(64),
    url:"https://www.byd.com/cn/parameter-comparison?goodsId="+id,checked:Math.floor(Date.now()/1000),
    trims:[{name,price:"20",year:"",values:shape,electricKm:"400"}]});
  const ev=booth("21","测试EV","700KM尊贵型","a"), hybrid=booth("22","测试DM-i","400KM尊贵型","b");
  const load=(change={},drive="前驱",engine="插混专用1.5T高效发动机")=>{
    const sheet=[hybrid.sha256,[["400KM尊贵型","20",""]],[["发动机型号",engine],["驱动形式",drive],["钥匙遥控启动","●"]]];
    h.state.trimFeeds=[{version:1,documents:[ev,hybrid],sheets:{[hybrid.id]:sheet}}];
    h.initializeRows([{...input,...change}]);
    return h.capabilityVerdict(h.state.rows[0],"remote_start").status;
  };
  assert.equal(load(),"多源一致");
  assert.equal(load({},"四驱"),"单源提供");
  assert.equal(load({},"前驱","插混专用1.5L发动机"),"单源提供");
  assert.equal(load({"纯电续航(km)":"WLTC:400"}),"单源提供");
  assert.equal(load({能源类型:"纯电动"}),"单源提供");
});

test("model-specific official guides require the advertised version, date, MSRP and seats",()=>{
  const {hooks:h}=catalogueApp();
  const shape={"长(mm)":"5170","宽(mm)":"2000","高(mm)":"1835","轴距(mm)":"3105"};
  const car={...rowWithoutStartup("仅汽车之家",2026,"2026款 xDrive40i 领先型 豪华套装 7座"),
    品牌:"宝马",车系:"宝马X7",能源类型:"汽油+48V轻混系统",驱动方式:"前置四驱",上市时间:"2026-03",
    ...shape,"座位数(个)":"7",官方指导价:"92.8万",远程启动:"●"};
  const sheet={id:"cn:bmwWebG07",brand:"宝马",series:"宝马X7",url:"https://www.bmw.com.cn/zh_CN/all-models/x-series/X7/2022/specsheet.html"};
  const trim={name:"xDrive40i 领先型 豪华套装 (7座)",year:"",price:"92.8",modelCode:"G07",variantCode:"G071",
    validFrom:"2026-03",values:shape};
  function check(vehicle,doc,t){
    h.initializeRows([vehicle]);
    return h.modelPanel(h.state.rows[0],doc,t);
  }
  assert.equal(check(car,sheet,trim),true);
  for(const changed of [{上市时间:"2026-02"},{上市时间:"-"},{"座位数(个)":"6"},{官方指导价:"97.8万"},
    {车型名称:"2026款 xDrive40i 尊享型 M运动套装 7座"}]) assert.equal(check({...car,...changed},sheet,trim),false);
  for(const patch of [{modelCode:"G08"},{price:""},{year:"2025"},{validFrom:"2026-13"},{variantCode:""}])
    assert.equal(check(car,sheet,{...trim,...patch}),false);
  const c={...car,品牌:"奔驰",车系:"奔驰C级",车型名称:"2026款 C 260 L 运动经典版"};
  const d={id:"cn:benzCL",series:c.车系,brand:c.品牌};
  const t={name:"C260L运动轿车经典版",values:shape,price:"92.8"};
  for (const name of ["C260L运动经典版","C260L运动轿车经典版"]) assert.equal(check({...c,车型名称:name},d,t),true);
  for (const name of ["C260L经典版","C260L运动特别版","C260L"]) assert.equal(check({...c,车型名称:name},d,t),false);
});

test("explicit remote vehicle commands remain distinct from climate or Bluetooth commands",()=>{
  const {hooks:h}=catalogueApp();
  const extra=[];
  const app="车辆控制·APP智能远程控制(主要包括远程启动车辆/控制车门/空调/近光灯等)";
  assert.deepEqual([...h.officialCapability(app,"○",extra)],["remote_start",true]);
  assert.deepEqual([...extra[0]],["remote_control",true]);
  assert.equal(h.officialCapability(app.replace("启动车辆","启动空调"),"○"),undefined);
  assert.equal(h.officialCapability("车辆控制·APP智能蓝牙钥匙(主要包括钥匙分享、车门解锁、车门闭锁、车辆启动等)","●")[0],"bluetooth_key");
  assert.equal(h.officialCapability("钥匙远程启动空调","●"),undefined);
});

test("dated condition tables require a unique matching edition, guide price and three matching dimensions",()=>{
  const {hooks:h}=catalogueApp();
  const body={"长(mm)":"4430","宽(mm)":"1880","高(mm)":"1510","轴距(mm)":"2735"};
  const car={...rowWithoutStartup("仅汽车之家",2027,"测试车系 2027款 560 Pro"),...body,
    "车款ID_汽车之家":"3421","能源类型":"纯电动",远程启动:"●"};
  const values={...body,远程启动:"●",感应雨刷方式:"●雨量感应式",座椅记忆:"●驾驶席|○副驾驶席",
    胎压监测系统:"●胎压胎温显示",手机App远程控制:"●空调控制", "蓝牙/数字钥匙":"●NFC钥匙"};
  const pc={source:"太平洋汽车",id:"12345",seriesId:"456",year:"2027",name:"560 Pro",series:"测试车系",
    price:"20",sha256:"f".repeat(64),values};
  const load=(records,rows=[car])=>{
    h.state.conditionFeed={version:1,observedOn:"2026-10-20",records};
    h.initializeRows(rows);
    return h.state.rows.find(r=>r.车型名称.includes("560 Pro"));
  };
  const row=load([{...pc,day:"2026-10-19"}]);
  const check=id=>h.capabilityVerdict(row,id);
  assert.equal(check("remote_start").status,"多源一致");
  assert.equal(check("remote_start").facts.find(f=>f.source==="太平洋汽车").proof.day,"2026-10-19");
  assert.equal(check("rain_sensor_wiper").positive,true);
  assert.equal(check("seat_memory").positive,true);
  assert.equal(check("tire_pressure_display").positive,true);
  assert.equal(check("bluetooth_key"),null);
  const matches=(r,id)=>h.conditionMatches(r,h.state.config.conditions.find(c=>c.id===id));
  h.state.featureFilters.rain_sensor_wiper=true;
  assert.equal(matches(row,"rain_sensor_wiper"),true);
  h.state.featureFilters.remote_start=true;
  for (const mismatch of [{price:"20.01"},{name:"560 Pro+"},{series:"别的车系"},{year:"2026"},
      {day:"2026-10-21"},{day:"2026-02-29"},{editionId:"../bad"},{values:{...values,"长(mm)":"4450"}},
      {values:{远程启动:"●","高(mm)":"1510","宽(mm)":"1880"}}]) {
    assert.equal(h.capabilityVerdict(load([{...pc,...mismatch}]),"remote_start").status,"单源提供");
  }
  for (const extra of [{...pc,id:"9911"},{...pc,name:"620 Pro"}]) {
    assert.equal(h.capabilityVerdict(load([pc,extra]),"remote_start").status,"单源提供");
  }
  const denied=load([{...pc,values:{...values,远程启动:"×"}}]);
  assert.equal(h.capabilityVerdict(denied,"remote_start").status,"冲突");
  assert.equal(matches(denied,"remote_start"),false);
  const mobile=load([{...pc,values:{...values,远程启动:"×",手机App远程控制:"○车辆启动"}}]);
  assert.equal(h.capabilityVerdict(mobile,"remote_start").status,"多源一致");
  assert.ok(h.capabilityVerdict(mobile,"remote_start").facts.find(f=>f.proof?.scope));
  assert.equal(matches(mobile,"remote_start"),true);
  const ambiguous={...car,"车款ID_汽车之家":"3331","车型名称":"测试车系 2027款 560Pro"};
  const literal=load([pc],[car,ambiguous]);
  assert.equal(h.capabilityVerdict(literal,"remote_start").status,"多源一致");
  for(const other of h.state.rows.filter(r=>r!==literal)) {
    assert.equal(h.capabilityVerdict(other,"remote_start").status,"单源提供");
  }
  h.state.metricFeed={schema:1,featureRecords:[{...pc,url:"https://price.pcauto.com.cn/sg456/config.html",
    dimensions:body,values:{},features:{远程启动:"○"},observedOn:"2026-10-21"}]};
  const changed=load([{...pc,values:{...values,远程启动:"×"}}],[{...car,远程启动:"-"}]);
  assert.equal(h.capabilityVerdict(changed,"remote_start").status,"单源提供");
  assert.equal(matches(changed,"remote_start"),true);
  assert.equal(changed.远程启动,"支持");
});

test("legacy whole mirror group ticks are not evidence of position memory",()=>{
  const {hooks:h}=catalogueApp();
  const car={...rowWithoutStartup("仅易车",2026,"2026款 甲"),"车款ID_易车":"3421",
    "易车车型链接":"https://car.yiche.com/brand/m3421/peizhi/"};
  h.state.featureFilters.mirror_memory=true;
  const cond=h.state.config.conditions.find(c=>c.id==="mirror_memory");
  for (const value of ["●","●|加热|电动调节","○ 倒车自动下翻"]) {
    h.initializeRows([{...car,外后视镜记忆:value}]);
    assert.equal(h.capabilityVerdict(h.state.rows[0],"mirror_memory")?.positive||false,false,value);
    assert.equal(h.conditionMatches(h.state.rows[0],cond),false,value);
  }
  h.initializeRows([{...car,外后视镜功能:"电动调节|○后视镜记忆"}]);
  assert.equal(h.capabilityVerdict(h.state.rows[0],"mirror_memory").positive,true);
  assert.equal(h.conditionMatches(h.state.rows[0],cond),true);
});

test("native feature snapshots preserve source membership across a labelled group and never count one platform twice",()=>{
  const {hooks:h}=catalogueApp();
  const car={...rowWithoutStartup("汽车之家+懂车帝",2026,"2026款 甲"),"车款ID_汽车之家":"3421",
    "车款ID_懂车帝":"511","钥匙类型":"汽车之家:●遥控钥匙|●蓝牙钥匙|懂车帝:●NFC钥匙",
    "远程启动":"懂车帝:●", "手机App远程控制":"懂车帝:●空调控制|○车辆启动"};
  const key="汽车之家|3421|测试品牌|测试车系|2026", tag="aws-raw-20261020T000000Z";
  const run=market=>{
    h.state.marketFeed={[key]:market};
    h.initializeRows([car]);
    return id=>h.capabilityVerdict(h.state.rows[0],id);
  };
  const sample=[tag,"2026款 甲","20",{远程启动:"○",手机App远程控制:"●车辆启动"}];
  const check=run({filterReadings:sample});
  assert.equal(check("remote_start").status,"多源一致");
  assert.deepEqual([...check("bluetooth_key").sources],["汽车之家"]);
  const history={trimIdentity:[tag,"321","2026款 甲","20万","f".repeat(64)],远程启动:["2026-10-20",tag,"●"]};
  assert.equal(run(history)("remote_start").status,"多源一致");
  assert.equal(run({...history,远程启动:["2026-10-19","aws-raw-20261019T000000Z","●"]})("remote_start").status,"单源提供");
  for (const [i,value] of [[0,"aws-raw-20991229T000000Z"],[1,"甲长轴"],[2,"21"],[3,{远程启动:"易车:●"}]]) {
    const broken=sample.slice();
    broken[i]=value;
    assert.equal(run({filterReadings:broken})("remote_start").status,"单源提供");
  }
});

test("a later partial native group supersedes only its own capability on the same verified edition",()=>{
  const {hooks:h}=catalogueApp();
  const shape={"长(mm)":"4600","宽(mm)":"1850","高(mm)":"1660"};
  const car={...rowWithoutStartup("汽车之家+懂车帝",2026,"2026款 舒适版"),...shape,
    车款ID_汽车之家:"410",车款ID_懂车帝:"520",自动大灯:"懂车帝:●",远程启动:"懂车帝:●"};
  const key="汽车之家|410|测试品牌|测试车系|2026",tag="aws-raw-20261102T090000Z";
  const record={source:"汽车之家",id:"410",seriesId:"71",name:"舒适版",year:"2026",price:"20",
    series:"测试车系",sha256:"2".repeat(64),values:{...shape,自动大灯:"○",远程启动:"●",
      手机App远程控制:"●车辆启动",感应雨刷方式:"●雨量感应式",胎压监测系统:"●胎压显示"}};
  const identity=[tag,"71","2026款 舒适版","20万","1".repeat(64)];
  function run(market,ref=record,patch={}) {
    h.state.conditionFeed={version:1,observedOn:"2026-11-01",records:[ref]};
    h.state.marketFeed={[key]:market};
    h.initializeRows([{...car,...patch}]);
    return id=>h.capabilityVerdict(h.state.rows[0],id);
  }
  const partial={trimIdentity:identity,远程启动:["2026-11-02",tag,"不支持"]};
  const view=run(partial);
  const lights=view("auto_headlight");
  assert.equal(lights.status,"多源一致");
  const original=lights.facts.find(f=>f.source==="汽车之家");
  assert.equal(original.proof.day,"2026-11-01");
  assert.equal(original.text,"○");
  assert.equal(original.proof.id,"410");
  assert.equal(view("remote_start").status,"冲突");
  const starts=view("remote_start").facts.filter(f=>f.source==="汽车之家");
  assert.equal(starts.length,1);
  assert.equal(starts[0].proof.day,"2026-11-02");
  assert.equal(view("rain_sensor_wiper").sources.size,1);
  assert.equal(view("tire_pressure_display").sources.size,1);
  const updated=run({...partial,equipment:{大灯功能:[tag,["高度调节"],[]]}});
  assert.equal(updated("auto_headlight").status,"单源提供");
  const full=run({...partial,filterReadings:[tag,"2026款 舒适版","20",{远程启动:"○"}]});
  assert.equal(full("auto_headlight").status,"单源提供");
  assert.equal(full("remote_start").status,"多源一致");
  assert.equal(run(partial,{...record,seriesId:"72"})("auto_headlight").status,"单源提供");
  for (const change of [{"宽(mm)":""},{"高(mm)":"1661"},{官方指导价:"21万"}]) {
    assert.equal(run(partial,record,change)("auto_headlight").status,"单源提供");
  }
});

test("two named reports can corroborate a dimension against an unattributed old value",()=>{
  const {hooks:h}=catalogueApp();
  const size={"长(mm)":"4560","宽(mm)":"1750","高(mm)":"1560","轴距(mm)":"2600"};
  const record=(source,id,high)=>({source,series:"测试车系",seriesId:"88",id,year:"2026",name:"智享版",
    price:"20",sha256:"a".repeat(64),values:{...size,"高(mm)":high}});
  const a=record("汽车之家","201","1560"),b=record("懂车帝","990","1560");
  function run(records,high="1560|1550") {
    h.state.conditionFeed={version:1,observedOn:"2026-10-12",records};
    const trim={...rowWithoutStartup("汽车之家+懂车帝",2026,"2026款 智享版"),...size,车款ID_汽车之家:"201",车款ID_懂车帝:"990"};
    h.initializeRows(high.split("|").map(value=>({...trim,"高(mm)":value})));
    const r=h.state.rows[0];
    return [r,h.fieldNotes(r).get("高(mm)")];
  }
  for (const ordered of [[a,b],[b,a]]) {
    const [r,note]=run(ordered);
    assert.equal(r["高(mm)"],"1560");
    assert.ok(note.facts.some(f=>f.text==="1550"));
    assert.deepEqual([...note.previousReadings],["1550"]);
    assert.equal(note.status,"多源一致（忽略未细分旧值）");
    assert.equal(h.profileMatches(r,"高(mm)").size,2);
  }
  for (const records of [[a],[a,a],[a,{...b,price:"21"}],[a,record("懂车帝","990","1550")]]) {
    assert.ok(h.flagged(run(records)[1]));
  }
  assert.ok(h.flagged(run([a,b],"汽车之家:1560|懂车帝:1550")[1]));
});

test("drag corroboration requires the same dated native trim and unanimous named readings",()=>{
  const {hooks:h}=catalogueApp(),field="风阻系数(Cd)";
  const size={"长(mm)":"4560","宽(mm)":"1750","高(mm)":"1560","轴距(mm)":"2600"};
  const car={...row("汽车之家+懂车帝+易车",2026,"2026款 智享版"),...size,车款ID_汽车之家:"201",
    车款ID_懂车帝:"990",车款ID_易车:"480"};
  const record={source:"懂车帝",series:"测试车系",seriesId:"88",id:"990",year:"2026",name:"智享版",
    price:"20",sha256:"a".repeat(64),values:size};
  const tag="aws-raw-20261015T091000Z",sample=[tag,"智享版","20","0.247"];
  function run(reading=sample,values=["易车:0.247","0.251"],patch={},extra={}) {
    h.state.conditionFeed={version:1,observedOn:"2026-10-12",records:[{...record,...patch}]};
    h.state.marketFeed={"懂车帝|990|测试品牌|测试车系|2026":{measurements:{[field]:reading}}};
    h.state.metricFeed=extra.metrics;
    h.initializeRows(values.map(value=>({...car,[field]:value})));
    const r=h.state.rows[0];
    return [r,h.fieldNotes(r).get(field)];
  }
  const [r,note]=run();
  assert.equal(r[field],"0.247");
  assert.deepEqual(Array.from(note.previousReadings),["0.251"]);
  assert.ok(note.facts.some(f=>f.text==="0.251" && f.source==="来源未细分"));
  const proof=h.profileMatches(r,field).get("懂车帝");
  assert.equal(proof.id,"990");
  assert.equal(proof.day,"2026-10-15");
  assert.equal(proof.value,"0.247");
  for(const change of [[tag,"智享版","20","0.251"],[tag,"智享版","20","0.247|0.251"],
      [tag,"智享版","20|21","0.247"],[tag,"智享版","21","0.247"],[tag,"智享版+","20","0.247"],[tag,"25款 智享版","20","0.247"],
      ["aws-raw-20260231T000000Z",...sample.slice(1)],["aws-raw-20991012T000000Z",...sample.slice(1)]]) {
    assert.ok(h.flagged(run(change)[1]),JSON.stringify(change));
  }
  assert.ok(h.flagged(run(sample,["懂车帝:0.247","0.251"])[1]));
  assert.ok(h.flagged(run(sample,["易车:0.247","汽车之家:0.251"])[1]));
  assert.ok(h.flagged(run(sample,undefined,{id:"995"})[1]));
  const metrics={schema:1,records:[{...record,dimensions:size,observedOn:"2026-10-14",
    url:"https://www.dongchedi.com/auto/params-carIds-990",values:{[field]:"0.251"}}]};
  assert.ok(h.flagged(run(sample,undefined,{}, {metrics})[1]));
});

test("an exact feature refresh keeps dated specifications separate from current equipment",()=>{
  const {hooks:h}=catalogueApp();
  const size={"长(mm)":"4560","宽(mm)":"1750","高(mm)":"1560"};
  const row={...rowWithoutStartup("汽车之家+易车",2026,"2026款 智享版"),...size,车款ID_汽车之家:"201",
    车款ID_易车:"990",能源类型:"纯电动","整备质量(kg)":"1650",自动大灯:"易车:●"};
  const record={source:"汽车之家",series:"测试车系",seriesId:"88",id:"201",year:"2026",name:"智享版",
    price:"20",sha256:"a".repeat(64),values:{...size,能源类型:"纯电动","整备质量(kg)":"1650",自动大灯:"○",远程启动:"●"}};
  const tag="aws-raw-20261015T091000Z",sample=[tag,"2026款 智享版","20",{远程启动:"×"}];
  function run(change={},batch=sample,trimIdentity) {
    h.state.conditionFeed={version:1,observedOn:"2026-10-12",records:[record]};
    h.state.marketFeed={"汽车之家|201|测试品牌|测试车系|2026":{filterReadings:batch,trimIdentity}};
    h.initializeRows([{...row,...change}]);
    return h.state.rows[0];
  }
  const r=run();
  for (const field of ["官方指导价","能源类型","长(mm)","高(mm)","整备质量(kg)"]) {
    const proof=h.profileMatches(r,field).get("汽车之家");
    assert.equal(proof.id,"201");
    assert.equal(proof.day,"2026-10-12");
  }
  const start=h.capabilityVerdict(r,"remote_start");
  assert.equal(start.negative,true);
  assert.equal(start.positive,false);
  assert.equal(start.facts[0].proof.day,"2026-10-15");
  assert.equal(h.capabilityVerdict(r,"auto_headlight").status,"单源提供");
  for (const change of [{"宽(mm)":""},{"高(mm)":"1500"},{能源类型:"汽油"},{官方指导价:"21万"},
      {车型名称:"2026款 智享改款版"}]) {
    assert.equal(h.profileMatches(run(change),"长(mm)"),undefined);
  }
  for (const [series,name] of [["89","智享版"],["88","畅享版"]]) {
    const other=[tag,series,name,"20","b".repeat(64)];
    assert.equal(h.profileMatches(run({},sample,other),"长(mm)"),undefined);
  }
  for (const bad of [{远程启动:"易车:●"},{},["●"],{任意字段:"●"}]) {
    assert.equal(h.profileMatches(run({},[...sample.slice(0,3),bad]),"长(mm)"),undefined);
  }
});

test("independent core evidence survives named list members without inferring unrelated features",()=>{
  const {hooks:h}=catalogueApp();
  const car=(source,fields)=>({...rowWithoutStartup(source,2026,"同款"),能源类型:"纯电动",...fields});
  const one=car("仅懂车帝",{远程启动:"标配",自动大灯:"标配",雨量感应式雨刷:"标配",胎压监测系统:"●",热泵空调:"是"});
  const two=car("仅易车",{远程控制功能:"车辆启动 / 空调控制",大灯功能:"高度调节|自动开闭|延时关闭",
    感应雨刷功能:"雨量感应式",胎压监测系统:"胎压显示",热泵空调:"●"});
  for (const batch of [[one,two],[two,one]]) {
    h.initializeRows(batch);
    const r=h.state.rows[0];
    assert.equal(h.state.rows.length,1);
    for(const id of ['remote_start','auto_headlight','rain_sensor_wiper','bev_heat_pump']) {
      const check=h.capabilityVerdict(r,id);
      assert.deepEqual(Array.from(check.sources).sort(),["懂车帝","易车"].sort(),id);
      assert.equal(check.status,"多源一致");
    }
    assert.equal(h.capabilityVerdict(r,"tire_pressure_display").sources.size,1);
  }
  const negative=car("仅易车",{自动头灯:"不支持"});
  for (const batch of [[one,negative],[negative,one]]) {
    h.initializeRows(batch);
    const r=h.state.rows[0];
    h.state.featureFilters.auto_headlight=true;
    assert.equal(h.capabilityVerdict(r,"auto_headlight").status,"冲突");
    assert.equal(h.conditionMatches(r,h.state.config.conditions.find(c=>c.id==="auto_headlight")),false);
  }
  const check=(field,value,id,expected)=>{
    const ctx=strictFilterContext(id);
    assert.equal(ctx.hooks.conditionMatches({[field]:value},ctx.condition),expected);
  };
  check("大灯功能","自动开闭|延时关闭","auto_headlight",true);
  check("大灯功能","自适应远近光|延时关闭","auto_headlight",false);
  check("手机App远程控制","车辆启动|不支持空调控制","remote_start",true);
  check("蓝牙/数字钥匙","蓝牙钥匙|不支持NFC钥匙","bluetooth_key",true);
  for(const [label,value] of [["钥匙远程启动空调","●"],["限制车辆启动的防盗模式","●"],
    ["TPMS直接式胎压报警","●"],["选装包 · 热泵空调","●"],["手机钥匙","NFC"],
    ["自动感应雨刷","●"],["大灯延迟关闭","●"],["手机APP远程控制","车窗控制"]]) {
    assert.equal(h.officialCapability(label,value),undefined);
  }
  assert.equal(h.officialCapability("发动机远程启动系统","○")[0],"remote_start");
  assert.equal(h.officialCapability("远程车控(含发动机启动)(有效期3年)","●")[0],"remote_start");
  assert.equal(h.officialCapability("远程车控(含发动机启动,服务有效期3年)","○")[0],"remote_start");
  assert.equal(h.officialCapability("远程车控(有效期3年)","●"),undefined);
  assert.equal(h.officialCapability("TPMS胎压监测","胎压显示")[0],"tire_pressure_display");
  assert.equal(h.officialCapability("钥匙类型","NFC钥匙×1 蓝牙钥匙 机械钥匙x1")[0],"bluetooth_key");
});

test("known remote-operation parents prove startup only through explicit start actions", () => {
  const { hooks, condition } = strictFilterContext("remote_start");
  const parents = ["远程控制", "远程操控", "远程控制功能", "手机远程控制"];
  parents.forEach((parent) => {
    [
      ["车门控制 / 车窗控制 / 车辆启动 / 充电管理 / 空调控制 / 车况查询/诊断", true],
      ["发动机启动", true], ["远程启动", true],
      ["车门控制 / 空调控制 / 车况查询/诊断", false],
      ["远程控制", false], ["支持", false], ["●", false],
      ["车辆启动|选装", true], ["车辆启动|不支持", false]
    ].forEach(([value, expected]) => {
      const input = Object.freeze(Object.assign(rowWithoutStartup("汽车之家", 2026, "已知远程操作父列"), { [parent]: value }));
      const before = JSON.stringify(input);
      hooks.initializeRows([input]);
      assert.equal(hooks.conditionMatches(hooks.state.rows[0], condition), expected, parent + ":" + value);
      assert.equal(JSON.stringify(input), before);
    });
    hooks.initializeRows([Object.assign(row("汽车之家", 2026, "启动否定"), { [parent]: "车辆启动", "远程启动": "不支持" })]);
    assert.equal(hooks.conditionMatches(hooks.state.rows[0], condition), false, "dedicated denial wins");
  });
  hooks.initializeRows([Object.assign(rowWithoutStartup("汽车之家", 2026, "营销文案"), { "销售说明": "车辆启动" })]);
  assert.equal(hooks.conditionMatches(hooks.state.rows[0], condition), false);
});

test("verified legacy source option groups stay out of the property inventory", () => {
  const { hooks } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  hooks.state.config = config;
  const skuRows = [
    { "车系": "英仕派", "安心舒享包PLUS": "○|选配", "座椅记忆": "驾驶位" },
    { "车系": "捷豹E-PACE", "安全控(驾驶辅助包)": "选配" },
    { "车系": "揽胜极光", "安全控(智能驾驶辅助包)": "360°全方位车身影像系统",
      "安全控(智能驾驶辅助包)_1": "自适应巡航ACC", "自适应巡航": "●" },
    { "车系": "熊猫", "安心驾控包": "选配", "安心驾控包_1": "ESP车身稳定控制系统",
      "安芯守护包": "选配", "安芯守护包_1": "宁德时代电池" },
    { "车系": "奥迪S4", "奥迪全方位辅助包 高端版": "选配", "品牌独有驾驶辅助功能": "●" },
  ];
  for (const name of ["安全控(驾驶辅助包)", "安全控(智能驾驶辅助包)", "安全控(智能驾驶辅助包)_1", "安心驾控包", "安心驾控包_1", "安心舒享包PLUS", "安芯守护包", "安芯守护包_1", "奥迪全方位辅助包 高端版"]) {
    assert.equal(hooks.shouldHideColumn(name, skuRows), true, name);
    assert.ok(skuRows.some((row) => Object.hasOwn(row, name)), name);
  }
  assert.equal(hooks.shouldHideColumn("自适应巡航",skuRows),true);
  for (const name of ["座椅记忆", "巡航系统", "品牌独有驾驶辅助功能"]) {
    assert.equal(hooks.shouldHideColumn(name, skuRows), false, name);
  }
});

test("legacy package descriptions reuse explicit same-series optional status", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = { hiddenByDefault: [], dropIfUniformPositive: [] };
  const sourceRows = [
    { "品牌": "哈弗", "车系": "哈弗大狗", "HWA高速智驾辅助包": "汽车之家:选配|易车:○" },
    { "品牌": "哈弗", "车系": "哈弗大狗", "HWA高速智驾辅助包_1": "高速领航、自动变道、前向横穿预警" },
    { "品牌": "大众", "车系": "迈腾PHEV", "前排按摩包": "选配" },
    { "品牌": "大众", "车系": "迈腾PHEV", "前排按摩包_1": "前排按摩、驾驶席记忆、老板键" },
    { "品牌": "大众", "车系": "迈腾PHEV", "老板键": "○" },
    { "品牌": "甲", "车系": "示例", "稀有辅助包": "○" },
    { "品牌": "乙", "车系": "示例", "稀有辅助包_1": "其它品牌的独立功能说明" },
    { "品牌": "甲", "车系": "其他", "底盘增强包": "●" },
    { "品牌": "甲", "车系": "其他", "底盘增强包_1": "明确标配的功能说明" },
    { "品牌": "甲", "车系": "其他", "高速辅助": "选配", "高速辅助_1": "持续保持车道" }
  ];
  for (const name of ["HWA高速智驾辅助包_1", "前排按摩包_1"]) {
    assert.equal(hooks.shouldHideColumn(name, sourceRows), true, name);
  }
  for (const name of ["稀有辅助包_1", "底盘增强包_1", "高速辅助_1", "老板键"]) {
    assert.equal(hooks.shouldHideColumn(name, sourceRows), false, name);
  }
});

test("manufacturer-named option packages and seat variants stay out of displayed columns", () => {
  const { hooks } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  hooks.state.config = config;
  const optional = {
    "AMG 动态增强版组件": "选配",
    "科技增强组件_2": "○ 3900元",
    "魏斯阿赫组件": "选配",
    "M碳纤维外装组件": "○",
    "M碳纤维外观组件": "○|选配",
    "前排M碳纤维桶形座椅": "○",
  };
  const row = { "车系": "验证车系", ...optional, "座椅记忆": "驾驶位", "方向盘记忆": "●" };
  for (const name of Object.keys(optional)) {
    assert.equal(hooks.shouldHideColumn(name, [row]), true, name);
    assert.equal(row[name], optional[name]);
  }
  assert.equal(hooks.shouldHideColumn("座椅记忆", [row]), false);
  assert.equal(hooks.shouldHideColumn("方向盘记忆", [row]), true);
  assert.equal(hooks.shouldHideColumn("方向盘功能", [row]), false);
});

test("conflicting native and generic IDs on single-source rows expose no source link", () => {
  const { hooks, elements } = loadAppForTest();
  hooks.initializeRows([{
    ...row("仅汽车之家", 2026, "冲突来源车款"),
    "车款ID": "77823", "车款ID_汽车之家": "77981",
  }]);
  assert.equal(hooks.state.rows.length, 1);
  hooks.renderTableBody(hooks.state.rows);
  const details = descendants(elements.get("tableBody")).find(node => node.className === "sku-details");
  details.open = true;
  details.dispatch("toggle");
  assert.equal(descendants(details).filter(node => node.tagName === "A").length, 0);
  assert.ok(descendants(details).some(node => node.textContent === "汽车之家 · 暂无可确认的车款链接"));
});

test("verified cockpit variant names become numeric attributes with equipment status", () => {
  const { hooks } = loadAppForTest();
  const input = [
    {"35.4英寸4K一体远端屏": "懂车帝:●|易车:标配", "中控屏幕尺寸": "15.6"},
    {"48 英寸 Skyline 数字天际线": "●", "远端屏尺寸(in)": "48.0"},
    {"40W外置扬声器": "汽车之家:●", "扬声器数量": "25"},
    {"40W外置扬声器": "○ 2000元", "未核验的60W扬声器": "●"},
    {"40W外置扬声器": "汽车之家:●|易车:不支持"},
  ];
  const out = hooks.normalizeRowColumns(input);
  assert.equal(out[0]["远端屏尺寸(in)"], "懂车帝:35.4|易车:35.4");
  assert.equal(out[0]["中控屏幕尺寸"], "15.6");
  assert.equal(out[1]["远端屏尺寸(in)"], "48.0");
  assert.equal(out[2]["外置扬声器功率(W)"], "汽车之家:40");
  assert.equal(out[2]["扬声器数量"], "25");
  assert.equal(out[3]["40W外置扬声器"], "○ 2000元");
  assert.equal(out[3]["未核验的60W扬声器"], "●");
  assert.equal(out[4]["外置扬声器功率(W)"], undefined);
  assert.equal(out[4]["40W外置扬声器"], "汽车之家:●|易车:不支持");
  assert.equal(input[0]["35.4英寸4K一体远端屏"], "懂车帝:●|易车:标配");
  assert.equal(out[0]["35.4英寸4K一体远端屏"], undefined);
  assert.equal(out[1]["48 英寸 Skyline 数字天际线"], undefined);
  assert.equal(out[2]["40W外置扬声器"], undefined);
});

test("verified MONA catalog pair retains both links and rejects identity drift", () => {
  const { hooks, elements } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  const pair = hooks.state.config.verifiedCatalogSkuPairs.find(item => item.autohomeId === "79491");
  const fields = { "车系": pair.autohomeSeries, "品牌": pair.brand,
    "官方指导价": "16.48万", "上市时间": "2026-10-29" };
  const left = { ...row("仅汽车之家", 2027, pair.autohomeName), ...fields, "车系ID": "8662",
    "车款ID": "79491", "车款ID_汽车之家": "79491", "能源类型": "纯电动", "纯电续航(km)": "CLTC:635" };
  const right = { ...row("仅懂车帝", 2027, pair.dongchediName), ...fields, "车系ID": "26149",
    "懂车帝车型ID": "263234", "上市时间": "2026.10", "纯电续航(km)": "0" };
  hooks.initializeRows([left, right]);
  assert.equal(hooks.state.rows.length, 1);
  assert.equal(hooks.state.rows[0]["交叉核验"], "双源核验");
  hooks.renderTableBody(hooks.state.rows);
  const details = descendants(elements.get("tableBody")).find(node => node.className === "sku-details");
  details.open = true;
  details.dispatch("toggle");
  assert.deepEqual(descendants(details).filter(node => node.tagName === "A").map(node => node.href).sort(), [
    "https://car.autohome.com.cn/config/spec/79491.html",
    "https://www.dongchedi.com/auto/params-carIds-263234",
  ]);
  for (const changed of [
    { "车型名称": "纯电 635 Ultra SE" }, { "上市时间": "2026.11" }, { "车系ID": "26349" },
    { "官方指导价": "17.68万" }, { "能源类型": "增程式" }, { "纯电续航(km)": "CLTC:535" },
    { "车款ID_懂车帝": "263231" },
  ]) {
    hooks.initializeRows([left, { ...right, ...changed }]);
    assert.equal(hooks.state.rows.length, 2, JSON.stringify(changed));
  }
});


test("stock and per-provider sale conflicts override a stale on-sale summary in either order", () => {
  const {hooks}=loadAppForTest();
  const base = {...row("汽车之家",2026,"同车款库存"), "上市时间":"2026.01"};
  const active = {...base, "上市状态":"在售", "上市状态_汽车之家":"在售"};
  const stock = {...base, "上市状态_汽车之家":"停产在售"};
  for (const records of [[active, stock], [stock, active]]) {
    hooks.initializeRows(records);
    assert.equal(hooks.state.rows.length, 1);
    assert.ok(hooks.state.rows[0]["上市状态_汽车之家"].split("|").includes("停产在售"));
    assert.equal(hooks.getFilteredRows().length, 0);
    hooks.state.saleScope="all";
    assert.equal(hooks.getFilteredRows().length, 1);
    hooks.state.saleScope="onSale";
  }
  const combined = {...active, "数据来源":"汽车之家+懂车帝", "上市状态_懂车帝":"停售"};
  hooks.initializeRows([combined, {...base, "车型名称":"可售", "上市状态":"在售", "上市状态_汽车之家":"-"}]);
  assert.deepEqual(Array.from(hooks.getFilteredRows(), row=>row["车型名称"]), ["可售"]);
});

test("SPU card SKU titles strip redundant series prefix, unify leading year, and align within-SPU km units", () => {
  const { elements, hooks } = loadAppForTest();
  hooks.initializeRows([
    Object.assign(row("仅汽车之家", 2026, "红旗天工05 2026款 650 Max版"), {
      "品牌": "红旗", "车系": "红旗天工05", "能源类型": "纯电动", "官方指导价": "17.18万", "纯电续航(km)": "CLTC:650"
    }),
    Object.assign(row("仅易车", 2026, "26款 750km 长续航版"), {
      "品牌": "红旗", "车系": "红旗天工05", "能源类型": "纯电动", "官方指导价": "18.58万", "纯电续航(km)": "CLTC:750"
    }),
    Object.assign(row("仅易车", 2026, "26款 850km 极充性能版"), {
      "品牌": "红旗", "车系": "红旗天工05", "能源类型": "纯电动", "官方指导价": "22.28万", "纯电续航(km)": "CLTC:850"
    }),
    Object.assign(row("仅汽车之家", 2025, "宋L EV 2025款 智驾版 662km 激光雷达卓越型"), {
      "品牌": "比亚迪", "车系": "宋L EV", "能源类型": "纯电动", "官方指导价": "22.58万", "纯电续航(km)": "CLTC:662"
    }),
    Object.assign(row("懂车帝+易车", 2025, "2025款 智驾版 602km 四驱激光雷达型"), {
      "品牌": "比亚迪", "车系": "宋L EV", "能源类型": "纯电动", "官方指导价": "24.98万", "纯电续航(km)": "CLTC:602"
    }),
    Object.assign(row("懂车帝+易车", 2026, "2026款 625 后驱Max"), {
      "品牌": "小鹏汽车", "车系": "小鹏G9", "能源类型": "纯电动", "官方指导价": "24.88万", "纯电续航(km)": "CLTC:625"
    }),
    Object.assign(row("懂车帝+易车", 2026, "2026款 725 后驱Max"), {
      "品牌": "小鹏汽车", "车系": "小鹏G9", "能源类型": "纯电动", "官方指导价": "25.88万", "纯电续航(km)": "CLTC:725"
    }),
    Object.assign(row("汽车之家+懂车帝+易车", 2026, "小鹏G9 2026款 680 四驱 Max"), {
      "品牌": "小鹏汽车", "车系": "小鹏G9", "能源类型": "纯电动", "官方指导价": "27.88万", "纯电续航(km)": "CLTC:680"
    }),
    Object.assign(row("仅汽车之家", 2026, "途昂Pro 450TSI 四驱纵横版"), {
      "品牌": "大众", "车系": "途昂", "能源类型": "汽油", "官方指导价": "29.90万"
    }),
  ]);
  const groups = hooks.groupRowsBySeries(hooks.getFilteredRows());
  groups.forEach((g) => hooks.state.expandedSeries.add(g.key));
  hooks.renderCards(groups);
  const bySeries = new Map();
  elements.get("cardList").children.forEach((card) => {
    const seriesTitle = card.children[0].children[0].textContent;
    const skuTitles = Array.from(card.children[2].children, (item) => item.children[0].children[0].textContent);
    bySeries.set(seriesTitle, skuTitles);
  });
  assert.deepEqual(bySeries.get("红旗天工05"), [
    "2026款 650km Max版",
    "2026款 750km 长续航版",
    "2026款 850km 极充性能版",
  ]);
  assert.deepEqual(bySeries.get("宋L"), [
    "2025款 智驾版 662km 激光雷达卓越型",
    "2025款 智驾版 602km 四驱激光雷达型",
  ]);
  assert.deepEqual(bySeries.get("小鹏G9"), [
    "2026款 625 后驱Max",
    "2026款 725 后驱Max",
    "2026款 680 四驱 Max",
  ]);
  assert.deepEqual(bySeries.get("途昂"), [
    "2026款 途昂Pro 450TSI 四驱纵横版",
  ]);
});

test("curb_weight core condition defaults to <= 2200 kg and filters multi-source weights safely", () => {
  const { elements, hooks } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "../docs/filter_conditions.json"), "utf8"));
  hooks.state.config = config;
  const base = (name, weight) => {
    const item = Object.assign(row("仅懂车帝", 2026, name), {
      "百公里加速(s)": "5.5",
      "最高车速(km/h)": "200",
      "纯电续航(km)": "500",
      "最小转弯半径": "5.2",
      "能源类型": "纯电动",
      "驱动方式": "双电机四驱",
      "长x宽x高(mm)": "4800x1900x1450"
    });
    if (weight !== undefined) { item["整备质量(kg)"] = weight; }
    config.conditions.filter((c) => ["feature", "pagesFeature"].includes(c.type)).forEach((c) => {
      item[c.fields[0]] = c.requireKeyword ? c.keywords[0] : "支持";
    });
    return item;
  };
  hooks.initializeRows([
    base("轻盈版", "1850"),
    base("临界版", "2200"),
    base("超重版", "2201"),
    base("冲突超重版", "汽车之家:1950|懂车帝:2250"),
    base("缺失质量版", undefined),
  ]);
  hooks.renderEverything();
  assert.deepEqual(Array.from(hooks.getFilteredRows(), (item) => item["车型名称"]), ["轻盈版", "临界版"]);
  const tags = elements.get("selectedTags").children.map((tag) => tag.textContent);
  assert.ok(tags.includes("整备质量 ≤2200"));
});

test("equipment coverage counts effective cells once and keeps unbranded evidence out of the brand count", () => {
  const { hooks } = loadAppForTest();
  const rows = [
    { "品牌": "甲", "舒适照明": "○|○" },
    { "品牌": "乙", "舒适照明": "未知" },
    { "品牌": "丙", "舒适照明": "不支持" }
  ];
  const hidden = (...extra) => hooks.isEquipmentColumn("舒适照明", rows.concat(extra));
  assert.equal(hidden(), false, "repeated signals in one cell give only one observation");
  const second = { "品牌": "乙", "舒适照明": "○" };
  const unbranded = { "品牌": "-", "舒适照明": "○" };
  assert.equal(hidden(second), true, "only two brands have usable options");
  assert.equal(hidden(second, { "品牌": "丙", "舒适照明": "○" }), false);
  assert.equal(hidden(unbranded), true, "unbranded cells still contribute");
  assert.equal(hidden(second, unbranded), true, "a missing brand does not create a third brand");
  assert.equal(hidden(second, { "舒适照明": "●" }), false, "standard evidence vetoes option-only");
});

test("equipment coverage counts brand aliases once across standard and optional reports", () => {
  const { hooks } = loadAppForTest();
  const rows = [
    { "品牌": "小鹏", "双色轮圈": "○" },
    { "品牌": "小鹏汽车", "双色轮圈": "●" },
    { "品牌": "乙", "双色轮圈": "●" },
    { "品牌": "丙", "双色轮圈": "未知" },
    { "品牌": "-", "双色轮圈": "○" }
  ];
  assert.equal(hooks.isEquipmentColumn("双色轮圈", rows), true, "only two distinct brands report the feature");
  const third = { "品牌": "丙", "双色轮圈": "○" };
  assert.equal(hooks.isEquipmentColumn("双色轮圈", rows.concat(third)), false);
  assert.equal(hooks.isEquipmentColumn("双色轮圈", [third, ...rows]), false);
});

test("equipment coverage keeps the visibility rule for columns with only missing reports", () => {
  const { hooks } = loadAppForTest();
  const rows = [
    { "品牌": "甲", "舒适照明": "未知" },
    { "品牌": "乙", "舒适照明": "不支持" },
    { "品牌": "丙", "舒适照明": "—" }
  ];
  assert.equal(hooks.isEquipmentColumn("舒适照明", rows.slice(0, 2)), false);
  assert.equal(hooks.isEquipmentColumn("舒适照明", rows), true);
  hooks.state.config = { defaultVisibleColumns: ["舒适照明"] };
  assert.equal(hooks.isEquipmentColumn("舒适照明", rows), false);
});

test("value-as-header cleanup folds paren values and hides low-brand option/package leaks while preserving real specs", () => {
  const { hooks } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "../docs/filter_conditions.json"), "utf8"));
  hooks.state.config = config;
  const rows = [
    {
      ...row("汽车之家", 2026, "样车A"),
      "品牌": "品牌甲",
      "车系": "车系甲",
      "车内氛围灯": "多色",
      "车内氛围灯(7色)": "●",
      "音响品牌": "Bose",
      "音响品牌(JBL)": "支持",
      "上坡辅助": "标配",
      "上坡辅助(HAC)": "支持",
      "7座 2-2-3布局+二排座椅加热及通风_1": "7座布局、二排航空座椅、三排座椅加热",
      "奥迪专享黑光包_2": "○ 2000元",
      "19英寸AMG双五辐轻合金车轮": "○|选配",
      "前排座椅通风、加热": "前排座椅通风、加热",
      "气罐容积(L)": "90",
      "氢气装载量(kg)": "3.99",
      "电控系统质保": "首任车主终身质保",
      "坦克转弯": "支持"
    },
    {
      ...row("汽车之家", 2026, "样车B"),
      "品牌": "品牌乙",
      "车系": "车系乙",
      "坦克转弯": "●"
    },
    {
      ...row("汽车之家", 2026, "样车C"),
      "品牌": "品牌丙",
      "车系": "车系丙",
      "坦克转弯": "支持"
    }
  ];
  hooks.initializeRows(rows);
  const cols = hooks.state.columns;
  assert.equal(hooks.state.rows[0]["车内氛围灯"], "多色|7色");
  assert.equal(hooks.state.rows[0]["音响品牌"], "BOSE|JBL");
  for (const hiddenCol of [
    "车内氛围灯(7色)",
    "音响品牌(JBL)",
    "上坡辅助(HAC)",
    "7座 2-2-3布局+二排座椅加热及通风_1",
    "奥迪专享黑光包_2",
    "19英寸AMG双五辐轻合金车轮",
    "前排座椅通风、加热"
  ]) {
    assert.equal(cols.includes(hiddenCol), false, hiddenCol);
  }
  for (const keptCol of ["气罐容积(L)", "氢气装载量(kg)", "首任车主电控系统质保", "特色掉头技术", "车内氛围灯", "音响品牌", "上坡辅助"]) {
    assert.equal(cols.includes(keptCol), true, keptCol);
  }
});

test("table mode condenses identity fields, uses compact numeric range columns and supports collapsing side column", () => {
  const { elements, hooks, flushFrames } = loadAppForTest();
  hooks.state.config.conditions = [];
  hooks.state.config.defaultVisibleColumns = ["品牌", "车系", "年款", "官方指导价", "车型名称"];
  hooks.initializeRows([
    Object.assign(row("汽车之家", 2026, "2026款 650 Max版"), { "品牌": "红旗", "车系": "红旗天工05", "官方指导价": "17.18万" })
  ]);
  elements.get("tableMode").dispatch("click");
  hooks.renderEverything();
  flushFrames();

  assert.equal(hooks.tableColumnWidthClass("品牌"), "col-compact-brand");
  assert.equal(hooks.tableColumnWidthClass("车系"), "col-compact-series");
  assert.equal(hooks.tableColumnWidthClass("年款"), "col-compact-range");
  assert.equal(hooks.tableColumnWidthClass("官方指导价"), "col-compact-range");
  assert.equal(hooks.tableColumnWidthClass("车型名称"), "");

  const headRows = elements.get("tableHead").children;
  const titleCells = headRows[2].children;
  const filterCells = headRows[3].children;
  assert.equal(titleCells.length,2);
  assert.equal(filterCells.length,2);
  const bodyCells = elements.get("tableBody").children[0].children;
  assert.equal(bodyCells.length,2);
  const price=Array.from(hooks.visibleResultColumns()).indexOf("官方指导价");
  for(const cells of [titleCells,filterCells,bodyCells])assert.equal(cells[price].className,"col-compact-range");
  assert.deepEqual(Array.from(hooks.visibleResultColumns()).sort(),["官方指导价","车型名称"].sort());

  assert.equal(elements.get("columnPanelBody").hidden, false);
  elements.get("toggleColumnPanel").dispatch("click");
  assert.equal(elements.get("columnPanelBody").hidden, true);
  elements.get("toggleColumnPanel").dispatch("click");
  assert.equal(elements.get("columnPanelBody").hidden, false);

  assert.equal(elements.get("sidePanel").hidden, false);
  elements.get("toggleSidePanel").dispatch("click");
  assert.equal(elements.get("sidePanel").hidden, true);
  assert.equal(elements.get("toggleSidePanel").getAttribute("aria-expanded"), "false");
  assert.equal(elements.get("toggleSidePanel").textContent, "展开侧栏");
  assert.ok(String(elements.get("workspace").className).split(/\s+/).includes("side-panel-collapsed"));

  elements.get("centerMode").dispatch("click");
  assert.equal(elements.get("sidePanel").hidden, false);
  elements.get("tableMode").dispatch("click");
  assert.equal(elements.get("sidePanel").hidden, true);

  elements.get("toggleSidePanel").dispatch("click");
  assert.equal(elements.get("sidePanel").hidden, false);
  assert.equal(elements.get("toggleSidePanel").textContent, "隐藏侧栏");
});

test("single-brand option leaks, bundle packages, boolean ghost units, and synonym aliases resolve cleanly", () => {
  const { hooks } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "../docs/filter_conditions.json"), "utf8"));
  hooks.state.config = config;
  const rows = [
    {
      ...row("汽车之家", 2026, "样车甲"),
      "品牌": "品牌甲",
      "车系": "车系甲",
      "家用充电桩": "●",
      "电池能量(kWh)": "80",
      "系统综合功率(kW)": "265",
      "仪表屏幕刷新率[Hz]": "●",
      "中控下屏幕分辨率[px]": "●",
      "屏幕刷新率[Hz]": "60",
      "智能触控钥匙": "○",
      "激光雷达数量(2)": "○",
      "涉水雷达×3": "●",
      "尊贵内饰组件增强版": "上下两部分由 nappa 皮革包覆的仪表板",
      "360°全景透明影像系统_2": "●",
      "充电峰值电压(V)": "800"
    },
    {
      ...row("懂车帝", 2026, "样车乙"),
      "品牌": "品牌乙",
      "车系": "车系乙",
      "charging_pile": "● 标配",
      "battery_capacity": "95",
      "system_power": "300",
      "仪表屏幕刷新率[Hz]": "●"
    },
    {
      ...row("易车", 2026, "样车丙"),
      "品牌": "品牌丙",
      "车系": "车系丙",
      "屏幕刷新率[Hz]": "90",
      "气罐容积(L)": "90"
    },
    ...["丁", "戊", "己", "庚", "辛", "壬", "癸"].map((b) => ({
      ...row("汽车之家", 2026, `样车${b}`),
      "品牌": `品牌${b}`,
      "车系": `车系${b}`
    }))
  ];
  hooks.initializeRows(rows);
  const cols = hooks.state.columns;
  assert.equal(hooks.state.rows[1]["家用充电桩"], "● 标配");
  assert.equal(hooks.state.rows[1]["电池能量(kWh)"], "95");
  assert.equal(hooks.state.rows[1]["系统综合功率(kW)"], "300");
  for (const hiddenCol of [
    "charging_pile",
    "battery_capacity",
    "system_power",
    "仪表屏幕刷新率[Hz]",
    "仪表屏幕刷新率(Hz)",
    "中控下屏幕分辨率[px]",
    "智能触控钥匙",
    "激光雷达数量(2)",
    "涉水雷达×3",
    "尊贵内饰组件增强版",
    "360°全景透明影像系统_2"
  ]) {
    assert.equal(cols.includes(hiddenCol), false, hiddenCol);
  }
  for (const keptCol of ["家用充电桩", "电池能量(kWh)", "系统综合功率(kW)", "屏幕刷新率(Hz)", "充电峰值电压(V)", "气罐容积(L)"]) {
    assert.equal(cols.includes(keptCol), true, keptCol);
  }
});

test("catalog single-brand presence leaks and nit ghost units hide while columnHierarchy nests children and grandchildren", () => {
  const { hooks, elements } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "../docs/filter_conditions.json"), "utf8"));
  // Ensure 3-level nesting works via columnHierarchy within same taxonomy section
  const baseBatteryChildren = (config.columnHierarchy && config.columnHierarchy["电池能量(kWh)"]) || [];
  const baseFastChargeChildren = (config.columnHierarchy && config.columnHierarchy["快充功能"]) || [];
  config.columnHierarchy = {
    ...config.columnHierarchy,
    "快充功能": baseFastChargeChildren.filter((col) => col !== "高压平台(V)"),
    "电池能量(kWh)": baseBatteryChildren.filter((col) => col !== "高压快充" && col !== "高压平台(V)").concat(["高压平台(V)"]),
    "高压平台(V)": ["高压快充"]
  };
  hooks.state.config = config;
  const rows = [
    {
      ...row("汽车之家", 2026, "样车1"),
      "品牌": "品牌1",
      "车系": "车系1",
      "电池能量(kWh)": "80",
      "高压平台(V)": "800",
      "高压快充": "支持",
      "副驾屏幕亮度[nit]": "800",
      "氛围灯亮度[nit]": "●",
      "屏幕亮度[nit]": "800",
      "原地掉头": "●",
      "单一品牌营销套件X": "●",
      "前轮胎规格尺寸": "245/45 R20"
    },
    ...["2", "3", "4", "5", "6", "7", "8", "9", "10"].map((idx) => ({
      ...row("懂车帝", 2026, `样车${idx}`),
      "品牌": `品牌${idx}`,
      "车系": `车系${idx}`,
      "屏幕亮度[nit]": "1000"
    }))
  ];
  hooks.initializeRows(rows);
  const cols = hooks.state.columns;
  assert.equal(cols.includes("氛围灯亮度[nit]"), false);
  assert.equal(cols.includes("单一品牌营销套件X"), false);
  assert.equal(cols.includes("副驾屏幕亮度[nit]"), true);
  assert.equal(cols.includes("屏幕亮度[nit]"), true);
  assert.equal(cols.includes("原地掉头"), false);
  assert.equal(cols.includes("特色掉头技术"), true);
  assert.equal(cols.includes("前轮胎规格"), true);
  assert.equal(cols.includes("前轮胎规格尺寸"), false);

  hooks.renderColumnList();
  const columnList = elements.get("columnList");
  const allLabels = [];
  function collectLabels(node) {
    if (!node) { return; }
    if (node.tagName === "LABEL") { allLabels.push(node); }
    (node.children || []).forEach(collectLabels);
  }
  collectLabels(columnList);
  const labelMap = new Map(allLabels.map((lbl) => [lbl.children[1].textContent, lbl]));
  assert.equal(labelMap.get("高压平台(V)").classList.contains("column-sub-item"), true);
  assert.equal(labelMap.get("高压平台(V)").dataset.hierarchyDepth, "1");
  assert.equal(labelMap.get("高压快充").classList.contains("column-sub-item"), true);
  assert.equal(labelMap.get("高压快充").classList.contains("column-sub-item-deep"), true);
  assert.equal(labelMap.get("高压快充").dataset.hierarchyDepth, "2");
  const names = allLabels.map((lbl) => lbl.children[1].textContent);
  const parentIdx = names.indexOf("电池能量(kWh)");
  const childIdx = names.indexOf("高压平台(V)");
  const grandIdx = names.indexOf("高压快充");
  assert.equal(parentIdx !== -1 && childIdx === parentIdx + 1 && grandIdx === childIdx + 1, true);
});

test("deep columnHierarchy enforces logical necessity, consolidates synonyms, and aligns taxonomy sections", () => {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  const { hooks, elements } = loadAppForTest();
  hooks.state.config = config;

  // 1. Structural invariants across full columnAliases & columnHierarchy
  const aliasKeys = new Set(Object.keys(config.columnAliases || {}));
  const aliasSourceToCanon = new Map();
  for (const [canon, sources] of Object.entries(config.columnAliases || {})) {
    for (const src of sources) {
      assert.equal(aliasKeys.has(src), false, `2-hop alias chain found for ${src}`);
      assert.equal(aliasSourceToCanon.has(src), false, `Duplicate alias source ${src}`);
      aliasSourceToCanon.set(src, canon);
    }
  }
  const parentOf = new Map();
  for (const [parent, children] of Object.entries(config.columnHierarchy || {})) {
    assert.equal(aliasSourceToCanon.has(parent), false, `Hierarchy parent ${parent} is an alias source`);
    const pp = hooks.columnPath(parent);
    for (const child of children) {
      assert.equal(aliasSourceToCanon.has(child), false, `Hierarchy child ${child} is an alias source`);
      assert.equal(parentOf.has(child), false, `Duplicate hierarchy parent for ${child}`);
      parentOf.set(child, parent);
      const cp = hooks.columnPath(child);
      assert.equal(pp.id, cp.id, `Cross-section hierarchy mismatch: ${parent} (${pp.id}) -> ${child} (${cp.id})`);
    }
  }
  for (const node of parentOf.keys()) {
    let cur = node;
    const seen = new Set();
    while (parentOf.has(cur)) {
      assert.equal(seen.has(cur), false, `Cycle detected at ${cur}`);
      seen.add(cur);
      cur = parentOf.get(cur);
    }
  }

  // 2. Logical ADAS & NOA rules + merged parking/surround-view/lane-keeping
  assert.equal(aliasSourceToCanon.get("车道保持(LKAS)"), "车道保持辅助系统");
  assert.equal(aliasSourceToCanon.get("自动泊车入位"), "自动泊车");
  assert.equal(aliasSourceToCanon.get("辅助泊车入位"), "自动泊车");
  assert.equal(aliasSourceToCanon.get("透明底盘/540°影像"), "底盘透视");
  assert.equal(aliasSourceToCanon.get("透明底盘_540度影像"), "底盘透视");
  assert.equal(parentOf.get("车道居中保持"), "车道保持辅助系统");
  assert.equal(parentOf.get("NOA城市领航"), "导航辅助驾驶");
  assert.deepEqual(config.columnHierarchy["NOA城市领航"] || [], []);
  for (const prereq of ["高速辅助驾驶", "自动变道辅助", "匝道自动驶出/入", "窄路辅助", "亚米级高精定位系统"]) {
    assert.notEqual(parentOf.get(prereq), "NOA城市领航", `${prereq} must not be under NOA城市领航`);
  }

  // 3. Reassigned major/minor taxonomy placements
  assert.equal(hooks.columnPath("轮圈材质").major, "底盘与操控");
  assert.equal(hooks.columnPath("双色车身").major, "外部/防盗");
  assert.equal(hooks.columnPath("电动吸合车门").major, "外部/防盗");
  assert.equal(hooks.columnPath("信号灯识别").id, "assist/navigation");
  assert.equal(hooks.columnPath("电驱系统质保").id, "basic/ownership");
  assert.equal(hooks.columnPath("电控系统质保").id, "basic/ownership");
  assert.equal(hooks.columnPath("零整比来源明细").id, "basic/ownership");
  assert.equal(hooks.columnPath("车载空气净化器").id, "interior/climate");
  assert.equal(hooks.columnPath("车载冰箱功能").id, "interior/convenience");
  assert.equal(hooks.columnPath("外后视镜记忆").id, "glass/mirrors");
  assert.equal(hooks.columnPath("电子外后视镜显示屏").id, "glass/mirrors");

  // 4. End-to-end rendering of 车道保持辅助系统 -> 车道居中保持 and 自动泊车 -> 遥控泊车 -> 遥控移动车辆
  const sampleRows = [
    ...Array.from({ length: 2 }, (_, i) => ({
      ...row("汽车之家", 2026, `样本A${i}`),
      "品牌": `品牌${i + 1}`,
      "车系": `车系${i + 1}`,
      "车道保持(LKAS)": "●",
      "车道居中保持": "●",
      "自动泊车入位": "●",
      "遥控泊车": "●",
      "遥控移动车辆": "●",
      "高速辅助驾驶": "●",
      "NOA城市领航": "●"
    })),
    {
      ...row("懂车帝", 2026, "样本B"),
      "品牌": "品牌3",
      "车系": "车系3",
      "辅助泊车入位": "标配"
    }
  ];
  hooks.initializeRows(sampleRows);
  hooks.renderColumnList();
  const labels = [];
  (function walk(n) {
    if (!n) { return; }
    if (n.tagName === "LABEL") { labels.push(n); }
    (n.children || []).forEach(walk);
  }(elements.get("columnList")));
  const labelMap = new Map(labels.map((lbl) => [lbl.children[1].textContent, lbl]));
  assert.equal(labelMap.get("车道居中保持").dataset.hierarchyDepth, "1");
  assert.equal(labelMap.get("NOA城市领航").dataset.hierarchyDepth, "1");
  assert.equal(labelMap.get("遥控泊车").dataset.hierarchyDepth, "1");
  assert.equal(labelMap.get("遥控移动车辆").dataset.hierarchyDepth, "2");
  assert.equal(labelMap.has("车道保持(LKAS)"), false);
  assert.equal(labelMap.has("自动泊车入位"), false);
  assert.equal(labelMap.has("辅助泊车入位"), false);
});

test("turning_radius and drag_coefficient defaults apply allowMissing semantics and concise tags", () => {
  const { elements, hooks } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "../docs/filter_conditions.json"), "utf8"));
  hooks.state.config = config;
  const makeCar = (name, radius, cd) => {
    const item = Object.assign(row("仅懂车帝", 2026, name), {
      "百公里加速(s)": "5.5",
      "最高车速(km/h)": "200",
      "纯电续航(km)": "500",
      "整备质量(kg)": "1900",
      "能源类型": "纯电动",
      "驱动方式": "双电机四驱",
      "长x宽x高(mm)": "4800x1900x1450"
    });
    if (radius !== undefined) { item["最小转弯半径(m)"] = radius; }
    if (cd !== undefined) { item["风阻系数(Cd)"] = cd; }
    config.conditions.filter((c) => ["feature", "pagesFeature"].includes(c.type)).forEach((c) => {
      item[c.fields[0]] = c.requireKeyword ? c.keywords[0] : "支持";
    });
    return item;
  };
  hooks.initializeRows([
    makeCar("小半径缺风阻", "5.4|5.4m", "-"),
    makeCar("临界半径低风阻", "5.7m", "0.24"),
    makeCar("风阻不可解析", "5.3", "待核实文本"),
    makeCar("风阻过高", "5.3", "0.28"),
    makeCar("转弯半径过大", "5.8|5.8m", "0.22"),
    makeCar("缺少转弯半径", undefined, "0.21"),
  ]);
  hooks.renderEverything();
  assert.deepEqual(
    Array.from(hooks.getFilteredRows(), (item) => item["车型名称"]),
    ["小半径缺风阻", "临界半径低风阻", "缺少转弯半径"]
  );
  const tags = elements.get("selectedTags").children.map((tag) => tag.textContent);
  assert.ok(tags.includes("转弯半径 ≤5.7(含空值)"));
  assert.ok(tags.includes("风阻系数 ≤0.25(含空值)"));
});

test("normalizeDisplayValues deduplicates cross-source suspension, shifter, unit, and positive markers safely", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = { conditions: [], hiddenByDefault: [], defaultVisibleColumns: [] };
  const input = [
    Object.assign(row("懂车帝", 2026, "样车1"), {
      "前悬挂形式": "懂车帝:双叉臂式独立悬挂|易车:双叉臂式独立悬架",
      "后悬挂形式": "懂车帝:多连杆式独立悬挂|易车:五连杆式独立悬架",
      "前轮胎规格": "懂车帝:245/50 R20|易车:●",
      "换挡形式": "懂车帝:电子怀挡换挡|易车:电子式怀挡换挡",
      "最小转弯半径": "5.7|5.7m",
      "扬声器数量": "6喇叭|6",
      "经销商参考价": "13.98万|13.98万起",
      "上坡辅助": "汽车之家:●|支持",
      "陡坡缓降": "标配",
      "雨量感应式雨刷": "支持",
      "家用充电桩": "● 标配",
      "热泵空调": "懂车帝:标配|易车:选装"
    })
  ];
  hooks.state.publishedRawRows = input;
  hooks.initializeRows(input);
  const disp = hooks.state.rows[0];
  assert.equal(disp["前悬挂形式"], "双叉臂式独立悬架");
  assert.equal(disp["后悬挂形式"], "五连杆式独立悬架");
  assert.equal(disp["前轮胎规格"], "245/50 R20");
  assert.equal(disp["换挡形式"], "电子怀挡换挡");
  assert.equal(disp["最小转弯半径(m)"], 5.7);
  assert.equal(disp["扬声器数量"], "6");
  assert.equal(disp["经销商参考价"], "13.98万");
  assert.equal(disp["上坡辅助"], "●");
  assert.equal(disp["陡坡缓降"], "●");
  assert.equal(disp["感应雨刷方式"], "雨量感应式");
  assert.equal(disp["家用充电桩"], "● 标配");
  assert.equal(disp["热泵空调"], "懂车帝:标配|易车:选装");
  assert.equal(hooks.state.publishedRawRows[0]["后悬挂形式"], "懂车帝:多连杆式独立悬挂|易车:五连杆式独立悬架");
});

test("range filters update results on every repeated toggle and applyFilterRefresh syncs DOM controls", () => {
  const { elements, hooks } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  hooks.state.config.conditions = hooks.state.config.conditions.map((c) => Object.assign({}, c, {
    defaultEnabled: c.id === "turning_radius" || c.type === "range" ? c.defaultEnabled : false
  }));
  const makeCar = (name, radius) => Object.assign(row("仅懂车帝", 2026, name), {
    "官方指导价": "15.00万",
    "百公里加速(s)": "5.5",
    "纯电续航(km)": "500",
    "最高车速(km/h)": "200",
    "长(mm)": "4800",
    "高(mm)": "1500",
    "整备质量(kg)": "1800",
    "最小转弯半径": radius,
    "风阻系数(Cd)": "0.23",
    "能源类型": "纯电动",
    "驱动方式": "双电机四驱",
    "NOA城市领航": "支持",
    "远程启动": "支持",
    "手机App远程控制": "车门控制",
    "蓝牙/数字钥匙": "蓝牙钥匙",
    "座椅记忆": "支持",
    "外后视镜记忆": "支持",
    "雨量感应式雨刷": "支持",
    "自动大灯": "支持",
    "哨兵模式/千里眼": "支持",
    "胎压监测系统": "胎压显示",
    "热泵空调": "支持"
  });
  hooks.initializeRows([makeCar("小半径", "5.2m"), makeCar("大半径", "5.9m")]);
  hooks.renderEverything();
  assert.deepEqual(Array.from(hooks.getFilteredRows(), (r) => r["车型名称"]), ["小半径"]);

  // Walk FakeElement tree of centerConditionList to locate turning_radius checkbox & max input
  const allNodes = descendants(elements.get("centerConditionList"));
  const cb = allNodes.find((n) => n.type === "checkbox" && n.dataset && n.dataset.conditionId === "turning_radius");
  const maxInput = allNodes.find((n) => n.dataset && n.dataset.conditionId === "turning_radius" && n.dataset.side === "max");
  assert.ok(cb && maxInput);
  assert.equal(cb.checked, true);
  assert.equal(maxInput.value, "5.7");

  // Toggle 1 (uncheck): shows both cars
  cb.checked = false;
  elements.get("centerConditionList").dispatch("change", { target: cb });
  assert.deepEqual(Array.from(hooks.getFilteredRows(), (r) => r["车型名称"]), ["小半径", "大半径"]);

  // Toggle 2 (re-check): restores <=5.7 bound and filters down to 小半径 again!
  cb.checked = true;
  elements.get("centerConditionList").dispatch("change", { target: cb });
  assert.equal(hooks.state.rangeFilters.turning_radius.max, "5.7");
  assert.deepEqual(Array.from(hooks.getFilteredRows(), (r) => r["车型名称"]), ["小半径"]);

  // Toggle 3 (uncheck) & Toggle 4 (re-check via applyFilterRefresh):
  cb.checked = false;
  elements.get("centerConditionList").dispatch("change", { target: cb });
  assert.deepEqual(Array.from(hooks.getFilteredRows(), (r) => r["车型名称"]), ["小半径", "大半径"]);
  cb.checked = true;
  elements.get("applyFilterRefresh").dispatch("click");
  assert.deepEqual(Array.from(hooks.getFilteredRows(), (r) => r["车型名称"]), ["小半径"]);

  // Direct input edit re-checks box and preserves sibling bound
  cb.checked = false;
  elements.get("centerConditionList").dispatch("change", { target: cb });
  maxInput.value = "5.3";
  elements.get("centerConditionList").dispatch("input", { target: maxInput });
  assert.equal(cb.checked, true);
  assert.deepEqual(Array.from(hooks.getFilteredRows(), (r) => r["车型名称"]), ["小半径"]);

  // Real browser DOM uses HTMLCollection (array-like without .forEach) on node.children
  function asHtmlCollection(arr) {
    const col = { length: arr.length, [Symbol.iterator]: () => arr[Symbol.iterator]() };
    arr.forEach((item, idx) => { col[idx] = item; });
    return col;
  }
  const origChildren = new Map();
  descendants(elements.get("centerConditionList")).forEach((node) => {
    origChildren.set(node, node.children);
    node.children = asHtmlCollection(node.children || []);
  });
  cb.checked = false;
  elements.get("centerConditionList").dispatch("change", { target: cb });
  assert.deepEqual(Array.from(hooks.getFilteredRows(), (r) => r["车型名称"]), ["小半径", "大半径"]);
  cb.checked = true;
  elements.get("centerConditionList").dispatch("change", { target: cb });
  assert.deepEqual(Array.from(hooks.getFilteredRows(), (r) => r["车型名称"]), ["小半径"]);
  maxInput.value = "5.3";
  elements.get("centerConditionList").dispatch("input", { target: maxInput });
  assert.deepEqual(Array.from(hooks.getFilteredRows(), (r) => r["车型名称"]), ["小半径"]);
  cb.checked = false;
  elements.get("applyFilterRefresh").dispatch("click");
  assert.deepEqual(Array.from(hooks.getFilteredRows(), (r) => r["车型名称"]), ["小半径", "大半径"]);
  cb.checked = true;
  elements.get("applyFilterRefresh").dispatch("click");
  assert.deepEqual(Array.from(hooks.getFilteredRows(), (r) => r["车型名称"]), ["小半径"]);
  origChildren.forEach((arr, node) => { node.children = arr; });
});

test("compact table sizes columns tightly, clusters non-boolean filters upfront, and recovers tire/concrete specs", () => {
  const { elements, hooks, flushFrames } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  hooks.state.config = config;

  // Verify defaultVisibleColumns puts non-boolean filters before non-filter columns and excludes booleans
  const boolFields = new Set(
    config.conditions.filter((c) => ["feature", "pagesFeature", "pagesEquipment"].includes(c.type))
      .flatMap((c) => c.fields || [c.field]).filter(Boolean)
  );
  for (const col of config.defaultVisibleColumns) {
    assert.equal(boolFields.has(col), false, `Boolean condition column leaked into defaultVisibleColumns: ${col}`);
  }
  const idxEnergy = config.defaultVisibleColumns.indexOf("能源类型");
  const idxDrag = config.defaultVisibleColumns.indexOf("风阻系数(Cd)");
  const idxCost = config.defaultVisibleColumns.indexOf("6万公里保养总成本预估(元)");
  assert.ok(idxEnergy > 0 && idxDrag > idxEnergy && idxCost > idxDrag);

  // Check concrete/tire cleanup, pickup/SEA hiding, 手机远程控制 & 备胎规格 merging, and hierarchy fixes
  hooks.initializeRows([
    Object.assign(row("易车", 2026, "样车A"), {
      "能源类型": "纯电动",
      "前轮胎规格": "●",
      "后轮胎规格": "懂车帝:245/50 R20|易车:●",
      "行李舱电源接口": "●|12V",
      "行李舱12V电源接口": "标配",
      "备胎规格": "非全尺寸",
      "货箱尺寸(mm)": "210-1847",
      "SEA架构": "●",
      "手机远程控制": "●（标配）",
      "感应雨刷功能": "雨量感应式",
      "雨量感应式雨刷": "支持",
      "整备质量(kg)": "1800",
      "满载质量(kg)": "2200",
      "最大载重质量(kg)": "400",
      "6万公里保养总成本预估": "4200"
    })
  ]);
  const r0 = hooks.state.rows[0];
  assert.equal(r0["前轮胎规格"], "-");
  assert.equal(r0["后轮胎规格"], "245/50 R20");
  assert.equal(r0["行李舱电源接口"], "12V");
  assert.equal(r0["备胎"], "非全尺寸");
  assert.equal(r0["手机App远程控制"], "远程控制");
  assert.equal(hooks.state.columns.includes("货箱尺寸(mm)"), false);
  assert.equal(hooks.state.columns.includes("SEA架构"), false);
  assert.equal(hooks.state.columns.includes("手机远程控制"), false);
  assert.equal(hooks.state.columns.includes("备胎规格"), false);

  // Verify fixed hierarchy invariants
  assert.deepEqual(config.columnHierarchy["行李舱电源接口"], ["行李舱12V电源接口"]);
  assert.equal(config.columnHierarchy["整备质量(kg)"], undefined);
  assert.equal(config.columnHierarchy["满载质量(kg)"], undefined);
  assert.deepEqual(config.columnHierarchy["远程控制功能"], ["远程控制", "手机App远程控制"]);
  assert.equal(config.columnHierarchy["感应雨刷功能"], undefined);

  // Render table mode and check tight inline column width styles
  hooks.state.visibleColumns.add("6万公里保养总成本预估(元)");
  hooks.state.visibleColumns.add("前轮胎规格");
  hooks.state.mode = "table";
  hooks.renderTableHead();
  hooks.renderTableBody(hooks.state.rows);
  flushFrames();
  const titleCells = elements.get("tableHead").children[2].children;
  const bodyCells = elements.get("tableBody").children[0].children;
  assert.equal(titleCells.length, bodyCells.length);
  titleCells.forEach((th, i) => {
    assert.ok(th.style.width && th.style.width.endsWith("px"));
    assert.equal(bodyCells[i].style.width, th.style.width);
  });
});

test("consolidates fuel, depleted-fuel, and combined-range columns by cycle without losing semantic distinctions", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  hooks.initializeRows([
    Object.assign(row("易车", 2026, "插混样本"), {
      "能源类型": "插电式混合动力",
      "CLTC综合续航(km)": "1400",
      "WLTC综合续航(km)": "1300",
      "综合续航里程(km)工信部": "1350",
      "NEDC综合续航(km)": "1450",
      "WLTC综合油耗(L/100km)": "7.9",
      "NEDC综合油耗(L/100km)": "6.7",
      "CLTC综合油耗(L/100km)": "0.68",
      "油耗(L/100km)": "7.9",
      "官方油耗(L)": "7.90",
      "油电综合燃料消耗量(L/100km)": "1.55",
      "实测油耗(L/100km)": "7.1",
      "官方百公里综合醇耗(L/100km)WLTC": "7.44",
      "最低荷电状态燃料消耗量(L/100km)WLTC": "5.3",
      "最低荷电状态燃料消耗量(L/100km)工信部": "5.6",
      "最低荷电状态燃料消耗量(L/100km)CLTC": "4.9",
      "最低荷电状态燃料消耗量(L/100km)NEDC": "3.8",
      "实测最低荷电状态油耗(L/100km)": "4.1",
      "百公里耗电量(kWh/100km)": "13.5",
      "电能当量燃料消耗量(L/100km)": "1.57",
      "实测平均电耗(kWh/100km)": "14.58"
    })
  ]);
  const r = hooks.state.rows[0];
  assert.equal(r["综合续航(km)"], "CLTC:1400 · WLTC:1300 · 工信部:1350 · NEDC:1450");
  assert.equal(r["综合油耗(L/100km)"], "WLTC:7.9 · NEDC:6.7 · CLTC:0.68");
  assert.equal(r["最低荷电状态油耗(L/100km)"], "WLTC:5.3 · 工信部:5.6 · CLTC:4.9 · NEDC:3.8");
  assert.equal(r["油电综合燃料消耗量(L/100km)"], "1.55");
  assert.equal(r["电能当量燃料消耗量(L/100km)"], "1.57");
  assert.equal(hooks.state.columns.includes("官方百公里综合醇耗(L/100km)WLTC"), false);
  for (const oldCol of ["CLTC综合续航(km)", "WLTC综合续航(km)", "WLTC综合油耗(L/100km)", "最低荷电状态燃料消耗量(L/100km)WLTC", "油耗(L/100km)"]) {
    assert.equal(hooks.state.columns.includes(oldCol), false);
  }
  assert.equal(hooks.columnPath("综合续航(km)").id, "power/range");
  assert.equal(hooks.columnPath("综合油耗(L/100km)").id, "power/range");
  assert.equal(hooks.columnPath("最低荷电状态油耗(L/100km)").id, "power/range");
});

test("merges 辅助驾驶路段 into 导航辅助驾驶 while preserving strict city_navigation evidence", () => {
  const { hooks } = loadAppForTest();
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  hooks.state.config = cfg;
  const cityCond = cfg.conditions.find((c) => c.id === "city_navigation");

  hooks.initializeRows([
    Object.assign(row("懂车帝", 2026, "未标注城市路段"), { "辅助驾驶路段": "城市路段 / 高速路段" }),
    Object.assign(row("懂车帝", 2026, "实心城市路段"), { "辅助驾驶路段": "●城市路段 / 高速路段" }),
    Object.assign(row("易车", 2026, "双列已有高快城市"), { "导航辅助驾驶": "高快领航|城市领航", "辅助驾驶路段": "城市路段 / 高速路段" }),
    Object.assign(row("易车", 2026, "专有与路段冲突"), { "NOA城市领航": "●", "辅助驾驶路段": "易车:○城市路段 / ●高速路段" })
  ]);
  const rows = hooks.state.rows;
  assert.equal(hooks.state.columns.includes("辅助驾驶路段"), false);
  assert.equal(hooks.conditionMatches(rows[0], cityCond), false);
  assert.equal(hooks.conditionMatches(rows[1], cityCond), true);
  assert.equal(rows[2]["导航辅助驾驶"], "高快领航|城市领航");
  assert.equal(hooks.conditionMatches(rows[2], cityCond), true);
  assert.equal(hooks.conditionMatches(rows[3], cityCond), true);
  const column = "NOA城市领航";
  assert.equal(rows[0][column], undefined);
  assert.equal(rows[1][column], "●");
  assert.equal(rows[2][column], "●");
  assert.equal(hooks.formatTableCellDisplayText(column, rows[1][column]), "●");

  hooks.initializeRows([
    Object.assign(row("易车", 2026, "缺省占位"), { [column]: "-", "导航辅助驾驶": "城市领航" }),
    Object.assign(row("易车", 2026, "明确否定"), { [column]: "不支持", "导航辅助驾驶": "城市领航" }),
    Object.assign(row("易车", 2026, "仅选装"), { [column]: "-", "导航辅助驾驶": "城市领航（选装）" })
  ]);
  assert.equal(hooks.state.rows[0][column], "●");
  assert.equal(hooks.conditionMatches(hooks.state.rows[0], cityCond), true);
  assert.equal(hooks.state.rows[1][column], "不支持");
  assert.equal(hooks.conditionMatches(hooks.state.rows[1], cityCond), false);
  assert.equal(hooks.state.rows[2][column], "○");
  assert.equal(hooks.conditionMatches(hooks.state.rows[2], cityCond), true);
});

test("full hierarchy audit fixes frunk, engine, radar, climate, suspension and preserves front_seat_flat default false", () => {
  const { hooks } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  hooks.state.config = config;
  const h = config.columnHierarchy;

  assert.equal(h["前备厢容积(L)"], undefined);
  assert.deepEqual(h["电动前备厢"], ["电动前备厢位置记忆", "感应前备厢"]);
  assert.ok(h["发动机"].includes("发动机型号") && h["发动机"].includes("压缩比"));
  assert.equal(h["发动机型号"], undefined);
  assert.deepEqual(h["超声波雷达"], ["超声波雷达数量(个)"]);
  assert.equal(h["超声波雷达数量(个)"], undefined);
  assert.deepEqual(h["毫米波雷达"], ["毫米波雷达数量(个)", "前方最大探测距离(m)"]);
  assert.equal(h["毫米波雷达数量(个)"], undefined);
  assert.equal(h["空调控制方式"], undefined);
  assert.equal(h["后排出风口"], undefined);
  assert.equal(h["第二排空调"], undefined);
  assert.ok(h["可变悬架功能"].includes("800V全主动悬架"));
  assert.equal(h["魔毯智能悬架"], undefined);
  assert.equal(h["车内PM2.5过滤装置"], undefined);
  assert.equal(h["转向类型"], undefined);
  assert.deepEqual(h["百公里耗电量(kWh/100km)"], ["实测平均电耗(kWh/100km)"]);
  assert.deepEqual(h["导航辅助驾驶"], ["高速辅助驾驶", "NOA城市领航"]);
  assert.equal(h["高速辅助驾驶"], undefined);

  const flatCond = config.conditions.find((c) => c.id === "front_seat_flat");
  assert.equal(flatCond.defaultEnabled, false);
  assert.equal(flatCond.type, "pagesEquipment");

  hooks.initializeRows([
    Object.assign(row("懂车帝", 2026, "支持放平"), { "前排座椅放平": "标配" }),
    Object.assign(row("懂车帝", 2026, "选装放平"), { "前排座椅放平": "○" }),
    Object.assign(row("懂车帝", 2026, "未配备放平"), {})
  ]);
  assert.equal(Boolean(hooks.state.featureFilters.front_seat_flat), false);
  assert.equal(hooks.state.visibleColumns.has("前排座椅放平"), false);
  hooks.state.saleScope = "all";
  hooks.state.rangeFilters = {};
  hooks.state.featureFilters = {};
  assert.equal(hooks.getFilteredRows().length, 3);
  hooks.state.featureFilters.front_seat_flat = true;
  assert.deepEqual(Array.from(hooks.getFilteredRows(), (r) => r["车型名称"]), ["支持放平", "选装放平"]);
});

test("acceleration and climate dimensions are independent selectable columns", () => {
  const { hooks } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  hooks.state.config = config;
  const official = "百公里加速(s)", short = "官方0-50km/h加速(s)", measured = "实测0-100km/h加速(s)";
  hooks.initializeRows([{ ...row("汽车之家", 2026, "独立指标"), "官方0-50km_h加速(s)": "3.5", "实测0-100km_h加速(s)": "8.24",
    "空调控制方式": "自动空调|自动", "温度分区控制": "三区空调|三区", "第二排空调": "出风口" }]);
  const vehicle = hooks.state.rows[0];
  assert.equal(vehicle[official], undefined);
  assert.equal(vehicle[short], "3.5");
  assert.equal(vehicle[measured], "8.24");
  assert.equal(vehicle["空调控制方式"], "自动");
  assert.equal(vehicle["温度分区控制"], "三区");
  assert.equal(vehicle["后排独立空调"], undefined);
  assert.equal(hooks.state.visibleColumns.has(official), true);
  for (const col of [short, measured]) {
    assert.ok(hooks.state.columns.includes(col));
    assert.equal(hooks.state.visibleColumns.has(col), false);
    assert.equal(hooks.columnPath(col).id, hooks.columnPath(official).id);
  }
  const children = Object.values(config.columnHierarchy).flat();
  for (const col of [official, short, measured, "空调控制方式", "温度分区控制", "第一排空调", "第二排空调", "第三排空调"]) {
    assert.ok(!children.includes(col), col);
  }
});

test("rain filtering uses sensing mode and equipment status rather than the old header alone", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  const condition = hooks.state.config.conditions.find(c => c.id === "rain_sensor_wiper");
  const samples = [
    ["仅易车", { "雨量感应式雨刷": "速度感应式" }, false],
    ["仅汽车之家", { "感应雨刷功能": "雨量感应式/速度感应式" }, true],
    ["仅易车", { "感应雨刷功能": "●" }, false],
    ["仅懂车帝", { "雨量感应式雨刷": "●" }, true],
    ["仅懂车帝", { "雨量感应式雨刷": "选装" }, true],
    ["仅易车", { "舒适包说明": "雨量感应式雨刷" }, false],
  ];
  hooks.initializeRows(samples.map(([source, fields], i) => ({ ...row(source, 2026, String(i)), ...fields })));
  hooks.state.featureFilters.rain_sensor_wiper = true;
  for (const r of hooks.state.rows) {
    assert.equal(hooks.conditionMatches(r, condition), samples[Number(r["车型名称"])][2]);
  }
  assert.ok(hooks.state.columns.includes("感应雨刷方式"));
  assert.ok(!hooks.state.columns.includes("雨量感应式雨刷"));
  assert.ok(!hooks.state.columns.includes("感应雨刷功能"));
});

test("field filter supports not_contains, multiple conditions, clear all, and excludes core and active columns from fieldSelect", () => {
  const { hooks, elements } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  hooks.initializeRows([
    Object.assign(row("易车", 2026, "A车"), { "品牌": "品牌A", "能源类型": "纯电动", "外观颜色": "极夜黑", "车身结构": "三厢车" }),
    Object.assign(row("易车", 2026, "B车"), { "品牌": "品牌B", "能源类型": "纯电动", "外观颜色": "珍珠白", "车身结构": "两厢车" }),
    Object.assign(row("易车", 2026, "C车"), { "品牌": "品牌C", "能源类型": "纯电动", "外观颜色": "珍珠白", "车身结构": "SUV" })
  ]);
  hooks.state.saleScope = "all";
  hooks.state.rangeFilters = {};
  hooks.state.featureFilters = {};
  hooks.renderEverything();

  const optionValues = () => descendants(elements.get("fieldSelect"))
    .filter((n) => n.tagName === "OPTION").map((n) => n.value);

  // Core condition fields never appear in fieldSelect
  assert.equal(optionValues().includes("能源类型"), false);
  assert.equal(optionValues().includes("官方指导价"), false);
  assert.equal(optionValues().includes("外观颜色"), true);
  assert.equal(optionValues().includes("车身结构"), true);

  // Add first condition: 外观颜色 不包含 黑 -> matches B车 & C车, and removes 外观颜色 from fieldSelect
  elements.get("fieldSelect").value = "外观颜色";
  elements.get("fieldSelect").dispatch("change");
  elements.get("fieldOperator").value = "not_contains";
  elements.get("fieldValue").value = "黑";
  elements.get("applyFieldFilter").dispatch("click");
  assert.deepEqual(Array.from(hooks.getFilteredRows(), (r) => r["车型名称"]).sort(), ["B车", "C车"]);
  assert.equal(optionValues().includes("外观颜色"), false);
  const chips = descendants(elements.get("activeFilters")).filter((n) => n.className === "filter-chip");
  assert.equal(chips.length, 1);
  assert.ok(chips[0].textContent.includes("外观颜色 不包含 黑"));

  // Add second condition: 车身结构 包含 SUV -> matches C车
  elements.get("fieldSelect").value = "车身结构";
  elements.get("fieldSelect").dispatch("change");
  elements.get("fieldOperator").value = "contains";
  elements.get("fieldValue").value = "SUV";
  elements.get("applyFieldFilter").dispatch("click");
  assert.deepEqual(Array.from(hooks.getFilteredRows(), (r) => r["车型名称"]), ["C车"]);
  assert.equal(optionValues().includes("车身结构"), false);
  assert.equal(elements.get("clearFieldFilters").hidden, false);

  // Remove first chip -> 外观颜色 returns to fieldSelect
  const closeButtons = descendants(elements.get("activeFilters")).filter((n) => n.tagName === "BUTTON");
  const colorClose = closeButtons.find((btn) => btn.dataset.column === "外观颜色");
  elements.get("activeFilters").dispatch("click", { target: colorClose });
  assert.equal(optionValues().includes("外观颜色"), true);
  assert.equal(optionValues().includes("车身结构"), false);

  // Clear all custom filters -> restores all non-core columns to fieldSelect
  elements.get("clearFieldFilters").dispatch("click");
  assert.equal(optionValues().includes("车身结构"), true);
  assert.equal(hooks.getFilteredRows().length, 3);
  assert.equal(elements.get("clearFieldFilters").hidden, true);
});

test("compound option markers exclude single-brand wheel/trim option columns algorithmically", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  assert.equal(hooks.state.config.hiddenByDefault.includes("AMG多辐合金车轮"), false);
  assert.equal(hooks.state.config.hiddenByDefault.includes("双10辐轻合金车轮"), false);
  hooks.initializeRows([
    Object.assign(row("易车", 2026, "鎏金版"), {
      "品牌": "奔驰",
      "车系": "奔驰E级",
      "AMG多辐合金车轮": "○ 选配|选配",
      "双10辐轻合金车轮": "○ 选配|选配",
      "专属运动轮圈X": "● 标配|标配",
      "正常共有属性": "多品牌可见"
    }),
    Object.assign(row("懂车帝", 2026, "对比车型A"), { "品牌": "宝马", "车系": "宝马5系", "正常共有属性": "标准配置A" }),
    Object.assign(row("汽车之家", 2026, "对比车型B"), { "品牌": "奥迪", "车系": "奥迪A6L", "正常共有属性": "标准配置B" })
  ]);
  assert.equal(hooks.state.columns.includes("AMG多辐合金车轮"), false);
  assert.equal(hooks.state.columns.includes("双10辐轻合金车轮"), false);
  assert.equal(hooks.state.columns.includes("专属运动轮圈X"), false);
  assert.equal(hooks.state.columns.includes("正常共有属性"), true);
});

test("range inputs adapt step to 10x representative decimal precision with outlier protection", () => {
  const { hooks, elements } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  const rows = [];
  for (let i = 0; i < 60; i += 1) {
    rows.push(Object.assign(row("懂车帝", 2026, `样本${i}`), {
      "品牌": "测试品牌",
      "车系": "测试车系",
      "整备质量(kg)": String(1700 + i),
      "纯电续航(km)": String(500 + i),
      "最小转弯半径": i % 2 === 0 ? "5.50" : "5.45",
      "风阻系数(Cd)": i === 0 ? "0.2512" : "0.259",
      "自定义精度(u)": "1.2"
    }));
  }
  hooks.initializeRows(rows);
  hooks.state.visibleColumns.add("最小转弯半径(m)");
  hooks.state.visibleColumns.add("风阻系数(Cd)");
  hooks.state.visibleColumns.add("整备质量(kg)");
  hooks.state.visibleColumns.add("自定义精度(u)");
  hooks.renderEverything();

  assert.equal(hooks.numericStepForColumn("整备质量(kg)"), "10");
  assert.equal(hooks.numericStepForColumn("自定义精度(u)"), "1");
  assert.equal(hooks.numericStepForColumn("最小转弯半径(m)"), "0.1");
  assert.equal(hooks.numericStepForColumn("风阻系数(Cd)"), "0.01");

  const centerInputs = descendants(elements.get("centerConditionList")).filter((n) => n.type === "number");
  const cdCenter = centerInputs.find((n) => n.dataset && n.dataset.conditionId === "drag_coefficient");
  const radiusCenter = centerInputs.find((n) => n.dataset && n.dataset.conditionId === "turning_radius");
  const weightCenter = centerInputs.find((n) => n.dataset && n.dataset.conditionId === "curb_weight");
  assert.equal(cdCenter.step, "0.01");
  assert.equal(cdCenter.dataset.rangeSide, "min");
  assert.equal(cdCenter.inputMode, "decimal");
  assert.equal(centerInputs.find(n=>n.dataset.conditionId==="drag_coefficient" && n.dataset.side==="max").step, "0.01");
  assert.equal(radiusCenter.step, "0.1");
  assert.equal(weightCenter.step, "10");

  elements.get("fieldSelect").value = "自定义精度(u)";
  elements.get("fieldSelect").dispatch("change");
  assert.equal(elements.get("fieldMin").step, "1");
  assert.equal(elements.get("fieldMax").step, "1");

  hooks.state.mode = "table";
  hooks.renderTableHead();
  const tableCdInput = descendants(elements.get("tableHead"))
    .find((n) => n.tagName === "INPUT" && n.dataset && n.dataset.column === "风阻系数(Cd)");
  assert.equal(tableCdInput.step, "0.01");
});

test("drive_mode core condition excludes other choice, defaults unchecked, toggles cleanly, and prioritizes 驱动方式 column", () => {
  const { elements, hooks } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  const driveCondition = config.conditions.find((c) => c.id === "drive_mode");
  assert.deepEqual((driveCondition.choices || []).map((c) => c.value), ["awd", "fwd", "rwd"]);
  hooks.state.config = config;
  hooks.restoreDefaultFilters();
  assert.equal("drive_mode" in hooks.state.featureFilters, false);

  hooks.initializeRows([
    Object.assign(row("懂车帝", 2026, "四驱款"), { "能源类型": "纯电动", "驱动方式": "双电机四驱" }),
    Object.assign(row("易车", 2026, "别名四驱款"), { "能源类型": "纯电动", "驱动形式": "前置四驱" }),
    Object.assign(row("汽车之家", 2026, "前驱款"), { "能源类型": "纯电动", "驱动方式": "前置前驱" }),
    Object.assign(row("懂车帝", 2026, "后驱款"), { "能源类型": "纯电动", "驱动方式": "后置后驱" }),
    Object.assign(row("汽车之家", 2026, "跨源冲突款"), { "能源类型": "纯电动", "驱动方式": "汽车之家:前置四驱|懂车帝:前置前驱" }),
  ]);
  // Relax other defaults after initializeRows so we isolate drive_mode behavior cleanly
  hooks.state.rangeFilters = {};
  for (const c of config.conditions) {
    if (c.type !== "pagesChoice") {
      delete hooks.state.featureFilters[c.id];
    }
  }
  hooks.renderEverything();

  assert.equal(hooks.getFilteredRows().length, 5);
  assert.equal(elements.get("selectedTags").children.some((t) => t.textContent.startsWith("驱动形式")), false);

  const visibleCols = hooks.visibleResultColumns();
  const energyIdx = visibleCols.indexOf("能源类型");
  const driveIdx = visibleCols.indexOf("驱动方式");
  assert.ok(energyIdx !== -1 && driveIdx === energyIdx + 1, `驱动方式应在能源类型之后前置: ${visibleCols.slice(0, 12)}`);

  const allNodes = descendants(elements.get("centerConditionList"));
  const awdCb = allNodes.find((n) => n.type === "checkbox" && n.dataset && n.dataset.conditionId === "drive_mode" && n.dataset.conditionChoice === "awd");
  const fwdCb = allNodes.find((n) => n.type === "checkbox" && n.dataset && n.dataset.conditionId === "drive_mode" && n.dataset.conditionChoice === "fwd");
  assert.ok(awdCb && fwdCb);
  assert.equal(awdCb.checked, false);
  assert.equal(fwdCb.checked, false);

  // Check awd -> only 四驱款 / 别名四驱款 match
  awdCb.checked = true;
  elements.get("centerConditionList").dispatch("change", { target: awdCb });
  assert.deepEqual(Array.from(hooks.state.featureFilters.drive_mode || []), ["awd"]);
  assert.deepEqual(Array.from(hooks.getFilteredRows(), (r) => r["车型名称"]), ["四驱款", "别名四驱款"]);
  const tags = elements.get("selectedTags").children.map((tag) => tag.textContent);
  assert.ok(tags.includes("驱动形式 四驱"));

  // Uncheck awd -> drive_mode removed, all 5 rows visible, tag removed
  const awdCb2 = descendants(elements.get("centerConditionList")).find(
    (n) => n.type === "checkbox" && n.dataset && n.dataset.conditionId === "drive_mode" && n.dataset.conditionChoice === "awd"
  );
  awdCb2.checked = false;
  elements.get("centerConditionList").dispatch("change", { target: awdCb2 });
  assert.equal("drive_mode" in hooks.state.featureFilters, false);
  assert.equal(hooks.getFilteredRows().length, 5);
  assert.equal(elements.get("selectedTags").children.some((t) => t.textContent.startsWith("驱动形式")), false);

  // Check fwd via applyFilterRefresh -> only 前驱款 matches
  const fwdCb2 = descendants(elements.get("centerConditionList")).find(
    (n) => n.type === "checkbox" && n.dataset && n.dataset.conditionId === "drive_mode" && n.dataset.conditionChoice === "fwd"
  );
  fwdCb2.checked = true;
  elements.get("applyFilterRefresh").dispatch("click");
  assert.deepEqual(Array.from(hooks.getFilteredRows(), (r) => r["车型名称"]), ["前驱款"]);

  // Uncheck fwd so all 5 rows return, then verify customOrder on 驱动方式 ("四驱, 后驱, 前驱")
  const fwdCb3 = descendants(elements.get("centerConditionList")).find(
    (n) => n.type === "checkbox" && n.dataset && n.dataset.conditionId === "drive_mode" && n.dataset.conditionChoice === "fwd"
  );
  fwdCb3.checked = false;
  elements.get("centerConditionList").dispatch("change", { target: fwdCb3 });
  hooks.state.sortLevels = [
    { field: "驱动方式", dir: "asc", customOrder: "四驱, 后驱, 前驱" },
    { field: "车型名称", dir: "asc", customOrder: "" },
  ];
  assert.deepEqual(
    Array.from(hooks.getFilteredRows(), (r) => r["车型名称"]),
    ["别名四驱款", "四驱款", "后驱款", "前驱款", "跨源冲突款"]
  );
});

test("drivetrain and differential hierarchy places LSD outside 4WD and consolidates 限滑差速器_差速锁", () => {
  const { elements, hooks } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  hooks.state.config = config;

  assert.deepEqual(config.columnAliases["限滑差速器/差速锁"], ["限滑差速器_差速锁"]);
  assert.deepEqual(config.columnHierarchy["驱动方式"], ["四驱形式"]);
  assert.deepEqual(config.columnHierarchy["四驱形式"], ["中央差速器结构", "低速四驱"]);
  assert.deepEqual(config.columnHierarchy["中央差速器结构"], ["中央差速器锁止功能"]);
  assert.deepEqual(config.columnHierarchy["限滑差速器/差速锁"], ["前桥限滑方式", "后桥限滑方式", "限滑差速器", "差速锁"]);

  hooks.initializeRows([
    Object.assign(row("懂车帝", 2026, "性能前驱车"), {
      "驱动方式": "前置前驱",
      "限滑差速器_差速锁": "限滑差速器",
      "前桥限滑方式": "托森式限滑差速器",
    }),
    Object.assign(row("懂车帝", 2026, "硬派四驱车"), {
      "驱动方式": "前置四驱",
      "四驱形式": "分时四驱",
      "中央差速器结构": "多片离合器",
      "中央差速器锁止功能": "标配",
      "低速四驱": "支持",
    }),
  ]);
  hooks.renderColumnList();
  const labelMap = new Map(
    descendants(elements.get("columnList"))
      .filter((n) => n.tagName === "LABEL")
      .map((lbl) => [lbl.children[1].textContent, lbl])
  );
  assert.equal(labelMap.has("限滑差速器_差速锁"), false);
  assert.equal(labelMap.get("限滑差速器/差速锁").dataset.hierarchyDepth, undefined);
  assert.equal(labelMap.get("前桥限滑方式").dataset.hierarchyDepth, "1");
  assert.equal(labelMap.get("四驱形式").dataset.hierarchyDepth, "1");
  assert.equal(labelMap.get("中央差速器结构").dataset.hierarchyDepth, "2");
  assert.equal(labelMap.get("中央差速器锁止功能").dataset.hierarchyDepth, "3");
  assert.equal(labelMap.get("低速四驱").dataset.hierarchyDepth, "2");
});

test("lower center screen columns consolidate 类型 into 材质, simplify ● markers, and preserve depth while keeping [px] hidden", () => {
  const { elements, hooks } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  hooks.state.config = config;

  assert.deepEqual(config.columnAliases["中控下屏幕材质"], ["中控下屏幕类型"]);
  assert.deepEqual(config.columnHierarchy["中控下屏幕尺寸"], ["中控下屏幕材质", "中控下屏幕分辨率"]);
  assert.deepEqual(config.columnHierarchy["中控下屏幕分辨率"], ["中控下屏幕像素密度"]);

  hooks.initializeRows([
    Object.assign(row("懂车帝", 2026, "双中控屏样车"), {
      "品牌": "品牌A",
      "车系": "车系A",
      "中控下屏幕尺寸(英寸)": "10.25",
      "中控下屏幕类型": "懂车帝:●|易车:AMOLED",
      "中控下屏幕分辨率": "懂车帝:1500x1640|易车:●",
      "中控下屏幕分辨率[px]": "●",
      "中控下屏幕像素密度(PPI)": "212PPI",
    }),
  ]);
  assert.equal(hooks.state.rows[0]["中控下屏幕材质"], "AMOLED");
  assert.equal(hooks.state.rows[0]["中控下屏幕分辨率"], "1500x1640");
  assert.equal(hooks.state.columns.includes("中控下屏幕类型"), false);
  assert.equal(hooks.state.columns.includes("中控下屏幕分辨率[px]"), false);

  hooks.renderColumnList();
  const labelMap = new Map(
    descendants(elements.get("columnList"))
      .filter((n) => n.tagName === "LABEL")
      .map((lbl) => [lbl.children[1].textContent, lbl])
  );
  assert.equal(labelMap.get("中控下屏幕尺寸").dataset.hierarchyDepth, undefined);
  assert.equal(labelMap.get("中控下屏幕材质").dataset.hierarchyDepth, "1");
  assert.equal(labelMap.get("中控下屏幕分辨率").dataset.hierarchyDepth, "1");
  assert.equal(labelMap.get("中控下屏幕像素密度").dataset.hierarchyDepth, "2");
});

test("SKU table merges 品牌/车系/年款 into 车型名称 without duplicates, drops 级别/交叉核验, and keeps KPI/card data", () => {
  const { elements, hooks, flushFrames } = loadAppForTest();
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  hooks.state.config = config;
  hooks.initializeRows([
    {
      ...row("懂车帝", 2026, "530km 乐享型"),
      "品牌": "东风风神",
      "车系": "风神L7 EV",
      "级别": "紧凑型SUV",
      "能源类型": "纯电动",
      "驱动方式": "双电机四驱",
      "车款ID": "1001"
    },
    {
      ...row("汽车之家", 2026, "2026款 650 Max"),
      "品牌": "红旗",
      "车系": "红旗天工05",
      "级别": "中型车",
      "能源类型": "纯电动",
      "驱动方式": "双电机四驱",
      "车款ID": "2002"
    }
  ]);
  // Merge a verified dual-source twin to ensure verifiedCount keeps working even when 交叉核验 column is hidden
  hooks.state.rows[0]["交叉核验"] = "双源核验";
  hooks.state.rangeFilters = {};
  for (const c of config.conditions) {
    if (c.type !== "pagesChoice") { delete hooks.state.featureFilters[c.id]; }
  }
  elements.get("tableMode").dispatch("click");
  hooks.renderEverything();
  flushFrames();

  const visCols = hooks.visibleResultColumns();
  assert.equal(visCols[0], "车型名称");
  for (const removed of ["品牌", "车系", "年款", "级别", "交叉核验"]) {
    assert.equal(visCols.includes(removed), false, `${removed} should not appear in default visible SKU columns`);
  }
  assert.equal(hooks.state.columns.includes("级别"), false);
  assert.equal(hooks.state.columns.includes("交叉核验"), false);
  assert.equal(elements.get("verifiedCount").textContent, "1");
  assert.equal(hooks.state.rows[0]["级别"], "紧凑型SUV");

  const summaries = descendants(elements.get("tableBody"))
    .filter((n) => n.tagName === "SUMMARY")
    .map((n) => n.textContent);
  assert.deepEqual(summaries, ["东风风神 风神L7 2026款 530km 乐享型", "红旗天工05 2026款 650 Max"]);

  // Header filter on 车型名称 matches brand / series / year even when merged
  const nameFilterInput = descendants(elements.get("tableHead"))
    .find((n) => n.tagName === "INPUT" && n.dataset && n.dataset.column === "车型名称");
  nameFilterInput.value = "东风风神";
  elements.get("tableHead").dispatch("input", { target: nameFilterInput });
  assert.deepEqual(Array.from(hooks.getFilteredRows(), (r) => r["车系"]), ["风神L7 EV"]);
});

test("unit-bearing dimension headers wrap onto two lines with narrower column widths", () => {
  const { elements, hooks } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  assert.equal(hooks.formatColumnHeaderText("长(mm)"), "长\n(mm)");
  assert.equal(hooks.formatColumnHeaderText("高(mm)"), "高\n(mm)");
  assert.equal(hooks.formatColumnHeaderText("整备质量(kg)"), "整备\n质量(kg)");
  assert.equal(hooks.formatColumnHeaderText("官方指导价"), "官方\n指导价");
  assert.equal(hooks.formatColumnHeaderText("百公里加速(s)"), "百公里\n加速(s)");
  assert.equal(hooks.formatColumnHeaderText("最小转弯半径(m)"), "最小转弯\n半径(m)");

  hooks.initializeRows([
    Object.assign(row("懂车帝", 2026, "尺寸样本"), {
      "长(mm)": "4820",
      "高(mm)": "1460",
      "整备质量(kg)": "1920",
      "官方指导价": "12.69万",
      "百公里加速(s)": "6.2",
      "最小转弯半径": "5.5m",
    }),
  ]);
  const cols = ["车型名称", "长(mm)", "高(mm)", "整备质量(kg)", "官方指导价", "百公里加速(s)", "最小转弯半径(m)"];
  const widthMap = hooks.computeTableColumnWidthMap(cols, hooks.state.rows);
  assert.ok(widthMap["长(mm)"] <= 56, `长(mm) width=${widthMap["长(mm)"]}`);
  assert.ok(widthMap["高(mm)"] <= 56, `高(mm) width=${widthMap["高(mm)"]}`);
  assert.ok(widthMap["整备质量(kg)"] <= 72, `整备质量(kg) width=${widthMap["整备质量(kg)"]}`);
  assert.ok(widthMap["官方指导价"] <= 66, `官方指导价 width=${widthMap["官方指导价"]}`);
  assert.ok(widthMap["百公里加速(s)"] <= 66, `百公里加速(s) width=${widthMap["百公里加速(s)"]}`);
  assert.ok(widthMap["最小转弯半径(m)"] <= 70, `最小转弯半径 width=${widthMap["最小转弯半径(m)"]}`);

  hooks.state.visibleColumns = new Set(cols);
  hooks.renderTableHead();
  const headerTexts = elements.get("tableHead").children[2].children
    .map((th) => th.children[0].children[0].textContent);
  assert.ok(headerTexts.includes("整备\n质量(kg)"));
  assert.ok(headerTexts.includes("官方\n指导价"));
  assert.ok(headerTexts.includes("百公里\n加速(s)"));
  assert.ok(headerTexts.includes("最小转弯\n半径(m)"));
});

test("consolidates warranty, V2L discharge, and rear seat folding aliases cleanly without losing distinct DC discharge", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));

  hooks.initializeRows([
    Object.assign(row("汽车之家", 2026, "电池三电"), {
      "三电系统质保": "八年或16万公里",
      "对外交流放电功率(kW)": "懂车帝:6|易车:6kW",
      "VTOL最大对外放电功率": "易车:●",
      "对外直流放电功率(kW)": "3.5",
      "后排座椅放倒": "汽车之家:比例放倒",
      "后排座椅放倒比例": "懂车帝:40:60",
      "后排座椅放倒方式": "易车:●",
    }),
    Object.assign(row("汽车之家", 2026, "首任三电"), {
      "三电首任车主质保政策": "终身质保/非营运",
    }),
    Object.assign(row("易车", 2026, "首任电池"), {
      "首任车主电池组质保": "不限年限/不限里程",
    }),
  ]);
  assert.equal(hooks.state.rows[0]["三电系统质保"], "8年或16万公里");
  assert.equal(hooks.state.rows[1]["三电首任车主质保政策"], "终身质保/非营运");
  assert.equal(hooks.state.rows[2]["首任车主电池组质保"], "不限年限/不限里程");
  assert.equal(hooks.state.rows[0]["VTOL最大对外放电功率"], "6kW");
  assert.equal(hooks.state.rows[0]["对外直流放电功率(kW)"], "3.5");
  assert.equal(hooks.state.rows[0]["后排座椅放倒"], "40:60");
  assert.equal(hooks.state.columns.includes("电池组质保"), false);
  assert.equal(hooks.state.columns.includes("对外交流放电功率(kW)"), false);
  assert.equal(hooks.state.columns.includes("后排座椅放倒比例"), false);
});

test("core plug filter and energy choices stay in sync across refresh, reset and old history",()=>{
  const {hooks:h,elements}=catalogueApp();
  const fuels=["汽油","柴油","48V轻混系统","汽油+48V轻混系统","HEV","油电混合","纯电动","增程式","插电式混合动力","纯电动|汽油"];
  h.initializeRows(fuels.map((fuel,i)=>({...row("懂车帝",2026,"能源样本"+i),能源类型:fuel})));
  h.renderEverything();
  const core=elements.get("coreConditionList"), common=elements.get("centerConditionList");
  const toggle=()=>descendants(core).find(x=>x.type==="checkbox" && x.dataset.conditionId==="exclude_non_plug");
  const choices=()=>descendants(common).filter(x=>x.type==="checkbox" && x.dataset.conditionId==="energy_type");
  const option=role=>choices().find(x=>x.dataset.conditionChoice===role);
  function change(parent,button,checked){button.checked=checked;parent.dispatch("change",{target:button});}
  assert.equal(toggle().checked,true);
  assert.deepEqual(choices().map(x=>x.dataset.conditionChoice),["bev","erev","phev","hev","ice"]);
  for (const key of ["ice","hev"]) assert.ok(option(key).disabled && !option(key).checked);
  elements.get("clearCoreFilters").dispatch("click");
  h.state.featureFilters={remote_start:true,exclude_non_plug:true};
  h.renderEverything();
  const names=()=>Array.from(h.getFilteredRows(),r=>r.车型名称).sort();
  assert.deepEqual(names(),["能源样本6","能源样本7","能源样本8"]);
  change(core,toggle(),false);
  assert.ok(!option("ice").disabled && !option("hev").disabled);
  change(common,option("hev"),true);
  assert.deepEqual(names(),["能源样本2","能源样本3","能源样本4","能源样本5"]);
  change(core,toggle(),true);
  assert.ok(option("hev").disabled && !option("hev").checked);
  elements.get("applyFilterRefresh").dispatch("click");
  assert.deepEqual(names(),["能源样本6","能源样本7","能源样本8"]);
  change(core,toggle(),false);
  assert.ok(option("hev").checked);
  change(core,toggle(),true);
  change(common,option("bev"),true);
  change(core,toggle(),false);
  assert.ok(!option("hev").checked);
  assert.deepEqual(names(),["能源样本6"]);
  h.applySnapshot({...h.snapshotFilters(),featureFilters:{energy_type:["other"]}});
  assert.deepEqual(names(),["能源样本2","能源样本3","能源样本4","能源样本5"]);
  h.applySnapshot({...h.snapshotFilters(),featureFilters:{exclude_non_plug:true,energy_type:["hev","phev"]}});
  assert.deepEqual(names(),["能源样本8"]);
  assert.ok(option("hev").disabled && !option("hev").checked);
});

test("hidden energy choices survive unrelated edits but never cross a history restore",()=>{
  const {hooks:h,elements}=catalogueApp();
  h.initializeRows([row("懂车帝",2026,"选择样本")]);
  const core=elements.get("coreConditionList"), common=elements.get("centerConditionList");
  const toggle=checked=>{
    const input=descendants(core).find(x=>x.type==="checkbox" && x.dataset.conditionId==="exclude_non_plug");
    input.checked=checked;
    core.dispatch("change",{target:input});
  };
  const option=value=>descendants(common).find(x=>x.dataset?.conditionChoice===value);
  const saved={energy_type:["other","bev","ice","other"],drive_mode:["awd"]};
  h.applySnapshot({featureFilters:saved});
  toggle(true);
  assert.deepEqual(Array.from(h.snapshotFilters().featureFilters.energy_type),["bev"]);
  option("fwd").checked=true;
  elements.get("applyFilterRefresh").dispatch("click");
  toggle(false);
  assert.ok(option("hev").checked && option("ice").checked && option("bev").checked);
  assert.ok(option("awd").checked && option("fwd").checked);
  toggle(true);
  h.applySnapshot({featureFilters:{exclude_non_plug:true,energy_type:["other","phev"]}});
  toggle(false);
  assert.deepEqual(Array.from(h.state.featureFilters.energy_type),["phev"]);
  assert.deepEqual(saved.energy_type,["other","bev","ice","other"]);
});

test("named seat functions retain conflicting grades, local order and explicit denials",()=>{
  const {hooks:h}=catalogueApp(), field="前排座椅功能";
  const terms=["记忆","○ 按摩(副驾)","● 通风","加热","● 按摩(仅副驾驶位)","按摩(副驾)"];
  for (const parts of [terms,[...terms].reverse()]) {
    h.initializeRows([{...row("仅易车",2026,"座椅样本"),[field]:parts.join("|")}]);
    const note=h.fieldNotes(h.state.rows[0]).get(field);
    assert.equal(note.status,"冲突");
    assert.deepEqual(Array.from(note.presentation),
      ["加热","● 通风","● 按摩(仅副驾驶位)","记忆","○ 按摩(仅副驾驶位)"]);
  }
  h.initializeRows([{...row("仅易车",2026,"否定样本"),[field]:"● 加热|不支持"}]);
  assert.ok(!h.fieldNotes(h.state.rows[0]).get(field)?.atomicList);
});

test("recover the named parts under generic markers and keep provider-independent grade lists",()=>{
  const {hooks:h}=catalogueApp(), wheel="前轮胎规格", seats="前排座椅功能",phone="手机互联映射";
  const variants=[
    {...row("仅易车",2026,"测试车系 2026款 旗舰"),跨源归并ID:"joined",车款ID_易车:"12",易车车型链接:"https://car.yiche.com/model/m12/peizhi/",
      [wheel]:"●",[phone]:"●",[seats]:"●"},
    {...row("仅汽车之家",2026,"测试车系 2026款 旗舰"),跨源归并ID:"joined",车款ID_汽车之家:"13",车款ID:"13",
      [wheel]:"205/55 R16 / 215/50 R17",[seats]:"汽车之家:加热 / 通风|懂车帝:加热|记忆|○ 按摩(副驾)|○ 按摩(仅副驾驶位)"}
  ];
  const ref={source:"汽车之家",id:"13",seriesId:"455",year:"2026",series:"测试车系",price:"20",
    name:"2026款 旗舰",sha256:"b".repeat(64),values:{[wheel]:"●205/55 R16|○215/50 R17",[phone]:"●支持CarPlay|○支持HUAWEI HiCar"}};
  for(const input of [variants,[...variants].reverse()]){
    h.state.catalogueFeed={version:1,observedOn:"2026-01-01",records:[ref]};
    h.initializeRows(input);
    assert.equal(h.state.rows.length,1);
    const r=h.state.rows[0],read=k=>h.formatTableCellDisplayText(k,r[k],r);
    assert.equal(read(wheel),"● 205/55 R16\n○ 215/50 R17");
    assert.equal(read(seats),"● 加热\n● 通风\n● 记忆\n○ 按摩(仅副驾驶位)");
    assert.equal(read(phone),"● CarPlay\n○ HUAWEI HiCar");
    assert.equal(r.交叉核验,"双源核验");
  }
  for(const patch of [{year:"2025"},{price:"22"},{id:"24"},{series:"另一车系"},{sha256:"bad"}]){
    h.state.catalogueFeed={version:1,observedOn:"2026-01-01",records:[{...ref,...patch}]};
    h.initializeRows([variants[1]]);
    const r=h.state.rows[0];
    assert.equal(h.formatTableCellDisplayText(wheel,r[wheel],r),"？ 205/55 R16\n？ 215/50 R17");
  }
  const cell=new FakeElement("td");
  h.renderFactCell(cell,"-",null,{},wheel,100);
  assert.equal(cell.children[0].textContent,"规格待补证");
});

test("captured readings require agreement for gaps and only matching evidence can confirm a held value",()=>{
  const {hooks:h}=catalogueApp(), field="前备厢容积(L)";
  const car={...row("汽车之家+懂车帝",2026,"测试车系 2026款 旗舰"),车款ID_汽车之家:"123",懂车帝车型ID:"456"};
  const ref={series:"测试车系",seriesId:"789",year:"2026",name:"旗舰",price:"20",sha256:"c".repeat(64)};
  function capture(second,fields={}) {
    h.state.catalogueFeed={version:1,observedOn:"2026-01-01",records:[
      {...ref,source:"汽车之家",id:"123",values:{[field]:"0"}},
      {...ref,source:"懂车帝",id:"456",values:{[field]:second}}
    ]};
    h.initializeRows([{...car,...fields}]);
    return h.state.rows[0];
  }
  const filled=capture("0.00");
  const note=h.fieldNotes(filled).get(field);
  assert.deepEqual(Array.from(h.numericObservations(field,filled[field])),[0]);
  assert.equal(filled[field],note.facts[0].text);
  assert.equal(note.rechecked.length,2);
  assert.equal(capture("50")[field],undefined);
  const held=capture("50",{[field]:"0"});
  assert.equal(String(held[field]),"0");
  assert.deepEqual(Array.from(h.fieldNotes(held).get(field).rechecked),["汽车之家 123 · 2026-01-01"]);
});

test("known agreeing evidence labels a metric even with an unattributed historical copy",()=>{
  const {hooks:h}=catalogueApp(), k="最小转弯半径(m)";
  for (const s of ["易车","懂车帝","汽车之家"]) {
    const car={...row("汽车之家+懂车帝+易车",2026,"相同读数"),[k]:"5.5|"+s+":5.50m"};
    h.initializeRows([car]);
    const r=h.state.rows[0],cell=new FakeElement("td");
    h.renderFactCell(cell,"5.5",h.fieldNotes(r).get(k),r,k,70);
    assert.equal(cell.dataset.fieldSource,s);
    assert.ok(cell.title.includes("单源提供 · "+s));
    assert.doesNotMatch(cell.title,/来源未细分/);
  }
});

test("data source explains center eligibility and sales scope only explains unknown status", () => {
  const html = fs.readFileSync(path.join(__dirname, "../docs/index.html"), "utf8");
  const sale = html.match(/id="saleScopeSection"[\s\S]*?<p class="scope-note">([^<]+)<\/p>/)[1];
  assert.equal(sale, "销售状态未知仅在“近三年全部”中显示。");
  const source = html.match(/<small class="scope-note" id="catalogueScope">([^<]+)<\/small>\s*<div id="factStats"/)[1];
  assert.equal(html.split("按北京时间滚动保留").length,2);
  assert.match(source, /按北京时间滚动保留近36个月上市的车型。纯电车型最高有效续航须超过300 km，续航未知不据此剔除。/);
  assert.match(source, /燃油手动挡/);
  assert.match(source, /远程启动/);
});

test("center requires startup and excludes fuel MT through changes, refresh, history and export", async () => {
  const {hooks:h, elements, downloads} = catalogueApp();
  const car = (name, fields) => ({...rowWithoutStartup("懂车帝",2026,name), 能源类型:"汽油", ...fields});
  const source = [
    car("汽油手动",{远程启动:"●", 变速箱类型:"懂车帝:5挡手动|手动变速箱(MT)"}),
    car("柴油手动",{远程启动:"选装", 能源类型:"柴油", 变速器:"6挡 手动(MT)"}),
    car("自动",{远程启动:"●", 变速箱类型:"8挡手自一体(AT)"}),
    car("机械自动",{远程启动:"选装", 变速箱类型:"机械式自动变速箱(AMT)"}),
    car("电动手动",{能源类型:"纯电动", 手机App远程控制:"车辆启动", 变速箱类型:"手动(MT)"}),
    car("手动座椅",{发动机远程启动:"支持", 变速箱类型:"双离合(DCT)"}),
    car("明确否定",{远程启动:"不支持", 手机App远程控制:"发动机启动"}),
    car("仅远程空调",{手机App远程控制:"空调控制", 无钥匙启动:"●"}),
    car("未提供",{})
  ];
  const original = JSON.stringify(source);
  h.initializeRows(source);
  h.clearAllFilters();
  const core = elements.get("coreConditionList");
  const checkbox = () => descendants(core).find(el => el.type==="checkbox" && el.dataset.conditionId==="remote_start");
  const names = () => Array.from(h.getFilteredRows(), x=>x.车型名称).sort();
  const expected = ["自动","机械自动","电动手动","手动座椅"].sort();
  assert.equal(h.state.rows.length, source.length);
  assert.equal(elements.get("totalCount").textContent, String(source.length));
  assert.equal(elements.get("visibleCount").textContent, String(expected.length));
  assert.deepEqual(names(),expected);
  for (const event of ["change", "refresh"]) {
    const input = checkbox();
    assert.ok(input.checked && input.disabled);
    input.checked = false;
    if (event==="change") core.dispatch("change",{target:input});
    else elements.get("applyFilterRefresh").dispatch("click");
    assert.ok(checkbox().checked && h.state.featureFilters.remote_start);
    assert.deepEqual(names(),expected);
  }
  const saved = {...h.snapshotFilters(),saleScope:"all",featureFilters:Object.freeze({remote_start:false})};
  h.applySnapshot(saved);
  assert.equal(saved.featureFilters.remote_start,false);
  assert.ok(checkbox().checked && checkbox().disabled);
  assert.deepEqual(names(),expected);
  h.exportCurrentJson();
  assert.deepEqual(JSON.parse(await downloads.at(-1).text()).map(r=>r.车型名称).sort(),expected);
  elements.get("tableMode").dispatch("click");
  const input = checkbox();
  assert.ok(input.checked && input.disabled);
  input.checked = false;
  core.dispatch("change",{target:input});
  const tableExpected=expected.concat(["汽油手动","柴油手动"]).sort();
  assert.ok(checkbox().checked && checkbox().disabled);
  assert.deepEqual(names(),tableExpected);
  h.applySnapshot({...saved,mode:"table"});
  assert.ok(checkbox().checked && checkbox().disabled);
  assert.deepEqual(names(),tableExpected);
  h.clearAllFilters();
  assert.ok(checkbox().checked && checkbox().disabled);
  assert.deepEqual(names(),tableExpected);
  assert.equal(h.snapshotFilters().featureFilters.remote_start,true);
  elements.get("centerMode").dispatch("click");
  assert.ok(checkbox().checked && checkbox().disabled);
  assert.deepEqual(names(),expected);
  assert.equal(JSON.stringify(source),original);
});

test("disabling the HIMA exclusion exposes five independent makes, never the alliance as a brand",()=>{
  const {hooks:h,elements}=catalogueApp();
  const makes=[
    ["赛力斯·问界","问界M7","AITO"],["奇瑞·智界","智界R7","LUXEED 智界"],
    ["北汽·享界","享界S9","STELATO"],["江淮·尊界","尊界S800","MAEXTRO 尊界"],["上汽·尚界","尚界H5","SAIC 尚界"]
  ];
  const vehicles=makes.flatMap(([make,series,alias])=>["鸿蒙智行",alias].map((品牌,i)=>({
    ...row("易车",2026,series+(i?" 豪华版":" 标准版")),品牌,车系:series
  })));
  h.initializeRows(vehicles.concat([
    {...row("汽车之家",2026,"未识别"),品牌:"HIMA",车系:"待确认"},
    {...row("汽车之家",2026,"车系未明"),品牌:"鸿蒙智行",车系:"待确认"},
    {...row("汽车之家",2026,"英文前缀"),品牌:"HIMA",车系:"LUXEED 智界S7"}
  ]));
  h.state.rangeFilters={};h.state.featureFilters={remote_start:true,exclude_hima:true};
  h.renderEverything();
  assert.equal(h.getFilteredRows().length,0);
  const core=elements.get("coreConditionList");
  const target=descendants(core).find(el=>el.type==="checkbox"&&el.dataset.conditionId==="exclude_hima");
  target.checked=false;core.dispatch("change",{target});
  assert.equal(h.getFilteredRows().length,13);
  const options=Array.from(h.enumChoices("车型名称")).filter(v=>v.startsWith("品牌："));
  assert.deepEqual(options.sort(),makes.map(([make])=>"品牌："+make).sort());
  for(const [make,series,alias] of makes){
    h.state.brand=make;
    const expected=make==="奇瑞·智界" ? 3 : 2;
    assert.equal(h.getFilteredRows().length,expected);
    h.state.brand="";
    h.state.columnFilters={车型名称:{operator:"oneOf",values:["品牌："+alias]}};
    assert.equal(h.getFilteredRows().length,expected);
    assert.ok(h.getFilteredRows().every(r=>r.车系===series || (make==="奇瑞·智界" && r.车系.includes("智界S7"))));
    h.state.columnFilters={};
  }
  const saved=h.snapshotFilters();
  for(const old of [{brand:"鸿蒙智行"},{columnFilters:{车型名称:{operator:"oneOf",values:["品牌：HIMA"]}}},
      {columnFilters:{品牌:{operator:"equals",value:"鸿蒙智行"}}}]) {
    h.applySnapshot({...saved,...old});
    assert.deepEqual(Array.from(h.state.columnFilters.车型名称.values).sort(),options);
    assert.equal(h.getFilteredRows().length,11);
  }
  h.state.featureFilters.exclude_hima=true;
  assert.equal(h.getFilteredRows().length,0);
});

test("five HIMA makes and rear torsion beams have independent default exclusions", () => {
  const {hooks:h,elements} = catalogueApp();
  const examples = [
    ["智界","智界R7"], ["鸿蒙智行","享界S9"], ["AITO","问界M7"],
    ["尚界","尚界H5"], ["尊界","尊界S800"], ["AITO问界","问界M5"]
  ];
  const others = [
    {...row("易车",2026,"示界样本"),品牌:"示界",前悬挂形式:"扭力梁",后悬挂形式:"多连杆式独立悬架"},
    {...row("易车",2026,"后悬未报"),品牌:"启境"},
    {...row("懂车帝",2026,"后悬一"),后悬挂形式:"纵臂扭转梁式非独立悬挂"},
    {...row("汽车之家",2026,"后悬二"),后悬挂形式:"扭力梁式非独立悬架"},
    {...row("汽车之家",2026,"整体桥"),后悬挂形式:"整体桥式非独立悬架"}
  ];
  h.initializeRows(examples.map(([品牌,车系]) => ({...row("易车",2026,车系),品牌,车系})).concat(others));
  h.renderEverything();
  const exclusions = ["exclude_hima","exclude_rear_torsion_beam"];
  const controls = [elements.get("coreConditionList"),elements.get("centerConditionList")];
  const input = i => descendants(controls[i]).find(el=>el.type==="checkbox" && el.dataset.conditionId===exclusions[i]);
  for (const i of [0,1]) assert.ok(input(i).checked && !input(i).disabled);
  h.state.rangeFilters = {};
  h.state.featureFilters = {remote_start:true,exclude_hima:h.state.featureFilters.exclude_hima,exclude_rear_torsion_beam:true};
  h.renderEverything();
  assert.deepEqual(Array.from(h.getFilteredRows(),r=>r.车型名称).sort(),["示界样本","后悬未报","整体桥"].sort());
  for (const i of [0,1]) {
    const target = input(i);
    target.checked = false;
    controls[i].dispatch("change",{target});
    assert.equal(h.getFilteredRows().length,examples.length + (i ? 5 : 3));
  }
  h.restoreDefaultFilters();
  for (const i of [0,1]) assert.equal(input(i).checked,true);
});

test("core vs common condition split and clearCoreFilters/restoreCoreDefaults only affect common conditions", () => {
  const { elements, hooks } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  const expectedCoreIds = [
    "remote_start",
    "exclude_hima",
    "bluetooth_key",
    "auto_headlight",
    "tire_pressure_display",
    "bev_heat_pump",
    "rain_sensor_wiper",
    "exclude_non_plug",
  ];
  hooks.initializeRows([
    Object.assign(row("懂车帝", 2026, "满足核心的高价燃油车"), {
      "能源类型": "汽油", "驱动方式": "前置前驱", "官方指导价": "45万",
      "远程启动": "●", "蓝牙/数字钥匙": "蓝牙钥匙", "自动头灯": "●", "胎压显示": "●", "感应雨刷功能": "雨量感应式",
    }),
    Object.assign(row("懂车帝", 2026, "缺核心的高价燃油车"), {
      "能源类型": "汽油", "驱动方式": "前置前驱", "官方指导价": "45万",
    }),
  ]);
  hooks.renderEverything();

  const coreRendered = descendants(elements.get("coreConditionList"))
    .filter(item => item.className === "center-condition-item")
    .map(item => item.dataset.conditionId);
  assert.deepEqual(coreRendered, expectedCoreIds);
  const commonRendered = descendants(elements.get("centerConditionList"))
    .filter(item => item.className === "center-condition-item")
    .map(item => item.dataset.conditionId);
  expectedCoreIds.forEach(id => assert.equal(commonRendered.includes(id), false, id + " must stay in core section"));
  assert.ok(commonRendered.includes("msrp") && commonRendered.includes("city_navigation"));

  assert.equal(hooks.getFilteredRows().length, 0);
  assert.ok(Object.keys(hooks.state.rangeFilters).length > 0);

  assert.ok(commonRendered.includes("exclude_rear_torsion_beam"));
  assert.equal(hooks.state.featureFilters.exclude_rear_torsion_beam, true);
  // Clearing common conditions keeps all core conditions active.
  elements.get("clearCoreFilters").dispatch("click");
  assert.equal(Object.keys(hooks.state.rangeFilters).length, 0);
  assert.deepEqual(Object.keys(hooks.state.featureFilters).sort(), expectedCoreIds.slice().sort());
  assert.equal(Object.keys(hooks.state.columnFilters).length, 0);
  assert.equal(hooks.getFilteredRows().length,0);
  const plug = descendants(elements.get("coreConditionList")).find(e=>e.dataset?.conditionId==="exclude_non_plug" && e.type==="checkbox");
  plug.checked=false;
  elements.get("coreConditionList").dispatch("change",{target:plug});
  assert.deepEqual(Array.from(hooks.getFilteredRows(), r => r["车型名称"]), ["满足核心的高价燃油车"]);

  // Restoring common defaults preserves optional core choices and repairs mandatory ones.
  delete hooks.state.featureFilters.exclude_hima;
  delete hooks.state.featureFilters.remote_start;
  hooks.state.featureFilters.front_seat_flat = true;
  elements.get("restoreCoreDefaults").dispatch("click");
  assert.equal(hooks.state.featureFilters.remote_start, true);
  assert.equal("exclude_hima" in hooks.state.featureFilters, false);
  assert.equal(hooks.state.featureFilters.exclude_rear_torsion_beam, true);
  assert.equal(hooks.state.featureFilters.bluetooth_key, true, "restoreCoreDefaults must preserve checked core conditions");
  assert.equal("front_seat_flat" in hooks.state.featureFilters, false, "restoreCoreDefaults resets common conditions");
  assert.equal(hooks.state.featureFilters.city_navigation, true, "restoreCoreDefaults restores default common feature");
  assert.ok(Object.keys(hooks.state.rangeFilters).length > 0);
  assert.equal(hooks.getFilteredRows().length, 0);
});

test("multi-value tire specs wrap standard vs optional wheel sizes onto separate lines and narrow width", () => {
  const { elements, hooks, flushFrames } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  assert.equal(hooks.formatTableCellDisplayText("前轮胎规格", "225/60 R18"), "225/60 R18");
  assert.equal(hooks.formatTableCellDisplayText("前轮胎规格", "225/60 R18 / 255/45 R20|225/60 R18"), "？ 225/60 R18\n？ 255/45 R20");
  assert.equal(hooks.formatTableCellDisplayText("前轮胎规格", "● 225/60 R18"), "225/60 R18");
  assert.equal(hooks.formatTableCellDisplayText("前轮胎规格", "○ 225/60 R18"), "○ 225/60 R18");

  hooks.initializeRows([
    Object.assign(row("汽车之家", 2026, "选装轮胎样本"), {
      "前轮胎规格": "● 225/60 R18 / ○ 255/45 R20|225/60 R18",
      "后轮胎规格": "● 225/60 R18 / ○ 255/45 R20",
    }),
  ]);
  hooks.clearAllFilters();
  elements.get("tableMode").dispatch("click");
  hooks.state.visibleColumns = new Set(["车型名称", "前轮胎规格", "后轮胎规格"]);
  hooks.renderEverything();
  flushFrames();

  const widthMap = hooks.computeTableColumnWidthMap(["车型名称", "前轮胎规格", "后轮胎规格"], hooks.state.rows);
  assert.ok(widthMap["前轮胎规格"] <= 110, `前轮胎规格 width=${widthMap["前轮胎规格"]}`);
  const rowCells = elements.get("tableBody").children[0].children;
  for (const cell of [rowCells[1], rowCells[2]]) {
    assert.deepEqual(cell.children.map(el => el.textContent), ["● 225/60 R18", "○ 255/45 R20"]);
    assert.ok(cell.children[1].className.includes("equipment-optional"));
    assert.ok(!cell.children[0].className.includes("equipment-optional"));
  }
  assert.equal(hooks.formatTableCellDisplayText("后轮胎规格", "225/60 R18|255/45 R20"),
    "？ 225/60 R18\n？ 255/45 R20", "differing source reports alone do not prove optionality");
  assert.equal(hooks.formatTableCellDisplayText("后轮胎规格", "245/45 R20 / 245/40 R21 / 255/45 R20"),
    "？ 245/45 R20\n？ 245/40 R21\n？ 255/45 R20");
  assert.equal(hooks.formatTableCellDisplayText("前轮胎规格", "● 225/60 R18 / ○ 255/45 R20"),
    "● 225/60 R18\n○ 255/45 R20");
  assert.ok(String(rowCells[1].className).split(/\s+/).includes("col-multiline-cell"));
});

test("方向盘功能 includes native and split features with their own option markers", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));

  hooks.initializeRows([
    Object.assign(row("汽车之家", 2026, "无总功能仅分拆"), {
      "多功能方向盘": "●",
      "方向盘加热": "懂车帝:●|易车:●",
      "方向盘离手检测": "标配",
      "方向盘记忆": "○ 2000元",
      "方向盘换挡": "不支持",
    }),
    Object.assign(row("懂车帝", 2026, "自带总功能"), {
      "方向盘功能": "多功能控制|记忆",
      "方向盘加热": "●",
    }),
  ]);
  assert.equal(hooks.state.rows[0]["方向盘功能"], "● 多功能控制|● 加热|○ 记忆|● 离手检测");
  assert.equal(hooks.state.rows[1]["方向盘功能"], "多功能控制|记忆|● 加热");
});

test("normalizes VTOL discharge, L2 levels, TOPS compute + 2-line header, turning radius units, and trunk 12V confirmation", () => {
  const { hooks, elements } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));

  assert.equal(hooks.formatColumnHeaderText("辅助驾驶芯片算力(TOPS)"), "辅助驾驶芯片\n算力(TOPS)");

  hooks.initializeRows([
    Object.assign(row("懂车帝", 2026, "归一主样"), {
      "VTOL最大对外放电功率": "6KW|6",
      "辅助驾驶级别": "L2级|L2",
      "辅助驾驶芯片算力(TOPS)": "待查|1500 TOPS",
      "最小转弯半径": "5.50",
      "行李舱电源接口": "●",
      "行李舱12V电源接口": "●",
    }),
    Object.assign(row("汽车之家", 2026, "单值与TOPS样"), {
      "VTOL最大对外放电功率": "6",
      "辅助驾驶级别": "●|L2级",
      "辅助驾驶芯片算力(TOPS)": "254TOPS",
      "最小转弯半径": "5.5",
      "行李舱电源接口": "●",
    }),
    Object.assign(row("易车", 2026, "未归并混合样"), {
      "VTOL最大对外放电功率": "6KW",
      "辅助驾驶级别": "L2级",
      "辅助驾驶芯片算力(TOPS)": "1500|1500TOPS",
      "最小转弯半径": "5.5|5.5m",
      "行李舱电源接口": "220V",
    }),
    Object.assign(row("懂车帝", 2026, "纯待查与算力样"), {
      "辅助驾驶芯片算力(TOPS)": "待查",
      "行李舱电源接口": "●",
      "行李舱12V电源接口": "○ 暂无价格",
    }),
    Object.assign(row("懂车帝", 2026, "芯片算力合并样"), {
      "辅助驾驶芯片算力(TOPS)": "●|254 TOPS",
    }),
  ]);

  assert.equal(hooks.state.rows[0]["VTOL最大对外放电功率"], "6kW");
  assert.equal(hooks.state.rows[1]["VTOL最大对外放电功率"], "6kW");
  assert.equal(hooks.state.rows[2]["VTOL最大对外放电功率"], "6kW");

  assert.equal(hooks.state.rows[0]["辅助驾驶级别"], "L2");
  assert.equal(hooks.state.rows[1]["辅助驾驶级别"], "L2");
  assert.equal(hooks.state.rows[2]["辅助驾驶级别"], "L2");

  assert.equal(hooks.state.rows[0]["辅助驾驶芯片算力(TOPS)"], "1500");
  assert.equal(hooks.state.rows[1]["辅助驾驶芯片算力(TOPS)"], "254");
  assert.equal(hooks.state.rows[2]["辅助驾驶芯片算力(TOPS)"], "1500");
  assert.equal(hooks.state.rows[3]["辅助驾驶芯片算力(TOPS)"], "-");
  assert.equal(hooks.state.rows[4]["辅助驾驶芯片算力(TOPS)"], "254");

  assert.equal(hooks.state.rows[0]["最小转弯半径(m)"], 5.5);
  assert.equal(hooks.state.rows[1]["最小转弯半径(m)"], 5.5);
  assert.equal(hooks.state.rows[2]["最小转弯半径(m)"], 5.5);

  assert.equal(hooks.state.rows[0]["行李舱电源接口"], "12V");
  assert.equal(hooks.state.rows[1]["行李舱电源接口"], "●");
  assert.equal(hooks.state.rows[2]["行李舱电源接口"], "220V");
  assert.equal(hooks.state.rows[3]["行李舱电源接口"], "●");

  const widthMap = hooks.computeTableColumnWidthMap(["车型名称", "辅助驾驶芯片算力(TOPS)"], hooks.state.rows);
  assert.ok(widthMap["辅助驾驶芯片算力(TOPS)"] >= 112 && widthMap["辅助驾驶芯片算力(TOPS)"] <= 120, `TOPS width=${widthMap["辅助驾驶芯片算力(TOPS)"]}`);

  hooks.state.visibleColumns = new Set(["车型名称", "辅助驾驶芯片算力(TOPS)"]);
  hooks.renderTableHead();
  const headerTexts = elements.get("tableHead").children[2].children
    .map((th) => th.children[0].children[0].textContent);
  assert.ok(headerTexts.includes("辅助驾驶芯片\n算力(TOPS)"));
});

test("Galaxy TT flagship matches each verified chip to its own TOPS reading and keeps filters numeric", () => {
  const { hooks, elements } = loadAppForTest();
  const column = "辅助驾驶芯片算力(TOPS)";
  hooks.state.config = {
    conditions: [],
    defaultVisibleColumns: [column],
    columnAliases: { [column]: ["芯片算力"] },
    reviewedEvidence: JSON.parse(fs.readFileSync(path.join(__dirname,"../config/filter_conditions.json"),"utf8")).reviewedEvidence,
  };
  const base = {
    ...row("仅汽车之家", 2026, "基础样本"),
    "品牌": "吉利银河",
    "车系": "银河TT",
    "辅助驾驶芯片": "英伟达 Drive Thor-U / 地平线J6M",
    "芯片总算力": "700 TOPS",
    "选装包列表": JSON.stringify({ "科技舒享包套装": { "状态": "选配", "描述": "包含：千里浩瀚辅助驾驶H7方案、CCD底盘" } }),
  };
  const model = (id, name, overrides = {}) => ({ ...base, "车款ID": id, "车型名称": name, ...overrides });
  hooks.initializeRows([
    model("77777", "银河TT 2026款 640 后驱旗舰"),
    model("79173", "银河TT 2026款 725 后驱旗舰"),
    model("77841", "银河TT 2026款 Ultra"),
    model("78853", "银河TT 2026款 640 后驱尊享", { "芯片算力": "●" }),
    model("9999", "其他样本", { "辅助驾驶芯片": "地平线 J6M", [column]: "J6M" }),
  ]);
  const [flagship640, flagship725, ultra, unquantified] = hooks.state.rows;
  const standard = "标配 地平线 J6M · 128 TOPS";
  const optional = "选配 英伟达 Drive Thor-U · 700 TOPS";
  assert.equal(flagship640[column], standard + "|" + optional);
  assert.equal(flagship725[column], flagship640[column]);
  assert.equal(hooks.formatTableCellDisplayText(column, flagship640[column]), "● 128 TOPS\n○ 700 TOPS");
  assert.equal(hooks.formatTableCellDisplayText("辅助驾驶芯片", flagship640["辅助驾驶芯片"], flagship640),
    "● 地平线 J6M\n○ 英伟达 Drive Thor-U");
  assert.equal(hooks.formatTableCellDisplayText("座椅", "选配 通风|标配 加热"), "● 加热\n○ 通风");
  assert.equal(hooks.formatTableCellDisplayText("侧气囊", "前●/后○"), "● 前\n○ 后");
  assert.equal(hooks.formatTableCellDisplayText("音响", "○ 2000元|●"), "●\n○ 2000元");
  assert.equal(hooks.formatTableCellDisplayText("座椅", "通风（选配）"), "○ 通风");
  assert.equal(hooks.formatTableCellDisplayText("声道", "2|4"), "2|4");
  hooks.state.visibleColumns = new Set(["辅助驾驶芯片", column]);
  hooks.renderTableBody([flagship640]);
  assert.deepEqual(descendants(elements.get("tableBody")).filter(el =>
    el.className && el.className.includes("equipment-optional")).map(el => el.textContent).sort(),
    ["○ 700 TOPS", "○ 英伟达 Drive Thor-U"]);
  assert.equal(ultra[column], undefined);
  assert.equal(unquantified[column], "-");
  hooks.state.saleScope = "all";
  hooks.state.visibleColumns = new Set([column]);
  hooks.renderTableHead();
  assert.equal(descendants(elements.get("tableHead")).filter(input => input.tagName === "INPUT" && input.type === "number").length, 2);
  for (const value of ["128", "700", "6"]) {
    hooks.state.columnFilters = { [column]: { operator: "range", min: value, max: value } };
    const ids = Array.from(hooks.getFilteredRows(), result => result["车款ID"]);
    assert.deepEqual(ids, value === "6" ? [] : ["77777", "79173"]);
  }
});

test("ignores legacy series-polluted raw sensor counts when canonical unit count is already a clean single value", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));

  hooks.initializeRows([
    Object.assign(row("仅懂车帝", 2026, "北京越野BJ30"), {
      "毫米波雷达数量": "待查|2|3|5",
      "毫米波雷达数量(个)": "2",
      "超声波雷达数量": "待查|4|8|10",
      "超声波雷达数量(个)": "4",
    }),
    Object.assign(row("仅懂车帝", 2026, "捷途旅行者C-DM"), {
      "毫米波雷达数量": "待查|3",
      "毫米波雷达数量(个)": "2",
    }),
    Object.assign(row("汽车之家+懂车帝", 2026, "跨源冲突保留"), {
      "毫米波雷达数量": "汽车之家:1个|懂车帝:3",
      "毫米波雷达数量(个)": "2",
    }),
  ]);

  assert.equal(hooks.state.rows[0]["毫米波雷达数量(个)"], "2");
  assert.equal(hooks.state.rows[0]["超声波雷达数量(个)"], "4");
  assert.equal(hooks.state.rows[1]["毫米波雷达数量(个)"], "2");
  assert.equal(hooks.state.rows[2]["毫米波雷达数量(个)"], "2|汽车之家:1|懂车帝:3");
});

test("zero_to_hundred caps max at 10, range inputs validate relative min/max without breaking typing, and selected tags format two-sided bounds", () => {
  const { elements, hooks } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  hooks.initializeRows([
    Object.assign(row("懂车帝", 2026, "性能款"), { "能源类型": "纯电动", "官方指导价": "25万", "百公里加速(s)": "4.5", "纯电续航(km)": "500" }),
  ]);
  hooks.renderEverything();

  const findCenterInput = (id, side) => descendants(elements.get("centerConditionList")).find(
    (n) => n.dataset && n.dataset.conditionId === id && n.dataset.side === side
  );

  const zMin = findCenterInput("zero_to_hundred", "min");
  const zMax = findCenterInput("zero_to_hundred", "max");
  assert.equal(zMax.max, "10");
  assert.equal(zMin.max, "7");

  // Hard max clamp to 10 on input
  zMax.value = "12";
  elements.get("centerConditionList").dispatch("input", { target: zMax });
  assert.equal(zMax.value, "10");
  assert.equal(hooks.state.rangeFilters.zero_to_hundred.max, "10");

  zMax.value = "10.5";
  elements.get("centerConditionList").dispatch("input", { target: zMax });
  assert.equal(zMax.value, "10");

  // Prefix typing into max ("1" on the way to "10") when min=4 must NOT overwrite DOM "1" during input
  zMin.value = "4";
  elements.get("centerConditionList").dispatch("change", { target: zMin });
  zMax.value = "1";
  elements.get("centerConditionList").dispatch("input", { target: zMax });
  assert.equal(zMax.value, "1");
  zMax.value = "10";
  elements.get("centerConditionList").dispatch("input", { target: zMax });
  assert.equal(zMax.value, "10");
  let tags = elements.get("selectedTags").children.map((t) => t.textContent);
  assert.ok(tags.includes("4 ≤ 百公里加速 ≤ 10"), `tags=${tags}`);

  // Committing max < min on change clamps max to min; setting min > max clamps min to max
  zMax.value = "3";
  elements.get("centerConditionList").dispatch("change", { target: zMax });
  assert.equal(zMax.value, "4");
  assert.equal(hooks.state.rangeFilters.zero_to_hundred.max, "4");

  zMax.value = "7";
  elements.get("centerConditionList").dispatch("change", { target: zMax });
  zMin.value = "8";
  elements.get("centerConditionList").dispatch("change", { target: zMin });
  assert.equal(zMin.value, "7");
  assert.equal(hooks.state.rangeFilters.zero_to_hundred.min, "7");

  // ev_range: typing "5" -> "50" -> "500" when min=200 produces "200 ≤ 纯电续航 ≤ 500"; committing "100" clamps to 200
  const evMax = findCenterInput("ev_range", "max");
  for (const draft of ["5", "50"]) {
    evMax.value = draft;
    elements.get("centerConditionList").dispatch("input", { target: evMax });
    assert.equal(evMax.value, draft);
  }
  evMax.value = "500";
  elements.get("centerConditionList").dispatch("input", { target: evMax });
  assert.equal(evMax.value, "500");
  tags = elements.get("selectedTags").children.map((t) => t.textContent);
  assert.ok(tags.includes("200 ≤ 纯电续航 ≤ 500"), `tags=${tags}`);

  evMax.value = "100";
  elements.get("centerConditionList").dispatch("change", { target: evMax });
  assert.equal(evMax.value, "200");

  // Table header numeric range inputs enforce hardMax=10, relative bounds, and format chip "4 ≤ 百公里加速(s) ≤ 7"
  hooks.clearAllFilters();
  elements.get("tableMode").dispatch("click");
  hooks.state.visibleColumns = new Set(["车型名称", "百公里加速(s)"]);
  hooks.renderEverything();
  const colMin = descendants(elements.get("tableHead")).find(
    (n) => n.dataset && n.dataset.column === "百公里加速(s)" && n.dataset.columnBound === "min"
  );
  const colMax = descendants(elements.get("tableHead")).find(
    (n) => n.dataset && n.dataset.column === "百公里加速(s)" && n.dataset.columnBound === "max"
  );
  assert.equal(colMax.max, "10");
  colMax.value = "11.2";
  elements.get("tableHead").dispatch("input", { target: colMax });
  assert.equal(colMax.value, "10");
  colMin.value = "4";
  elements.get("tableHead").dispatch("change", { target: colMin });
  colMax.value = "7";
  elements.get("tableHead").dispatch("change", { target: colMax });
  const chips = elements.get("activeFilters").children.map((c) => c.textContent);
  assert.ok(chips.some((c) => c.startsWith("4 ≤ 百公里加速(s) ≤ 7")), `chips=${chips}`);
  colMin.value = "9";
  elements.get("tableHead").dispatch("change", { target: colMin });
  assert.equal(colMin.value, "7");

  // Non-finite inputs (1e309 / -1e309) and legacy snapshots cannot bypass hardMax=10 or relative bounds
  colMax.value = "1e309";
  elements.get("tableHead").dispatch("input", { target: colMax });
  assert.equal(colMax.value, "10");

  const strippedConfig = JSON.parse(JSON.stringify(hooks.state.config));
  strippedConfig.conditions.find((c) => c.id === "zero_to_hundred").hardMax = undefined;
  delete strippedConfig.conditions.find((c) => c.id === "zero_to_hundred").hardMax;
  hooks.state.config = strippedConfig;
  hooks.applySnapshot({
    rangeFilters: { zero_to_hundred: { min: "4", max: "15" }, ev_range: { min: "500", max: "150" }, curb_weight: { min: "1e309", max: "2000" } },
    columnFilters: { "百公里加速(s)": { operator: "range", min: "1e309", max: "12" } },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(hooks.state.rangeFilters.zero_to_hundred)), { min: "4", max: "10" });
  assert.deepEqual(JSON.parse(JSON.stringify(hooks.state.rangeFilters.ev_range)), { min: "500", max: "500" });
  assert.deepEqual(JSON.parse(JSON.stringify(hooks.state.rangeFilters.curb_weight)), { min: "", max: "2000" });
  assert.deepEqual(JSON.parse(JSON.stringify(hooks.state.columnFilters["百公里加速(s)"])), { operator: "range", min: "10", max: "10" });

  // Configured hardMax > 10 or inverted defaults cannot bypass 10s cap on restoreDefaultFilters
  const badDefaultConfig = JSON.parse(JSON.stringify(hooks.state.config));
  const zCond = badDefaultConfig.conditions.find((c) => c.id === "zero_to_hundred");
  zCond.hardMax = 15;
  zCond.defaultMin = "12";
  zCond.defaultMax = "15";
  hooks.state.config = badDefaultConfig;
  hooks.restoreDefaultFilters();
  assert.deepEqual(JSON.parse(JSON.stringify(hooks.state.rangeFilters.zero_to_hundred)), { min: "10", max: "10" });
});

test("zone choices retain standard, optional, price and source evidence in their parent column", () => {
  const { hooks } = loadAppForTest();
  const fields = hooks.normalizeRowColumns([{
    "温度分区控制": "双区空调",
    "温度分区控制(三区空调)": "懂车帝:●|汽车之家:○ 2000元",
    "温度分区控制（四区空调）": "易车:○ 暂无价格",
    "温度分区控制(五区空调)": "不支持",
  }])[0];
  assert.deepEqual(Array.from(fields["温度分区控制"].split("|")), [
    "双区空调", "懂车帝:三区空调", "汽车之家:选配 三区空调（2000元）", "易车:选配 四区空调（暂无价格）",
  ]);
  assert.ok(!Object.keys(fields).some(k => /^温度分区控制[(（]/.test(k)));
});

test("a standalone optional seat-count status belongs to the seat layout", () => {
  const { hooks } = loadAppForTest();
  const sample = { "数据来源": "仅懂车帝", "座位数(个)": "5", "座椅布局": "2+3+2|2+3", "7座_2": "选配" };
  const [option, bundle] = hooks.normalizeRowColumns([sample, { ...sample, "7座_1": "七座舒适套件、后排加热" }]);
  assert.equal(option["座椅布局"], "2+3+2|2+3|懂车帝:选配 7座");
  assert.equal(option["座位数(个)"], "5");
  assert.equal(option["7座_2"], undefined);
  assert.equal(bundle["座椅布局"], sample["座椅布局"]);
});

test("warranty terms retain restrictions while equivalent values and same listing months collapse", () => {
  const { hooks } = loadAppForTest();
  const note = "（责任免除条款以官方为准）";
  const unlimited = "不限年限/不限里程(责任免除条款以官方为准)";
  const limited = "终身质保/非营运" + note;
  const sample = (name, launch, term) => ({ ...row("易车", 2026, name), 上市时间: launch, 整车质保: term });
  hooks.initializeRows([
    sample("甲", "汽车之家:2026-06-16|懂车帝:2026.06", "8年或16万公里|八年或16万公里"),
    sample("乙", "易车:2026-09-15|懂车帝:2026.06|汽车之家:2026-09-02", unlimited + "|" + limited + "|终身质保" + note),
    sample("丙", "2026-01-13", "汽车之家:十年或二十万公里|懂车帝:10年或20万公里"),
    sample("丁", "2026.02", unlimited + "|首任车主" + limited),
    sample("戊", "2026.05", "8年或16万公里|八年或15万公里"),
  ]);
  const [a,b,c,d,e] = hooks.state.rows;
  assert.equal(a.上市时间, "2026-06");
  assert.equal(a.整车质保, "8年或16万公里");
  assert.equal(b.整车质保, limited);
  assert.equal(b.上市时间, "懂车帝:2026-06|易车、汽车之家:2026-09");
  assert.equal(c.上市时间, "2026-01");
  assert.equal(c.整车质保, "10年或20万公里");
  assert.equal(d.整车质保, "不限年限/不限里程" + note);
  assert.equal(d.首任车主质保政策, "首任车主" + limited);
  assert.equal(e.整车质保, "8年或16万公里|8年或15万公里");
  hooks.clearAllFilters();
  hooks.state.sortLevels = [{field:"上市时间",dir:"asc"}];
  assert.deepEqual(Array.from(hooks.getFilteredRows(), r => r.上市时间.slice(0, 7)).slice(0, 3),
    ["2026-01", "2026-02", "2026-05"]);
});

test("frontend defaults supersede archive settings and fall back for legacy hosts", async () => {
  const app = loadAppForTest();
  const current = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  const legacy = { conditions: [{ id: "curb_weight", type: "range", defaultMax: "2000" }] };
  let available = true;
  app.setFetch(async url => {
    if (url === "frontend-filter-conditions.json") {
      return available ? {ok:true, json:async () => current} : {ok:false, status:404};
    }
    assert.equal(url, "filter_conditions.json");
    return {ok:true, json:async () => legacy};
  });
  app.hooks.state.config = await app.hooks.loadFilterConfig();
  app.hooks.initializeRows([]);
  assert.equal(app.hooks.state.rangeFilters.curb_weight.max, "2200");
  assert.equal(app.hooks.state.rangeFilters.vehicle_length, undefined);
  available = false;
  assert.equal(await app.hooks.loadFilterConfig(), legacy);
});

test("unit columns migrate old names and keep numeric observations, zero and range filters", () => {
  const { hooks, elements } = loadAppForTest();
  hooks.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  const radius = "最小转弯半径(m)", cost = "6万公里保养总成本预估(元)";
  hooks.initializeRows([
    {...row("易车", 2026, "单值"), "最小转弯半径": "汽车之家:5.70m|懂车帝:5.7", "6万公里保养总成本预估": "3240.0元"},
    {...row("易车", 2026, "分歧"), [radius]: "5.7", "最小转弯半径": "5.9m", [cost]: "0元"},
    {...row("易车", 2026, "边界"), "最小转弯半径_m_":"5.5米", "6万公里保养总成本预估": "4200.00元|4200"},
  ]);
  const [a,b,c] = hooks.state.rows;
  assert.equal(a[radius],5.7);
  assert.equal(a[cost],3240);
  assert.equal(b[cost],0);
  assert.deepEqual(Array.from(b[radius]),[5.7,5.9]);
  assert.equal(c[radius],5.5);
  assert.equal(c[cost],4200);
  assert.ok(!hooks.state.columns.includes("最小转弯半径"));
  assert.ok(!hooks.state.columns.includes("6万公里保养总成本预估"));
  hooks.clearAllFilters();
  hooks.state.visibleColumns = new Set([radius,cost]);
  hooks.renderTableHead();
  for (const column of [radius, cost]) {
    const inputs=descendants(elements.get("tableHead")).filter(x=>x.dataset?.column===column && x.type==="number");
    assert.deepEqual(inputs.map(i=>i.dataset.columnBound),["min","max"]);
  }
  hooks.applySnapshot({...hooks.snapshotFilters(),visibleColumns:["6万公里保养总成本预估","最小转弯半径"],
    columnFilters:{"最小转弯半径":{operator:"range",max:"5.7"},"6万公里保养总成本预估":{operator:"lte",value:"3240元"}}});
  assert.ok(hooks.state.visibleColumns.has(cost) && hooks.state.visibleColumns.has(radius));
  assert.deepEqual(Array.from(hooks.getFilteredRows(),r=>r["车型名称"]),["单值"]);
});

test("table and sidebar enum pickers support exact OR, composite names, history and manual input", () => {
  const {hooks,elements} = loadAppForTest();
  const column="进气形式";
  hooks.state.config = {conditions:[], defaultVisibleColumns:[column,"电机类型"]};
  hooks.initializeRows(["涡轮增压","双涡轮增压","自然吸气","易车:涡轮增压|懂车帝:涡轮增压","未知"].map((s,i)=>
    ({...row("易车",2026,"试驾"+i), [column]:s, 电机类型:i===1 ? "交流异步" : "永磁/同步"})));
  hooks.clearAllFilters();
  hooks.state.mode="table";
  hooks.renderEverything();
  const head=elements.get("tableHead");
  const header=()=>descendants(head).find(el=>el.dataset?.column===column && el.tagName==="INPUT");
  const picker=()=>hooks.enumPanel();
  const choices=()=>descendants(picker()).filter(el=>el.type==="checkbox");
  const apply=()=>descendants(picker()).find(el=>el.tagName==="BUTTON" && el.textContent.startsWith("应用")).dispatch("click");
  const check=(term)=>{const input=choices().find(el=>el.value===term);input.checked=true;input.dispatch("change");};
  header().dispatch("focus");
  assert.equal(choices()[0].value,"涡轮增压");
  assert.equal(choices().length,3);
  check("涡轮增压");check("自然吸气");apply();
  assert.equal(picker(),null);
  assert.equal(hooks.getFilteredRows().length,3);
  const saved=JSON.parse(JSON.stringify(hooks.snapshotFilters()));
  const edit=header();edit.value="涡轮";head.dispatch("input",{target:edit});
  assert.equal(hooks.getFilteredRows().length,3);
  assert.ok(hooks.getFilteredRows().some(r=>r[column]==="双涡轮增压"));
  hooks.applySnapshot(saved);
  assert.equal(hooks.getFilteredRows().length,3);
  assert.ok(!hooks.getFilteredRows().some(r=>r[column]==="双涡轮增压"));
  hooks.clearAllFilters();
  const select=elements.get("fieldSelect");
  select.value="电机类型";select.dispatch("change");
  elements.get("fieldValue").dispatch("click");
  assert.deepEqual(choices().map(i=>i.value), ["永磁/同步","交流异步"]);
  check("交流异步");apply();
  assert.equal(hooks.getFilteredRows().length,1);
  assert.equal(hooks.getFilteredRows()[0][column],"双涡轮增压");
  assert.ok(hooks.state.visibleColumns.has("电机类型"));
  hooks.clearAllFilters();
  select.value = column;
  select.dispatch("change");
  elements.get("fieldValue").value = "自然吸气";
  elements.get("fieldOperator").value = "equals";
  elements.get("applyFieldFilter").dispatch("click");
  assert.deepEqual(Array.from(hooks.getFilteredRows(), r => r[column]), ["自然吸气"]);
});

test("a uniquely anchored historical range rejoins only its complete provider version",()=>{
  const {hooks:h}=catalogueApp(December2026), field="纯电续航(km)";
  const past={...row("仅汽车之家",2025,"测试车系 2025款 尊享版"),车款ID:"43210",能源类型:"增程式",
    "轴距(mm)":"2930","电池能量(kWh)":"40.2","座位数(个)":"5",[field]:"302|210",整车质保:"5年或12万公里"};
  const current={...past,车款ID_汽车之家:"43210",车型名称:"测试车系 2025款 增程 尊享版",
    [field]:"CLTC:302 / WLTC:210",整车质保:"4年或10万公里"};
  for(const rows of [[past,current],[current,past]]) {
    h.initializeRows(rows);
    assert.equal(h.state.rows.length,1);
    const r=h.state.rows[0];
    assert.match(r[field],/CLTC:302/);assert.match(r[field],/WLTC:210/);
    assert.ok(h.flagged(h.fieldNotes(r).get("整车质保")),"unrelated differences survive linkage");
    assert.equal(past.车款ID_汽车之家,undefined);
  }
  for (const patch of [{"电池能量(kWh)":"42"},{"轴距(mm)":"2980"},{车款ID:"43211"},
      {品牌:"其他"},{官方指导价:"22万"},{年款:"2024"},{车型名称:"测试车系 2025款 尊享版+"},
      {[field]:"301|210"},{[field]:"CLTC:210 / WLTC:302"},{[field]:"302|210|180"},
      {数据来源:"仅易车"},{车款ID_懂车帝:"89123"},{能源类型:"插电式混合动力"}]) {
    h.initializeRows([{...past,...patch},current]);
    assert.equal(h.state.rows.length,2,JSON.stringify(patch));
  }
  h.initializeRows([past,current,{...past,车型名称:"测试车系 2025款 竞速版"}]);
  assert.ok(h.state.rows.length>=2);
  const phev={...past,车系:"城市 PHEV",能源类型:"插电式混合动力",车型名称:"城市新能源 2025款 125km 舒适版",
    [field]:"125|95",数据来源:"汽车之家+懂车帝(车系级)"};
  h.initializeRows([phev,{...phev,数据来源:"仅汽车之家",车款ID_汽车之家:"43210",
    车型名称:"城市 PHEV 2025款 125km 舒适版",[field]:"CLTC:125 / WLTC:95"}]);
  assert.equal(h.state.rows.length,1);
});

test("complete labelled cycle pairs retain their original attribution and gain a dated source only once",()=>{
  const {hooks:h}=catalogueApp(),k="纯电续航(km)",title="2025款 增程 智享版";
  const entry={...row("汽车之家+易车",2025,title),车款ID_汽车之家:"71217",能源类型:"增程式",
    [k]:"CLTC:302 / WLTC:210"};
  const key="汽车之家|71217|测试品牌|测试车系|2025",tag="aws-raw-20261215T103247Z";
  const meta=[tag,"8844",title,"20万","c".repeat(64)],cycles={CLTC:"302",WLTC:"210"};
  const reports=(values=cycles,patch={},extra={})=>{
    h.state.marketFeed={[key]:{rangeCycles:[meta,"增程式",values],...extra}};
    h.initializeRows([{...entry,...patch}]);
    return h.fieldNotes(h.state.rows[0]).get(k).facts;
  };
  const facts=reports();
  assert.ok(facts.some(f=>f.source==="来源未细分"));
  assert.deepEqual([...facts].filter(f=>f.tag===tag).map(f=>f.text),["CLTC:302","WLTC:210"]);
  assert.ok(reports(cycles,{数据来源:"仅汽车之家"}).every(f=>!f.tag));
  for (const result of [reports({CLTC:"210",WLTC:"302"}),reports({CLTC:"302",WLTC:"210",NEDC:"360"}),
      reports(cycles,{官方指导价:"21万"}),reports(cycles,{}, {trimIdentity:[tag,"8844",title,"20万","a".repeat(64)]})]) {
    assert.ok(result.every(f=>!f.tag));
  }
});

test("only a unique dated edition can label both distances on another listing",()=>{
  const {hooks:h}=catalogueApp(),k="纯电续航(km)";
  const attrs={"长(mm)":"4800","宽(mm)":"1900","高(mm)":"1680","轴距(mm)":"2800","整备质量(kg)":"1870",
    "座位数(个)":"5",上市时间:"2025-02",能源类型:"插电式混合动力",驱动方式:"前置前驱",
    "电池容量(kWh)":"26.4","电动机总功率(kW)":"120"};
  const label="2025款 1.5T 160km 智享版 5座";
  const anchor={...row("仅汽车之家",2025,label),...attrs,车款ID_汽车之家:"72166",[k]:"CLTC:160 / WLTC:120"};
  const raw={...row("仅懂车帝",2025,"1.5T 160km智享版"),...attrs,车款ID_懂车帝:"244411",[k]:"120|160"};
  const key="汽车之家|72166|测试品牌|测试车系|2025",tag="aws-raw-20261215T103247Z";
  const meta=[tag,"8866",label,"20万","b".repeat(64)];
  const values={CLTC:"160",WLTC:"120"};
  const show=(patch={},cycles=values,source=anchor,extra=[])=>{
    h.state.marketFeed={[key]:{rangeCycles:[meta,attrs.能源类型,cycles]}};
    h.initializeRows([source,{...raw,...patch},...extra]);
    return h.state.rows.find(r=>r.车型名称===(patch.车型名称||raw.车型名称));
  };
  function shortTitle(title,variant="智享版",patch={},third) {
    const edition="2025款 "+title+" 智享版 5座";
    h.state.marketFeed={[key]:{rangeCycles:[[tag,"8866",edition,"20万",meta[4]],attrs.能源类型,values]}};
    const power={"排量(L)":"1.5",进气形式:"涡轮增压"};
    const extra={...row("仅易车",2025,label),...attrs,...power,车款ID_易车:"789",
      易车车型链接:"https://car.yiche.com/demo/m789/peizhi/",[k]:"CLTC:160 / WLTC:120",...third};
    const group=[{...anchor,...power,车型名称:edition},{...raw,...power,车型名称:variant,...patch}];
    h.initializeRows(third ? [extra,...group] : group);
    if (third) assert.equal(h.state.rows.length,3);
    const found=h.state.rows.find(r=>r.车型名称===variant);
    assert.ok(found);
    return h.fieldNotes(found).get(k)?.resolution?.value;
  }
  assert.equal(shortTitle("160KM"),"CLTC:160 · WLTC:120");
  assert.equal(shortTitle("160KM","智享版",{},{}),"CLTC:160 · WLTC:120");
  for (const third of [{车型名称:"1.5T 160km 智享版+"},{车型名称:"1.6T 160km 智享版"},
      {[k]:"CLTC:120 / WLTC:160"},{[k]:"120|160"},{[k]:""},{"电池容量(kWh)":"27.2"},
      {"电动机总功率(kW)":""},{进气形式:"自然吸气"}]) {
    assert.equal(shortTitle("160KM","智享版",{},third),undefined,JSON.stringify(third));
  }
  for (const title of ["160","120km","180km","160km 改款"]) assert.equal(shortTitle(title),undefined,title);
  assert.equal(shortTitle("160km","智享版+"),undefined);
  assert.equal(shortTitle("160km","智享版",{[k]:"159|120"}),undefined);
  assert.equal(shortTitle("160km","智享版",{上市时间:"2025-03"}),undefined);
  const car=show(),note=h.fieldNotes(car).get(k);
  assert.equal(h.state.rows.length,2);
  assert.equal(car[k],"CLTC:160 · WLTC:120");
  assert.equal(raw[k],"120|160");
  assert.equal(note.resolution.previous,"120/160");
  assert.deepEqual(expandedSkuList(h,car),["https://www.dongchedi.com/auto/params-carIds-244411"]);
  assert.ok(note.facts.some(f=>f.source==="汽车之家" && f.tag===tag && f.url.includes("72166")));
  assert.ok(note.facts.some(f=>f.source==="懂车帝" && f.text==="120"));
  for (const patch of [{车型名称:"1.5T 160km智享版+"},{车型名称:"1.5T 160km智享版 7座"},
      {车型名称:"改款 1.5T 160km智享版"},{"整备质量(kg)":"1875"},{"电池容量(kWh)":"27"},
      {上市时间:"2025-03"},{官方指导价:"21万"},{"轴距(mm)":""},{车款ID_懂车帝:""},
      {[k]:"121|160"},{[k]:"120|160|140"},{[k]:"CLTC:120|WLTC:160|120"}]) {
    const result=show(patch);
    assert.ok(result,JSON.stringify(patch));
    assert.equal(h.fieldNotes(result).get(k)?.resolution,undefined,JSON.stringify(patch));
  }
  for (const result of [show({},{CLTC:"120",WLTC:"160"}),show({},{CLTC:"160"}),
      show({},values,{...anchor,[k]:"CLTC:160 / WLTC:121"}),
      show({},values,anchor,[{...raw,车款ID_懂车帝:"244412",车型名称:"改款 1.5T 160km智享版"}])]) {
    assert.ok(h.flagged(h.fieldNotes(result).get(k)));
  }
});

test("year and powertrain prefixes only restore the exact source cycle readings of a unique version",()=>{
  const {hooks:h}=catalogueApp(December2026),k="纯电续航(km)";
  const tag="aws-raw-20261215T103247Z",key="汽车之家|71117|测试品牌|测试车系|2025";
  const original={...row("仅汽车之家",2025,"测试车系 2025款 智享版"),车款ID:"71117",
    能源类型:"增程式",[k]:"302|210"};
  const meta=[tag,"8844","2025款 增程 智享版","20万","c".repeat(64)];
  const rec=[meta,"增程式",{CLTC:"302",WLTC:"210"}];
  const show=(data=rec,patch={})=>{
    h.state.marketFeed={[key]:{rangeCycles:data}};
    h.initializeRows([{...original,...patch}]);return h.state.rows[0];
  };
  const car=show(),n=h.fieldNotes(car).get(k);
  assert.equal(n.resolution.kind,"cycle");
  assert.ok(!h.flagged(n));
  assert.equal(car[k],"CLTC:302 · WLTC:210");
  assert.ok(n.facts.some(f=>f.tag===tag && f.digest==="c".repeat(64)));
  assert.equal(original[k],"302|210");
  for(const patch of [{车型名称:"测试车系 2025款 智享版+"},{官方指导价:"20.1万"},{车款ID:"71118"},
      {年款:"2024"},{能源类型:"插电式混合动力"},{[k]:"CLTC:302|WLTC:210|WLTC:215"}]) {
    const r=show(rec,patch);
    assert.equal(h.fieldNotes(r).get(k)?.resolution,undefined,JSON.stringify(patch));
  }
  for(const values of [{CLTC:"210",WLTC:"305"},{WLTC:"302"},{CLTC:"302",WLTC:"999"}]){
    assert.ok(h.flagged(h.fieldNotes(show([meta,"增程式",values])).get(k)));
  }
  h.state.config.reviewedEvidence.rangeCycles=[{key,record:rec}];
  h.state.marketFeed={};
  h.initializeRows([original]);
  assert.equal(h.state.rows[0][k],"CLTC:302 · WLTC:210");
  assert.ok(h.flagged(h.fieldNotes(show([meta,"增程式",{CLTC:"210",WLTC:"302"}])).get(k)));
  h.state.marketFeed={[key]:{trimIdentity:["aws-raw-20261216T120000Z","8844","2025款 智享版+","20万","c".repeat(64)]}};
  h.initializeRows([original]);
  assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get(k)));
});

test("component limits are separate from whole-car warranties; owner restrictions survive spelling differences",()=>{
  const {hooks:h}=catalogueApp(), owner="首任车主电池组质保", core="核心零部件质保";
  const policy="责任免除条款以官方为准";
  const first={...row("仅易车",2026,"示例"),整车质保:"至高8年或16万公里(核心零部件)("+policy+")",
    [owner]:"不限年限/不限里程("+policy+")"};
  const other={...row("仅汽车之家",2026,"示例"),整车质保:"八年或16万公里",电池组质保:"首任车主终身质保/非营运（"+policy+"）"};
  const input={...first,整车质保:"汽车之家:"+other.整车质保+"|易车:"+first.整车质保,
    电池组质保:other.电池组质保};
  h.initializeRows([input]);
  const r=h.state.rows[0];
  assert.equal(r.整车质保,"8年或16万公里");
  assert.equal(r[core],"至高8年或16万公里（"+policy+"）");
  assert.match(r[owner],/终身质保\/非营运/);
  assert.ok(!h.flagged(h.fieldNotes(r).get(owner)));
  assert.equal(h.fieldNotes(r).get(owner).facts.length,2);
  assert.equal(h.columnPath(core).id,"basic/ownership");
  h.initializeRows([first]);
  assert.ok(!h.state.rows[0].整车质保,"a component cap never becomes a vehicle claim");
  assert.ok(h.state.rows[0][core]);
  for(const value of ["10年或20万公里|4年或10万公里","首任车主终身质保/非营运|首任车主终身质保/营运",
      "终身质保/非营运|不限年限/年行驶里程不超过3万公里","10年不限里程|终身质保",
      "终身质保(非营运车年行驶里程≤3万公里)|终身质保(非营运车年行驶里程≤5万公里)"]) {
    h.initializeRows([{...row("仅易车",2026,"乙"),[owner]:value}]);
    assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get(owner)),value);
  }
});

test("warranty option sets compare complete terms and never turn one plan into a set",()=>{
  const {hooks:h}=catalogueApp(), k="整车质保";
  const opt="可选：3年或15万公里/5年或10万公里/7年或7万公里";
  const sorted="5年或10万公里 / 3年或15万公里 / 7年或7万公里";
  for(const v of [opt+"|"+sorted,sorted+"|"+opt]){
    h.initializeRows([{...row("仅汽车之家",2026,"甲"),[k]:v}]);
    const r=h.state.rows[0],n=h.fieldNotes(r).get(k);
    assert.ok(!h.flagged(n));assert.equal(n.resolution.kind,"warranty");
    assert.match(r[k],/^可选：/);assert.equal(r[k].split("/").length,3);
  }
  for (const v of ["3年或10万公里",sorted.replace("15万","12万"),sorted.replace(" / 7年或7万公里","")]){
    h.initializeRows([{...row("仅汽车之家",2026,"乙"),[k]:opt+"|"+v}]);
    assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get(k)));
  }
});

test("charge times require compatible reported precision and a complete common percentage window",()=>{
  const {hooks:h}=catalogueApp(), hr="快充时间[h]",min="快充时间[min]",pct="快充电量(%)";
  function check(hours,minutes,scope="10-80"){
    const data={...row("仅汽车之家",2026,"甲"),[hr]:hours[0],电池快充时间_小时_:hours[1],
      [min]:minutes[0],电池快充时间_分钟_:minutes[1],[pct]:scope};
    h.initializeRows([data]);return h.state.rows[0];
  }
  let r=check(["0.28","0.275"],["17"]);
  assert.equal(r[hr],"0.275");assert.equal(h.fieldNotes(r).get(hr).resolution.kind,"charge");
  r=check(["0.2"],["12","11.7"]);assert.equal(r[min],"11.7");
  assert.ok(!h.flagged(h.fieldNotes(r).get(min)));
  h.clearAllFilters();h.state.columnFilters={[min]:{operator:"range",min:"11.7",max:"11.7"}};
  assert.equal(h.getFilteredRows().length,1);
  for(const v of [["0.46","0.47"],["0.275","0.29"],["0.28","0.27"]]){
    assert.ok(h.flagged(h.fieldNotes(check(v,["17"])).get(hr)));
  }
  for(const p of ["80","90-80","30-80|10-80","-"]){
    assert.ok(h.flagged(h.fieldNotes(check(["0.28","0.275"],["17"],p)).get(hr)),p);
  }
  assert.ok(h.flagged(h.fieldNotes(check(["0.28","0.275"],["16"])).get(hr)));
});

test("charge durations remain paired with the source test interval in display and combined filtering",()=>{
  const {hooks:h}=catalogueApp(), hr="快充时间[h]",min="快充时间[min]",pct="快充电量(%)";
  const spec={...row("仅汽车之家",2026,"甲"),车款ID:"75527",车款ID_汽车之家:"75527"};
  const one={...spec,"电池快充时间_小时_":"0.17","电池快充时间_分钟_":"10","电池快充电量范围(%)":"30-80"};
  const two={...spec,[hr]:"0.33",[min]:"20",[pct]:"0-80"};
  for(const pair of [[one,two],[two,one]]) {
    h.initializeRows(pair);assert.equal(h.state.rows.length,1);
    const r=h.state.rows[0], n=h.fieldNotes(r).get(min);
    assert.ok(!h.flagged(n));
    const display=h.formatTableCellDisplayText(min,r[min],r);
    assert.match(display,/30%–80%：10/);assert.match(display,/0%–80%：20/);
    h.clearAllFilters();
    for(const [time,expected] of [["10",1],["20",0]]) {
      h.state.columnFilters={[min]:{operator:"range",min:time,max:time},[pct]:{operator:"range",min:"30",max:"80"}};
      assert.equal(h.getFilteredRows().length,expected);
    }
  }
  h.initializeRows([one,{...two,[pct]:"30-80"}]);
  assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get(min)));
  h.initializeRows([{...spec,[pct]:"0-80|30-80",[min]:"10|20"}]);
  assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get(pct)));
});

test("component, first owner and operating conditions stay distinct with auditable proof", () => {
  const {hooks:h,elements}=loadAppForTest();
  h.state.config=JSON.parse(fs.readFileSync(path.join(__dirname,"../config/filter_conditions.json"),"utf8"));
  const base=row("仅汽车之家",2025,"示例款");
  h.initializeRows([{...base, 三电系统质保:"八年或15万公里", 三电首任车主质保政策:"终身质保/非营运",
    电池组质保:"8年或16万公里(首任车主终身质保责任免除条款以官方为准)",
    电驱系统质保:"8年或12万公里", 电控系统质保:"首任车主终身质保",
    电池类型:"懂车帝:磷酸铁锂电池|易车:三元锂电池", 扬声器数量:"易车:6喇叭|汽车之家:6",
    "纯电续航(km)":"CLTC:200 / WLTC:148|200|148", 座椅:"标配 加热|选配 通风"}]);
  const r=h.state.rows[0], audit=h.fieldNotes(r);
  assert.equal(r.三电系统质保,"8年或15万公里");
  assert.equal(r.三电首任车主质保政策,"终身质保/非营运");
  assert.equal(r.电池组质保,"8年或16万公里");
  assert.match(r.首任车主电池组质保,/首任车主终身/);
  assert.equal(r.电驱系统质保,"8年或12万公里");
  assert.equal(r.首任车主电控系统质保,"首任车主终身质保");
  assert.equal(r.电控系统质保,undefined);
  assert.equal(audit.get("电池类型").status,"冲突");
  for(const key of ["扬声器数量","座椅","纯电续航(km)"]) assert.ok(!h.flagged(audit.get(key)),key);
  h.state.mode="table"; h.state.visibleColumns=new Set(["车型名称","电池类型"]);
  h.renderTableBody([r]);
  const labels=descendants(elements.get("tableBody")).map(x=>x.textContent).join(" ");
  assert.match(labels,/⚠ 冲突/); assert.match(labels,/懂车帝：磷酸铁锂/); assert.match(labels,/易车：三元锂/);
});

test("manufacturer resolution requires fresh, unique, scope-bound evidence and retains original reports", () => {
  const {hooks:h}=loadAppForTest();
  const feed=JSON.parse(fs.readFileSync(path.join(__dirname,"../docs/oem-snapshot.json"),"utf8"));
  feed.checked=Math.floor(Date.now()/1000);
  h.state.config=JSON.parse(fs.readFileSync(path.join(__dirname,"../config/filter_conditions.json"),"utf8"));
  const star={...row("易车",2025,"五菱星光 2025款 70km 智能标准型"), 品牌:"五菱汽车",车系:"五菱星光",
    官方指导价:"7.98万",能源类型:"插电式混合动力",电池类型:"易车:三元锂电池|懂车帝:磷酸铁锂电池"};
  const original=JSON.stringify(star);
  h.state.makerFeed=feed;
  h.initializeRows([star]);
  const r=h.state.rows[0], note=h.fieldNotes(r).get("电池类型");
  assert.equal(r.电池类型,"三元锂电池|磷酸铁锂电池");
  assert.equal(note.official.exact,true);
  assert.equal(h.flagged(note),true);
  assert.match(note.official.comparison,/懂车帝/);
  assert.ok(note.facts.some(f=>f.text==="三元锂电池"));
  assert.equal(JSON.stringify(star),original);
  assert.equal(r.三电系统质保,undefined);
  assert.equal(r.三电首任车主质保政策,undefined);
  assert.ok(!h.state.auditStats.includes("厂家依据"));
  for (const mismatch of [{官方指导价:"8.98万"},{能源类型:"纯电动"},{年款:"2026"},{车型名称:"2025款 70km 智能标准型 改款"}]){
    h.initializeRows([{...star,...mismatch}]);
    assert.equal(h.fieldNotes(h.state.rows[0]).get("电池类型").official,undefined);
  }
  const benz={...row("汽车之家",2025,"奔驰EQE 500 4MATIC"), 品牌:"奔驰",车系:"奔驰EQE", 能源类型:"纯电动",
    电池组质保:"十年或25万公里", 三电系统质保:"八年或16万公里"};
  h.initializeRows([benz]);
  assert.equal(h.state.rows[0].电池组质保,"10年或25万公里");
  assert.equal(h.state.rows[0].电控系统质保,undefined);
  h.initializeRows([{...benz,电池组质保:"8年或15万公里"}]);
  assert.ok(!h.flagged(h.fieldNotes(h.state.rows[0]).get("电池组质保")));
  h.state.makerFeed={...feed,checked:feed.checked-8*86400};
  h.initializeRows([star]);
  assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get("电池类型")));
  h.state.makerFeed={...feed,documents:feed.documents.map(d=>({...d,url:"https://example.org/"}))};
  h.initializeRows([star]);
  assert.equal(h.fieldNotes(h.state.rows[0]).get("电池类型").official,undefined);
});

test("manufacturer feeds survive individual outages and never majority-vote contradictory sources", () => {
  const {hooks:h}=loadAppForTest();
  const seed=JSON.parse(fs.readFileSync(path.join(__dirname, "../docs/oem-snapshot.json"),"utf8"));
  const now=seed.checked;
  const part=(name, docs, delta=0)=>({name,data:{...seed,documents:docs,checked:now+delta}});
  for (const name of ["GitHub","Cloudflare","Vercel","本地快照"]) {
    const result=h.combineMakerFeeds([part(name,seed.documents)],now);
    assert.equal(result.documents.length,5);
    assert.ok(result.documents.every(d=>d.provider===name));
  }
  const first=seed.documents[0], alternative=JSON.parse(JSON.stringify(first));
  alternative.rules[0].values["轴距(mm)"]="2900";
  const a=part("GitHub",[first]), b=part("Cloudflare",seed.documents), c=part("Vercel",[alternative]);
  const disputed=h.combineMakerFeeds([a,b,c],now);
  assert.equal(disputed.documents.length,4);
  assert.equal(disputed.disputed[0],first.id);
  const mixed=h.combineMakerFeeds([a,part("Vercel",seed.documents.slice(1),-1)],now);
  assert.equal(mixed.documents.length,5);
  assert.equal(mixed.checked,now-1);
  assert.equal(h.combineMakerFeeds([part("GitHub",seed.documents,-8*86400)],now).documents.length,0);
  const drift=part("Cloudflare",[]);
  drift.data.pending={[first.id]:"document_changed"};
  assert.equal(h.combineMakerFeeds([drift,part("本地快照",[first],-300)],now).documents.length,0);
});

test("a charging endpoint and a malformed peer cannot block the independent manufacturer feed", async () => {
  const app = loadAppForTest();
  const data = JSON.parse(fs.readFileSync(path.join(__dirname, "../docs/oem-snapshot.json"), "utf8"));
  data.checked = Math.floor(Date.now()/1000);
  let calls=0;
  app.enableFeedNetwork();
  app.setFetch(async (url, options) => {
    assert.equal(options.credentials, "omit");
    if (url.includes("vercel.app")) { calls++; return {ok:false, status:402}; }
    if (url.includes("cars2.")) {
      const malformed = {...data.documents[0],rules:[...data.documents[0].rules, null]};
      return {ok:true, json:async()=>({...data,documents:[malformed]})};
    }
    if (url.startsWith("https://cars.")) { return {ok:true,json:async()=>data}; }
    throw new Error("no bundled snapshot");
  });
  for (let i=0;i<2;i++) {
    const feed=await app.hooks.loadMakerFeed();
    assert.equal(feed.documents.length,5);
    assert.deepEqual(Array.from(feed.available),["GitHub"]);
  }
  assert.equal(calls,1);
});

test("result columns hide placeholders without changing selections and return for mixed energy across pages", async () => {
  const {hooks:h,elements,downloads}=loadAppForTest();
  h.state.config=JSON.parse(fs.readFileSync(path.join(__dirname,"../config/filter_conditions.json"),"utf8"));
  const sample=(name,energy,attrs)=>({...row("汽车之家",2026,name), 车系:name, 能源类型:energy, ...attrs});
  h.initializeRows([
    sample("甲","纯电动",{"发动机型号":"T","排量(L)":"0.0", 进气形式:"-", 电机类型:"永磁同步", 示例列:"懂车帝:待查|易车:—", 座椅材质:"○", "6万公里保养总成本预估":"0元"}),
    sample("乙","增程式纯电动",{发动机型号:"ABC", "排量(L)":"1.5", 进气形式:"自然吸气", 示例列:"已记录"}),
    sample("丙","插电式混合动力",{发动机型号:"XYZ", 进气形式:"涡轮增压"}),
    sample("丁","汽油",{发动机型号:"DEF", 进气形式:"自然吸气"}),
  ]);
  h.clearAllFilters();
  h.state.mode="table";
  h.state.pageSize=1;
  const selected=["车型名称","能源类型","发动机型号","排量(L)","进气形式","电机类型","示例列","座椅材质","6万公里保养总成本预估(元)"];
  h.state.visibleColumns=new Set(selected);
  h.state.featureFilters.energy_type=["bev"];
  h.renderEverything();
  const visible=()=>Array.from(h.visibleResultColumns());
  const headers=()=>elements.get("tableHead").children[2].children.map(th=>th.children[0].children[0].textContent);
  function verifyLayout(){
    const cols=visible();
    assert.deepEqual(headers(),cols.map(c=>h.formatColumnHeaderText(c)));
    assert.equal(Number(elements.get("columnCount").textContent),cols.length);
    for(const group of elements.get("tableHead").children.slice(0,2)) {
      assert.equal(group.children.reduce((n,c)=>n+c.colSpan,0),cols.length);
    }
    assert.equal(elements.get("tableBody").children[0].children.length,cols.length);
  }
  assert.equal(h.getFilteredRows().length,1);
  for(const c of ["发动机型号","排量(L)","进气形式","示例列"])assert.ok(!visible().includes(c),c);
  for(const c of ["电机类型","座椅材质","6万公里保养总成本预估(元)"])assert.ok(visible().includes(c),c);
  assert.ok(descendants(elements.get("columnList")).find(el=>el.dataset?.column==="进气形式").checked);
  assert.deepEqual(Array.from(h.snapshotFilters().visibleColumns),selected);
  verifyLayout();
  h.exportCurrentCsv();
  assert.equal((await downloads.at(-1).text()).split("\n")[0],visible().join(","));
  for(const fuel of ["erev","phev","ice"]){
    h.state.featureFilters.energy_type=["bev",fuel];
    h.renderResultsOnly();
    assert.equal(h.getFilteredRows().length,2,fuel);
    assert.ok(visible().includes("发动机型号")&&visible().includes("进气形式"),fuel);
    assert.ok(visible().includes("电机类型"),"nonempty on another page");
    verifyLayout();
  }
  h.state.search="甲"; h.renderResultsOnly();
  assert.ok(!visible().includes("进气形式"));
  h.state.search=""; h.renderResultsOnly();
  assert.ok(visible().includes("进气形式"));
  h.state.visibleColumns.delete("进气形式");
  h.state.featureFilters.energy_type=["bev"]; h.renderResultsOnly();
  h.state.featureFilters.energy_type=["bev","erev"]; h.renderResultsOnly();
  assert.ok(!visible().includes("进气形式"),"manual deselection is respected");
  h.state.visibleColumns=new Set(["发动机型号"]);
  h.state.featureFilters.energy_type=["bev"]; h.renderResultsOnly();
  assert.equal(elements.get("columnCount").textContent,"0");
  assert.equal(elements.get("tableBody").children.length,0);
  assert.match(elements.get("tableRenderStatus").textContent,/无数据/);
});

test("configured engine fields hide only for inapplicable rows and remain selected on empty searches", () => {
  const { hooks } = loadAppForTest();
  hooks.state.config = { columnHierarchy: { 发动机: ["缸径(mm)"] } };
  const columns = ["缸径(mm)", "读数", "备注"];
  hooks.state.columns = columns;
  hooks.state.visibleColumns = new Set(columns);
  const electric = { 能源类型: "纯电动", "缸径(mm)": 0, 读数: 0, 备注: "待公布" };
  assert.deepEqual(Array.from(hooks.visibleResultColumns([electric])), ["读数"]);
  assert.deepEqual(Array.from(hooks.visibleResultColumns([])), columns);
  assert.deepEqual(Array.from(hooks.visibleResultColumns([electric, { 能源类型: "汽油", "缸径(mm)": 80 }])), columns.slice(0, 2));
  assert.deepEqual(Array.from(hooks.state.visibleColumns), columns);
});

test("empty results keep filters editable and equal-width column swaps synchronize the header",()=>{
  const {hooks:h,elements}=loadAppForTest();
  h.state.config={conditions:[],defaultVisibleColumns:["车型名称","动力示例","底盘示例"]};
  h.initializeRows([{...row("易车",2026,"A款"),动力示例:"●"},{...row("易车",2026,"B款"),底盘示例:"标准"}]);
  h.state.mode="table";
  h.state.search="A款"; h.renderEverything();
  const cols=()=>elements.get("tableHead").children[2].children.map(th=>th.children[0].children[0].textContent);
  assert.ok(cols().includes("动力示例")&&!cols().includes("底盘示例"));
  h.state.search="B款"; h.renderResultsOnly();
  assert.ok(!cols().includes("动力示例")&&cols().includes("底盘示例"));
  h.state.search=""; h.state.columnFilters={"车型名称":{operator:"contains",value:"不存在的车型"}};
  h.renderResultsOnly();
  assert.equal(h.getFilteredRows().length,0);
  assert.ok(cols().includes("车型名称"));
  assert.equal(elements.get("emptyState").hidden,false);
});

test("individual key choices match compound reports in both filter pickers without changing original values", () => {
  const {hooks:h,elements}=loadAppForTest();
  h.state.config=JSON.parse(fs.readFileSync(path.join(__dirname,"../config/filter_conditions.json"),"utf8"));
  const key="蓝牙/数字钥匙";
  const choices=["遥控钥匙","蓝牙钥匙","UWB数字钥匙","NFC/RFID钥匙","智能手表/手环钥匙"];
  const all=choices.join(" / ");
  const sample=(name,value)=>({...row("汽车之家",2026,name),车系:name,[key]:value});
  h.initializeRows([
    sample("全部",all), sample("部分","易车:NFC/RFID钥匙 / 蓝牙钥匙|懂车帝:蓝牙钥匙"),
    sample("单项","UWB数字钥匙"),sample("不同名称","智能遥控钥匙"),
    sample("选装","○ 蓝牙钥匙"),sample("紧凑","遥控钥匙／UWB数字钥匙／NFC/RFID钥匙")]);
  h.clearAllFilters();
  h.state.visibleColumns = new Set(["车型名称",key]);
  h.state.mode="table";h.renderEverything();
  assert.ok(h.availableFieldFilterColumns().includes(key));
  const head=elements.get("tableHead");
  const open=()=>descendants(head).find(n=>n.tagName==="INPUT" && n.dataset?.column===key).dispatch("click");
  const boxes=()=>descendants(h.enumPanel()).filter(n=>n.type==="checkbox");
  const apply=()=>descendants(h.enumPanel()).find(n=>n.tagName==="BUTTON"&&n.textContent.startsWith("应用")).dispatch("click");
  const pick=(v)=>{const box=boxes().find(n=>n.value===v);box.checked=true;box.dispatch("change");};
  open();
  const entries=boxes().map(n=>n.value);
  assert.deepEqual(entries.slice().sort(),[...choices,"智能遥控钥匙"].sort());
  pick("UWB数字钥匙");apply();
  const names=()=>Array.from(h.getFilteredRows(),r=>r.车型名称).sort();
  assert.deepEqual(names(),["全部","单项","紧凑"].sort());
  open();pick("NFC/RFID钥匙");apply();
  assert.deepEqual(names(),["全部","单项","紧凑","部分"].sort());
  const snap=JSON.parse(JSON.stringify(h.snapshotFilters()));
  h.clearAllFilters();h.applySnapshot(snap);
  assert.deepEqual(names(),["全部","单项","紧凑","部分"].sort());
  h.clearAllFilters();h.renderEverything();
  const field=elements.get("fieldSelect");field.value=key;field.dispatch("change");
  elements.get("fieldValue").dispatch("focus");
  assert.deepEqual(boxes().map(n=>n.value),entries);
  pick("蓝牙钥匙");apply();
  assert.deepEqual(names(),["全部","部分","选装"].sort(),"a plain choice accepts an optional implementation too");
  assert.equal(h.state.rows.find(r=>r.车型名称==="全部")[key],all);
  h.state.columnFilters={[key]:{operator:"oneOf",values:[all]}};
  assert.deepEqual(names(),["全部"]);
});

test("list delimiters respect compound units, inner names, parentheses and independent reports", () => {
  const {hooks:h}=loadAppForTest();
  const split=(col,value)=>Array.from(h.enumTerms(col,value));
  assert.deepEqual(split("驾驶模式切换","运动 / 经济 / 标准/舒适|经济"),["运动","经济","标准/舒适"]);
  assert.deepEqual(split("前排座椅功能","加热/通风、按摩(主驾驶、副驾驶)"),["加热","通风","按摩(主驾驶、副驾驶)"]);
  assert.deepEqual(split("手机App远程控制","车况查询/诊断 / 车辆定位/寻车 / 车主服务（查找充电桩、停车场）"),
    ["车况查询/诊断","车辆定位/寻车","车主服务（查找充电桩、停车场）"]);
  assert.deepEqual(split("遥控钥匙类型","智能手表 / 手环钥匙 / NFC / RFID钥匙|●"),["智能手表/手环钥匙","NFC/RFID钥匙"]);
  assert.deepEqual(split("电机类型","永磁/同步"),["永磁/同步"]);
  assert.deepEqual(split("电机类型","前感应/异步 后永磁/同步|前感应/异步后永磁/同步"),["前感应/异步","后永磁/同步"]);
  assert.deepEqual(split("电机类型","前待查/后永磁同步"),["后永磁同步"]);
  assert.deepEqual(split("前轮胎规格","225/60 R18 / 255/45 R20"),["225/60 R18","255/45 R20"]);
  assert.deepEqual(split("座椅布局","2+2+3"),["2+2+3"]);
  assert.deepEqual(split("电池类型","磷酸铁锂电池+三元锂电池"),["磷酸铁锂电池","三元锂电池"]);
});

test("facet expansion uses position, package and count context without inventing equipment",()=>{
  const {hooks:h}=loadAppForTest();
  const split=(col,value)=>Array.from(h.enumTerms(col,value));
  assert.deepEqual(split("数据来源","懂车帝 + 汽车之家 + 易车"),["懂车帝","汽车之家","易车"]);
  assert.deepEqual(split("核验来源","易车＋懂车帝"),["易车","懂车帝"]);
  assert.deepEqual(split("车门开启方式","平开门+侧滑门|汽车之家:平开门"),["平开门","侧滑门"]);
  assert.deepEqual(split("座椅材质","真皮+仿皮|真皮/翻毛材质混搭"),["真皮","仿皮","翻毛材质"]);
  assert.deepEqual(split("地图品牌","高德&华为Petal|百度/高德"),["高德","华为Petal","百度"]);
  assert.deepEqual(split("音响品牌","B&O|Harman/Kardon哈曼卡顿"),["B&O","Harman/Kardon哈曼卡顿"]);
  assert.deepEqual(split("进气形式","机械+涡轮双增压"),["机械增压","涡轮增压"]);
  assert.deepEqual(split("前排安全气囊","主●/副○"),["主驾驶位","副驾驶位（选配）"]);
  assert.deepEqual(split("驻车雷达","前-/后●|前○/后●"),["后","前（选配）"]);
  assert.deepEqual(split("侧安全气囊","前●&nbsp;/&nbsp;后-"),["前排"]);
  assert.deepEqual(split("USB/Type-C接口数量","前排2个/后排1个"),["前排2个","后排1个"]);
  assert.deepEqual(split("超声波雷达","○ 前6个/后6个/侧8个"),["前6个（选配）","后6个（选配）","侧8个（选配）"]);
  assert.deepEqual(split("车外摄像头像素","800万*2,300万*9个"),["800万×2个","300万×9个"]);
  assert.deepEqual(split("车内化妆镜","主驾驶位+无照明 / 副驾驶+照明灯"),["主驾驶位","主驾驶位无照明","副驾驶位","副驾驶位有照明"]);
  assert.deepEqual(split("家用充电桩","○ 选装1个 充电桩功率7.0Kw"),["1个（选配）","7kW（选配）"]);
  assert.deepEqual(split("方向盘调节","电动上下+前后调节"),["电动调节","上下调节","前后调节"]);
  assert.deepEqual(split("4G/5G网络","4G / 5G"),["4G","5G"]);
  assert.deepEqual(split("车身结构","5门5/7座SUV"),["5门5座SUV","5门7座SUV"]);
  assert.deepEqual(split("辅助驾驶系统","LSS+"),["LSS+"]);
  assert.deepEqual(split("辅助驾驶系统","Honda SENSING 360+|TSS+Momenta 5.0"),["Honda SENSING 360+","TSS","Momenta 5.0"]);
  assert.deepEqual(split("前电机型号","TZ220XYP+TZ220XYA|TZ220XYA"),["TZ220XYP","TZ220XYA"]);
  assert.deepEqual(split("电芯品牌","宁德时代(宁德时代/江苏时代/中州时代)"),["宁德时代","宁德时代(江苏时代)","宁德时代(中州时代)"]);
  assert.deepEqual(split("前轮胎规格","225/60 R18"),["225/60 R18"]);
});

test("multi-source, multi-position choices use the same precise terms for suggestions and filtering",()=>{
  const {hooks:h}=loadAppForTest();
  h.state.config={conditions:[],defaultVisibleColumns:["驻车雷达","地图品牌","4G/5G网络"]};
  const sample=(name,radar,map)=>({...row("易车",2026,name),车系:name,驻车雷达:radar,地图品牌:map,"4G/5G网络":"4G / 5G"});
  h.initializeRows([sample("甲","前●/后●","高德/腾讯"),sample("乙","前○/后●","百度/高德"),sample("丙","前-/后●","腾讯")]);
  h.clearAllFilters();
  assert.deepEqual(Array.from(h.enumChoices("驻车雷达")).sort(),["前","后"].sort());
  assert.deepEqual(Array.from(h.enumChoices("地图品牌")).sort(),["百度","高德","腾讯"].sort());
  assert.deepEqual(Array.from(h.enumChoices("4G/5G网络")).sort(),["4G","5G"]);
  const match=(c,v)=>{
    h.state.columnFilters={[c]:{operator:"oneOf",values:[v]}};
    return Array.from(h.getFilteredRows(),r=>r.车型名称).sort();
  };
  assert.deepEqual(match("驻车雷达","前"),["甲","乙"].sort());
  assert.deepEqual(match("驻车雷达","前（选配）"),["乙"]);
  assert.deepEqual(match("地图品牌","高德"),["甲","乙"].sort());
  assert.deepEqual(match("地图品牌","高德/腾讯"),["甲"]);
});

test("comparison and results distinguish explicit negatives, missing data and inapplicable engine readings",()=>{
  const {hooks:h}=catalogueApp();
  const key="车载冰箱";
  h.state.columns=[key];
  h.state.visibleColumns=new Set([key]);
  for (const value of ["×","汽车之家：×","易车: ×","不支持"]) {
    const car={[key]:value};
    assert.equal(h.comparisonReading(car,{key}),"不支持");
    assert.deepEqual(Array.from(h.visibleResultColumns([car])),[key]);
  }
  for (const value of [undefined,"","—","-","易车：未知"]) {
    assert.equal(h.comparisonReading({[key]:value},{key}),null);
  }
  const ev={能源类型:"纯电动","缸径(mm)":0,"压缩比":"0","读数":0};
  assert.equal(h.comparisonReading(ev,{key:"缸径(mm)"}),null);
  assert.equal(h.comparisonReading(ev,{key:"压缩比"}),null);
  assert.equal(h.comparisonReading(ev,{key:"读数"}),"0");
  assert.equal(h.comparisonReading({能源类型:"汽油","缸径(mm)":80},{key:"缸径(mm)"}),"80");
});

test("comparison uses exact year and version identities and the rendered values across all columns",()=>{
  const {hooks:h}=catalogueApp();
  const example={...row("仅汽车之家",2026,"2026款 560 Max"),车款ID:"99012",官方指导价:"17.55万",
    经销商参考价:"16.88万",报价采集日期:"2026-11-27","高(mm)":"1510"};
  h.initializeRows([example,{...example,车型名称:"2026款 640 Max",车款ID:"99013"}]);
  const [first,second]=h.state.rows;
  assert.notEqual(h.comparisonKey(first),h.comparisonKey(second));
  assert.notEqual(h.comparisonKey(example),h.comparisonKey({...example,年款:"2027"}));
  h.state.visibleColumns.clear();
  const sections=h.comparisonGroups();
  const keys=sections.flatMap(section=>section.fields.map(field=>field.key));
  assert.equal(keys.length,new Set(keys).size);
  assert.ok(keys.includes("高(mm)") && keys.includes("经销商参考价"));
  assert.ok(!keys.includes("报价采集日期") && !keys.includes("车款ID"));
  assert.match(h.comparisonReading(first,{key:"经销商参考价"}),/16\.88万[\s\S]*2026-11-27/);
  assert.equal(h.comparisonReading(first,{key:"缺少的字段"}),null);
  assert.equal(h.comparisonReading(first,{key:"高(mm)"}),h.formatTableCellDisplayText("高(mm)",first["高(mm)"],first));
});

test("dealer quote is a dated sibling of list price with exact trim and MSRP guards", () => {
  const { hooks:h } = loadAppForTest();
  h.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  assert.equal(h.state.config.columnHierarchy["官方指导价"], undefined);
  assert.equal(h.columnPath("经销商参考价").id, "basic/budget");
  assert.equal(h.columnPath("官方指导价").id, "basic/budget");
  h.state.marketReferences = JSON.parse(fs.readFileSync(path.join(__dirname, "../docs/dealer-references.json"), "utf8"));
  const car = {...row("仅汽车之家", 2026, "银河TT 2026款 Ultra"), 车系:"银河TT", 官方指导价:"19.59万", 经销商参考价:"暂无报价"};
  h.initializeRows([car]);
  const observed = h.state.rows[0];
  assert.equal(observed.经销商参考价, "18.59万");
  h.state.visibleColumns.add("经销商参考价");
  assert.equal(h.visibleResultColumns([observed]).includes("经销商参考价"), true);
  assert.match(h.formatTableCellDisplayText("经销商参考价", observed.经销商参考价, observed), /北京经销商\n.*2026-12-11/);
  h.initializeRows([{...car, 官方指导价:"20万"}]);
  assert.notEqual(h.state.rows[0].经销商参考价, "18.59万");
  h.state.visibleColumns.add("经销商参考价");
  assert.equal(h.visibleResultColumns(h.state.rows).includes("经销商参考价"), false);
  assert.equal(car.经销商参考价, "暂无报价");
});

test("dealer dates stay with each quote in the table and visible CSV, including restored searches", async () => {
  const {hooks:h,downloads}=catalogueApp();
  const price="经销商参考价", date="报价采集日期";
  const input={...row("仅汽车之家",2026,"测试车系 2026款 A"),车款ID:"99012",[price]:"20万",[date]:"2026-11-01"};
  h.state.marketFeed={"汽车之家|99012|测试品牌|测试车系|2026":{
    [price]:["2026-12-12","aws-raw-20261212T041804Z","18万起"]
  }};
  h.initializeRows([input]);
  assert.ok(h.state.columns.includes(price));
  assert.ok(!h.state.columns.includes(date));
  const saved={visibleColumns:[date],featureFilters:{},saleScope:"all",
    columnFilters:{[date]:{operator:"equals",value:"2026-11-01"}},sortField:date,
    sortLevels:[{field:date,dir:"desc"}]};
  h.applySnapshot(saved);
  assert.ok(h.state.visibleColumns.has(price) && !h.state.visibleColumns.has(date));
  assert.ok(!h.state.columnFilters[date] && !h.state.columnFilters[price]);
  assert.notEqual(h.state.sortField,date);
  assert.equal(h.state.sortLevels.length,0);
  assert.ok(saved.columnFilters[date]);
  h.exportCurrentCsv();
  const csv=await downloads.at(-1).text();
  assert.ok(csv.split("\n")[0].includes(price));
  assert.doesNotMatch(csv,/报价采集日期|2026-11-01/);
  assert.match(csv,/18万起.*汽车之家[\s\S]*采集 2026-12-12/);
  h.initializeRows([{...input,车款ID:"99013"}]);
  const r=h.state.rows[0];
  assert.equal(r[date],"2026-11-01");
  assert.match(h.formatTableCellDisplayText(price,r[price],r),/20万\n采集 2026-11-01/);
  assert.equal(input[date],"2026-11-01");
});

test("dated quotes and equipment reject three matching rows but keep the same ID from another source", () => {
  const { hooks:h } = loadAppForTest();
  const batch = "aws-raw-20261212T010000Z";
  const facts = {
    经销商参考价: ["2026-12-12", batch, "18万"],
    equipment: { 巡航系统: [batch, [], ["全速自适应巡航"]] }
  };
  h.state.marketFeed = {
    "汽车之家|99012|测试品牌|测试车系|2026": facts,
    "懂车帝|99012|测试品牌|测试车系|2026": facts
  };
  const options = { 巡航系统:"全速自适应巡航", 经销商参考价:"20万" };
  const repeated = ["基础", "豪华", "运动"].map(name => ({
    ...row("仅汽车之家", 2026, name), ...options, 车款ID_汽车之家:"99012"
  }));
  h.initializeRows([...repeated, { ...row("仅懂车帝", 2026, "旗舰"), ...options, 懂车帝车型ID:"99012" }]);
  assert.equal(h.state.rows.length, 4);
  for (const car of h.state.rows) {
    const unique = car.车型名称 === "旗舰";
    assert.equal(car.经销商参考价, unique ? "18万" : "20万");
    assert.equal(h.formatTableCellDisplayText("巡航系统", car.巡航系统, car), unique ? "○ 全速自适应巡航" : "全速自适应巡航");
  }
});

test("dealer references resolve an exact ID under a shared trim and guard the fallback", () => {
  const { hooks:h } = loadAppForTest();
  h.state.marketReferences = { dealers: [{
    series:"测试车系", city:"测试", date:"2026-12-12", url:"https://dealer.autohome.com.cn/1/news_1.html",
    offers: [
      ["2026款 A", "20万", "19.00万"],
      ["2026款 A", "20万", "18.00万", "99012"],
      ["2026款 B", "20万", "17.00万", "99099"],
      ["2026款 C", "20万", "16.00万", "99099"]
    ]
  }] };
  const trim = (name, id) => ({ ...row("仅汽车之家", 2026, name), 车款ID_汽车之家:id });
  h.initializeRows([
    trim("2026款 A", "99011"), trim("2026款 A", "99012"), trim("2026款 B", "99013"),
    { ...row("仅懂车帝", 2026, "2026款 C"), 懂车帝车型ID:"99014" }
  ]);
  const quotes = Object.fromEntries(h.state.rows.map(car => [car.车款ID_汽车之家 || car.懂车帝车型ID, car.经销商参考价]));
  assert.deepEqual(quotes, { "99011":undefined, "99012":"18.00万", "99013":undefined, "99014":"16.00万" });
});

test("dated batch updates exact source software and quote without changing hardware or making options standard", () => {
  const { hooks:h } = loadAppForTest();
  h.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  const input = {...row("仅汽车之家", 2026, "测试车系 2026款 A"), "车款ID":"99012", "哨兵模式/千里眼":"○",
    "辅助驾驶路段":"●城市路段", "辅助驾驶芯片":"芯片A", "经销商参考价":"20万"};
  const fact = value => ["2026-12-12","aws-raw-20261212T041804Z",value];
  h.state.marketFeed = {"汽车之家|99012|测试品牌|测试车系|2026": {
    "哨兵模式/千里眼":fact("●"), "辅助驾驶路段":fact("○城市路段"), "辅助驾驶芯片":fact("芯片B"), "经销商参考价":fact("18万起")
  }};
  h.initializeRows([input]);
  const r = h.state.rows[0], condition = id => h.state.config.conditions.find(c=>c.id===id);
  assert.equal(r.经销商参考价, "18万起");
  assert.match(h.formatTableCellDisplayText("经销商参考价", r.经销商参考价, r), /采集 2026-12-12/);
  assert.equal(r.辅助驾驶芯片, "芯片A");
  assert.equal(h.conditionMatches(r, condition("sentry_mode")), true);
  assert.equal(h.conditionMatches(r, condition("city_navigation")), true);
  assert.equal(r["NOA城市领航"], "○");
  h.initializeRows([{...input, 车款ID:"99013"}]);
  assert.equal(h.state.rows[0].经销商参考价, "20万");
  assert.equal(input["哨兵模式/千里眼"], "○");
});

test("optional availability is scoped to the requested feature and preserves explicit denials", () => {
  for (const [id, name, positive, negative] of [
    ["sentry_mode", "哨兵模式", "○ 暂无价格", "不可选装"],
    ["front_seat_flat", "前排座椅放平", "○ 3000元", "停止选装"],
    ["rear_wheel_steering", "后轮转向", "选配", "不提供选配"],
    ["tire_pressure_display", "胎压监测系统", "胎压显示（选配）", "○ 胎压报警"],
    ["rain_sensor_wiper", "感应雨刷方式", "○ 雨量感应式", "○ 车速感应式"],
    ["mirror_memory", "外后视镜记忆", "○", "不支持"],
    ["seat_memory", "座椅记忆", "选装", "未提供"],
    ["seat_memory", "前排座椅功能", "加热|记忆|通风", "加热|通风"],
    ["seat_memory", "前排座椅功能", "加热 / ○记忆 / 通风", "按摩 / 不支持记忆"],
    ["seat_memory", "电动座椅记忆功能", "驾驶位", "未配备"],
    ["auto_headlight", "自动大灯", "○", "未知"],
    ["remote_start", "手机App远程控制", "○ 车辆启动", "○ 车窗控制"],
    ["bluetooth_key", "遥控钥匙类型", "选配：UWB数字钥匙", "○ NFC/RFID钥匙"],
    ["city_navigation", "辅助驾驶路段", "○城市路段 / 不支持高速路段", "○高速路段 / 城市路段"]
  ]) {
    const { hooks, condition } = strictFilterContext(id);
    assert.equal(hooks.conditionMatches({[name]:positive}, condition), true, id);
    assert.equal(hooks.conditionMatches({[name]:negative}, condition), false, id);
    assert.equal(hooks.conditionMatches({[name]:"-"}, condition), false, id);
  }
  const { hooks, condition } = strictFilterContext("city_navigation");
  for (const values of [
    { "辅助驾驶路段": "不支持城市路段 / ○高速路段" },
    { "NOA城市领航": "○|不支持" },
    { "NOA城市领航": "选装（待开通）" },
    { "辅助驾驶路段": "○" },
    { "导航辅助驾驶": "○ 高速领航" }
  ]) assert.equal(hooks.conditionMatches(values, condition), false, JSON.stringify(values));
});

test("Model 3 dated city option passes the normal filter and remains a hollow circle", () => {
  const { hooks, condition } = strictFilterContext("city_navigation");
  hooks.state.marketReferences = JSON.parse(fs.readFileSync(path.join(__dirname, "../docs/dealer-references.json"), "utf8"));
  const seats = hooks.state.config.conditions.find(c => c.id === "seat_memory");
  hooks.state.featureFilters.seat_memory = true;
  assert.equal(hooks.conditionMatches({"方向盘记忆":"●", "外后视镜记忆":"●", "电动尾门记忆":"●"}, seats), false);
  const trims = hooks.state.marketReferences.software.filter(e => e.series === "Model 3");
  assert.equal(trims.length, 4);
  hooks.initializeRows(trims.map(e => ({
    ...row("仅懂车帝",2027,e.trim), "车系":"Model 3", "品牌":"特斯拉", "官方指导价":e.price,
    "上市时间":"2026.10", "NOA城市领航":"-", "前排座椅功能":"加热|记忆|通风"
  })));
  assert.equal(hooks.state.rows.length, 4);
  for (const car of hooks.state.rows) {
    assert.equal(hooks.conditionMatches(car,condition),true);
    assert.equal(hooks.conditionMatches(car,seats),true);
    assert.equal(car["NOA城市领航"],"○");
    assert.equal(car["哨兵模式/千里眼"],"●");
  }
});

test("dealer and list prices share one sales header, one picker group and the CSV order", async () => {
  const {hooks:h, elements, downloads} = loadAppForTest();
  h.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  const msrp = "官方指导价", quote = "经销商参考价", launch = "上市时间";
  const sample = (name, price) => ({...row("仅汽车之家", 2026, name), [launch]:"2026.10",
    "能源类型":"纯电动", "百公里加速(s)":"5.9", [quote]:price, [msrp]:"25万", "最高车速(km/h)":"200"});
  h.initializeRows([sample("有报价","23万"), sample("未报价","暂无报价")]);
  h.clearAllFilters();
  h.state.mode = "table";
  const selected = [launch, "车型名称", "能源类型", "百公里加速(s)", quote, "最高车速(km/h)", msrp];
  h.state.visibleColumns = new Set(selected);
  function check(expected) {
    h.renderEverything();
    const columns = Array.from(h.visibleResultColumns());
    const sales = columns.filter(name => h.columnPath(name).id === "basic/budget");
    assert.deepEqual(sales, expected);
    assert.deepEqual(columns.slice(columns.indexOf(sales[0]),columns.indexOf(sales[0])+sales.length), sales);
    const [major,minor,titles] = elements.get("tableHead").children;
    assert.deepEqual(minor.children.filter(th=>th.textContent==="价格与销售").map(th=>th.colSpan), [sales.length]);
    for (const header of [major,minor]) assert.equal(header.children.reduce((n,th)=>n+th.colSpan,0), columns.length);
    assert.deepEqual(titles.children.map(th=>th.children[0].children[0].textContent),columns.map(c=>h.formatColumnHeaderText(c)));
    return columns;
  }
  const cols=check([msrp,quote,launch]);
  const inputs=descendants(elements.get("columnList")).filter(e=>e.tagName==="INPUT").map(e=>e.dataset.column);
  assert.deepEqual(inputs.slice(inputs.indexOf(msrp),inputs.indexOf(msrp)+3),[msrp,quote,launch]);
  const cells=elements.get("tableBody").children[0].children;
  assert.equal(cells[cols.indexOf(msrp)].textContent,"25万");
  assert.match(cells[cols.indexOf(quote)].textContent,/^23万/);
  h.exportCurrentCsv();
  assert.equal((await downloads.at(-1).text()).split("\n")[0],cols.join(","));
  h.state.search="未报价";
  check([msrp,launch]);
  assert.deepEqual(Array.from(h.state.visibleColumns),selected);
  h.state.search="";
  h.state.columnFilters={[launch]:{operator:"contains",value:"2026"}};
  check([msrp,quote,launch]);
  h.state.visibleColumns.delete(msrp);
  check([quote,launch]);
  h.state.visibleColumns.add(msrp);
  check([msrp,quote,launch]);
  h.state.visibleColumns.delete(quote);
  check([msrp,launch]);
});

test("verified subitem statuses vary by exact SKU and newer batches supersede earlier evidence", () => {
  const {hooks:h,elements} = loadAppForTest();
  h.state.config = JSON.parse(fs.readFileSync(path.join(__dirname,"../config/filter_conditions.json"),"utf8"));
  const field="巡航系统", raw="自适应巡航|定速巡航|全速自适应巡航", tag="aws-raw-20261211T010000Z";
  const trim = (id,name) => ({...row("仅懂车帝",2026,name), "懂车帝车型ID":id, [field]:raw,
    "驾驶辅助影像":"倒车影像|○ 360度全景影像|360度全景影像", "前排座椅功能":"通风|加热"});
  const key = id => "懂车帝|"+id+"|测试品牌|测试车系|2026";
  h.state.equipmentSnapshot = {manifests:{[tag]:"test"},patterns:[
    [field,["定速巡航"],["自适应巡航","全速自适应巡航"]],
    [field,["定速巡航","自适应巡航","全速自适应巡航"],[]],
    ["前排座椅功能",["加热"],["通风"]]
  ],records:{[key("12781")]:{[tag]:[0,2]},[key("12782")]:{[tag]:[1]}}};
  const inputs = [trim("12781","甲"),trim("12782","乙"),trim("12783","丙")];
  h.initializeRows(inputs);
  h.clearAllFilters();
  h.state.mode="table";
  const display = (r, name=field)=>h.formatTableCellDisplayText(name,r[name],r);
  const [a,b,c]=h.state.rows;
  assert.equal(display(a),"○ 全速自适应巡航");
  assert.equal(display(b),"● 全速自适应巡航");
  assert.equal(display(c),"● 全速自适应巡航","no transfer by model name or position");
  assert.equal(display(a,"驾驶辅助影像"),"● 倒车影像\n○ 360°全景影像");
  assert.equal(display(a,"前排座椅功能"),"● 加热\n○ 通风");
  assert.equal(inputs[0][field],raw);
  h.state.visibleColumns=new Set(["车型名称",field]);
  h.renderEverything();
  const lines=descendants(elements.get("tableBody")).filter(el=>el.className?.includes("equipment-optional"));
  assert.deepEqual(lines.map(e=>e.textContent).sort(),["○ 全速自适应巡航"]);
  h.state.columnFilters={[field]:{operator:"oneOf",values:["全速自适应巡航（选配）"]}};
  assert.deepEqual(Array.from(h.getFilteredRows(),r=>r.车型名称),["甲"]);
  h.state.marketFeed={[key("12781")]:{equipment:{[field]:["aws-raw-20261212T010000Z",raw.split("|"),[]]}}};
  h.initializeRows(inputs);
  assert.equal(display(h.state.rows[0]),display(b));
});

test("public Model 3 and P7 retain the actual standard subitems, not positional guesses", () => {
  const {hooks:h}=loadAppForTest();
  h.state.config=JSON.parse(fs.readFileSync(path.join(__dirname,"../config/filter_conditions.json"),"utf8"));
  h.state.equipmentSnapshot=JSON.parse(fs.readFileSync(path.join(__dirname,"../docs/equipment-snapshot.json"),"utf8"));
  const cruise="自适应巡航|定速巡航|全速自适应巡航", view="540°全景影像|车侧盲区影像|360°全景影像|倒车影像";
  h.initializeRows([
    {...row("仅懂车帝",2025,"702 Max"),"品牌":"小鹏汽车","车系":"小鹏P7","懂车帝车型ID":"257034","巡航系统":cruise,"驾驶辅助影像":view},
    {...row("仅懂车帝",2027,"后轮驱动版"),"品牌":"特斯拉","车系":"Model 3","懂车帝车型ID":"263426","巡航系统":cruise,"驾驶辅助影像":"车侧盲区影像|倒车影像"}
  ]);
  assert.equal(h.state.rows.length,2);
  for(const r of h.state.rows){
    for(const name of ["巡航系统","驾驶辅助影像"]){
      const expected = name==="巡航系统" ? ["全速自适应巡航"] : ["车侧盲区影像","倒车影像"];
      if (name==="驾驶辅助影像" && r.车系==="小鹏P7")expected.unshift("540°全景影像");
      assert.equal(h.formatTableCellDisplayText(name,r[name],r),expected.map(v=>"● "+v).join("\n"));
    }
  }
});

function catalogueApp(Clock = Date) {
  const app=loadAppForTest(Clock);
  app.hooks.state.config=JSON.parse(fs.readFileSync(path.join(__dirname,"../config/filter_conditions.json"),"utf8"));
  return app;
}

test("result count lives in the compact result card after scope and before sorting",()=>{
  const page=fs.readFileSync(path.join(__dirname,"../docs/index.html"),"utf8");
  const start=page.indexOf('id="centerHero"'), count=page.indexOf('id="visibleCount"');
  assert.ok(page.indexOf('id="saleScopeAll"')<start && start<count && count<page.indexOf('id="cardToolbar"'));
  assert.equal(page.match(/id="visibleCount"/g).length,1);
  assert.ok(!page.slice(0,start).includes("当前结果"));
});

test("SKU expansion merges a disputed field with scoped capability reports from another column",()=>{
  const {hooks:h}=catalogueApp();
  h.initializeRows([{...row("仅汽车之家",2026,"样本"),车款ID:"12345"}]);
  const car=h.state.rows[0], notes=h.fieldNotes(car), capabilities=h.capabilityFacts(car);
  notes.clear(); capabilities.clear();
  const a={source:"汽车之家",text:"●"}, b={source:"易车",text:"不支持"};
  notes.set("座椅记忆",{status:"冲突",facts:[a,b,{source:"历史记录",text:"选装包待核"}]});
  capabilities.set("seat_memory",[
    {...a,label:"座椅记忆",positive:true},{...b,label:"座椅记忆",negative:true},
    {source:"懂车帝",label:"前排座椅功能",text:"记忆",positive:true,proof:{scope:"仅驾驶位"}}
  ]);
  const detail=h.skuDetails(car,"车型");
  detail.open=true;detail.dispatch("toggle");detail.dispatch("toggle");
  const nodes=descendants(detail);
  assert.equal(nodes.filter(n=>n.className==="fact-evidence").length,1);
  assert.equal(nodes.filter(n=>n.className==="sku-audit")[0].textContent,"⚠ 1 项待核");
  const lines=nodes.filter(n=>n.tagName==="DIV").map(n=>n.textContent);
  assert.deepEqual(lines.slice(-4),["支持：汽车之家","不支持：易车","支持：懂车帝（仅驾驶位）","历史记录：选装包待核"]);
  assert.equal(notes.get("座椅记忆").facts.length,3);
});

test("SKU expansion groups capability aliases without counting supporting records twice",()=>{
  const {hooks:h}=catalogueApp();
  const positive={source:"易车",positive:true,negative:false,label:"外后视镜记忆",text:"●"};
  const facts=[positive,{...positive,label:"外后视镜功能",text:"电动折叠 / 后视镜记忆"},
    {...positive,source:"车企"}, {...positive,source:"汽车之家",positive:false,negative:true,text:"不支持"}];
  const group=h.disputeBlock({column:"外后视镜记忆",check:{facts}});
  assert.deepEqual(group.children.slice(1).map(x=>x.textContent),["支持：易车、车企","不支持：汽车之家"]);
  assert.equal(facts.length,4);
});

test("SKU expansion retains only provider anchors and disputed readings",()=>{
  const {hooks:h,elements}=catalogueApp();
  h.initializeRows([{...row("仅懂车帝",2026,"甲"),懂车帝车型ID:"98765"}]);
  const r=h.state.rows[0], notes=h.fieldNotes(r);
  notes.clear();
  notes.set("轴距(mm)",{status:"原始记录",facts:[{source:"懂车帝",text:"2900"}]});
  notes.set("扬声器数量",{status:"冲突",facts:[{source:"懂车帝",text:"9"},{source:"汽车之家",text:"12"}],
    official:{url:"https://example.invalid/ref",date:"2026-12-17",value:"9"}});
  notes.set("最高车速(km/h)",{status:"多源一致",facts:[{source:"懂车帝",text:"180"},{source:"易车",text:"180"}]});
  notes.set("已核参数",{status:"车企核实",facts:[],resolution:{kind:"official",value:"100"}});
  r[h.marketKey]=[{field:"远程启动",date:"2026-12-17",url:"https://example.invalid/obs",source:"懂车帝",value:"支持"}];
  const details=h.skuDetails(r,"甲");details.open=true;details.dispatch("toggle");details.dispatch("toggle");
  const all=descendants(details),anchors=all.filter(x=>x.tagName==="A");
  assert.equal(anchors.length,1);
  assert.match(anchors[0].textContent,/懂车帝/);
  const text=all.map(n=>n.textContent).join(" ");
  assert.match(text,/1 项待核/);assert.match(text,/扬声器数量/);assert.match(text,/汽车之家：12/);
  assert.doesNotMatch(text,/其他来源记录|官网对照|远程启动|2026-12-17|轴距|多源一致|车企核实|已核参数|最高车速/);
  assert.equal(all.filter(e=>e.className==="fact-evidence").length,1);
  assert.equal(all.filter(e=>e.textContent.endsWith("：9")).length,1);
  const groups=h.groupRowsBySeries([r]);
  h.state.expandedSeries.add(groups[0].key);
  h.renderCards(groups);
  const cardNodes=descendants(elements.get("cardList"));
  const sku=cardNodes.find(el=>el.className==="sku-toggle");
  const expanded=cardNodes.find(el=>el.className==="sku-details");
  sku.dispatch("click");expanded.dispatch("toggle");
  assert.equal(expanded.open,true);
  assert.equal(sku.getAttribute("aria-expanded"),"true");
  assert.equal(descendants(expanded).filter(el=>el.className==="fact-evidence").length,1);
  sku.dispatch("click");expanded.dispatch("toggle");
  assert.equal(sku.getAttribute("aria-expanded"),"false");
});

test("status-only metadata never creates a brown empty cell or a fake enum term",()=>{
  const {hooks:h}=catalogueApp(),key="OTA升级";
  h.initializeRows([{...row("仅懂车帝",2026,"甲"),[key]:"标配"},
    {...row("仅懂车帝",2026,"乙"),[key]:"○ 暂无价格"}]);
  for (const [i,r] of h.state.rows.entries()) {
    const td={className:"",children:[],appendChild(n){this.children.push(n);}};
    h.renderFactCell(td,h.formatTableCellDisplayText(key,r[key],r),null,r,key,120);
    assert.equal(td.children[0]?.textContent,i===0?"标配":"选配");
    assert.doesNotMatch(td.className,/availability-hint/);
  }
  assert.deepEqual(Array.from(h.enumChoices(key)),[]);
  const cell={className:"",textContent:""};
  h.renderFactCell(cell,"-",null,{"前制动器类型":"●"},"前制动器类型",120);
  assert.equal(cell.textContent,"-");assert.doesNotMatch(cell.className,/availability-hint/);
});

test("compatible granularity and spelling keep distinct measurements disputed",()=>{
  const {hooks:h}=catalogueApp();
  for (const [field,a,b,warning] of [
    ["车内氛围灯","多色","256色",false],["车内氛围灯","64色","256色",true],
    ["车载智能芯片","龍鷹一号","龙鹰一号",false],["车载智能芯片","高通骁龙8295","高通骁龙8295P",true],
    ["车载智能芯片","2颗 高通骁龙8155","高通骁龙8155*2",false],
    ["变速箱类型","CVT无级变速(模拟10挡)","无级变速箱(CVT)",false],
    ["摄像头数量","5","6",true],["备胎","无备胎","●",true]
  ]) {
    h.initializeRows([{...row("懂车帝+汽车之家",2026,"样本"),[field]:"懂车帝:"+a+"|汽车之家:"+b}]);
    assert.equal(!!h.flagged(h.fieldNotes(h.state.rows[0]).get(field)),warning,field+" "+a+" "+b);
  }
});

test("full manufacturer panels bind the whole grade without requiring a turning measurement",()=>{
  const {hooks:h}=catalogueApp(), energy="电池能量(kWh)", speed="最高车速(km/h)";
  const car={...row("仅汽车之家",2026,"2026款 500 悦享版"),品牌:"零跑汽车",车系:"零跑T88",
    能源类型:"纯电动","长(mm)":"4560","宽(mm)":"1810","轴距(mm)":"2760","整备质量(kg)":"1610",
    [energy]:"", [speed]:"150",前轮胎规格:"",后轮胎规格:"",手机互联映射:""};
  const trim={name:"T88 500悦享版",price:"20",year:"",values:{"长(mm)":"4560","宽(mm)":"1810",
    "轴距(mm)":"2760","整备质量(kg)":"1610","CLTC纯电续航(km)":"500",[energy]:"57.8",[speed]:"165"}};
  const doc={id:"lp:T88",series:car.车系,brand:car.品牌,title:car.车系,year:"",sha256:"e".repeat(64),
    url:"https://cn.leapmotor.com/parameter-pk-web.html?platform=web&carTypeId=18",
    trims:[trim],checked:Math.floor(Date.now()/1000)};
  function run(overrides={},document=doc,digest=doc.sha256) {
    const lines=[[energy,"57.8"],[speed,"165"],["整车整备质量(kg)","1610"],["天幕模式","柔光"],["手机互联映射","●"],
      ["轮胎规格","225/45 R19(前轮) 235/45 R19(后轮)"],["套装 · 扬声器","○"]];
    h.state.trimFeeds=[{version:1,documents:[document],sheets:{[doc.id]:[digest,[[trim.name,trim.price,""]],lines]}}];
    h.initializeRows([{...car,...overrides}]);
    const r=h.state.rows[0],details=h.skuDetails(r,r.车型名称);
    details.open=true;details.dispatch("toggle");
    return {r,notes:h.fieldNotes(r),panel:descendants(details).find(el=>el.className==="maker-table")};
  }
  const {r,notes,panel}=run();
  assert.equal(r[energy],"57.8");
  assert.equal(notes.get(energy).panelStatus,"补齐");
  assert.equal(notes.get("轴距(mm)").panelStatus,"一致");
  assert.equal(r[speed],"150");
  assert.equal(notes.get(speed).status,"差异待核");
  assert.doesNotMatch(String(r.手机互联映射),/●/);
  assert.equal(r.前轮胎规格,"225/45 R19");
  assert.equal(r.后轮胎规格,"235/45 R19");
  assert.ok(panel);
  panel.open=true;panel.dispatch("toggle");panel.dispatch("toggle");
  const nodes=descendants(panel), input=nodes.find(el=>el.tagName==="INPUT");
  assert.equal(nodes.filter(el=>el.tagName==="DT").length,5);
  assert.equal(notes.get("整备质量(kg)").panelStatus,"一致");
  assert.ok(!nodes.some(el=>el.tagName==="DT" && [speed,"整车整备质量(kg)"].includes(el.textContent)));
  assert.doesNotMatch(nodes.map(el=>el.textContent).join(" "),/一致 \d+ 项/);
  input.value="柔光";input.dispatch("input");
  assert.deepEqual(nodes.filter(x=>x.tagName==="DT" && !x.hidden).map(x=>x.textContent),["天幕模式"]);
  for (const result of [run({车型名称:"2026款 500 旗舰版"}),run({能源类型:"增程式"}),
    run({官方指导价:"19.99万"}),run({"整备质量(kg)":"1611"}),run({},doc,"a".repeat(64)),
    run({},{...doc,url:doc.url+"&x=1"}),run({},{...doc,checked:doc.checked-8*86400}),
    run({},{...doc,trims:[{...trim,name:"另一个版本"}]})]) {
    assert.ok(!result.panel);
    assert.notEqual(result.r[energy],"57.8");
  }
});

test("single platform turning radii require independent trim evidence and preserve disagreements",()=>{
  const {hooks:h}=catalogueApp(), k="最小转弯半径(m)";
  const values={"长(mm)":"4915","宽(mm)":"1840","轴距(mm)":"2825",[k]:"5.70"};
  const trim={name:"智能电混双擎2.0HE精英版",price:"17.98",values};
  const doc={id:"gac:camry-1",year:"",series:"凯美瑞",title:"凯美瑞",tab:"智能电混双擎",
    url:"https://www.gac-toyota.com.cn/specs/3",checked:Math.floor(Date.now()/1000),
    sha256:"4".repeat(64),trims:[trim]};
  const car={...row("仅汽车之家",2026,"凯美瑞 2026款 双擎 2.0HE 精英版"),品牌:"丰田",
    车系:"凯美瑞",能源类型:"油电混合",官方指导价:"17.98万",...values,[k]:"5.7"};
  function check(items,docs) {
    h.state.radiusFeed={version:1,documents:docs};
    h.initializeRows(items);
    const r=h.state.rows[0], note=h.fieldNotes(r).get(k), cell=new FakeElement("td");
    h.renderFactCell(cell,h.formatTableCellDisplayText(k,r[k],r),note,r,k,80);
    return {cell,note,r};
  }
  for (const label of ["汽车之家","易车","懂车帝"]) {
    const {note,cell,r}=check([{...car,数据来源:"仅"+label}],[doc]);
    assert.equal(note.official.url,doc.url);
    assert.equal(cell.dataset.fieldSource,"多源一致");
    assert.match(cell.title,new RegExp(label+"、车企"));
    assert.match(cell.title,/未标年款/);
    assert.equal(note.facts.length,1);
    const links=()=>{
      const detail=h.skuDetails(r,r.车型名称);
      detail.open=true;detail.dispatch("toggle");
      assert.ok(!descendants(detail).some(x=>x.textContent.includes("多源一致")));
      return descendants(detail).filter(x=>x.tagName==="A" && x.href===note.official.url);
    };
    assert.equal(links().length,1);
    assert.equal(links()[0].rel,"noopener noreferrer");
    note.official.url="https://example.invalid/forged";
    assert.equal(links().length,0);
  }
  for (const patch of [{能源类型:"汽油"},{"轴距(mm)":"2824"},{官方指导价:"17.99万"},
       {品牌:"其他"},{车型名称:"2026款 双擎 2.0HE 精英版 改款"}]){
    assert.equal(check([{...car,...patch}],[doc]).note.official,undefined);
  }
  for (const patch of [{checked:doc.checked-8*86400},{url:doc.url+".x"},{id:"gac:wildlander-1"},
       {trims:[trim,trim]},{trims:[{...trim,year:"2025"}]},{trims:[{...trim,values:{...values,[k]:"约5.7"}}]}]){
    assert.equal(check([car],[{...doc,...patch}]).note.official,undefined);
  }
  const changed=check([{...car,[k]:"5.8"}],[doc]);
  assert.equal(changed.note.status,"冲突");
  const mismatch=h.skuDetails(changed.r,changed.r.车型名称);
  mismatch.open=true;mismatch.dispatch("toggle");
  assert.ok(descendants(mismatch).some(x=>x.tagName==="B" && x.textContent===k+" · ⚠ 冲突"));
  assert.equal(Number(changed.r[k]),5.8);
  assert.equal(changed.note.official.value,"5.70");
  const multi=check([car,{...car,数据来源:"仅懂车帝"}],[doc]);
  assert.equal(multi.cell.dataset.fieldSource,"多源一致");
  assert.equal(multi.note.official.url,doc.url);
  const off=check([car,{...car,数据来源:"仅懂车帝"}],[{...doc,trims:[{...trim,values:{...values,[k]:"5.8"}}]}]);
  assert.equal(off.note.status,"冲突");
  assert.equal(Number(off.r[k]),5.7);
  assert.equal(check([car,{...car,年款:"2025",车型名称:"2025款 双擎 2.0HE 精英版"}],[doc]).note.official,undefined);
});

test("Lexus wheel radius respects model, drive and freshness of a replacement sheet",()=>{
  const {hooks:h}=catalogueApp(), k="最小转弯半径(m)";
  const values={"长(mm)":"4660","宽(mm)":"1865","轴距(mm)":"2690",[k]:"5.8"};
  const trim={name:"NX350hJOY",drive:"前轮驱动",price:"35.98",values};
  const doc={id:"lexus:nx",year:"",series:"雷克萨斯NX",title:"雷克萨斯NX",
    url:"https://www.lexus.com.cn/models/nx/spec",checked:Math.floor(Date.now()/1000)-60,
    sha256:"7".repeat(64),trims:[trim]};
  const car={...row("仅易车",2025,"2025款 350h 两驱JOY"),品牌:"雷克萨斯",
    车系:"雷克萨斯NX",能源类型:"油电混合",官方指导价:"35.98万",...values};
  h.state.radiusFeed={version:1,documents:[doc]};
  h.initializeRows([car]);
  assert.match(h.fieldNotes(h.state.rows[0]).get(k).official.comparison,/车轮最小转弯半径/);
  h.initializeRows([{...car,车型名称:"2025款 350h 四驱JOY"}]);
  assert.equal(h.fieldNotes(h.state.rows[0]).get(k).official,undefined);
  h.state.trimFeeds=[{version:1,documents:[{...doc,checked:doc.checked+20,sha256:"8".repeat(64),
    trims:[{...trim,values:{...values,[k]:"6"}}]}]}];
  h.initializeRows([car]);
  assert.equal(h.fieldNotes(h.state.rows[0]).get(k).status,"冲突");
});

test("manufacturer model tables require exact domain, series, price, powertrain, version and dimensions",()=>{
  const {hooks:h}=catalogueApp(), field="前轮胎规格";
  const proof={id:"mazda:ez-60",title:"MAZDA EZ-60",url:"https://www.changan-mazda.com.cn/compare/?name=MAZDA+EZ-60",
    series:"马自达EZ-60",year:"",checked:Math.floor(Date.now()/1000),sha256:"a".repeat(64),
    trims:[{name:"纯电600Max",fuel:"纯电",price:"16.09",values:{"长(mm)":"4850","宽(mm)":"1935","轴距(mm)":"2902"},
      tyres:{[field]:{"235/55R19":"●","255/40R21":"○"}}}]};
  const car={...row("仅懂车帝",2026,"2026款 纯电版 600km Max版"),品牌:"马自达",车系:proof.series,
    能源类型:"纯电动",官方指导价:"16.09万","长(mm)":"4850","轴距(mm)":"2902",[field]:"235/55 R19 / 255/40 R21"};
  function show(diff={},doc=proof) {
    h.state.trimFeeds=[{version:1,documents:[doc]}];
    h.initializeRows([{...car,...diff}]);const r=h.state.rows[0];
    return h.formatTableCellDisplayText(field,r[field],r);
  }
  assert.equal(show(),"● 235/55 R19\n○ 255/40 R21");
  for(const diff of [{品牌:"长安"},{能源类型:"增程式"},{车型名称:"2026款 纯电版 600km Max激光版"},
    {官方指导价:"16.19万"},{"轴距(mm)":"2800"}]) assert.equal(show(diff),"？ 235/55 R19\n？ 255/40 R21");
  assert.equal(show({},{...proof,url:"https://example.invalid/"}),"？ 235/55 R19\n？ 255/40 R21");
});

test("battery charging is an expandable heading, never a placeholder column or a lost filter", () => {
  const {hooks:h,elements}=catalogueApp();
  h.initializeRows([{...row("仅懂车帝",2026,"甲"),电池充电:"充电时间|快充接口","快充时间[min]":"15",
    "快充电量(%)":"10-80|80",快充接口位置:"车左后侧",电池温度管理:"●",电池冷却方式:"液冷",电池预加热:"●"}]);
  const r=h.state.rows[0];
  assert.ok(!h.state.columns.includes("电池充电"));
  assert.equal(r["快充电量(%)"],"10-80");
  assert.equal(h.fieldNotes(r).get("快充电量(%)").facts.length,2);
  assert.equal(h.flagged(h.fieldNotes(r).get("快充电量(%)")),false);
  assert.equal(h.formatTableCellDisplayText("电池温度管理",r.电池温度管理,r),"● 液态冷却\n● 电池预加热");
  assert.equal(h.formatTableCellDisplayText("电池温度管理","●"),"-");
  h.state.columnSearch="电池充电"; h.renderColumnList();
  const section=descendants(elements.get("columnList")).find(n=>n.className==="charging-group");
  assert.ok(section?.open);
  const names=descendants(section).filter(n=>n.tagName==="INPUT").map(n=>n.dataset.column);
  for(const name of ["快充时间[min]","快充电量(%)","快充接口位置"]) assert.ok(names.includes(name),name);
  assert.ok(!names.includes("电池充电"));
  h.initializeRows([{...row("易车",2026,"乙"),电池充电:"外接直流供电","快充电量(%)":"汽车之家:10%-80%|易车:30-80"}]);
  const second=h.state.rows[0];
  assert.equal(second.充电说明,"外接直流供电");
  assert.equal(h.fieldNotes(second).get("快充电量(%)").status,"冲突");
  assert.equal(h.formatTableCellDisplayText("快充电量(%)","80"),"80%（未注明起点）");
});

test("full SKU names, no-quote rendering, list line breaks and optional cost markers", () => {
  const {hooks:h}=catalogueApp(), fields=["车型名称","品牌","车系","年款"];
  const tesla={...row("懂车帝",2027,"后轮驱动版"),品牌:"特斯拉",车系:"Model 3"};
  const nio={...row("易车",2026,"2026款 740km 自然奇境版 100kWh"),品牌:"蔚来",车系:"蔚来ET5"};
  assert.equal(h.formatTableModelDisplayName(tesla,fields),"特斯拉 Model 3 2027款 后轮驱动版");
  assert.equal(h.formatTableModelDisplayName(nio,fields),"蔚来ET5 2026款 740km 自然奇境版 100kWh");
  const display=h.formatTableCellDisplayText;
  for(const v of [undefined, "-", "暂无报价"])assert.equal(display("经销商参考价",v,{}),"暂无报价");
  assert.equal(display("电芯品牌","宁德时代 / 宁德时代(江苏时代) / 中创新航 / 卫蓝科技"),
    "宁德时代\n宁德时代(江苏时代)\n中创新航\n卫蓝科技");
  assert.equal(display("电池特有技术","底部「防弹涂层」、CTB一体化电池技术"),"底部「防弹涂层」\nCTB一体化电池技术");
  assert.equal(display("驾驶辅助影像","360度全景影像 / 车侧盲区影像"),"● 360°全景影像\n● 车侧盲区影像");
  assert.equal(display("蓝牙/数字钥匙","手机蓝牙钥匙 / NFC/RFID钥匙 / 智能手表/手环钥匙"),
    "● 手机蓝牙钥匙\n● NFC/RFID钥匙\n● 智能手表/手环钥匙");
  for(const field of ["道路交通标识识别","自动泊车","遥控移动车辆","车辆召唤功能"]) {
    assert.equal(display(field,"○ 暂无价格"),"○");
    assert.equal(display(field,"○ 2500元"),"○");
  }
});

test("source keys coalesce without granting NFC-only cars a Bluetooth capability", () => {
  const {hooks:h}=catalogueApp();
  h.initializeRows([{...row("懂车帝",2026,"甲"),"蓝牙/数字钥匙":"遥控钥匙 / 蓝牙钥匙","遥控钥匙类型":"手机蓝牙钥匙|UWB数字钥匙"},
    {...row("易车",2026,"乙"),"遥控钥匙类型":"NFC/RFID钥匙"}]);
  assert.ok(!h.state.columns.includes("遥控钥匙类型"));
  const merged=h.state.rows[0]["蓝牙/数字钥匙"];
  assert.equal(h.formatTableCellDisplayText("蓝牙/数字钥匙",merged),"● 遥控钥匙\n● 蓝牙钥匙\n● UWB数字钥匙");
  const cond=h.state.config.conditions.find(c=>c.id==="bluetooth_key");
  assert.equal(h.conditionMatches(h.state.rows[0],cond),true);
  assert.equal(h.conditionMatches(h.state.rows[1],cond),false);
  h.applySnapshot({...h.snapshotFilters(),visibleColumns:["车型名称","遥控钥匙类型"]});
  assert.ok(h.state.visibleColumns.has("蓝牙/数字钥匙"));
});

test("source evidence distinguishes a generic description, equivalent unit and actual disagreement", () => {
  const {hooks:h}=catalogueApp();
  const first={...row("汽车之家",2026,"同款"),"安全带未系提醒":"标配","手机无线充电":"标配","发动机型号":"SQRE4T15C","后制动器类型":"实心盘式","燃油标号":"92号","最高车速(km/h)":"190"};
  const second={...first,"数据来源":"懂车帝","安全带未系提醒":"第一排","手机无线充电":"前排","发动机型号":"1.5T 156马力 L4","后制动器类型":"盘式","燃油标号":"92#","最高车速(km/h)":"210"};
  h.initializeRows([first,second]);
  const out=h.state.rows[0];
  assert.equal(out.发动机型号,"SQRE4T15C");
  assert.match(out.发动机,/156马力/);
  assert.equal(out.后制动器类型,"实心盘式");
  assert.equal(out.手机无线充电,"前排");
  for(const name of ["发动机型号","后制动器类型","燃油标号","手机无线充电","安全带未系提醒"])assert.ok(!h.flagged(h.fieldNotes(out).get(name)),name);
  assert.equal(h.fieldNotes(out).get("最高车速(km/h)").status,"冲突");
});

test("trim tables require unique source identity and map compute labels without positional guesses", () => {
  const {hooks:h}=catalogueApp(), field="辅助驾驶芯片算力(TOPS)";
  const now=Math.floor(Date.now()/1000);
  const feed=JSON.parse(fs.readFileSync(path.join(__dirname,"../docs/oem-trims.json"),"utf8"));
  feed.documents.forEach(doc=>{doc.checked=now;});
  h.state.trimFeeds=[feed];
  const x={...row("汽车之家",2025,"小鹏P7 2025款 702 Max"),品牌:"小鹏汽车",车系:"小鹏P7",官方指导价:"20.38万","轴距(mm)":"3008",
    [field]:"1500 / 750",选装包列表:JSON.stringify({升级包:{状态:"选配",描述:"共2颗图灵AI芯片（有效算力1500TOPS）"}})};
  h.initializeRows([x]);
  const car=h.state.rows[0];
  assert.equal(h.formatTableCellDisplayText(field,car[field],car),"● 750 TOPS\n○ 1500 TOPS");
  assert.equal(h.formatTableCellDisplayText("辅助驾驶芯片",car.辅助驾驶芯片,car),"● 1颗图灵AI芯片\n○ 2颗图灵AI芯片");
  assert.equal(h.fieldNotes(car).get(field).facts[0].raw,"1500 / 750");
  for(const changed of [{官方指导价:"19.88万"},{选装包列表:"{}"},{车系:"小鹏P7+"},{品牌:"测试品牌"},{[field]:"750 / 1500 / 500"}]) {
    h.initializeRows([{...x,...changed}]);
    assert.doesNotMatch(h.state.rows[0][field],/标配/);
  }
  feed.documents.forEach(doc=>{doc.checked=now-9*86400;});
  h.initializeRows([x]);
  assert.equal(h.state.rows[0][field],"1500 / 750");
});

test("exact-year official resolution keeps all source observations and refuses wrong trim or year", () => {
  const {hooks:h}=catalogueApp(), config=JSON.parse(fs.readFileSync(path.join(__dirname,"../docs/oem-trims.json"),"utf8"));
  config.documents.forEach(doc=>{doc.checked=Math.floor(Date.now()/1000);});
  h.state.trimFeeds=[config];
  const base={...row("汽车之家",2027,"深蓝L06 2027款 560Max"),车系:"深蓝L06",品牌:"深蓝汽车",官方指导价:"11.79万",
    "轴距(mm)":"汽车之家:2900|易车:2870"};
  h.initializeRows([base]);
  const car=h.state.rows[0],note=h.fieldNotes(car).get("轴距(mm)");
  assert.equal(String(car["轴距(mm)"]),"2900");
  assert.equal(note.official.exact,true);
  assert.equal(note.facts.length,2);
  assert.equal(h.flagged(note),false);
  assert.equal(note.resolution.previous,"2900|2870");
  assert.match(note.official.comparison,/汽车之家/);
  h.initializeRows([{...base,年款:"2026",车型名称:"深蓝L06 2026款 560Max"}]);
  assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get("轴距(mm)")));
});

test("generic chip pairing uses matching status, not number order, even without any known series", () => {
  const {hooks:h}=catalogueApp(),field="辅助驾驶芯片算力(TOPS)";
  const sample={...row("仅汽车之家",2026,"示例"),[field]:"○ 700 TOPS|● 200 TOPS",辅助驾驶芯片:"● 示例A|○ 示例B"};
  h.initializeRows([sample]);
  const car=h.state.rows[0];
  assert.equal(h.formatTableCellDisplayText(field,car[field],car),"● 200 TOPS\n○ 700 TOPS");
  assert.equal(h.formatTableCellDisplayText("辅助驾驶芯片",car.辅助驾驶芯片,car),"● 示例A\n○ 示例B");
  h.initializeRows([{...sample,[field]:"700 / 200",辅助驾驶芯片:"示例B / 示例A"}]);
  const unbound=h.state.rows[0];
  assert.doesNotMatch(h.formatTableCellDisplayText(field,unbound[field],unbound),/○|●/);
});

test("native options are checked against ID, year, price, trim and observed values", () => {
  const {hooks:h}=catalogueApp(),field="辅助驾驶芯片算力(TOPS)";
  const feed=JSON.parse(fs.readFileSync(path.join(__dirname,"../docs/assist-options.json"),"utf8"));
  h.state.computeFeed=feed;
  const sample={...row("仅汽车之家",2025,"小鹏P7 2025款 702 Max"),车系:"小鹏P7",品牌:"小鹏汽车",车款ID:"76879",官方指导价:"20.38万",[field]:"750 / 1500"};
  h.initializeRows([sample]);
  let car=h.state.rows[0];
  assert.equal(h.formatTableCellDisplayText(field,car[field],car),"● 750 TOPS\n○ 1500 TOPS");
  for(const change of [{车款ID:"77800"},{官方指导价:"22万"},{车系:"小鹏P7+"},{年款:"2026"},{[field]:"750 / 3000"}]){
    h.initializeRows([{...sample,...change}]);
    car=h.state.rows[0];
    assert.doesNotMatch(car[field],/标配/);
  }
});

test("consumption compares only like cycles and separates road measurements", () => {
  const {hooks:h}=catalogueApp();
  const k="百公里耗电量(kWh/100km)", actual="实测平均电耗(kWh/100km)";
  h.initializeRows([
    {...row("仅汽车之家",2026,"甲"),[k]:"CLTC:14.00|WLTC:18.5|实测:20.3"},
    {...row("仅易车",2026,"乙"),[k]:"懂车帝:CLTC:13.5|易车:CLTC:14"},
    {...row("仅懂车帝",2026,"丙"),[k]:"汽车之家:14.0|易车:18.5"},
    {...row("仅易车",2026,"丁"),[k]:"15.9",[actual]:"14.58"},
    {...row("仅汽车之家",2026,"戊"),[k]:"路测:16.2"}
  ]);
  const [a,b,c,e,f]=h.state.rows;
  assert.equal(a[actual],"20.3");
  assert.equal(a[k],"CLTC:14|WLTC:18.5");
  assert.equal(h.fieldNotes(a).get(k).status,"按工况列示");
  assert.equal(h.fieldNotes(b).get(k).status,"冲突");
  assert.equal(h.fieldNotes(c).get(k).status,"差异待核");
  assert.match(h.formatTableCellDisplayText(k,c[k],c),/^14 · 汽车之家\n18.5 · 易车$/);
  assert.equal(c[actual],undefined);
  assert.equal(e[k],"15.9");
  assert.equal(e[actual],"14.58");
  assert.equal(f[actual],"16.2");
  assert.ok(!f[k]);
});

test("declared consumption uses the matching manufacturer cycle and retains all original readings",()=>{
  const {hooks:h}=catalogueApp(), k="百公里耗电量(kWh/100km)";
  const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,"../docs/oem-trims.json"),"utf8"));
  const doc=fixture.documents.find(doc=>doc.id==="xp:g7_2026");
  doc.checked=Math.floor(Date.now()/1000);
  h.state.trimFeeds=[{version:1,documents:[doc]}];
  const base={...row("汽车之家+懂车帝+易车",2026,"小鹏G7 2026款 增程 1704 Max 科技版"),
    品牌:"小鹏汽车",车系:"小鹏G7",能源类型:"增程式",官方指导价:"19.58万",
    [k]:"懂车帝:18.5|汽车之家:18.50|易车:14"};
  h.initializeRows([base]);
  const r=h.state.rows[0], note=h.fieldNotes(r).get(k);
  assert.equal(note.official.value,"CLTC:14");
  assert.match(note.official.comparison,/易车/);
  assert.equal(note.status,"采用官网值");
  assert.equal(note.facts.length,3);
  assert.equal(note.resolution.previous,"18.5|14");
  assert.equal(r[k],"CLTC:14");
  assert.equal(h.formatTableCellDisplayText(k,r[k],r),"CLTC:14");
  h.initializeRows([{...base,[k]:"CLTC:18.5|CLTC:14|WLTC:16.5", "实测平均电耗(kWh/100km)":"20"}]);
  assert.equal(h.state.rows[0][k],"CLTC:14|WLTC:16.5");
  assert.equal(h.state.rows[0]["实测平均电耗(kWh/100km)"],"20");
  h.initializeRows([{...base,[k]:"WLTC:18.5|WLTC:17.5"}]);
  assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get(k)));
  assert.doesNotMatch(h.state.rows[0][k],/CLTC/);
  for (const delta of [{官方指导价:"20.68万"},{品牌:"测试品牌"},{能源类型:"纯电动"},{车型名称:base.车型名称+" 特别版"}]) {
    h.initializeRows([{...base,...delta}]);
    assert.equal(h.fieldNotes(h.state.rows[0]).get(k).official,undefined);
  }
});

test("motor children return to their family regardless of selection order and parent visibility",()=>{
  const {hooks:h,elements}=catalogueApp();
  h.initializeRows([{...row("仅懂车帝",2026,"示例"),电动机型号:"M1 / M2",前电机型号:"M1",后电机型号:"M2",座椅材质:"织物"}]);
  h.clearAllFilters();
  const group=["电动机型号","前电机型号","后电机型号"];
  h.state.visibleColumns=new Set([group[0],group[2],"座椅材质",group[1]]);
  for(const mode of ["table","core"]){
    h.state.mode=mode;
    const columns=()=>Array.from(h.visibleResultColumns(h.state.rows));
    assert.deepEqual(columns().slice(0,3),group);
    h.state.visibleColumns.delete(group[1]);h.state.visibleColumns.add(group[1]);
    assert.deepEqual(columns().slice(0,3),group);
    h.state.visibleColumns.delete(group[0]);
    assert.deepEqual(columns().slice(0,2),group.slice(1));
    assert.ok(!columns().includes(group[0]));
    h.state.visibleColumns.add(group[0]);
  }
  h.state.columnSearch="后电机型号";h.renderColumnList();
  const found=descendants(elements.get("columnList")).filter(n=>n.tagName==="INPUT").map(n=>n.dataset.column);
  assert.ok(found.includes(group[0]) && found.includes(group[2]));
});

test("only equipment members use grades; intrinsic separators survive wrapping",()=>{
  const {hooks:h}=catalogueApp(), display=h.formatTableCellDisplayText;
  assert.equal(display("安全带未系提醒","前排 / 第二排"),"● 前排\n● 第二排");
  assert.equal(display("电动机型号","TZ100A/YS200B"),"TZ100A\nYS200B");
  assert.equal(display("电池温度管理","低温加热 / 液态冷却"),"● 低温加热\n● 液态冷却");
  assert.equal(display("手机App远程控制","车况查询/诊断 / 车辆定位/寻车"),"● 车况查询/诊断\n● 车辆定位/寻车");
  assert.equal(display("电机类型","前感应/异步 / 后永磁/同步"),"前感应/异步\n后永磁/同步");
  for(const [k,v] of [["驾驶模式选择","经济/标准"],["座椅布局","2/2/3"],["前轮胎规格","245/45 R19"],
    ["备注","https://example.test/models/a/b/"],["智能座舱","设备（单屏/双屏）"],["后电机型号","M1（A/B）"]]) {
    assert.equal(display(k,v),k==="驾驶模式选择"?"● "+v:v);
  }
});

test("reviewed option rules work across brands only for complete chip and package tokens",()=>{
  const {hooks:h}=catalogueApp(),column="辅助驾驶芯片算力(TOPS)";
  const rule=h.state.config.reviewedEvidence.packageCompute[0];
  Object.assign(rule,{brand:"测试品牌",series:"测试车系",ids:["12888"]});
  const model=(chip,pack)=>({...row("仅汽车之家",2026,"测试车系 2026款 示例"),车款ID:"12888",
    辅助驾驶芯片:"英伟达 Drive Thor-U / 地平线"+chip,芯片总算力:"700 TOPS",
    选装包列表:JSON.stringify({示例包:{状态:"选配",描述:"包含千里浩瀚辅助驾驶"+pack+"方案"}})});
  h.initializeRows([model("J6M","H7")]);
  assert.match(h.state.rows[0][column],/128 TOPS.*700 TOPS/);
  for (const r of [model("J6Max","H7"),model("J6M","H70"),{...model("J6M","H7"),车款ID:"12889"}]) {
    h.initializeRows([r]);
    assert.doesNotMatch(String(h.state.rows[0][column]),/128 TOPS/);
  }
});

test("orphan package descriptions and equivalent lidar units are handled outside brand rules",()=>{
  const {hooks:h}=catalogueApp(), k="激光雷达点云数量(万/秒)";
  h.initializeRows([{...row("仅汽车之家",2026,"示例"),[k]:"易车:●|易车:80-100",激光雷达点云数量:"80-100万/秒",
    星光加装包_1:"车门氛围灯/阅读灯",额外双色车顶_1:"纯白/纯黑额外双色车顶",舒适副驾_1:"副驾10向加热座椅"}]);
  assert.ok(!h.state.columns.some(s=>s.endsWith("_1")));
  assert.equal(h.state.rows[0][k],"80-100");
  assert.ok(!h.flagged(h.fieldNotes(h.state.rows[0]).get(k)));
  h.initializeRows([{...row("仅易车",2026,"示例"),[k]:"易车:●|易车:80-100|懂车帝:120万/秒"}]);
  assert.match(h.state.rows[0][k],/80-100/);
  assert.match(h.state.rows[0][k],/120/);
});

test("model filters, search and table titles share reviewed brand and powertrain labels",()=>{
  const {hooks:h,elements}=catalogueApp();
  const sample=(brand,series,trim,energy="纯电动")=>({...row("仅汽车之家",2026,trim),
    品牌:brand,车系:series,能源类型:energy});
  const input=[
    sample("MG","MG 07 EV","MG 07 2026款 纯电 610 激光雷达版"),
    sample("名爵","MG 07","MG 07 2026款 纯电 610 旗舰版"),
    sample("MG","MG 07 EV","MG 07 2026款 纯电 845 激光雷达版"),
    sample("MG","MG 07 EV","MG 07 2026款 纯电 845 旗舰版"),
    sample("名爵","MG 07","MG 07 2026款 混动 245 旗舰版","插电式混合动力"),
    ...["AITO","AITO问界","AITO 问界","鸿蒙智行","问界"].map((b,i)=>sample(b,"问界M7","2026款 纯电 Max "+i)),
    sample("鸿蒙智行","智界S7","2026款 纯电 豪华型"),
    sample("奔驰","奔驰C级AMG","2026款 AMG C 43","汽油")
  ];
  const before=input.map(r=>[r.品牌,r.车系,r.车型名称]);
  h.initializeRows(input);
  h.clearAllFilters();
  const menu=Array.from(h.enumChoices("车型名称"));
  assert.deepEqual(menu.filter(x=>x.startsWith("品牌：")).sort(),["品牌：名爵MG","品牌：赛力斯·问界","品牌：奇瑞·智界","品牌：奔驰"].sort());
  assert.deepEqual(menu.filter(x=>x.startsWith("车系：MG")),["车系：MG 07"]);
  for (const term of ["品牌：MG","品牌：名爵","品牌：名爵MG","品牌：名爵 mg"]) {
    h.state.columnFilters={车型名称:{operator:"oneOf",values:[term,"车系：MG 07 EV"]}};
    assert.deepEqual(Array.from(h.getFilteredRows(),r=>h.formatTableModelDisplayName(r,[])).sort(),
      ["纯电 610 激光雷达版","纯电 610 旗舰版","纯电 845 激光雷达版","纯电 845 旗舰版","混动 245 旗舰版"].map(t=>"MG 07 2026款 "+t).sort());
  }
  h.state.columnFilters={};
  h.state.series="MG 07";
  assert.equal(h.getFilteredRows().length,5);
  h.state.series="MG 07 EV";assert.equal(h.getFilteredRows().length,5);
  h.state.series="";
  const saved=h.snapshotFilters();
  h.applySnapshot({...saved,columnFilters:{车型名称:{operator:"oneOf",values:["品牌：AITO","品牌：AITO问界"]}}});
  assert.deepEqual(Array.from(h.state.columnFilters.车型名称.values),["品牌：赛力斯·问界"]);
  assert.equal(h.getFilteredRows().length,5);
  for(const r of h.getFilteredRows()) assert.match(h.formatTableModelDisplayName(r,[]),/^问界M7 2026款/);
  h.clearAllFilters();
  for(const term of ["名爵","MG","名爵 MG"]) {
    h.state.columnFilters={车型名称:{operator:"contains",value:term}};
    assert.equal(h.getFilteredRows().length,5);
  }
  h.state.columnFilters={};
  for(const [search,n] of [["名爵",5],["MG",5],["名爵MG",5],["名爵 mg",5],["MG07 EV",4],["AMG",1],["AITO问界",5],["AITO 问界",5]]) {
    h.state.search=search;
    assert.equal(h.getFilteredRows().length,n,search);
  }
  h.clearAllFilters();h.state.mode="table";h.renderEverything();
  descendants(elements.get("tableHead")).find(n=>n.tagName==="INPUT"&&n.dataset?.column==="车型名称").dispatch("click");
  const find=()=>descendants(h.enumPanel());
  const query=find().find(n=>n.type==="search");
  for (const text of ["名爵","MG","mg","名爵MG","名爵 MG"]) {
    query.value=text;query.dispatch("input");
    assert.deepEqual(find().filter(n=>n.type==="checkbox").map(n=>n.value),["品牌：名爵MG"]);
  }
  h.applySnapshot({...saved,brand:"名爵",columnFilters:{品牌:{operator:"equals",value:"MG"}}});
  assert.equal(h.state.brand,"名爵MG");
  assert.deepEqual(Array.from(h.state.columnFilters.车型名称.values),["品牌：名爵MG"]);
  assert.equal(h.getFilteredRows().length,5);
  assert.deepEqual(input.map(r=>[r.品牌,r.车系,r.车型名称]),before);
});

test("model popup groups brand, series and year across the two inputs; diagnostics stay off the table",()=>{
  const {hooks:h,elements}=catalogueApp();
  const car=(brand,name,year,trim,manufacturer)=>({...row("仅汽车之家",year,trim),品牌:brand,车系:name,厂商:manufacturer,
    车系ID:"876",车款ID:"332",源车型名称:"历史数据",核验来源:"汽车之家"});
  const original=car("大众","迈腾",2026,"旗舰","一汽-大众");
  h.initializeRows([original,car("大众","迈腾",2025,"基础","一汽-大众"),
    car("大众","迈腾 Plus",2026,"特别版","上汽大众"),car("别克","君越",2026,"豪华","上汽通用别克")]);
  h.clearAllFilters();h.state.mode="table";h.renderEverything();
  for(const key of ["车系ID","车款ID","源车型名称","核验来源","数据来源","品牌","年款","车系"]){
    assert.ok(!h.state.columns.includes(key),key);
  }
  assert.ok(h.state.columns.includes("厂商"));
  assert.equal(original.品牌,"大众");
  assert.ok(h.state.rows.some(r=>r.车系ID==="876"));
  const open=()=>descendants(elements.get("tableHead")).find(n=>n.tagName==="INPUT"&&n.dataset?.column==="车型名称").dispatch("click");
  const buttons=()=>descendants(h.enumPanel()).filter(n=>n.tagName==="BUTTON");
  const click=name=>buttons().find(b=>b.textContent.startsWith(name)).dispatch("click");
  const boxes=()=>descendants(h.enumPanel()).filter(n=>n.type==="checkbox");
  const pick=name=>{const input=boxes().find(n=>n.value===name);assert.ok(input,name);input.checked=true;input.dispatch("change");};
  open();pick("品牌：大众");click("车系");
  assert.ok(boxes().every(b=>b.value!=="车系：君越"));
  pick("车系：迈腾");click("年款");pick("年款：2026");click("应用");
  assert.deepEqual(Array.from(h.getFilteredRows(),r=>r.车型名称),["旗舰"]);
  const saved=h.snapshotFilters();h.clearAllFilters();h.applySnapshot(saved);
  assert.equal(h.getFilteredRows().length,1);
  elements.get("fieldSelect").value="车型名称";
  elements.get("fieldValue").dispatch("click");
  click("年款");pick("年款：2025");click("应用");
  assert.equal(h.getFilteredRows().length,2);
  open();click("清空");click("应用");
  assert.equal(h.getFilteredRows().length,4);
  h.applySnapshot({...saved,visibleColumns:["年款","品牌","车系","车系ID"],columnFilters:{品牌:{operator:"equals",value:"大众"},车系:{operator:"oneOf",values:["迈腾"]}}});
  assert.deepEqual(Array.from(h.state.visibleColumns),["车型名称"]);
  assert.equal(h.getFilteredRows().length,2);
  h.state.columnFilters={车型名称:{operator:"contains",value:"迈腾 Plus"}};
  assert.equal(h.getFilteredRows().length,1);
});

test("cruise enum uses explicit capabilities only and keeps optional status without promoting fixed speed",()=>{
  const {hooks:h}=catalogueApp(), k="巡航系统";
  const make=(name,v)=>({...row("仅易车",2026,name),...v});
  h.initializeRows([make("甲",{巡航系统:"定速巡航",定速巡航:"●"}),make("乙",{巡航系统:"●",自适应巡航:"○ 暂无价格"}),
    make("丙",{巡航系统:"定速巡航 / 全速自适应巡航",全速自适应巡航:"●"}),make("丁",{巡航系统:"●",自适应巡航:"不支持"}),
    make("戊",{巡航系统:"●",自适应巡航:"支持",前车驶离提醒:"●"})]);
  h.clearAllFilters();
  assert.ok(["定速巡航","自适应巡航","全速自适应巡航","自适应巡航(ACC)"].every(k=>!h.state.columns.includes(k)));
  assert.ok(h.state.columns.includes("前车驶离提醒"));
  assert.deepEqual(Array.from(h.state.rows,r=>r[k]||""),["","○ 自适应巡航","● 全速自适应巡航","","自适应巡航"]);
  assert.deepEqual(Array.from(h.enumChoices(k)).sort(),["自适应巡航","全速自适应巡航"].sort());
  h.state.columnFilters={[k]:{operator:"oneOf",values:["自适应巡航"]}};
  assert.deepEqual(Array.from(h.getFilteredRows(),r=>r.车型名称).sort(),["乙","丙","戊"].sort());
  h.state.columnFilters={[k]:{operator:"oneOf",values:["全速自适应巡航"]}};
  assert.deepEqual(Array.from(h.getFilteredRows(),r=>r.车型名称),["丙"]);
});

test("display projections preserve manufacturer distinctions and autonomous switches",()=>{
  const {hooks:h}=catalogueApp();
  const sku={...row("仅汽车之家",2026,"A"),品牌:"现代",厂商:"汽车之家:16.98万|北京现代|懂车帝:北京现代",
    坦克转弯:"支持",圆规掉头:"○",智能蟹行:"●",第一排电动车窗:"●",第二排电动车窗:"○",
    车窗防夹手功能:"●",大灯清洗装置:"○ 500元",自动大灯:"●",大灯高度调节:"支持",
    方向盘加热:"○",方向盘记忆:"●",前_后电动车窗:"前●&nbsp;/&nbsp;后-"};
  h.initializeRows([sku]);
  const r=h.state.rows[0];
  assert.equal(r.厂商,"北京现代");
  assert.ok(!h.flagged(h.fieldNotes(r).get("厂商")));
  assert.match(sku.厂商,/16\.98万/);
  for(const name of ["坦克转弯","圆规掉头","第一排电动车窗","第二排电动车窗","大灯清洗装置","方向盘加热","方向盘记忆"])assert.ok(!h.state.columns.includes(name),name);
  for(const name of ["特色掉头技术","电动车窗","大灯功能","方向盘功能","智能蟹行","车窗防夹手功能"])assert.ok(h.state.columns.includes(name),name);
  assert.equal(r.大灯功能,"○ 清洗|高度调节|● 自动开闭");
  assert.equal(r.自动大灯,"●");
  assert.doesNotMatch(r.电动车窗,/nbsp/);
  assert.equal(h.conditionMatches(r,h.state.config.conditions.find(c=>c.id==="auto_headlight")),true);
  assert.match(r.方向盘功能,/○ 加热/);
  assert.match(r.电动车窗,/● 前排\|○ 第二排/);
  assert.match(r.特色掉头技术,/坦克转弯\|○ 圆规掉头/);
});

test("enum display keeps upgrades, distinct scopes and misleading substrings apart",()=>{
  const {hooks:h}=catalogueApp(),display=h.formatTableCellDisplayText;
  assert.equal(display("巡航系统","自适应巡航|全速自适应巡航"),"● 全速自适应巡航");
  assert.equal(display("巡航系统","● 自适应巡航|○ 全速自适应巡航"),"● 自适应巡航\n○ 全速自适应巡航");
  assert.equal(display("电动车窗","● 前排|● 后排|● 第二排",{"座位数(个)":"5"}),"● 前排\n● 后排");
  assert.equal(display("电动车窗","前排|后排|第二排",{"座位数(个)":"7",座椅布局:"2+3+2"}),"● 前排\n● 第二排");
  assert.equal(display("电动车窗","后排|第二排|第三排",{"座位数(个)":"7"}),"● 第二排\n● 第三排");
  assert.equal(display("电动车窗","后排|○ 第二排",{"座位数(个)":"7"}),"● 后排\n○ 第二排");
  assert.equal(display("车窗一键升降","主驾驶位|驾驶位|前排|全车"),"● 全车");
  assert.equal(display("无钥匙进入范围","驾驶位|前排"),"● 前排");
  assert.equal(display("无钥匙进入范围","● 前排|○ 全车"),"● 前排\n○ 全车");
  assert.equal(display("安全带未系提醒","前排|第二排"),"● 前排\n● 第二排");
  assert.equal(display("手机无线充电功率","50|50W"),"50W");
  assert.equal(display("进气形式","涡轮增压|双涡轮增压"),"双涡轮增压");
  assert.equal(display("后制动器类型","陶瓷通风盘式 / 通风盘式"),"陶瓷通风盘式");
  assert.equal(display("驾驶辅助影像","360度全景影像|540°全景影像|倒车影像"),"● 540°全景影像\n● 倒车影像");
  for(const [column,val] of [["备胎","全尺寸|非全尺寸"],["中控屏幕材质","LED|OLED"],["4G/5G网络","4G|5G"]]){
    const t=display(column,val);
    const prefix=column==="4G/5G网络" ? "" : "● ";
    for(const v of val.split("|"))assert.ok(t.split(/[|\n]/).includes(prefix+v),column+" "+t);
  }
});

test("scope-based matching keeps old labels and includes upgrades without inventing optional status",()=>{
  const {hooks:h}=catalogueApp();
  h.initializeRows([{...row("仅易车",2026,"升级"),巡航系统:"全速自适应巡航",电动车窗:"前排|第二排",
    车窗一键升降:"全车",驾驶辅助影像:"360度全景影像",驾驶模式选择:"ECO/经济"},
    {...row("仅懂车帝",2026,"基础"),巡航系统:"自适应巡航",电动车窗:"前排",车窗一键升降:"前排"}]);
  h.clearAllFilters();
  const matched=(field,val)=>{
    h.state.columnFilters={[field]:{operator:"oneOf",values:[val]}};
    return Array.from(h.getFilteredRows(),r=>r.车型名称).sort();
  };
  assert.deepEqual(matched("巡航系统","自适应巡航"),["升级","基础"].sort());
  assert.deepEqual(matched("巡航系统","全速自适应巡航"),["升级"]);
  assert.deepEqual(matched("巡航系统","自适应巡航（选配）"),[]);
  assert.deepEqual(matched("车窗一键升降","前排"),["升级","基础"].sort());
  assert.deepEqual(matched("电动车窗","后排"),["升级"]);
  assert.deepEqual(matched("驾驶辅助影像","360度全景影像"),["升级"]);
  assert.deepEqual(matched("驾驶模式选择","ECO/经济"),["升级"]);
});

test("HIMA documents require the official URL, energy, price, geometry and a unique, compatible trim",()=>{
  const {hooks:h}=catalogueApp();
  const doc={id:"hima:shangjie:h5",url:"https://hima.auto/shangjie/h5/configuration/",series:"尚界H5",
    title:"尚界H5参数配置-鸿蒙智行官网",sha256:"a".repeat(64),checked:Math.floor(Date.now()/1000),year:"",
    trims:[{name:"纯电Pro长续航版",price:"17.98",energy:"纯电动",drive:"后驱",values:{"长(mm)":"4780","轴距(mm)":"2840","整备质量(kg)":"1960"}}]};
  const r={...row("仅易车",2026,"尚界H5 2026款 纯电 Pro 长续航"),品牌:"尚界",车系:"尚界H5",
    官方指导价:"17.98万",能源类型:"纯电动","长(mm)":"4780","轴距(mm)":"2840","整备质量(kg)":"汽车之家:1965|易车:1960"};
  function read(data,car){
    h.state.trimFeeds=[{version:1,documents:[data]}];h.initializeRows([car]);
    return h.fieldNotes(h.state.rows[0]).get("整备质量(kg)")?.official;
  }
  assert.equal(read(doc,r).value,"1960");
  assert.equal(h.state.rows[0]["整备质量(kg)"],"1960");
  assert.equal(h.fieldNotes(h.state.rows[0]).get("整备质量(kg)").facts.length,2);
  assert.ok(!read(doc,{...r,"整备质量(kg)":"1965"}));
  for(const patch of [{品牌:"别家"},{能源类型:"增程式"},{"轴距(mm)":"2850"},{官方指导价:"17.88万"},{车型名称:r.车型名称+"四驱"}])assert.ok(!read(doc,{...r,...patch}));
  for(const patch of [{url:doc.url+"extra"},{id:"hima:shangjie:h6"},{year:"2026"},{trims:doc.trims.concat(doc.trims)}])assert.ok(!read({...doc,...patch},r));
});

test("widget type is independent of cardinality and equipment eligibility",()=>{
  const {hooks:h}=catalogueApp(),cfg=h.state.config;
  const keys=Object.values(cfg.valueSemantics).flat();
  assert.deepEqual(keys.sort(),[...cfg.columnTypes.enum,...cfg.columnTypes.multiEnum].sort());
  assert.equal(new Set(keys).size,keys.length);
  const render=h.formatTableCellDisplayText;
  for (const [column,value] of [["快充接口位置","车右后侧"],["慢充接口位置","车左后侧"],
    ["辅助驾驶级别","L2"],["高压快充平台","800V"],["车身结构","SUV"],["能源类型","纯电动"]]){
    assert.equal(render(column,value,{}),value,column);
    assert.equal(render(column,"● "+value,{}),value,column);
  }
  assert.equal(render("无钥匙进入范围","主驾驶位",{}),"● 主驾驶位");
  assert.equal(render("前排座椅功能","加热|○ 通风",{}),"● 加热\n○ 通风");
  assert.equal(render("电池温度管理","液态冷却|○ 低温加热",{}),"● 液态冷却\n○ 低温加热");
  assert.equal(render("电池温度管理","●",{}),"-");
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname,"../docs/styles.css"),"utf8"),/equipment-unspecified/);
});

test("trim evidence is compared after normalizing grade and voltage spellings, with no transfer",()=>{
  const {hooks:h}=catalogueApp(),k="辅助驾驶级别",volts="高压快充平台";
  const tag="aws-raw-20261215T000000Z";
  h.state.marketFeed={"懂车帝|81536|测试品牌|测试车系|2026":{equipment:{
    [k]:[tag,["L1级"],["L2级"]],电池温度管理系统:[tag,["液态冷却"],["低温加热"]]
  }}};
  const raw={...row("仅懂车帝",2026,"甲"),车款ID_懂车帝:"81536",辅助驾驶级别:"L1|L2级|L2",电池温度管理:"液冷 / 低温加热",
    高压快充平台:"800|800V平台",快充口位置:"右侧油箱位",快充接口位置:"车右后侧"};
  h.initializeRows([raw,{...raw,车型名称:"乙",车款ID_懂车帝:"81537",快充口位置:"车左前侧"}]);
  const [a,b]=h.state.rows;
  const show=(r,k)=>h.formatTableCellDisplayText(k,r[k],r);
  assert.equal(show(a,k),"L1\n○ L2");
  assert.equal(show(a,volts),"800V");
  assert.equal(show(a,"电池温度管理"),"● 液态冷却\n○ 低温加热");
  assert.equal(show(a,"快充接口位置"),"车右后侧");
  assert.ok(h.flagged(h.fieldNotes(b).get("快充接口位置")));
  assert.ok(h.flagged(h.fieldNotes(b).get(k)));
  assert.doesNotMatch(show(b,k),/[●○]/);
  assert.deepEqual(Array.from(h.enumChoices(k)).sort(),["L1","L2"]);
  h.clearAllFilters();h.state.columnFilters={[k]:{operator:"oneOf",values:["L2（选配）"]}};
  assert.deepEqual(Array.from(h.getFilteredRows(),r=>r.车型名称),["甲"]);
  assert.equal(raw[k],"L1|L2级|L2");
});

test("named trim options survive abbreviated labels, slash lists and missing members, without changing another SKU",()=>{
  const {hooks:h}=catalogueApp(),tag="aws-raw-20261215T100000Z";
  h.state.marketFeed={"懂车帝|71234|测试品牌|测试车系|2026":{equipment:{
    温度分区控制:[tag,["双区空调"],["四区空调"]],
    座椅材质:[tag,["仿皮"],["真皮"]],
    后排座椅放倒:[tag,["40:60"],["50:50"]],
    备胎放置方式:[tag,["背负式"],["底挂式"]],
    驾驶辅助影像:[tag,["倒车影像"],["360度全景影像"]],
    限滑差速器:[tag,[],["后桥"]]
  }}};
  const raw={...row("仅懂车帝",2026,"甲"),懂车帝车型ID:"71234",温度分区控制:"双区|四区",
    座椅材质:"真皮 / 仿皮",驾驶辅助影像:"倒车影像",后排座椅放倒:"40:60|50:50",备胎放置方式:"背负式|底挂式"};
  h.initializeRows([raw,{...raw,车型名称:"乙",懂车帝车型ID:"71235"}]);
  const [a,b]=h.state.rows,show=(r,field)=>h.formatTableCellDisplayText(field,r[field],r);
  assert.equal(show(a,"温度分区控制"),"● 双区\n○ 四区");
  assert.equal(show(a,"座椅材质"),"● 仿皮\n○ 真皮");
  assert.equal(show(a,"驾驶辅助影像"),"● 倒车影像\n○ 360°全景影像");
  assert.equal(show(b,"驾驶辅助影像"),"● 倒车影像");
  assert.equal(show(a,"后排座椅放倒"),"40:60\n○ 50:50");
  assert.equal(show(a,"备胎放置方式"),"背负式\n○ 底挂式");
  assert.equal(a.限滑差速器,undefined);
  h.clearAllFilters();
  h.state.columnFilters={温度分区控制:{operator:"oneOf",values:["四区（选配）"]}};
  assert.deepEqual(Array.from(h.getFilteredRows(),r=>r.车型名称),["甲"]);
  assert.equal(raw.温度分区控制,"双区|四区");
});

test("publication detects a lost optional mark independently of the display formatter",()=>{
  const rel=require("../scripts/attribute_relations.js"),k="辅助驾驶级别";
  const r={辅助驾驶级别:"L1|L2",电池温度管理:"液态冷却|低温加热",快充接口位置:"车左后侧"};
  const proof=(_row,key)=>key===k ? [{optional:["L2级"]}] : [];
  const bad={losses:[]};
  rel.checkGrades(bad,[r],(_,value)=>value,proof);
  assert.equal(bad.losses.length,2);
  const ok={losses:[]};
  rel.checkGrades(ok,[r],(key,value)=>key===k ? "L1\n○ L2" :
    key==="电池温度管理" ? "● 液态冷却\n● 低温加热" : value,proof);
  assert.equal(ok.losses.length,0);
  assert.equal(ok.grades.options,1);
});

test("a scalar cannot silently collect conflicting specifications; independent options can coexist",()=>{
  const {hooks:h}=catalogueApp();
  h.initializeRows([{...row("仅易车",2026,"甲"),变速箱类型:"8挡手自一体|手自一体变速箱(AT)",电池冷却方式:"液冷",电池预加热:"○"},
    {...row("仅易车",2026,"乙"),变速箱类型:"8挡手自一体|9挡手自一体",高压快充平台:"400V|800V平台"}]);
  const [a,b]=h.state.rows;
  assert.equal(a.变速箱类型,"8挡手自一体(AT)");
  assert.ok(h.flagged(h.fieldNotes(b).get("变速箱类型")));
  assert.ok(h.flagged(h.fieldNotes(b).get("高压快充平台")));
  assert.equal(h.formatTableCellDisplayText("电池温度管理",a.电池温度管理,a),"● 液态冷却\n○ 电池预加热");
});

test("bare door availability is not a mechanism, a filter match, a display dot or an export value",()=>{
  const {hooks:h}=catalogueApp(),k="前排车内开门方式";
  const sample=(name,v)=>({...row("仅易车",2026,name),[k]:v});
  const inputs=[sample("甲","●"),sample("乙","●|电子按钮"),sample("丙","○ 机械把手"),sample("丁","支持")];
  h.initializeRows(inputs);
  const [a,b,c,z]=h.state.rows;
  assert.equal(a[k],undefined);assert.equal(z[k],undefined);
  assert.equal(inputs[0][k],"●");
  const relations=require("../scripts/attribute_relations.js");
  assert.ok(relations.inspect(inputs).losses.length>0);
  assert.equal(relations.inspect(h.state.rows).losses.length,0);
  assert.equal(b[k],"电子按钮");assert.equal(c[k],"○ 机械把手");
  h.clearAllFilters();h.state.columnFilters={[k]:{operator:"present"}};
  assert.deepEqual(Array.from(h.getFilteredRows(),r=>r.车型名称).sort(),["乙","丙"].sort());
  const td={className:"",textContent:"",title:""};
  h.renderFactCell(td,h.formatTableCellDisplayText(k,a[k],a),null,a,k,100);
  assert.equal(td.textContent,"-");assert.doesNotMatch(td.className,/availability-hint|equipment-unspecified/);
  assert.deepEqual(Array.from(h.enumChoices(k)).sort(),["电子按钮","机械把手"].sort());
});

test("hidden handle actuation is a subtype and cannot be inferred from inside release or lock control",()=>{
  const {hooks:h}=catalogueApp(), k="隐藏式门把手",electric="隐藏电动门把手";
  const car=(name,extra)=>({...row("仅汽车之家",2026,name),...extra});
  h.initializeRows([car("甲",{[k]:"●",前排车内开门方式:"电子按钮"}),
    car("乙",{[electric]:"●"}),car("丙",{[k]:"支持",[electric]:"●"}),
    car("丁",{[k]:"●",[electric]:"○"}),car("戊",{[k]:"手动隐藏式",无钥匙进入:"全车"})]);
  const [a,b,c,x,e]=h.state.rows;
  assert.equal(a[k],"● 隐藏式");assert.equal(b[k],"● 电动隐藏式");assert.equal(c[k],b[k]);
  assert.equal(x[k],"● 隐藏式|○ 电动隐藏式");assert.equal(e[k],"手动隐藏式");
  assert.ok(!h.state.columns.includes(electric));
  h.clearAllFilters();
  const select=term=>{h.state.columnFilters={[k]:{operator:"oneOf",values:[term]}};return Array.from(h.getFilteredRows(),r=>r.车型名称).sort();};
  assert.deepEqual(select("电动隐藏式"),["乙","丙","丁"].sort());
  assert.equal(select("隐藏式").length,5);
  h.applySnapshot({...h.snapshotFilters(),visibleColumns:[electric],columnFilters:{[electric]:{operator:"present"}}});
  assert.ok(h.state.visibleColumns.has(k));
  assert.deepEqual(Array.from(h.getFilteredRows(),r=>r.车型名称).sort(),["乙","丙","丁"].sort());
});

test("binary flags are symbols, unmarked equipment defaults to standard and intrinsic fields stay plain",()=>{
  const {hooks:h}=catalogueApp();
  for(const k of h.state.config.columnTypes.equipment){
    for(const [raw,mark] of [["支持","●"],["是","●"],["标配","●"],["选装","○"],["○ 暂无价格","○"],["不支持","-"],["-","-"]]){
      assert.equal(h.formatTableCellDisplayText(k,raw,{}),mark,k+" "+raw);
    }
  }
  const td={className:"",children:[],appendChild(x){this.children.push(x);}};
  h.renderEquipmentText(td,h.formatTableCellDisplayText("前排座椅功能","● 加热|通风|○ 按摩",{}));
  assert.ok(!td.children[0].className.includes("unspecified"));
  assert.equal(td.children[1].textContent,"● 通风");
  assert.ok(td.children[2].className.includes("equipment-optional"));
  const plain={className:""};
  h.renderEquipmentText(plain,"纯电动","能源类型");
  assert.equal(plain.className,"");
  const fee={className:"",appendChild(){}};
  h.renderFactCell(fee,"○",null,{自动泊车:"○ 2500元"},"自动泊车",80);
  assert.match(fee.title,/2500元/);
});

test("enumerations require names, keep observed subitems and never invent a door mechanism",()=>{
  const {hooks:h}=catalogueApp(), k="前排车内开门方式";
  h.state.marketFeed={"汽车之家|81536|测试品牌|测试车系|2026":{equipment:{
    [k]:["aws-raw-20261215T000000Z",["电子按钮"],["机械把手"]],
    "后排车内开门方式":["aws-raw-20261215T000000Z",["机械把手"],[]]
  }}};
  const base={...row("仅汽车之家",2026,"甲"),车款ID:"81536",[k]:"●",后排车内开门方式:"○"};
  h.initializeRows([base,{...base,车款ID:"81999",车型名称:"乙"}]);
  const [one,two]=h.state.rows;
  assert.equal(h.formatTableCellDisplayText(k,one[k],one),"● 电子按钮\n○ 机械把手");
  assert.equal(h.formatTableCellDisplayText(k,two[k],two),"-");
  assert.equal(h.formatTableCellDisplayText("后排车内开门方式",one.后排车内开门方式,one),"-");
  assert.deepEqual(Array.from(h.enumChoices(k)).sort(),["电子按钮","机械把手"].sort());
  assert.equal(base[k],"●");
  for(const field of [...h.state.config.columnTypes.enum,...h.state.config.columnTypes.multiEnum]){
    for(const raw of ["●","○","○ 暂无价格","●|○ 细项"]){
      assert.doesNotMatch(h.formatTableCellDisplayText(field,raw,{}),/(?:^|\n)\s*[●○]\s*(?:$|\n)/,field);
    }
  }
  assert.equal(h.formatTableCellDisplayText("热泵空调","●",{}),"●");
});

test("remote details share one column and app service categories do not imply vehicle start",()=>{
  const {hooks:h}=catalogueApp(),source={...rowWithoutStartup("仅易车",2026,"甲"),
    远程控制:"车门控制 / 车辆定位/寻车",远程控制功能:"● 车门控制|○ 空调控制",手机App远程控制:"车辆监控|服务预约"};
  h.initializeRows([source,{...rowWithoutStartup("仅易车",2026,"乙"),远程控制功能:"○ 车辆启动"}]);
  const [a,b]=h.state.rows;
  assert.equal(a.远程控制,"● 车门控制|车辆定位/寻车|○ 空调控制");
  assert.equal(a.手机App远程控制,"车辆监控|服务预约");
  assert.ok(!h.state.columns.includes("远程控制功能") && h.state.columns.includes("远程控制"));
  const start=h.state.config.conditions.find(c=>c.id==="remote_start");
  assert.equal(h.conditionMatches(a,start),false);
  assert.equal(h.conditionMatches(b,start),true);
  assert.equal(source.远程控制功能,"● 车门控制|○ 空调控制");
});

test("reverse drag selects a rectangle and a multiline value stays in one clipboard field",()=>{
  const {hooks:h}=catalogueApp();
  assert.deepEqual({...h.gridBounds({row:3,col:5},{row:1,col:2})},{top:1,bottom:3,left:2,right:5});
  assert.equal(h.gridText({querySelector:()=>null,innerText:"● 甲\n○ 乙\t丙"}),"● 甲 | ○ 乙 丙");
});

test("phone projection and a single enum choice cover either status without merging unrelated services",()=>{
  const {hooks:h}=catalogueApp(),k="手机互联映射";
  const sample=(name,v)=>({...row("仅汽车之家",2026,name),[k]:v});
  h.initializeRows([sample("甲","CarPlay|HUAWEI HiCar|支持CarPlay / 支持Hicar / Flyme link|Flyme Link"),
    sample("乙","○ HiCar|原厂互联/映射"),sample("丙","CarLife|Carlink")]);
  const a=h.state.rows[0];
  assert.equal(h.formatTableCellDisplayText(k,a[k],a),"● CarPlay\n● HUAWEI HiCar\n● Flyme Link");
  assert.deepEqual(Array.from(h.enumChoices(k)).sort(),["CarPlay","Carlink","CarLife","Flyme Link","原厂互联/映射","HUAWEI HiCar"].sort());
  h.clearAllFilters();
  h.state.columnFilters={[k]:{operator:"oneOf",values:["HUAWEI HiCar"]}};
  assert.deepEqual(Array.from(h.getFilteredRows(),r=>r.车型名称).sort(),["甲","乙"].sort());
});

test("two matching official catalogues require a unique superset and reject conflicting readings",()=>{
  const {hooks:h}=catalogueApp();
  const brief={doc:{id:"hima:wenjie:m6",series:"问界M6"},trim:{name:"增程Max+",price:"25.98",values:{"轴距(mm)":"2950"}}};
  const full={doc:{id:"aito:wenjie:m6",series:"问界M6"},trim:{...brief.trim,values:{...brief.trim.values,毫米波雷达数量:"5"}}};
  assert.equal(h.pairedCatalogue([brief,full]),full);
  assert.equal(h.pairedCatalogue([full,brief]),full);
  assert.equal(h.pairedCatalogue([brief,brief]),null);
  assert.equal(h.pairedCatalogue([brief,full,full]),null);
  for(const other of [{name:"增程Max"},{price:"23.98"},{values:{毫米波雷达数量:"3"}},{values:{"轴距(mm)":"2850"}}]){
    assert.equal(h.pairedCatalogue([full,{...brief,trim:{...brief.trim,...other}}]),null);
  }
});

test("phone links use the same aliases for audit and filters; large system lists remain searchable",()=>{
  const {hooks:h}=catalogueApp(), k="手机互联映射";
  const models=Array.from({length:217},(_,i)=>({...row("仅懂车帝",2026,"甲"+i),车载智能系统:"系统 "+i}));
  models[0][k]="懂车帝:Hicar|汽车之家:支持HUAWEI HiCar";
  models[1][k]="懂车帝:原厂原机|汽车之家:亿连";
  h.initializeRows(models);
  assert.equal(h.enumChoices("车载智能系统").length,217);
  assert.ok(!h.flagged(h.fieldNotes(h.state.rows[0]).get(k)));
  assert.equal(h.formatTableCellDisplayText(k,h.state.rows[0][k],h.state.rows[0]),"● HUAWEI HiCar");
  assert.equal(h.state.rows[1][k],"原厂原机|亿连");
});

test("a provider trim sheet distinguishes standard and optional sizes and counts from unscoped totals",()=>{
  const {hooks:h}=catalogueApp();
  h.state.config.reviewedEvidence.trimEquipment=[{series:"测试车系",sha256:"c".repeat(64),snapshotDate:"2026-12-15",
    trims:[["81536","2026款 甲","20万",["●225/50R18","○245/45R19"],null,["●5","○11"],["●3"]]]}];
  const sample={...row("仅汽车之家",2026,"甲"),车款ID:"81536",前轮胎规格:"245/45 R19 / 225/50 R18",
    摄像头数量:"5|11",毫米波雷达数量:"3|5"};
  const project=patch=>{h.initializeRows([{...sample,...patch}]);const r=h.state.rows[0];return k=>h.formatTableCellDisplayText(k,r[k],r);};
  const read=project({});
  assert.equal(read("前轮胎规格"),"● 225/50 R18\n○ 245/45 R19");
  assert.equal(read("摄像头数量"),"● 5\n○ 11");
  assert.equal(read("毫米波雷达数量(个)"),"● 3");
  assert.ok(h.fieldNotes(h.state.rows[0]).get("毫米波雷达数量(个)").facts.length>=2);
  assert.equal(project({年款:"2025"})("前轮胎规格"),"？ 245/45 R19\n？ 225/50 R18");
  assert.match(project({摄像头数量:"4|6"})("摄像头数量"),/4.*6/);
});

test("unreported names stay out of values and pending tokens cannot leak into a displayed measurement",()=>{
  const {hooks:h}=catalogueApp();
  h.initializeRows([{...row("仅易车",2026,"示例"),前排车内开门方式:"●",电机类型:"前待查/后永磁同步",车载智能系统:"待查"}]);
  const r=h.state.rows[0],display=k=>h.formatTableCellDisplayText(k,r[k],r);
  assert.equal(display("前排车内开门方式"),"-");
  assert.equal(display("电机类型"),"后永磁同步");
  assert.equal(display("车载智能系统"),"-");
});

test("body styles, construction, doors and seat alternatives stay separate for historical and new rows",()=>{
  const {hooks:h}=catalogueApp();
  const raw=Object.freeze({...row("仅易车",2026,"甲"),车体结构:"三厢车|4门5座三厢车|承载式"});
  h.initializeRows([raw,{...row("仅懂车帝",2026,"乙"),车身结构:"非承载式车身",车体结构:"SUV|5门5/7座SUV"},
    {...row("仅汽车之家",2026,"丙"),车身结构:"SUV|SUV跨界车",车体结构:"承载式"},
    {...row("仅易车",2026,"丁"),车体结构:"5门SUV"},
    {...row("仅易车",2026,"戊"),车身结构:"4座两厢车",车体结构:"空间框架式"}]);
  const [a,b,c,d,e]=h.state.rows;
  assert.equal(a.车身结构,"三厢车");assert.equal(a.车体结构,"承载式");
  assert.equal(a["车门数(个)"],"4");assert.equal(a["座位数(个)"],"5");
  assert.equal(b.车身结构,"SUV");assert.equal(b.车体结构,"非承载式");
  assert.equal(b["座位数(个)"],"5/7");
  assert.equal(c.车身结构,"SUV跨界车");
  assert.equal(d["车门数(个)"],"5");assert.equal(d.车体结构,undefined);
  assert.equal(e["座位数(个)"],"4");assert.equal(e.车体结构,"空间框架式");
  assert.equal(raw.车体结构,"三厢车|4门5座三厢车|承载式");
  const checks=require("../scripts/attribute_relations.js");
  assert.equal(checks.inspect([raw]).losses.length,1);
  assert.equal(checks.inspect(h.state.rows).losses.length,0);
  for (const key of ["车身结构","车体结构"]) assert.ok(h.enumChoices(key).every(v=>!/[门座]/.test(v)));
  h.clearAllFilters();
  function hits(field,rule){
    h.state.columnFilters={[field]:rule};
    return Array.from(h.getFilteredRows(),r=>r.车型名称).sort();
  }
  assert.deepEqual(hits("车体结构",{operator:"contains",value:"承载式"}),["甲","丙"].sort());
  assert.deepEqual(hits("车体结构",{operator:"oneOf",values:["非承载式"]}),["乙"]);
  assert.deepEqual(hits("车身结构",{operator:"oneOf",values:["SUV"]}),["乙","丙","丁"].sort());
  assert.deepEqual(hits("车身结构",{operator:"oneOf",values:["SUV跨界车"]}),["丙"]);
  assert.deepEqual(hits("座位数(个)",{operator:"oneOf",values:["7"]}),["乙"]);
  assert.deepEqual(hits("车体结构",{operator:"oneOf",values:["5门7座SUV","空间框架式"]}),["乙","戊"].sort());
  h.applySnapshot({...h.snapshotFilters(),visibleColumns:["车体结构"],
    columnFilters:{车体结构:{operator:"oneOf",values:["5门7座SUV"]}}});
  assert.ok(h.state.visibleColumns.has("车身结构"));
  assert.deepEqual(Array.from(h.getFilteredRows(),r=>r.车型名称),["乙"]);
});

test("body audit ignores series-only sibling claims and retains competing trim reports",()=>{
  const {hooks:h}=catalogueApp();
  const input={车体结构:"汽车之家:硬顶敞篷车|承载式|懂车帝:硬顶跑车|2门2座硬顶跑车|承载式"};
  h.initializeRows([{...row("汽车之家+懂车帝(车系级)",2026,"甲"),...input},
    {...row("汽车之家+懂车帝",2026,"乙"),...input},
    {...row("仅易车",2026,"丙"),车身结构:"5门7座SUV","座位数(个)":"5",车体结构:"承载式|非承载式"}]);
  const [a,b,c]=h.state.rows;
  assert.equal(a.车身结构,"硬顶敞篷车");assert.equal(a.车体结构,"承载式");
  assert.equal(a["车门数(个)"],undefined);
  const body=h.fieldNotes(b).get("车身结构");
  assert.ok(h.flagged(body));assert.ok(body.presentation.some(line=>line.includes("懂车帝")));
  assert.equal(c["座位数(个)"],"5");
  assert.ok(h.flagged(h.fieldNotes(c).get("座位数(个)")));
  assert.ok(h.flagged(h.fieldNotes(c).get("车体结构")));
});

test("keyless access is a status, not a door position, and never implies a phone key",()=>{
  const {hooks:h}=catalogueApp(), status="无钥匙进入",scope="无钥匙进入范围";
  const sample=(name,v)=>({...row("仅易车",2026,name),...v});
  h.initializeRows([sample("甲",{无钥匙进入:"主驾",无钥匙进入功能:"驾驶位"}),
    sample("乙",{无钥匙进入:"●"}),sample("丙",{无钥匙进入功能:"○ 全车"}),
    sample("丁",{无钥匙进入:"第一排",无钥匙进入范围:"前排"}),sample("戊",{无钥匙启动:"●"})]);
  const [a,b,c,e,f]=h.state.rows;
  assert.equal(a[status],"支持"); assert.equal(a[scope],"主驾驶位");
  assert.equal(b[status],"标配"); assert.equal(b[scope],undefined);
  assert.equal(c[status],"选配");assert.equal(c[scope],"○ 全车");
  assert.equal(e[scope],"前排"); assert.equal(f[status],undefined);
  assert.equal(h.state.columns.includes("无钥匙进入功能"),false);
  assert.ok(!a["蓝牙/数字钥匙"]);
  h.clearAllFilters();
  const hits=(field,term)=>{
    h.state.columnFilters={[field]:{operator:"oneOf",values:[term]}};
    return Array.from(h.getFilteredRows(),r=>r.车型名称).sort();
  };
  assert.deepEqual(hits(scope,"主驾驶位"),["甲","丙","丁"].sort());
  assert.deepEqual(hits(scope,"前排"),["丙","丁"].sort());
  assert.deepEqual(hits(status,"全车"),["丙"]);
  assert.deepEqual(hits(status,"标配"),["乙"]);
  assert.deepEqual(hits(status,"支持"),["甲","乙","丙","丁"].sort());
  h.applySnapshot({...h.snapshotFilters(),visibleColumns:[status],columnFilters:{[status]:{operator:"oneOf",values:["第一排"]}}});
  assert.ok(h.state.visibleColumns.has(scope));
  assert.deepEqual(Array.from(h.getFilteredRows(),r=>r.车型名称).sort(),["丙","丁"].sort());
});

test("keyless conflicts retain each claim; broad or negative disputes cannot pass a stronger filter",()=>{
  const {hooks:h}=catalogueApp(),field="无钥匙进入范围";
  h.initializeRows([{...row("汽车之家+懂车帝",2026,"甲"),无钥匙进入:"懂车帝:全车",无钥匙进入功能:"汽车之家:前排"},
    {...row("汽车之家+懂车帝",2026,"乙"),无钥匙进入:"懂车帝:不支持",无钥匙进入功能:"汽车之家:全车"}]);
  const [a,b]=h.state.rows;
  const lines=h.formatTableCellDisplayText(field,a[field],a);
  assert.match(lines,/全车（懂车帝）/);assert.match(lines,/前排（汽车之家）/);
  assert.ok(h.flagged(h.fieldNotes(a).get(field))); assert.ok(h.flagged(h.fieldNotes(b).get("无钥匙进入")));
  h.clearAllFilters();
  h.state.columnFilters={[field]:{operator:"oneOf",values:["全车"]}};
  assert.equal(h.getFilteredRows().length,0);
  h.state.columnFilters={[field]:{operator:"oneOf",values:["前排"]}};
  assert.deepEqual(Array.from(h.getFilteredRows(),r=>r.车型名称),["甲"]);
});

test("keyless upgrade needs matching trim markers; no transfer to another ID, year or price",()=>{
  const {hooks:h}=catalogueApp(), k="无钥匙进入范围";
  h.state.config.reviewedEvidence.entryScopes=[{series:"测试车系",snapshotDate:"2026-12-15",sha256:"a".repeat(64),
    trims:[["123456","2026款 甲","20万",["●驾驶位","○前排"]]]}];
  const car={...row("仅汽车之家",2026,"甲"),车款ID:"123456",无钥匙进入功能:"驾驶位 / 前排"};
  const check=patch=>{h.initializeRows([{...car,...patch}]);return h.state.rows[0];};
  const r=check({});
  assert.equal(h.formatTableCellDisplayText(k,r[k],r),"● 主驾驶位\n○ 前排");
  assert.equal(r.无钥匙进入,"标配");
  assert.ok(!h.flagged(h.fieldNotes(r).get(k)));
  for (const patch of [{车款ID:"123457"},{年款:"2025"},{官方指导价:"19万"}]) {
    const other=check(patch);
    assert.ok(h.flagged(h.fieldNotes(other).get(k)));
    assert.doesNotMatch(other[k],/○/);
  }
});

test("attribute implications are directional, option aware and distinguish data gaps from processing loss",()=>{
  const rel=require("../scripts/attribute_relations.js");
  const {hooks:h}=catalogueApp();
  const base={...row("仅汽车之家",2026,"甲"),车款ID:"81999"};
  const raw={...base,感应尾门:"●",电动尾门:"●",感应前备箱:"○",电动前备箱:"●",辅助驾驶路段:"●城市路段 / ○高速路段"};
  h.initializeRows([raw]);
  const projected=h.state.rows[0],links=()=>[{source:"汽车之家",id:"81999"}],nav=r=>r.导航辅助驾驶;
  const audit=rel.inspect([projected]);
  const rule=(a,from)=>a.results.find(r=>r.from===from);
  assert.equal(rule(audit,"感应前备厢").consistent,1);
  assert.equal(rule(audit,"感应后备厢").consistent,1);
  assert.equal(rule(audit,"城市领航").tier,1);
  rel.checkPreservation(audit,[raw],[projected],links,h.state.config.columnAliases,nav);
  assert.deepEqual(audit.losses,[]);
  const reversed=rel.inspect([{电动后备厢:"●",电动前备厢:"●",导航辅助驾驶:"● 高速路段"}]);
  for(const key of ["感应前备厢","感应后备厢","城市领航"]) {
    const r=rule(reversed,key);assert.equal(r.missing+r.denied+r.tier+r.consistent,0);
  }
  for(const [from,to] of rel.rules.filter(r=>r[2]==="递进")){
    const pair=(x,y)=>from==="城市领航" ? {导航辅助驾驶:x+"城市路段 / "+y+"高速路段"} : {[from]:x,[to]:y};
    const metric=(x,y)=>rule(rel.inspect([pair(x,y)]),from);
    assert.equal(metric("●","×").denied,1,from);
    assert.equal(metric("○","●").consistent,1,from);
    assert.equal(metric("●","○").tier,1,from);
    assert.equal(metric("●","？").missing,1,from);
  }
  const bad={...projected}; delete bad.电动后备厢;
  const broken=rel.inspect([bad]);
  rel.checkPreservation(broken,[raw],[bad],links,h.state.config.columnAliases,nav);
  assert.ok(broken.losses.some(item=>item[2]==="丢失 电动后备厢"));
});

test("urban and highway scope never inherit the adjacent mark",()=>{
  const {hooks:h}=catalogueApp(),k="导航辅助驾驶";
  const input=(name,extra)=>({...row("仅汽车之家",2026,name),辅助驾驶路段:"●城市路段 / 高速路段",...extra});
  h.initializeRows([input("甲",{}),input("乙",{高速辅助驾驶:"○"}),input("丙",{辅助驾驶路段:"○城市路段 / ●高速路段"}),
    input("丁",{辅助驾驶路段:"●城市路段"}),input("戊",{辅助驾驶路段:"●城市路段 / 不支持高速路段"})]);
  const display=r=>h.formatTableCellDisplayText(k,r[k],r);
  assert.deepEqual(Array.from(h.state.rows,display),["● 城市路段\n？ 高速路段","● 城市路段\n○ 高速路段",
    "○ 城市路段\n● 高速路段","● 城市路段","● 城市路段\n× 高速路段"]);
  h.clearAllFilters();
  h.state.columnFilters={[k]:{operator:"oneOf",values:["高速路段（选配）"]}};
  assert.deepEqual(Array.from(h.getFilteredRows(),r=>r.车型名称),["乙"]);
  h.state.columnFilters={[k]:{operator:"oneOf",values:["高快领航"]}};
  assert.deepEqual(Array.from(h.getFilteredRows(),r=>r.车型名称).sort(),["甲","乙","丙"].sort());
});

test("unlisted navigation trims use explicit scope evidence with independent identity checks",()=>{
  const {hooks:h}=catalogueApp(), k="导航辅助驾驶";
  const trim={name:"纯电 550 A",price:"20",values:{"轴距(mm)":"2800","宽(mm)":"1900"},
    roads:{"城市路段":"○","高速路段":"●"}};
  const doc={id:"mg:future",url:"https://www.saicmg.com/configure.html?vehicle=future",title:"MG 99",
    series:"MG 99",year:"",sha256:"f".repeat(64),checked:Math.floor(Date.now()/1000),trims:[trim]};
  const sku={...row("仅汽车之家",2026,"MG 99 2026款 纯电 550 A"),品牌:"名爵",车系:"MG 99",能源类型:"纯电动",
    "轴距(mm)":"2800","宽(mm)":"1900",辅助驾驶路段:"城市路段 / 高速路段"};
  const display=(patch={},detail={})=>{
    h.state.trimFeeds=[{version:1,documents:[{...doc,...detail}]}];
    h.initializeRows([{...sku,...patch}]);const r=h.state.rows[0];
    return h.formatTableCellDisplayText(k,r[k],r);
  };
  assert.equal(display(),"○ 城市路段\n● 高速路段");
  assert.equal(h.state.rows[0].NOA城市领航,"○");
  assert.equal(h.conditionMatches(h.state.rows[0],h.state.config.conditions.find(c=>c.id==="city_navigation")),true);
  assert.equal(display({辅助驾驶路段:"●城市路段 / ○高速路段"}),"● 城市路段\n○ 高速路段");
  for(const change of [{"宽(mm)":""},{"宽(mm)":"1850"},{能源类型:"增程式"},{官方指导价:"21万"},{车型名称:"B"}]){
    assert.equal(display(change),"？ 城市路段\n？ 高速路段");
  }
  for(const change of [{trims:[trim,trim]},{year:"2025"},{checked:1},{url:"https://example.org"}]){
    assert.match(display({},change),/？ 高速路段/);
  }
  assert.equal(display({品牌:"小鹏汽车",车系:"小鹏X01",车型名称:"小鹏X01 2026款 纯电 550 A"},
    {id:"xp:x01",url:"https://www.xiaopeng.com/x01/configuration.html",title:"小鹏X01",series:"小鹏X01"}),
    "○ 城市路段\n● 高速路段");
});

test("a revised MSRP needs an exact archived version, series, price and provider ID",()=>{
  const {hooks:h}=catalogueApp(),k="导航辅助驾驶";
  const proof={fullName:"测试车系 2026款 甲",archivedPrice:"20万",archiveSha256:"b".repeat(64)};
  h.state.config.reviewedEvidence.roadSections=[{series:"测试车系",sha256:"a".repeat(64),snapshotDate:"2026-12-14",
    seriesId:"8989",confirmedVersions:{"81536":proof},trims:[["81536","2026款 甲","19万","●","○"]]}];
  const sku={...row("仅汽车之家",2026,proof.fullName),车系ID:"8989",车款ID_汽车之家:"81536",车款ID:"81536",辅助驾驶路段:"●城市路段 / 高速路段"};
  const display=patch=>{h.initializeRows([{...sku,...patch}]);const r=h.state.rows[0];return h.formatTableCellDisplayText(k,r[k],r);};
  assert.equal(display({}),"● 城市路段\n○ 高速路段");
  for(const patch of [{车款ID_汽车之家:"81537"},{车系ID:"8988"},{官方指导价:"21万"},{车型名称:"乙"}])assert.match(display(patch),/？ 高速路段/);
  proof.archiveSha256="a".repeat(64);
  assert.match(display({}),/？ 高速路段/);
});

test("road snapshots fill only the unique matching provider version and never overwrite explicit options",()=>{
  const {hooks:h}=catalogueApp(),k="导航辅助驾驶";
  h.state.config.reviewedEvidence.roadSections=[{series:"测试车系",sha256:"a".repeat(64),snapshotDate:"2026-12-14",
    trims:[["81536","2026款 甲","20万","●","○"]]}];
  const sku={...row("仅汽车之家",2026,"甲"),车款ID:"81536",辅助驾驶路段:"●城市路段 / 高速路段"};
  const display=patch=>{h.initializeRows([{...sku,...patch}]);const r=h.state.rows[0];return h.formatTableCellDisplayText(k,r[k],r);};
  assert.equal(display({}),"● 城市路段\n○ 高速路段");
  for(const patch of [{车款ID:"81537"},{官方指导价:"21万"},{年款:"2025"},{车系:"别的车系"}])assert.match(display(patch),/？ 高速路段/);
  assert.match(display({高速辅助驾驶:"●"}),/● 高速路段/);
  h.state.marketFeed={"汽车之家|81536|测试品牌|测试车系|2026":{"辅助驾驶路段":["2026-12-15","aws-raw-20261215T000000Z","●城市路段 / 高速路段"]}};
  assert.match(display({}),/？ 高速路段/);
});

test("short features pair in a grid while long items span both columns; filter values stay intact",()=>{
  const {hooks:h,elements}=catalogueApp(),col="远程控制";
  const values=["车门控制","车窗控制","车况查询/诊断","车辆定位/寻车","车主服务（查找充电桩、加油站、停车场等）","○ 座椅通风"];
  h.initializeRows([{...row("易车",2026,"示例"),[col]:values.join("|")}]);
  h.clearAllFilters();h.state.mode="table";h.state.visibleColumns=new Set(["车型名称",col]);h.renderEverything();
  const grid=descendants(elements.get("tableBody")).find(n=>n.className==="enum-cell-grid");
  assert.ok(grid);
  assert.deepEqual(grid.children.map(n=>n.textContent),values.map(v=>v.startsWith("○")?v:"● "+v));
  assert.ok(grid.children[4].className.includes("enum-cell-wide"));
  assert.ok(grid.children[5].className.includes("equipment-optional"));
  assert.equal(h.state.rows[0][col],values.join("|"));
  assert.ok(h.enumChoices(col).includes("车况查询/诊断"));
});

test("Autohome 79422 replays the independently marked highway status without granting it to another trim",()=>{
  const {hooks:h,elements}=catalogueApp();
  const vehicle={...row("仅汽车之家",2027,"深蓝L06 2027款 670Ultra激光版"),品牌:"深蓝汽车",车系:"深蓝L06",车系ID:"8244",
    车款ID_汽车之家:"79422",车款ID:"79422",官方指导价:"13.99万",辅助驾驶路段:"●城市路段 / 高速路段"};
  function check(delta){
    h.initializeRows([{...vehicle,...delta}]);
    const r=h.state.rows[0];
    return h.formatTableCellDisplayText("导航辅助驾驶",r.导航辅助驾驶,r);
  }
  assert.equal(check({}),"● 城市路段\n● 高速路段");
  assert.equal(check({车款ID:"79400",车款ID_汽车之家:"79400"}),"● 城市路段\n？ 高速路段");
  assert.equal(check({官方指导价:"14.99万"}),"● 城市路段\n？ 高速路段");
  assert.equal(check({辅助驾驶路段:"●城市路段 / ○高速路段"}),"● 城市路段\n○ 高速路段");
  assert.equal(vehicle.辅助驾驶路段,"●城市路段 / 高速路段");
});

test("position and status determine front, side and curtain airbags independently",()=>{
  const {hooks:h}=catalogueApp();
  const inputs=["主驾驶位|副驾驶位|主●&nbsp;/&nbsp;副●","● 主● 副","● 主驾驶位● 副驾驶位","主●&#160;/&#xA0;副●"];
  const car=(raw,i)=>({...row("仅汽车之家",2026,"甲"+i),前排安全气囊:raw,主驾驶安全气囊:"●",副驾驶安全气囊:"●",
    侧安全气囊:"前排|后排|前●/后○",第一排侧气囊:"●",第二排侧气囊:"○",侧安全气帘:"前●/后●",
    膝部气囊:"主驾膝部气囊 / 副驾膝部气囊|主驾驶位|副驾驶位",副驾驶座垫式气囊:"●",中央安全气囊:"●","座位数(个)":"5"});
  h.initializeRows(inputs.map(car));h.clearAllFilters();
  for(const r of h.state.rows){
    const display=k=>h.formatTableCellDisplayText(k,r[k],r);
    assert.equal(display("前排安全气囊"),"● 主驾驶位\n● 副驾驶位");
    assert.equal(display("侧安全气囊"),"● 前排\n○ 后排");
    assert.equal(display("侧安全气帘"),"● 前排\n● 后排");
    assert.equal(display("膝部气囊"),"● 主驾驶位\n● 副驾驶位");
  }
  for(const key of ["第一排侧气囊","第二排侧气囊","主驾驶安全气囊","副驾驶安全气囊"])assert.ok(!h.state.columns.includes(key));
  for(const key of ["侧安全气帘","中央安全气囊","副驾驶座垫式气囊"])assert.ok(h.state.columns.includes(key),key);
  h.state.columnFilters={侧安全气囊:{operator:"oneOf",values:["第二排（选配）"]}};
  assert.equal(h.getFilteredRows().length,inputs.length);
  h.initializeRows([{...row("仅易车",2026,"乙"),前排安全气囊:"主●/副-",侧安全气囊:"前排",第二排侧气囊:"○","座位数(个)":"7"}]);
  assert.equal(h.state.rows[0].前排安全气囊,"● 主驾驶位");
  assert.equal(h.state.rows[0].侧安全气囊,"前排|○ 第二排");
  assert.ok(!h.enumChoices("侧安全气囊").some(s=>s.includes("第三排")));
});

test("warning members are selectable without conflating automatic braking or inventing availability",()=>{
  const {hooks:h}=catalogueApp();
  const car={...row("仅汽车之家",2026,"示例"),主动安全预警系统:"前方碰撞预警|DOW开门预警|前方交通穿行制动",
    前方碰撞预警:"●",倒车车侧预警系统:"○",开门碰撞预警:"●",DOW开门预警:"●",车道偏离预警系统:"●",前方交通穿行制动:"●"};
  h.initializeRows([car]);h.clearAllFilters();
  const k="主动安全预警系统",r=h.state.rows[0];
  assert.equal(r[k].split("DOW开门预警").length,2);
  assert.ok(!r[k].includes("制动"));
  assert.ok(h.state.columns.includes("前方交通穿行制动"));
  assert.ok(!h.state.columns.includes("车道偏离预警系统"));
  assert.ok(h.enumChoices(k).includes("倒车车侧预警"));
  h.state.columnFilters={[k]:{operator:"oneOf",values:["倒车车侧预警"]}};
  assert.equal(h.getFilteredRows().length,1);
  h.initializeRows([{...car,DOW开门预警:"○"}]);
  assert.equal(h.fieldNotes(h.state.rows[0]).get(k).status,"差异待核");
  assert.equal(car.主动安全预警系统,"前方碰撞预警|DOW开门预警|前方交通穿行制动");
});

test("a unique manufacturer sensor total wins after unit aliases and also drives numeric filtering",()=>{
  const {hooks:h}=catalogueApp(), k="毫米波雷达数量(个)";
  const spec={...row("仅汽车之家",2026,"2026款 纯电版 600km Max版"),品牌:"马自达",车系:"马自达EZ-60",
    能源类型:"纯电动",官方指导价:"16.09万","长(mm)":"4850","轴距(mm)":"2902",
    毫米波雷达数量:"懂车帝:3|汽车之家:4",摄像头数量:"懂车帝:6|汽车之家:7"};
  const values={"长(mm)":"4850","轴距(mm)":"2902",毫米波雷达数量:"5",车外摄像头数量:"6"};
  function load(patch={},rowPatch={}) {
    const doc={id:"mazda:ez-60",url:"https://www.changan-mazda.com.cn/compare/?name=MAZDA+EZ-60",
      title:"MAZDA EZ-60",series:"马自达EZ-60",checked:Math.floor(Date.now()/1000),sha256:"c".repeat(64),
      trims:[{price:"16.09",name:"纯电600Max",fuel:"纯电",values:{...values,...patch}}]};
    h.state.trimFeeds=[{version:1,documents:[doc]}];
    h.initializeRows([{...spec,...rowPatch}]);
    return h.state.rows[0];
  }
  const r=load(), n=h.fieldNotes(r).get(k);
  assert.equal(r[k],"5");
  assert.equal(h.formatTableCellDisplayText(k,r[k],r),"5");
  assert.equal(n.official.value,"5");
  assert.equal(n.facts.length,2);
  assert.ok(!h.flagged(n));
  assert.ok(h.flagged(h.fieldNotes(r).get("摄像头数量")),"exterior is not a total");
  h.clearAllFilters();
  for (const value of ["3","4","5"]) {
    h.state.columnFilters={[k]:{operator:"range",min:value,max:value}};
    assert.equal(h.getFilteredRows().length,value==="5"?1:0);
  }
  for (const raw of ["○5","5|3","3.5","5万元","5+2","500"]) {
    assert.ok(h.flagged(h.fieldNotes(load({毫米波雷达数量:raw})).get(k)),raw);
  }
  assert.ok(h.flagged(h.fieldNotes(load({[k]:"4"})).get(k)));
  assert.ok(h.flagged(h.fieldNotes(load({},{"轴距(mm)":"2970"})).get(k)));
  assert.ok(!h.fieldNotes(load({}, {毫米波雷达数量:"3"})).get(k)?.resolution);
  const graded={毫米波雷达数量:"● 3个|○ 5个"};
  const disputed=h.fieldNotes(load({},graded)).get(k);
  assert.ok(h.flagged(disputed));
  assert.equal(disputed.official.value,"5");
  assert.ok(!disputed.namedOptions);
  assert.ok(!h.flagged(h.fieldNotes(load({毫米波雷达数量:"3"},graded)).get(k)));
});

test("a qualified energy or product description keeps the exact source details and filter aliases",()=>{
  const {hooks:h}=catalogueApp();
  function pair(key,a,b,extra={}) {
    const model={...row("懂车帝+汽车之家",2026,"同款"),[key]:"懂车帝:"+a+"|汽车之家:"+b,...extra};
    h.initializeRows([model]);
    const r=h.state.rows[0];
    assert.equal(model[key],"懂车帝:"+a+"|汽车之家:"+b);
    return [r,h.fieldNotes(r).get(key)];
  }
  for(const [key,short,detail,expected=detail] of [
    ["能源类型","48V轻混系统","汽油+48V轻混系统"],
    ["能源类型","48V轻混","柴油+48V轻混系统"],
    ["车载智能系统","α-OS车载智能系统","α-OS"],
    ["车载智能系统","华为HiCar车载系统","HUAWEI HiCar"],
    ["车载智能系统","D-LIFE","D-Life 6.0"],
    ["辅助驾驶系统","Co-Pilot360","Co-pilot360 2.1"],
    ["辅助驾驶系统","HUAWEI ADS","华为乾崑智驾ADS 5 Pro"],
    ["辅助驾驶系统","DiPilot 300","天神之眼B(DiPilot 300)"],
    ["辅助驾驶系统","HUAWEI ADS / 华为乾崑智驾","HUAWEI ADS"],
    ["辅助驾驶芯片","NVIDIA DRIVE Orin N","英伟达 Orin-N","英伟达 Drive Orin-N"],
    ["辅助驾驶芯片","英伟达 Drive Thor-U","1颗 英伟达 Drive Thor-U"]
  ]) {
    for(const [a,b] of [[short,detail],[detail,short]]) {
      const [r,n]=pair(key,a,b);
      assert.equal(r[key],expected,short);
      assert.ok(!h.flagged(n));
      assert.equal(n.facts.length,2);
      assert.deepEqual(Array.from(n.facts,f=>f.source).sort(),["懂车帝","汽车之家"].sort());
      h.clearAllFilters();
      for(const alias of [short,detail,expected]) {
        h.state.columnFilters={[key]:{operator:"oneOf",values:[alias]}};
        assert.equal(h.getFilteredRows().length,1,alias);
      }
    }
  }
  const alone={...row("懂车帝",2026,"轻混"),能源类型:"48V轻混系统"};
  h.initializeRows([alone]);
  assert.equal(h.state.rows[0].能源类型,"48V轻混系统");
});

test("versions and quantities remain distinct when a generic term would bridge incompatible readings",()=>{
  const {hooks:h}=catalogueApp();
  for(const [key,raw,extra={}] of [
    ["能源类型","汽油|汽油+48V轻混系统"],
    ["能源类型","48V轻混系统|汽油+48V轻混系统|柴油+48V轻混系统"],
    ["能源类型","48V轻混系统|汽油+48V轻混系统",{燃料形式:"柴油"}],
    ["能源类型","48V轻混系统|纯电动"],
    ["车载智能系统","D-Life 5.0|D-Life 6.0"],
    ["车载智能系统","SYNC|SYNC+"],
    ["辅助驾驶系统","Co-Pilot360|Co-Pilot360 2.1|Co-Pilot360 2.2"],
    ["辅助驾驶系统","HUAWEI ADS|华为乾崑智驾ADS 5 Pro|华为乾崑智驾ADS 5高阶版"],
    ["辅助驾驶系统","DiPilot 300|天神之眼C(DiPilot 100)"],
    ["辅助驾驶芯片","NVIDIA DRIVE Orin N|英伟达 Orin-X"],
    ["辅助驾驶芯片","NVIDIA DRIVE AGX Thor|英伟达 Drive Thor-U"],
    ["辅助驾驶芯片","NVIDIA DRIVE Orin X*4|1颗 英伟达 Drive Orin-X"],
    ["辅助驾驶芯片","● NVIDIA DRIVE Orin N|○ 英伟达 Orin-N"],
    ["车载智能芯片","高通骁龙8295|高通骁龙8295P"]
  ]) {
    h.initializeRows([{...row("仅懂车帝",2026,"甲"),...extra,[key]:raw}]);
    const r=h.state.rows[0],n=h.fieldNotes(r).get(key);
    assert.ok(!n?.resolution,raw);
    assert.ok(String(r[key]).includes("|") || h.flagged(n),raw);
  }
});

test("equivalent enum readings respect brands, axles, option grades and distinct versions",()=>{
  const {hooks:h}=catalogueApp();
  function compare(brand,key,left,right) {
    const rowData={...row("懂车帝+汽车之家",2026,"两源"),品牌:brand,[key]:"懂车帝:"+left+"|汽车之家:"+right};
    h.initializeRows([rowData]);
    const r=h.state.rows[0];
    return [r[key],h.fieldNotes(r).get(key)];
  }
  for (const [brand,key,a,b,expected] of [
    ["乐道","辅助驾驶系统","OSD","ONVO Smart Driving","ONVO Smart Driving"],
    ["奇瑞","车载智能系统","Lion","雄狮智云","Lion 雄狮智云"],
    ["甲","电机类型","前交流/异步 后永磁/同步","前感应/异步 后永磁/同步","前交流异步 后永磁同步"],
    ["甲","电池类型","磷酸铁锂+三元锂","三元锂电池+磷酸铁锂电池","三元锂电池+磷酸铁锂电池"],
    ["甲","变速箱类型","手动变速箱(MT)","5挡手动","5挡手动变速箱(MT)"]
  ]) {
    const [value,note]=compare(brand,key,a,b);
    assert.equal(value,expected);assert.ok(!h.flagged(note));
    assert.equal(note.facts.length,2);
  }
  for (const [key,a,b] of [
    ["车载智能系统","Lion","雄狮智云"],["辅助驾驶系统","DiPilot 100","DiPilot 300"],
    ["车载智能芯片","高通骁龙8295","高通骁龙8295P"],["电池类型","三元锂电池","磷酸铁锂电池"],
    ["电机类型","前交流/异步 后永磁/同步","前永磁/同步 后交流/异步"],
    ["变速箱类型","5挡手动","6挡手动"]
  ]) {
    const [,note]=compare("其他品牌",key,a,b);
    assert.ok(h.flagged(note),key+" "+a+" "+b);
  }
  const [,optional]=compare("乐道","辅助驾驶系统","OSD","○ ONVO Smart Driving");
  assert.ok(!optional?.resolution);
});

test("canonical sensor columns retain the provider before deciding if a discrepancy needs review",()=>{
  const {hooks:h}=catalogueApp();
  h.initializeRows([{...row("仅懂车帝",2026,"甲"),超声波雷达数量:"12|8"}]);
  const n=h.fieldNotes(h.state.rows[0]).get("超声波雷达数量(个)");
  assert.ok(h.flagged(n));
  assert.deepEqual(Array.from(n.facts,f=>f.source),["懂车帝","懂车帝"]);
  assert.equal(n.official,undefined);
});

test("optional echoes require the same provider field and never drop unrelated enum members",()=>{
  const {hooks:h}=catalogueApp(),id="186205",source="易车|186205|测试品牌|测试车系|2025";
  const tag="aws-raw-20261207T135636Z";
  for (const [field,standard,extra] of [["座椅材质","仿皮","真皮"],["内后视镜功能","自动防眩目","流媒体后视镜"]]) {
    const unit={...row("仅易车",2025,"样本"),车款ID:id,易车车型ID:id,
      易车车型链接:"https://car.yiche.com/testmodel/m186205/peizhi/",[field]:standard+"|○ "+extra+"|"+extra};
    h.state.marketFeed={[source]:{equipment:{[field]:[tag,[standard],[extra]]}}};
    h.initializeRows([unit]);
    const r=h.state.rows[0],n=h.fieldNotes(r).get(field);
    assert.equal(n.resolution.kind,"gradeEcho");
    assert.equal(r[field],standard+"|○ "+extra);
    assert.equal(h.formatTableCellDisplayText(field,r[field],r),"● "+standard+"\n○ "+extra);
    assert.equal(unit[field],standard+"|○ "+extra+"|"+extra);
    h.state.marketFeed={["汽车之家|186205|测试品牌|测试车系|2025"]:{equipment:{[field]:[tag,[standard],[extra]]}}};
    h.initializeRows([unit]);
    assert.notEqual(h.fieldNotes(h.state.rows[0]).get(field)?.resolution?.kind,"gradeEcho");
  }
});

test("a confirmed optional parent echo remains optional for every count scope, never by spelling alone",()=>{
  const {hooks:h}=catalogueApp();
  const batch="aws-raw-20261207T135636Z", id="184754", key="易车|184754|测试品牌|测试车系|2026";
  for (const field of ["摄像头数量","车内摄像头数量","车外摄像头数量","激光雷达数量","超声波雷达数量","毫米波雷达数量"]) {
    const k=field==="摄像头数量" ? field : field+"(个)";
    const data={...row("仅易车",2026,"甲"),车款ID:id,易车车型ID:id,
      易车车型链接:"https://car.yiche.com/testmodel/m184754/peizhi/",[field]:"○ 2个|2个"};
    h.state.marketFeed={[key]:{equipment:{[field]:[batch,[],["2个"]]}}};
    h.initializeRows([data]);
    const r=h.state.rows[0],n=h.fieldNotes(r).get(k);
    assert.ok(!h.flagged(n),field);
    assert.equal(h.formatTableCellDisplayText(k,r[k],r),"○ 2",field);
    assert.equal(n.resolution.kind,"gradeEcho");
    assert.equal(data[field],"○ 2个|2个");
    h.state.marketFeed={};
    h.initializeRows([data]);assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get(k)));
    h.state.marketFeed={[key]:{equipment:{[field]:[batch,["2个"],["2个"]]}}};
    h.initializeRows([data]);assert.notEqual(h.fieldNotes(h.state.rows[0]).get(k)?.resolution?.kind,"gradeEcho");
  }
});

test("a single numeric base sharing an original field with optional counts survives unit projection",()=>{
  const {hooks:h}=catalogueApp();
  for (const f of ["摄像头数量","车内摄像头数量","超声波雷达数量","毫米波雷达数量"]) {
    const k=f==="摄像头数量" ? f : f+"(个)";
    for (const value of ["8|○ 4个","○ 4个|8","8.00个|○ 4个"]) {
      h.initializeRows([{...row("仅易车",2025,"甲"),[f]:value}]);
      const r=h.state.rows[0];
      assert.equal(h.formatTableCellDisplayText(k,r[k],r),"● 8\n○ 4",k+value);
      assert.ok(!h.flagged(h.fieldNotes(r).get(k)));
    }
    h.initializeRows([{...row("仅易车",2025,"乙"),[f]:"8|6|○ 4个"}]);
    assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get(k)),f);
  }
});

test("annual readings respect native ID ownership, missing grades, year and powertrain",()=>{
  const {hooks:h}=catalogueApp(),tag="aws-raw-20261213T100000Z";
  const key="懂车帝|33119|测试品牌|测试车系|2025";
  const base={...row("仅懂车帝",2025,"660 四驱版"),懂车帝车型ID:"33119",驱动方式:"双电机四驱",摄像头数量:"2|6"};
  const trim={id:"78105",name:"2025款 660 四驱版",price:"20万",counts:{摄像头数量:["6"]}};
  const table={brand:base.品牌,series:base.车系,seriesId:"1234",year:"2025",checked:Math.floor(Date.now()/1000),
    sha256:"c".repeat(64),trims:[trim]};
  h.state.config.reviewedEvidence.historicalTrimTables=[table];
  const proof=[tag,base.车型名称,"20万",{摄像头数量:["2","6"]}];
  h.state.equipmentSnapshot={trimReadings:{manifests:{[tag]:"d".repeat(64)},unselected:{[key]:proof}}};
  for (const patch of [{驱动方式:"后轮驱动"},{车型名称:"660 四驱性能版"},{年款:"2026"},{官方指导价:"21万"},
    {数据来源:"汽车之家+懂车帝",车款ID_汽车之家:"78106"}]) {
    h.initializeRows([{...base,...patch}]);
    assert.notEqual(h.state.rows[0].摄像头数量,"6");
  }
  h.initializeRows([base,{...row("仅汽车之家",2025,"另一车款"),车款ID:"78105",官方指导价:"30万"}]);
  assert.notEqual(h.state.rows.find(r=>r.车型名称.includes("660")).摄像头数量,"6");
  h.initializeRows([base]);
  assert.equal(h.state.rows[0].摄像头数量,"6");
  h.state.config.reviewedEvidence.historicalTrimTables=[{...table,trims:[{...trim,counts:{摄像头数量:["6","6"]}}]}];
  h.initializeRows([base]);
  assert.notEqual(h.state.rows[0].摄像头数量,"6");
});

test("dated source counts can corroborate another provider's list but cannot pool tags or link an ambiguous title",()=>{
  const {hooks:h}=catalogueApp();
  const field="摄像头数量",dcd="懂车帝|44111|测试品牌|测试车系|2025",
    ah="汽车之家|66442|测试品牌|测试车系|2025",tag="aws-raw-20261213T103000Z";
  const item={...row("仅懂车帝",2025,"Sport+"),懂车帝车型ID:"44111",[field]:"1|5"};
  const record={trimIdentity:[tag,"1234","2025款 Sport+","20万","e".repeat(64)],
    trimReadings:{[field]:[tag,"5",[]]}};
  const show=(patch={},duplicate=false)=>{
    h.state.marketFeed={[dcd]:{unselected:[tag,"Sport+","20万",{[field]:["1","5"]}]},[ah]:{...record,...patch}};
    if (duplicate) { h.state.marketFeed[ah.replace("66442","66443")]=record; }
    h.initializeRows([item]);return h.state.rows[0];
  };
  const r=show();
  assert.equal(r[field],"5");
  assert.equal(r.车款ID_汽车之家,"66442");
  assert.equal(h.fieldNotes(r).get(field).resolution.tag,tag);
  assert.equal(item[field],"1|5");
  for(const [idx,bad] of [[0,"aws-raw-20261214T050000Z"],[1,"bad"],[2,"2025款 Sport"],[3,"21万"],[4,"bad"]]){
    const identity=record.trimIdentity.slice();identity[idx]=bad;
    assert.equal(show({trimIdentity:identity}).车款ID_汽车之家,undefined);
  }
  assert.equal(show({},true).车款ID_汽车之家,undefined);
  assert.equal(show({trimReadings:{[field]:[tag,"5",["5"]]}}).车款ID_汽车之家,undefined);
});

test("unit-qualified alternatives require the original native proof, the full group and an independent precise reading",()=>{
  const {hooks:h}=catalogueApp(),field="超声波雷达数量",k=field+"(个)",tag="aws-raw-20261218T000706Z";
  const dcd={...row("仅懂车帝",2026,"550 Max"),懂车帝车型ID:"61101",[field]:"待查",[k]:"12|3"};
  const key="懂车帝|61101|测试品牌|测试车系|2026";
  h.state.marketFeed={[key]:{unselected:[tag,dcd.车型名称,"20万",{[field]:["3","12"]}]}};
  const trim={id:"86112",name:"2026款 550 Max",price:"20万",counts:{[field]:["3"]}};
  const table={brand:"测试品牌",series:"测试车系",year:"2026",seriesId:"3333",sha256:"a".repeat(64),
    checked:Math.floor(Date.now()/1000),trims:[trim]};
  const project=(patch={})=>{ h.initializeRows([{...dcd,...patch}]);return h.state.rows[0]; };
  assert.ok(h.flagged(h.fieldNotes(project()).get(k)));
  h.state.config.reviewedEvidence.historicalTrimTables=[table];
  assert.equal(project()[k],"3");
  for(const patch of [{[k]:"12|8"},{[k]:"○ 3个|12个"},{[k]:"12|8|3"},{[field]:"12个"},{懂车帝车型ID:"61102"}]){
    assert.ok(!h.fieldNotes(project(patch)).get(k)?.resolution,JSON.stringify(patch));
  }
  h.state.config.reviewedEvidence.historicalTrimTables=[{...table,trims:[{...trim,counts:{[field]:["6"]}}]}];
  const conflict=project(), n=h.fieldNotes(conflict).get(k);
  assert.ok(h.flagged(n));
  assert.ok(n.presentation.some(v=>v.includes("汽车之家") && v.includes("6")));
  assert.notEqual(conflict[k],"6");
});

test("historical alias matching needs dimension agreement and keeps version, drive and fuel boundaries",()=>{
  const {hooks:h}=catalogueApp(),field="摄像头数量", tag="aws-raw-20261216T010000Z";
  const key="懂车帝|66331|测试品牌|测试车系|2025";
  const item={...row("仅懂车帝",2025,"1.5T 纪念版"),懂车帝车型ID:"66331",能源类型:"汽油",驱动方式:"前置前驱",
    "长(mm)":"4780","轴距(mm)":"2780",[field]:"2|6"};
  h.state.marketFeed={[key]:{unselected:[tag,item.车型名称,"20万",{[field]:["2","6"]}]}};
  const anchors={"长(mm)":"4780","轴距(mm)":"2780",能源类型:"汽油"};
  const t={id:"81001",name:"2025款 1.5T 两驱纪念版",price:"20万",counts:{[field]:["2"]},anchors};
  const group={brand:item.品牌,series:item.车系,seriesId:"6543",year:"2025",checked:Math.floor(Date.now()/1000),sha256:"e".repeat(64)};
  function project(delta={},variants=[t]) {
    h.state.config.reviewedEvidence.historicalTrimTables=[{...group,trims:variants}];
    h.initializeRows([{...item,...delta}]);return h.state.rows[0];
  }
  assert.equal(project()[field],"2");
  for(const patch of [{"轴距(mm)":"2800"},{"长(mm)":"-"}, {驱动方式:"四驱"},{能源类型:"油电混合"}]){
    assert.equal(project(patch).车款ID_汽车之家,undefined);
  }
  assert.equal(project({},[{...t,name:t.name+"+"}]).车款ID_汽车之家,undefined);
  assert.equal(project({},[t,{...t,id:"81002"}]).车款ID_汽车之家,undefined);
});

test("display and audit compare quantities by declared unit and position without stripping distinct scopes",()=>{
  const {hooks:h}=catalogueApp();
  const phone="手机无线充电功率",usb="USB/Type-C最大充电功率",vtol="VTOL最大对外放电功率";
  function load(fields) {
    h.initializeRows([{...row("懂车帝+汽车之家",2026,"测试款"),...fields}]);
    return h.state.rows[0];
  }
  for (const [k,value,expect] of [
    [phone,"50.0W|前排50瓦","前排50W"],[phone,"前排50W/后排50W|50","前排50W|后排50W"],
    [phone,"50W|●|前排50W","前排50W"],[phone,"50|50.0W|●","50W"],
    [usb,"45W|前排45W","前排45W"],[usb,"前排60W|后排15W|60W","前排60W|后排15W"],
    [vtol,"3.300kW|3.3","3.3kW"],[vtol,"6|6.0千瓦","6kW"]
  ]) {
    const car=load({[k]:value}), n=h.fieldNotes(car).get(k);
    assert.equal(car[k],expect,k+value);
    assert.equal(n.resolution.kind,"measurement");
    assert.ok(!h.flagged(n));
    assert.ok(n.facts.length>1);
    assert.equal(h.formatTableCellDisplayText(k,car[k],car),expect.split("|").join("\n"));
  }
  const car=load({[phone]:"易车:前排50W|汽车之家:50"});
  h.clearAllFilters();
  for(const w of [50,60]) {
    h.state.columnFilters={[phone]:{operator:"range",min:String(w),max:String(w)}};
    assert.equal(h.getFilteredRows().includes(car),w===50);
  }
  const unit=load({[usb]:"60W|前排60W|后排27W"});
  h.clearAllFilters();h.state.columnFilters={[usb]:{operator:"oneOf",values:["60W"]}};
  assert.ok(h.getFilteredRows().includes(unit));
  for (const [k,value] of [
    [phone,"50W|前排40W"],[phone,"前排50W|前排15W"],[phone,"前排50W|○ 前排50W"],
    [phone,"50W|后排50元"],[phone,"●|前排15W"],[usb,"后排65W|前排45W|45W"],
    [vtol,"3.3kW|3.5"],[vtol,"6.6kW|6.6W"],[vtol,"6.6kW|6.6kWh"]
  ]) {
    const n=h.fieldNotes(load({[k]:value})).get(k);
    assert.notEqual(n?.resolution?.kind,"measurement",value);
  }
});

test("camera pixel scales can come from the raw header but never from a neighbouring sensor",()=>{
  const {hooks:h}=catalogueApp();
  for (const k of ["环视摄像头像素","前方感知摄像头像素","环境感知摄像头像素"]) {
    const source={...row("仅易车",2026,"示例"),[k+"[万]"]:"300.00",[k]:"300万"};
    h.initializeRows([source]);
    let car=h.state.rows[0],n=h.fieldNotes(car).get(k);
    assert.equal(car[k],"300万");
    assert.equal(n.resolution.kind,"measurement");
    assert.ok(!h.flagged(n));
    assert.equal(source[k+"[万]"],"300.00");
    for(const changed of [{[k]:"300|300万"},{[k]:"800万",[k+"[万]"]:"300"},
      {[k]:"300万",[k+"[万]"]:"○ 300"},{[k]:"300万",[k+"[万]"]:"300元"}]) {
      h.initializeRows([{...row("仅易车",2026,"示例"),...changed}]);
      assert.notEqual(h.fieldNotes(h.state.rows[0]).get(k)?.resolution?.kind,"measurement");
    }
  }
});

test("native year evidence matches the entire trim at equal decimal prices and keeps source links scoped",()=>{
  const {hooks:h}=catalogueApp(December2026);
  const tag="aws-raw-20261210T060000Z";
  const key="懂车帝|12121|测试品牌|测试车系|2024";
  const table={brand:"测试品牌",series:"测试车系",seriesId:"1234",year:"2024",
    checked:Math.floor(December2026.now()/1000),sha256:"c".repeat(64)};
  const trim={id:"12345",name:"2024款 Turbo GT",price:"199.80万",counts:{摄像头数量:["5"],扬声器数量:["8","14"]}};
  const sibling={...trim,id:"12346",name:"2024款 Turbo GT Package",counts:{摄像头数量:["2"]}};
  const rules=h.state.config.reviewedEvidence;
  const proof=[tag,"Turbo GT","199.8万",{摄像头数量:["2","5"],毫米波雷达数量:["1","3"]}];
  rules.historicalUnselected=[{key,sha256:"d".repeat(64),record:proof}];
  const base={...row("仅懂车帝",2024,"Turbo GT"),懂车帝车型ID:"12121",官方指导价:"199.8万|199.80万",
    摄像头数量:"待查|5|2",毫米波雷达数量:"待查|3|1",扬声器数量:"14|8"};
  const project=(patch={},trims=[sibling,trim])=>{
    rules.historicalTrimTables=[{...table,trims}];
    h.initializeRows([{...base,...patch}]);
    return h.state.rows[0];
  };
  for (const order of [[sibling,trim],[trim,sibling]]) {
    const r=project({},order), note=h.fieldNotes(r).get("摄像头数量");
    assert.equal(r.摄像头数量,"5");
    assert.equal(note.resolution.kind,"historical");
    assert.equal(note.resolution.sourceId,"12345");
    assert.equal(note.resolution.unselected.raw,"待查|5|2");
    assert.equal(r["毫米波雷达数量(个)"],undefined);
    assert.equal(h.formatTableCellDisplayText("扬声器数量",r.扬声器数量,r),"● 8\n○ 14");
    assert.equal(r.交叉核验,"双源核验");
    const detail=h.skuDetails(r,r.车型名称);detail.open=true;detail.dispatch("toggle");
    const urls=descendants(detail).filter(x=>x.tagName==="A").map(x=>x.href);
    assert.ok(urls.includes("https://car.autohome.com.cn/config/spec/12345.html"));
    assert.ok(!urls.some(u=>u.includes("12346")));
  }
  for (const price of ["199.8万|199.81万","199.8万起","199.8万|","199.8万|待查"]) {
    const r=project({官方指导价:price});
    assert.notEqual(r.摄像头数量,"5",price);
  }
  assert.equal(base.摄像头数量,"待查|5|2");
  assert.equal(project({},[trim,{...trim,id:"12347"}]).车款ID_汽车之家,undefined);
  assert.equal(project({年款:"2025"}).车款ID_汽车之家,undefined);
  assert.equal(project({品牌:"其他"}).车款ID_汽车之家,undefined);
  assert.equal(project({车型名称:"Turbo GT Plus"}).车款ID_汽车之家,undefined);
});

test("corroborating an unmarked choice group needs a second source and cannot erase a conflicting single reading",()=>{
  const {hooks:h}=catalogueApp(), k="超声波雷达数量(个)";
  const key="懂车帝|32101|测试品牌|测试车系|2025",tag="aws-raw-20261213T100000Z";
  const base={...row("仅懂车帝",2025,"智能电混双擎 2.5L E-CVT两驱旗舰版"),懂车帝车型ID:"32101",
    能源类型:"油电混合",驱动方式:"前置前驱",超声波雷达数量:"8|4"};
  const trim={id:"71112",name:"2025款 2.5L HEV两驱旗舰版",price:"20.00万",counts:{超声波雷达数量:["8"]}};
  const table={brand:base.品牌,series:base.车系,seriesId:"3333",year:"2025",checked:Math.floor(Date.now()/1000),
    sha256:"a".repeat(64),trims:[trim]};
  h.state.config.reviewedEvidence.historicalTrimTables=[table];
  const proof=[tag,base.车型名称,"20万",{超声波雷达数量:["4","8"]}];
  h.state.equipmentSnapshot={trimReadings:{manifests:{[tag]:"b".repeat(64)},unselected:{[key]:proof}}};
  const show=change=>{h.initializeRows([{...base,...change}]);return h.state.rows[0];};
  assert.equal(show({})[k],"8");
  for (const patch of [{能源类型:"汽油"},{驱动方式:"四驱"},{车型名称:"智能电混双擎 2.0L E-CVT两驱旗舰版"},
    {超声波雷达数量:"8|4|12"},{超声波雷达数量:"8|○ 4个"},{懂车帝车型ID:"32102"}]) {
    assert.notEqual(show(patch)[k],"8",JSON.stringify(patch));
  }
  const different=show({超声波雷达数量:"4个"});
  assert.equal(different[k],"4");
  assert.ok(h.flagged(h.fieldNotes(different).get(k)));
  assert.ok(h.fieldNotes(different).get(k).presentation.some(v=>v.includes("汽车之家") && v.includes("8")));
  h.state.equipmentSnapshot={};assert.notEqual(show({})[k],"8");
});

test("quarantine an exact unselected DCD expansion but never an observed grade or a peer",()=>{
  const {hooks:h}=catalogueApp(),k="摄像头数量",tag="aws-raw-20261208T090000Z";
  const key="懂车帝|88442|测试品牌|测试车系|2026";
  const base={...row("仅懂车帝",2026,"示例版"),懂车帝车型ID:"88442",[k]:"待查|7|5"};
  const record=[tag,"示例版","20万",{[k]:["5","7"]}];
  const archive={manifests:{[tag]:"c".repeat(64)},records:{},unselected:{[key]:record}};
  h.state.equipmentSnapshot={trimReadings:archive};
  h.initializeRows([base]);
  const r=h.state.rows[0];
  assert.equal(r[k],undefined);
  assert.equal(base[k],"待查|7|5");
  h.clearAllFilters();
  h.state.columnFilters={[k]:{operator:"range",min:"5",max:"7"}};
  assert.equal(h.getFilteredRows().length,0);
  for(const diff of [{车型名称:"另一款"},{官方指导价:"21万"},{年款:"2025"},{懂车帝车型ID:"88443"},
    {数据来源:"懂车帝+汽车之家"},{[k]:"待查|7|6"},{[k]:"5|7"},{[k]:"待查|5|○ 7"},{[k]:"待查|5|7|9"}]){
    h.initializeRows([{...base,...diff}]);
    assert.ok(h.state.rows[0][k],JSON.stringify(diff));
  }
  h.state.equipmentSnapshot={trimReadings:{...archive,manifests:{}}};
  h.initializeRows([base]);assert.ok(h.state.rows[0][k]);
  h.state.equipmentSnapshot={};h.state.marketFeed={[key]:{unselected:record}};
  h.initializeRows([base]);assert.equal(h.state.rows[0][k],undefined);
  h.state.marketFeed[key].trimReadings={摄像头数量:["aws-raw-20261209T050000Z","7",[]]};
  h.initializeRows([base]);
  assert.equal(h.state.rows[0][k],"7");
  delete h.state.marketFeed[key].trimReadings;
  h.initializeRows([{...base,跨源归并ID:"joined"},{
    ...row("仅汽车之家",2026,"示例版"),车款ID:"55123",跨源归并ID:"joined",[k]:"5个"}]);
  assert.equal(h.state.rows.length,1);
  assert.deepEqual(Array.from(h.numericObservations(k,h.state.rows[0][k])),[5]);
});

test("a recovered Autohome pair retains only a unique compatible Dongchedi sibling",()=>{
  const {hooks:h}=catalogueApp();
  const label="测试车系 2026款 650 标准版";
  const base={...row("汽车之家+懂车帝",2026,label),车款ID:"75709",懂车帝车型ID:"253833",
    能源类型:"纯电动","纯电续航(km)":"650","电动机总功率(kW)":"165","电池容量(kWh)":"68.1"};
  const source={...row("仅汽车之家",2026,label),车款ID:"75709",车款ID_汽车之家:"75709",
    能源类型:"纯电动","纯电续航(km)":"CLTC:650","电动机总功率(kW)":"165","电池能量(kWh)":"68.1"};
  const peer={...row("仅懂车帝",2026,"650 标准版"),懂车帝车型ID:"253833",能源类型:"纯电动",
    "电动机总功率(kW)":"165","电池容量(kWh)":"68.1"};
  for(const inputs of [[base,source,peer],[peer,base,source],[source,peer,base]]){
    h.initializeRows(inputs);
    assert.equal(h.state.rows.length,1);
  }
  for(const delta of [{"电池容量(kWh)":"70.1"},{官方指导价:"21万"},{"电动机总功率(kW)":"190"},
    {车型名称:"650 运动版"},{懂车帝车型ID:"253834"},{能源类型:"增程式"}]){
    h.initializeRows([base,source,{...peer,...delta}]);
    assert.equal(h.state.rows.length,2,JSON.stringify(delta));
  }
  // The bridge contains both capacities. It cannot reconcile two incompatible endpoints.
  h.initializeRows([{...base,"电池能量(kWh)":"70.1"},{...source,"电池能量(kWh)":"70.1"},peer]);
  assert.equal(h.state.rows.length,2);
  assert.equal(base.车款ID_汽车之家,undefined);
});

test("separate a verified sensor option package from an unselected series list while keeping every raw observation",()=>{
  const {hooks:h}=catalogueApp(), field="摄像头数量", tag="aws-raw-20261213T020000Z";
  const id="75527",key="汽车之家|75527|测试品牌|测试车系|2026";
  const car={...row("仅汽车之家",2026,"测试车系 2026款 Max"),车款ID:id,车款ID_汽车之家:id,[field]:"● 5个|○ 7个"};
  const old={...car,数据来源:"汽车之家+懂车帝",懂车帝车型ID:"253835",[field]:"待查|4|5|11|7"};
  h.state.marketFeed={[key]:{trimReadings:{[field]:[tag,"5",["7"]]}}};
  for(const inputs of [[old,car],[car,old]]) {
    h.initializeRows(inputs);
    assert.equal(h.state.rows.length,1);
    const r=h.state.rows[0],n=h.fieldNotes(r).get(field);
    assert.equal(h.formatTableCellDisplayText(field,r[field],r),"● 5\n○ 7");
    assert.equal(n.resolution.kind,"sensor");
    assert.equal(n.resolution.tag,tag);
    assert.equal(n.facts.length,6);
    assert.ok(n.facts.some(f=>f.text==="11"));
    assert.ok(!h.flagged(n));
    h.clearAllFilters();
    for (const num of ["4","5","7","11"]) {
      h.state.columnFilters={[field]:{operator:"range",min:num,max:num}};
      assert.equal(h.getFilteredRows().length,Number(["5","7"].includes(num)));
    }
  }
  assert.equal(old[field],"待查|4|5|11|7");
  for (const value of ["4|5|11|7","待查|4|5","待查|4|5|7|○ 11","待查|4|5|7|易车:11","待查|4|5|7|7"]) {
    h.initializeRows([{...old,[field]:value},car]);
    assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get(field)),value);
  }
  h.initializeRows([old,car,{...old,[field]:"11"}]);
  assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get(field)));
  h.state.marketFeed={};h.initializeRows([old,car]);
  assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get(field)));
});

test("archived AutoHome counts require a separate matching observation, unique identity and no competing singletons",()=>{
  const {hooks:h}=catalogueApp(), f="毫米波雷达数量", k=f+"(个)", id="75527";
  const base={...row("汽车之家+懂车帝",2026,"测试车系 2026款 Max"),车款ID:id,车款ID_汽车之家:id,
    懂车帝车型ID:"253835",[f]:"待查|1|3|5"};
  const exact={...base,[f]:"3个"};
  const source={brand:"测试品牌",series:"测试车系",year:"2026",name:base.车型名称,price:base.官方指导价,
    sha256:"a".repeat(64),seriesId:"6789",counts:{[f]:"3"}};
  const show=(inputs,patch={})=>{
    h.state.config.reviewedEvidence.archivedSensorCounts=[{id,...source,...patch}];
    h.initializeRows(inputs);const r=h.state.rows[0];
    return [r,h.fieldNotes(r).get(k)];
  };
  const [r,n]=show([base,exact]);
  assert.equal(r[k],"3");
  assert.equal(n.resolution.archive,source.sha256);
  h.state.config.reviewedEvidence.archivedSensorCounts.push({id,...source});
  h.initializeRows([base,exact]);
  assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get(k)));
  for (const patch of [{sha256:"bad"},{name:"另一版本"},{brand:"乙"},{price:"19万"},
    {year:"2025"},{series:"另一车系"},{counts:{[f]:"5"}}]) {
    assert.ok(h.flagged(show([base,exact],patch)[1]),JSON.stringify(patch));
  }
  for (const inputs of [[base],[base,exact,{...base,[f]:"1"}],[{...base,[f]:"1|3|5"},exact],
    [{...base,[f]:"汽车之家:待查|1|3|5"},exact],[base,exact,{...base,车型名称:"另一版本",官方指导价:"25万"}]]) {
    assert.ok(h.flagged(show(inputs)[1]));
  }
  h.state.marketFeed={"汽车之家|75527|测试品牌|测试车系|2026":{trimReadings:{[f]:["aws-raw-20261213T020000Z","1",[]]}}};
  assert.ok(h.flagged(show([base,exact])[1]));
});

test("an assigned count from another provider stays disputed even when the AutoHome reading matches twice",()=>{
  const {hooks:h}=catalogueApp(), k="摄像头数量", tag="aws-raw-20261213T060339Z";
  const exact={...row("仅汽车之家",2026,"测试车系 2026款 标准版"),车款ID:"78215",车款ID_汽车之家:"78215",[k]:"5个"};
  const combined={...exact,数据来源:"汽车之家+懂车帝",懂车帝车型ID:"254070"};
  h.state.marketFeed={"汽车之家|78215|测试品牌|测试车系|2026":{trimReadings:{[k]:[tag,"5",[]]}}};
  for (const data of ["汽车之家:5个|懂车帝:11|6","懂车帝:待查|5|11|6|易车:11","待查|5|11|6|○ 7个"]) {
    h.initializeRows([exact,{...combined,[k]:data}]);
    const r=h.state.rows[0],n=h.fieldNotes(r).get(k);
    assert.ok(h.flagged(n),data);
    assert.ok(!n.resolution);
    assert.ok(n.facts.some(f=>f.text==="11"));
  }
});

test("graded sensor counts survive a legacy multi-value merge in either input order",()=>{
  const {hooks:h}=catalogueApp(), key="毫米波雷达数量(个)";
  const common={...row("仅汽车之家",2026,"测试车系 2026款 Max"),车款ID:"75527",
    能源类型:"增程式","电动机总功率(kW)":"180"};
  const old={...common,数据来源:"汽车之家+懂车帝",懂车帝车型ID:"253835",
    毫米波雷达数量:"待查|3|1",超声波雷达数量:"待查|8|4",摄像头数量:"待查|5|7|11"};
  const rated={...common,车款ID_汽车之家:"75527",
    毫米波雷达数量:"● 1个|○ 3个",超声波雷达数量:"○ 8个|● 4个",摄像头数量:"● 5个|○ 7个"};
  for (const rows of [[old,rated],[rated,old]]) {
    h.initializeRows(rows);
    assert.equal(h.state.rows.length,1);
    const r=h.state.rows[0], notes=h.fieldNotes(r);
    for (const [k,text] of [[key,"● 1\n○ 3"],["超声波雷达数量(个)","● 4\n○ 8"]]) {
      assert.equal(h.formatTableCellDisplayText(k,r[k],r),text);
      assert.equal(r[k.replace("(个)","")],undefined);
      assert.ok(!h.flagged(notes.get(k)));
      assert.equal(notes.get(k).facts.length,4);
    }
    const disputed=notes.get("摄像头数量");
    assert.ok(h.flagged(disputed));
    assert.ok(disputed.facts.some(f=>f.text==="○ 7个"));
    assert.ok(disputed.facts.some(f=>f.text==="11"));
    h.clearAllFilters();h.state.columnFilters={[key]:{operator:"range",min:"3",max:"3"}};
    assert.equal(h.getFilteredRows().length,1);
  }
  assert.equal(old.毫米波雷达数量,"待查|3|1");
  h.state.marketFeed={"汽车之家|75527|测试品牌|测试车系|2026":{trimReadings:{毫米波雷达数量:["aws-raw-20261215T010000Z","3",[]]}}};
  h.initializeRows([old,rated]);
  const clash=h.fieldNotes(h.state.rows[0]).get(key);
  assert.ok(h.flagged(clash));
  assert.equal(clash.trimReadings[0].standard,"3");
  assert.ok(!clash.namedOptions);
});

test("graded sensor counts never promote an option or pool grades across sources",()=>{
  const {hooks:h}=catalogueApp(), key="超声波雷达数量(个)";
  const base=row("仅汽车之家",2026,"甲");
  for (const value of ["汽车之家:● 4个|易车:○ 8个","● 4个|○ 8个|易车:8个",
    "● 4个|○ 8个|易车:● 8个","● 4个|○ 8个|易车:○ 4个"]) {
    h.initializeRows([{...base,超声波雷达数量:value}]);
    const r=h.state.rows[0], n=h.fieldNotes(r).get(key);
    assert.ok(h.flagged(n),value);
    assert.ok(!n.namedOptions);
    assert.ok(n.facts.some(f=>f.text==="○ 8个"));
  }
});

test("the same verified Autohome trim can restore a legacy mixed-source ID without crossing variants",()=>{
  const {hooks:h}=catalogueApp(), k="超声波雷达数量(个)";
  const legacy={...row("汽车之家+懂车帝",2026,"测试车系 2026款 Max"),车款ID:"75527",懂车帝车型ID:"253835",
    能源类型:"增程式","纯电续航(km)":"210|160",超声波雷达数量:"待查|12|3","电动机总功率(kW)":"180"};
  const native={...row("仅汽车之家",2026,"测试车系 2026款 Max"),车款ID:"75527",车款ID_汽车之家:"75527",
    能源类型:"增程式","纯电续航(km)":"CLTC:210 / WLTC:160",超声波雷达数量:"3个","电动机总功率(kW)":"180"};
  h.state.marketFeed={"汽车之家|75527|测试品牌|测试车系|2026":{trimReadings:{"超声波雷达数量":["aws-raw-20261213T020000Z","3",[]]}}};
  for(const pair of [[legacy,native],[native,legacy]]) {
    h.initializeRows(pair);
    assert.equal(h.state.rows.length,1);
    const r=h.state.rows[0];
    assert.deepEqual(Array.from(h.numericObservations(k,r[k])),[3]);
    assert.match(r["纯电续航(km)"],/CLTC:210/);
  }
  assert.equal(legacy.车款ID_汽车之家,undefined);
  for(const diff of [{品牌:"异品牌"},{年款:"2025"},{能源类型:"插电式混合动力"},{官方指导价:"25万"},
    {"电动机总功率(kW)":"250"},{车型名称:"测试车系 2026款 Max Pro"},{车款ID_汽车之家:"81111"}]){
    h.initializeRows([legacy,{...native,...diff}]);
    assert.equal(h.state.rows.length,2,JSON.stringify(diff));
  }
});

test("matching trim observations distinguish a grade pair, preserve history and isolate other trims",()=>{
  const {hooks:h}=catalogueApp(), k="毫米波雷达数量(个)", key="汽车之家|81536|测试品牌|测试车系|2026";
  const a="aws-raw-20261213T010000Z",b="aws-raw-20261214T010000Z";
  const base={...row("仅汽车之家",2026,"甲"),车款ID:"81536",毫米波雷达数量:"3|5"};
  h.state.equipmentSnapshot={trimReadings:{manifests:{[a]:"a".repeat(64)},records:{[key]:{毫米波雷达数量:[a,"3",["5"]]}}}};
  const project=(input=base)=>{
    h.initializeRows([input]);const r=h.state.rows[0], n=h.fieldNotes(r).get(k);
    return [r,n,h.formatTableCellDisplayText(k,r[k],r)];
  };
  const [car,note,text]=project();
  assert.equal(text,"● 3\n○ 5");assert.equal(note.resolution.kind,"trim");
  assert.ok(!h.flagged(note));assert.equal(note.facts.length,2);
  const exp=h.skuDetails(car,"甲");exp.open=true;exp.dispatch("toggle");
  assert.ok(!descendants(exp).some(n=>n.textContent.includes("汽车之家车款配置：● 3 / ○ 5")));
  assert.ok(descendants(exp).some(n=>n.tagName==="A" && n.href.includes("81536")));
  h.clearAllFilters();h.state.columnFilters={[k]:{operator:"range",min:"5",max:"5"}};
  assert.equal(h.getFilteredRows().length,1);
  for (const diff of [{车款ID:"81537"},{年款:"2025"},{品牌:"乙"},{车系:"乙"}]){
    assert.ok(h.flagged(project({...base,...diff})[1]));
  }
  h.state.marketFeed={[key]:{trimReadings:{毫米波雷达数量:[b,"5",[]]}}};
  assert.equal(project()[2],"5");
  h.state.marketFeed={[key]:{trimReadings:{毫米波雷达数量:[a,"5",[]]}}};
  assert.ok(h.flagged(project()[1]));
  h.state.marketFeed={};
  h.state.equipmentSnapshot.trimReadings.manifests={};
  assert.ok(h.flagged(project()[1]));
  assert.equal(base.毫米波雷达数量,"3|5");
});

test("authority and conflicting single readings outrank a competing selection list",()=>{
  const {hooks:h}=catalogueApp(), k="超声波雷达数量(个)",date="aws-raw-20261213T010000Z";
  const car={...row("仅汽车之家",2026,"甲"),车款ID:"81536",超声波雷达数量:"汽车之家:8|懂车帝:12"};
  h.state.marketFeed={"汽车之家|81536|测试品牌|测试车系|2026":{trimReadings:{超声波雷达数量:[date,"8",[]]}}};
  h.initializeRows([car]);
  assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get(k)));
  h.initializeRows([{...car,超声波雷达数量:"8|12"}]);
  assert.equal(h.state.rows[0][k],"8");
  h.initializeRows([{...car,超声波雷达数量:"12|14"}]);
  assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get(k)));
  h.initializeRows([{...car,超声波雷达数量:"8|12"},{...car,车型名称:"乙",超声波雷达数量:"8|12"}]);
  assert.equal(h.state.rows.length,2);
  assert.ok(h.state.rows.every(r=>h.flagged(h.fieldNotes(r).get(k))));
});

test("a bare Yiche indicator is not evidence that a physical spare exists",()=>{
  const {hooks:h}=catalogueApp(), tag="aws-raw-20261213T010000Z";
  const car={...row("仅汽车之家",2026,"甲"),车款ID:"81536",备胎:"易车:●|汽车之家:无"};
  h.state.marketFeed={"汽车之家|81536|测试品牌|测试车系|2026":{trimReadings:{备胎:[tag,"无备胎",[]]}}};
  h.initializeRows([car]);
  let r=h.state.rows[0];
  assert.equal(h.formatTableCellDisplayText("备胎",r.备胎,r),"无备胎");
  assert.ok(!h.flagged(h.fieldNotes(r).get("备胎")));
  h.initializeRows([{...car,备胎:"易车:非全尺寸|汽车之家:无"}]);
  assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get("备胎")));
});

test("the order of unit-bearing sensor alternatives does not erase the unresolved grades",()=>{
  const {hooks:h}=catalogueApp(), k="超声波雷达数量(个)";
  h.initializeRows([{...row("仅懂车帝",2026,"甲"),超声波雷达数量:"8个 / 12个"}]);
  const n=h.fieldNotes(h.state.rows[0]).get(k);
  assert.ok(h.flagged(n));
  assert.deepEqual(Array.from(n.facts,f=>f.text),["8","12"]);
});

test("screen size and panel type are complementary while different panel types remain disputed",()=>{
  const {hooks:h}=catalogueApp(), field="中控彩色屏幕";
  h.initializeRows([{...row("懂车帝+汽车之家",2026,"甲"),[field]:"懂车帝:大屏|汽车之家:触控式液晶屏|触控液晶屏"}]);
  const car=h.state.rows[0];
  assert.ok(!h.flagged(h.fieldNotes(car).get(field)));
  assert.match(car[field],/大屏/);assert.match(car[field],/触控液晶屏/);
  h.initializeRows([{...row("懂车帝+汽车之家",2026,"甲"),[field]:"懂车帝:触控OLED屏|汽车之家:触控液晶屏"}]);
  assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get(field)));
});

test("hybrid engine, traction and system outputs stay in distinct columns with their source readings",async()=>{
  const {hooks:h,downloads}=catalogueApp();
  const power="最大功率(kW)",torque="最大扭矩(N·m)";
  const base={...row("仅懂车帝",2026,"增程样本"),能源类型:"增程式",发动机型号:"A1",
    发动机:"1.5L 95马力 L4","最大马力(Ps)":"95","电动机总功率(kW)":"160","电动机总扭矩(N·m)":"320",
    "发动机最大扭矩(N·m)":"141",[power]:"160(218Ps)|70",[torque]:"320|141"};
  h.initializeRows([base]);
  const r=h.state.rows[0];
  assert.equal(r[power],"70");assert.equal(r[torque],"141");
  assert.equal(r["电动机总功率(kW)"],"160");
  assert.equal(r["电动机总扭矩(N·m)"],"320");
  assert.equal(h.fieldNotes(r).get(power).facts.length,2);
  assert.equal(h.fieldNotes(r).get(power).resolution.kind,"powertrain");
  assert.ok(!h.flagged(h.fieldNotes(r).get(torque)));
  const panel=h.skuDetails(r,"展示");panel.open=true;panel.dispatch("toggle");
  const body=descendants(panel).map(n=>n.textContent).join(" ");
  assert.doesNotMatch(body,/发动机最大功率\(kW\)：70|电动机总功率\(kW\)：160/);
  assert.ok(!descendants(panel).some(el=>el.className==="fact-evidence"));
  h.clearAllFilters();
  h.state.columnFilters={[power]:{operator:"range",min:"60",max:"75"}};
  assert.equal(h.getFilteredRows().length,1);
  h.exportCurrentJson();
  assert.equal(JSON.parse(await downloads[0].text())[0][power],"70");
  assert.equal(base[power],"160(218Ps)|70");
  const hybrid={...base,能源类型:"插电式混合动力",发动机:"1.5T 156马力 L4","最大马力(Ps)":"156",
    "发动机最大功率(kW)":"115(156Ps)",[power]:"115|280","系统综合功率(kW)":"280","电动机总功率(kW)":"165"};
  h.initializeRows([hybrid]);
  assert.equal(h.state.rows[0][power],"115");
  assert.equal(h.state.rows[0]["系统综合功率(kW)"],"280");
});

test("ambiguous powertrain readings and unbound torque never use position or magnitude",()=>{
  const {hooks:h}=catalogueApp(), power="最大功率(kW)", torque="最大扭矩(N·m)";
  const r={...row("仅懂车帝",2026,"样本"),能源类型:"增程式",发动机:"1.5L 95马力 L4",
    "最大马力(Ps)":"95","电动机总功率(kW)":"160",[power]:"70|160",
    "电动机总扭矩(N·m)":"320",[torque]:"141|320"};
  for(const patch of [{能源类型:"汽油"},{能源类型:"纯电动"},{"最大马力(Ps)":"129"},{"电动机总功率(kW)":"175"},
    {"电动机总功率(kW)":"160|175"},{"发动机最大功率(kW)":"75"},{[power]:"70|160|170"},
    {"系统综合功率(kW)":"70"},{[power]:"70|160(300Ps)"}]){
    h.initializeRows([{...r,...patch}]);
    const n=h.fieldNotes(h.state.rows[0]).get(power);
    assert.ok(!n?.resolution,JSON.stringify(patch));
  }
  h.initializeRows([r]);
  assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get(torque)));
});

test("a dated range pair needs identical trim identity and complete cycle coverage",()=>{
  const {hooks:h}=catalogueApp(),field="纯电续航(km)";
  const arch={...row("仅汽车之家",2026,"示例 2026款 智享版"),品牌:"示例品牌",车系:"示例",
    车款ID:"81536",能源类型:"增程式",官方指导价:"20万",[field]:"230|170"};
  function restored(diff={}, extra=[]) {
    h.initializeRows([arch]);
    const result=h.state.rows[0];
    assert.ok(h.flagged(h.fieldNotes(result).get(field)));
    const record={...arch,[field]:"CLTC:230 / WLTC:170",...diff};
    h.restoreRangeCycles([result],[record,...extra.map(t=>({...arch,[field]:t}))]);
    return result[field];
  }
  assert.equal(restored(),"CLTC:230 · WLTC:170");
  for (const diff of [{车款ID:"81537"},{品牌:"另一品牌"},{车系:"另一车系"},{年款:"2025"},
    {车型名称:"示例 2026款 智享版 改款"},{官方指导价:"21万"},{能源类型:"插电式混合动力"},
    {[field]:"CLTC:230"},{[field]:"CLTC:230 / WLTC:171"},{[field]:"CLTC:230 / CLTC:170"}]) {
    assert.equal(restored(diff),"230/170",JSON.stringify(diff));
  }
  assert.equal(restored({},["CLTC:230 / WLTC:160"]),"230/170");
});

test("same-cycle fuel disagreements retain every reading, including explicit units",()=>{
  const {hooks:h}=catalogueApp(),k="综合油耗(L/100km)";
  const veh={...row("仅懂车帝",2026,"混动"),能源类型:"油电混合",跨源归并ID:"test-amounts",
    "WLTC综合油耗(L/100km)":"5.8"};
  h.initializeRows([veh,{...veh,数据来源:"仅汽车之家",车款ID:"55123","WLTC综合油耗(L/100km)":"6.0"}]);
  assert.equal(h.state.rows.length,1);
  assert.equal(h.state.rows[0][k],"WLTC:5.8/6");
  assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get(k)));
  assert.deepEqual(Array.from(h.numericObservations(k,"WLTC:5.80L/100km · CLTC:4.7L/100km")),[5.8,4.7]);
});

test("Kia catalogue retains resolved readings and their original link without repeating the verification",async()=>{
  const {hooks:h,elements,downloads}=catalogueApp();
  const field="最大扭矩(N·m)";
  const car={...row("仅易车",2027,"起亚K3 2027款 1.5L CVT舒适版"),品牌:"起亚",车系:"起亚K3",
    官方指导价:"9.73万","轴距(mm)":"2700","宽(mm)":"1780",能源类型:"汽油",[field]:"懂车帝:144|汽车之家:143.9"};
  const doc={id:"kia:thenewk3",url:"https://www.kia.cn/vehicles/thenewk3/specs/109/",series:"起亚K3",
    title:"2027款K3",year:"",checked:Math.floor(Date.now()/1000),sha256:"c".repeat(64),
    trims:[{year:"2027",modelId:"109",gear:"IVT",price:"9.73",name:"1.5L舒适版",
      values:{[field]:"143.9","轴距(mm)":"2700","宽(mm)":"1780","长(mm)":"4666"}}]};
  h.state.trimFeeds=[{version:1,documents:[doc]}];
  h.initializeRows([car]); h.clearAllFilters();h.state.mode="table";
  h.state.visibleColumns=new Set(["车型名称",field]);h.renderEverything();
  const sku=h.state.rows[0],n=h.fieldNotes(sku).get(field);
  assert.equal(n.official.url,doc.url);
  assert.match(n.official.comparison,/汽车之家/);
  assert.equal(sku[field],"143.9");
  assert.equal(n.resolution.previous,"144|143.9");
  assert.ok(!h.flagged(n));
  assert.equal(h.formatTableCellDisplayText(field,sku[field],sku),"143.9");
  assert.deepEqual(Array.from(h.numericObservations(field,sku[field])),[143.9]);
  const details=h.skuDetails(sku,"K3");details.open=true;details.dispatch("toggle");
  const summary=descendants(details).map(node=>node.textContent).join(" ");
  assert.doesNotMatch(summary,/官网：143\.9|懂车帝：144|汽车之家：143\.9/);
  assert.equal(descendants(details).filter(x=>x.tagName==="A" && x.href===doc.url).length,1);
  assert.ok(!descendants(details).some(el=>el.className==="fact-evidence"));
  assert.doesNotMatch(summary,/待核/);
  h.exportCurrentJson(); h.exportCurrentCsv();
  assert.equal(JSON.parse(await downloads[0].text())[0][field],"143.9");
  assert.doesNotMatch(await downloads[1].text(),/144\|143\.9/);
  assert.equal(car[field],"懂车帝:144|汽车之家:143.9");
  assert.equal(sku["长(mm)"],undefined);
  assert.doesNotMatch(h.state.auditStats,/厂家依据|厂家配置匹配/);
  assert.ok(!descendants(elements.get("tableBody")).some(e=>e.className==="fact-confirmed"));
  for(const patch of [{[field]:"144"},{年款:"2026"},{官方指导价:"10万"},{"轴距(mm)":"2600"}]){
    h.initializeRows([{...car,...patch}]);
    assert.ok(!h.fieldNotes(h.state.rows[0]).get(field)?.official);
  }
  h.state.trimFeeds=[{version:1,documents:[{...doc,url:"https://example.org/vehicles/thenewk3/specs/109/"}]}];
  h.initializeRows([car]);assert.ok(!h.fieldNotes(h.state.rows[0]).get(field).official);
});

test("legacy consumption and explicitly timed charge fields reuse numeric columns",()=>{
  const {hooks:h}=catalogueApp();
  const source={...row("仅懂车帝",2026,"甲"),power_consumption_v3:"14.7","充电时间(小时)":"快充0.3小时 / 慢充8小时"};
  h.initializeRows([source]);
  const r=h.state.rows[0];
  assert.equal(String(r["百公里耗电量(kWh/100km)"]),"14.7");
  assert.equal(String(r["快充时间[h]"]),"0.3");
  assert.equal(String(r["慢充时间[h]"]),"8");
  assert.ok(!h.state.columns.includes("power_consumption_v3"));
  assert.ok(!h.state.columns.includes("充电时间(小时)"));
  assert.equal(source.power_consumption_v3,"14.7");
  h.initializeRows([{...source,"充电时间(小时)":"0.3小时"}]);
  assert.ok(!h.state.rows[0]["快充时间[h]"]);
  assert.equal(h.state.rows[0].充电说明,"0.3小时");
});

test("catalogue schema uses one stable type per column and preserves meaningful zero measurements",()=>{
  const {hooks:h}=catalogueApp(), config=h.state.config;
  const registered=Object.values(config.columnTypes).flat();
  assert.equal(registered.length,new Set(registered).size);
  assert.ok(registered.length>=549);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(__dirname,"../docs/filter_conditions.json"),"utf8")),config);
  assert.equal(h.columnType("音响品牌"),"multiEnum");
  assert.equal(h.columnType("功放最大输出功率(W)"),"number");
  assert.equal(h.columnType("最大扭矩转速(rpm)"),"interval");
  assert.equal(h.columnType("报价采集日期"),"date");
  assert.ok(!h.isNumericColumn("发动机型号"));
  assert.ok(!h.isNumericColumn("4G/5G网络"));
  for(const [key,raw,values] of [
    ["最大扭矩转速(rpm)","1,750–4,000",[1750,4000]],["压缩比","10.5:1",[10.5]],
    ["车机系统内存(GB)","●|16GB",[16]],["车机系统存储(GB)","○",[]],
    ["车外扬声器数量","0个",[0]],["激光雷达线数(线)","128线 / 96线",[128,96]],
    ["扬声器数量","8-12",[8,12]],["后轮转向角度(°)","±7.5°",[7.5]],
    ["快充电量(%)","30%-80%",[30,80]],["电池能量(kWh)","75.26/74.98",[75.26,74.98]],
  ]){
    assert.ok(h.isNumericColumn(key),key);
    assert.deepEqual(Array.from(h.numericObservations(key,raw)),values,key);
  }
  assert.equal(h.numericObservations("车机系统存储(GB)","5000元"),null);
  assert.equal(h.formatTableCellDisplayText("车机系统存储(GB)","●"),"-");
  assert.equal(h.formatTableCellDisplayText("热泵空调","●"),"●");
  h.state.config={columnTypes:{number:["本地试验值"],text:["普通文本"]}};
  assert.ok(h.isNumericColumn("本地试验值"));
  assert.ok(!h.isNumericColumn("普通文本"));
});

test("sound brands canonicalize per alias without splitting protected names, suffixes or prices",()=>{
  const {hooks:h}=catalogueApp(),key="音响品牌";
  const display=raw=>h.formatTableCellDisplayText(key,raw);
  for(const [val,expected]of [
    ["丹拿|Dynaudio丹拿","丹拿"],["英国之宝|Meridian英国之宝","英国之宝"],
    ["哈曼卡顿|Harman/Kardon哈曼卡顿|Harman Kardon","哈曼卡顿"],
    ["B&O|Bang & Olufsen|Bang & Olufsen铂傲","B&O"],
    ["宝华韦健|Bowers & Wilkins宝华韦健","宝华韦健"],
    ["SONY索尼|索尼","索尼"],["Burmester柏林之声|柏林之声","柏林之声"],
    ["丹拿|○ Dynaudio丹拿|○ 暂无价格","○ 丹拿"],
    ["Dynaudio丹拿○ HUAWEI SOUND○","○ 丹拿\n○ HUAWEI SOUND"],
    ["HUAWEI SOUND○","○ HUAWEI SOUND"],["● BOSE|○ B&O","● BOSE\n○ B&O"],
    ["Naim|选配 Naim（60000元）","○ Naim（60000元）"],
    ["HUAWEI SOUND|HUAWEI SOUND ULTIMATE","HUAWEI SOUND\nHUAWEI SOUND ULTIMATE"],
    ["Dynaudio丹拿|易车:○","丹拿"],["○ 暂无价格","-"],["○ 3000元","-"]
  ])assert.equal(display(val),expected.split("\n").map(t=>/^[●○-]/.test(t)?t:"● "+t).join("\n"),val);
  assert.deepEqual(Array.from(h.enumTerms(key,"选配 Naim（60000元）|Naim")),["Naim（选配）"]);
});

test("audio projections retain separate brand options, supplier evidence, and old alias filters",()=>{
  const {hooks:h}=catalogueApp(),key="音响品牌";
  const car={...row("仅汽车之家",2026,"甲"),音响品牌:"丹拿",扬声器品牌名称:"Dynaudio丹拿"};
  const source=JSON.stringify(car);
  h.initializeRows([car,{...row("仅易车",2026,"乙"),音响品牌:"Harman/Kardon哈曼卡顿○"},
    {...row("仅懂车帝",2026,"丙"),音响品牌:"懂车帝:丹拿|汽车之家:BOSE"}]);
  h.clearAllFilters();
  assert.equal(JSON.stringify(car),source);
  assert.ok(!h.flagged(h.fieldNotes(h.state.rows[0]).get(key)));
  assert.ok(h.flagged(h.fieldNotes(h.state.rows[2]).get(key)));
  assert.deepEqual(Array.from(h.enumChoices(key)).sort(),["丹拿","哈曼卡顿","BOSE"].sort());
  function names(){return Array.from(h.getFilteredRows(),r=>r.车型名称).sort();}
  h.state.columnFilters={[key]:{operator:"contains",value:"Dynaudio"}};
  assert.deepEqual(names(),["甲","丙"].sort());
  h.state.columnFilters={[key]:{operator:"oneOf",values:["Harman/Kardon哈曼卡顿"]}};
  assert.deepEqual(names(),["乙"]);
  h.applySnapshot({...h.snapshotFilters(),columnFilters:{"扬声器品牌名称":{operator:"oneOf",values:["Dynaudio丹拿"]}}});
  assert.deepEqual(names(),["甲","丙"].sort());
  assert.deepEqual(Array.from(h.state.columnFilters[key].values),["丹拿"]);
});

test("amplifier watts are numbers, option prices and unknowns never match a range, both inputs use bounds",()=>{
  const {hooks:h,elements}=catalogueApp(),watts="功放最大输出功率(W)";
  const val=(k,v)=>({...row("仅易车",2026,k),[watts]:v});
  h.initializeRows([val("甲","●"),val("乙","●|1000.00W"),val("丙","○ 5000元"),
    val("丁","● 760W|○ 1.75kW"),val("戊","汽车之家:2000|懂车帝:1500"),
    {...row("仅懂车帝",2026,"己"),"功放最大输出功率[W]":"○|○ 2232"}]);
  h.clearAllFilters();h.state.mode="table";h.state.visibleColumns=new Set(["车型名称",watts]);
  h.renderEverything();
  const [a,b,c,e,f,g]=h.state.rows;
  assert.equal(a[watts],undefined);
  assert.equal(b[watts],1000);assert.equal(c[watts],undefined);
  assert.ok(h.fieldNotes(a).get(watts).facts.some(x=>x.text==="●"));
  assert.deepEqual(Array.from(e[watts]),[760,1750]);
  assert.equal(g[watts],2232);
  assert.equal(h.formatTableCellDisplayText(watts,e[watts],e),"● 760\n○ 1750");
  assert.equal(h.formatTableCellDisplayText(watts,g[watts],g),"○ 2232");
  assert.ok(h.flagged(h.fieldNotes(f).get(watts)));
  assert.ok(!h.visibleResultColumns([a,c]).includes(watts));
  const bounds=descendants(elements.get("tableHead")).filter(el=>el.dataset?.column===watts&&el.tagName==="INPUT");
  assert.deepEqual(bounds.map(x=>x.dataset.columnBound),["min","max"]);
  const field=elements.get("fieldSelect");field.value=watts;field.dispatch("change");
  assert.ok(elements.get("fieldValue").hidden&&!elements.get("fieldMin").hidden&&!elements.get("fieldMax").hidden);
  function matching(min,max){
    h.state.columnFilters={[watts]:{operator:"range",min,max}};
    return Array.from(h.getFilteredRows(),r=>r.车型名称).sort();
  }
  assert.deepEqual(matching("1700","1800"),["丁"]);
  assert.deepEqual(matching("","1000"),["乙","丁"].sort());
  assert.deepEqual(matching("5000",""),[]);
  h.state.columnFilters={};
  h.state.sortLevels=[{field:watts,dir:"desc"}];
  const sorted=Array.from(h.getFilteredRows(),r=>r.车型名称);
  assert.equal(sorted[0],"己");assert.deepEqual(sorted.slice(-2).sort(),["甲","丙"].sort());
});

test("stock audio snapshots keep brand and speaker-count options independent for the exact trim",()=>{
  const {hooks:h}=catalogueApp();
  const gt={...row("仅汽车之家",2026,"启境GT7 2026款 Ultra"),品牌:"启境",车系:"启境GT7",车款ID:"77247",官方指导价:"23.99万",
    扬声器品牌名称:"HUAWEI SOUND",扬声器品牌:"○",扬声器数量:"15喇叭 / 21喇叭"};
  const sound=(r,k)=>h.formatTableCellDisplayText(k,r[k],r);
  h.initializeRows([gt]);
  assert.equal(sound(h.state.rows[0],"音响品牌"),"● HUAWEI SOUND");
  assert.equal(sound(h.state.rows[0],"扬声器数量"),"● 15\n○ 21");
  h.initializeRows([{...gt,车款ID:"99999"}]);
  assert.equal(sound(h.state.rows[0],"音响品牌"),"● HUAWEI SOUND");
  h.initializeRows([{...row("仅汽车之家",2026,"红旗天工06 2026款 610 超充版"),品牌:"红旗",车系:"红旗天工06",车款ID:"77367",
    官方指导价:"19.18万",音响品牌:"丹拿|Dynaudio丹拿|○"}]);
  assert.equal(sound(h.state.rows[0],"音响品牌"),"○ 丹拿");
});

test("the latest range-filter rendering survives a reentrant header refresh",()=>{
  const {hooks:h,elements}=catalogueApp(), k="功放最大输出功率(W)";
  h.initializeRows([{...row("仅易车",2026,"甲"),[k]:"300"},{...row("仅易车",2026,"乙"),[k]:"1800"}]);
  h.clearAllFilters();h.state.mode="table";h.state.visibleColumns=new Set(["车型名称",k]);
  const head=elements.get("tableHead"),desc=Object.getOwnPropertyDescriptor(FakeElement.prototype,"textContent");
  let nested=false;
  Object.defineProperty(head,"textContent",{configurable:true,get:desc.get,set(value){
    if(!nested){nested=true;h.renderTableBody(h.state.rows,["车型名称",k],true);}
    desc.set.call(this,value);
  }});
  h.renderTableBody(h.state.rows,["车型名称",k],true);
  assert.ok(nested);
  assert.equal(elements.get("tableBody").children.length,2);
});

test("numeric subitem evidence is scoped to a single linked SKU and overrides a bare status only",()=>{
  const {hooks:h}=catalogueApp(),k="功放最大输出功率(W)";
  const batch="aws-raw-20261214T020000Z";
  h.state.equipmentSnapshot={manifests:{[batch]:"abc"},patterns:[["功放最大输出功率[W]",["760"],["1750"]]],
    records:{"易车|61111|测试品牌|测试车系|2026":{[batch]:[0]}}};
  const veh=(id,name)=>({...row("仅易车",2026,name),车款ID:id,易车车型ID:id,易车车型链接:"https://car.yiche.com/testmodel/m"+id+"/peizhi/",[k]:"●"});
  h.initializeRows([veh("61111","甲"),veh("61112","乙")]);
  const [a,b]=h.state.rows;
  assert.equal(h.formatTableCellDisplayText(k,a[k],a),"● 760\n○ 1750");
  assert.equal(h.formatTableCellDisplayText(k,b[k],b),"-");
});

function expandedSkuList(h, item, className = "sku-source-links") {
  const details = h.skuDetails(item, item.车型名称);
  details.open = true;
  details.dispatch("toggle");
  const list = details.children.find(el => el.className === className);
  return list ? descendants(list).filter(el => el.tagName === "A").map(el => el.href).sort() : [];
}

test("pinned zero-range rows keep the actual range, heat pump and both trim links in either order", () => {
  const {hooks:h} = catalogueApp();
  const base = {品牌:"方程豹", 车系:"方程S", 年款:"2026", 官方指导价:"18.99万"};
  const home = {...base, 数据来源:"仅汽车之家", 车型名称:"方程S 2026款 730KM云辇C后驱版",
    车系ID:"8596", 车款ID_汽车之家:"77573", 车款ID:"77573", 上市时间:"2026-09-16",
    "轴距(mm)":"2960", "座位数(个)":"5", "电动机总功率(kW)":"245", 热泵空调:"●",
    能源类型:"纯电动", "纯电续航(km)":"CLTC:730"};
  const dcd = {...base, 数据来源:"仅懂车帝", 车型名称:"730KM 云辇C后驱版",
    车系ID:"26082", 懂车帝车型ID:"260070", 上市时间:"2026.09", 热泵空调:"待查", "纯电续航(km)":"0"};
  for (const inputs of [[home, dcd], [dcd, home]]) {
    h.initializeRows(inputs);
    assert.equal(h.state.rows.length, 1);
    const [merged] = h.state.rows;
    assert.equal(merged["纯电续航(km)"], "CLTC:730");
    assert.equal(h.conditionMatches(merged, h.state.config.conditions.find(c => c.id === "bev_heat_pump")), true);
    assert.deepEqual(expandedSkuList(h, merged), ["https://car.autohome.com.cn/config/spec/77573.html",
      "https://www.dongchedi.com/auto/params-carIds-260070"]);
  }
  assert.equal(dcd["纯电续航(km)"], "0");
  for (const change of [{年款:"2027"}, {官方指导价:"19.99万"}, {车型名称:"730KM 云辇A后驱版"},
      {上市时间:"2026.08"}, {懂车帝车型ID:"260071"}, {"纯电续航(km)":"CLTC:700"},
      {"纯电续航里程(km)":"900"}, {能源类型:"汽油"}, {"电动机总功率(kW)":"300"}]) {
    h.initializeRows([home, {...dcd, ...change}]);
    assert.equal(h.state.rows.length, 2, JSON.stringify(change));
  }
});

test("mixed archive ID becomes an 易车 link only for the verified Seal trim and its native peer", () => {
  const {hooks:h} = catalogueApp();
  h.state.yicheSkuSlugs = {"比亚迪|海豹07DM-i":"haibao07"};
  const base = {品牌:"比亚迪", 车系:"海豹07DM-i", 车型名称:"海豹07 DM-i 2026款 DM-i 1.5T 230km 旗舰型",
    年款:"2026", 官方指导价:"18.68万", 上市时间:"2025-09-15", 能源类型:"插电混合",
    "纯电续航(km)":"CLTC:230 / WLTC:180", "轴距(mm)":"2900", "座位数(个)":"5", "电动机总功率(kW)":"200"};
  const home = {...base, 数据来源:"仅汽车之家", 车款ID:"74335", 车款ID_汽车之家:"74335", 车系ID:"7822"};
  const mixed = {...base, 数据来源:"汽车之家+易车", 易车上市状态:"approved", 车款ID:"183444"};
  h.initializeRows([mixed]);
  assert.deepEqual(expandedSkuList(h, h.state.rows[0]), []);
  h.initializeRows([mixed, home]);
  assert.equal(h.state.rows.length, 1);
  assert.deepEqual(expandedSkuList(h, h.state.rows[0]), ["https://car.autohome.com.cn/config/spec/74335.html",
    "https://car.yiche.com/haibao07/m183444/peizhi/"]);
  assert.equal(mixed.车款ID_易车, undefined);
  for (const change of [{车款ID:"183439"}, {上市时间:"2025-09-16"}, {易车上市状态:"unknown"},
      {车系ID:"7822"}, {官方指导价:"16.98万"}, {"轴距(mm)":"3000"}]) {
    h.initializeRows([home, {...mixed, ...change}]);
    assert.equal(h.state.rows.flatMap(item => expandedSkuList(h, item)).length, 1, JSON.stringify(change));
  }
});

test("智界 Max battery references remain separate from direct links and never cross radar versions", () => {
  const {hooks:h} = catalogueApp();
  const base = {品牌:"智界", 车系:"智界S7", 年款:"2026", 官方指导价:"23.98万", 上市时间:"2026-03",
    能源类型:"纯电动", "纯电续航(km)":"CLTC:705", "电动机总功率(kW)":"215"};
  const home = {...base, 数据来源:"仅汽车之家", 车款ID:"76928", 车型名称:"智界S7 2026款 Max (896线激光雷达）",
    电池类型:"三元锂电池 / 三元锂+磷酸铁锂电池"};
  const dcd = {...base, 数据来源:"仅懂车帝", 懂车帝车型ID:"257138",
    车型名称:"Max 三元锂(896线激光雷达)", 电池类型:"三元锂电池"};
  for (const change of [{}, {懂车帝车型ID:"250552"}, {车型名称:"Max 三元锂(192线激光雷达)"}, {电池类型:"磷酸铁锂电池"}]) {
    h.initializeRows([home, {...dcd, ...change}]);
    const item = h.state.rows.find(r => r.车款ID === "76928");
    assert.deepEqual(expandedSkuList(h, item), ["https://car.autohome.com.cn/config/spec/76928.html"]);
    assert.deepEqual(expandedSkuList(h, item, "sku-variant-links"), Object.keys(change).length ? [] :
      ["https://www.dongchedi.com/auto/params-carIds-257138"]);
  }
});

test("Lynk and Exeed aliases require both native IDs on the mixed row", () => {
  const {hooks:h} = catalogueApp();
  h.state.yicheSkuSlugs = {"星途|星途ES":"xingtu-es"};
  for (const id of ["78003", "77008", "78005"]) {
    const p = h.state.config.verifiedCatalogSkuPairs.find(pair => pair.autohomeId === id);
    const base = {品牌:p.brand, 车系:p.autohomeSeries, 年款:p.modelYear, 官方指导价:p.msrp + "万",
      上市时间:p.listingMonth, 能源类型:p.energy, "座位数(个)":"5", "轴距(mm)":String(p.wheelbaseMm),
      "电动机总功率(kW)":String(p.motorKw), "纯电续航(km)":"CLTC:" + p.rangeKm};
    const home = {...base, 数据来源:"仅汽车之家", 车系ID:p.autohomeSeriesId,
      车款ID:id, 车款ID_汽车之家:id, 车型名称:p.autohomeName};
    const mixed = p.yicheId ?
      {...base, 数据来源:"懂车帝+易车", 车系ID:"8965", 车型名称:p.yicheName, 车款ID_易车:"190187", 懂车帝车型ID:"260172"} :
      {...home, 数据来源:"汽车之家+懂车帝", 车型名称:p.dongchediName, 懂车帝车型ID:p.dongchediId};
    h.initializeRows([home, mixed]);
    assert.equal(h.state.rows.length, 1);
    assert.equal(expandedSkuList(h, h.state.rows[0]).length, p.yicheId ? 3 : 2);
    for (const change of [{懂车帝车型ID:"999999"}, {车型名称:p.dongchediName + " 改款"},
          p.yicheId ? {车款ID_易车:"999999"} : {车款ID:"999999", 车款ID_汽车之家:"999999"}]) {
      h.initializeRows([home, {...mixed, ...change}]);
      assert.equal(h.state.rows.length, 2, JSON.stringify(change));
    }
  }
});
test("audit reconciliation resolves warranty typo, key synonyms, seat phrasing, tire sets, suspension spelling, drag rounding, and unknown-source dissent while preserving genuine conflicts and unlabeled range pairs", () => {
  const {hooks:h} = catalogueApp();

  // 1. Warranty typo 以官方为主 == 以官方为准
  h.initializeRows([
    {...row("仅懂车帝", 2026, "质保同款"), 首任车主电池组质保: "首任车主终身质保（责任免除条款以官方为主）"},
    {...row("仅易车", 2026, "质保同款"), 首任车主电池组质保: "不限年限/不限里程（责任免除条款以官方为准）"},
  ]);
  assert.ok(!h.flagged(h.fieldNotes(h.state.rows[0]).get("首任车主电池组质保")));

  // 2. 蓝牙/数字钥匙: 智能遥控钥匙 normalizes to 遥控钥匙 (while genuine ● vs ○ stays flagged)
  h.initializeRows([
    {...row("仅懂车帝", 2026, "钥匙同款"), "蓝牙/数字钥匙": "智能遥控钥匙|手机蓝牙钥匙"},
    {...row("仅易车", 2026, "钥匙同款"), "蓝牙/数字钥匙": "遥控钥匙|蓝牙钥匙"},
  ]);
  assert.ok(!h.flagged(h.fieldNotes(h.state.rows[0]).get("蓝牙/数字钥匙")));
  assert.equal(h.state.rows[0]["蓝牙/数字钥匙"], "遥控钥匙|蓝牙钥匙");

  // 3. 前排座椅功能: phrasing synonym resolves, scope gap stays flagged
  h.initializeRows([
    {...row("仅懂车帝", 2026, "座椅同义"), 前排座椅功能: "通风(主驾驶)"},
    {...row("仅汽车之家", 2026, "座椅同义"), 前排座椅功能: "通风(仅驾驶位)"},
    {...row("仅懂车帝", 2026, "座椅范围"), 前排座椅功能: "通风"},
    {...row("仅汽车之家", 2026, "座椅范围"), 前排座椅功能: "通风(仅驾驶位)"},
  ]);
  assert.ok(!h.flagged(h.fieldNotes(h.state.rows.find(r => r.车型名称.includes("座椅同义"))).get("前排座椅功能")));
  assert.equal(h.fieldNotes(h.state.rows.find(r => r.车型名称.includes("座椅范围"))).get("前排座椅功能").status, "差异待核");

  // 4. 胎压监测系统: bare ● + slash-joined compound matches, genuine 报警 vs 显示 stays flagged
  h.initializeRows([
    {...row("仅易车", 2026, "胎压一致"), 胎压监测系统: "●|胎压报警|胎压显示"},
    {...row("仅汽车之家", 2026, "胎压一致"), 胎压监测系统: "胎压报警 / 胎压显示"},
    {...row("仅懂车帝", 2026, "胎压冲突"), 胎压监测系统: "胎压报警"},
    {...row("仅汽车之家", 2026, "胎压冲突"), 胎压监测系统: "胎压显示"},
  ]);
  const tireNote = h.fieldNotes(h.state.rows.find(r => r.车型名称.includes("胎压一致"))).get("胎压监测系统"); assert.ok(!h.flagged(tireNote), JSON.stringify(tireNote));
  assert.equal(h.fieldNotes(h.state.rows.find(r => r.车型名称.includes("胎压冲突"))).get("胎压监测系统").status, "差异待核");

  // 5. 前/后悬挂形式: spelling variants resolve, geometry differences stay flagged
  h.initializeRows([
    {...row("仅汽车之家", 2026, "悬架拼写"), 前悬挂形式: "双横臂螺旋弹簧独立悬架", 后悬挂形式: "多连杆非独立悬架"},
    {...row("仅易车", 2026, "悬架拼写"), 前悬挂形式: "双横臂式独立悬架", 后悬挂形式: "多连杆式非独立悬架"},
    {...row("仅汽车之家", 2026, "悬架差异"), 后悬挂形式: "双叉臂式独立悬架"},
    {...row("仅易车", 2026, "悬架差异"), 后悬挂形式: "多连杆式独立悬架"},
  ]);
  const susSame = h.state.rows.find(r => r.车型名称.includes("悬架拼写"));
  assert.ok(!h.flagged(h.fieldNotes(susSame).get("前悬挂形式")));
  assert.ok(!h.flagged(h.fieldNotes(susSame).get("后悬挂形式")));
  assert.equal(h.fieldNotes(h.state.rows.find(r => r.车型名称.includes("悬架差异"))).get("后悬挂形式").status, "差异待核");

  // 6. 风阻系数(Cd): exact rounding precision resolves, real diffs stay flagged
  h.initializeRows([
    {...row("仅懂车帝", 2026, "风阻舍入"), "风阻系数(Cd)": "0.1925"},
    {...row("仅易车", 2026, "风阻舍入"), "风阻系数(Cd)": "0.193"},
    {...row("仅汽车之家", 2026, "风阻真冲突"), "风阻系数(Cd)": "0.32"},
    {...row("仅易车", 2026, "风阻真冲突"), "风阻系数(Cd)": "0.326"},
    {...row("仅汽车之家", 2026, "风阻同位冲突"), "风阻系数(Cd)": "0.288"},
    {...row("仅易车", 2026, "风阻同位冲突"), "风阻系数(Cd)": "0.278"},
  ]);
  const dragSame = h.state.rows.find(r => r.车型名称.includes("风阻舍入"));
  assert.equal(dragSame["风阻系数(Cd)"], "0.1925");
  assert.equal(h.fieldNotes(dragSame).get("风阻系数(Cd)").status, "精度已核对");
  assert.equal(h.fieldNotes(h.state.rows.find(r => r.车型名称.includes("风阻真冲突"))).get("风阻系数(Cd)").status, "冲突");
  assert.equal(h.fieldNotes(h.state.rows.find(r => r.车型名称.includes("风阻同位冲突"))).get("风阻系数(Cd)").status, "冲突");

  // 7. 纯电续航(km): unlabeled PHEV/EREV 2-value pairs MUST stay flagged until verified cycle evidence restores them
  h.initializeRows([
    {...row("仅汽车之家", 2026, "插混双工况"), 能源类型: "插电式混合动力", "纯电续航(km)": "201|133"},
  ]);
  assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get("纯电续航(km)")));

  // 8. Unanimous >=2 direct providers supersede dissenting 来源未细分 legacy fact
  h.initializeRows([
    {...row("汽车之家+懂车帝", 2026, "旧值覆盖"), "整备质量(kg)": "2615"},
    {...row("仅懂车帝", 2026, "旧值覆盖"), "整备质量(kg)": "2680"},
    {...row("仅汽车之家", 2026, "旧值覆盖"), "整备质量(kg)": "2680"},
    {...row("汽车之家+懂车帝", 2026, "直源真冲突"), "整备质量(kg)": "2165"},
    {...row("仅懂车帝", 2026, "直源真冲突"), "整备质量(kg)": "2165"},
    {...row("仅汽车之家", 2026, "直源真冲突"), "整备质量(kg)": "2090"},
  ]);
  const legacyFixed = h.state.rows.find(r => r.车型名称.includes("旧值覆盖"));
  assert.equal(legacyFixed["整备质量(kg)"], "2680");
  assert.equal(h.fieldNotes(legacyFixed).get("整备质量(kg)").status, "多源一致（忽略未细分旧值）");
  assert.ok(h.fieldNotes(legacyFixed).get("整备质量(kg)").facts.some(f => f.source === "来源未细分"));
  assert.equal(h.fieldNotes(h.state.rows.find(r => r.车型名称.includes("直源真冲突"))).get("整备质量(kg)").status, "差异待核");
});
test("OEM trim verification resolves MG 07 doors/height, BYD Seal 06 EV disputed length, and Zeekr 007 height while rejecting tampered URLs", () => {
  const {hooks:h} = catalogueApp();
  const now = Math.floor(Date.now() / 1000);
  const sha = "d".repeat(64);
  h.state.trimFeeds = [{
    version: 1,
    documents: [
      {
        id: "mg:mg07", checked: now, sha256: sha, series: "MG 07", title: "MG 07", year: "2026",
        url: "https://www.saicmg.com/configure.html?vehicle=mg07",
        trims: [{ name: "纯电 610 旗舰版", price: "13.69", values: { "车门数(个)": "5", "高(mm)": "1485", "长(mm)": "4886", "轴距(mm)": "2825" } }],
      },
      {
        id: "byd:10056", checked: now, sha256: sha, series: "海豹06EV", title: "2027款海豹06EV", year: "",
        url: "https://www.byd.com/cn/parameter-comparison?goodsId=10056",
        trims: [{ name: "630旗舰型", price: "15.59", year: "2027", values: { "长(mm)": "4870", "宽(mm)": "1890", "高(mm)": "1495", "轴距(mm)": "2820", "整备质量(kg)": "1795", "前悬挂形式": "双球头麦弗逊独立悬架" } }],
      },
      {
        id: "zeekr:GMY_007__03", checked: now, sha256: sha, series: "极氪007", title: "焕新极氪007", year: "",
        url: "https://www.zeekrlife.com/config?modelYearCode=GMY_007__03&modelInfoId=5",
        trims: [{ name: "75度后驱 Max版", price: "20.39", year: "2026", values: { "长(mm)": "4858", "宽(mm)": "1900", "高(mm)": "1450", "轴距(mm)": "2928" } }],
      },
      {
        id: "byd:10099", checked: now, sha256: sha, series: "海豹06EV", title: "2027款海豹06EV", year: "",
        url: "https://evil.invalid/cn/parameter-comparison?goodsId=10099",
        trims: [{ name: "630旗舰型", price: "15.59", year: "2027", values: { "长(mm)": "9999" } }],
      },
    ],
  }];
  h.initializeRows([
    { ...row("懂车帝+汽车之家", 2026, "MG 07 2026款 纯电 610 旗舰版"), 品牌: "名爵", 车系: "MG 07", 能源类型: "纯电动", 官方指导价: "13.69万", "车门数(个)": "懂车帝:4|汽车之家:5", "高(mm)": "懂车帝:1478|汽车之家:1485", "长(mm)": "4886", "轴距(mm)": "2825" },
    { ...row("懂车帝+汽车之家", 2027, "海豹06 2027款 EV 630KM旗舰型"), 品牌: "比亚迪", 车系: "海豹06EV", 官方指导价: "15.59万", 能源类型: "纯电动", "长(mm)": "懂车帝:4720|汽车之家:4870", "宽(mm)": "懂车帝:1880|汽车之家:1890", "轴距(mm)": "2820", "整备质量(kg)": "懂车帝:1800|汽车之家:1795", "前悬挂形式": "易车:麦弗逊式独立悬架|汽车之家:双球节麦弗逊式独立悬架" },
    { ...row("汽车之家+易车", 2026, "2026款 715km 后驱Max版"), 品牌: "极氪", 车系: "极氪007", 官方指导价: "20.39万", 能源类型: "纯电动", "长(mm)": "4858", "宽(mm)": "1900", "高(mm)": "汽车之家:1450|易车:1460", "轴距(mm)": "2928" },
  ]);
  const mg = h.state.rows.find(r => r["车系"] === "MG 07");
  assert.ok(mg);
  assert.equal(mg["车门数(个)"], "5");
  assert.equal(mg["高(mm)"], "1485");
  assert.ok(!h.flagged(h.fieldNotes(mg).get("车门数(个)")));
  assert.ok(!h.flagged(h.fieldNotes(mg).get("高(mm)")));

  const seal = h.state.rows.find(r => r["车系"] === "海豹06EV");
  assert.equal(seal["长(mm)"], "4870");
  assert.equal(seal["宽(mm)"], "1890");
  assert.equal(seal["整备质量(kg)"], "1795");
  assert.ok(!h.flagged(h.fieldNotes(seal).get("长(mm)")));
  assert.ok(!h.flagged(h.fieldNotes(seal).get("前悬挂形式")));

  const zk = h.state.rows.find(r => r["车系"] === "极氪007");
  assert.equal(zk["高(mm)"], "1450");
  assert.ok(!h.flagged(h.fieldNotes(zk).get("高(mm)")));

  h.state.trimFeeds = [{
    version: 1,
    documents: [{
      id: "byd:10099", checked: now, sha256: sha, series: "海豹06EV", title: "2027款海豹06EV", year: "",
      url: "https://evil.invalid/cn/parameter-comparison?goodsId=10099",
      trims: [{ name: "630旗舰型", price: "15.59", year: "2027", values: { "长(mm)": "4870", "宽(mm)": "1890", "轴距(mm)": "2820", "整备质量(kg)": "1795" } }],
    }],
  }];
  h.initializeRows([
    { ...row("懂车帝+汽车之家", 2027, "海豹06 2027款 EV 630KM旗舰型"), 品牌: "比亚迪", 车系: "海豹06EV", 官方指导价: "15.59万", 能源类型: "纯电动", "长(mm)": "懂车帝:4720|汽车之家:4870", "宽(mm)": "懂车帝:1880|汽车之家:1890", "轴距(mm)": "2820", "整备质量(kg)": "懂车帝:1800|汽车之家:1795" },
  ]);
  assert.ok(!h.fieldNotes(h.state.rows[0]).get("长(mm)")?.official);
  assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get("长(mm)")));
});

test("energy labels require matching motor, CLTC range and a single observed pair of weights", () => {
  const curb="整备质量(kg)",gross="满载质量(kg)",use="百公里耗电量(kWh/100km)";
  const a={number:"GD20260123123456661",brand:"测试牌",series:"测试车系",model:"ABC7000EV1",
    issued:"2026-01-01",batch:"401",rangeKm:"666",power:"240",curb:"1810",gross:"2310",consumption:"12.2",sha256:"e".repeat(64)};
  const b={...a,number:"GD20260123123456662",curb:"1850"};
  function check(entries,patch={}) {
    const {hooks:h}=catalogueApp();
    h.state.energyLabels={version:1,observedOn:"2026-02-01",records:entries};
    h.initializeRows([{...row("汽车之家+易车",2026,"666 后驱版"),品牌:"测试",车系:"测试车系",
      能源类型:"纯电动",驱动电机数:"单电机",驱动方式:"后置后驱","电动机总功率(kW)":"240",
      "后电动机最大功率(kW)":"240","纯电续航(km)":"CLTC:666",
      [curb]:"汽车之家:1810|易车:1975",[gross]:"汽车之家:2310|易车:2480",...patch}]);
    const r=h.state.rows[0], n=h.fieldNotes(r);
    return {r,n,flag:k=>h.flagged(n.get(k))};
  }
  const match=check([a,b]);
  assert.equal(match.r[curb],"1810");
  assert.equal(match.r[gross],"2310");
  assert.deepEqual([...match.n.get(curb).differingSources],["易车"]);
  assert.match(match.n.get(curb).checks[0],/1850\/2310/);
  assert.ok(check([a,b],{[curb]:"汽车之家:1810|易车:1850",[gross]:"2310"}).flag(curb));
  for (const patch of [{驱动电机数:"双电机"},{"纯电续航(km)":"WLTC:666"},{车型名称:"666纪念版"},
      {品牌:"另牌"},{"后电动机最大功率(kW)":"245"},{[gross]:"易车:2310|汽车之家:2480"}]) {
    assert.ok(check([a],patch).flag(curb));
  }
  assert.ok(check([a,a]).flag(curb));
  const power={[curb]:"1810",[gross]:"2310",[use]:"汽车之家:12.2|易车:12.4"};
  assert.equal(check([a],power).r[use],"12.2");
  assert.ok(check([a,{...b,curb:"1810",consumption:"12.4"}],power).flag(use));
});

test("handbook evidence binds declared battery, series and edition and preserves a custom wake word", () => {
  function check(capacity,year="2024") {
    const {hooks:h}=catalogueApp(December2026);
    const model="CSA7003DBEV9", numbers={"长(mm)":"5010","宽(mm)":"1960","轴距(mm)":"3100"};
    const manualEvidence={year,series:"智己L7",url:"https://www.immotors.com/website/manual?type=l7m2&articleBookId=25",
      sha256:"d".repeat(64),wakeWord:"Hello，智己",customizable:true,
      models:[{code:model,rangeKm:"700",batteryKWh:"90",bindingRow:140,
        bindingUrl:"https://app.sheitc.sh.gov.cn/res_base/sheitc_gov_cn_www/upload/cars/327133d66dd011f088c8fa163e8825cc.pdf#page=2",
        massPairs:[["2100","2500"],["2120","2520"]]}]};
    h.state.trimFeeds=[{version:1,documents:[{id:"im:l7",series:"智己L7",title:"智己L7",year:"",
      url:"https://www.immotors.com/website/vehicle_config/l7",checked:Math.floor(December2026.now()/1000),
      sha256:"b".repeat(64),manualEvidence,trims:[{name:"L7Max",price:"20",values:numbers}]}]}];
    h.state.energyLabels={version:1,observedOn:"2024-09-10",records:[{model,number:"GD20240411123456789",brand:"智己牌",
      series:"智己L7",rangeKm:"700",power:"250",issued:"2024-03-01",batch:"380",curb:"2100",gross:"2500",
      consumption:"13.5",sha256:"a".repeat(64)}]};
    h.initializeRows([{...row("汽车之家+易车",2024,"2024款 700km 后驱Max"),...numbers,品牌:"智己汽车",车系:"智己L7",
      "电池能量(kWh)":capacity,"电动机总功率(kW)":"250","后电动机最大功率(kW)":"250","纯电续航(km)":"CLTC:700",
      能源类型:"纯电动",驱动电机数:"单电机",驱动方式:"后置后驱",语音助手唤醒词:"汽车之家:你好，智己|易车:哈喽，智己"}]);
    return h.fieldNotes(h.state.rows[0]).get("语音助手唤醒词");
  }
  assert.equal(check("90").resolution.value,"Hello，智己");
  assert.equal(check("70").resolution,undefined);
  assert.equal(check("90","2023").resolution,undefined);
});

test("uncited old provider alternatives need both exact IDs, year, MSRP and explicit camera grades", () => {
  function check(patch={},change={}) {
    const {hooks:h}=catalogueApp(), dims={"长(mm)":"5010","轴距(mm)":"3000"};
    h.state.trimFeeds=[{version:1,documents:[{id:"xp:p7n",series:"小鹏P7",title:"小鹏P7参数配置表",year:"",
      url:"https://www.xiaopeng.com/p7n/configuration.html",checked:Math.floor(Date.now()/1000),sha256:"c".repeat(64),
      trims:[{name:"680Max",price:"20",values:dims,driverFeatures:{DSM:"●",OMS:"○",NGP:"●",...change}}]}]}];
    const core={series:"小鹏P7",name:"680 Max",price:"20",year:"2026",sha256:"b".repeat(64)};
    const radar={standard:"3",optional:[],graded:true};
    const ah={...core,id:"321",seriesId:"21",source:"汽车之家",readings:{"毫米波雷达数量":radar,
      "车内摄像头数量":{standard:"1",optional:["2"],graded:true}},
      url:"https://car-web-api.autohome.com.cn/car/param/getParamConf?mode=1&site=1&seriesid=21"};
    const dc={...core,id:"456",seriesId:"56",source:"懂车帝",readings:{"毫米波雷达数量":{...radar,graded:false}},
      url:"https://www.dongchedi.com/motor/car_page/v4/get_entity_json/?car_id_list=456",...patch};
    h.state.trimObservations={version:1,observedOn:"2026-01-01",records:[ah,dc]};
    h.initializeRows([{...row("汽车之家+懂车帝",2026,"小鹏P7 2026款 680 Max"),...dims,品牌:"小鹏汽车",车系:"小鹏P7",
      "车款ID_汽车之家":"321","车款ID_懂车帝":"456",毫米波雷达数量:"3|5",车内摄像头数量:"1个 / 2个"}]);
    const notes=h.fieldNotes(h.state.rows[0]);
    return [notes.get("毫米波雷达数量(个)"),notes.get("车内摄像头数量(个)")];
  }
  assert.equal(check()[0].resolution.value,"3");
  assert.deepEqual([...check()[1].presentation],["● 1","○ 2"]);
  for (const bad of [{year:"2025"},{id:"789"},{price:"21"},{name:"680 Ultra"},{url:"https://invalid.example/"}]) {
    assert.ok(check(bad).every(n=>!n.resolution));
  }
  assert.ok(!check({},{OMS:"●"})[1].resolution);
});

test("a vehicle-page ADS generation only complements a verified trim grade on the same model", () => {
  const field="辅助驾驶系统";
  function verdict(patch={},extra={}) {
    const {hooks:h}=catalogueApp();
    const dims={"长(mm)":"4830","宽(mm)":"1910","轴距(mm)":"2940"};
    h.state.trimFeeds=[{version:1,documents:[{id:"avatr:06",series:"阿维塔06",title:"阿维塔06配置表CN_20261015",
      url:"https://www.avatr.com/configuration?car=06",checked:Math.floor(Date.now()/1000),sha256:"f".repeat(64),
      assistGeneration:{value:"华为乾崑ADS5",url:"https://www.avatr.com/06",sha256:"b".repeat(64),...patch},
      trims:[{name:"Max增程版",drive:"单电机后驱",energy:"增程式",price:"20",
        values:{...dims,"CLTC纯电续航(km)":"230",[field]:"华为乾崑ADSMax"}}]}]}];
    h.initializeRows([{...row("汽车之家+易车",2026,"2026款 增程版 230km 后驱Max"),...dims,
      品牌:"阿维塔",车系:"阿维塔06",能源类型:"增程式",驱动方式:"后置后驱","纯电续航(km)":"CLTC:230",
      [field]:"汽车之家:华为乾崑ADS Max|易车:华为乾崑智驾 ADS 5",...extra}]);
    return h.fieldNotes(h.state.rows[0]).get(field);
  }
  assert.deepEqual([...verdict().presentation],["车款配置：华为乾崑ADSMax","车系代际：华为乾崑ADS5"]);
  assert.ok(!verdict({url:"https://www.avatr.com/07"}).resolution);
  assert.ok(!verdict({},{"纯电续航(km)":"WLTC:230"}).resolution);
  assert.ok(!verdict({},{[field]:"汽车之家:华为乾崑ADS Max|易车:华为乾崑ADS Pro"}).resolution);
});

test("manufacturer software, hardware and service roles stay separate, including distinct versions", () => {
  const {hooks:h}=catalogueApp();
  h.initializeRows([
    {...row("汽车之家+易车",2026,"互联样本"),品牌:"别克",车载智能系统:"汽车之家:至境 OS|易车:eConnect"},
    {...row("汽车之家+易车",2026,"感知样本"),品牌:"蔚来",辅助驾驶系统:"汽车之家:Aquila蔚来超感系统|易车:NOP"},
    {...row("汽车之家+易车",2026,"版本样本"),品牌:"蔚来",辅助驾驶系统:"汽车之家:Aquila蔚来超感系统|易车:NOP|懂车帝:NOP+"},
    {...row("汽车之家+易车",2026,"另一个系统"),品牌:"别克",车载智能系统:"汽车之家:至境 OS|易车:其它OS"}
  ]);
  const by=name=>h.state.rows.find(r=>r.车型名称===name);
  const display=(name,key)=>h.formatTableCellDisplayText(key,by(name)[key],by(name));
  assert.match(display("互联样本","车载智能系统"),/座舱系统：至境 OS[\s\S]*互联技术：eConnect/);
  assert.match(display("感知样本","辅助驾驶系统"),/感知系统：AQUILA[\s\S]*领航功能：NOP/);
  assert.ok(h.flagged(h.fieldNotes(by("版本样本")).get("辅助驾驶系统")));
  assert.ok(h.flagged(h.fieldNotes(by("另一个系统")).get("车载智能系统")));
});

test("instrument size duplicated in a center screen list needs a matching separate instrument and two sources", () => {
  const {hooks:h}=catalogueApp();
  const field="中控屏幕尺寸", gauge="仪表屏幕尺寸(英寸)";
  function read(instrument) {
    const car={...row("仅易车",2026,"纯电旗舰"),"跨源归并ID":"synthetic-display",能源类型:"纯电动"};
    h.initializeRows([{...car,车款ID:"123456",[gauge]:instrument,[field]:"35.4|15.6"},
      {...car,数据来源:"仅汽车之家",车款ID:"654321",[field]:"15.6英寸"}]);
    assert.equal(h.state.rows.length,1);
    return h.state.rows[0];
  }
  const matched=read("35.4");
  assert.equal(matched[field],"15.6");
  assert.equal(h.fieldNotes(matched).get(field).facts.length,3);
  assert.ok(h.flagged(h.fieldNotes(read("11.6")).get(field)));
});

test("official FAQ evidence stays qualified, bound to its series and out of numerical filters", () => {
  const key="风阻系数(Cd)", now=Math.floor(Date.now()/1000);
  const url="https://www.saicmg.com/faq/mg-mg88-design.html";
  const fact={field:key,value:"0.23",url,qualifier:"约",date:"2026-09-11",sha256:"d".repeat(64)};
  const source={...row("仅汽车之家",2026,"MG 88 2026款 旗舰版"),品牌:"名爵",车系:"MG 88",
    "长(mm)":"4880","宽(mm)":"1890","官方指导价":"16万"};
  function check(facts,patch={},seriesFactChecks) {
    const {hooks:h}=catalogueApp();
    h.state.trimFeeds=[{version:1,documents:[{
      id:"mg:mg88",title:"MG 88",series:"MG 88",year:"2026",checked:now,sha256:"a".repeat(64),
      url:"https://www.saicmg.com/configure.html?vehicle=mg88",seriesFacts:facts,seriesFactChecks,
      trims:[{name:"旗舰版",price:"16",values:{"长(mm)":"4880","宽(mm)":"1890"}}]
    }]}];
    h.initializeRows([{...source,...patch}]);
    const r=h.state.rows[0];
    return {h,r,n:h.fieldNotes(r).get(key)};
  }
  const {h,r,n}=check([fact]);
  assert.equal(n.status,"车企核实");
  assert.equal(n.official.url,url);
  assert.equal(r[key],undefined);
  assert.equal(h.formatTableCellDisplayText(key,r[key],r),"0.23");
  const cell=new FakeElement("td");
  h.renderFactCell(cell,"0.23",n,r,key,80);
  assert.equal(cell.dataset.fieldSource,"车企核实");
  assert.match(cell.title,/车系参考值为约0\.23/);
  const details=h.skuDetails(r,"旗舰版");
  details.open=true;details.dispatch("toggle");
  assert.ok(descendants(details).some(e=>e.tagName==="A" && e.href===url));
  assert.equal(check([fact],{[key]:"0.26"}).r[key],"0.26");
  assert.equal(check([fact],{},{[key]:now-600}).n.status,"车企核实");
  for (const stamp of [now-7*86400,now+600,undefined]) {
    assert.notEqual(check([fact],{},{[key]:stamp}).n?.status,"车企核实");
  }
  for (const facts of [[{...fact,url:url.replace("mg88","mg8")}],[{...fact,url:url.replace(".com/",".com.example/")}],
    [{...fact,value:"0.03"}],[fact,{...fact,value:"0.24"}]]) {
    assert.notEqual(check(facts).n?.status,"车企核实");
  }
  assert.notEqual(check([fact],{"官方指导价":"14万"}).n?.status,"车企核实");
});

test("verified cockpit chip and single motor readings settle only the matching scopes", () => {
  function project(patch={},values={}) {
    const {hooks:h}=catalogueApp();
    const dims={"长(mm)":"4900","宽(mm)":"1890","轴距(mm)":"2900"};
    h.state.trimFeeds=[{version:1,documents:[{
      id:"xp:p7n",checked:Math.floor(Date.now()/1000),sha256:"e".repeat(64),
      title:"小鹏P7参数配置表",series:"小鹏P7",year:"",
      url:"https://www.xiaopeng.com/p7n/configuration.html",
      trims:[{name:"715Pro",price:"20",values:{...dims,"车载智能芯片":"高通骁龙SA8295P","电动机总功率(kW)":"250",...values}}]
    }]}];
    h.initializeRows([{...row("汽车之家+易车",2026,"小鹏P7 2026款 715Pro"),...dims,品牌:"小鹏汽车",车系:"小鹏P7",
      能源类型:"纯电动",驱动电机数:"单电机",电机布局:"后置",驱动方式:"后置后驱",
      "车载智能芯片":"汽车之家:高通骁龙8295P|易车:图灵","电动机总功率(kW)":"250",
      "后电动机最大功率(kW)":"汽车之家:250|易车:160",...patch}]);
    const r=h.state.rows[0];
    return {r,h,n:h.fieldNotes(r)};
  }
  const chip="车载智能芯片",rear="后电动机最大功率(kW)";
  const {r,n}=project();
  assert.equal(r[chip],"高通骁龙8295P");
  assert.equal(n.get(chip).facts.length,2);
  assert.equal(r[rear],"250");
  assert.equal(n.get(rear).resolution.kind,"powertrain");
  assert.deepEqual(Array.from(n.get(rear).differingSources),["易车"]);
  for (const patch of [{驱动电机数:"双电机"},{电机布局:"前置"},{驱动方式:"四驱"},{"前电动机最大功率(kW)":"90"}]) {
    const {h,n}=project(patch);
    assert.ok(h.flagged(n.get(rear)));
  }
  const alt=project({},{"车载智能芯片":"高通8155","电动机总功率(kW)":"210"});
  assert.ok(alt.h.flagged(alt.n.get(chip)));
  assert.ok(alt.h.flagged(alt.n.get(rear)));
});

test("catalogue torque separates electric power and hybrid motor totals only with corroboration", () => {
  const field="最大扭矩(N·m)", geom={"长(mm)":"4910","宽(mm)":"1890","轴距(mm)":"2900"};
  function check(hybrid,patch={}) {
    const {hooks:h}=catalogueApp();
    const values=hybrid ? {"最大功率(kW)":"130",[field]:"230","前电动机最大扭矩(N·m)":"350"}
      : {"最大功率(kW)":"315",[field]:"670"};
    h.state.trimFeeds=[{version:1,documents:[{
      id:"mg:mg88",checked:Math.floor(Date.now()/1000),sha256:"e".repeat(64),title:"MG 88",series:"MG 88",
      year:"2026",url:"https://www.saicmg.com/configure.html?vehicle=mg88",
      trims:[{name:"旗舰",price:"20",values:{...geom,...values}}]
    }]}];
    h.initializeRows([{...row("汽车之家+易车",2026,"MG 88 2026款 旗舰"),...geom,品牌:"名爵",车系:"MG 88",
      能源类型:hybrid?"插电式混合动力":"纯电动","最大功率(kW)":values["最大功率(kW)"],
      [field]:hybrid?"易车:350|汽车之家:230":"易车:315|汽车之家:670",
      "电动机总功率(kW)":hybrid?"165":"315","电机最大扭矩(N·m)":hybrid?"350":"670",
      ...(hybrid?{"最大扭矩转速(rpm)":"2000-4000","前电动机最大扭矩(N·m)":"350","电动机总扭矩(N·m)":"350"}:{}),
      ...patch}]);
    const r=h.state.rows[0], n=h.fieldNotes(r).get(field);
    return {r,n,pending:h.flagged(n)};
  }
  const bev=check(false), hybrid=check(true);
  assert.equal(bev.r[field],"670");
  assert.deepEqual(Array.from(bev.n.differingSources),["易车"]);
  assert.equal(hybrid.r[field],"230");
  assert.equal(hybrid.r["电动机总扭矩(N·m)"],"350");
  assert.equal(hybrid.n.differingSources,undefined);
  assert.ok(check(false,{"电动机总功率(kW)":"295"}).pending);
  assert.ok(check(true,{"最大扭矩转速(rpm)":""}).pending);
  assert.ok(check(true,{"前电动机最大扭矩(N·m)":"380"}).pending);
});

test("IM generations require matching range, battery and drive, without equating cockpit and center screens", () => {
  const dims={"长(mm)":"4924","宽(mm)":"1960","轴距(mm)":"2950"};
  function verify(patch={}) {
    const {hooks:h}=catalogueApp();
    h.state.trimFeeds=[{version:1,documents:[{
      id:"im:l6m2",title:"智己L6",series:"智己L6",year:"",checked:Math.floor(Date.now()/1000),sha256:"e".repeat(64),
      url:"https://www.immotors.com/website/vehicle_config/l6m2",
      trims:[{price:"23",name:"高定限量版(76kWh)",drive:"超级后驱",values:{
        ...dims,"CLTC纯电续航(km)":"725","电池能量(kWh)":"76","车载智能芯片":"高通骁龙SA8295P","主驾驾舱屏尺寸(in)":"27.1"}}]
    }]}];
    h.initializeRows([{...row("汽车之家+易车",2026,"2026款 725km 后驱高定限量版"),...dims,品牌:"智己汽车",车系:"智己L6",
      能源类型:"纯电动",官方指导价:"23万",驱动方式:"后置后驱","纯电续航(km)":"CLTC:725","电池能量(kWh)":"76",
      车载智能芯片:"汽车之家:高通骁龙8295P|易车:高通骁龙8295",中控屏幕尺寸:"汽车之家:27.1英寸|易车:26.3英寸",...patch}]);
    const r=h.state.rows[0], notes=h.fieldNotes(r);
    assert.ok(h.flagged(notes.get("中控屏幕尺寸")));
    return [r["车载智能芯片"],notes.get("中控屏幕尺寸").relatedScreen?.value];
  }
  assert.deepEqual(verify(),["高通骁龙8295P","27.1"]);
  for (const difference of [{"电池能量(kWh)":"93"},{"纯电续航(km)":"CLTC:850"},{驱动方式:"双电机四驱"}]) {
    const [chip,screen]=verify(difference);
    assert.match(chip,/\|/);
    assert.equal(screen,undefined);
  }
});

test("field supplements match exact primary identities, retain conflicts and leave link counts intact", () => {
  const {hooks:h}=catalogueApp();
  const radius="最小转弯半径(m)", cost="6万公里保养总成本预估(元)";
  const dimensions={"长(mm)":"4430","宽(mm)":"1880","高(mm)":"1510","轴距(mm)":"2735"};
  const base={...row("汽车之家+懂车帝",2027,"示例5 2027款 500 Pro"),...dimensions,车系:"示例5",品牌:"示例汽车",
    车款ID_汽车之家:"123",懂车帝车型ID:"456",官方指导价:"10.58万"};
  const peer={...row("仅易车",2027,"27款 500Pro"),...dimensions,车系:"示例5",品牌:"示例汽车",
    车款ID_易车:"789",易车车型链接:"https://car.yiche.com/demo/m789/peizhi/",官方指导价:"10.58万"};
  const ref={source:"太平洋汽车",id:"101",seriesId:"321",series:"示例5",name:"500 Pro",year:"2027",
    price:"10.58",url:"https://price.pcauto.com.cn/sg321/config.html",observedOn:"2025-05-06",
    sha256:"d".repeat(64),dimensions,values:{[radius]:"5.17",[cost]:"5620"}};
  function init(refs,cars=[base]) {
    h.state.metricFeed={schema:1,records:refs};
    h.initializeRows(cars);
    return h.state.rows.find(r=>r.懂车帝车型ID==="456");
  }
  const hit=init([ref],[base,peer]);
  assert.equal(hit[radius],5.17);
  assert.equal(hit.交叉核验,"双源核验");
  assert.equal(h.fieldNotes(hit).get(radius).supplementFilled,true);
  const td=new FakeElement("td");
  h.renderFactCell(td,"5.17",h.fieldNotes(hit).get(radius),hit,radius,65);
  assert.equal(td.dataset.fieldSource,"太平洋汽车");
  assert.match(td.title,/单源提供 · 太平洋汽车/);
  const cond=h.state.config.conditions.find(c=>c.id==="turning_radius");
  h.state.rangeFilters.turning_radius={min:"",max:"5.1"};
  assert.equal(h.conditionMatches(hit,cond),false);
  h.state.rangeFilters.turning_radius.max="5.17";
  assert.equal(h.conditionMatches(hit,cond),true);
  for (const patch of [{year:"2026"},{name:"500 Max"},{price:"10.88"},{sha256:""},
    {url:"https://pcauto.com.cn/sg321/config.html"},{url:"https://price.pcauto.com.cn/sg322/config.html"},
    {dimensions:{"高(mm)":"1590"}},{values:{[radius]:"5.17/5.48"}},{values:{[radius]:"0"}}]) {
    assert.equal(init([{...ref,...patch}])[radius],undefined);
  }
  assert.equal(init([ref,ref])[radius],undefined);
  assert.equal(init([ref],[{...base,官方指导价:"10.58万|10.580万"}])[radius],5.17);
  assert.equal(init([ref],[{...base,官方指导价:"10.58万|10.59万"}])[radius],undefined);
  const bodyOnly={...ref,dimensions:{"长(mm)":"4430","宽(mm)":"1880","高(mm)":"1510"}};
  assert.equal(init([bodyOnly],[base,peer])[radius],5.17);
  assert.equal(init([{...ref,dimensions:{"长(mm)":"4430"}}],[base,peer])[radius],undefined);
  assert.equal(init([ref],[{...base,最小转弯半径:"5.9m"}])[radius],5.9);
  assert.equal(Number(init([ref],[{...base,[cost]:0}])[cost]),0);
  const dcd={...ref,source:"懂车帝",id:"456",url:"https://www.dongchedi.com/auto/params-carIds-456"};
  assert.equal(init([{...dcd,id:"987",url:"https://www.dongchedi.com/auto/params-carIds-987"}])[radius],undefined);
  const conflict=init([dcd,{...ref,values:{[radius]:"5.7"}}]);
  assert.ok(h.flagged(h.fieldNotes(conflict).get(radius)));
  assert.deepEqual(Array.from(conflict[radius]).sort(),[5.17,5.7]);
  const held={...base,[radius]:"5.17"};
  const sources=car=>Array.from(h.fieldNotes(car).get(radius).facts,f=>f.source).sort();
  const confirmed=init([dcd,{...ref,values:{[radius]:"5.170"}}],[held]);
  assert.deepEqual(sources(confirmed),["来源未细分","懂车帝","太平洋汽车"].sort());
  const disputed=init([dcd,{...ref,values:{[radius]:"5.7"}}],[held]);
  assert.equal(Number(disputed[radius]),5.17);
  assert.deepEqual(sources(disputed),["来源未细分"]);
  assert.ok(h.fieldNotes(disputed).get(radius).checks.some(s=>s.includes("5.7") && s.includes("待核")));
  assert.ok(h.fieldNotes(disputed).get(radius).checkLinks.includes(ref.url));
  const verified=init([dcd,ref]);
  const both=new FakeElement("td");
  h.renderFactCell(both,"5.17",h.fieldNotes(verified).get(radius),verified,radius,65);
  assert.equal(both.dataset.fieldSource,"多源一致");
  const archived={...ref,day:ref.observedOn,features:{远程启动:"●"},profile:{"整备质量(kg)":"1695"}};
  h.state.conditionProfiles={version:1,records:[archived]};
  for (const supplements of [[dcd],[ref,dcd],[dcd,ref]]) {
    const joined=init(supplements);
    assert.deepEqual(sources(joined),["太平洋汽车","懂车帝"].sort());
    assert.equal(joined[radius],5.17);
    assert.equal(joined.交叉核验,"双源核验");
    assert.equal(h.fieldNotes(joined).get(radius).supplements.length,2);
  }
  assert.deepEqual(sources(init([ref])),["太平洋汽车"]);
  const relisted=init([{...ref,values:{[radius]:"5.6"}}]);
  assert.ok(h.flagged(h.fieldNotes(relisted).get(radius)));
  assert.deepEqual([...new Set(sources(relisted))],["太平洋汽车"]);
  const different=init([{...dcd,values:{[radius]:"5.7"}}]);
  assert.ok(h.flagged(h.fieldNotes(different).get(radius)));
  assert.deepEqual(Array.from(different[radius]).sort(),[5.17,5.7]);
  const primary={...held,数据来源:"仅汽车之家",懂车帝车型ID:""};
  h.initializeRows([primary]);
  assert.deepEqual(sources(h.state.rows[0]),["太平洋汽车","汽车之家"].sort());
  h.initializeRows([{...primary,[radius]:"5.19"}]);
  assert.deepEqual(sources(h.state.rows[0]),["汽车之家"]);
  assert.equal(Number(h.state.rows[0][radius]),5.19);
  const otherSeats={...base,"座位数(个)":"5"};
  h.state.conditionProfiles={version:1,records:[{...archived,profile:{"座位数(个)":"7"}}]};
  h.state.catalogueFeed={version:1,observedOn:ref.observedOn,records:[ref]};
  assert.equal(init([ref],[otherSeats])[radius],undefined);
  assert.deepEqual(sources(init([ref,dcd],[otherSeats])),["懂车帝"]);
});

test("comparison page measurements bind to exact DCD trims and participate in radius filtering", () => {
  const {hooks:h}=catalogueApp(December2026), field="最小转弯半径(m)";
  const saved=JSON.parse(fs.readFileSync(path.join(__dirname,"../docs/trim-observations.json"),"utf8"));
  const feed={...saved.comparisonPages,observedOn:"2025-12-27"};
  h.state.trimObservations={comparisonPages:feed};
  const cars=feed.records.filter(x=>["91486","257036"].includes(x.id)).map(x=>({
    ...row("汽车之家+懂车帝",+x.year,x.series+" "+x.year+"款 "+x.name),车系:x.series,车系ID:x.seriesId,
    车款ID_汽车之家:x.id==="91486"?"66834":"76791",懂车帝车型ID:x.id,官方指导价:x.price+"万"
  }));
  h.initializeRows(cars);
  const condition=h.state.config.conditions.find(c=>c.id==="turning_radius");
  for (const [series,expected] of [["智己L7",5.4],["小鹏P7",5.95]]) {
    const car=h.state.rows.find(c=>c.车系===series), note=h.fieldNotes(car).get(field), td=new FakeElement("td");
    assert.equal(car[field],expected);
    assert.equal(h.conditionMatches(car,condition),expected<=5.7);
    assert.equal(note.facts.length,1);
    assert.ok(note.checkLinks[0].includes(car.懂车帝车型ID));
    h.renderFactCell(td,String(car[field]),note,car,field,70);
    assert.equal(td.dataset.fieldSource,"懂车帝");
    assert.match(td.title,/单源提供 · 懂车帝/);
  }
  const p7=cars.find(r=>r.车系==="小鹏P7");
  for (const patch of [{车型名称:"750 四驱鹏翼 Ultra"},{年款:"2024"},{官方指导价:"30万"},{车系ID:"999"}]) {
    h.initializeRows([{...p7,...patch}]);
    assert.equal(h.state.rows[0][field],undefined);
  }
  for (const [raw, label] of [["汽车之家:5.95","多源一致"],["懂车帝:5.7","懂车帝"],["汽车之家:6.1","冲突"]]) {
    h.initializeRows([{...p7,最小转弯半径:raw}]);
    const r=h.state.rows[0], note=h.fieldNotes(r).get(field), td=new FakeElement("td");
    h.renderFactCell(td,String(r[field]),note,r,field,70);
    if (label==="冲突") { assert.ok(h.flagged(note)); }
    else { assert.equal(td.dataset.fieldSource,label); }
    if (label==="懂车帝") { assert.equal(r[field],5.7); }
  }
  feed.records=feed.records.concat(feed.records);
  h.initializeRows([p7]);
  assert.equal(h.state.rows[0][field],undefined);
});

test("laser edition labels keep powertrain and chip variants distinct", () => {
  const {hooks:h}=catalogueApp(), field="车载智能芯片";
  h.state.trimFeeds=[{version:1,documents:[{
    id:"deep:L06",checked:Math.floor(Date.now()/1000),sha256:"e".repeat(64),
    title:"深蓝L06参数配置表",series:"深蓝L06",year:"2027",
    url:"https://deepal.com.cn/car/configuration?car=L06&source=1&sort=1",
    trims:[{name:"680Ultra+激光",price:"18",values:{"最小转弯半径(m)":"5.8","长(mm)":"4810","宽(mm)":"1890"}}]
  }]}];
  const car={...row("汽车之家+易车",2027,"深蓝L06 2027款 680Ultra+激光版"),品牌:"深蓝汽车",车系:"深蓝L06",
    能源类型:"纯电动",官方指导价:"18万","长(mm)":"4810","宽(mm)":"1890"};
  h.initializeRows([{...car,[field]:"汽车之家:高通骁龙8295|易车:高通骁龙8295*2"}]);
  assert.equal(h.state.rows[0]["最小转弯半径(m)"],"5.8");
  assert.equal(h.state.rows[0][field],"高通骁龙8295*2");
  for (const reading of ["易车:5.8m","汽车之家:6.1"]) {
    h.initializeRows([{...car,最小转弯半径:reading}]);
    const radius="最小转弯半径(m)", actual=h.state.rows[0], note=h.fieldNotes(actual).get(radius);
    assert.equal(Number(actual[radius]),5.8);
    assert.equal(note.facts[0].text,reading.split(":")[1]);
    assert.equal(note.official.trimVerified,true);
    const td=new FakeElement("td");
    h.renderFactCell(td,"5.8",note,actual,radius,70);
    assert.equal(td.dataset.fieldSource,reading==="易车:5.8m" ? "多源一致" : "车企核实");
    const details=h.skuDetails(actual,actual.车型名称);
    details.open=true;details.dispatch("toggle");
    assert.ok(!descendants(details).some(x=>x.textContent.includes("多源一致")));
    assert.ok(descendants(details).some(x=>x.tagName==="A" && x.href===note.official.url));
  }
  for (const name of ["680Ultra激光版","680Ultra+版"]) {
    h.initializeRows([{...car,车型名称:name,[field]:"汽车之家:高通骁龙8295P|易车:高通骁龙8295*2"}]);
    assert.equal(h.state.rows[0]["最小转弯半径(m)"],undefined);
    assert.ok(h.flagged(h.fieldNotes(h.state.rows[0]).get(field)));
  }
});

test("official backfill populates only missing turning radius and drag coefficient from verified OEM trims", () => {
  const {hooks:h} = catalogueApp(December2026);
  const now = Math.floor(December2026.now() / 1000);
  const sha = "e".repeat(64);
  h.state.trimFeeds = [{
    version: 1,
    documents: [
      {
        id: "kia:ev5", checked: now, sha256: sha, series: "起亚EV5", title: "2024款EV5", year: "",
        url: "https://www.kia.cn/vehicles/ev5/specs/101/",
        trims: [{ year: "2024", modelId: "101", price: "18.48", name: "720 Land", values: { "最小转弯半径(m)": "5.87", "长(mm)": "4615", "宽(mm)": "1875", "轴距(mm)": "2750", "整备质量(kg)": "2040" } }],
      },
      {
        id: "im:l7", checked: now, sha256: sha, series: "智己L7", title: "智己L7", year: "",
        url: "https://www.immotors.com/website/vehicle_config/l7",
        trims: [{ year: "", modelId: "", price: "29.99", name: "L7 MAX 超长续航版", values: { "风阻系数(Cd)": "0.21", "长(mm)": "5108", "宽(mm)": "1960", "轴距(mm)": "3100" } }],
      },
    ],
  }];
  h.initializeRows([
    { ...row("懂车帝+汽车之家", 2024, "起亚EV5 2024款 720 Land"), 品牌: "起亚", 车系: "起亚EV5", 能源类型: "纯电动", 官方指导价: "18.48万", "长(mm)": "4615", "宽(mm)": "1875", "轴距(mm)": "2750" },
    { ...row("懂车帝+汽车之家", 2024, "2024款 708km 后驱Max 超长续航版"), 品牌: "智己汽车", 车系: "智己L7", 能源类型: "纯电动", 官方指导价: "29.99万", "长(mm)": "5108", "宽(mm)": "1960", "轴距(mm)": "3100" },
  ]);
  const ev5 = h.state.rows.find(r => r["车系"] === "起亚EV5");
  assert.equal(ev5["最小转弯半径(m)"], "5.87");
  assert.equal(h.fieldNotes(ev5).get("最小转弯半径(m)").resolution.kind, "official-backfill");
  assert.equal(ev5["整备质量(kg)"], undefined);

  const l7 = h.state.rows.find(r => r["车系"] === "智己L7");
  assert.equal(l7["风阻系数(Cd)"], "0.21");
  assert.equal(h.fieldNotes(l7).get("风阻系数(Cd)").resolution.kind, "official-backfill");
});

test("reconciliation resolves rounding, kW-Ps, resolution, engine shorthand, and semantic synonyms without erasing real conflicts", () => {
  const {hooks:h} = catalogueApp();
  h.initializeRows([
    {
      ...row("懂车帝+汽车之家+易车", 2026, "全能样本"),
      品牌: "长安启源", 车系: "长安启源A06", 能源类型: "纯电动", 官方指导价: "15万",
      "电池能量(kWh)": "汽车之家:64.315|易车:64.32",
      "最大功率(kW)": "160",
      "最大马力(Ps)": "汽车之家:218|易车:217",
      "中控屏幕分辨率": "汽车之家:2560x1440|易车:2.5K(2560×1440)",
      "发动机": "汽车之家:1.5T 156马力 L4|易车:增程器 156马力",
      "方向盘材质": "汽车之家:皮质|易车:仿皮",
      "备胎": "汽车之家:补胎工具|易车:无备胎",
      "辅助驾驶芯片": "懂车帝:高通SA8650P|汽车之家:高通骁龙8650P",
      "车载智能系统": "懂车帝:天域OS|汽车之家:天枢智能座舱|易车:SDA OS",
      "辅助驾驶系统": "懂车帝:天枢智能驾驶辅助|汽车之家:天枢领航Pro|易车:天枢领航Pro",
      "激光雷达型号": "汽车之家:RS-LiDAR M1|易车:RS-LiDAR-M1",
      "电芯品牌": "懂车帝:弗迪|汽车之家:比亚迪",
      "天窗类型": "汽车之家:不可开启全景天窗|易车:全景天幕",
      "厂商": "懂车帝:东风乘用车|汽车之家:奕派科技",
    },
    {
      ...row("懂车帝+汽车之家+易车", 2026, "真冲突样本"),
      品牌: "测试品牌", 车系: "测试车系", 能源类型: "纯电动", 官方指导价: "20万",
      "电池能量(kWh)": "汽车之家:101.7|易车:105.7",
      "最大功率(kW)": "160",
      "最大马力(Ps)": "汽车之家:220|易车:227",
      "中控屏幕分辨率": "汽车之家:2.5K|易车:3K(2880×1800)",
      "方向盘材质": "汽车之家:塑料|易车:真皮",
      "备胎": "汽车之家:无|易车:●",
      "天窗类型": "汽车之家:不可开启全景天窗|易车:可开启全景天窗",
    },
    {
      ...row("仅易车", 2026, "快充半开区间样本"),
      品牌: "别克", 车系: "别克至境L7", 能源类型: "纯电动", 官方指导价: "20万",
      "快充电量(%)": "10-80",
      "快充时间[h]": "0.19",
    },
    {
      ...row("仅汽车之家", 2026, "快充半开区间样本"),
      品牌: "别克", 车系: "别克至境L7", 能源类型: "纯电动", 官方指导价: "20万",
      "快充电量(%)": "10-80",
      "快充时间[min]": "12",
    },
    {
      ...row("仅易车", 2026, "快充真冲突样本"),
      品牌: "别克", 车系: "别克至境L7", 能源类型: "纯电动", 官方指导价: "20万",
      "快充电量(%)": "10-80",
      "快充时间[h]": "0.2",
      "快充时间[min]": "12",
    },
    {
      ...row("仅汽车之家", 2026, "快充真冲突样本"),
      品牌: "别克", 车系: "别克至境L7", 能源类型: "纯电动", 官方指导价: "20万",
      "快充电量(%)": "10-80",
      "快充时间[h]": "0.25",
      "快充时间[min]": "15",
    },
  ]);

  const ok = h.state.rows.find(r => r["车型名称"].includes("全能样本"));
  for (const col of ["电池能量(kWh)", "最大马力(Ps)", "中控屏幕分辨率", "发动机", "方向盘材质", "备胎", "辅助驾驶芯片", "车载智能系统", "辅助驾驶系统", "激光雷达型号", "电芯品牌", "天窗类型", "厂商"]) {
    assert.ok(!h.flagged(h.fieldNotes(ok).get(col)), `${col} should be resolved`);
  }
  assert.equal(ok["电池能量(kWh)"], "64.315");
  assert.equal(ok["方向盘材质"], "仿皮");
  assert.equal(ok["备胎"], "补胎工具");
  assert.equal(ok["发动机"], "1.5T 156马力 L4");
  assert.equal(ok["中控屏幕分辨率"], "2.5K(2560x1440)");

  const bad = h.state.rows.find(r => r["车型名称"].includes("真冲突样本"));
  for (const col of ["电池能量(kWh)", "最大马力(Ps)", "中控屏幕分辨率", "方向盘材质", "备胎", "天窗类型"]) {
    assert.ok(h.flagged(h.fieldNotes(bad).get(col)), `${col} real conflict must stay flagged`);
  }

  const chOk = h.state.rows.find(r => r["车型名称"].includes("快充半开区间样本"));
  assert.ok(!h.flagged(h.fieldNotes(chOk).get("快充时间[h]")));
  assert.ok(!h.flagged(h.fieldNotes(chOk).get("快充时间[min]")));

  const chBad = h.state.rows.find(r => r["车型名称"].includes("快充真冲突样本"));
  assert.ok(h.flagged(h.fieldNotes(chBad).get("快充时间[h]")));
  assert.ok(h.flagged(h.fieldNotes(chBad).get("快充时间[min]")));
});

test("Part B refinements resolve corroborated wide entry, NIO/BYD OS, parent-subsidiary cells, and integer Ps rounding", () => {
  const {hooks:h} = catalogueApp();
  h.initializeRows([
    {
      ...row("仅汽车之家", 2026, "极氪007无钥匙"),
      品牌: "极氪", 车系: "极氪007", 能源类型: "纯电动", 官方指导价: "20.39万",
      "无钥匙进入功能": "前排|全车",
      "无钥匙进入": "●",
    },
    {
      ...row("仅易车", 2026, "极氪007无钥匙"),
      品牌: "极氪", 车系: "极氪007", 能源类型: "纯电", 官方指导价: "20.39万",
      "无钥匙进入功能": "全车",
      "无钥匙进入": "●",
    },
    {
      ...row("懂车帝+汽车之家+易车", 2026, "蔚来ET5样本"),
      品牌: "蔚来", 车系: "蔚来ET5", 能源类型: "纯电动", 官方指导价: "29.8万",
      "车载智能系统": "懂车帝:SkyOS·天枢|易车:NT.Cedar S 雪松",
      "电芯品牌": "懂车帝:上汽时代|汽车之家:宁德时代",
    },
    {
      ...row("汽车之家+易车", 2026, "方程S样本"),
      品牌: "方程豹", 车系: "方程S", 能源类型: "纯电动", 官方指导价: "18.99万",
      "车载智能系统": "汽车之家:DiLink|易车:DiLink 150",
    },
    {
      ...row("懂车帝+汽车之家+易车", 2025, "小鹏P7马力样本"),
      品牌: "小鹏汽车", 车系: "小鹏P7", 能源类型: "纯电动", 官方指导价: "25万",
      "电动机总功率(kW)": "437",
      "电动机总马力(Ps)": "懂车帝:593|汽车之家:594",
    },
    {
      ...row("汽车之家+易车", 2026, "发动机舍入样本"),
      品牌: "测试", 车系: "测试车", 能源类型: "汽油", 官方指导价: "20万",
      "最大功率(kW)": "207",
      "发动机": "汽车之家:2.0T 281马力 L4|易车:2.0T 282马力 L4",
    },
  ]);

  const zk = h.state.rows.find(r => r["车型名称"].includes("极氪007无钥匙"));
  assert.ok(!h.flagged(h.fieldNotes(zk).get("无钥匙进入范围")));
  const et5 = h.state.rows.find(r => r["车型名称"].includes("蔚来ET5样本"));
  assert.ok(!h.flagged(h.fieldNotes(et5).get("车载智能系统")));
  assert.equal(et5["车载智能系统"], "NT.Cedar S 雪松");
  assert.ok(h.fieldNotes(et5).get("车载智能系统").presentation.includes("底层操作系统：SkyOS·天枢"));
  assert.ok(!h.flagged(h.fieldNotes(et5).get("电芯品牌")));
  assert.equal(et5["电芯品牌"], "宁德时代(时代上汽)");
  const fsRow = h.state.rows.find(r => r["车型名称"].includes("方程S样本"));
  assert.ok(!h.flagged(h.fieldNotes(fsRow).get("车载智能系统")));
  assert.equal(fsRow["车载智能系统"], "DiLink 150");
  const p7 = h.state.rows.find(r => r["车型名称"].includes("小鹏P7马力样本"));
  assert.ok(!h.flagged(h.fieldNotes(p7).get("电动机总马力(Ps)")));
  assert.equal(p7["电动机总马力(Ps)"], "594");
  const eng = h.state.rows.find(r => r["车型名称"].includes("发动机舍入样本"));
  assert.ok(!h.flagged(h.fieldNotes(eng).get("发动机")));
  assert.equal(eng["发动机"], "2.0T 281马力 L4");
});

test("brand normalization unifies bilingual/suffix/HIMA SPU cards and brand filter without merging distinct sub-brands", () => {
  const { hooks: h } = loadAppForTest();
  h.state.config = {
    conditions: [],
    reviewedEvidence: {
      seriesLabels: [["名爵", "MG07", "纯电动", "MG 07 EV"]],
    },
  };
  h.initializeRows([
    { ...row("仅懂车帝", 2026, "845 旗舰版"), 品牌: "MG", 车系: "MG 07 EV", 能源类型: "纯电动", 官方指导价: "15.99万" },
    { ...row("仅汽车之家", 2026, "MG 07 2026款 纯电 610 旗舰版"), 品牌: "名爵", 车系: "MG 07", 能源类型: "纯电动", 官方指导价: "13.69万" },
    { ...row("仅懂车帝", 2026, "M7 增程Max"), 品牌: "AITO", 车系: "问界M7", 能源类型: "增程式", 官方指导价: "24.98万" },
    { ...row("仅汽车之家", 2026, "M7 增程Ultra"), 品牌: "AITO问界", 车系: "问界M7", 能源类型: "增程式", 官方指导价: "28.98万" },
    { ...row("仅易车", 2026, "M7 增程Pro"), 品牌: "鸿蒙智行", 车系: "问界M7", 能源类型: "增程式", 官方指导价: "25.98万" },
    { ...row("仅懂车帝", 2026, "S9 Max"), 品牌: "享界", 车系: "享界S9", 能源类型: "纯电动", 官方指导价: "39.98万" },
    { ...row("仅易车", 2026, "S9 Ultra"), 品牌: "鸿蒙智行", 车系: "享界S9", 能源类型: "纯电动", 官方指导价: "44.98万" },
    { ...row("仅懂车帝", 2026, "超级V23 401"), 品牌: "iCAR", 车系: "iCAR超级V23", 能源类型: "纯电动", 官方指导价: "10.98万" },
    { ...row("仅易车", 2026, "超级V23 501"), 品牌: "iCAR汽车", 车系: "iCAR超级V23", 能源类型: "纯电动", 官方指导价: "13.98万" },
    { ...row("仅汽车之家", 2026, "雷斯特 标准版"), 品牌: "双龙", 车系: "雷斯特", 能源类型: "柴油", 官方指导价: "25.98万" },
    { ...row("仅易车", 2026, "雷斯特 豪华版"), 品牌: "KGM", 车系: "雷斯特", 能源类型: "柴油", 官方指导价: "27.98万" },
    { ...row("仅汽车之家", 2026, "太浩 经典版"), 品牌: "雪佛兰", 车系: "TAHOE太浩", 能源类型: "汽油", 官方指导价: "64.80万" },
    { ...row("仅汽车之家", 2026, "太浩 高地版"), 品牌: "道朗格", 车系: "TAHOE太浩", 能源类型: "汽油", 官方指导价: "72.80万" },
    { ...row("仅汽车之家", 2026, "育空 德纳利"), 品牌: "道朗格", 车系: "YUKON育空", 能源类型: "汽油", 官方指导价: "80.80万" },
    { ...row("仅懂车帝", 2027, "旅行者7 两驱Pro"), 品牌: "捷途", 车系: "捷途旅行者C-DM", 能源类型: "插电式混合动力", 官方指导价: "15.29万" },
    { ...row("仅汽车之家", 2026, "129km 探索"), 品牌: "捷途山海", 车系: "捷途旅行者C-DM", 能源类型: "插电式混合动力", 官方指导价: "15.99万" },
    { ...row("仅汽车之家", 2026, "X70 C-DM"), 品牌: "捷途", 车系: "捷途X70 C-DM", 能源类型: "插电式混合动力", 官方指导价: "14.99万" },
  ]);

  const groups = h.groupRowsBySeries(h.state.rows);
  const byName = new Map();
  for (const g of groups) {
    byName.set(g.name, (byName.get(g.name) || 0) + 1);
  }
  assert.equal(byName.get("MG 07"), 1, "MG and 名爵 must share one unified MG 07 SPU");
  assert.equal(byName.get("问界M7"), 1, "AITO/AITO问界/鸿蒙智行 must share one 问界M7 SPU");
  assert.equal(byName.get("享界S9"), 1, "享界 and 鸿蒙智行 must share one 享界S9 SPU");
  assert.equal(byName.get("iCAR超级V23"), 1, "iCAR and iCAR汽车 must share one SPU");
  assert.equal(byName.get("雷斯特"), 1, "KGM and 双龙 must share one SPU");
  assert.equal(byName.get("TAHOE太浩"), 1, "道朗格 TAHOE太浩 unifies with 雪佛兰 TAHOE太浩");
  assert.equal(byName.get("捷途旅行者"), 1, "捷途 捷途旅行者C-DM unifies with 捷途山海");
  assert.ok(groups.find(g => g.name === "YUKON育空").key.includes("|道朗格|"), "YUKON育空 stays under 道朗格");
  assert.ok(groups.find(g => g.name === "捷途X70").key.includes("|捷途|"), "捷途X70 C-DM stays under 捷途");

  const cards = h.renderCards(groups);
  const mgCard = cards[groups.findIndex(g => g.name === "MG 07")];
  assert.match(mgCard.meta, /品牌: 名爵MG(?!\/)/, "merged MG 07 card shows single bilingual brand");
  const m7Card = cards[groups.findIndex(g => g.name === "问界M7")];
  assert.match(m7Card.meta, /品牌: 赛力斯·问界(?!\/)/, "merged 问界M7 card shows single OEM-prefixed canonical brand");

  h.state.brand = "名爵";
  const mgFiltered = h.getFilteredRows();
  assert.equal(mgFiltered.length, 2, "brand filter 名爵 matches both MG and 名爵 rows");
});

test("round-2 reconciliation resolves power rounding, engine codes, steering adjustment, camera pixels, and OS/ADAS aliases while preserving genuine conflicts", () => {
  const { hooks: h } = loadAppForTest();
  h.state.config = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  h.initializeRows([
    {
      ...row("懂车帝+汽车之家+易车", 2026, "综合核对样本A"),
      品牌: "大众", 车系: "途昂", 能源类型: "汽油", 官方指导价: "30万",
      "最大功率(kW)": "懂车帝:84|汽车之家:84.4",
      "发动机型号": "懂车帝:2.0T 272马力 L4|汽车之家:DYN|易车:EA888-DYN",
      "方向盘调节": "懂车帝:上下|汽车之家:手动上下调节",
    },
    {
      ...row("仅汽车之家", 2026, "像素核对样本"),
      品牌: "红旗", 车系: "红旗天工05", 能源类型: "纯电动", 官方指导价: "15万",
      "跨源归并ID": "visible-f-v5:a1b2c3d4e5f6a1b2c3d4e5f6",
      "前方感知摄像头像素": "800万",
    },
    {
      ...row("仅易车", 2026, "像素核对样本"),
      品牌: "红旗", 车系: "红旗天工05", 能源类型: "纯电动", 官方指导价: "15万",
      "跨源归并ID": "visible-f-v5:a1b2c3d4e5f6a1b2c3d4e5f6",
      "前方感知摄像头像素[万]": "800×3",
    },
    {
      ...row("懂车帝+汽车之家", 2026, "发动机哨兵样本"),
      品牌: "广汽传祺", 车系: "传祺GS4", 能源类型: "汽油", 官方指导价: "12万",
      "发动机型号": "懂车帝:0.0|汽车之家:4A15J2",
      "最大功率(kW)": "懂车帝:223|汽车之家:223.6",
    },
    {
      ...row("懂车帝+汽车之家+易车", 2026, "智己系统样本"),
      品牌: "智己汽车", 车系: "智己L6", 能源类型: "纯电动", 官方指导价: "22万",
      "车载智能系统": "懂车帝:IM OS|易车:IM AIOS",
    },
    {
      ...row("懂车帝+汽车之家", 2026, "马自达智驾样本"),
      品牌: "马自达", 车系: "马自达CX-50行也", 能源类型: "汽油", 官方指导价: "16万",
      "辅助驾驶系统": "懂车帝:i-ACTIVESENSE|汽车之家:i-ACTIVSENSE",
      "发动机型号": "汽车之家:SQRF4J20C|易车:SQRF4J20",
    },
    {
      ...row("懂车帝+汽车之家", 2026, "版本名样本"),
      品牌: "宝骏", 车系: "宝骏云海EV", 能源类型: "纯电动", 官方指导价: "11万",
      "车载智能系统": "懂车帝:灵语座舱1.0|汽车之家:灵语座舱",
      "辅助驾驶系统": "懂车帝:灵眸智驾2.0 Max|汽车之家:灵眸智驾",
    },
    {
      ...row("懂车帝+汽车之家", 2026, "占位发动机样本A"),
      品牌: "测试", 车系: "测试车", 能源类型: "汽油", 官方指导价: "10万",
      "发动机型号": "懂车帝:0|汽车之家:T",
    },
    {
      ...row("懂车帝+汽车之家", 2026, "占位发动机样本B"),
      品牌: "测试", 车系: "测试车", 能源类型: "汽油", 官方指导价: "10万",
      "发动机型号": "懂车帝:0.0|汽车之家:无",
    },
  ]);

  const a = h.state.rows.find(r => r["车型名称"].includes("综合核对样本A"));
  assert.ok(!h.flagged(h.fieldNotes(a).get("最大功率(kW)")));
  assert.equal(a["最大功率(kW)"], "84.4");
  assert.ok(!h.flagged(h.fieldNotes(a).get("发动机型号")));
  assert.equal(a["发动机型号"], "EA888-DYN");
  assert.ok(!h.flagged(h.fieldNotes(a).get("方向盘调节")));
  assert.equal(a["方向盘调节"], "手动上下调节");
  const px = h.state.rows.find(r => r["车型名称"].includes("像素核对样本"));
  assert.ok(!h.flagged(h.fieldNotes(px).get("前方感知摄像头像素")));
  assert.equal(px["前方感知摄像头像素"], "800万×3");

  const b = h.state.rows.find(r => r["车型名称"].includes("发动机哨兵样本"));
  assert.ok(!h.flagged(h.fieldNotes(b).get("发动机型号")));
  assert.equal(b["发动机型号"], "4A15J2");
  assert.ok(h.flagged(h.fieldNotes(b).get("最大功率(kW)")), "223 vs 223.6 is not valid half-up rounding");

  const im = h.state.rows.find(r => r["车型名称"].includes("智己系统样本"));
  assert.ok(!h.flagged(h.fieldNotes(im).get("车载智能系统")));
  assert.equal(im["车载智能系统"], "IM AIOS");

  const mz = h.state.rows.find(r => r["车型名称"].includes("马自达智驾样本"));
  assert.ok(!h.flagged(h.fieldNotes(mz).get("辅助驾驶系统")));
  assert.equal(mz["辅助驾驶系统"], "i-ACTIVSENSE");
  assert.ok(h.flagged(h.fieldNotes(mz).get("发动机型号")), "SQRF4J20C vs SQRF4J20 must stay flagged");

  const bj = h.state.rows.find(r => r["车型名称"].includes("版本名样本"));
  assert.ok(!h.flagged(h.fieldNotes(bj).get("车载智能系统")));
  assert.equal(bj["车载智能系统"], "灵语座舱1.0");
  assert.ok(!h.flagged(h.fieldNotes(bj).get("辅助驾驶系统")));
  assert.equal(bj["辅助驾驶系统"], "灵眸智驾2.0 Max");

  const phA = h.state.rows.find(r => r["车型名称"].includes("占位发动机样本A"));
  assert.ok(h.flagged(h.fieldNotes(phA).get("发动机型号")), "0 vs T placeholder must remain flagged");
  const phB = h.state.rows.find(r => r["车型名称"].includes("占位发动机样本B"));
  assert.ok(h.flagged(h.fieldNotes(phB).get("发动机型号")), "0.0 vs 无 must remain flagged");
});

test("round-3 reconciliation resolves 8155/8155P, extended precision, hybrid Ps, charge-hour minute rounding, ADAS chips, NCM battery, and OS/ADAS aliases while preserving 8295/8295P and real conflicts", () => {
  const { hooks: h } = catalogueApp();
  h.initializeRows([
    {
      ...row("懂车帝+汽车之家+易车", 2026, "R3正向核对A"),
      品牌: "起亚", 车系: "起亚K3", 能源类型: "汽油", 官方指导价: "10万",
      "最大功率(kW)": "懂车帝:85(115Ps)|汽车之家:84.5|易车:84.5",
      "最大净功率(kW)": "懂车帝:224|易车:223.6",
      "最大扭矩(N·m)": "懂车帝:144|汽车之家:143.9|易车:144",
      "电池能量密度(Wh/kg)": "懂车帝:118.6|易车:118.58",
      "电能当量燃料消耗量(L/100km)": "懂车帝:1.54|易车:1.538",
      "WLTC综合油耗(L/100km)": "懂车帝:8.24|汽车之家:8.2",
      "系统综合功率(kW)": "246",
      "系统综合马力(Ps)": "汽车之家:334|易车:335",
      "快充电量(%)": "30-80",
      "快充时间[h]": "汽车之家:0.46|易车:0.47",
      "车载智能芯片": "懂车帝:高通骁龙8155|汽车之家:高通骁龙8155P|易车:高通骁龙SA8155P",
      "辅助驾驶芯片": "汽车之家:高通骁龙8650|易车:1颗 高通骁龙8650",
      "电池类型": "懂车帝:三元锂电池|汽车之家:镍钴锰酸锂电池|易车:镍钴锰电池",
    },
    {
      ...row("懂车帝+汽车之家+易车", 2026, "R3正向核对B"),
      品牌: "零跑汽车", 车系: "零跑D19", 能源类型: "纯电动", 官方指导价: "20万",
      "车载智能系统": "懂车帝:Leapmotor OS|易车:LEAP OS",
      "辅助驾驶芯片": "汽车之家:英伟达 Drive AGX Thor|易车:1颗 英伟达 Drive AGX Thor",
      "辅助驾驶系统": "懂车帝:华为乾崑ADS|易车:华为乾崑智驾 ADS 5 Max 超阶版",
    },
    {
      ...row("懂车帝+汽车之家+易车", 2026, "R3正向核对C"),
      品牌: "吉利银河", 车系: "银河A7", 能源类型: "插电式混合动力", 官方指导价: "12万",
      "辅助驾驶芯片": "懂车帝:NVIDIA DRIVE Orin|汽车之家:英伟达 Drive Orin",
      "辅助驾驶系统": "懂车帝:千里浩瀚H3|汽车之家:千里浩瀚",
    },
    {
      ...row("懂车帝+汽车之家+易车", 2026, "R3正向核对D"),
      品牌: "比亚迪", 车系: "宋L EV", 能源类型: "纯电动", 官方指导价: "18万",
      "辅助驾驶芯片": "汽车之家:地平线征程J6B|易车:1颗 地平线征程6B",
      "辅助驾驶系统": "懂车帝:DiPilot|汽车之家:DiPilot 300",
    },
    {
      ...row("懂车帝+汽车之家", 2026, "R3正向核对E"),
      品牌: "凯迪拉克", 车系: "锐歌", 能源类型: "纯电动", 官方指导价: "30万",
      "辅助驾驶系统": "懂车帝:Super Cruise超级辅助驾驶系统|汽车之家:Super Cruise",
    },
    {
      ...row("懂车帝+汽车之家+易车", 2026, "R3真冲突守卫A"),
      品牌: "乐道", 车系: "乐道L90", 能源类型: "纯电动", 官方指导价: "25万",
      "车载智能芯片": "懂车帝:高通骁龙8295|汽车之家:高通骁龙8295P",
      "辅助驾驶芯片": "懂车帝:高通骁龙8650|易车:高通骁龙8650P",
      "系统综合功率(kW)": "500",
      "系统综合马力(Ps)": "汽车之家:680|易车:782",
      "快充电量(%)": "30-80",
      "快充时间[h]": "汽车之家:0.24|易车:0.25",
      "电池类型": "汽车之家:磷酸锰铁锂电池|易车:磷酸铁锂电池",
      "辅助驾驶系统": "懂车帝:DiPilot 100|汽车之家:DiPilot 300",
    },
    {
      ...row("懂车帝+汽车之家", 2026, "R3真冲突守卫B"),
      品牌: "测试", 车系: "测试车", 能源类型: "纯电动", 官方指导价: "15万",
      "快充电量(%)": "30-80",
      "快充时间[h]": "汽车之家:0.46|易车:0.47",
      "快充时间[min]": "30",
      "最大功率(kW)": "懂车帝:84(115Ps)|汽车之家:84.5",
      "辅助驾驶系统": "懂车帝:千里浩瀚H3|汽车之家:千里浩瀚H5",
    },
  ]);

  const a = h.state.rows.find(r => r["车型名称"].includes("R3正向核对A"));
  for (const col of [
    "最大功率(kW)", "最大净功率(kW)", "最大扭矩(N·m)", "电池能量密度(Wh/kg)",
    "电能当量燃料消耗量(L/100km)", "综合油耗(L/100km)", "系统综合马力(Ps)",
    "快充时间[h]", "车载智能芯片", "辅助驾驶芯片", "电池类型"
  ]) {
    assert.ok(!h.flagged(h.fieldNotes(a).get(col)), `${col} should be resolved`);
  }
  assert.equal(a["最大功率(kW)"], "84.5");
  assert.equal(a["电池能量密度(Wh/kg)"], "118.58");
  assert.equal(a["综合油耗(L/100km)"], "WLTC:8.24");
  assert.equal(a["系统综合马力(Ps)"], "334");
  assert.equal(a["快充时间[h]"], "0.47");
  assert.equal(a["辅助驾驶芯片"], "1颗 高通骁龙8650");
  assert.equal(a["电池类型"], "镍钴锰酸锂电池");

  const b = h.state.rows.find(r => r["车型名称"].includes("R3正向核对B"));
  assert.ok(!h.flagged(h.fieldNotes(b).get("车载智能系统")));
  assert.equal(b["车载智能系统"], "Leapmotor OS");
  assert.ok(!h.flagged(h.fieldNotes(b).get("辅助驾驶芯片")));
  assert.equal(b["辅助驾驶芯片"], "1颗 英伟达 Drive AGX Thor");
  assert.ok(!h.flagged(h.fieldNotes(b).get("辅助驾驶系统")));
  assert.equal(b["辅助驾驶系统"], "华为乾崑智驾 ADS 5 Max 超阶版");

  const c = h.state.rows.find(r => r["车型名称"].includes("R3正向核对C"));
  assert.ok(!h.flagged(h.fieldNotes(c).get("辅助驾驶芯片")));
  assert.equal(c["辅助驾驶芯片"], "NVIDIA DRIVE Orin");
  assert.ok(!h.flagged(h.fieldNotes(c).get("辅助驾驶系统")));
  assert.equal(c["辅助驾驶系统"], "千里浩瀚H3");

  const d = h.state.rows.find(r => r["车型名称"].includes("R3正向核对D"));
  assert.ok(!h.flagged(h.fieldNotes(d).get("辅助驾驶芯片")));
  assert.equal(d["辅助驾驶芯片"], "1颗 地平线征程6B");
  assert.ok(!h.flagged(h.fieldNotes(d).get("辅助驾驶系统")));
  assert.equal(d["辅助驾驶系统"], "DiPilot 300");

  const e = h.state.rows.find(r => r["车型名称"].includes("R3正向核对E"));
  assert.ok(!h.flagged(h.fieldNotes(e).get("辅助驾驶系统")));
  assert.equal(e["辅助驾驶系统"], "Super Cruise");

  const badA = h.state.rows.find(r => r["车型名称"].includes("R3真冲突守卫A"));
  for (const col of ["车载智能芯片", "辅助驾驶芯片", "系统综合马力(Ps)", "快充时间[h]", "电池类型", "辅助驾驶系统"]) {
    assert.ok(h.flagged(h.fieldNotes(badA).get(col)), `${col} real conflict must remain flagged`);
  }

  const badB = h.state.rows.find(r => r["车型名称"].includes("R3真冲突守卫B"));
  for (const col of ["快充时间[h]", "最大功率(kW)", "辅助驾驶系统"]) {
    assert.ok(h.flagged(h.fieldNotes(badB).get(col)), `${col} guarded mismatch must remain flagged`);
  }
});

test("round-4 reconciliation fixes displacement mL-in-L, turning-radius unit suffix, spare placement, CVT gears, seat material, luggage range, transmission, sunroof slash, and aliases while preserving real conflicts", () => {
  const { hooks: h } = catalogueApp();
  h.initializeRows([
    {
      ...row("懂车帝+汽车之家+易车", 2026, "R4正向核对A"),
      品牌: "长安启源", 车系: "长安启源E07", 能源类型: "插电式混合动力", 官方指导价: "20万",
      "排量(L)": "懂车帝:1.5|汽车之家:1499|易车:1.5",
      "最小转弯半径(m)": "懂车帝:5.7m|易车:5.67",
      "备胎放置方式": "懂车帝:隐藏式|汽车之家:后备厢内",
      "座椅材质": "汽车之家:仿皮|易车:皮质",
      "行李舱容积(L)": "懂车帝:380|汽车之家:380-1063",
      "变速箱类型": "懂车帝:1挡DHT|汽车之家:混合动力专用变速箱(DHT)",
      "换挡形式": "汽车之家:旋转式电子怀挡|易车:电子怀挡换挡",
      "电芯品牌": "汽车之家:宁德时代|易车:时代长安",
      "发动机特有技术": "懂车帝:e-VTC|汽车之家:e-VTC电动连续可变气门正时",
      "前方感知摄像头": "汽车之家:单目x3|易车:三目",
      "零重力座椅": "汽车之家:第二排（右侧）|易车:第二排右侧",
      "电池类型": "懂车帝:磷酸铁锂电池+三元锂电池|易车:三元锂电池 / 磷酸铁锂电池",
    },
    {
      ...row("懂车帝+汽车之家+易车", 2026, "R4正向核对B"),
      品牌: "丰田", 车系: "雷凌", 能源类型: "汽油", 官方指导价: "13万",
      "变速箱类型": "懂车帝:CVT无级变速(模拟10挡)|汽车之家:无级变速箱(CVT)|易车:CVT无级变速",
      "挡位数": "懂车帝:无级变速|汽车之家:10|易车:10",
      "行李舱容积(L)": "汽车之家:763-1759|易车:763—1759",
      "天窗类型": "不可开启全景天窗 / 分段式不可开启天窗",
    },
    {
      ...row("懂车帝+汽车之家", 2026, "R4正向核对C"),
      品牌: "奔驰", 车系: "奔驰EQB", 能源类型: "纯电动", 官方指导价: "35万",
      "厂商": "懂车帝:北京奔驰|易车:北京奔驰-EQ",
      "变速箱类型": "懂车帝:自动变速箱(AT)|汽车之家:手自一体变速箱(AT)",
      "天窗类型": "汽车之家:全景天窗|易车:可开启全景天窗",
    },
    {
      ...row("懂车帝+汽车之家+易车", 2026, "R4真冲突守卫"),
      品牌: "奔驰", 车系: "奔驰GLE", 能源类型: "汽油", 官方指导价: "70万",
      "排量(L)": "懂车帝:3.0|易车:2.0",
      "最小转弯半径(m)": "懂车帝:5.5m|易车:5.6",
      "备胎放置方式": "懂车帝:隐藏式|易车:底挂式",
      "座椅材质": "汽车之家:真皮|易车:仿皮",
      "行李舱容积(L)": "懂车帝:380|汽车之家:400-1063",
      "变速箱类型": "手自一体变速箱(AT)",
      "挡位数": "懂车帝:无级变速|汽车之家:9",
      "换挡形式": "汽车之家:电子挡把换挡|易车:机械挡把换挡",
      "天窗类型": "可开启全景天窗 / 不可开启全景天窗",
    },
  ]);

  const a = h.state.rows.find(r => r["车型名称"].includes("R4正向核对A"));
  for (const col of [
    "排量(L)", "最小转弯半径(m)", "备胎放置方式", "座椅材质", "行李舱容积(L)",
    "变速箱类型", "换挡形式", "电芯品牌", "发动机特有技术", "前方感知摄像头", "零重力座椅", "电池类型"
  ]) {
    assert.ok(!h.flagged(h.fieldNotes(a).get(col)), `${col} should be resolved`);
  }
  assert.equal(a["排量(L)"], "1.5");
  assert.equal(a["最小转弯半径(m)"], "5.67");
  assert.equal(a["座椅材质"], "仿皮");
  assert.equal(a["行李舱容积(L)"], "380-1063");
  assert.equal(a["变速箱类型"], "1挡DHT");
  assert.equal(a["换挡形式"], "旋转式电子怀挡");
  assert.equal(a["电芯品牌"], "宁德时代(时代长安)");
  assert.equal(a["发动机特有技术"], "e-VTC电动连续可变气门正时");

  const b = h.state.rows.find(r => r["车型名称"].includes("R4正向核对B"));
  for (const col of ["变速箱类型", "挡位数", "行李舱容积(L)", "天窗类型"]) {
    assert.ok(!h.flagged(h.fieldNotes(b).get(col)), `B:${col} should be resolved`);
  }
  assert.equal(b["挡位数"], "10");
  assert.equal(b["天窗类型"], "分段式不可开启天窗");

  const c = h.state.rows.find(r => r["车型名称"].includes("R4正向核对C"));
  for (const col of ["厂商", "变速箱类型", "天窗类型"]) {
    assert.ok(!h.flagged(h.fieldNotes(c).get(col)), `C:${col} should be resolved`);
  }
  assert.equal(c["厂商"], "北京奔驰");
  assert.equal(c["天窗类型"], "可开启全景天窗");

  const bad = h.state.rows.find(r => r["车型名称"].includes("R4真冲突守卫"));
  for (const col of ["排量(L)", "最小转弯半径(m)", "备胎放置方式", "座椅材质", "行李舱容积(L)", "挡位数", "换挡形式", "天窗类型"]) {
    assert.ok(h.flagged(h.fieldNotes(bad).get(col)), `real conflict ${col} must stay flagged`);
  }
});

test("Hongqi, Jetour, and Exeed OEM tables verify provenance, match trims, resolve expanded SPEC_LIMITS, and reject tampered URLs", () => {
  const { hooks: h } = catalogueApp();
  const now = Math.floor(Date.now() / 1000);
  const sha = "c".repeat(64);
  const feed = {
    version: 1,
    checked: now,
    documents: [
      {
        id: "hongqi:hs5",
        series: "红旗HS5",
        title: "红旗HS5",
        url: "https://hongqi.faw.cn/ParameterConfig/HS5",
        year: "",
        checked: now,
        sha256: sha,
        trims: [{
          name: "两驱旗韵Pro版",
          price: "17.68",
          year: "",
          drive: "前置前驱",
          values: {
            "长(mm)": "4785", "宽(mm)": "1905", "轴距(mm)": "2870",
            "整备质量(kg)": "1710", "接近角(°)": "18", "离去角(°)": "21",
            "最小离地间隙(mm)": "200",
          },
        }],
      },
      {
        id: "jetour:X70PLUS2024",
        series: "捷途X70 PLUS",
        title: "全新一代捷途X70PLUS",
        url: "https://www.jetour.com.cn/vehicles/X70PLUS2024/",
        year: "",
        checked: now,
        sha256: sha,
        trims: [{
          name: "精英版",
          price: "11.19",
          year: "",
          power: "1.5TCI-6DCT",
          values: {
            "长(mm)": "4749", "宽(mm)": "1900", "轴距(mm)": "2745",
            "满载质量(kg)": "2190", "接近角(°)": "20",
          },
        }],
      },
      {
        id: "exeed:lanyue_c_dm",
        series: "星途揽月C-DM",
        title: "星途揽月C-DM",
        url: "https://www.exeedcars.com/xt/lanyue_c_dm/config/",
        year: "",
        checked: now,
        sha256: sha,
        trims: [{
          name: "Max四驱-6座",
          price: "20.99",
          year: "",
          values: {
            "长(mm)": "5010", "宽(mm)": "1940", "轴距(mm)": "2900",
            "前电动机最大功率(kW)": "160", "后电动机最大功率(kW)": "230",
            "系统综合功率(kW)": "455",
          },
        }],
      },
      {
        id: "chery:tiggo8plusnew",
        series: "瑞虎8 PLUS",
        title: "全新瑞虎8PLUS配置",
        url: "https://www.chery.cn/m/vehicles/tiggo8plusnew/carconfig/",
        year: "",
        checked: now,
        sha256: sha,
        trims: [{
          name: "乘风版",
          price: "12.19",
          year: "",
          power: "鲲鹏290TGDI自动",
          values: {
            "长(mm)": "4730", "宽(mm)": "1860", "高(mm)": "1745", "轴距(mm)": "2710",
          },
        }],
      },
      {
        id: "hongqi:evil",
        series: "红旗H9",
        title: "红旗H9",
        url: "https://evil.invalid/ParameterConfig/H9",
        year: "",
        checked: now,
        sha256: sha,
        trims: [{ name: "豪华MAX", price: "32.98", year: "", values: { "长(mm)": "5137", "宽(mm)": "1904", "轴距(mm)": "3060", "整备质量(kg)": "999" } }],
      },
    ],
  };
  h.state.trimFeeds = [feed];
  h.initializeRows([
    {
      ...row("汽车之家+懂车帝", 2026, "红旗HS5 2026款 2.0T 两驱旗韵Pro版"),
      品牌: "红旗", 车系: "红旗HS5", 官方指导价: "17.68万",
      "长(mm)": "4785", "宽(mm)": "1905", "轴距(mm)": "2870",
      "整备质量(kg)": "汽车之家:1710|懂车帝:1735",
      "离去角(°)": "汽车之家:21|懂车帝:22",
      "最小离地间隙(mm)": "汽车之家:200|懂车帝:190",
    },
    {
      ...row("汽车之家+懂车帝", 2025, "捷途X70 PLUS 2025款 1.5T 6DCT 精英型5座"),
      品牌: "捷途", 车系: "捷途X70 PLUS", 官方指导价: "11.19万",
      "长(mm)": "4749", "宽(mm)": "1900", "轴距(mm)": "2745",
      "满载质量(kg)": "汽车之家:2190|懂车帝:2150",
    },
    {
      ...row("汽车之家+懂车帝", 2025, "星途揽月C-DM 2025款 180超长续航Max四驱 6座"),
      品牌: "星途", 车系: "星途揽月C-DM", 官方指导价: "20.99万",
      "长(mm)": "5010", "宽(mm)": "1940", "轴距(mm)": "2900",
      "后电动机最大功率(kW)": "汽车之家:230|懂车帝:225",
      "系统综合功率(kW)": "汽车之家:455|懂车帝:450",
    },
    {
      ...row("汽车之家+懂车帝", 2025, "瑞虎8 PLUS 2025款 290TGDI DCT乘风版"),
      品牌: "奇瑞", 车系: "瑞虎8 PLUS", 官方指导价: "12.19万",
      "长(mm)": "懂车帝:4730|汽车之家:4705", "宽(mm)": "1860", "高(mm)": "懂车帝:1745|汽车之家:1747", "轴距(mm)": "2710",
    },
    {
      ...row("汽车之家+懂车帝", 2026, "红旗H9 2026款 豪华MAX"),
      品牌: "红旗", 车系: "红旗H9", 官方指导价: "32.98万",
      "长(mm)": "5137", "宽(mm)": "1904", "轴距(mm)": "3060",
      "整备质量(kg)": "汽车之家:1875|懂车帝:1890",
    },
  ]);

  const hs5 = h.state.rows.find(r => r["车系"] === "红旗HS5");
  assert.equal(hs5["整备质量(kg)"], "1710");
  assert.equal(hs5["离去角(°)"], "21");
  assert.equal(hs5["最小离地间隙(mm)"], "200");
  assert.equal(h.fieldNotes(hs5).get("离去角(°)").status, "采用官网值");

  const jt = h.state.rows.find(r => r["车系"] === "捷途X70 PLUS");
  assert.equal(jt["满载质量(kg)"], "2190");
  assert.equal(h.fieldNotes(jt).get("满载质量(kg)").status, "采用官网值");

  const ex = h.state.rows.find(r => r["车系"] === "星途揽月C-DM");
  assert.equal(ex["后电动机最大功率(kW)"], "230");
  assert.equal(ex["系统综合功率(kW)"], "455");
  assert.equal(h.fieldNotes(ex).get("后电动机最大功率(kW)").status, "采用官网值");

  const ch = h.state.rows.find(r => r["车系"] === "瑞虎8 PLUS");
  assert.equal(ch["长(mm)"], "4730");
  assert.equal(ch["高(mm)"], "1745");
  assert.equal(h.fieldNotes(ch).get("长(mm)").status, "采用官网值");

  const evil = h.state.rows.find(r => r["车系"] === "红旗H9");
  assert.ok(h.flagged(h.fieldNotes(evil).get("整备质量(kg)")), "tampered OEM URL must be ignored");
});

test("round-5 reconciliation resolves price rounding, seat/mirror/lidar/steering/transmission/engine/warranty/screen-noise aliases while preserving genuine conflicts", () => {
  const { hooks: h } = catalogueApp();
  h.initializeRows([
    {
      ...row("懂车帝+汽车之家+易车", 2026, "大众ID3样本"),
      品牌: "大众", 车系: "大众ID.3", 能源类型: "纯电动",
      "官方指导价": "懂车帝:13.8388万|汽车之家:13.84万",
      "厂商": "懂车帝:大众安徽|汽车之家:大众汽车(安徽)|易车:大众汽车安徽",
      "前/后扶手": "汽车之家:前排|易车:第一排",
      "中央安全气囊": "汽车之家:前排|易车:第一排",
      "电动吸合车门": "汽车之家:前排|易车:第一排",
      "车内化妆镜": "懂车帝:副驾化妆镜|汽车之家:副驾驶",
      "零重力座椅": "汽车之家:副驾|易车:副驾驶",
      "USB/Type-C接口数量": "汽车之家:前排|易车:前排2个",
      "激光雷达品牌": "懂车帝:HESAI禾赛科技|汽车之家:禾赛科技",
      "环保标准": "懂车帝:国IV|汽车之家:国四",
      "前排座椅功能": "懂车帝:加热(主驾)|汽车之家:加热(仅驾驶位)",
      "变速箱类型": "汽车之家:自动(AT)|易车:自动变速箱(AT)",
      "进气形式": "懂车帝:机械+涡轮双增压|汽车之家:机械+涡轮增压",
      "发动机型号": "懂车帝:1.5129马力|汽车之家:FBL|易车:EA211-FBL",
      "后排液晶屏幕尺寸": "汽车之家:21.5英寸|易车:4K(3840×2160)",
    },
    {
      ...row("懂车帝+汽车之家+易车", 2026, "海狮宋Pro样本"),
      品牌: "比亚迪", 车系: "宋Pro DM", 能源类型: "插电式混合动力",
      "官方指导价": "懂车帝:7.999万|汽车之家:8.00万",
      "车内化妆镜": "懂车帝:主驾化妆镜|汽车之家:主驾位",
      "导航辅助驾驶": "懂车帝:高快领航|汽车之家:高速路段",
      "激光雷达品牌": "汽车之家:Innovusion图达通|易车:Seyond图达通",
      "前排座椅功能": "懂车帝:通风(主驾)|汽车之家:通风(仅驾驶位)",
      "变速箱类型": "懂车帝:AMT（组合10挡）|汽车之家:机械式自动变速箱(AMT)",
      "发动机特有技术": "懂车帝:VVT-i|汽车之家:VVT-iE,VVT-i",
      "发动机型号": "汽车之家:BHE15|易车:BHE15-EFZ",
      "首任车主电池组质保": "懂车帝:首任车主终身质保（责任免除条款以官方为准）|易车:非营运车：终身质保(年行驶里程≤3万公里)（责任免除条款以官方为准）",
    },
    {
      ...row("懂车帝+汽车之家+易车", 2026, "探索06单挡DHT样本"),
      品牌: "奇瑞", 车系: "探索06 C-DM", 能源类型: "插电式混合动力",
      "官方指导价": "懂车帝:461.6007万|汽车之家:461.601万|易车:461.60万",
      "变速箱类型": "懂车帝:1挡DHT|汽车之家:混合动力专用变速箱(DHT)",
      "挡位数": "懂车帝:1|汽车之家:无级变速",
      "发动机特有技术": "懂车帝:CVVT|汽车之家:CVVT连续可变正时系统和CVVL进气连续可变升程技术",
    },
    {
      ...row("懂车帝+汽车之家", 2026, "本田CRV涡轮样本"),
      品牌: "本田", 车系: "本田CR-V", 能源类型: "汽油", 官方指导价: "18.59万",
      "进气形式": "涡轮增压",
      "发动机特有技术": "懂车帝:VTEC|汽车之家:VTEC TURBO",
    },
    {
      ...row("懂车帝+易车", 2026, "iCAR后驱单电机样本"),
      品牌: "iCAR", 车系: "iCAR超级V23", 能源类型: "纯电动", 官方指导价: "10.98万",
      "电机布局": "后置",
      "电机类型": "懂车帝:永磁/同步|易车:后永磁同步",
    },
    {
      ...row("懂车帝+汽车之家", 2026, "启源厂商样本"),
      品牌: "长安启源", 车系: "长安Lumin", 能源类型: "纯电动", 官方指导价: "4.99万",
      "厂商": "懂车帝:长安启源|汽车之家:长安汽车",
    },
    {
      ...row("懂车帝+汽车之家", 2026, "蓝电厂商样本"),
      品牌: "蓝电", 车系: "蓝电E5 PLUS", 能源类型: "插电式混合动力", 官方指导价: "11.98万",
      "厂商": "懂车帝:赛力斯汽车|汽车之家:赛力斯蓝电汽车",
    },
    {
      ...row("懂车帝+汽车之家", 2026, "英力士厂商样本"),
      品牌: "英力士", 车系: "英力士掷弹兵", 能源类型: "汽油", 官方指导价: "80.80万",
      "厂商": "懂车帝:INEOS|汽车之家:英力士",
    },
    {
      ...row("懂车帝+汽车之家", 2026, "吉利几何厂商样本"),
      品牌: "吉利几何", 车系: "吉利几何E萤火虫", 能源类型: "纯电动", 官方指导价: "6.98万",
      "厂商": "懂车帝:吉利几何|汽车之家:吉利汽车·新能源",
    },
    {
      ...row("懂车帝+汽车之家", 2026, "真实冲突守护样本A"),
      品牌: "测试", 车系: "守护车A", 能源类型: "汽油",
      "官方指导价": "懂车帝:13.99万|汽车之家:14.99万",
      "零重力座椅": "汽车之家:副驾驶|易车:第一排",
      "USB/Type-C接口数量": "汽车之家:前排2个|易车:前排4个",
      "环保标准": "懂车帝:国IV|汽车之家:国VI",
      "转向类型": "汽车之家:电子电传助力|易车:线控转向",
      "变速箱类型": "3挡DHT",
      "挡位数": "懂车帝:1|汽车之家:无级变速",
      "进气形式": "自然吸气",
      "发动机特有技术": "懂车帝:VTEC|汽车之家:VTEC TURBO",
      "发动机型号": "懂车帝:1.5L 95马力 增程式|汽车之家:H15R|易车:H15RP",
      "驱动方式": "双电机四驱",
      "电机布局": "前+后",
      "电机类型": "懂车帝:永磁/同步|易车:后永磁同步",
      "后排液晶屏幕尺寸": "懂车帝:7|易车:14.2",
    },
    {
      ...row("懂车帝+汽车之家", 2026, "真实冲突守护样本B"),
      品牌: "测试", 车系: "守护车B", 能源类型: "汽油",
      "官方指导价": "懂车帝:13.84万|汽车之家:13.8万",
      "环保标准": "懂车帝:国VI|汽车之家:欧VI",
      "挡位数": "懂车帝:6|汽车之家:7",
      "发动机型号": "汽车之家:CA4GC20TD-31|易车:CA4GC20TD-38",
    },
  ]);

  const id3 = h.state.rows.find(r => r["车型名称"].includes("大众ID3样本"));
  for (const col of [
    "官方指导价", "厂商", "前/后扶手", "中央安全气囊", "电动吸合车门", "车内化妆镜", "零重力座椅",
    "USB/Type-C接口数量", "激光雷达品牌", "环保标准", "前排座椅功能", "变速箱类型",
    "进气形式", "发动机型号", "后排液晶屏幕尺寸",
  ]) {
    assert.ok(!h.flagged(h.fieldNotes(id3).get(col)), `${col} should resolve on ID3 sample`);
  }
  assert.equal(id3["官方指导价"], "13.8388万");
  assert.equal(id3["厂商"], "大众安徽");
  assert.equal(id3["USB/Type-C接口数量"], "前排2个");
  assert.equal(id3["激光雷达品牌"], "HESAI禾赛科技");
  assert.equal(id3["进气形式"], "机械+涡轮双增压");
  assert.equal(id3["发动机型号"], "EA211-FBL");
  assert.equal(id3["后排液晶屏幕尺寸"], "21.5英寸");

  const byd = h.state.rows.find(r => r["车型名称"].includes("海狮宋Pro样本"));
  for (const col of [
    "官方指导价", "车内化妆镜", "导航辅助驾驶", "激光雷达品牌", "前排座椅功能",
    "变速箱类型", "发动机特有技术", "发动机型号", "首任车主电池组质保",
  ]) {
    assert.ok(!h.flagged(h.fieldNotes(byd).get(col)), `${col} should resolve on BYD sample`);
  }
  assert.equal(byd["官方指导价"], "7.999万");
  assert.equal(byd["导航辅助驾驶"], "高速路段");
  assert.equal(byd["激光雷达品牌"], "Seyond图达通");
  assert.equal(byd["变速箱类型"], "AMT（组合10挡）");
  assert.equal(byd["发动机特有技术"], "VVT-iE,VVT-i");
  assert.equal(byd["发动机型号"], "BHE15-EFZ");
  assert.match(byd["首任车主电池组质保"], /非营运车年行驶里程≤3万公里/);

  const dht = h.state.rows.find(r => r["车型名称"].includes("探索06单挡DHT样本"));
  assert.equal(dht["官方指导价"], "461.6007万");
  assert.equal(dht["挡位数"], "1");
  assert.ok(!h.flagged(h.fieldNotes(dht).get("挡位数")));
  assert.ok(!h.flagged(h.fieldNotes(dht).get("发动机特有技术")));
  assert.equal(dht["发动机特有技术"], "CVVT连续可变正时系统和CVVL进气连续可变升程技术");

  const crv = h.state.rows.find(r => r["车型名称"].includes("本田CRV涡轮样本"));
  assert.ok(!h.flagged(h.fieldNotes(crv).get("发动机特有技术")));
  assert.equal(crv["发动机特有技术"], "VTEC TURBO");

  const icar = h.state.rows.find(r => r["车型名称"].includes("iCAR后驱单电机样本"));
  assert.ok(!h.flagged(h.fieldNotes(icar).get("电机类型")));
  assert.equal(icar["电机类型"], "后永磁同步");

  assert.equal(h.state.rows.find(r => r["车型名称"].includes("启源厂商样本"))["厂商"], "长安启源");
  assert.equal(h.state.rows.find(r => r["车型名称"].includes("蓝电厂商样本"))["厂商"], "赛力斯蓝电");
  assert.equal(h.state.rows.find(r => r["车型名称"].includes("英力士厂商样本"))["厂商"], "英力士");
  assert.equal(h.state.rows.find(r => r["车型名称"].includes("吉利几何厂商样本"))["厂商"], "吉利几何");

  const guardA = h.state.rows.find(r => r["车型名称"].includes("真实冲突守护样本A"));
  for (const col of [
    "官方指导价", "零重力座椅", "USB/Type-C接口数量", "环保标准", "转向类型",
    "挡位数", "发动机特有技术", "发动机型号", "电机类型", "后排液晶屏幕尺寸",
  ]) {
    assert.ok(h.flagged(h.fieldNotes(guardA).get(col)), `${col} must remain flagged on guardA`);
  }
  const guardB = h.state.rows.find(r => r["车型名称"].includes("真实冲突守护样本B"));
  for (const col of ["官方指导价", "环保标准", "挡位数", "发动机型号"]) {
    assert.ok(h.flagged(h.fieldNotes(guardB).get(col)), `${col} must remain flagged on guardB`);
  }
});

test("ARCFOX OEM trim table verifies provenance, backfills 前排座椅放平 for S3, and satisfies front_seat_flat filter while rejecting tampered URLs", () => {
  const { hooks: h } = catalogueApp();
  const now = Math.floor(Date.now() / 1000);
  const sha = "a".repeat(64);
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, "../config/filter_conditions.json"), "utf8"));
  h.state.config = cfg;
  h.state.trimFeeds = [{
    version: 1,
    checked: now,
    documents: [
      {
        id: "arcfox:s3",
        series: "极狐贝塔S3",
        title: "极狐贝塔S3",
        url: "https://www.arcfox.com.cn/deployment-ARCFOXS3.html",
        checked: now,
        sha256: sha,
        trims: [
          { name: "535MAX+换电版(整车购买)", price: "11.68", year: "", values: { "长(mm)": "4916", "宽(mm)": "1900", "高(mm)": "1480", "轴距(mm)": "2876", "前排座椅放平": "●" } },
          { name: "535MAX+换电版(电池租用)", price: "7.68", year: "", values: { "长(mm)": "4916", "宽(mm)": "1900", "高(mm)": "1480", "轴距(mm)": "2876", "前排座椅放平": "●" } },
          { name: "660荣耀版", price: "16.28", year: "", values: { "长(mm)": "4916", "宽(mm)": "1900", "高(mm)": "1480", "轴距(mm)": "2876", "前排座椅放平": "●" } },
        ],
      },
      {
        id: "arcfox:t5new",
        series: "极狐 阿尔法T5",
        title: "极狐 阿尔法T5",
        url: "https://evil.invalid/deployment-ARCFOXT5.html",
        checked: now,
        sha256: sha,
        trims: [
          { name: "1215睿享版", price: "11.98", year: "", values: { "长(mm)": "4760", "宽(mm)": "1936", "轴距(mm)": "2845", "前排座椅放平": "●" } },
        ],
      },
    ],
  }];
  h.initializeRows([
    {
      ...row("懂车帝+汽车之家+易车", 2026, "极狐贝塔S3 2026款 535 MAX+换电版（整车购买）"),
      品牌: "ARCFOX极狐", 车系: "极狐贝塔S3", 能源类型: "纯电动", 官方指导价: "11.68万",
      "长(mm)": "4916", "宽(mm)": "1900", "高(mm)": "1480", "轴距(mm)": "2876",
    },
    {
      ...row("汽车之家+易车", 2026, "极狐贝塔S3 2026款 535 MAX+换电版（电池租用）"),
      品牌: "ARCFOX极狐", 车系: "极狐贝塔S3", 能源类型: "纯电动", 官方指导价: "7.68万",
      "长(mm)": "4916", "宽(mm)": "1900", "高(mm)": "1480", "轴距(mm)": "2876",
    },
    {
      ...row("汽车之家+易车", 2026, "26款 改款 660荣耀版"),
      品牌: "ARCFOX极狐", 车系: "极狐贝塔S3", 能源类型: "纯电动", 官方指导价: "16.28万",
      "长(mm)": "4916", "宽(mm)": "1900", "高(mm)": "1480", "轴距(mm)": "2876",
    },
    {
      ...row("懂车帝+汽车之家", 2026, "增程版 1215 睿享版"),
      品牌: "ARCFOX极狐", 车系: "极狐 阿尔法T5", 能源类型: "增程式", 官方指导价: "11.98万",
      "长(mm)": "4760", "宽(mm)": "1936", "轴距(mm)": "2845",
    },
  ]);

  const s3Full = h.state.rows.find(r => r["车型名称"].includes("整车购买"));
  const s3Baas = h.state.rows.find(r => r["车型名称"].includes("电池租用"));
  const s3Glory = h.state.rows.find(r => r["车型名称"].includes("660荣耀版"));
  const t5Evil = h.state.rows.find(r => r["车系"] === "极狐 阿尔法T5");

  for (const r of [s3Full, s3Baas, s3Glory]) {
    assert.equal(r["前排座椅放平"], "●");
    const note = h.fieldNotes(r).get("前排座椅放平");
    assert.equal(note.status, "采用官网值");
    assert.equal(note.official.url, "https://www.arcfox.com.cn/deployment-ARCFOXS3.html");
    const check=h.capabilityVerdict(r,"front_seat_flat");
    assert.equal(check.status,"单源提供");
    assert.deepEqual([...check.sources],["车企"]);
    assert.equal(check.facts[0].proof.url,note.official.url);
  }
  assert.equal(h.capabilityVerdict(t5Evil,"front_seat_flat"),null);
  assert.equal(t5Evil["前排座椅放平"], undefined, "tampered ARCFOX URL must not backfill 前排座椅放平");

  // Enable ONLY front_seat_flat condition and confirm all 3 verified S3 trims pass!
  h.clearAllFilters();
  h.state.saleScope = "all";
  h.state.rangeFilters = {};
  h.state.featureFilters = { front_seat_flat: true };
  const filtered = h.getFilteredRows();
  assert.equal(filtered.length, 3);
  assert.ok(filtered.every(r => r["车系"] === "极狐贝塔S3"));
});

test("E-CVT rejects simulated 6-12 gear reconciliation and Exeed OEM matcher preserves EV vs REEV boundary", () => {
  const { hooks: h } = catalogueApp();
  const now = Math.floor(Date.now() / 1000);
  const sha = "d".repeat(64);
  h.state.trimFeeds = [{
    version: 1,
    checked: now,
    documents: [{
      id: "exeed:et",
      series: "星纪元 ET",
      title: "星纪元 ET",
      url: "https://www.exeedcars.com/xt/et/config/",
      year: "",
      checked: now,
      sha256: sha,
      trims: [{
        name: "纯电版 Max四驱",
        price: "22.98",
        year: "2025",
        values: { "长(mm)": "4955", "宽(mm)": "1975", "轴距(mm)": "3000", "系统综合功率(kW)": "353" },
      }],
    }],
  }];
  h.initializeRows([
    {
      ...row("懂车帝+汽车之家", 2025, "E-CVT真实冲突样本"),
      变速箱类型: "电子无级变速箱(E-CVT)",
      挡位数: "汽车之家:无级变速|懂车帝:10",
    },
    {
      ...row("懂车帝+汽车之家", 2025, "E-CVT单挡样本"),
      变速箱类型: "电子无级变速箱(E-CVT)",
      挡位数: "汽车之家:无级变速|懂车帝:1",
    },
    {
      ...row("汽车之家+懂车帝", 2025, "星纪元 ET 2025款 增程版 Max四驱"),
      品牌: "星途", 车系: "星纪元 ET", 能源类型: "增程式", 官方指导价: "22.98万",
      "长(mm)": "4955", "宽(mm)": "1975", "轴距(mm)": "3000",
      "系统综合功率(kW)": "汽车之家:345|懂车帝:340",
    },
  ]);

  const ecvtConflict = h.state.rows.find(r => r["车型名称"].includes("E-CVT真实冲突样本"));
  assert.ok(h.flagged(h.fieldNotes(ecvtConflict).get("挡位数")), "E-CVT must not accept simulated 10-gear conflict");

  const ecvtSingle = h.state.rows.find(r => r["车型名称"].includes("E-CVT单挡样本"));
  assert.equal(ecvtSingle["挡位数"], "1");
  assert.ok(!h.flagged(h.fieldNotes(ecvtSingle).get("挡位数")));

  const exReev = h.state.rows.find(r => r["车系"] === "星纪元 ET");
  assert.ok(h.flagged(h.fieldNotes(exReev).get("系统综合功率(kW)")), "Exeed pure-EV OEM trim must not overwrite REEV row");
});

test("conflicted gearbox blocks CVT gear reconciliation and Hongqi/Jetour/ARCFOX reject mismatched powertrain or energy", () => {
  const { hooks: h } = catalogueApp();
  const now = Math.floor(Date.now() / 1000);
  const sha = "e".repeat(64);
  h.state.trimFeeds = [{
    version: 1,
    checked: now,
    documents: [
      {
        id: "hongqi:hs5",
        series: "红旗HS5",
        title: "红旗HS5",
        url: "https://hongqi.faw.cn/ParameterConfig/HS5",
        checked: now,
        sha256: sha,
        trims: [{
          name: "两驱旗韵Pro版", price: "17.68", year: "", drive: "前置前驱",
          values: { "长(mm)": "4785", "宽(mm)": "1905", "轴距(mm)": "2870", "整备质量(kg)": "1710" },
        }],
      },
      {
        id: "jetour:X70PLUS2024",
        series: "捷途X70 PLUS",
        title: "全新一代捷途X70PLUS",
        url: "https://www.jetour.com.cn/vehicles/X70PLUS2024/",
        checked: now,
        sha256: sha,
        trims: [{
          name: "精英版", price: "11.19", year: "", power: "1.5TCI-6DCT",
          values: { "长(mm)": "4749", "宽(mm)": "1900", "轴距(mm)": "2745", "满载质量(kg)": "2190" },
        }],
      },
      {
        id: "arcfox:t5new",
        series: "极狐 阿尔法T5",
        title: "极狐 阿尔法T5",
        url: "https://www.arcfox.com.cn/deployment-ARCFOXT5.html",
        checked: now,
        sha256: sha,
        trims: [{
          name: "660MAX", price: "15.58", year: "",
          values: { "长(mm)": "4690", "宽(mm)": "1936", "轴距(mm)": "2845", "前排座椅放平": "●" },
        }],
      },
    ],
  }];
  h.initializeRows([
    {
      ...row("懂车帝+汽车之家", 2025, "变速箱冲突守护样本"),
      变速箱类型: "汽车之家:电子无级变速箱(E-CVT)|懂车帝:8挡手自一体(AT)",
      挡位数: "汽车之家:无级变速|懂车帝:1",
    },
    {
      ...row("汽车之家+懂车帝", 2026, "红旗HS5 2026款 2.0T 后驱旗韵Pro版"),
      品牌: "红旗", 车系: "红旗HS5", 官方指导价: "17.68万", 驱动方式: "前置后驱",
      "长(mm)": "4785", "宽(mm)": "1905", "轴距(mm)": "2870",
      "整备质量(kg)": "汽车之家:1710|懂车帝:1735",
    },
    {
      ...row("汽车之家+懂车帝", 2025, "捷途X70 PLUS 2025款 2.0T 8AT 精英型5座"),
      品牌: "捷途", 车系: "捷途X70 PLUS", 官方指导价: "11.19万",
      "长(mm)": "4749", "宽(mm)": "1900", "轴距(mm)": "2745",
      "满载质量(kg)": "汽车之家:2190|懂车帝:2150",
    },
    {
      ...row("汽车之家+懂车帝", 2025, "极狐 阿尔法T5 2025款 660MAX"),
      品牌: "ARCFOX极狐", 车系: "极狐 阿尔法T5", 能源类型: "增程式", 官方指导价: "15.58万",
      "长(mm)": "4690", "宽(mm)": "1936", "轴距(mm)": "2845",
    },
    {
      ...row("懂车帝+汽车之家", 2025, "CVT与6AT矛盾守护样本"),
      变速箱类型: "无级变速(CVT)",
      变速箱: "6AT",
      挡位数: "汽车之家:无级变速|懂车帝:10",
    },
    {
      ...row("懂车帝+汽车之家", 2025, "CVT与10挡DHT矛盾守护样本"),
      变速箱类型: "无级变速(CVT)",
      变速箱: "10挡DHT",
      挡位数: "汽车之家:无级变速|懂车帝:10",
    },
    {
      ...row("懂车帝+汽车之家", 2026, "极狐 阿尔法T5 2026款 660MAX"),
      品牌: "ARCFOX极狐", 车系: "极狐 阿尔法T5", 能源类型: "纯电动", 官方指导价: "15.58万",
      "长(mm)": "4690", "宽(mm)": "1936", "轴距(mm)": "2845",
      "前排座椅放平": "不支持",
    },
    {
      ...row("懂车帝", 2026, "天窗含否定冲突守护样本"),
      "天窗类型": "不可开启全景天窗 / 分段式不可开启天窗 / 无",
    },
  ]);

  const gbConflict = h.state.rows.find(r => r["车型名称"].includes("变速箱冲突守护样本"));
  assert.ok(h.flagged(h.fieldNotes(gbConflict).get("挡位数")), "conflicted gearbox must block CVT gear reconciliation");

  const cvt6at = h.state.rows.find(r => r["车型名称"].includes("CVT与6AT矛盾守护样本"));
  assert.ok(h.flagged(h.fieldNotes(cvt6at).get("挡位数")), "6AT in 变速箱 must block CVT gear reconciliation");

  const cvt10dht = h.state.rows.find(r => r["车型名称"].includes("CVT与10挡DHT矛盾守护样本"));
  assert.ok(h.flagged(h.fieldNotes(cvt10dht).get("挡位数")), "10挡DHT in 变速箱 must block CVT gear reconciliation");

  const hqRwd = h.state.rows.find(r => r["车系"] === "红旗HS5");
  assert.ok(h.flagged(h.fieldNotes(hqRwd).get("整备质量(kg)")), "Hongqi FWD OEM trim must not match RWD row");

  const jt20 = h.state.rows.find(r => r["车系"] === "捷途X70 PLUS");
  assert.ok(h.flagged(h.fieldNotes(jt20).get("满载质量(kg)")), "Jetour 1.5T 6DCT trim must not match 2.0T 8AT row");

  const afReev = h.state.rows.find(r => r["车系"] === "极狐 阿尔法T5" && r["能源类型"] === "增程式");
  assert.equal(afReev["前排座椅放平"], undefined, "ARCFOX unlabeled OEM trim must not match REEV row even without 增程 in title");

  const afNeg = h.state.rows.find(r => r["车系"] === "极狐 阿尔法T5" && r["能源类型"] === "纯电动");
  assert.equal(afNeg["前排座椅放平"], "不支持", "OEM backfill must never overwrite explicit negative evidence");

  const sunroofNeg = h.state.rows.find(r => r["车型名称"].includes("天窗含否定冲突守护样本"));
  assert.ok(h.flagged(h.fieldNotes(sunroofNeg).get("天窗类型")), "sunroof detail merge must preserve conflict when negative token is present");
});

test("card and table SKU naming stays uniform across powertrain-suffixed SPUs (MG 07 EV, DM-i, PHEV) without dropping multi-energy distinctions", () => {
  const { hooks: h, elements } = loadAppForTest();
  h.state.config = {
    conditions: [],
    reviewedEvidence: {
      seriesLabels: [["名爵", "MG07", "纯电动", "MG 07 EV"]],
    },
  };
  h.initializeRows([
    // MG 07 EV: merged rows carry 车系="MG 07 EV" + 车型名称="MG 07 2026款 纯电 ...";
    // unmerged pair (drive_mismatch) has 懂车帝 "610 旗舰版" and 汽车之家 "MG 07 2026款 纯电 610 旗舰版".
    { ...row("懂车帝+汽车之家", 2026, "MG 07 2026款 纯电 845 激光雷达版"), 品牌: "MG", 车系: "MG 07 EV", 能源类型: "纯电动", 官方指导价: "14.99万", 驱动方式: "前置前驱" },
    { ...row("懂车帝+汽车之家", 2026, "MG 07 2026款 纯电 650 舒享版"), 品牌: "MG", 车系: "MG 07 EV", 能源类型: "纯电动", 官方指导价: "11.69万", 驱动方式: "前置前驱" },
    { ...row("仅懂车帝", 2026, "610 旗舰版"), 品牌: "MG", 车系: "MG 07 EV", 能源类型: "纯电动", 官方指导价: "13.69万", 驱动方式: "后置后驱" },
    { ...row("仅汽车之家", 2026, "MG 07 2026款 纯电 610 旗舰版"), 品牌: "名爵", 车系: "MG 07", 能源类型: "纯电动", 官方指导价: "13.69万", 驱动方式: "前置前驱" },
    // MG 07 hybrid SPU (does NOT declare EV/PHEV in SPU name -> keeps 混动)
    { ...row("仅汽车之家", 2026, "MG 07 2026款 混动 245 舒享版"), 品牌: "名爵", 车系: "MG 07", 能源类型: "插电式混合动力", 官方指导价: "10.89万" },
    // Hyphenated DM-i series must never leave an orphan "i " prefix
    { ...row("懂车帝+汽车之家", 2025, "海狮05 DM-i 2025款 DM-i 75KM豪华型"), 品牌: "比亚迪", 车系: "海狮05DM", 能源类型: "插电式混合动力", 官方指导价: "11.28万" },
    // Cross-source powertrain alias (帕萨特PHEV vs 帕萨特插电混动)
    { ...row("懂车帝+汽车之家", 2026, "帕萨特插电混动 2026款 ePro 豪华版"), 品牌: "大众", 车系: "帕萨特PHEV", 能源类型: "插电式混合动力", 官方指导价: "21.99万" },
    // Generic 新能源 suffix + brand-stripped stem (year-following strips, trim badge stays)
    { ...row("仅汽车之家", 2027, "魏牌 蓝山新能源 2027款 登峰版 五座"), 品牌: "魏牌", 车系: "魏牌 蓝山", 能源类型: "插电式混合动力", 官方指导价: "29.98万" },
    { ...row("仅汽车之家", 2026, "Amalfi 2026款 3.9T V8 标准版"), 品牌: "法拉利", 车系: "法拉利Amalfi", 能源类型: "汽油", 官方指导价: "259.80万" },
    { ...row("仅懂车帝", 2026, "GLC 300 L 4MATIC 动感型"), 品牌: "奔驰", 车系: "奔驰GLC", 能源类型: "汽油", 官方指导价: "47.93万" },
    // Mixed DM-i + DM-p inside one DM SPU must keep both sub-variants distinct
    { ...row("仅懂车帝", 2025, "宋Pro DM-i 2025款 115KM 尊荣型"), 品牌: "比亚迪", 车系: "宋Pro DM", 能源类型: "插电式混合动力", 官方指导价: "12.98万" },
    { ...row("仅懂车帝", 2025, "宋Pro DM-p 2025款 215KM 四驱旗舰型"), 品牌: "比亚迪", 车系: "宋Pro DM", 能源类型: "插电式混合动力", 官方指导价: "18.98万" },
    // EV-named SPU with partial unknown/missing 能源类型 must NOT strip 纯电
    { ...row("仅汽车之家", 2026, "星海 EV 2026款 纯电 550 标准版"), 品牌: "东风风行", 车系: "星海 EV", 能源类型: "纯电动", 官方指导价: "12.99万" },
    { ...row("仅汽车之家", 2026, "星海 EV 2026款 纯电 650 旗舰版"), 品牌: "东风风行", 车系: "星海 EV", 能源类型: "", 官方指导价: "14.99万" },
    // Multi-energy 新能源 SPU containing both EV and DM-i rows must preserve EV and DM-i
    { ...row("仅懂车帝", 2025, "宋PLUS EV 2025款 520KM 豪华型"), 品牌: "比亚迪", 车系: "宋PLUS EV", 能源类型: "纯电动", 官方指导价: "14.98万" },
    { ...row("仅懂车帝", 2025, "宋PLUS DM-i 2025款 112KM 尊贵型"), 品牌: "比亚迪", 车系: "宋PLUS DM-i", 能源类型: "插电式混合动力", 官方指导价: "13.58万" },
    // Joined alphanumeric EV250 badge must never be split by energy-tag stripping
    { ...row("仅汽车之家", 2026, "风神 EV 2026款 EV250 舒享版"), 品牌: "东风风神", 车系: "风神 EV", 能源类型: "纯电动", 官方指导价: "11.98万" },
    // Mixed gas + 新能源 SPU must not strip 新能源 from the NEV trim
    { ...row("仅汽车之家", 2026, "探岳 2026款 330TSI 两驱豪华版"), 品牌: "大众", 车系: "探岳", 能源类型: "汽油", 官方指导价: "20.79万" },
    { ...row("仅汽车之家", 2026, "探岳新能源 2026款 GTE 尊贵版"), 品牌: "大众", 车系: "探岳", 能源类型: "插电式混合动力", 官方指导价: "24.29万" },
  ]);

  const groups = h.groupRowsBySeries(h.state.rows);
  groups.forEach(g => h.state.expandedSeries.add(g.key));
  h.renderCards(groups);

  const bySpu = new Map();
  for (const card of elements.get("cardList").children) {
    const spu = card.children[0].children[0].textContent;
    const detail = card.children[2];
    const titles = detail ? detail.children.map(node => node.children[0].children[0].textContent) : [];
    bySpu.set(spu, titles);
  }

  assert.deepEqual(
    bySpu.get("MG 07").slice().sort(),
    ["2026款 610 旗舰版", "2026款 混动 245 舒享版", "2026款 纯电 610 旗舰版", "2026款 纯电 650 舒享版", "2026款 纯电 845 激光雷达版"],
    "unified mixed-energy MG 07 SPU must keep 纯电 and 混动 distinctions without splitting into MG 07 EV"
  );
  assert.equal(bySpu.has("MG 07 EV"), false, "MG 07 EV must not form a second SPU card");
  assert.deepEqual(bySpu.get("海狮05"), ["2025款 DM-i 75KM豪华型"], "DM-i hyphenated lead must strip cleanly without duplicate DM-i or orphan 'i '");
  assert.deepEqual(bySpu.get("帕萨特"), ["2026款 ePro 豪华版"], "cross-source 插电混动 lead must strip cleanly in single-energy SPU");
  assert.deepEqual(bySpu.get("魏牌 蓝山"), ["2027款 登峰版 五座"], "trailing 新能源 lead must strip cleanly");
  assert.deepEqual(bySpu.get("法拉利Amalfi"), ["2026款 3.9T V8 标准版"], "brand-stripped series stem before year must strip cleanly");
  assert.deepEqual(bySpu.get("奔驰GLC"), ["2026款 GLC 300 L 4MATIC 动感型"], "brand-stripped series stem without following year must preserve trim badge");
  assert.deepEqual(bySpu.get("风神"), ["2026款 EV250 舒享版"], "joined EV250 badge must stay intact");
  assert.deepEqual(
    bySpu.get("探岳").slice().sort(),
    ["2026款 330TSI 两驱豪华版", "探岳新能源 2026款 GTE 尊贵版"],
    "mixed gas + NEV SPU must not strip 新能源"
  );
  assert.deepEqual(
    bySpu.get("宋Pro").slice().sort(),
    ["DM-i 2025款 115KM 尊荣型", "DM-p 2025款 215KM 四驱旗舰型"],
    "mixed DM-i/DM-p SPU must preserve both sub-variants without collapsing titles"
  );
  assert.deepEqual(
    bySpu.get("星海").slice().sort(),
    ["EV 2026款 纯电 550 标准版", "EV 2026款 纯电 650 旗舰版"],
    "SPU with any unknown 能源类型 row must not strip EV or 纯电"
  );
  // Also verify unified multi-energy 宋PLUS SPU preserves EV and DM-i
  assert.deepEqual(
    bySpu.get("宋PLUS").slice().sort(),
    ["DM-i 2025款 112KM 尊贵型", "EV 2025款 520KM 豪华型"],
    "unified multi-energy 宋PLUS SPU must never strip row-level EV or DM-i tags"
  );

  const mgMerged = h.state.rows.find(r => r["车系"] === "MG 07 EV" && r["车型名称"].includes("845"));
  assert.equal(
    h.formatTableModelDisplayName(mgMerged, ["车型名称"]),
    "MG 07 2026款 纯电 845 激光雷达版",
    "table display name must stay clean without duplicating MG 07"
  );
  const sealDm = h.state.rows.find(r => r["车系"] === "海狮05DM");
  assert.equal(
    h.formatTableModelDisplayName(sealDm, ["车型名称"]),
    "比亚迪 海狮05 DM-i 2025款 DM-i 75KM豪华型",
    "table display name must preserve DM-i without duplicating 海狮05DM"
  );
});

test("data-driven dynamic table layout adapts font size, multi-column grids, P90 widths, and zero-blank scrollbars across all columns as visible columns change", () => {
  const { hooks: h, elements } = catalogueApp();
  const remoteItems = [
    "车门控制", "车窗控制", "车况查询/诊断", "车辆定位/寻车",
    "空调控制", "充电管理", "数字钥匙控制", "座椅加热",
    "预约保养/维修", "车辆启动", "车主服务（查找充电桩、加油站、停车场等）", "○ 座椅通风"
  ];
  const safetyItems = [
    "车道偏离预警", "前方碰撞预警", "后方碰撞预警",
    "倒车车侧预警", "DOW开门预警", "前方交通穿行预警"
  ];
  const mirrorItems = [
    "电动调节", "电动折叠", "后视镜记忆", "后视镜加热",
    "倒车自动下翻", "锁车自动折叠", "自动防眩目"
  ];
  const keyItems = ["遥控钥匙", "蓝牙钥匙", "NFC/RFID钥匙", "UWB数字钥匙", "手机蓝牙钥匙", "智能遥控钥匙", "数字钥匙"];
  const colorItems = ["帕米尔灰", "茶卡盐湖白", "玄武灰", "皓月米", "阿尔卑斯金", "星夜黑", "冰川银", "苍穹蓝"];
  const longWarranty = "首任车主不限年限/不限里程（责任免除条款以官方为准，非营运车辆年行驶里程不超过3万公里）";

  // Build 10 rows so P90 outlier resistance is exercised on 毫米波雷达数量(个)
  const rows = [];
  for (let i = 0; i < 10; i += 1) {
    rows.push(Object.assign(row("易车", 2026, `样本款${i}`), {
      "官方指导价": `${15 + i}.98万`,
      "纯电续航(km)": "650",
      "毫米波雷达数量(个)": i === 9 ? "来源未细分：3 / 5 / 6 / 7 / 12个超长异常备注" : "3",
      "整车质保": "四年或10万公里",
      "三电首任车主质保政策": longWarranty,
      "主动安全预警系统": safetyItems.join("|"),
      "外后视镜功能": mirrorItems.join("|"),
      "蓝牙/数字钥匙": keyItems.join("|"),
      "远程控制": remoteItems.join("|"),
      "外观颜色": colorItems.join("|")
    }));
  }
  rows.push(Object.assign(row("汽车之家+易车", 2026, "质保冲突版"), {
    "官方指导价": "19.98万",
    "纯电续航(km)": "650",
    "毫米波雷达数量(个)": "5",
    "整车质保": "汽车之家:三年或10万公里|易车:四年或12万公里",
    "三电首任车主质保政策": "-",
    "主动安全预警系统": "-",
    "外后视镜功能": "-",
    "蓝牙/数字钥匙": "蓝牙钥匙",
    "远程控制": "-",
    "外观颜色": "星夜黑"
  }));

  h.initializeRows(rows);
  h.clearAllFilters();
  h.state.mode = "table";
  const allTestCols = [
    "车型名称", "官方指导价", "纯电续航(km)", "毫米波雷达数量(个)",
    "整车质保", "三电首任车主质保政策", "主动安全预警系统", "外后视镜功能",
    "蓝牙/数字钥匙", "远程控制", "外观颜色"
  ];

  // 1. Wide/dense mode (viewportWidth=900 < sum of widths): ALL bulky columns auto-detected, not just 4 hardcoded ones
  const tightPlan = h.planTableLayout(allTestCols, h.state.rows, 900);
  assert.equal(tightPlan.spacious, false);
  for (const col of ["三电首任车主质保政策", "主动安全预警系统", "外后视镜功能", "蓝牙/数字钥匙", "远程控制", "外观颜色"]) {
    assert.equal(tightPlan.denseColumns.has(col), true, `${col} should be dynamically classified dense`);
  }
  for (const col of ["车型名称", "官方指导价", "纯电续航(km)", "毫米波雷达数量(个)"]) {
    assert.equal(tightPlan.denseColumns.has(col), false, `${col} should stay regular 13px`);
  }
  // P90 width keeps 毫米波雷达数量(个) compact despite 1 single long outlier row
  assert.ok(tightPlan.widths["毫米波雷达数量(个)"] <= 105, `radar P90 width=${tightPlan.widths["毫米波雷达数量(个)"]}`);
  assert.ok(tightPlan.widths["三电首任车主质保政策"] <= 168, `warranty width=${tightPlan.widths["三电首任车主质保政策"]}`);
  assert.ok(tightPlan.widths["外后视镜功能"] <= 205, `mirror width=${tightPlan.widths["外后视镜功能"]}`);

  // 2. Dynamic adaptation when 显示列 checks FEW columns on a 1400px viewport
  const fewCols = ["车型名称", "官方指导价", "三电首任车主质保政策", "主动安全预警系统", "远程控制"];
  const spaciousPlan = h.planTableLayout(fewCols, h.state.rows, 1400);
  assert.equal(spaciousPlan.spacious, true);
  assert.equal(spaciousPlan.fitContent, true);
  assert.ok(spaciousPlan.widths["远程控制"] >= 320, `spacious remote width=${spaciousPlan.widths["远程控制"]}`);
  assert.ok(spaciousPlan.gridCols["远程控制"] >= 3, `spacious remote should upgrade to >=3 grid cols, got ${spaciousPlan.gridCols["远程控制"]}`);
  assert.ok(spaciousPlan.widths["官方指导价"] <= 80, `narrow numeric col must not bloat, got ${spaciousPlan.widths["官方指导价"]}`);
  assert.ok(spaciousPlan.scrollCapPx > tightPlan.scrollCapPx, `spacious scrollCap (${spaciousPlan.scrollCapPx}) should relax above tight (${tightPlan.scrollCapPx})`);

  // 3. Render DOM in tight mode and verify headers, grids, wrappers, and clipboard copy
  elements.get("tableWrap").clientWidth = 900;
  h.state.visibleColumns = new Set(allTestCols);
  h.renderEverything();

  const headerCells = elements.get("tableHead").children[2].children;
  for (const th of headerCells) {
    assert.ok(!String(th.className || "").split(/\s+/).includes("col-dense-value"), "th must not receive col-dense-value");
  }

  const renderedCols = Array.from(h.state.renderedTableColumns);
  const idxOf = (col) => renderedCols.indexOf(col);
  const bodyRows = elements.get("tableBody").children;
  const cells0 = bodyRows[0].children;
  const conflictRowIdx = h.state.lastRenderedTableRows.findIndex((r) => String(r["车型名称"]).includes("质保冲突版"));
  assert.notEqual(conflictRowIdx, -1);
  const conflictCells = bodyRows[conflictRowIdx].children;

  // Short single-line warranty ("4年或10万公里") and empty ("-") stay unwrapped directly on td
  assert.equal(descendants(cells0[idxOf("整车质保")]).some((n) => n.className === "dense-cell-scroll"), false);
  assert.equal(cells0[idxOf("整车质保")].textContent, "4年或10万公里");
  assert.equal(descendants(conflictCells[idxOf("远程控制")]).some((n) => n.className === "dense-cell-scroll"), false);
  assert.equal(conflictCells[idxOf("远程控制")].textContent, "-");

  // Long warranty and multi-source conflict wrap inside .dense-cell-scroll
  const longWarrantyBox = descendants(cells0[idxOf("三电首任车主质保政策")]).find((n) => n.className === "dense-cell-scroll");
  assert.ok(longWarrantyBox, "long warranty should render inside .dense-cell-scroll");
  assert.equal(longWarrantyBox.textContent, longWarranty);

  const conflictBox = descendants(conflictCells[idxOf("整车质保")]).find((n) => n.className === "dense-cell-scroll");
  assert.ok(conflictBox, "conflicted warranty should render inside .dense-cell-scroll");
  assert.ok(descendants(conflictBox).some((n) => n.className === "fact-warning"));
  assert.ok(descendants(conflictBox).some((n) => String(n.className).includes("fact-value")));

  // Multi-item 远程控制 / 外后视镜功能 / 主动安全预警系统 / 外观颜色 pack into .enum-cell-grid inside .dense-cell-scroll
  for (const col of ["远程控制", "外后视镜功能", "主动安全预警系统", "外观颜色"]) {
    const td = cells0[idxOf(col)];
    assert.ok(String(td.className || "").split(/\s+/).includes("col-dense-value"), `${col} missing col-dense-value`);
    const scrollBox = descendants(td).find((n) => n.className === "dense-cell-scroll");
    assert.ok(scrollBox, `${col} should wrap tall enum grid inside .dense-cell-scroll`);
    const grid = descendants(scrollBox).find((n) => n.className === "enum-cell-grid");
    assert.ok(grid, `${col} must preserve exact enum-cell-grid className`);
    assert.ok(grid.children.length >= 6, `${col} should render all items inside grid`);
    const copied = h.gridText({
      querySelector: () => null,
      innerText: grid.children.map((n) => n.textContent).join("\n")
    });
    assert.ok(copied.includes(" | "), `${col} gridText copy must join multiline items cleanly`);
  }

  // Spacious 3/4-column grid upgrade renders data-grid-cols on .enum-cell-grid; mobile viewport stays capped at 2 cols
  const mobilePlan = h.planTableLayout(fewCols, h.state.rows, 600);
  assert.equal(mobilePlan.gridCols["远程控制"], 2, "mobile viewport must cap enum grid at 2 columns");

  elements.get("tableWrap").clientWidth = 1400;
  h.state.visibleColumns = new Set(fewCols);
  h.renderEverything();
  const spaciousCols = Array.from(h.state.renderedTableColumns);
  const spaciousRemoteTd = elements.get("tableBody").children[0].children[spaciousCols.indexOf("远程控制")];
  const spaciousGrid = descendants(spaciousRemoteTd).find((n) => n.className === "enum-cell-grid");
  assert.ok(spaciousGrid && Number(spaciousGrid.dataset.gridCols) >= 3, "spacious view must render 3+ col enum grid");

  // 4. syncRowScrollCaps accounts for sibling top offset, expands to fill taller rows, and resets cleanly on reflow
  const mockBox = {
    style: { maxHeight: "999px" },
    clientHeight: 62,
    scrollHeight: 118,
    getBoundingClientRect: () => ({ top: 24, height: 62 })
  };
  const mockTd = {
    dataset: {},
    classList: { contains: (c) => c === "col-dense-value" },
    getBoundingClientRect: () => ({ top: 10, height: 110 })
  };
  mockBox.parentNode = mockTd;
  const mockTbody = {
    getBoundingClientRect: () => ({ height: 400 }),
    children: [{ querySelectorAll: () => [mockBox] }]
  };
  h.syncRowScrollCaps(mockTbody, 0, true);
  assert.equal(mockBox.style.maxHeight, "91px", "scroll box must respect sibling topOffset (14px) + bottom padding (5px) without dead blank space");

  // When content no longer overflows after resetExisting, stale inline maxHeight stays cleared
  const mockBoxNoOverflow = {
    style: { maxHeight: "95px" },
    clientHeight: 58,
    scrollHeight: 58,
    getBoundingClientRect: () => ({ top: 14, height: 58 })
  };
  mockBoxNoOverflow.parentNode = mockTd;
  h.syncRowScrollCaps({ getBoundingClientRect: () => ({ height: 400 }), children: [{ querySelectorAll: () => [mockBoxNoOverflow] }] }, 0, true);
  assert.equal(mockBoxNoOverflow.style.maxHeight, "", "resetExisting must clear stale inline maxHeight when box no longer overflows");

  // The shared planner and the table rules ship in one version.
  const css = fs.readFileSync(path.join(__dirname, "..", "docs", "styles.css"), "utf8").replace(/\r\n?/g, "\n");
  const coreEnd = css.indexOf("/* END cars-data-core */");
  assert.notEqual(coreEnd, -1);
  const customCss = css.slice(0,coreEnd);
  assert.doesNotMatch(css.slice(coreEnd), /col-dense-value|dense-cell-scroll|table-fit-content/);
  assert.match(customCss, /#carTable\.table-fit-content\s*\{[^}]*min-width:\s*0/s);
  assert.match(customCss, /#tableBody td \.enum-cell-grid\[data-grid-cols="3"\]/);
  assert.match(customCss, /#tableBody td \.enum-cell-grid\[data-grid-cols="4"\]/);
  assert.match(customCss, /#tableBody td\.col-dense-value\s*\{[^}]*font-size:\s*11px/s);
  assert.match(customCss, /#tableBody td \.dense-cell-scroll\s*\{[^}]*max-height:\s*var\(--dense-scroll-max, 62px\)[^}]*overflow-y:\s*auto/s);
  const mobile720 = customCss.slice(customCss.lastIndexOf("@media (max-width: 720px)"));
  assert.match(mobile720, /#tableBody td\.col-dense-value[^{]*\{[^}]*font-size:\s*12px/s);
  assert.match(mobile720, /#tableBody td \.dense-cell-scroll\s*\{[^}]*max-height:\s*var\(--dense-scroll-max-mobile, 76px\)/s);
});

test("manufacturer capability labels keep explicit technologies separate from nearby actions",()=>{
  const {hooks:h}=catalogueApp();
  for(const [label,value,id] of [
    ["自动开启前大灯","●","auto_headlight"],["大灯感光自动开闭","●","auto_headlight"],
    ["前大灯感光自动开启功能","○","auto_headlight"],
    ["自动大灯（大灯高度可调，可延时照明）","●","auto_headlight"],
    ["手机APP控制功能","远程启动、车锁、车窗、空调","remote_start"],
    ["数字钥匙","蓝牙/NFC/UWB","bluetooth_key"],["蓝牙数字钥匙*7","●","bluetooth_key"],
    ["钥匙类型","●遥控实体 ●手机蓝牙 ●手机星闪 ●NFC卡片","bluetooth_key"],
    ["钥匙","●NFC卡片钥匙 ●数字钥匙(蓝牙+星闪 17 ) ○实体蓝牙遥控钥匙","bluetooth_key"],
    ["手机蓝牙无感车钥匙","●","bluetooth_key"],["手机无感蓝牙钥匙","●","bluetooth_key"],
    ["APP智能蓝牙钥匙(主要包括钥匙分享、车门解锁、车门闭锁、车辆启动等)","●","bluetooth_key"],
    ["带雨量传感器的风挡玻璃雨刮器","●","rain_sensor_wiper"],
    ["感应雨刷功能","●雨量感应式雨刷","rain_sensor_wiper"],
    ["热泵自动空调","●","bev_heat_pump"],["主驾座椅记忆带迎宾功能","●","seat_memory"],
    ["前排座椅记忆","●(仅主驾)","seat_memory"],["线控后轮转向","●","rear_wheel_steering"],
    ["外后视镜功能","电动调节 加热 后视镜记忆 倒车自动下翻","mirror_memory"],
    ["外后视镜(带电动折叠/加热/记忆/盲区监测)","●","mirror_memory"],
    ["哨兵模式/远程视频监控","○","sentry_mode"],["手机APP远程车控","●","remote_control"]
  ]) assert.deepEqual(Array.from(h.officialCapability(label,value)),[id,true],label);
  for (const [label,value] of [
    ["远程启动空调","●"],["远程限制启动","●"],["遥控驾驶/启动","●"],
    ["手机APP控制功能","车辆定位、远程启动空调"],["手机APP控制功能","不支持 远程启动"],
    ["数字钥匙","NFC"],["钥匙","○实体蓝牙遥控钥匙"],["手机蓝牙泊车辅助","●"],
    ["手表蓝牙钥匙","●"],["7键UWB智能遥控钥匙","●"],["智能数字钥匙","●"],
    ["智能迎宾自动照明系统","●"],["大灯高度自动调节","●"],["大灯感光自动开闭","—"],
    ["自适应远近光自动切换","●"],["自动开启前大灯","O※ 1"],["升级包 · 热泵自动空调","●"],
    ["TPMS直接式胎压监测系统","●"],["智能数字胎压监测","●"],["雨量感应装置","●"],
    ["感应雨刷功能","●"],["副驾座椅记忆带迎宾功能","×"],["电动调节驾驶员座椅(不带记忆功能)","●"],
    ["外后视镜功能","不支持 后视镜记忆"],["前排座椅记忆系统","¥3,000"]
  ]) assert.equal(h.officialCapability(label,value),undefined,label);
});

test("one manufacturer cell can corroborate two controls while keeping the raw scope and sole source",()=>{
  const {hooks:h}=catalogueApp();
  const shape={"长(mm)":"4560","宽(mm)":"1810","轴距(mm)":"2760","整备质量(kg)":"1610"};
  const car={...rowWithoutStartup("仅汽车之家",2026,"2026款 500 悦享版"),品牌:"零跑汽车",车系:"零跑T88",
    能源类型:"纯电动",...shape,远程启动:"●",自动大灯:"不支持"};
  const trim={name:"T88 500悦享版",price:"20",year:"",values:{...shape,"CLTC纯电续航(km)":"500"}};
  const doc={id:"lp:T88",series:car.车系,brand:car.品牌,title:car.车系,year:"",sha256:"d".repeat(64),
    url:"https://cn.leapmotor.com/parameter-pk-web.html?platform=web&carTypeId=18",
    trims:[trim],checked:Math.floor(Date.now()/1000)};
  const controls="●车门控制 ●车窗控制 ○车辆启动 ●空调控制";
  const lines=[["手机APP远程控制",controls],["手机远程控制及蓝牙数字钥匙","●"],["自动开启前大灯","●"],
    ["城区领航辅助(CityNCA)","○"],["前排座椅放倒(成床)","●"],
    ["主驾座椅记忆带迎宾功能","●"],["副驾座椅记忆带迎宾功能","×"]];
  h.state.trimFeeds=[{version:1,documents:[doc],sheets:{[doc.id]:[doc.sha256,[[trim.name,trim.price,""]],lines]}}];
  h.initializeRows([car]);
  const row=h.state.rows[0],verdict=id=>h.capabilityVerdict(row,id);
  assert.equal(verdict("remote_start").status,"多源一致");
  assert.equal(verdict("auto_headlight").status,"冲突");
  assert.equal(row.NOA城市领航,"○");
  assert.equal(verdict("city_navigation").facts[0].optional,true);
  for(const id of ["remote_control","bluetooth_key","seat_memory","front_seat_flat","city_navigation"]) {
    assert.deepEqual(Array.from(verdict(id).sources),["车企"],id);
    assert.equal(verdict(id).negative,false,id);
  }
  for(const id of ["remote_control","remote_start"]) {
    assert.ok(verdict(id).facts.some(f=>f.source==="车企" && f.label==="手机APP远程控制" && f.text===controls));
  }
});

test("manufacturer statements keep the road, seating row and actual equipment scope",()=>{
  const {hooks:h}=catalogueApp();
  for (const [label,value,id] of [
    ["城市领航辅助(CNOA)","○","city_navigation"],["城市NOA领航驾驶辅助","●","city_navigation"],
    ["主副驾座椅一键放平","●","front_seat_flat"],["第一排座椅向后放平","○","front_seat_flat"],
    ["前排座椅自动成床","●","front_seat_flat"],["主驾座椅记忆及轻松进出","○","seat_memory"],
    ["外后视镜功能","电动调节/加热/记忆/倒车自动下翻","mirror_memory"],
    ["无边框电动外后视镜(加热/位置记忆/电动折叠)","○","mirror_memory"],
    ["前排座椅功能","●加热 ●通风 ○记忆","seat_memory"],["前排座椅电动调节，带记忆功能","●","seat_memory"],
    ["后轮转向","●(±12°)","rear_wheel_steering"],["哨兵模式","●(停车守卫)","sentry_mode"]
  ]) assert.deepEqual([...h.officialCapability(label,value)],[id,true],label);
  assert.deepEqual([...h.officialCapability("城区领航辅助","不支持")],["city_navigation",false]);
  for (const [label,value] of [
    ["城市导航","●"],["高速领航辅助","●"],["城市通勤领航驾驶辅助","●(OTA)"],
    ["城区领航辅助","○ 选装包"],["第二排座椅向后放平","●"],["副驾座椅一键放平","●"],
    ["前排座椅放倒","●"],["主副驾座椅一键放平","●仅副驾"],["前排座椅功能","●加热 ×记忆"],
    ["前排座椅电动调节,不带记忆功能","●"],["哨兵模式(待OTA)","●"],["后轮转向","●(0°)"],
    ["外后视镜功能","电动调节/倒车下翻/电动折叠"],["外后视镜功能","电动调节/不支持记忆"],
    ["外后视镜加热/记忆","×"],["外后视镜功能","电动调节/座椅联动/记忆"],
    ["外后视镜功能","仅高配/电动折叠/记忆"],["双向0度智慧后轮转向系统","●"]
  ]) assert.equal(h.officialCapability(label,value),undefined,label);
});

test("manufacturer wording distinguishes explicit core functions from adjacent controls",()=>{
  const {hooks:h}=catalogueApp();
  for (const [label,id] of [
    ["APP远程启动","remote_start"],["手机App远程控制+蓝牙钥匙","bluetooth_key"],
    ["手机蓝牙钥匙功能","bluetooth_key"],["前大灯自动开启/关闭","auto_headlight"],
    ["大灯自动启闭","auto_headlight"],["自动大灯带延时照明","auto_headlight"],
    ["车速雨量双感应无骨雨刮","rain_sensor_wiper"],["高效节能热泵","bev_heat_pump"]
  ]) {
    const extra=[];
    assert.deepEqual(Array.from(h.officialCapability(label,"○",extra)),[id,true],label);
    if (label.includes("远程")) assert.deepEqual(extra.map(x=>Array.from(x)),[["remote_control",true]]);
  }
  for (const name of ["APP远程启动空调","手机App远程控制+NFC钥匙","手表蓝牙钥匙功能",
    "前大灯自动高度调节","前大灯自动延时关闭","车速感应无骨雨刮","高效节能热泵预留"]) {
    assert.equal(h.officialCapability(name,"●"),undefined,name);
  }
  assert.equal(h.officialCapability("自动大灯带延时照明","×"),undefined);
});

test("joined OEM key and pressure lists require complete marked members",()=>{
  const {hooks:h}=catalogueApp();
  for (const [label,value,id] of [
    ["钥匙类型","●智能钥匙●机械钥匙○蓝牙钥匙●NFC钥匙","bluetooth_key"],
    ["钥匙类型","智能钥匙+蓝牙钥匙","bluetooth_key"],
    ["手机蓝牙无钥匙进入功能","○","bluetooth_key"],
    ["驾乘便利性·手机无感蓝牙钥匙","●","bluetooth_key"],
    ["手机UWB钥匙功能","●","bluetooth_key"],
    ["胎压监测功能","●胎压显示●胎压报警","tire_pressure_display"],
    ["TPMS","●胎压报警○胎压胎温显示","tire_pressure_display"],
    ["自动大灯控制","●","auto_headlight"],
    ["车速雨量双感应无骨雨刷","○","rain_sensor_wiper"]
  ]) assert.deepEqual([...h.officialCapability(label,value)],[id,true],label);
  const extra=[];
  assert.equal(h.officialCapability("远程车控(发动机启动、车窗、天窗、空调等)","○",extra)[0],"remote_start");
  assert.deepEqual(extra.map(x=>[...x]),[["remote_control",true]]);
  for (const [label,value] of [
    ["钥匙类型","智能钥匙+手表蓝牙钥匙"],["钥匙类型","●智能钥匙×蓝牙钥匙"],
    ["钥匙类型","●机械钥匙●蓝牙钥匙(待开放)"],["手机蓝牙无钥匙进入功能","×"],
    ["蓝牙钥匙预留","●"],["胎压监测功能","●胎压报警(仪表显示)"],
    ["胎压监测功能","×胎压显示●胎压报警"],["胎压监测功能","●胎压报警●胎压报警"],
    ["自动大灯控制器","●"],["车速感应无骨雨刷","●"],["远程车控(空调启动、车窗、天窗、空调等)","●"]
  ]) assert.equal(h.officialCapability(label,value),undefined,label);
});

test("expanded OEM capability labels preserve exact wording boundaries",()=>{
  const {hooks:h}=catalogueApp();
  for(const [label,value,id] of [
    ["手机APP及钥匙远程启动","●","remote_start"],
    ["远程控制","●车门 ●鸣笛 ●闪灯 ●引擎 ●空调 ●天窗","remote_start"],
    ["手机APP远程控制及蓝牙钥匙","●","bluetooth_key"],
    ["APP智能蓝牙钥匙(主要包括车门解锁、车门闭锁、车辆启动、后备箱开锁等)","●(5年)","bluetooth_key"],
    ["大灯自动感应开启/关闭","●","auto_headlight"],
    ["大灯自动启闭及未关提醒","●","auto_headlight"],
    ["SeasonFree高压热泵空调系统","双温区","bev_heat_pump"],
    ["宽温域热泵空调","〇","bev_heat_pump"]
  ]) assert.deepEqual(Array.from(h.officialCapability(label,value)),[id,true],label);
  const extra=[];
  assert.deepEqual(Array.from(h.officialCapability("远程控制","●车门 ●引擎 ●空调",extra)),["remote_start",true]);
  assert.deepEqual(extra.map(x=>Array.from(x)),[["remote_control",true]]);
  const extra2=[];
  assert.deepEqual(Array.from(h.officialCapability("手机APP远程控制及蓝牙钥匙","●",extra2)),["bluetooth_key",true]);
  assert.deepEqual(extra2.map(x=>Array.from(x)),[["remote_control",true]]);
  for(const [label,value] of [
    ["远程控制","●车门 ●鸣笛 ●闪灯 ●空调"],
    ["远程控制","×引擎 ●车门"],
    ["双温区自动空调系统","双温区"],
    ["智能数字胎压监测","●"]
  ]) assert.notEqual(h.officialCapability(label,value)?.[0],"remote_start",label);
  assert.equal(h.officialCapability("双温区自动空调系统","双温区"),undefined);
  assert.equal(h.officialCapability("智能数字胎压监测","●"),undefined);
});

test("profile aliases may corroborate a second listing only with disjoint, compatible native IDs",()=>{
  const {hooks:h}=catalogueApp();
  const dimensions={"长(mm)":"4780","宽(mm)":"1870","高(mm)":"1610","轴距(mm)":"2880"};
  const spec={上市时间:"2026-04",能源类型:"纯电动",驱动方式:"后置后驱","整备质量(kg)":"1820","座位数(个)":"5"};
  const ref={id:"1003",seriesId:"806",series:"测试车系",name:"智享版",year:"2026",day:"2026-10-20",
    sha256:"d".repeat(64),price:"20",features:{远程启动:"○"},values:{},dimensions,
    profile:{...spec,"CLTC纯电续航(km)":"610"}};
  const a={...row("仅汽车之家",2026,"2026款 智享版"),...dimensions,...spec,车款ID_汽车之家:"401","纯电续航(km)":"CLTC:610"};
  const b={...row("仅懂车帝",2026,"2026款 纯电版 610km 后驱智享版"),...dimensions,...spec,车款ID_懂车帝:"510","纯电续航(km)":"CLTC:610"};
  function matches(records,cars) {
    h.state.conditionProfiles={version:1,records};
    h.initializeRows(cars);
    return new Map(h.state.rows.map(r=>[r.车款ID_汽车之家||r.车款ID_懂车帝,h.capabilityVerdict(r,"remote_start").sources.has("太平洋汽车")]));
  }
  for (const cars of [[a,b],[b,a]]) {
    const actual=matches([ref],cars);
    assert.equal(actual.size,2);
    assert.equal(actual.get("401"),true);
    assert.equal(actual.get("510"),true);
  }
  for(const patch of [{上市时间:"2026-03"},{车型名称:"2026款 610km 运动智享版"},{车型名称:"2026款 510km 智享版"},
      {车型名称:"2026款 610 智享版"},{"纯电续航(km)":"WLTC:610"},{"座位数(个)":"7"},
      {驱动方式:"前置前驱"},{品牌:"其他品牌"},{"整备质量(kg)":"1821"}]) {
    const actual=matches([ref],[a,{...b,...patch}]);
    assert.equal(actual.get("401"),true);
    assert.equal(actual.get("510"),false,JSON.stringify(patch));
  }
  const peer=matches([ref],[a,{...a,车型名称:b.车型名称,车款ID_汽车之家:"402"}]);
  assert.equal(peer.get("401"),true);
  assert.equal(peer.get("402"),false);
  const collision=matches([ref,{...ref,id:"1004",name:"纯电 智享版"}],[a,b]);
  assert.equal(collision.get("401"),true);
  assert.equal(collision.get("510"),false);
  const mismatch=matches([ref],[{...a,"电池能量(kWh)":"60"},{...b,"电池能量(kWh)":"78"}]);
  assert.equal(mismatch.get("510"),false);
});

test("a verified revision, drive badge and named distance can move but never substitute another grade",()=>{
  const {hooks:h}=catalogueApp();
  const dims={"长(mm)":"4720","宽(mm)":"1880","高(mm)":"1495","轴距(mm)":"2820"};
  const common={上市时间:"2026-06","整备质量(kg)":"1800","座位数(个)":"5"};
  function pair(left,right,brand,series,energy,drive,extra={},other={}) {
    const car={...row("仅汽车之家",2026,"2026款 "+left),...common,...dims,品牌:brand,车系:series,能源类型:energy,
      车款ID_汽车之家:"501",驱动方式:drive,...other};
    const ref={id:"330",seriesId:"222",year:"2026",series,name:right,price:"20",dimensions:dims,day:"2026-11-01",
      features:{远程启动:"●"},values:{},profile:{...common,能源类型:energy,驱动方式:drive,...extra},sha256:"a".repeat(64)};
    h.state.conditionProfiles={version:1,records:[ref]};
    h.initializeRows([car]);
    return h.capabilityVerdict(h.state.rows[0],"remote_start").status;
  }
  const benz=["奔驰","奔驰C级","汽油","前置四驱"];
  assert.equal(pair("三次改款 C260L运动版4MATIC","改款三 C260L 4MATIC 运动版",...benz),"多源一致");
  for(const name of ["改款二 C260L 4MATIC运动版","改款三 C260L 运动版","改款三 C260L 4MATIC运动特别版"]) {
    assert.equal(pair("三次改款 C260L运动版4MATIC",name,...benz),"单源提供");
  }
  const ev=["比亚迪","测试EV","纯电动","后置后驱",{"CLTC纯电续航(km)":"650"},{"纯电续航(km)":"650"}];
  assert.equal(pair("650km 荣耀版 旗舰型","荣耀版 650km 旗舰型",...ev),"多源一致");
  assert.equal(pair("650km 荣耀版 旗舰型","荣耀版 550km 旗舰型",...ev),"单源提供");
  assert.equal(pair("650km 荣耀版 旗舰型","荣耀版 旗舰型",...ev),"单源提供");
  assert.equal(pair("增程版 后驱智享版","智享版","测试品牌","测试车系","增程式","后置后驱"),"多源一致");
  assert.equal(pair("增程版 后驱智享版","纯电智享版","测试品牌","测试车系","增程式","后置后驱"),"单源提供");
});

test("dated electrified profiles keep the edition, cycle and fuel when the series carries the fuel label",()=>{
  const {hooks:h}=catalogueApp();
  const dimensions={"长(mm)":"4680","宽(mm)":"1900","高(mm)":"1660"};
  const info={上市时间:"2025-06",能源类型:"纯电动",驱动方式:"后置后驱","整备质量(kg)":"1975",
    "座位数(个)":"5","CLTC纯电续航(km)":"520"};
  const vehicle={...row("仅汽车之家",2025,"测试车系 2025款 纯电动 520km 智享版"),
    ...dimensions,...info,"纯电续航(km)":"CLTC:520",车款ID_汽车之家:"87001",自动大灯:"●"};
  const entry={series:"测试车系新能源",seriesId:"1288",id:"90001",year:"2025",price:"20",
    name:"EV 520KM 智享版",sha256:"c".repeat(64),day:"2026-09-01",
    dimensions,profile:info,features:{自动大灯:"●",感应雨刷方式:"●雨量感应式"},values:{}};
  const check=(patch={},item={},extra=[])=>{
    h.state.conditionProfiles={version:1,records:[{...entry,...item},...extra]};
    h.initializeRows([{...vehicle,...patch}]);
    const car=h.state.rows[0];
    assert.equal(car.车系,patch.车系||vehicle.车系);
    assert.equal(car.车型名称,patch.车型名称||vehicle.车型名称);
    return h.capabilityVerdict(car,"auto_headlight").status;
  };
  assert.equal(check(),"多源一致");
  assert.equal(check({车系:"测试车系EV",车型名称:"2025款 520KM 智享版"},{series:"测试车系"}),"多源一致");
  assert.equal(check({车型名称:"2025款 EV 520KM 智享版"},{name:"EV 智享版"}),"多源一致");
  assert.equal(check({车型名称:"2025款 EV 520KM 智享版"},{name:"EV 550KM 智享版"}),"单源提供");
  assert.equal(check({车系:"测试车系PHEV",车型名称:"智享版",能源类型:"插电式混合动力"},
    {series:"测试车系插电混动",name:"智享版",profile:{...info,能源类型:"插电混动"}}),"多源一致");
  for(const patch of [{上市时间:"2025-05"},{"座位数(个)":"6"},{"整备质量(kg)":"1980"},
      {"长(mm)":"4681"}, {官方指导价:"20.5万"}, {驱动方式:"前置四驱"}, {能源类型:"油电混合"},
      {车型名称:"2025款 改款 520km 智享版"},{车型名称:"2025款 520km 智享版+"}]) {
    assert.equal(check(patch),"单源提供",JSON.stringify(patch));
  }
  for(const patch of [{series:"测试车系PLUS新能源"},{name:"EV 5200km 智享版"},{name:"EV 510km 智享版"},
      {name:"EV 智享版"},{name:"HEV 520km 智享版"},{profile:{...info,"CLTC纯电续航(km)":"500"}}]) {
    assert.equal(check({},patch),"单源提供",JSON.stringify(patch));
  }
  assert.equal(check({},{},[{...entry,id:"90002"}]),"单源提供");
  const motor={"电动机总功率(kW)":"270"};
  const powered={profile:{...info,...motor}};
  const withPack={...powered,name:"EV 520KM 智享版 72.5kWh"};
  const local={...motor,"电池容量(kWh)":"72.50"};
  assert.equal(check(local,withPack),"多源一致");
  assert.equal(check({...motor,车型名称:vehicle.车型名称+" 270kW"},powered),"多源一致");
  assert.equal(check(motor,{...powered,name:entry.name+" 270kW"}),"多源一致");
  assert.equal(check({...local,车型名称:vehicle.车型名称+" 72.5kWh"},powered),"单源提供");
  for (const patch of [{"电池能量(kWh)":"72.4"},{"电池容量(kWh)":"72.5|73"},{"电池容量(kWh)":""},
      {"电动机总功率(kW)":"260"},{车型名称:vehicle.车型名称+" 270kW"}]) {
    assert.equal(check({...local,...patch},withPack),"单源提供",JSON.stringify(patch));
  }
  for (const suffix of [" 271kW"," 270kWh"," 72.5kW"," 运动版 72.5kWh","72.5kWh"," 270kW 270kW"]) {
    assert.equal(check(local,{...powered,name:entry.name+suffix}),"单源提供",suffix);
  }
  assert.equal(check(local,{...withPack,profile:info}),"单源提供");
  assert.equal(check(local,withPack,[{...entry,...withPack,id:"90002"}]),"单源提供");
});

test("power and gearbox shorthand requires a compatible measured powertrain on a dated trim",()=>{
  const {hooks:h}=catalogueApp();
  const dimensions={"长(mm)":"4700","宽(mm)":"1890","高(mm)":"1690"};
  const profile={上市时间:"2025-03",能源类型:"汽油",驱动方式:"前置前驱","整备质量(kg)":"1750",
    "座位数(个)":"5","发动机最大功率(kW)":"150"};
  const entry={series:"测试车系",seriesId:"910",id:"81001",name:"舒适型",price:"20",year:"2025",
    dimensions,profile,day:"2026-09-10",sha256:"f".repeat(64),values:{},features:{自动大灯:"●"}};
  const car={...row("仅汽车之家",2025,"1.5T 双离合 舒适型"),...profile,...dimensions,车款ID_汽车之家:"91001",
    发动机:"1.5T 204马力 L4","排量(L)":"1.5",进气形式:"涡轮增压",变速箱类型:"7挡湿式双离合(DCT)",
    "最大功率(kW)":"150(204Ps)","发动机最大功率(kW)":"",自动大灯:"●"};
  function check(patch={},name="7DCT 舒适型",power=profile) {
    h.state.conditionProfiles={version:1,records:[{...entry,name,profile:power}]};
    h.initializeRows([{...car,...patch}]);
    const actual=h.state.rows[0];
    assert.equal(actual.车型名称,patch.车型名称||car.车型名称);
    return h.capabilityVerdict(actual,"auto_headlight").status;
  }
  assert.equal(check(),"多源一致");
  assert.equal(check({车型名称:"1.5T 舒适型"},"舒适型"),"多源一致");
  assert.equal(check({车型名称:"1.5T 双离合 舒适型"},"1.5T DCT 舒适型"),"多源一致");
  for(const patch of [{"最大功率(kW)":"152"},{"最大功率(kW)":"150|151"},{"电动机总功率(kW)":"110"},
      {"排量(L)":"2.0"},{发动机:"1.5L 204马力 L4"},{进气形式:"自然吸气"},{发动机:""},
      {发动机:"1.5T 184马力 L4"},{"最大功率(kW)":"150(185Ps)"},{"最大功率(kW)":"150",发动机:"1.5T 180马力 L4"},
      {变速箱类型:"6挡双离合(DCT)"},{变速箱类型:"手动"},{车型名称:"1.5T 双离合 改款舒适型"}]) {
    assert.equal(check(patch),"单源提供",JSON.stringify(patch));
  }
  for (const name of ["7AT 舒适型","8DCT 舒适型","舒适型+","1.5L DCT 舒适型","双离合运动型"]) {
    assert.equal(check({},name),"单源提供",name);
  }
  const hybrid={...profile,能源类型:"油电混合","电动机总功率(kW)":"140"};
  const changes={...hybrid,车型名称:"1.5T 超擎混动舒适型",变速箱类型:"DHT"};
  assert.equal(check(changes,"1.5T 超擎舒适型",hybrid),"多源一致");
  assert.equal(check(changes,"HEV 1.5T 超擎舒适型",hybrid),"多源一致");
  for (const name of ["PHEV 1.5T 超擎舒适型","HEV 1.5T 超擎运动型","HEV 1.6T 超擎舒适型"]) {
    assert.equal(check(changes,name,hybrid),"单源提供",name);
  }
  assert.equal(check({...changes,"电动机总功率(kW)":""},"HEV 1.5T 超擎舒适型",hybrid),"单源提供");
  assert.equal(check({...changes,"电动机总功率(kW)":"145"},"1.5T 超擎舒适型",hybrid),"单源提供");
  assert.equal(check({...changes,车型名称:"1.5T 超擎轻混动舒适型"},"1.5T 超擎舒适型",hybrid),"单源提供");
});

test("canonical profile matching connects verified alias trims without merging distinct editions",()=>{
  const {hooks:h}=catalogueApp();
  const base={
    数据来源:"仅汽车之家",品牌:"捷途山海",车系:"山海L7 PLUS",年款:"2026",上市时间:"2025-08",
    官方指导价:"14.59万",能源类型:"插电式混合动力",驱动方式:"前置前驱",
    "长(mm)":"4810","宽(mm)":"1930","高(mm)":"1705","轴距(mm)":"2820",
    "整备质量(kg)":"1957","座位数(个)":"5","发动机最大功率(kW)":"115",
    "纯电续航(km)":"CLTC:220",远程启动:"●",车款ID_汽车之家:"90001"
  };
  const rowMatch={...base,车型名称:"捷途山海L7 PLUS 2026款 220km 精英版 5座"};
  const rowDistinct={...base,车型名称:"捷途山海L7 PLUS 2026款 220km 卓越版 5座",车款ID_汽车之家:"90002"};
  const rowManual={...base,品牌:"捷途",车系:"捷途旅行者",车型名称:"捷途旅行者 2026款 2.0TD 手动征服",
    能源类型:"汽油",驱动方式:"前置四驱",变速箱:"手动",车款ID_汽车之家:"90003"};
  const rowAuto={...rowManual,车型名称:"捷途旅行者 2026款 2.0TD XWD 自动征服",变速箱:"手自一体",车款ID_汽车之家:"90004"};
  const rowDispMismatch={...base,品牌:"本田",车系:"皓影",车型名称:"2026款 e:HEV 1.5T 两驱锐·豪华版",
    能源类型:"油电混合",车款ID_汽车之家:"90005"};
  const rowDispOk={...rowDispMismatch,车型名称:"2026款 e:HEV 2.0L 两驱锐·豪华版",车款ID_汽车之家:"90006"};
  const row4matic={...base,品牌:"奔驰",车系:"奔驰GLE",车型名称:"2026款 GLE 450 L 4MATIC 时尚型",
    能源类型:"汽油",驱动方式:"前置四驱",车款ID_汽车之家:"90007"};
  const row6mt={...rowManual,车系:"瑞虎7L",车型名称:"瑞虎7L 2026款 1.5T 风尚型",
    变速箱:"",变速箱类型:"6MT",驱动方式:"前置前驱",车款ID_汽车之家:"90008"};
  const row20tdct={...rowManual,车系:"瑞虎8",车型名称:"瑞虎8 2026款 2.0T DCT 尊贵版",
    变速箱:"7挡湿式双离合",驱动方式:"前置前驱",车款ID_汽车之家:"90009"};
  const rowGearConflict={...row20tdct,车系:"瑞虎9",车型名称:"瑞虎9 2026款 2.0T 7DCT 尊贵版",
    车款ID_汽车之家:"90010"};
  const rowFieldGearConflict={...row20tdct,车系:"瑞虎9X",车型名称:"瑞虎9X 2026款 2.0T 尊贵版",
    变速箱:"8挡手自一体",车款ID_汽车之家:"90011"};
  const rowGroup6mt={...row6mt,车系:"瑞虎7M",车型名称:"瑞虎7M 2026款 1.5T 风尚型",
    变速箱类型:"",变速箱类型分组:"6MT",车款ID_汽车之家:"90012"};
  const rowAmt={...row20tdct,车系:"瑞虎7A",车型名称:"瑞虎7A 2026款 1.5T 风尚型",
    变速箱:"机械式自动变速箱(AMT)",车款ID_汽车之家:"90013"};
  const rowTdi={...row20tdct,车系:"途锐T",车型名称:"途锐T 2026款 2.0TDI 豪华版",
    变速箱:"8挡手自一体",车款ID_汽车之家:"90014"};
  const rowGasVsDiesel={...row20tdct,车系:"哈弗H9D",车型名称:"哈弗H9D 2026款 2.0T 探境版",
    能源类型:"汽油",变速箱:"8挡手自一体",车款ID_汽车之家:"90015"};
  const rowMild48v={...row4matic,车系:"奔驰GLC48",车型名称:"2026款 GLC 300 L 4MATIC 时尚型",
    能源类型:"48V轻混系统",车款ID_汽车之家:"90016"};
  const rowFwdVsRwd={...row20tdct,车系:"瑞虎F",车型名称:"瑞虎F 2026款 1.5T 后驱 风尚版",
    驱动方式:"前置前驱",车款ID_汽车之家:"90017"};
  const rowAutoPark={...row20tdct,车系:"瑞虎P",车型名称:"瑞虎P 2026款 1.5T 自动泊车版",
    车款ID_汽车之家:"90018"};
  const rowTciVsL={...row20tdct,车系:"瑞虎L",车型名称:"瑞虎L 2026款 1.5L 豪华版",
    变速箱:"",车款ID_汽车之家:"90019"};
  const row7dctVs8dct={...row20tdct,车系:"瑞虎G",车型名称:"瑞虎G 2026款 2.0T 7DCT 尊贵版",
    变速箱:"7挡湿式双离合",车款ID_汽车之家:"90020"};
  const row6dsgVs7dsg={...row20tdct,车系:"途观D",车型名称:"途观D 2026款 2.0T 6DSG 尊贵版",
    变速箱:"",车款ID_汽车之家:"90021"};
  const row6atVs8at={...row20tdct,车系:"红旗A",车型名称:"红旗A 2026款 2.0T 6AT 尊贵版",
    变速箱:"6挡手自一体",车款ID_汽车之家:"90022"};
  const rowField7Vs8dct={...row20tdct,车系:"瑞虎H",车型名称:"瑞虎H 2026款 2.0T 尊贵版",
    变速箱:"7挡湿式双离合",车款ID_汽车之家:"90023"};
  const row20tdctVs15tdct={...row20tdct,车系:"瑞虎E",车型名称:"瑞虎E 2026款 2.0T DCT 尊贵版",
    车款ID_汽车之家:"90024"};
  const rowDispFieldConflict={...row20tdct,车系:"瑞虎V",车型名称:"瑞虎V 2026款 尊贵版",
    "排量(L)":"1.5",车款ID_汽车之家:"90025"};
  const prof=(overrides)=>({
    id:"80001",seriesId:"30953",series:"捷途山海L7 PLUS",year:"2026",name:"220km 五座精英版",price:"14.59",
    day:"2026-12-29",sha256:"c".repeat(64),
    dimensions:{"长(mm)":"4810","宽(mm)":"1930","高(mm)":"1705","轴距(mm)":"2820"},
    features:{"远程启动":"●"},values:{},
    profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"插电混动",
      "驱动方式":"前置前驱","发动机最大功率(kW)":"115","CLTC纯电续航(km)":"220"},
    ...overrides
  });
  h.state.conditionProfiles={version:1,records:[
    prof(),
    prof({id:"80002",seriesId:"30100",series:"捷途旅行者",name:"2.0TD AT XWD征服",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"汽油",
        "驱动方式":"前置四驱","发动机最大功率(kW)":"115"}}),
    prof({id:"80003",seriesId:"25152",series:"皓影",name:"e:HEV 2.0L 两驱锐·豪华版",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"油电混合",
        "驱动方式":"前置前驱","发动机最大功率(kW)":"115"}}),
    prof({id:"80004",seriesId:"12975",series:"奔驰GLE",name:"450 L 4MATIC 时尚型",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"汽油",
        "驱动方式":"前置四驱","发动机最大功率(kW)":"115"}}),
    prof({id:"80005",seriesId:"30201",series:"瑞虎7L",name:"1.5TCI-6DCT 风尚型",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"汽油",
        "驱动方式":"前置前驱","发动机最大功率(kW)":"115"}}),
    prof({id:"80006",seriesId:"30202",series:"瑞虎8",name:"2.0T 7DCT 尊贵版",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"汽油",
        "驱动方式":"前置前驱","发动机最大功率(kW)":"115"}}),
    prof({id:"80007",seriesId:"30203",series:"瑞虎9",name:"2.0T 8AT 尊贵版",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"汽油",
        "驱动方式":"前置前驱","发动机最大功率(kW)":"115"}}),
    prof({id:"80008",seriesId:"30204",series:"瑞虎9X",name:"2.0T 7DCT 尊贵版",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"汽油",
        "驱动方式":"前置前驱","发动机最大功率(kW)":"115"}}),
    prof({id:"80009",seriesId:"30205",series:"瑞虎7M",name:"1.5TCI-6DCT 风尚型",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"汽油",
        "驱动方式":"前置前驱","发动机最大功率(kW)":"115"}}),
    prof({id:"80010",seriesId:"30206",series:"瑞虎7A",name:"1.5TCI-6DCT 风尚型",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"汽油",
        "驱动方式":"前置前驱","发动机最大功率(kW)":"115"}}),
    prof({id:"80011",seriesId:"30207",series:"途锐T",name:"2.0TI 豪华版",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"汽油",
        "驱动方式":"前置前驱","发动机最大功率(kW)":"115"}}),
    prof({id:"80012",seriesId:"30208",series:"哈弗H9D",name:"2.0TD 探境版",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"柴油",
        "驱动方式":"前置前驱","发动机最大功率(kW)":"115"}}),
    prof({id:"80013",seriesId:"30209",series:"奔驰GLC48",name:"GLC 300 L 4MATIC 时尚型",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"汽油",
        "发动机特有技术":"48V+启发电机","驱动方式":"前置四驱","发动机最大功率(kW)":"115"}}),
    prof({id:"80014",seriesId:"30210",series:"瑞虎F",name:"1.5T 前驱 风尚版",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"汽油",
        "驱动方式":"前置前驱","发动机最大功率(kW)":"115"}}),
    prof({id:"80015",seriesId:"30211",series:"瑞虎P",name:"1.5T 泊车版",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"汽油",
        "驱动方式":"前置前驱","发动机最大功率(kW)":"115"}}),
    prof({id:"80016",seriesId:"30212",series:"瑞虎L",name:"1.5TCI 豪华版",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"汽油",
        "驱动方式":"前置前驱","发动机最大功率(kW)":"115"}}),
    prof({id:"80017",seriesId:"30213",series:"瑞虎G",name:"2.0T 8DCT 尊贵版",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"汽油",
        "驱动方式":"前置前驱","发动机最大功率(kW)":"115"}}),
    prof({id:"80018",seriesId:"30214",series:"途观D",name:"2.0T 7DSG 尊贵版",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"汽油",
        "驱动方式":"前置前驱","发动机最大功率(kW)":"115"}}),
    prof({id:"80019",seriesId:"30215",series:"红旗A",name:"2.0T 8AT 尊贵版",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"汽油",
        "驱动方式":"前置前驱","发动机最大功率(kW)":"115"}}),
    prof({id:"80020",seriesId:"30216",series:"瑞虎H",name:"2.0T 8DCT 尊贵版",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"汽油",
        "驱动方式":"前置前驱","发动机最大功率(kW)":"115"}}),
    prof({id:"80021",seriesId:"30217",series:"瑞虎E",name:"1.5T DCT 尊贵版",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"汽油",
        "驱动方式":"前置前驱","发动机最大功率(kW)":"115"}}),
    prof({id:"80022",seriesId:"30218",series:"瑞虎V",name:"2.0T DCT 尊贵版",
      profile:{"上市时间":"2025-08","整备质量(kg)":"1957","座位数(个)":"5","能源类型":"汽油",
        "驱动方式":"前置前驱","发动机最大功率(kW)":"115"}})
  ]};
  h.initializeRows([rowMatch,rowDistinct,rowManual,rowAuto,rowDispMismatch,rowDispOk,row4matic,row6mt,row20tdct,rowGearConflict,rowFieldGearConflict,rowGroup6mt,rowAmt,rowTdi,rowGasVsDiesel,rowMild48v,rowFwdVsRwd,rowAutoPark,rowTciVsL,row7dctVs8dct,row6dsgVs7dsg,row6atVs8at,rowField7Vs8dct,row20tdctVs15tdct,rowDispFieldConflict]);
  const byId=new Map(h.state.rows.map(r=>[r["车款ID_汽车之家"],r]));
  assert.equal(h.capabilityVerdict(byId.get("90001"),"remote_start").status,"多源一致");
  assert.equal(h.capabilityVerdict(byId.get("90002"),"remote_start").status,"单源提供");
  assert.equal(h.capabilityVerdict(byId.get("90003"),"remote_start").status,"单源提供");
  assert.equal(h.capabilityVerdict(byId.get("90004"),"remote_start").status,"多源一致");
  assert.equal(h.capabilityVerdict(byId.get("90005"),"remote_start").status,"单源提供");
  assert.equal(h.capabilityVerdict(byId.get("90006"),"remote_start").status,"多源一致");
  assert.equal(h.capabilityVerdict(byId.get("90007"),"remote_start").status,"多源一致");
  assert.equal(h.capabilityVerdict(byId.get("90008"),"remote_start").status,"单源提供");
  assert.equal(h.capabilityVerdict(byId.get("90009"),"remote_start").status,"多源一致");
  assert.equal(h.capabilityVerdict(byId.get("90010"),"remote_start").status,"单源提供");
  assert.equal(h.capabilityVerdict(byId.get("90011"),"remote_start").status,"单源提供");
  assert.equal(h.capabilityVerdict(byId.get("90012"),"remote_start").status,"单源提供");
  assert.equal(h.capabilityVerdict(byId.get("90013"),"remote_start").status,"单源提供");
  assert.equal(h.capabilityVerdict(byId.get("90014"),"remote_start").status,"单源提供");
  assert.equal(h.capabilityVerdict(byId.get("90015"),"remote_start").status,"单源提供");
  assert.equal(h.capabilityVerdict(byId.get("90016"),"remote_start").status,"多源一致");
  assert.equal(h.capabilityVerdict(byId.get("90017"),"remote_start").status,"单源提供");
  assert.equal(h.capabilityVerdict(byId.get("90018"),"remote_start").status,"单源提供");
  assert.equal(h.capabilityVerdict(byId.get("90019"),"remote_start").status,"单源提供");
  assert.equal(h.capabilityVerdict(byId.get("90020"),"remote_start").status,"单源提供");
  assert.equal(h.capabilityVerdict(byId.get("90021"),"remote_start").status,"单源提供");
  assert.equal(h.capabilityVerdict(byId.get("90022"),"remote_start").status,"单源提供");
  assert.equal(h.capabilityVerdict(byId.get("90023"),"remote_start").status,"单源提供");
  assert.equal(h.capabilityVerdict(byId.get("90024"),"remote_start").status,"单源提供");
  assert.equal(h.capabilityVerdict(byId.get("90025"),"remote_start").status,"单源提供");
});

test("general numeric precision downgrade reconciles finer OEM and multi-source readings while guarding same-precision and price conflicts", () => {
  const {hooks:h} = catalogueApp();
  const now = Math.floor(Date.now() / 1000);
  const sha = "a".repeat(64);
  const trims = [
    { name: "103度后驱Max版", price: "22.99", year: "2026",
      values: { "长(mm)": "4858", "宽(mm)": "1900", "高(mm)": "1450", "轴距(mm)": "2928", "百公里加速(s)": "4.62", "电池能量(kWh)": "103.05", "最小转弯半径(m)": "5.42" } },
    { name: "75度后驱Max版", price: "20.39", year: "2026",
      values: { "长(mm)": "4858", "宽(mm)": "1900", "高(mm)": "1450", "轴距(mm)": "2928", "百公里加速(s)": "5.42" } },
    { name: "103度四驱Max版", price: "24.99", year: "2026",
      values: { "长(mm)": "4858", "宽(mm)": "1900", "高(mm)": "1450", "轴距(mm)": "2928", "百公里加速(s)": "2.95" } },
    { name: "75度四驱Max版", price: "22.39", year: "2026",
      values: { "长(mm)": "4858", "宽(mm)": "1900", "高(mm)": "1450", "轴距(mm)": "2928", "百公里加速(s)": "4.60" } },
    { name: "75度运动版", price: "21.99", year: "2026",
      values: { "长(mm)": "4858", "宽(mm)": "1900", "高(mm)": "1450", "轴距(mm)": "2928", "百公里加速(s)": "5.10" } },
    { name: "75度越野版", price: "23.99", year: "2026",
      values: { "长(mm)": "4858", "宽(mm)": "1900", "高(mm)": "1450", "轴距(mm)": "2928", "接近角(°)": "18.51", "液晶仪表尺寸(in)": "10.24", "综合油耗(L/100km)": "7.91" } },
    { name: "75度探索版", price: "24.39", year: "2026",
      values: { "长(mm)": "4858", "宽(mm)": "1900", "高(mm)": "1450", "轴距(mm)": "2928", "接近角(°)": "18.51", "综合油耗(L/100km)": "WLTC:7.904" } },
    { name: "75度基准版", price: "24.89", year: "2026",
      values: { "长(mm)": "4858", "宽(mm)": "1900", "高(mm)": "1450", "轴距(mm)": "2928", "百公里加速(s)": "4.6", "电池能量(kWh)": "103" } },
  ];
  h.state.trimFeeds = [{
    version: 1,
    documents: [{
      id: "zeekr:GMY_007__03", checked: now, sha256: sha, series: "极氪007", title: "焕新极氪007", year: "",
      url: "https://www.zeekrlife.com/config?modelYearCode=GMY_007__03&modelInfoId=5",
      trims,
    }],
    sheets: {
      "zeekr:GMY_007__03": [
        sha,
        trims.map(t => [t.name, t.price, t.year]),
        [
          ["百公里加速(s)", ["4.62", "5.42", "2.95", "4.60", "5.10", "4.62", "4.62", "4.6"]],
          ["电池能量(kWh)", ["103.05", "75", "103.05", "75", "103", "75", "75", "103"]],
          ["最小转弯半径(m)", ["5.42", "5.42", "5.42", "5.42", "5.42", "5.42", "5.42", "5.42"]],
          ["中控屏幕尺寸", ["15.4英寸", "15.4英寸", "15.4英寸", "15.4英寸", "15.6英寸", "15.4英寸", "15.4英寸", "15.4英寸"]],
          ["接近角(°)", ["18", "18", "18", "18", "18", "18.51", "18.51", "18"]],
          ["液晶仪表尺寸(in)", ["10.25", "10.25", "10.25", "10.25", "10.25", "10.24", "10.25", "10.25"]],
          ["综合油耗(L/100km)", ["", "", "", "", "WLTC:7.8", "7.91", "WLTC:7.904", ""]],
        ],
      ],
    },
  }];
  h.initializeRows([
    // 1. Official 4.62 vs sources 4.6 & labeled multi-source prior facts ("最小转弯半径(m) · 5.4") vs official 5.42
    { ...row("汽车之家+易车", 2026, "2026款 103度后驱Max版"), 品牌: "极氪", 车系: "极氪007", 能源类型: "纯电动",
      官方指导价: "22.99万", "长(mm)": "4858", "宽(mm)": "1900", "高(mm)": "1450", "轴距(mm)": "2928",
      "百公里加速(s)": "4.6", "电池能量(kWh)": "103.1", "最小转弯半径(m)": "汽车之家:5.4|易车:5.4m" },
    // 2. Official 5.42 vs single-source 5.40 (explicit 2-decimal trailing zero preserved -> real conflict!)
    { ...row("仅汽车之家", 2026, "2026款 75度后驱Max版"), 品牌: "极氪", 车系: "极氪007", 能源类型: "纯电动",
      官方指导价: "20.39万", "长(mm)": "4858", "宽(mm)": "1900", "高(mm)": "1450", "轴距(mm)": "2928",
      "百公里加速(s)": "5.40" },
    // 3. Official 2.95 vs source 2.9 (half-up rounds to 3.0 != 2.9 -> real conflict!)
    { ...row("仅汽车之家", 2026, "2026款 103度四驱Max版"), 品牌: "极氪", 车系: "极氪007", 能源类型: "纯电动",
      官方指导价: "24.99万", "长(mm)": "4858", "宽(mm)": "1900", "高(mm)": "1450", "轴距(mm)": "2928",
      "百公里加速(s)": "2.9" },
    // 3b. Official 4.60 (explicit 2 decimals!) vs source 4.62 -> same precision conflict, must stay flagged!
    { ...row("仅汽车之家", 2026, "2026款 75度四驱Max版"), 品牌: "极氪", 车系: "极氪007", 能源类型: "纯电动",
      官方指导价: "22.39万", "长(mm)": "4858", "宽(mm)": "1900", "高(mm)": "1450", "轴距(mm)": "2928",
      "百公里加速(s)": "4.62" },
    // 3c. Multi-source precision merge (15.4 vs 15 -> 15.4) must STILL compare against conflicting OEM 15.6, and coarser OEM 103 must keep finest 103.14 regardless of source order!
    { ...row("汽车之家+易车", 2026, "2026款 75度运动版"), 品牌: "极氪", 车系: "极氪007", 能源类型: "纯电动",
      官方指导价: "21.99万", "长(mm)": "4858", "宽(mm)": "1900", "高(mm)": "1450", "轴距(mm)": "2928",
      "百公里加速(s)": "汽车之家:4.6|易车:4.62", "中控屏幕尺寸": "汽车之家:15.4英寸|易车:15英寸",
      "电池能量(kWh)": "汽车之家:103.1|易车:103.14", "最小转弯半径(m)": "汽车之家:5.42|易车:5.4",
      "综合油耗(L/100km)": "WLTC:7.90/7.904" },
    // 3d. Aliased single-source trailing zeros and cycle-less OEM reading (7.91 vs WLTC:7.9) must stay protected!
    { ...row("仅汽车之家", 2026, "2026款 75度越野版"), 品牌: "极氪", 车系: "极氪007", 能源类型: "纯电动",
      官方指导价: "23.99万", "长(mm)": "4858", "宽(mm)": "1900", "高(mm)": "1450", "轴距(mm)": "2928",
      approach_angle: "18.50", "仪表屏幕尺寸(英寸)": "10.20", "综合油耗(L/100km)": "WLTC:7.9" },
    // 3e. Aliased single-source genuine 1-decimal value and cycle-aliased trailing-zero field (WLTC综合油耗(L/100km): "7.90") reconcile cleanly with WLTC:7.904 without untagged cycle pollution!
    { ...row("仅汽车之家", 2026, "2026款 75度探索版"), 品牌: "极氪", 车系: "极氪007", 能源类型: "纯电动",
      官方指导价: "24.39万", "长(mm)": "4858", "宽(mm)": "1900", "高(mm)": "1450", "轴距(mm)": "2928",
      approach_angle: "18.5", "WLTC综合油耗(L/100km)": "7.90" },
    // 3f. Coarser OEM reading (4.6 / 103) via applyOfficialReading must retain unique finest multi-source value (4.62 / 103.14)!
    { ...row("汽车之家+易车", 2026, "2026款 75度基准版"), 品牌: "极氪", 车系: "极氪007", 能源类型: "纯电动",
      官方指导价: "24.89万", "长(mm)": "4858", "宽(mm)": "1900", "高(mm)": "1450", "轴距(mm)": "2928",
      "百公里加速(s)": "汽车之家:4.6|易车:4.62", "电池能量(kWh)": "汽车之家:103.1|易车:103.14" },
    // 4. General multi-source precision downgrade across accel, battery, cycle consumption, and arbitrary numeric columns
    { ...row("懂车帝+汽车之家+易车", 2026, "通用精度核对款"), 品牌: "测试牌", 车系: "测试车", 能源类型: "插电式混合动力",
      官方指导价: "15.00万",
      "百公里加速(s)": "汽车之家:4.6|易车:4.62",
      "最小转弯半径(m)": "懂车帝:5.4|汽车之家:5.42m",
      "中控屏幕尺寸": "汽车之家:15.4英寸|易车:15英寸",
      "综合油耗(L/100km)": "WLTC:7.9|WLTC:7.91" },
    // 5. Price rounding below 2 decimals, unwindowed fast-charge minutes, wrong column units, cycle trailing-zero conflicts, and aliased multi-source trailing-zero conflicts MUST stay flagged
    { ...row("懂车帝+汽车之家", 2026, "价格边界守卫款"), 品牌: "测试牌", 车系: "测试车B", 能源类型: "插电式混合动力",
      "官方指导价": "懂车帝:14.99万|汽车之家:15万",
      "快充时间[min]": "汽车之家:12|易车:11.7",
      "电池能量(kWh)": "懂车帝:103|汽车之家:103.4km",
      "综合油耗(L/100km)": "WLTC:7.90|WLTC:7.91",
      "纯电续航(km)": "CLTC:500.0/500.4",
      "百公里耗电量(kWh/100km)": "汽车之家:14.0|易车:CLTC:14.01",
      "实测平均电耗(kWh/100km)": "汽车之家:14|易车:14.4",
      "气缸数(个)": "汽车之家:4|易车:4.4",
      "驱动电机数": "汽车之家:2|易车:2.4" },
    { ...row("仅汽车之家", 2026, "别名尾零跨源款"), 品牌: "测试牌", 车系: "测试车C", 能源类型: "纯电动",
      官方指导价: "16.00万", "跨源归并ID": "visible-f-v5:bbbbccccddddeeeeffff1111",
      approach_angle: "18.50", "CLTC百公里耗电量(kWh/100km)": "14.0" },
    { ...row("仅易车", 2026, "别名尾零跨源款"), 品牌: "测试牌", 车系: "测试车C", 能源类型: "纯电动",
      官方指导价: "16.00万", "跨源归并ID": "visible-f-v5:bbbbccccddddeeeeffff1111",
      "接近角(°)": "18.51", "百公里耗电量(kWh/100km)": "14.01" },
  ]);
  const z103 = h.state.rows.find(r => r["车型名称"].includes("103度后驱Max版"));
  assert.equal(z103["百公里加速(s)"], "4.62");
  assert.equal(z103["电池能量(kWh)"], "103.05");
  assert.ok(!h.flagged(h.fieldNotes(z103).get("百公里加速(s)")));
  assert.equal(h.fieldNotes(z103).get("百公里加速(s)").status, "车企核实");
  assert.ok(!h.flagged(h.fieldNotes(z103).get("电池能量(kWh)")));
  assert.equal(z103["最小转弯半径(m)"], "5.42");
  assert.ok(!h.flagged(h.fieldNotes(z103).get("最小转弯半径(m)")));

  const z75 = h.state.rows.find(r => r["车型名称"].includes("75度后驱Max版"));
  assert.ok(h.flagged(h.fieldNotes(z75).get("百公里加速(s)")), "5.40 vs 5.42 has same 2-decimal precision and must stay flagged");

  const zAwd = h.state.rows.find(r => r["车型名称"].includes("103度四驱Max版"));
  assert.ok(h.flagged(h.fieldNotes(zAwd).get("百公里加速(s)")), "2.95 rounds to 3.0 != 2.9 and must stay flagged");
  const zTrail = h.state.rows.find(r => r["车型名称"].includes("75度四驱Max版"));
  assert.ok(h.flagged(h.fieldNotes(zTrail).get("百公里加速(s)")), "official 4.60 preserves 2-decimal precision and conflicts with 4.62");
  const zSport = h.state.rows.find(r => r["车型名称"].includes("75度运动版"));
  assert.equal(zSport["百公里加速(s)"], "5.1");
  assert.equal(zSport["电池能量(kWh)"], "103.14", "coarser OEM 103 must retain unique finest observation 103.14 instead of 103.1");
  assert.ok(!h.flagged(h.fieldNotes(zSport).get("电池能量(kWh)")));
  assert.equal(zSport["最小转弯半径(m)"], "5.42", "reversed finer-first observation order also retains unique finest 5.42");
  assert.ok(!h.flagged(h.fieldNotes(zSport).get("最小转弯半径(m)")));
  assert.ok(h.flagged(h.fieldNotes(zSport).get("中控屏幕尺寸")), "precision-merged 15.4 must still surface conflicting OEM 15.6");
  assert.ok(h.flagged(h.fieldNotes(zSport).get("综合油耗(L/100km)")), "slash-joined WLTC:7.90/7.904 merged to WLTC:7.904 must still surface conflicting OEM WLTC:7.8");
  const zOffroad = h.state.rows.find(r => r["车型名称"].includes("75度越野版"));
  assert.ok(h.flagged(h.fieldNotes(zOffroad).get("接近角(°)")), "aliased approach_angle 18.50 preserves 2 decimals and conflicts with OEM 18.51");
  assert.ok(h.flagged(h.fieldNotes(zOffroad).get("液晶仪表尺寸(in)")), "aliased 仪表屏幕尺寸(英寸) 10.20 preserves 2 decimals and conflicts with OEM 10.24");
  assert.equal(zOffroad["综合油耗(L/100km)"], "WLTC:7.9", "unqualified OEM 7.91 must not overwrite or strip WLTC cycle");
  assert.equal(h.fieldNotes(zOffroad).get("综合油耗(L/100km)"), undefined, "unqualified OEM 7.91 must not cross-cycle verify WLTC:7.9");
  const zExplore = h.state.rows.find(r => r["车型名称"].includes("75度探索版"));
  assert.equal(zExplore["接近角(°)"], "18.51");
  assert.ok(!h.flagged(h.fieldNotes(zExplore).get("接近角(°)")), "aliased 1-decimal approach_angle 18.5 reconciles with OEM 18.51");
  assert.equal(zExplore["综合油耗(L/100km)"], "WLTC:7.904", "cycle-aliased WLTC综合油耗 7.90 tags WLTC:7.90 cleanly without empty-cycle pollution and reconciles with WLTC:7.904");
  assert.equal(h.fieldNotes(zExplore).get("综合油耗(L/100km)")?.status, "车企核实");
  const zBase = h.state.rows.find(r => r["车型名称"].includes("75度基准版"));
  assert.equal(zBase["百公里加速(s)"], "4.62", "coarser OEM 4.6 via applyOfficialReading must retain finest 4.62");
  assert.equal(zBase["电池能量(kWh)"], "103.14", "coarser OEM 103 via applyOfficialReading must retain finest 103.14");

  const gen = h.state.rows.find(r => r["车型名称"].includes("通用精度核对款"));
  assert.equal(gen["百公里加速(s)"], "4.62");
  assert.ok(!h.flagged(h.fieldNotes(gen).get("百公里加速(s)")));
  assert.equal(gen["最小转弯半径(m)"], "5.42");
  assert.ok(!h.flagged(h.fieldNotes(gen).get("最小转弯半径(m)")));
  assert.equal(gen["中控屏幕尺寸"], "15.4");
  assert.ok(!h.flagged(h.fieldNotes(gen).get("中控屏幕尺寸")));
  assert.equal(gen["综合油耗(L/100km)"], "WLTC:7.91");
  assert.ok(!h.flagged(h.fieldNotes(gen).get("综合油耗(L/100km)")));

  const priceGuard = h.state.rows.find(r => r["车型名称"].includes("价格边界守卫款"));
  assert.ok(h.flagged(h.fieldNotes(priceGuard).get("官方指导价")), "14.99万 vs 15万 must remain a real price conflict");
  assert.ok(h.flagged(h.fieldNotes(priceGuard).get("快充时间[min]")), "unwindowed fast-charge minutes must stay guarded by reconcileChargeWindows");
  assert.ok(h.flagged(h.fieldNotes(priceGuard).get("电池能量(kWh)")), "mismatched explicit unit (km in kWh column) must stay flagged");
  assert.ok(h.flagged(h.fieldNotes(priceGuard).get("综合油耗(L/100km)")), "multi-observation WLTC:7.90|WLTC:7.91 preserves trailing zero and must stay flagged");
  assert.ok(h.flagged(h.fieldNotes(priceGuard).get("纯电续航(km)")), "multi-observation CLTC:500.0/500.4 preserves trailing zero and must stay flagged");
  assert.ok(h.flagged(h.fieldNotes(priceGuard).get("百公里耗电量(kWh/100km)")), "unqualified 14.0 must not merge with cycle-tagged CLTC:14.01");
  assert.ok(h.flagged(h.fieldNotes(priceGuard).get("实测平均电耗(kWh/100km)")), "integer road-test consumption 14 must not merge with 14.4");
  assert.ok(h.flagged(h.fieldNotes(priceGuard).get("气缸数(个)")), "integer count column 气缸数(个) must never reconcile 4 vs 4.4");
  assert.ok(h.flagged(h.fieldNotes(priceGuard).get("驱动电机数")), "integer count column 驱动电机数 must never reconcile 2 vs 2.4");
  const aliasCross = h.state.rows.find(r => r["车型名称"].includes("别名尾零跨源款"));
  assert.ok(h.flagged(h.fieldNotes(aliasCross).get("接近角(°)")), "aliased multi-source 18.50 vs 18.51 must remain flagged");
  assert.ok(h.flagged(h.fieldNotes(aliasCross).get("百公里耗电量(kWh/100km)")), "field-named CLTC百公里耗电量 14.0 must not merge with unqualified 14.01");
});

test("panelBooks trusts dynamically discovered official BMW/FAW-VW/Haval routes only on exact verified origins", () => {
  const {hooks:h} = catalogueApp();
  const now = Math.floor(Date.now() / 1000);
  const sha = "b".repeat(64);
  h.state.officialBrands = {
    version: 1,
    brands: [
      { brand: "宝马", adapter: "", sources: [["bmwMap", "https://www.bmw.com.cn/sitemap.xml", ""]], single: 10 },
    ],
  };
  const goodTrim = { name: "M3 雷霆版", price: "86.39", year: "2026", validFrom: "2026-11",
    modelCode: "G80", variantCode: "G80_M3", values: { "长(mm)": "4803", "宽(mm)": "1903", "轴距(mm)": "2857" } };
  h.state.trimFeeds = [{
    version: 1,
    documents: [
      { id: "cn:bmwWebG80", brand: "宝马", series: "宝马M3", checked: now, sha256: sha,
        url: "https://www.bmw.com.cn/zh/all-models/m-series/m3/2024/specsheet.html", trims: [goodTrim] },
      { id: "cn:bmwWebG99", brand: "宝马", series: "宝马M5", checked: now, sha256: sha,
        url: "https://evil.invalid/zh/all-models/m-series/m5/2024/specsheet.html",
        trims: [{ ...goodTrim, name: "M5", price: "146.89", modelCode: "G99", variantCode: "G99_M5" }] },
    ],
    sheets: {
      "cn:bmwWebG80": [sha, [[goodTrim.name, goodTrim.price, goodTrim.year]], [["远程发动机启动", ["●"]]]],
      "cn:bmwWebG99": [sha, [["M5", "146.89", "2026"]], [["远程发动机启动", ["●"]]]],
    },
  }];
  h.initializeRows([
    { ...row("仅汽车之家", 2026, "2026款 M3 雷霆版"), 品牌: "宝马", 车系: "宝马M3", 能源类型: "汽油",
      官方指导价: "86.39万", 上市时间: "2026-11", "长(mm)": "4803", "宽(mm)": "1903", "轴距(mm)": "2857", "远程启动": "●" },
    { ...row("仅汽车之家", 2026, "2026款 M5"), 品牌: "宝马", 车系: "宝马M5", 能源类型: "插电式混合动力",
      官方指导价: "146.89万", 上市时间: "2026-11", "长(mm)": "4803", "宽(mm)": "1903", "轴距(mm)": "2857", "远程启动": "●" },
  ]);
  const m3 = h.state.rows.find(r => r["车系"] === "宝马M3");
  const m5 = h.state.rows.find(r => r["车系"] === "宝马M5");
  assert.equal(h.capabilityVerdict(m3, "remote_start").status, "多源一致");
  assert.equal(h.capabilityVerdict(m5, "remote_start").status, "单源提供");
});

test("shared evidence uses projected numeric readings without modifying filters or losing local keys", () => {
  const {hooks} = loadAppForTest();
  hooks.state.config = {conditions: [], defaultVisibleColumns: ["长(mm)"]};
  hooks.initializeRows([{...row("汽车之家",2026,"样本"),"长(mm)":"4650","车门数(个)":"5","风阻系数(Cd)":"未知"}]);
  const rows = hooks.state.rows;
  const before = JSON.stringify(rows);
  const report = hooks.marketEvidence.snapshot(rows);
  assert.equal(report.market,"CN");
  assert.equal(report.fields.phone_key,"蓝牙/数字钥匙");
  assert.equal(report.variants.length,1);
  const cells = report.variants[0].cells;
  assert.equal(Object.keys(cells).length,15);
  assert.deepEqual(Array.from(cells.length_mm.values),[4650]);
  assert.equal(cells.doors.observed,true);
  assert.equal(cells.drag_cd.observed,false);
  assert.equal(hooks.marketEvidence.coverage(rows).find(x=>x.field==="length_mm").observed,1);
  assert.equal(JSON.stringify(rows),before);
});

test("market evidence follows the live column list and preserves a local field without changing the shared group", () => {
  const {hooks:h}=loadAppForTest();
  h.state.config={conditions:[],defaultVisibleColumns:["前轮距(mm)"]};
  h.initializeRows([{...row("汽车之家",2026,"样本"),"前轮距(mm)":"1630","驱动方式":"前置前驱"}]);
  const model=h.marketEvidence;
  const key="local:前轮距(mm)";
  assert.equal(model.definitions().get(key),"前轮距(mm)");
  const report=model.snapshot(h.state.rows,key);
  assert.equal(report.units[key],"mm");
  assert.deepEqual(Array.from(report.variants[0].cells[key].values),[1630]);
  assert.equal(Object.keys(model.snapshot(h.state.rows).fields).length,15);
  assert.equal(model.definitions().has("local:长(mm)"),false);
  h.state.columns=[];
  assert.throws(()=>model.snapshot(h.state.rows,key),/Unknown evidence field/);
});

test("常见条件按硬件归并车载冰箱、磁吸点位和螺纹供电，排除相似配件",()=>{
  for (const [id,yes,no] of [
    ["vehicle_fridge",[
      {"车载冰箱功能":"加热|冷藏|冷冻"},{"中央冷暖箱":"●"},{"车载冷藏箱":"○ 3000元"},
      {"8.2L车载冷暖箱(-6°C-50°C)":"标配"},{"冰箱":"压缩机式"},
      {"冰箱包":"○ 1000元"},{"冰箱+越野包":"选配"},{"豪华座舱套装（含冰箱）":"●"},
      {"选装包列表":JSON.stringify({"舒享升级包":{状态:"○ 18000元",描述:"座椅按摩、6.9L智能冷暖冰箱"}})}
    ],[
      {"车载冰箱_1":"压缩机冷藏，5L","车载冰箱_2":"-"},{"车载冰箱_1":"●5L","车载冰箱_2":"×"},
      {"车载冰箱":"不支持"},{"车载冰箱功能":"-"},{"冰箱饰板":"标配"},{"车载冰箱插座":"●"},
      {"加热/制冷杯架":"●"},{"冷暖箱控制":"●"},{"便携车载冰箱":"●"},
      {"选装包列表":JSON.stringify({"舒享升级包":{状态:"-",描述:"6.9L智能冷暖冰箱"}})}
    ]],
    ["magnetic_mount",[
      {"全车9处磁吸生态接口":"●"},{"磁吸生态接口数量(个)":9},{"IM MAG磁吸拓展坞_2":"支持"},
      {"座椅磁吸拓展接口":"标配"},{"前排椅背带电磁吸多功能接口":"●右侧"},{"磁吸点*5":"●"}
    ],[
      {"磁吸接口数量":"0"},{"磁吸点位":"未配备"},{"磁吸无线充电面板":"●"},{"磁吸手机支架":"●"},
      {"磁吸点位拓展件":"○"},{"磁吸眼镜盒":"支持"},{"后桥磁吸式机械差速锁":"●"}
    ]],
    ["powered_threaded_port",[
      {"主驾螺纹生态接口（带电）":"●"},{"螺纹拓展口":"●3个（含1个带电螺纹孔）"},
      {"螺纹接口":"支持供电"},{"螺纹接口":"可供电"},{"螺纹接口":"支持12W"},
      {"车内50W1/4螺纹接口":"2个"},{"螺纹接口":"支持27W供电"},{"螺纹供电接口":"选装"}
    ],[
      {"螺纹接口":"●","USB供电接口":"27W"},{"螺纹生态接口":"3个"},{"全车5个1/4英寸标准螺纹接口":"●"},
      {"非带电螺纹接口":"●"},{"非供电螺纹接口":"选装"},{"螺纹接口充电器":"●"},{"螺纹接口电源适配器":"选装"},
      {"不支持供电的螺纹接口":"●","螺纹供电接口":"支持"},
      {"螺纹供电接口":"汽车之家:●|懂车帝:不支持供电"},{"螺纹接口":"汽车之家:支持12W|懂车帝:无法供电"},
      {"螺纹接口":"不支持供电"},{"螺纹供电转接环":"○"},{"电动磁吸接口":"●"},{"螺纹供电接口":"无"}
    ]]
  ]) {
    const {hooks:h,condition,config}=strictFilterContext(id);
    assert.equal(condition.defaultEnabled,false);
    assert.equal(config.filterTaxonomy.flatMap(c=>c.sections).filter(s=>s.conditionIds.includes(id)).length,1);
    for(const values of yes) assert.equal(h.conditionMatches(values,condition),true,JSON.stringify(values));
    for(const values of [...no,{}, {[condition.label]:"汽车之家:●|懂车帝:不支持"}])
      assert.equal(h.conditionMatches(values,condition),false,JSON.stringify(values));
  }
});

test("座舱条件保留原数据、同年款证据、可选状态和旧筛选历史",()=>{
  const {hooks:h,condition}=strictFilterContext("powered_threaded_port",December2026);
  const base={...row("懂车帝",2026,"样本"),品牌:"小米汽车",车系:"小米SU7",车型名称:"2026款 902km 后驱Pro",
    年款:"2026",车载冰箱功能:"冷藏|冷冻", "智能冷暖冰箱":"○"};
  h.initializeRows([base]);
  const car=h.state.rows[0];
  assert.equal(h.state.featureFilters.powered_threaded_port,undefined);
  assert.equal(car["车载冰箱"],"选配");
  assert.ok(!h.state.columns.includes("智能冷暖冰箱"));
  assert.match(car["车载冰箱功能"],/冷藏/);
  assert.ok(h.state.columns.includes("螺纹供电接口"));
  assert.equal(h.columnPath("可磁吸点位").id,"interior/convenience");
  h.state.featureFilters={powered_threaded_port:true};
  assert.ok(h.conditionMatches(car,condition));
  const evidence=h.marketEvidence.snapshot([car],"local:螺纹供电接口").variants[0].cells["local:螺纹供电接口"];
  assert.match(evidence.evidence[0].reference,/ithome/);
  assert.deepEqual([...h.fieldNotes(car).get("螺纹供电接口").cabin.sources],["车型资料"]);
  assert.deepEqual([...h.fieldNotes(car).get("车载冰箱").cabin.sources],["懂车帝"]);
  h.initializeRows([{...base,"不支持供电的螺纹接口":"●"}]);
  assert.equal(h.state.rows[0]["螺纹供电接口"],"冲突");
  for (const claim of ["无法供电","不支持供电"]) {
    h.initializeRows([{...base,"螺纹供电接口":claim}]);
    const disputed=h.state.rows[0];
    h.state.featureFilters={powered_threaded_port:true};
    assert.equal(disputed["螺纹供电接口"],"冲突");
    assert.equal(h.conditionMatches(disputed,condition),false);
    const cell=h.marketEvidence.snapshot([disputed],"local:螺纹供电接口").variants[0].cells["local:螺纹供电接口"];
    assert.ok(cell.evidence.some(f=>f.value.includes(claim)));
    assert.ok(cell.evidence.some(f=>f.reference?.includes("ithome")));
  }
  h.initializeRows([{...base,年款:"2024",车型名称:"2024款 后驱Pro"}]);
  h.state.featureFilters={powered_threaded_port:true};
  assert.equal(h.conditionMatches(h.state.rows[0],condition),false);
});

test("exclude_hima hierarchical sub-filters support OEM-prefixed 五界/三境, other Huawei ADAS, and auto-detected future X界/X境 brands", () => {
  const { hooks: h, elements } = catalogueApp();
  const sample = (brand, series, name, extra = {}) => ({
    ...row("懂车帝", 2026, name),
    品牌: brand, 车系: series, 能源类型: "纯电动", ...extra
  });
  h.initializeRows([
    sample("AITO", "问界M7", "问界M7 Max"),
    sample("智界", "智界R7", "智界R7 Ultra"),
    sample("享界", "享界S9", "享界S9 Max"),
    sample("尊界", "尊界S800", "尊界S800 旗舰"),
    sample("尚界", "尚界H5", "尚界H5 Pro"),
    sample("启境", "启境GT7", "启境GT7 Ultra"),
    sample("奕境", "奕境X9", "奕境X9 Max"),
    sample("华境", "华境S", "华境S 旗舰"),
    // Future auto-detected 2-char X界 & X境 brands with Huawei ADAS (plus a sparse sibling trim on the same brand)
    sample("星界", "星界S1", "星界S1 乾崑版", { 辅助驾驶系统: "华为乾崑智驾 ADS 4" }),
    sample("星界", "星界S1", "星界S1 留白款", { 辅助驾驶系统: "-" }),
    sample("瑞境", "瑞境X5", "瑞境X5 智驾版", { 智驾方案合作: "○ 华为乾崑智驾" }),
    // Other Huawei ADAS vehicles (including 3-char *界, trim-name-only ADS, and chip MDC610)
    sample("阿维塔", "阿维塔07", "阿维塔07 Pro", { 辅助驾驶系统: "华为乾崑智驾 ADS 4" }),
    sample("深蓝汽车", "深蓝S07", "2026款 230Max华为乾崑ADS SE版", { 辅助驾驶系统: "-" }),
    sample("三字界", "三字界A1", "三字界A1 智驾版", { 辅助驾驶芯片: "华为MDC610" }),
    // Non-Huawei false-positive guards (MUST NEVER be excluded!)
    sample("示界", "示界06", "示界06 520", { 辅助驾驶系统: "L2基础辅助" }),
    sample("超境汽车", "共创版", "超境共创版", { 辅助驾驶系统: "L2" }),
    sample("别克", "别克至境E7", "别克至境E7 智驾版", { 辅助驾驶系统: "Momenta" }),
    sample("宝骏", "宝骏享境", "宝骏享境 旗舰", { 辅助驾驶系统: "灵眸智驾" }),
    sample("大众", "揽境", "揽境 380TSI", { 手机互联映射: "HUAWEI HiCar", 音响品牌: "HUAWEI SOUND", 车载智能系统: "HarmonyOS" }),
    sample("福特", "锐界", "锐界L", { 电动机品牌: "华为DriveONE" }),
  ]);
  h.state.rangeFilters = {};
  h.state.featureFilters = { remote_start: true, exclude_hima: h.state.featureFilters.exclude_hima };
  h.renderEverything();

  const names = () => Array.from(h.getFilteredRows(), r => r["车型名称"]).sort();
  const nonHuawei = ["示界06 520", "超境共创版", "别克至境E7 智驾版", "宝骏享境 旗舰", "揽境 380TSI", "锐界L"].sort();
  const jingCars = ["启境GT7 Ultra", "奕境X9 Max", "华境S 旗舰", "瑞境X5 智驾版"];
  const otherHuaweiCars = ["阿维塔07 Pro", "2026款 230Max华为乾崑ADS SE版", "三字界A1 智驾版"];

  // Default state: 屏蔽“界” checked (excludes 五界 + auto-detected 星界), while 屏蔽“境” and 其它华为智驾 default unchecked
  assert.deepEqual(
    names(),
    nonHuawei.concat(jingCars, otherHuaweiCars).sort(),
    "default exclude_hima checks only 界 (五界 + auto-detected 新界) and leaves 境 & 其它华为智驾 unchecked"
  );
  assert.deepEqual({ ...h.state.featureFilters.exclude_hima }, { jie: true, jing: false, other_huawei_adas: false });

  // Verify expandable sub-filter panel contains OEM-prefixed 五界, 三境, auto-detected 星界/瑞境, and 其它华为智驾
  const core = elements.get("coreConditionList");
  const himaWrapper = descendants(core).find(el => el.className === "center-condition-item" && el.dataset.conditionId === "exclude_hima");
  assert.equal(himaWrapper.dataset.expanded, "false");
  const toggleBtn = descendants(himaWrapper).find(el => el.className === "hima-subfilter-toggle");
  core.dispatch("click", { target: toggleBtn });
  const expandedWrapper = descendants(core).find(el => el.className === "center-condition-item" && el.dataset.conditionId === "exclude_hima");
  assert.equal(expandedWrapper.dataset.expanded, "true");
  const labelsText = descendants(expandedWrapper).filter(el => el.tagName === "LABEL").map(el => el.children.map(c => c.textContent || "").join(""));
  for (const expectedLabel of [
    "屏蔽鸿蒙智行", "屏蔽“界”", "赛力斯·问界", "奇瑞·智界", "北汽·享界", "江淮·尊界", "上汽·尚界", "星界（自动识别）",
    "屏蔽“境”", "广汽·启境", "东风·奕境", "宝骏·华境", "瑞境（自动识别）", "屏蔽其它华为智驾车型"
  ]) {
    assert.ok(labelsText.includes(expectedLabel), "missing sub-filter label: " + expectedLabel);
  }

  const findBox = pred => descendants(core).find(el => el.type === "checkbox" && pred(el));
  // Verify default checkbox states in panel
  assert.equal(findBox(el => el.dataset.conditionId === "exclude_hima").checked, true);
  assert.equal(findBox(el => el.dataset.conditionId === "exclude_hima").indeterminate, true);
  assert.equal(findBox(el => el.dataset.himaGroup === "jie" && !el.dataset.himaMake).checked, true);
  assert.equal(findBox(el => el.dataset.himaGroup === "jie" && !el.dataset.himaMake).indeterminate, false);
  assert.equal(findBox(el => el.dataset.himaGroup === "jing" && !el.dataset.himaMake).checked, false);
  assert.equal(findBox(el => el.dataset.himaGroup === "other_huawei_adas").checked, false);
  assert.ok(descendants(elements.get("selectedTags")).some(el => el.textContent === "屏蔽鸿蒙智行：界"));

  // Checking 屏蔽“境” excludes 三境 + auto-detected 瑞境
  const jingBox = findBox(el => el.dataset.himaGroup === "jing" && !el.dataset.himaMake);
  jingBox.checked = true;
  core.dispatch("change", { target: jingBox });
  assert.deepEqual(names(), nonHuawei.concat(otherHuaweiCars).sort());

  // Checking 屏蔽其它华为智驾车型 excludes 阿维塔 + 深蓝乾崑 + 三字界 and collapses to full exclude_hima === true
  const otherBox = findBox(el => el.dataset.himaGroup === "other_huawei_adas");
  otherBox.checked = true;
  core.dispatch("change", { target: otherBox });
  assert.equal(h.state.featureFilters.exclude_hima, true);
  assert.equal(findBox(el => el.dataset.conditionId === "exclude_hima").indeterminate, false);
  assert.deepEqual(names(), nonHuawei);

  // Uncheck ONLY 奇瑞·智界 -> only 智界R7 becomes visible, parent & 界 become indeterminate
  const zhijieBox = findBox(el => el.dataset.himaGroup === "jie" && el.dataset.himaMake === "zhijie");
  zhijieBox.checked = false;
  core.dispatch("change", { target: zhijieBox });
  assert.deepEqual(names(), nonHuawei.concat(["智界R7 Ultra"]).sort());
  assert.equal(findBox(el => el.dataset.conditionId === "exclude_hima").indeterminate, true);
  assert.equal(findBox(el => el.dataset.himaGroup === "jie" && !el.dataset.himaMake).indeterminate, true);
  assert.equal(findBox(el => el.dataset.himaGroup === "jing" && !el.dataset.himaMake).checked, true);

  // Saved snapshot & syncFiltersFromDomAndRefresh preserve partial exclude_hima selection
  const partialSnap = h.snapshotFilters();
  elements.get("applyFilterRefresh").dispatch("click");
  assert.deepEqual(names(), nonHuawei.concat(["智界R7 Ultra"]).sort());

  // Uncheck 屏蔽“界” then re-check every visible 界 make one-by-one -> collapses cleanly back to full 界 exclusion
  const jieGroupBox = findBox(el => el.dataset.himaGroup === "jie" && !el.dataset.himaMake);
  jieGroupBox.checked = false;
  core.dispatch("change", { target: jieGroupBox });
  assert.equal(findBox(el => el.dataset.himaGroup === "jie" && !el.dataset.himaMake).checked, false);
  for (const makeId of ["wenjie", "zhijie", "xiangjie", "zunjie", "shangjie", "auto:jie:星界"]) {
    const box = findBox(el => el.dataset.himaGroup === "jie" && el.dataset.himaMake === makeId);
    box.checked = true;
    core.dispatch("change", { target: box });
  }
  assert.equal(findBox(el => el.dataset.himaGroup === "jie" && !el.dataset.himaMake).checked, true);
  assert.equal(findBox(el => el.dataset.himaGroup === "jie" && !el.dataset.himaMake).indeterminate, false);

  // Re-apply saved partial snapshot -> restores exact partial filter (only 奇瑞·智界 unblocked)
  h.applySnapshot(partialSnap);
  assert.deepEqual(names(), nonHuawei.concat(["智界R7 Ultra"]).sort());

  // restoreDefaultFilters restores 界 checked + 境 & 其它华为智驾 unchecked
  h.restoreDefaultFilters();
  assert.deepEqual({ ...h.state.featureFilters.exclude_hima }, { jie: true, jing: false, other_huawei_adas: false });
  assert.equal(findBox(el => el.dataset.himaGroup === "jie" && !el.dataset.himaMake).checked, true);
  assert.equal(findBox(el => el.dataset.himaGroup === "jing" && !el.dataset.himaMake).checked, false);
  assert.equal(findBox(el => el.dataset.himaGroup === "other_huawei_adas").checked, false);
});

test("off-road exclusion blocks Fangchengbao 豹+digit series (豹5/豹8/future 豹9) without rejecting 方程S, 钛 series, or BYD 海豹", () => {
  const { hooks: h } = catalogueApp();
  const sample = (brand, series, name) => ({
    ...row("懂车帝", 2026, name),
    品牌: brand, 车系: series, 能源类型: "纯电动", 级别: "中大型SUV"
  });
  h.initializeRows([
    sample("方程豹", "豹5", "豹5 领航版"),
    sample("方程豹", "豹8", "豹8 智勇旗舰版"),
    sample("方程豹", "豹9", "豹9 概念量产版"),
    sample("方程豹", "豹５", "豹5 全角数字样本"),
    sample("比亚迪", "方程豹 豹3", "方程豹豹3 越野版"),
    sample("方程豹", "方程S", "方程S 730KM云辇C后驱版"),
    sample("方程豹", "钛3", "钛3 四驱版"),
    sample("方程豹", "钛7 EV", "钛7 后驱版"),
    sample("比亚迪", "海豹05DM-i", "海豹05 智驾版"),
    sample("比亚迪", "海豹07EV", "海豹07 旗舰版"),
  ]);
  h.clearAllFilters();
  assert.deepEqual(
    Array.from(h.getFilteredRows(), r => r["车型名称"]).sort(),
    ["方程S 730KM云辇C后驱版", "钛3 四驱版", "钛7 后驱版", "海豹05 智驾版", "海豹07 旗舰版"].sort()
  );
  for (const r of h.state.rows) {
    const expectBlocked = /豹[3589５]/.test(r["车系"]);
    assert.equal(h.admittedVehicle(r, h.beijingMonth()), !expectBlocked, r["车系"]);
  }
});

test("generic series canonicalization unifies MG07/MG07EV and other powertrain-split series without merging distinct body variants", () => {
  const { hooks: h } = catalogueApp();
  const sample = (brand, series, name, energy) => ({
    ...row("汽车之家", 2026, name),
    品牌: brand, 车系: series, 能源类型: energy
  });
  h.initializeRows([
    sample("MG", "MG 07 EV", "MG 07 2026款 纯电 845 旗舰版", "纯电动"),
    sample("名爵", "MG07EV", "MG 07 2026款 纯电 610 激光雷达版", "纯电动"),
    sample("名爵", "MG 07", "MG 07 2026款 混动 245 旗舰版", "插电式混合动力"),
    sample("名爵", "MG07", "MG 07 2026款 混动 245 舒享版", "插电式混合动力"),
    sample("仰望", "仰望U7", "2026款 纯电版 1006km", "纯电动"),
    sample("仰望", "仰望U7 EV", "2026款 四座旗舰版", "纯电动"),
    sample("仰望", "仰望U7 PHEV", "2026款 混动旗舰版", "插电式混合动力"),
    sample("欧拉", "欧拉5", "2026款 标准版", "纯电动"),
    sample("欧拉", "欧拉5 EV", "2026款 480km", "纯电动"),
    sample("欧拉", "欧拉5纯电版", "2026款 580km", "纯电动"),
    sample("欧拉", "欧拉5燃油版", "2026款 1.5T", "汽油"),
    sample("比亚迪", "海豹06DM", "2026款 DM-i 120km", "插电式混合动力"),
    sample("比亚迪", "海豹06EV", "2026款 545km", "纯电动"),
    sample("比亚迪", "海豹06GT", "2026款 GT 605km", "纯电动"),
    sample("比亚迪", "海豹06DM-i旅行版", "2026款 旅行版 150km", "插电式混合动力"),
    sample("本田", "皓影", "2026款 240TURBO", "汽油"),
    sample("本田", "皓影 e:PHEV", "2026款 尊贵版", "插电式混合动力"),
    sample("本田", "皓影新能源", "2026款 旗舰版", "插电式混合动力"),
    sample("奥迪", "奥迪A6L", "2026款 45 TFSI", "汽油"),
    sample("奥迪", "奥迪A6L e-tron", "2026款 先锋版", "纯电动"),
    sample("福特", "EVOS", "2026款 2.0T", "汽油"),
  ]);
  h.clearAllFilters();
  const seriesMenu = Array.from(h.enumChoices("车型名称")).filter(v => v.startsWith("车系：")).sort();
  assert.deepEqual(seriesMenu, [
    "车系：EVOS",
    "车系：MG 07",
    "车系：仰望U7",
    "车系：奥迪A6L",
    "车系：奥迪A6L e-tron",
    "车系：欧拉5",
    "车系：海豹06",
    "车系：海豹06DM-i旅行版",
    "车系：海豹06GT",
    "车系：皓影",
  ]);
  h.state.columnFilters = { 车型名称: { operator: "oneOf", values: ["车系：MG 07"] } };
  assert.equal(h.getFilteredRows().length, 4, "selecting 车系：MG 07 returns all EV + PHEV MG 07 trims");
  // Legacy snapshot with 车系：MG 07 EV or 车系：MG07EV still restores cleanly to 车系：MG 07
  const saved = h.snapshotFilters();
  h.applySnapshot({ ...saved, columnFilters: { 车型名称: { operator: "oneOf", values: ["车系：MG07EV"] } } });
  assert.deepEqual(Array.from(h.state.columnFilters["车型名称"].values), ["车系：MG 07"]);
  assert.equal(h.getFilteredRows().length, 4);
});
