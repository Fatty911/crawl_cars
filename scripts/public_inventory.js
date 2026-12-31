"use strict";

// Run only after all sources have been reconciled. A platform row alone
// may lack the remote-start evidence held by a second source for this SKU.
const fs=require("node:fs");
const path=require("node:path");
const assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const {gzipSync,gunzipSync}=require("node:zlib");
const digest=bytes=>createHash("sha256").update(bytes).digest("hex");
const limit=16*1024*1024;

// Bind the two market lists used to compute membership. An overlay may
// change display preferences but cannot add exclusions without reprocessing.
function exclusionDigest(config) {
  const lists=[config.defaultHiddenBrandPatterns,config.defaultHiddenSeriesPatterns];
  for (const list of lists) {
    assert.ok(Array.isArray(list) && list.length && list.every(v=>typeof v==="string" && v.trim()),
      "missing or invalid brand/series exclusions");
  }
  return digest(JSON.stringify(lists));
}

function write(hooks,inputRows,root,previous) {
  const state=hooks.state, month=state.scopeMonth, source=state.rows;
  const exclusionsSha256=exclusionDigest(state.config);
  const admitted=source.filter(row=>hooks.admittedVehicle(row,month));
  assert.ok(admitted.length && admitted.length<=source.length && source.length<=inputRows);
  const filtered=admitted.filter(hooks.rowMatchesDefaultRowType);
  assert.ok(filtered.length);
  fs.mkdirSync(root);
  const data=path.join(root,"data");
  fs.mkdirSync(data);
  const save=(name,value)=>fs.writeFileSync(path.join(data,name),JSON.stringify(value),{flag:"wx"});
  save("latest.json",admitted);
  save("filtered.json",filtered);
  const inventoryEvidence=[];
  function pack(start,rows) {
    const book={start,rowsSha256:digest(JSON.stringify(rows)),evidence:rows.map(hooks.publishedEvidence)};
    const raw=Buffer.from(JSON.stringify(book,hooks.encodeEvidence));
    const gzip=gzipSync(raw).toString("base64");
    if (raw.length>limit || gzip.length>2000000) {
      assert.ok(rows.length>1,"single evidence record exceeds size limit");
      const half=Math.floor(rows.length/2);
      pack(start,rows.slice(0,half));
      pack(start+half,rows.slice(half));
      return;
    }
    const payload=Buffer.from(JSON.stringify([{gzip,sha256:digest(raw)}]));
    const sha256=digest(payload);
    const name="inventory-"+start+"-"+sha256.slice(0,16)+".json";
    fs.writeFileSync(path.join(data,name),payload,{flag:"wx"});
    inventoryEvidence.push({path:"data/"+name,rowCount:1,size:payload.length,sha256});
  }
  for(let i=0;i<admitted.length;i+=128) pack(i,admitted.slice(i,i+128));
  // Never copy aggregate or per-SKU reports calculated on the wider input.
  state.rows=admitted;
  require("./metric_coverage.js").publish(hooks,admitted.length,root,previous);
  save("sku-link-gaps.json",require("./sku_link_gaps.js").measure(hooks,previous));
  const inventoryScope={version:1,month,inputRows,reviewed:source.length,exclusionsSha256};
  const result={inventoryScope,rowCount:admitted.length,filteredRowCount:filtered.length,files:{inventoryEvidence}};
  fs.writeFileSync(path.join(root,"scope.json"),JSON.stringify(result),{flag:"wx"});
  process.stdout.write(JSON.stringify({inventoryScope,rowCount:admitted.length,filteredRowCount:filtered.length})+"\n");
}

function verify(hooks,site,rows,manifest) {
  const scope=manifest.inventoryScope;
  assert.equal(scope.version,1);
  assert.equal(scope.exclusionsSha256,exclusionDigest(hooks.state.config),"reprocess changed exclusions");
  assert.ok(Number.isSafeInteger(scope.month) && scope.month<=hooks.beijingMonth());
  assert.equal(rows.length,manifest.rowCount);
  assert.ok(scope.inputRows>=scope.reviewed && scope.reviewed>=rows.length);
  let i=0;
  for(const part of manifest.files.inventoryEvidence) {
    assert.match(part.path,/^data\/inventory-\d+-[a-f0-9]{16}\.json$/);
    const bytes=fs.readFileSync(path.join(site,part.path));
    assert.equal(bytes.length,part.size);
    assert.equal(digest(bytes),part.sha256);
    const [book]=JSON.parse(bytes);
    const raw=gunzipSync(Buffer.from(book.gzip,"base64"),{maxOutputLength:limit});
    assert.equal(digest(raw),book.sha256);
    const batch=JSON.parse(raw);
    assert.equal(batch.start,i);
    assert.equal(digest(JSON.stringify(rows.slice(i,i+batch.evidence.length))),batch.rowsSha256);
    for(const facts of batch.evidence) {
      const row=rows[i++];
      const panel=facts["public manufacturer table"];
      assert.ok(!panel?.doc?.trims && !panel?.doc?.manualEvidence && !facts.trimProof?.manual,
        "unscoped manufacturer evidence");
      hooks.attachPublishedEvidence(row,facts);
      assert.ok(hooks.admittedVehicle(row,scope.month),"out-of-scope published SKU");
    }
  }
  assert.equal(i,rows.length);
  const filtered=JSON.parse(fs.readFileSync(path.join(site,"data/filtered.json")));
  assert.equal(filtered.length,manifest.filteredRowCount);
  assert.equal(digest(JSON.stringify(filtered)),digest(JSON.stringify(rows.filter(hooks.rowMatchesDefaultRowType))));
  hooks.state.scopeMonth=scope.month;
  hooks.state.rows=rows;
  hooks.finishInventory();
}
module.exports={write,verify};
