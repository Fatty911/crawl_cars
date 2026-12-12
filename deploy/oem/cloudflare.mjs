// Pages advanced mode, restricted by _routes.json to this one read-only path.
// Byte equality re-attests an already reviewed extraction. A new document
// cannot acquire the old answers just because it still uses the same URL.
const reviewed = __REVIEWED_DOCUMENTS__;
const tables = {
  star: "d4dbe03903797f6f4567d42982a589e3751d5375190b6b94c13a97c30fae62f3",
  starS: "f7dcb4b1913a57026a4ca47fb5d653bea1f6df07bc461db67587ef8029c0d01f"
};

async function digest(bytes) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
}

async function verify(doc) {
  const res = await fetch(doc.url, {
    redirect: "manual", signal: AbortSignal.timeout(9000),
    headers: {Accept: doc.id === "benz" ? "application/pdf" : "text/html"}
  });
  if (res.status !== 200) { throw new Error("http_" + res.status); }
  if (Number(res.headers.get("Content-Length")) > 3000000) { throw new Error("oversize"); }
  const buf = await res.arrayBuffer();
  if (buf.byteLength > 3000000) { throw new Error("oversize"); }
  const sha256 = await digest(buf);
  if (sha256 !== doc.sha256) {
    if (!tables[doc.id]) { throw new Error("document_changed"); }
    // The manufacturer's wrapper contains per-request state. Verify the
    // exact table bytes AND the trim family/year; don't ignore cell changes.
    const html = new TextDecoder("utf-8", {fatal: true}).decode(buf);
    const title = doc.id === "star" ? "五菱星光2025款" : "五菱星光S 2025款";
    const start = html.indexOf('<table class="config-table"');
    const end = html.indexOf("</table>", start);
    if (!html.includes("<title>" + title + " - 上汽通用五菱SGMW官网</title>") ||
        start < 0 || end < 0 || html.lastIndexOf("<table ") !== start ||
        await digest(new TextEncoder().encode(html.slice(start, end + 8))) !== tables[doc.id]) {
      throw new Error("table_changed");
    }
  }
  return {...doc, sha256};
}

let current;
async function refresh(key) {
  const checked = Math.floor(Date.now() / 1000);
  const documents = [], pending = {};
  await Promise.all(reviewed.map(async doc => {
    const hold = new Request(key.url + "/hold/" + doc.id);
    try {
      if (await caches.default.match(hold)) { pending[doc.id] = "access_on_hold"; return; }
      documents.push(await verify(doc));
    } catch (err) {
      const reason = /^(http_\d+|oversize|document_changed|table_changed)$/.test(err.message) ? err.message : "unavailable";
      pending[doc.id] = reason;
      if (/^http_(401|402|403|451)$/.test(reason)) {
        await caches.default.put(hold, new Response("hold", {headers: {"Cache-Control":"public, max-age=31536000"}}));
      }
    }
  }));
  const response = Response.json({version:1, checked, documents, pending}, {
    headers: {"Access-Control-Allow-Origin":"*", "Cache-Control":"public, max-age=300, s-maxage=86400"}
  });
  await caches.default.put(key, response.clone());
  return response;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/api/oem") { return env.ASSETS.fetch(request); }
    if (request.method !== "GET" || url.hostname !== "cars2.jiucai.eu.org") {
      return new Response(null, {status:404});
    }
    // Ignore query strings, cookies and request headers in both the cache
    // key and origin requests. One refresh per edge cache, no user URLs.
    const key = new Request("https://cars2.jiucai.eu.org/api/oem/v1");
    const hit = await caches.default.match(key);
    if (hit) { return hit; }
    if (!current) { current = refresh(key).finally(() => { current = null; }); }
    return (await current).clone();
  }
};
