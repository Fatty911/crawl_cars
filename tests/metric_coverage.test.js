"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { measure } = require("../scripts/metric_coverage.js");

const radius = "最小转弯半径(m)", cost = "6万公里保养总成本预估(元)", drag = "风阻系数(Cd)", trunk = "前备厢容积(L)";
const car = (id, values = {}) => ({
  品牌:"示例", 车系:"示例系列", 年款:"2026", 车型名称:"版本"+id, 官方指导价:"20万",
  数据来源:"仅懂车帝", 懂车帝车型ID:id, 上市状态:"在售", ...values
});

function fixture(t) {
  const root = fs.realpathSync(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(root, "car-metrics-"));
  t.after(() => {
    assert.equal(fs.realpathSync(dir),dir);
    fs.rmSync(dir, {recursive:true});
  });
  const data = path.join(dir,"data"), summary = path.join(dir,"summary.md");
  fs.mkdirSync(data);
  const file = name => path.join(data,name+".json");
  const save = (name, body) => fs.writeFileSync(file(name),JSON.stringify(body));
  const read = name => JSON.parse(fs.readFileSync(file(name)));
  const stage = () => {
    const bytes = fs.readFileSync(file("metric-coverage"));
    const asset = {path:"data/metric-coverage.json", size:bytes.length, sha256:createHash("sha256").update(bytes).digest("hex")};
    save("manifest",{files:{additionalDataAssets:[asset]}});
  };
  function run(rows, prior=false) {
    save("latest",rows);
    const result = spawnSync(process.execPath, [path.resolve(__dirname, "../scripts/verify_pages_rendered_data.js"),
      file("latest"),"1","--sku-links",...(prior ? [dir] : [])],
      {encoding:"utf8",env:{...process.env,GITHUB_STEP_SUMMARY:summary}});
    assert.equal(result.status,0,result.stderr);
    return {report:read("metric-coverage"), sku:read("sku-link-gaps"), warnings:result.stderr,
      summary:fs.readFileSync(summary,"utf8")};
  }
  return {run,stage,save,read,file};
}

test("per-column empty rates are ordered and status-only phone evidence stays in the queue", t => {
  const {run,read}=fixture(t);
  const {report}=run([car("901",{前轮胎规格:"235/55 R19",手机互联映射:"●"}),
    car("902",{前轮胎规格:"●225/50 R18|○245/40 R19",手机互联映射:"CarPlay"})]);
  const {fields,priorities}=read("field-coverage");
  assert.ok(fields.every((v,i)=>!i || fields[i-1].missingRate<=v.missingRate));
  assert.equal(fields.find(v=>v.field==="前轮胎规格").missing,0);
  assert.equal(fields.find(v=>v.field==="手机互联映射").missing,1);
  assert.deepEqual(report.fieldPriorities,priorities);
  assert.ok(priorities.some(([source,brand,series])=>source==="dongchedi" && brand==="示例" && series==="示例系列"));
});

test("cabin coverage counts providers once and keeps absent, disputed and unattributed cells distinct",t=>{
  const {run,read}=fixture(t);
  run([car("720",{车载冰箱:"○",车载冰箱功能:"冷藏"}),car("721",{车载冰箱:"无"}),
    car("722",{数据来源:"懂车帝+汽车之家",车载冰箱:"●"}),
    car("723",{数据来源:"懂车帝+汽车之家",车载冰箱:"汽车之家:●|懂车帝:×"}),
    car("724",{数据来源:"懂车帝+汽车之家",车载冰箱:"汽车之家:○|懂车帝:●"})]);
  const stat=read("field-coverage").filterConditions.find(c=>c.id==="vehicle_fridge");
  assert.deepEqual([stat.matched,stat.single,stat.unbound,stat.unsupported,stat.conflict],[1,1,1,1,1]);
});

test("an exclusion may agree while the underlying field remains disputed",t=>{
  const {run,read}=fixture(t);
  const input=(id,energy,rear)=>car(id,{数据来源:"懂车帝+汽车之家",能源类型:energy,后悬挂形式:rear});
  run([input("812","懂车帝:汽油|汽车之家:汽油+48V轻混系统","懂车帝:多连杆式独立悬架|汽车之家:双叉臂式独立悬架"),
    input("813","懂车帝:汽油|汽车之家:插电式混合动力","懂车帝:多连杆式独立悬架|汽车之家:扭力梁式非独立悬架")]);
  const counts=id=>read("field-coverage").filterConditions.find(c=>c.id===id);
  for (const id of ["exclude_non_plug","exclude_rear_torsion_beam"]) {
    assert.equal(counts(id).matched,1,id);
    assert.equal(counts(id).conflict,1,id);
  }
  assert.equal(counts("energy_type").conflict,2);
});

test("condition queue prioritizes core evidence before common filters within budget",t=>{
  const {run,read}=fixture(t);
  run([car("819",{车系:"选装",远程启动:"○"}),car("820",{车系:"尺寸","长(mm)":"4700"})]);
  const report=read("field-coverage");
  const ranks=report.filterConditions;
  assert.equal(ranks[0].id,"remote_start");
  assert.equal(ranks[0].single,1);
  assert.equal(ranks.find(c=>c.id==="vehicle_length").tier,1);
  assert.equal(report.priorities[0][2],"选装");
  assert.ok(report.priorities.every(v=>v[3]>0 && v[3]<=1000000));
  for (const c of ranks) assert.equal(c.applicable,c.matched+c.single+c.conflict+c.missing+c.unbound+c.unsupported);
});

test("brand priority counts each non-DCD single-source trim once across attributes", t=>{
  const {run,read}=fixture(t);
  const item=(id,brand)=>car(id,{品牌:brand,数据来源:"仅汽车之家",懂车帝车型ID:"",汽车之家车型ID:id,
    "轴距(mm)":"2800","长(mm)":"4700","最高车速(km/h)":"150"});
  run([item("711","甲"),item("712","甲"),item("713","乙"),car("714",{"轴距(mm)":"2800"})]);
  const result=read("field-coverage");
  assert.deepEqual(result.brandPriority,[["甲",2],["乙",1]]);
  assert.deepEqual(result.radiusBrandPriority,[]);
  assert.equal(result.manufacturerFields.trims,0);
});

test("radius monitoring separates current OEM agreement from platform-only evidence", t=>{
  const {run,read,file}=fixture(t);
  const car1=car("871",{品牌:"丰田",车系:"凯美瑞",车型名称:"2026款 2.0E 精英版",能源类型:"汽油",
    官方指导价:"17.18万","长(mm)":"4915","轴距(mm)":"2825",[radius]:"5.7m"});
  const doc={id:"gac:camry-0",year:"",series:"凯美瑞",title:"凯美瑞",tab:"汽油",
    url:"https://www.gac-toyota.com.cn/specs/3",checked:Math.floor(Date.now()/1000),
    sha256:"c".repeat(64),trims:[{name:"汽油2.0E精英版",price:"17.18",
      values:{"长(mm)":"4915","轴距(mm)":"2825",[radius]:"5.7"}}]};
  fs.writeFileSync(path.join(path.dirname(file("latest")),"../oem-radius.json"),
    JSON.stringify({version:1,documents:[doc]}));
  run([car1,car("872",{[radius]:"4.7"})]);
  const counts=read("field-coverage").radiusReview;
  assert.deepEqual(counts.byPlatform["懂车帝"],{matches:1,stillSingle:1,disagreements:0});
  run([{...car1,[radius]:"5.9m"}]);
  assert.equal(read("field-coverage").radiusReview.disagreements,1);
});

test("a remerge measures the exact OEM overlay before sealing, an archived site reads only its own feed",t=>{
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),"cars-oem-report-"));
  t.after(()=>fs.rmSync(root,{recursive:true}));
  const site=path.join(root,"site"), data=path.join(site,"data"), cache=path.join(root,".oem-state");
  fs.mkdirSync(data,{recursive:true}); fs.mkdirSync(cache);
  const latest=path.join(data,"latest.json");
  fs.writeFileSync(latest,JSON.stringify([car("901")]));
  const run=()=>{
    const result=spawnSync(process.execPath,[path.resolve(__dirname,"../scripts/verify_pages_rendered_data.js"),
      latest,"1","--sku-links"],{cwd:root,encoding:"utf8",env:{...process.env,GITHUB_STEP_SUMMARY:""}});
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(fs.readFileSync(path.join(data,"field-coverage.json"))).trimFeedSha256;
  };
  const save=(file,checked)=>{
    const bytes=Buffer.from(JSON.stringify({version:1,checked,documents:[]}));
    fs.writeFileSync(file,bytes);
    return createHash("sha256").update(bytes).digest("hex");
  };
  const digest=save(path.join(cache,"trims.json"),123);
  assert.equal(run(),digest);
  fs.writeFileSync(path.join(data,"manifest.json"),"{}");
  assert.equal(run(),null);
  const pinned=save(path.join(site,"oem-trims-live.json"),234);
  assert.equal(run(),pinned);
});

test("round-robin feedback advances only from a verified prior field report",t=>{
  const {run,read,save}=fixture(t);
  const cars=Array.from({length:100},(_,n)=>car(String(100+n),{车系:"车型"+n,手机互联映射:"●"}));
  run(cars);
  const first=read("field-coverage");
  const data=Buffer.from(JSON.stringify(first));
  save("manifest",{files:{additionalDataAssets:[{path:"data/field-coverage.json",size:data.length,
    sha256:createHash("sha256").update(data).digest("hex")}]}});
  run(cars,true);
  const next=read("field-coverage");
  assert.equal(next.cycle,1);
  assert.equal(next.priorities.length,64);
  assert.notDeepEqual(next.priorities,first.priorities);
  assert.deepEqual(next.priorities.slice(0,32),first.priorities.slice(0,32));
});

test("all rendered trims count, including off-sale rows, missing IDs, zeroes and unresolved conflicts", t => {
  const {run,save}=fixture(t);
  const collection={懂车帝:{attempted:2,received:0}};
  save("metric-observations",[{schema:1,records:[],collection}]);
  const {report,sku,warnings,summary}=run([
    car("11",{最小转弯半径:"5.17m", [drag]:"0.21", [cost]:"0元", [trunk]:"0L"}),
    car("12",{上市状态:"停售", 最小转弯半径:"5.4米", [cost]:"待查"}),
    car("13",{最小转弯半径:"懂车帝:5.2m|汽车之家:5.6m", [drag]:"未知"}),
    car("-",{最小转弯半径:"待查", 车型名称:"无来源编号", [drag]:"0.18"}),
  ]);
  assert.equal(report.previous,null);
  assert.equal(report.rawRows,4);
  assert.equal(report.renderedRows,4);
  assert.equal(report.identifiableRows,3);
  assert.equal(sku.counts.reduce((n,v)=>n+v,0),3);
  assert.deepEqual(report.collection,collection);
  assert.deepEqual(report.metrics[radius],{valid:2,missing:1,conflict:1,coverage:0.5,filled:0,
    bySource:{"懂车帝":0,"太平洋汽车":0}});
  assert.equal(report.metrics[cost].valid,1);
  assert.equal(report.metrics[trunk].valid,1);
  assert.equal(report.metrics[drag].valid,2);
  assert.deepEqual(report.gaps.map(r=>r.links.dongchedi).sort(),["12","13"]);
  assert.ok(report.gaps.every(r=>!r.missing.includes(radius)));
  assert.doesNotMatch(JSON.stringify(report),/https?:|上市状态/);
  assert.doesNotMatch(warnings,/::warning/);
  assert.match(summary,/50\.00%/);
});

test("only persistent unambiguous editions trigger loss warnings even when total coverage grows", t => {
  const {run,stage,save,read}=fixture(t);
  const observed={最小转弯半径:"5.17"};
  const before=run([car("11",observed),car("12"),car("13",observed),car("14")]);
  stage();
  const {report,warnings}=run([car("11"),car("12",observed),car("13",{年款:"2027"}),
    car("15",observed),car("16",observed),car("17",observed)],true);
  assert.ok(report.metrics[radius].coverage > before.report.metrics[radius].coverage);
  assert.equal(report.previous.compared,2);
  assert.equal(report.previous.beforeValid[radius],1);
  assert.equal(report.previous.afterValid[radius],1);
  assert.equal(report.previous.lost[radius],1);
  assert.equal(report.previous.recovered[radius],1);
  assert.match(warnings,/::warning.*最小转弯半径.*1 款/);
  assert.throws(()=>run([car("13")],true)); // stale immutable manifest
  const changed=read("metric-coverage");
  changed.columns.reverse();
  save("metric-coverage",changed);
  stage();
  const reset=run([car("12")],true);
  assert.equal(reset.report.previous,null);
  assert.doesNotMatch(reset.warnings,/::warning/);
});

test("duplicate scoped IDs never schedule a guess and supplemental counts reflect the adopted scalar only", () => {
  const proof={source:"懂车帝",value:5.17,url:"https://example.invalid/a"};
  const peer={...proof,source:"太平洋汽车"};
  const notes = [
    {supplementFilled:true,supplements:[proof,proof,peer]},
    {supplementFilled:true,supplements:[proof],status:"冲突"},
    {supplements:[proof]},
    {supplementFilled:true,supplements:[{...peer,value:5.9}]},
  ];
  const rows=[car("11"),car("11",{车型名称:"另一个版本",品牌:"示例别名"}),car("11",{年款:"2027"}),car("12")];
  const hooks = {
    state:{rows:rows.map((r,i)=>({...r,[radius]:5.17, note:notes[i]}))},
    modelYear:r=>r.年款, sources:r=>[{source:"懂车帝",id:r.懂车帝车型ID}],
    fieldNotes:r=>new Map([[radius,r.note]]), flagged:n=>n?.status==="冲突",
    numericObservations:(_,value)=>Number.isFinite(value) ? [value] : [],
    uniqueIndex:keys=>new Map(keys.map(k=>[k,keys.indexOf(k)===keys.lastIndexOf(k) ? k : null])),
  };
  const report=measure(hooks,6);
  assert.equal(report.identifiableRows,2);
  assert.deepEqual(report.gaps.map(g=>[g.links.dongchedi,g.year]),[["11","2027"],["12","2026"]]);
  assert.equal(report.metrics[radius].filled,1);
  assert.equal(report.metrics[radius].conflict,1);
  assert.deepEqual(report.metrics[radius].bySource,{"懂车帝":1,"太平洋汽车":1});
  assert.doesNotMatch(JSON.stringify(report),/example\.invalid/);
});
