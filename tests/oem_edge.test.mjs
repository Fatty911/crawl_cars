import {strict as assert} from "node:assert";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {test} from "node:test";

test("a single Cloudflare check uses only fixed URLs, rejects changed bytes and caches the batch", async () => {
  const template=readFileSync(new URL("../deploy/oem/cloudflare.mjs",import.meta.url),"utf8");
  const seed=JSON.parse(readFileSync(new URL("../docs/oem-snapshot.json",import.meta.url),"utf8"));
  const docs=seed.documents.map(d=>({...d,sha256:createHash("sha256").update(d.id).digest("hex")}));
  const code=template.replace("__REVIEWED_DOCUMENTS__",JSON.stringify(docs));
  const worker=(await import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"))).default;
  const calls=[],cache=new Map();
  globalThis.caches={default:{match:async k=>cache.get(k.url)?.clone(),put:async(k,v)=>cache.set(k.url,v)}};
  globalThis.fetch=async url=>{
    calls.push(url);
    const id=docs.find(d=>d.url===url).id;
    if(id==="toyota")return new Response("quota",{status:402});
    return new Response(id==="benz"?"different":id);
  };
  const request=new Request("https://cars2.jiucai.eu.org/api/oem?target=ignored");
  const first=await worker.fetch(request,{});
  const data=await first.json();
  assert.equal(first.headers.get("Access-Control-Allow-Origin"),"*");
  assert.equal(data.pending.toyota,"http_402");
  assert.equal(data.pending.benz,"document_changed");
  assert.equal(data.documents.length,3);
  assert.deepEqual(await (await worker.fetch(new Request("https://cars2.jiucai.eu.org/api/oem"),{})).json(),data);
  assert.deepEqual(calls.sort(),docs.map(d=>d.url).sort());
  assert.equal(await worker.fetch(new Request("https://cars2.jiucai.eu.org/"),{ASSETS:{fetch:()=>"static"}}),"static");
});
