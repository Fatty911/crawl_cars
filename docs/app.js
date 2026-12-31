(function () {
  "use strict";

// BEGIN cars-data-core (generated)
// The release tool embeds this block in each site's existing JavaScript bundle.
const CarsCore = (() => {
  // The hosts supply their labels, units and rules for multiline equipment.
  function textPixels(value) {
    const s = String(value ?? '');
    let width = 0;
    for (let i=0; i<s.length; i++) width += s.charCodeAt(i) <= 255 ? 7.2 : 13;
    return width;
  }

  function quantile(values, q) {
    if (!values.length) return 0;
    const sorted = values.slice().sort((a,b)=>a-b);
    const last = sorted.length-1;
    return sorted[last<7 ? last : Math.min(last, Math.max(0, Math.floor(last*q)))];
  }

  function packLines(items, {scale=1, maxCols=2, maxWidth, short, measure=textPixels}) {
    const limit = Math.max(2,Math.min(4,maxCols));
    const budget = maxWidth || [0,0,232,360,460][limit];
    const cost = (cols,px) => Math.ceil(cols*px*scale + 24 + (cols-1)*8);
    let width = 0, cols = 2;
    const lines = [];
    for (let i=0; i<items.length; i++) {
      const group = [items[i]];
      lines.push(group);
      if (!short(items[i])) continue;
      let widest = measure(items[i]);
      while (group.length<limit && i+1<items.length && short(items[i+1])) {
        const next = Math.max(widest,measure(items[i+1]));
        if (cost(group.length+1,next)>budget) break;
        group.push(items[++i]);
        widest = next;
      }
      if (group.length>1) {
        width = Math.max(width,cost(group.length,widest));
        cols = Math.max(cols,group.length);
      }
    }
    return width ? {lines,width,cols} : null;
  }

  function columnSamples(columns, rows, read) {
    const stats = new Map();
    for (const key of columns) {
      const line = [], totals = [], counts = [], formattedSamples = [];
      for (const row of rows) {
        const cell = read(row,key);
        if (cell == null) continue;
        const parts = cell.text.split('\n');
        formattedSamples.push(cell.text);
        let longest = 0, total = 0;
        for (const part of parts) {
          const n = textPixels(part);
          total += n;
          longest = Math.max(longest,n);
        }
        line.push(longest);
        totals.push(total);
        counts.push(Math.max(cell.minLines || 0,parts.length));
      }
      stats.set(key,{
        count:line.length, formattedSamples,
        p50LinePx:quantile(line,.5), p85LinePx:quantile(line,.85),
        p90LinePx:quantile(line,.9), maxLinePx:quantile(line,1),
        p50Items:quantile(counts,.5), p90Items:quantile(counts,.9), maxItems:quantile(counts,1),
        p85TotalPx:quantile(totals,.85), p90TotalPx:quantile(totals,.9)
      });
    }
    return stats;
  }

  function compactColumn(s, spacious=false) {
    if (!s?.count) return false;
    return spacious ?
      s.p90Items>=4 || (s.p50Items>=3 && s.maxItems>=4) || s.maxItems>=6 ||
      s.p85LinePx>=260 || (s.p50LinePx>=200 && s.maxLinePx>=280) :
      s.p90Items>=3 || (s.p50Items>=2 && s.maxItems>=4) ||
      s.p85LinePx>=210 || (s.p50LinePx>=170 && s.maxLinePx>=230);
  }

  function widenColumns(columns, widths, stats, dense, hasGrid, slack, options) {
    const {identity,numeric,smallScale} = options;
    const candidates = [];
    for (const col of columns) {
      const s = stats.get(col);
      if (!s.count) continue;
      const scale = dense.has(col) ? smallScale : 1;
      let extra = 0, weight = 0;
      if (col === identity) {
        extra = Math.min(170,Math.ceil(s.maxLinePx+24)-widths[col]);
        weight = 2;
      } else if (!numeric(col)) {
        if (s.p90Items>=3 || hasGrid[col]) {
          const n = Math.min(4,Math.max(2,Math.ceil(s.p90Items/2)));
          extra = Math.min(440,Math.ceil(n*(Math.min(s.p90LinePx,108)*scale+10)+28))-widths[col];
          weight = Math.max(2,s.p90Items*1.6);
        } else if (Math.max(s.maxLinePx,s.p85TotalPx)*scale+18>widths[col]) {
          extra = Math.min(360,Math.ceil(Math.max(s.p90LinePx,s.p85TotalPx)*scale+24))-widths[col];
          weight = Math.max(1.5,s.p90LinePx*scale/60);
        }
      }
      if (extra>0) candidates.push({col,extra,weight});
    }
    for (let pass=0; pass<3 && slack>=4; pass++) {
      const active = candidates.filter(c=>c.extra>0);
      const total = active.reduce((n,c)=>n+c.weight,0);
      let used = 0;
      for (const c of active) {
        const amount = Math.min(c.extra,Math.floor(slack*c.weight/total));
        widths[c.col] += amount;
        c.extra -= amount;
        used += amount;
      }
      if (!used) break;
      slack -= used;
    }
  }

  function tablePlan(columns, rows, viewport, options) {
    const settings = {sampleSize:120, smallScale:11/13, numeric:()=>false, minWidth:()=>0,
      headerWidth:()=>0, grid:()=>null, ...options};
    const {identity,smallScale,numeric,read,headerWidth,grid,minWidth} = settings;
    const sample = rows.slice(0,settings.sampleSize);
    const stats = columnSamples(columns,sample,read);
    const anchor = columns.includes(identity) ? identity : columns[0];
    const sum = widths => columns.reduce((s,k)=>s+widths[k],0);
    function size(relax) {
      const widths = Object.create(null), hasGrid = Object.create(null), denseColumns = new Set();
      for (const key of columns) {
        const s = stats.get(key);
        const dense = key !== anchor && !numeric(key) && compactColumn(s,relax);
        if (dense) denseColumns.add(key);
        const scale = dense ? smallScale : 1;
        const measured = [];
        for (const text of s.formattedSamples) {
          const layout = grid(key,text,scale);
          if (layout) measured.push(layout.width);
        }
        if (measured.length) hasGrid[key] = true;
        const multi = quantile(measured,.9);
        const cap = Math.max(multi,key===identity ? 250 : dense ? 168 : 185);
        const preferred = Math.max(headerWidth(key),multi,s.count ? s.p90LinePx*scale+(dense ? 18 : 14) : 0);
        widths[key] = Math.max(minWidth(key),numeric(key) ? 50 : 52,Math.min(cap,Math.ceil(preferred)));
      }
      return {widths,hasGrid,denseColumns};
    }
    let result = size(false);
    const spacious = viewport>720 && columns.length>0 && sum(result.widths)<viewport-8;
    if (spacious) {
      const relaxed = size(true);
      if (sum(relaxed.widths)<=viewport) result=relaxed;
      const slack = viewport-sum(result.widths)-Math.max(24,columns.length*4);
      if (slack>8) widenColumns(columns,result.widths,stats,result.denseColumns,result.hasGrid,slack,settings);
    }
    const gridCols = Object.create(null);
    for (const key of columns) {
      const width = result.widths[key];
      gridCols[key] = viewport>0 && viewport<=720 ? 2 : width>=360 ? 4 : width>=270 ? 3 : 2;
    }
    const titleWidth = result.widths[identity];
    const heights = sample.map(row=>{
      const text = titleWidth && read(row,identity)?.text;
      const lines = text ? Math.ceil(textPixels(text)/Math.max(80,titleWidth-16)) : 1;
      return Math.max(32,lines*18.5);
    });
    const typical = heights.length ? quantile(heights,.75) : 38;
    const density = result.denseColumns.size/Math.max(1,columns.length-(titleWidth ? 1 : 0));
    const [lo,hi,margin] = spacious ? [78,108,46] : density>=.45 ? [66,82,26] : [58,70,20];
    const scrollCapPx = Math.max(lo,Math.min(hi,Math.round(typical+margin)));
    return {...result,gridCols,scrollCapPx,scrollCapMobilePx:Math.max(72,scrollCapPx+12),
      spacious,fitContent:spacious && sum(result.widths)<=viewport,viewportWidth:viewport};
  }

  function setCellWidth(cell,width) {
    if (!cell?.style || !width) return;
    cell.style.width = cell.style.minWidth = cell.style.maxWidth = width+'px';
  }

  function fitScrollBoxes(body, start=0, reset=false) {
    if (!body?.children || typeof body.getBoundingClientRect!=='function') return;
    const boxes = [], updates = [];
    for (let i=Math.max(0,start || 0); i<body.children.length; i++) {
      const row = body.children[i];
      if (!row?.querySelectorAll) continue;
      for (const box of row.querySelectorAll('.dense-cell-scroll')) {
        if (reset && box.style?.maxHeight) box.style.maxHeight='';
        boxes.push(box);
      }
    }
    // Separate reads from writes to avoid a layout pass per table cell.
    for (const box of boxes) {
      const td = box.parentNode;
      if (!td?.getBoundingClientRect || !box.getBoundingClientRect || box.scrollHeight<=box.clientHeight+1) continue;
      const outer = td.getBoundingClientRect(), inner = box.getBoundingClientRect();
      const pad = td.classList?.contains('col-dense-value') ? 5 : 6;
      const top = Number.isFinite(inner.top) && Number.isFinite(outer.top) ?
        Math.max(0,Math.ceil(inner.top-outer.top)) : pad-1;
      const height = Math.floor(outer.height-top-pad-(td.dataset?.fieldSource ? 15 : 0));
      if (height>inner.height+2) updates.push([box,height]);
    }
    for (const [box,height] of updates) box.style.maxHeight=height+'px';
  }

  function filterPriority(order, common, keysOf) {
    const ranks = new Map();
    for (const [tier,roles] of [order,common].entries()) {
      roles.forEach((role,index)=>{
        for (const key of keysOf(role)) {
          if (!ranks.has(key)) ranks.set(key,{role,index,tier});
        }
      });
    }
    return ranks;
  }

  function enforceRequired(filters, required, ruleFor) {
    const result = {...filters};
    for (const key of required) result[key] = ruleFor(key);
    return result;
  }

  // Use one set per view for restoration, bulk removal and newly created controls.
  function requiredFilterControls(required, {ruleFor, title}) {
    const keys = new Set(required);
    const isRequired = key => keys.has(key);
    function relax(filters, requested) {
      const drop = new Set(requested);
      const entries = Object.entries(filters);
      const kept = entries.filter(([key]) => isRequired(key) || !drop.has(key));
      // Preserve identity so a blocked removal need not create an undo entry.
      return kept.length === entries.length ? filters : Object.fromEntries(kept);
    }
    function lock(input, key) {
      if (!isRequired(key)) return false;
      input.disabled = true;
      if (input.type === 'checkbox') input.checked = true;
      if (title) {
        input.title = title(key, true);
        if (input.type !== 'checkbox') input.setAttribute('aria-label', input.title);
      }
      return true;
    }
    function tag(doc, key, caption, remove) {
      const fixed = isRequired(key);
      const node = doc.createElement(fixed ? 'span' : 'button');
      if (fixed) {
        node.className = 'required-filter';
      } else {
        node.type = 'button';
        node.addEventListener('click', () => remove(key));
      }
      if (title) node.title = title(key, fixed);
      caption(node, key, fixed);
      return node;
    }
    return { isRequired, enforce: filters => enforceRequired(filters, keys, ruleFor), relax, lock, tag };
  }

  function mergeSaved(existing, incoming, keyOf) {
    const merged = Array.from(existing), seen = new Set(merged.map(keyOf));
    for (const item of incoming) {
      const id = keyOf(item);
      if (!seen.has(id)) {
        seen.add(id);
        merged.push(item);
      }
    }
    return merged;
  }

  function groupEvidence(facts, keyOf, scopeOf) {
    const groups = new Map();
    const byScope = new Map();
    for (const fact of facts) {
      const key = keyOf(fact);
      const scope = scopeOf(fact);
      if (!byScope.has(scope)) byScope.set(scope, new Set());
      byScope.get(scope).add(key);
      if (!groups.has(key)) groups.set(key, new Set());
      groups.get(key).add(fact.source);
    }
    return { groups, byScope };
  }

  function hasConflict(byScope) {
    return Array.from(byScope.values()).some(values => values.size > 1);
  }

  // Resolve one comparison scope using OEM + media-source precedence:
  // 1. OEM + >=1 agreeing named media site -> 'oem_media' (highest priority)
  // 2. OEM only (no media readings) -> 'oem_only'
  // 3. OEM vs exactly 1 disagreeing media site -> 'oem_override'
  // 4. No OEM, 1 media site -> 'single_media' (keeps singleSource label)
  // 5. No OEM, >=2 media sites all agreeing -> 'multi_media'
  // 6. No OEM, >=2 media sites disagreeing -> 'conflict'
  // 7. OEM vs >=2 media sites (none agreeing with OEM) -> 'conflict'
  function resolveScopeEvidence(facts, { identity, source, isOem }) {
    const oemKeys = new Set(), oemSources = [], oemSeen = new Set();
    const mediaBySource = new Map(), unnamedMedia = [], entries = [];
    let oemCount = 0;
    for (const fact of facts) {
      const key = identity(fact);
      const rawSource = source ? source(fact) : fact?.source;
      const named = rawSource != null && String(rawSource).trim() !== '';
      const oem = Boolean(isOem(fact));
      entries.push({fact, key, rawSource, named, oem});
      if (oem) {
        oemCount++;
        oemKeys.add(key);
        if (named && !oemSeen.has(rawSource)) {
          oemSeen.add(rawSource);
          oemSources.push(rawSource);
        }
      } else if (named) {
        if (!mediaBySource.has(rawSource)) mediaBySource.set(rawSource, {keys: new Set(), facts: []});
        const bucket = mediaBySource.get(rawSource);
        bucket.keys.add(key);
        bucket.facts.push({fact, key});
      } else {
        unnamedMedia.push({fact, key});
      }
    }
    const base = {
      resolved: false, key: null, winning: [], rejected: [],
      oemSources, mediaSources: [], dissentingMedia: [], singleSource: null,
    };
    if (!facts.length) return {...base, status: 'missing'};
    if (oemCount) {
      if (oemKeys.size > 1) return {...base, status: 'conflict'};
      const [oemKey] = oemKeys;
      const agreeingMedia = [], dissentingMedia = [];
      for (const [name, bucket] of mediaBySource) {
        if (bucket.keys.size === 1 && bucket.keys.has(oemKey)) agreeingMedia.push(name);
        else dissentingMedia.push(name);
      }
      const agreeingSet = new Set(agreeingMedia);
      const unnamedAllAgree = unnamedMedia.every(item => item.key === oemKey);
      const winning = [], rejected = [];
      for (const item of entries) {
        if (item.oem) winning.push(item.fact);
        else if (item.named && agreeingSet.has(item.rawSource)) winning.push(item.fact);
        else if (!item.named && item.key === oemKey) winning.push(item.fact);
        else rejected.push(item.fact);
      }
      if (agreeingMedia.length >= 1) {
        return {
          ...base, status: 'oem_media', resolved: true, key: oemKey,
          winning, rejected, mediaSources: agreeingMedia, dissentingMedia,
        };
      }
      if (mediaBySource.size === 0 && unnamedAllAgree) {
        return {
          ...base, status: 'oem_only', resolved: true, key: oemKey,
          winning, rejected, mediaSources: [], dissentingMedia: [],
        };
      }
      if (mediaBySource.size === 1 && unnamedAllAgree) {
        return {
          ...base, status: 'oem_override', resolved: true, key: oemKey,
          winning, rejected, mediaSources: [], dissentingMedia,
        };
      }
      return {...base, status: 'conflict', dissentingMedia};
    }
    const allKeys = new Set();
    for (const bucket of mediaBySource.values()) for (const k of bucket.keys) allKeys.add(k);
    for (const item of unnamedMedia) allKeys.add(item.key);
    if (allKeys.size > 1) return {...base, status: 'conflict'};
    const [onlyKey] = allKeys;
    const mediaSources = Array.from(mediaBySource.keys());
    if (mediaSources.length >= 2) {
      return {
        ...base, status: 'multi_media', resolved: true, key: onlyKey,
        winning: Array.from(facts), mediaSources,
      };
    }
    return {
      ...base, status: 'single_media', resolved: true, key: onlyKey,
      winning: Array.from(facts), mediaSources,
      singleSource: mediaSources.length === 1 ? mediaSources[0] : null,
    };
  }

  function resolveEvidence(facts, { identity, scope = () => 'default', source = f => f?.source, isOem = () => false } = {}) {
    const list = Array.from(facts || []);
    if (!list.length) {
      return {
        status: 'missing', resolved: false, key: null, winning: [], rejected: [],
        oemSources: [], mediaSources: [], dissentingMedia: [], singleSource: null,
      };
    }
    const scoped = new Map();
    for (const fact of list) {
      const ctx = scope(fact);
      if (!scoped.has(ctx)) scoped.set(ctx, []);
      scoped.get(ctx).push(fact);
    }
    if (scoped.size === 1 && !scoped.has('')) {
      return resolveScopeEvidence(list, { identity, source, isOem });
    }
    const byScope = new Map();
    let hasScopeConflict = false;
    for (const [ctx, group] of scoped) {
      const result = resolveScopeEvidence(group, { identity, source, isOem });
      byScope.set(ctx, result);
      if (ctx !== '' && result.status === 'conflict') hasScopeConflict = true;
    }
    const emptyGroup = scoped.get('');
    const emptyConflict = emptyGroup ? new Set(emptyGroup.map(identity)).size > 1 : false;
    const status = emptyConflict ? 'pending' : hasScopeConflict ? 'conflict' : 'pending';
    return {
      status, resolved: false, key: null, winning: [], rejected: [],
      oemSources: [], mediaSources: [], dissentingMedia: [], singleSource: null, byScope,
    };
  }

  // Sites decide which documents, dates, units and fields qualify.
  function evidenceVerdict(facts, { identity, scope, source, isOem }) {
    if (!isOem && facts.length < 2) return '';
    if (!facts.length) return '';
    const res = resolveEvidence(facts, {
      identity, scope, source, isOem: isOem || (() => false),
    });
    if (res.status === 'oem_media' || res.status === 'multi_media') return 'agreed';
    if (res.status === 'oem_only' || res.status === 'oem_override') return 'oem';
    if (res.status === 'conflict' || res.status === 'pending') return res.status;
    return '';
  }

  function reportsByField(reports, fieldsOf, eligible) {
    const groups = new Map();
    for (const report of reports) {
      const fields = fieldsOf(report);
      for (const key of Object.keys(fields)) {
        if (!eligible(key, fields[key], report)) continue;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(report);
      }
    }
    return groups;
  }

  function dateInInterval(value, first, last) {
    const day = v => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) &&
      Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0,10) === v;
    return day(value) && day(first) && day(last) && first <= value && value <= last;
  }

  // Each comparable field has one outcome. An absent value and a difference
  // require separate treatment, even when the difference is unresolved.
  function readingOutcome({missing, equal, comparable, allowFill}) {
    if (missing) return allowFill ? 'filled' : '';
    if (equal) return 'matched';
    return comparable ? 'differences' : '';
  }

  function countOutcomes(items, outcome) {
    const counts = {matched:0, filled:0, differences:0};
    for (const item of items) {
      const key = outcome(item);
      if (Object.hasOwn(counts, key)) counts[key]++;
    }
    return counts;
  }

  // A record holds a digest, an ordered column identity list and aligned rows.
  // A scalar denotes an identical value in every column. Missing cells remain
  // in place and repeated labels are allowed.
  function validSheet(record, digest, identities, {maxRows=1600, maxLabel=160, maxValue=600} = {}) {
    if (!Array.isArray(record) || record.length !== 3 || record[0] !== digest ||
        !/^[a-f0-9]{64}$/.test(digest) || !Array.isArray(record[1]) || !Array.isArray(record[2]) ||
        !identities.length || record[1].length !== identities.length || record[2].length > maxRows) return false;
    for (let i=0; i<identities.length; i++) {
      const a = identities[i], b = record[1][i];
      if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length ||
          !a.every((key,j) => key === b[j])) return false;
    }
    const valid = (value,limit) => typeof value === 'string' && value.length <= limit &&
      !/[<>\x00-\x1f]|:\/\//.test(value);
    return record[2].every(pair => Array.isArray(pair) && pair.length === 2 &&
      valid(pair[0],maxLabel) && !!pair[0] && (Array.isArray(pair[1]) ?
        pair[1].length === identities.length && pair[1].every(v=>valid(v,maxValue)) : valid(pair[1],maxValue)));
  }

  function sheetColumn(lines, index) {
    return lines.map(([name,cells])=>[name,Array.isArray(cells) ? cells[index] : cells]).filter(x=>x[1]);
  }

  // Verify the exact bytes before decoding UTF-8. The host owns the manifest,
  // permitted paths and localized diagnostics. No partial rows escape.
  async function verifyAsset(bytes, size, digest, subtle, errors={}) {
    if (!Number.isSafeInteger(size) || size<0 || bytes.byteLength!==size)
      throw Error(errors.size || 'Asset size mismatch');
    if (!subtle || typeof subtle.digest!=='function')
      throw Error(errors.crypto || 'WebCrypto unavailable');
    if (typeof digest!=='string' || !/^[a-f0-9]{64}$/.test(digest))
      throw Error(errors.checksum || 'Invalid checksum');
    const hash=await subtle.digest('SHA-256',bytes);
    const actual=Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
    if (actual!==digest) throw Error(errors.checksum || 'Asset checksum mismatch');
  }

  async function verifiedParts(parts, expected, {subtle, pathAllowed, read, errors={}}) {
    if (!Array.isArray(parts) || !parts.length || !Number.isSafeInteger(expected) || expected<0)
      throw Error(errors.manifest || 'Invalid manifest');
    if (!subtle?.digest) throw Error(errors.crypto || 'WebCrypto unavailable');
    const paths=new Set();
    let total=0;
    for (const part of parts) {
      if (!part || typeof part.path!=='string' || !pathAllowed(part.path) || paths.has(part.path) ||
          typeof part.sha256!=='string' || !/^[a-f0-9]{64}$/.test(part.sha256) ||
          !Number.isSafeInteger(part.size) || part.size<0 ||
          !Number.isSafeInteger(part.rowCount) || part.rowCount<0)
        throw Error(errors.descriptor || 'Invalid asset descriptor');
      total+=part.rowCount;
      paths.add(part.path);
    }
    if (total!==expected) throw Error(errors.total || 'Incorrect manifest row count');
    const results=new Array(parts.length);
    let next=0, failed=false;
    async function worker() {
      try {
        while (!failed && next<parts.length) {
          const index=next++, part=parts[index];
          const response=await read(part.path);
          if (!response.ok) throw Error('HTTP '+response.status+' '+part.path);
          const raw=await response.arrayBuffer();
          await verifyAsset(raw,part.size,part.sha256,subtle,errors.asset?.(part.path));
          const records=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
          if (!Array.isArray(records) || records.length!==part.rowCount)
            throw Error((errors.rows || 'Incorrect part row count: ')+part.path);
          results[index]=records;
        }
      } catch (err) {
        failed=true;
        throw err;
      }
    }
    await Promise.all(Array.from({length:Math.min(parts.length,4)},worker));
    const rows=results.flat();
    if (rows.length!==expected) throw Error(errors.total || 'Incorrect total row count');
    return rows;
  }

  async function verifiedRanges(first, {size, digest, subtle, blockSize, maxBytes, read}) {
    if (!Number.isSafeInteger(size) || size<1 || !Number.isSafeInteger(maxBytes) || size>maxBytes ||
        !Number.isSafeInteger(blockSize) || blockSize<1) throw Error('Invalid catalogue size');
    const data=new Uint8Array(size);
    let response=first;
    for (let start=0;start<size;) {
      const part=response.status===206;
      const end=part ? Math.min(size,start+blockSize) : size;
      if (part && response.headers.get('Content-Range')!=='bytes '+start+'-'+(end-1)+'/'+size)
        throw Error('Incorrect catalogue range');
      if (!part && (response.status!==200 || start!==0)) throw Error('Incomplete catalogue');
      const raw=new Uint8Array(await response.arrayBuffer());
      if (raw.length!==end-start) throw Error('Catalogue size mismatch');
      data.set(raw,start);
      start=end;
      if (start<size) response=await read(start);
    }
    await verifyAsset(data,size,digest,subtle);
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data));
  }

  async function decodeSheets(packed, verify, {maxEncoded=2000000, maxBytes=16*1024*1024} = {}) {
    if (!packed || typeof packed.gzip !== 'string' || packed.gzip.length > maxEncoded ||
        !/^[a-f0-9]{64}$/.test(packed.sha256)) throw Error('Invalid specification archive');
    const bytes = Uint8Array.from(atob(packed.gzip), c=>c.charCodeAt(0));
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const piece = await reader.read();
      if (piece.done) break;
      size += piece.value.length;
      if (size > maxBytes) {
        await reader.cancel();
        throw Error('Specification archive exceeds limit');
      }
      chunks.push(piece.value);
    }
    const raw = await new Blob(chunks).arrayBuffer();
    if (await verify(raw,size,packed.sha256) !== true) throw Error('Invalid specification digest');
    const sheets = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
    if (!sheets || typeof sheets !== 'object' || Array.isArray(sheets)) throw Error('Invalid specification sheets');
    return sheets;
  }

  // Direct links have already been qualified by the consumer. For inferred
  // links, reject reuse across incompatible scopes even when a competing row
  // itself matched multiple candidate columns.
  function bindColumns(rows, {direct, candidates, scope, preferred}) {
    const pairs = [], owners = new Map(), confirmed = new Set();
    for (const row of rows) {
      const explicit = direct(row);
      if (explicit) {
        if (!owners.has(explicit)) owners.set(explicit,new Set());
        owners.get(explicit).add(scope(row));
        const pair = [row,explicit];
        confirmed.add(pair);
        pairs.push(pair);
        continue;
      }
      let choices = candidates(row);
      const dated = choices.filter(preferred);
      if (dated.length) choices = dated;
      for (const column of choices) {
        if (!owners.has(column)) owners.set(column,new Set());
        owners.get(column).add(scope(row));
      }
      if (choices.length === 1) pairs.push([row,choices[0]]);
    }
    return pairs.filter(pair => confirmed.has(pair) || owners.get(pair[1]).size === 1);
  }

  // Preserve every report for auditing, but show each comparable reading
  // once. Different conditions (price bases, test cycles, etc.) never mix.
  function detailReadings(reports, {identity, scope, source, isOem}) {
    const facts = Array.from(reports);
    const values = [], buckets = new Map();
    for (const fact of facts) {
      const context = scope(fact), value = identity(fact);
      if (!buckets.has(context)) buckets.set(context, new Map());
      const group = buckets.get(context);
      if (!group.has(value)) {
        const entry = {first:fact, reports:[]};
        group.set(value, entry);
        values.push(entry);
      }
      group.get(value).reports.push(fact);
    }
    const resolution = resolveEvidence(facts, {identity, scope, source, isOem: isOem || (() => false)});
    const verdict = evidenceVerdict(facts, {identity, scope, source, isOem});
    return {values, verdict, warning:verdict === 'conflict' || verdict === 'pending' ? verdict : '', resolution};
  }

  // Verification history belongs to the data, not the discrepancy list.
  // Consumers translate their own status vocabulary before this boundary.
  function reviewIssues(records, outcome = record => record.outcome) {
    const issues = [];
    for (const record of records) {
      const status = outcome(record);
      if (status === 'conflict' || status === 'differences') issues.push(record);
    }
    return issues;
  }

  function nodeWithClass(doc, tag, name) {
    const node = doc.createElement(tag);
    node.className = name;
    return node;
  }

  function lazyDetails(doc, name, summary, build) {
    const container = nodeWithClass(doc, 'details', name);
    container.appendChild(summary);
    let built = false;
    container.addEventListener('toggle', () => {
      if (built || !container.open) return;
      built = true;
      build(container);
    });
    return container;
  }

  // Work with nodes prepared by the adapter so localization, validated
  // links and rich text never pass through HTML interpolation.
  function issueBlock(doc, title, lines) {
    const block = nodeWithClass(doc, 'div', 'fact-evidence');
    const label = doc.createElement('b');
    label.textContent = title;
    block.appendChild(label);
    for (const line of lines) {
      if (typeof line === 'string') {
        const text = doc.createElement('div');
        text.textContent = line;
        block.appendChild(text);
      } else if (line) block.appendChild(line);
    }
    return block;
  }

  function variantDetails(doc, {summary, records, outcome, describeCount, renderIssue, sources, extra}) {
    const issues = reviewIssues(records, outcome);
    if (issues.length) {
      const badge = nodeWithClass(doc, 'small', 'sku-audit');
      badge.textContent = describeCount(issues.length);
      summary.appendChild(badge);
    }
    return lazyDetails(doc, 'sku-details', summary, container => {
      for (const record of issues) container.appendChild(renderIssue(record));
      const list = nodeWithClass(doc, 'ul', 'sku-source-links');
      let hasLinks = false;
      for (const link of sources()) {
        const item = doc.createElement('li');
        item.appendChild(link);
        list.appendChild(item);
        hasLinks = true;
      }
      if (hasLinks) container.appendChild(list);
      if (extra) extra(container);
    });
  }

  function variantRow(doc, title, content) {
    const row = nodeWithClass(doc, 'div', 'series-model-row');
    if (title) row.appendChild(title);
    for (const node of content) row.appendChild(node);
    return row;
  }

  // Render the variants once, on first expansion. Keep the button and
  // focus intact while switching the accessible expanded state.
  function seriesCard(doc, {id, key, title, count, meta, expanded, describe, rows, onChange}) {
    const card = nodeWithClass(doc, 'article', 'series-card');
    const toggle = nodeWithClass(doc, 'button', 'series-card-toggle');
    toggle.type = 'button';
    toggle.dataset.seriesKey = key;
    toggle.setAttribute('aria-controls', id);
    const indicator = nodeWithClass(doc, 'span', 'series-expand-indicator');
    indicator.setAttribute('aria-hidden', 'true');
    count.className = 'series-match-count';
    for (const node of [title, count, indicator]) toggle.appendChild(node);
    const list = nodeWithClass(doc, 'div', 'series-model-list');
    list.id = id;
    card.appendChild(toggle);
    card.appendChild(meta);
    card.appendChild(list);
    let built = false;
    function disclose(open) {
      toggle.setAttribute('aria-expanded', String(open));
      indicator.textContent = describe(open);
      list.hidden = !open;
      if (open && !built) {
        built = true;
        for (const row of rows()) list.appendChild(row);
      }
    }
    toggle.addEventListener('click', () => {
      const open = list.hidden;
      disclose(open);
      onChange(open);
    });
    disclose(!!expanded);
    return card;
  }

  function specificationDetails(doc, entries, {caption, label, placeholder, normalize, header=[]}) {
    const summary = doc.createElement('summary');
    summary.textContent = caption;
    const container = lazyDetails(doc, 'maker-table', summary, () => {
      const search = doc.createElement('input'), listing = doc.createElement('dl');
      search.type = 'search';
      search.setAttribute('aria-label',label);
      search.placeholder = placeholder;
      const lines = entries.map(([name,value])=>{
        const term = doc.createElement('dt'), result = doc.createElement('dd');
        term.textContent = name;
        result.textContent = value;
        listing.appendChild(term);
        listing.appendChild(result);
        return [term,result,normalize(name+' '+value)];
      });
      search.addEventListener('input',()=>{
        const target = normalize(search.value);
        for (const [term,result,text] of lines) term.hidden = result.hidden = !text.includes(target);
      });
      container.appendChild(search);
      container.appendChild(listing);
    });
    for (const node of header) container.appendChild(node);
    return container;
  }

  function validReadingKey(key) {
    return Number.isFinite(key) || (typeof key === 'string' && key.trim() !== '');
  }

  // Adapters select eligible facts for one identity, field and scope. Omit
  // held for a gap, or pass every normalized reading of an existing cell.
  function agreedReading(reports, keyOf, held) {
    const facts = [];
    let value;
    for (const report of reports) {
      const key = keyOf(report);
      if (!validReadingKey(key)) return null;
      if (facts.length && key !== value) return null;
      value = key;
      facts.push(report);
    }
    if (!facts.length) return null;
    if (held !== undefined) {
      if (!Array.isArray(held) || !held.length) return null;
      for (const prior of held) if (prior !== value) return null;
    }
    return {value, facts};
  }

  // Resolve one member of a group. classify(fact) returns [key, state] or
  // null to skip. A null key denotes the whole group and can only veto.
  // Keep optional qualification on mixed reports. No evidence returns null.
  function resolveAvailability(facts, target, classify) {
    let result = null;
    for (const fact of facts) {
      const evidence = classify(fact);
      if (evidence == null) continue;
      const [key, state] = evidence;
      if (state === 'absent' && (key === null || key === target)) return 'absent';
      if (key == null || key !== target) continue;
      if (state === 'optional' || (state === 'standard' && result === null)) result = state;
    }
    return result;
  }

  // Adapters supply eligible candidates and their scoped keys. Keep collisions
  // distinct from absent keys so a lookup can reject an ambiguous fallback.
  function uniqueIndex(candidates, keyOf) {
    const index = new Map();
    for (const candidate of candidates) {
      const key = keyOf(candidate);
      if (key == null || key === '') continue;
      index.set(key, index.has(key) ? null : candidate);
    }
    return index;
  }

  // Use all comparable observations in the dataset, not the filtered subset.
  // Choose the finest precision represented by at least 2% of the readings.
  function representativeStep(rows, valuesOf) {
    let total = 0;
    const counts = new Map();
    for (const row of rows) {
      const readings = valuesOf(row);
      if (!readings) continue;
      for (const n of readings) {
        if (!Number.isFinite(n)) continue;
        const [mantissa, exponent = '0'] = String(n).split('e');
        const digits = Math.max(0, (mantissa.split('.')[1] || '').length - Number(exponent));
        counts.set(digits, (counts.get(digits) || 0) + 1);
        total++;
      }
    }
    if (!total) return 'any';
    let precision = -1;
    for (const [digits, count] of counts) {
      if (count * 50 >= total) precision = Math.max(precision, digits);
    }
    if (precision < 0) precision = Math.max(...counts.keys());
    // Ten units of the last significant decimal place. Do not round inputs.
    return precision === 0 ? '10' : precision === 1 ? '1' : '0.' + '0'.repeat(precision - 2) + '1';
  }

  const rangeBoundText = value => String(value ?? '').trim();

  function normalizeRangeBounds(lower, upper, side, cap, commit, floor = null) {
    const bound = value => {
      const text = rangeBoundText(value);
      if (!text) return { text: '', number: null };
      const number = Number(text);
      if (cap != null && number > cap) return { text: String(cap), number: cap };
      if (floor != null && number < floor) return { text: String(floor), number: floor };
      if (Number.isFinite(number)) return { text, number };
      return { text: commit ? '' : text, number: null, invalid: !commit };
    };
    const lo = bound(lower), hi = bound(upper);
    let min = lo.text, max = hi.text, inverted = false;
    if (lo.number != null && hi.number != null && lo.number > hi.number) {
      if (side === 'min' && (commit || hi.number >= 0)) min = max;
      else if (commit) max = min;
      else inverted = true;
    }
    return { min, max, inverted, minInvalid: !!lo.invalid, maxInvalid: !!hi.invalid };
  }

  // The host supplies local readings and text. Cache only within one dataset.
  function rangeControls({ rows, read, messages = () => ({}), floor = null }) {
    let source;
    const steps = new Map();
    function step(key) {
      if (!key) return 'any';
      const current = rows();
      if (current !== source) {
        steps.clear();
        source = current;
      }
      if (!steps.has(key)) steps.set(key, representativeStep(current || [], row => read(row, key)));
      return steps.get(key);
    }
    function configure(input, key, side) {
      const text = messages(key, side);
      input.type = 'number';
      input.inputMode = 'decimal';
      input.step = step(key);
      input.dataset.rangeSide = side;
      if (text.placeholder) input.placeholder = text.placeholder;
      if (text.label) input.setAttribute('aria-label', text.label);
      return input;
    }
    function sync(minEl, maxEl, cap, bounds) {
      const lo = bounds.minInvalid ? '' : rangeBoundText(bounds.min);
      const hi = bounds.maxInvalid ? '' : rangeBoundText(bounds.max);
      const text = messages(null, null);
      if (minEl) {
        if (floor != null) minEl.min = String(floor);
        minEl.max = hi && cap != null ? String(Math.min(Number(hi), cap)) : hi || rangeBoundText(cap);
        minEl.setCustomValidity?.(bounds.minInvalid ? text.invalid || '' : '');
      }
      if (maxEl) {
        maxEl.min = lo || rangeBoundText(floor);
        maxEl.max = rangeBoundText(cap);
        maxEl.setCustomValidity?.(bounds.maxInvalid ? text.invalid || '' :
          bounds.inverted ? (text.inverted?.(lo) || '') : '');
      }
    }
    function apply(minEl, maxEl, lower, upper, side, cap, commit) {
      const lo = rangeBoundText(minEl ? minEl.value : lower);
      const hi = rangeBoundText(maxEl ? maxEl.value : upper);
      const bounds = normalizeRangeBounds(lo, hi, side, cap, commit, floor);
      if (minEl && !bounds.minInvalid && bounds.min !== lo) minEl.value = bounds.min;
      if (maxEl && !bounds.maxInvalid && !bounds.inverted && bounds.max !== hi) maxEl.value = bounds.max;
      sync(minEl, maxEl, cap, bounds);
      return { min: bounds.minInvalid ? '' : bounds.min,
        max: bounds.maxInvalid || bounds.inverted ? '' : bounds.max, inverted: bounds.inverted };
    }
    return { step, configure, sync, apply, clear: () => steps.clear() };
  }

  function monthIndex(now = new Date(), offsetMinutes = 0) {
    const local = new Date(now.getTime() + offsetMinutes * 60000);
    return local.getUTCFullYear() * 12 + local.getUTCMonth();
  }

  function listingMonths(value) {
    const months = [];
    const dates = /(?:^|[^\d])((?:19|20)\d{2})\s*[.\/年-]\s*(0?[1-9]|1[0-2])(?!\d)/g;
    for (const m of String(value ?? '').matchAll(dates)) months.push(Number(m[1]) * 12 + Number(m[2]) - 1);
    return months;
  }

  function inListingWindow(current, months, year, { years = 3, allowMissingYear = false, modelYearLead = 0 } = {}) {
    if (!Number.isSafeInteger(current) || !Number.isSafeInteger(years) || years < 1) return false;
    if (!months.length) {
      if (year == null || year === '') return allowMissingYear;
      // A model-year label may lead the actual launch. An explicit future
      // launch month always wins, irrespective of the local year convention.
      if (!/^\d{4}$/.test(String(year)) || ![0, 1].includes(modelYearLead)) return false;
      const now = Math.floor(current / 12);
      return Number(year) >= now - years + 1 && Number(year) <= now + modelYearLead;
    }
    const first = Math.min(...months);
    return first > current - years * 12 && first <= current;
  }

  // Only a known, positive maximum can exclude an electric variant. The
  // adapters classify the powertrain and parse cycle-specific measurements.
  function belowRangeLimit(ranges, limit, invalid) {
    let best=0;
    for (const value of ranges) {
      const km=Number(value);
      if (Number.isFinite(km) && km!==invalid && km>best) best=km;
    }
    return best>0 && best<=limit;
  }

  // Run the listing gate before batch normalization. Reapply eligibility
  // if joining evidence restored missing powertrain or range information.
  // The original row order also defines tie order throughout the UI.
  function buildInventory(source, current, {
    prepare, months, listed, normalize, exclude, corroborate, index
  }) {
    const scope=[], dates=new Map();
    for (const input of source) {
      const row=prepare ? prepare(input) : input;
      if (row==null) continue;
      const stamps=months?.(row);
      if (!listed(row,current,stamps)) continue;
      scope.push(row);
      if (months && index) dates.set(row,stamps);
    }
    let rows=normalize ? normalize(scope) : scope;
    rows=rows.filter(row=>!exclude(row));
    if (corroborate) {
      corroborate(rows);
      rows=rows.filter(row=>!exclude(row));
    }
    if (!index) return rows;
    return rows.map(row=>index(row,current,dates.get(row) ?? months?.(row)));
  }

  // Count a term once per variant regardless of how many sources supplied
  // it. Never show a partial options list when the configured bound is hit.
  function choiceCounts(rows,read,{accept=()=>true,limit=Infinity}={}) {
    const counts=new Map();
    for (const row of rows) {
      for (const value of new Set(read(row))) {
        if (!accept(value)) continue;
        counts.set(value,(counts.get(value)||0)+1);
        if (counts.size>limit) return new Map();
      }
    }
    return counts;
  }

  function coverageProfile(fields,variants) {
    let reported=0, known=0, sheetOnly=0, majority=0;
    for (const field of fields) {
      if (!field.known) continue;
      reported++;
      known+=field.known;
      sheetOnly+=field.sheetOnly||0;
      if (field.known*2>=variants) majority++;
    }
    return {reported,known,sheetOnly,mean:variants ? known/variants : 0,majority};
  }

  function gridBounds(a, b) {
    return { top: Math.min(a.row, b.row), bottom: Math.max(a.row, b.row),
      left: Math.min(a.col, b.col), right: Math.max(a.col, b.col) };
  }


  // Spreadsheet-friendly export and selection use the same quoting policy.
  function delimitedCell(raw, { separator = ',', alwaysQuote = false, protect = true } = {}) {
    let value = String(raw ?? '');
    if (protect && /^\s*[=+@-]/.test(value)) value = "'" + value;
    return alwaysQuote || value.includes(separator) || /["\r\n]/.test(value)
      ? '"' + value.replace(/"/g, '""') + '"' : value;
  }

  function csvText(rows, columns, read, { title = x => x, newline = '\r\n', ...policy } = {}) {
    const line = field => columns.map(col => delimitedCell(field(col), policy)).join(',');
    const lines = [line(title)];
    for (const row of rows) lines.push(line(col => read(row, col)));
    return '\ufeff' + lines.join(newline);
  }

  function download(doc, name, type, content) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const link = doc.createElement('a');
    try {
      link.href = url;
      link.download = name;
      doc.body.appendChild(link);
      link.click();
    } finally {
      link.remove();
      const revoke = () => URL.revokeObjectURL(url);
      if (typeof setTimeout === 'function') setTimeout(revoke, 5000);
      else revoke();
    }
  }

  function bindGrid(doc, win, body, { read, status, describe, ignore = 'summary,label' }) {
    if (!body || !doc.addEventListener || !win.getSelection) return () => {};
    let anchor, last, box, previousText, notice;
    const locate = node => {
      const cell = node?.closest?.('td');
      if (cell?.parentNode?.parentNode !== body) return null;
      return { row: cell.parentNode.sectionRowIndex, col: cell.cellIndex };
    };
    const same = (a, b) => a && b.row === a.row && b.col === a.col;
    function highlight(on) {
      if (!box) return;
      for (let i = box.top; i <= box.bottom; i++) {
        const cells = body.rows[i]?.cells;
        for (let j = box.left; j <= box.right; j++) cells?.[j]?.classList.toggle('cell-selected', on);
      }
    }
    function finish() {
      anchor = null;
      body.classList.remove('selecting-cells');
    }
    function clear() {
      finish();
      highlight(false);
      if (box && status && status.textContent === notice) status.textContent = previousText;
      box = last = null;
    }
    doc.addEventListener('mousedown', e => {
      if (e.button !== 0) return;
      clear();
      if (e.target.closest?.('a,input,select,button,textarea,[contenteditable]') ||
          (ignore && e.target.closest?.(ignore))) return;
      anchor = locate(e.target);
    });
    doc.addEventListener('mousemove', e => {
      if (!anchor) return;
      if (!(e.buttons & 1)) return finish();
      const hit = locate(e.target);
      if (!hit || same(last, hit) || (!box && same(anchor, hit))) return;
      e.preventDefault();
      win.getSelection()?.removeAllRanges();
      body.classList.add('selecting-cells');
      highlight(false);
      last = hit;
      box = gridBounds(anchor, hit);
      highlight(true);
      if (status && describe) {
        if (status.textContent !== notice) previousText = status.textContent;
        notice = describe(box.bottom - box.top + 1, box.right - box.left + 1);
        status.textContent = notice;
      }
    });
    doc.addEventListener('mouseup', finish);
    win.addEventListener('blur', clear);
    doc.addEventListener('keydown', e => { if (e.key === 'Escape' || e.key === 'Tab') clear(); });
    doc.addEventListener('copy', e => {
      if (!box || !e.clipboardData || e.defaultPrevented ||
          doc.activeElement?.matches?.('input,textarea,select,[contenteditable]') ||
          !win.getSelection()?.isCollapsed) return;
      const lines = [];
      for (let i = box.top; i <= box.bottom; i++) {
        const fields = [];
        for (let j = box.left; j <= box.right; j++) {
          const cell = body.rows[i]?.cells[j];
          if (!cell) return clear();
          fields.push(delimitedCell(read(cell), { separator: '\t' }));
        }
        lines.push(fields.join('\t'));
      }
      e.clipboardData.setData('text/plain', lines.join('\r\n'));
      e.preventDefault();
    });
    return clear;
  }

  function groupHeaders(doc, columns, pathOf, caption = (cell, value) => { cell.textContent = value; }) {
    const rows = ['table-major-row', 'table-minor-row'].map(name => {
      const row = doc.createElement('tr');
      row.className = name;
      return row;
    });
    const previous = [], cells = [];
    for (const column of columns) {
      const path = pathOf(column);
      let changed = false;
      for (let i = 0; i < rows.length; i++) {
        changed ||= previous[i] !== path[i].id;
        if (changed || !cells[i]) {
          const cell = doc.createElement('th');
          cell.scope = 'colgroup';
          cell.colSpan = 1;
          caption(cell, path[i].label);
          rows[i].appendChild(cell);
          cells[i] = cell;
        } else cells[i].colSpan++;
        previous[i] = path[i].id;
      }
    }
    return rows;
  }

  function columnHeaders(doc,head,columns,{
    path,caption,classes,keyOf=key=>key,widths,sort,filter,markTag='span'
  }) {
    const groups=groupHeaders(doc,columns,path,caption);
    const names=nodeWithClass(doc,'tr','table-column-row');
    const controls=nodeWithClass(doc,'tr','filter-row');
    for (const column of columns) {
      const key=keyOf(column);
      const cls=classes(column) || '';
      const title=nodeWithClass(doc,'th',cls);
      title.scope='col';
      const button=nodeWithClass(doc,'button','sort-button');
      button.type='button';
      button.dataset.column=key;
      const name=nodeWithClass(doc,'span','col-header-text');
      const mark=doc.createElement(markTag);
      sort(column,{title,button,name,mark});
      button.appendChild(name);
      button.appendChild(mark);
      title.appendChild(button);
      names.appendChild(title);
      const editor=nodeWithClass(doc,'th',cls);
      filter(column,editor,cls);
      controls.appendChild(editor);
      if (widths) {
        setCellWidth(title,widths[key]);
        setCellWidth(editor,widths[key]);
      }
    }
    head.setAttribute('data-measured','false');
    if (head.replaceChildren) head.replaceChildren(...groups,names,controls);
    else {
      head.textContent='';
      for (const line of [...groups,names,controls]) head.appendChild(line);
    }
  }

  function applyGridPlan(body,table,plan) {
    body.style?.setProperty?.('--dense-scroll-max',plan.scrollCapPx+'px');
    body.style?.setProperty?.('--dense-scroll-max-mobile',plan.scrollCapMobilePx+'px');
    table.classList?.toggle?.('table-fit-content',Boolean(plan.fitContent));
  }

  function applyHeaderWidths(head,columns,widths,keyOf=key=>key) {
    for (const line of Array.from(head.rows || head.children).slice(-2)) {
      const cells=line.cells || line.children;
      if (cells.length!==columns.length) continue;
      columns.forEach((column,i)=>setCellWidth(cells[i],widths[keyOf(column)]));
    }
  }

  // Preserve the exact header being edited and cancel a superseded draw if
  // replacing a focused input ran a nested render synchronously.
  function renderGrid(doc,els,rows,columns,{
    page,size,all,active,plan,header,remember,keyOf,shouldScroll,cell,
    afterCell,progress,schedule,pause,keepHeader=false
  }) {
    const pager=pageWindow(rows.length,page,size,all);
    const slice=all ? rows : rows.slice(pager.start,pager.end);
    const layout=plan(columns,slice);
    remember?.(pager,slice,layout);
    if (!keepHeader) header(columns,layout);
    if (!active()) return null;
    const {tableHead:head,tableBody:body,carTable:table,emptyState}=els;
    emptyState.hidden=!!rows.length;
    const reason=pause?.(pager);
    if (reason) {
      applyGridPlan(body,table,layout);
      applyHeaderWidths(head,columns,layout.widths,keyOf);
      body.textContent='';
      body.setAttribute('aria-busy','false');
      if (els.tableRenderStatus) els.tableRenderStatus.textContent=reason;
    } else {
      renderRows(doc,body,slice,columns,{
        active,progress,schedule,cell:(row,column)=>cell(row,column,layout),
        layout:{plan:layout,table,head,keyOf,shouldScroll,afterCell}
      });
    }
    return active() ? pager : null;
  }

  function measureHeader(head) {
    const rows = Array.from(head.children);
    const heights = rows.map(row => row.getBoundingClientRect?.().height || 0);
    if (!rows.length || heights.some(h => h <= 0)) return;
    let top = 0;
    rows.forEach((row, i) => {
      for (const cell of Array.from(row.children)) cell.style.top = top + 'px';
      top += heights[i];
    });
    head.setAttribute('data-measured', 'true');
  }

  // Only the last two header rows correspond to individual columns. Leave
  // group spans and live filter inputs in place when applying a new plan.
  function plannedCells(doc, body, columns, cell, {
    plan, table, head, keyOf = column => column, afterCell,
    shouldScroll = (td, key, row, dense) => dense && td.childElementCount >= 3,
  }) {
    applyGridPlan(body,table,plan);
    applyHeaderWidths(head,columns,plan.widths,keyOf);
    return (row, column) => {
      const td = cell(row, column);
      const key = keyOf(column);
      setCellWidth(td, plan.widths[key]);
      const dense = plan.denseColumns.has(key);
      if (dense) td.classList.add?.('col-dense-value');
      if (shouldScroll(td, key, row, dense) && !td.querySelector('.dense-cell-scroll')) {
        const box = doc.createElement('div');
        box.className = 'dense-cell-scroll';
        while (td.firstChild) box.appendChild(td.firstChild);
        td.appendChild(box);
      }
      afterCell?.(td,row,column);
      return td;
    };
  }

  function renderRows(doc, body, rows, columns, { active, cell, progress, schedule, layout }) {
    if (!active()) return;
    if (layout) cell = plannedCells(doc, body, columns, cell, layout);
    body.textContent = '';
    const size = Math.max(1, Math.min(100, Math.floor(1500 / Math.max(columns.length, 1))));
    let offset = 0;
    function batch() {
      if (!active()) return;
      const start = offset;
      const end = Math.min(offset + size, rows.length);
      while (offset < end) {
        const tr = doc.createElement('tr');
        for (const column of columns) tr.appendChild(cell(rows[offset], column));
        if (!active()) return;
        body.appendChild(tr);
        offset++;
      }
      const busy = offset < rows.length;
      body.setAttribute('aria-busy', String(busy));
      if (layout) fitScrollBoxes(body, start);
      progress(offset, rows.length);
      if (busy && active()) schedule(batch);
    }
    batch();
  }

  function pageWindow(total, requested, size, all) {
    if (!Number.isSafeInteger(size) || size < 1) throw new RangeError('Invalid page size');
    const count = all ? 1 : Math.max(1, Math.ceil(total / size));
    const page = Number.isSafeInteger(requested) ? Math.min(count, Math.max(1, requested)) : 1;
    const start = (page - 1) * size;
    return { page, count, start, end: all ? total : Math.min(total, start + size) };
  }

  function renderPager(els, { page, count }, all, text) {
    if (els.tablePager) els.tablePager.hidden = count <= 1;
    els.pageInfo.textContent = text;
    if (els.tableDisplayMode) els.tableDisplayMode.value = all ? 'all' : 'paged';
    if (els.applyPageSize) els.applyPageSize.disabled = all;
    els.pageSize.disabled = els.pageJump.disabled = els.goPage.disabled = all;
    els.pageJump.max = String(count);
    els.pageJump.value = String(page);
    els.prevPage.disabled = page <= 1;
    els.nextPage.disabled = page >= count;
  }

  function bindPager(els, { current, go, resize, display, draft }) {
    const submit = (input, button, commit) => {
      input.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        commit();
      });
      button?.addEventListener('click', commit);
    };
    const changeSize = () => {
      const size = Number(els.pageSize.value);
      draft?.(null);
      if (Number.isSafeInteger(size) && size >= 1) resize(size);
      else els.pageSize.value = String(current().size);
    };
    els.pageSize.addEventListener('input', () => {
      const raw = String(els.pageSize.value ?? '');
      draft?.(raw === String(current().size) ? null : raw);
    });
    els.pageSize.addEventListener('change', changeSize);
    submit(els.pageSize, els.applyPageSize, changeSize);
    els.tableDisplayMode?.addEventListener('change', e => display(e.target.value === 'all'));
    els.prevPage.addEventListener('click', () => go(Math.max(1, current().page - 1)));
    els.nextPage.addEventListener('click', () => go(current().page + 1));
    submit(els.pageJump, els.goPage, () => {
      const raw = String(els.pageJump.value ?? '').trim();
      const page = Number(raw);
      if (!raw || !Number.isSafeInteger(page)) els.pageJump.value = String(current().page);
      else go(Math.max(1, Math.min(Number(els.pageJump.max) || 1, page)));
    });
  }

  function bindSearch(input, apply) {
    let composing = false;
    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', e => {
      composing = false;
      apply(e.target.value);
    });
    input.addEventListener('input', e => {
      if (!composing && !e.isComposing) apply(e.target.value);
    });
  }

  function renderSidebar(els, collapsed, caption) {
    if (els.sidePanel) els.sidePanel.hidden = collapsed;
    if (els.workspace) {
      const classes = els.workspace.className.split(/\s+/).filter(c => c && c !== 'side-panel-collapsed');
      if (collapsed) classes.push('side-panel-collapsed');
      els.workspace.className = classes.join(' ');
    }
    if (els.toggleSidePanel) {
      els.toggleSidePanel.setAttribute('aria-expanded', String(!collapsed));
      caption(els.toggleSidePanel, collapsed);
    }
  }

  function renderView(els, table, { heroInTable = true } = {}) {
    if (els.filterCenter) els.filterCenter.hidden = false;
    els.tableRegion.hidden = !table;
    for (const name of ['cardList', 'cardToolbar', 'centerActions', 'mobileFilterActions']) {
      if (els[name]) els[name].hidden = table;
    }
    if (els.centerHero) els.centerHero.hidden = table && !heroInTable;
    if (els.workspace) {
      const classes = els.workspace.className.split(/\s+/).filter(c => c && c !== 'mode-table' && c !== 'mode-center');
      classes.push(table ? 'mode-table' : 'mode-center');
      els.workspace.className = classes.join(' ');
    }
    for (const [button, on] of [[els.centerMode, !table], [els.tableMode, table]]) {
      button.className = on ? 'segment active' : 'segment';
      button.setAttribute('aria-pressed', String(on));
    }
  }

  const panelBindings = new WeakMap();
  function bindPanel(button, body, caption) {
    if (!button || !body) return;
    const paint = () => {
      button.setAttribute('aria-expanded', String(!body.hidden));
      caption(button, body.hidden);
    };
    if (!panelBindings.has(button)) button.addEventListener('click', () => panelBindings.get(button)());
    panelBindings.set(button, () => { body.hidden = !body.hidden; paint(); });
    paint();
  }

  function columnTree(doc, target, groups, { title, subtitle, populate, expanded }) {
    const scroll = target.scrollTop;
    target.textContent = '';
    let section, previous;
    for (const group of groups) {
      if (!group.columns.length) continue;
      if (!section || previous !== group.major) {
        section = doc.createElement('section');
        section.className = 'column-major-group';
        const heading = doc.createElement('h3');
        title(heading, group);
        section.appendChild(heading);
        target.appendChild(section);
        previous = group.major;
      }
      const minor = doc.createElement('details');
      minor.className = 'column-minor-group';
      minor.dataset.group = group.minor;
      minor.open = expanded ? !!expanded(group) : true;
      const summary = doc.createElement('summary');
      subtitle(summary, group, group.columns.length);
      minor.appendChild(summary);
      populate(minor, group);
      section.appendChild(minor);
    }
    target.scrollTop = scroll;
  }

  function renderHistory(doc, list, items, { empty, name, decorate }) {
    list.textContent = '';
    if (!items.length) return empty(list);
    items.forEach((item, index) => {
      const row = doc.createElement('div');
      row.className = 'history-item';
      const button = doc.createElement('button');
      button.type = 'button';
      button.textContent = name(item);
      row.appendChild(button);
      decorate(row, button, item, index);
      list.appendChild(row);
    });
  }

  // Field names and priority parsing remain local. The editing state and
  // action rules are identical for both simple and grouped option lists.
  function renderSortEditor(doc, els, levels, options) {
    const { labels, fields, read, write, changed, next } = options;
    const container = els.customSortLevels;
    if (!container) return;
    function node(tag, value) {
      const el = doc.createElement(tag);
      if (value !== undefined) el.textContent = value;
      return el;
    }
    container.textContent = '';
    const candidate = next();
    els.addSortLevel.disabled = !candidate;
    els.addSortLevel.onclick = () => {
      if (!candidate) return;
      levels.push(candidate);
      changed(true);
    };
    els.clearSortLevels.onclick = () => {
      levels.length = 0;
      changed(true, true);
    };
    levels.forEach((level, index) => {
      const row = node('div');
      row.className = 'sort-level';
      row.dataset.index = String(index);
      function control(role, field, value, edit) {
        const label = node('label', labels[role]);
        field.dataset.role = role;
        field.value = value;
        field.setAttribute('aria-label', labels[role]);
        field.addEventListener(role === 'customOrder' ? 'input' : 'change', () => {
          edit(field.value);
          changed(role === 'field');
        });
        label.appendChild(field);
        row.appendChild(label);
      }
      const select = node('select');
      fields(select, level);
      control('field', select, level.field, value => {
        level.field = value;
        if (options.resetPriority) write(level, '');
      });
      const direction = node('select');
      for (const dir of ['asc', 'desc']) {
        const option = node('option', labels[dir]);
        option.value = dir;
        direction.appendChild(option);
      }
      control('dir', direction, level.dir || 'asc', value => { level.dir = value; });
      const priority = node('textarea');
      priority.placeholder = labels.placeholder;
      priority.rows = 1;
      control('customOrder', priority, read(level), value => write(level, value));
      for (const [role, delta] of [['up', -1], ['down', 1], ['remove', 0]]) {
        const button = node('button', labels[role]);
        button.type = 'button';
        button.className = 'text-button';
        button.dataset.role = role;
        const destination = index + delta;
        button.disabled = destination < 0 || destination >= levels.length;
        button.addEventListener('click', () => {
          if (button.disabled || levels[index] !== level) return;
          levels.splice(index, 1);
          if (delta) levels.splice(destination, 0, level);
          changed(true);
        });
        row.appendChild(button);
      }
      container.appendChild(row);
    });
  }

  function placePopup(win, panel, anchor, close) {
    if (!anchor?.getBoundingClientRect) return;
    const rect = anchor.getBoundingClientRect();
    if (!anchor.isConnected || !rect.width || rect.bottom < 0 || rect.top > win.innerHeight) {
      close();
      return;
    }
    const below = win.innerHeight - rect.bottom;
    const above = below < 260 && rect.top > below;
    panel.style.left = Math.max(8, Math.min(rect.left, win.innerWidth - panel.offsetWidth - 8)) + 'px';
    panel.style.maxHeight = Math.max(100, Math.min(320, (above ? rect.top : below) - 12)) + 'px';
    panel.style.top = above ? 'auto' : rect.bottom + 4 + 'px';
    panel.style.bottom = above ? (win.innerHeight - rect.top + 4) + 'px' : 'auto';
  }

  function activateFilterTab(container, id, focusPane = false) {
    const tabs = Array.from(container.querySelectorAll('.major-category-button'));
    if (!tabs.some(tab => tab.dataset.categoryId === id)) return false;
    for (const tab of tabs) {
      const selected = tab.dataset.categoryId === id;
      tab.setAttribute('aria-selected', String(selected));
      tab.className = 'major-category-button' + (selected ? ' active' : '');
    }
    for (const panel of container.querySelectorAll('.mobile-category-panel')) {
      panel.hidden = panel.dataset.categoryId !== id;
      if (!panel.hidden && focusPane) panel.focus?.({ preventScroll: true });
    }
    const pane = container.querySelectorAll('.minor-content-pane')[0];
    if (pane) pane.scrollTop = 0;
    return true;
  }

  function bindFilterTabs(container, activate) {
    container.addEventListener('click', event => {
      const tab = event.target.closest('.major-category-button');
      if (tab) activate(tab.dataset.categoryId, false);
    });
    container.addEventListener('keydown', event => {
      const tab = event.target.closest('.major-category-button');
      if (!tab) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        activate(tab.dataset.categoryId, true);
      } else if (['ArrowUp','ArrowDown','Home','End'].includes(event.key)) {
        const tabs = Array.from(container.querySelectorAll('.major-category-button'));
        const i = tabs.indexOf(tab);
        if (i < 0) return;
        event.preventDefault();
        const next = tabs[event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length-1 :
          (i + (event.key === 'ArrowUp' ? -1 : 1) + tabs.length) % tabs.length];
        activate(next.dataset.categoryId, false);
        next.focus?.({ preventScroll: true });
        next.scrollIntoView?.({ block: 'nearest' });
      }
    });
  }

  function updateFilterBadges(container, selected) {
    for (const badge of container.querySelectorAll('.major-category-badge')) {
      const count = badge.keys.filter(selected).length;
      badge.textContent = String(count);
      badge.hidden = !count;
    }
  }

  function withinBounds(values, lower, upper) {
    const min = String(lower ?? '').trim();
    const max = String(upper ?? '').trim();
    return Boolean(values && values.length && values.every(value =>
      (!min || value >= Number(min)) && (!max || value <= Number(max))));
  }

  // Assess ordered [key, rule] pairs. valuesOf returns comparable reports
  // as an array. Empty or missing reports go to allowMissing. Ordinary filters
  // go straight to matches(row, key, rule, undefined) and never count as checked.
  // Any failure returns null, even after earlier gaps have been recorded.
  function assessConditions(row, rules, {
    isCondition = () => true,
    applicable = () => true,
    valuesOf,
    allowMissing = () => true,
    matches,
  }) {
    const pending = [];
    let checked = 0;
    for (const [key, rule] of rules) {
      let values;
      if (isCondition(row, key, rule)) {
        if (!applicable(row, key, rule)) continue;
        values = valuesOf(row, key, rule);
        if (!values?.length) {
          if (!allowMissing(row, key, rule, values)) return null;
          pending.push(key);
          continue;
        }
        checked++;
      }
      if (!matches(row, key, rule, values)) return null;
    }
    return {pending, checked};
  }

  // assess(row) returns an assessConditions result or null. Keep input order
  // so callers can sort exact matches independently of the review list.
  function partitionMatches(rows, assess, {
    isReview = (_, {pending, checked}) => pending.length === 1 && checked > 0,
    project = (row, {pending}) => ({...row, pending}),
  } = {}) {
    const exact = [];
    const review = [];
    const gaps = [];
    for (const row of rows) {
      const result = assess(row);
      if (result == null) continue;
      if (!result.pending.length) exact.push(project(row, result));
      else if (isReview(row, result)) review.push(project(row, result));
      else gaps.push(result.pending);
    }
    return {exact, review, gaps};
  }

  // Filter one group's partition -> member -> count records. Only partitions
  // with surviving members contribute to the result. An empty subset is null.
  function subsetCounts(breakdown, {acceptPartition = () => true, acceptMember = () => true} = {}) {
    const partitions = [];
    const counts = Object.create(null);
    let total = 0;
    for (const [key, members] of Object.entries(breakdown)) {
      if (!acceptPartition(key)) continue;
      const before = total;
      for (const [member, count] of Object.entries(members)) {
        if (!acceptMember(member)) continue;
        if (!Number.isSafeInteger(count) || count <= 0) throw new RangeError('invalid member count');
        counts[member] = (counts[member] ?? 0) + count;
        total += count;
      }
      if (total > before) partitions.push(key);
    }
    if (!Number.isSafeInteger(total)) throw new RangeError('unsafe total count');
    return total ? {partitions, counts, total} : null;
  }

  // Preserve selected descriptors and their order. An empty search can keep
  // the selected fields available for editing filters.
  function populatedFields(fields, rows, hasValue, { keepWhenEmpty = false } = {}) {
    if (!rows.length && keepWhenEmpty) return fields.slice();
    return fields.filter(field => rows.some(row => hasValue(row, field)));
  }

  // Discover fields across reports without a predefined column list.
  // Check each original value before collapsing aliases across reports.
  function countReportedFields(reports, {
    fieldsOf = report => report,
    isPresent = value => value != null && value !== '',
    keyOf = key => key,
  } = {}) {
    const keys = new Set();
    for (const report of reports) {
      const fields = fieldsOf(report);
      if (fields == null) continue;
      for (const key of Object.keys(fields)) {
        if (isPresent(fields[key], key, report)) keys.add(keyOf(key, report));
      }
    }
    return keys.size;
  }

  // A common-filter reset keeps pinned rules. A full reset starts at the
  // published inventory, including unknown sale status. Keep the distinction
  // in saved searches. Older searches still use the market's preset limits.
  function clearCatalogueFilters(state, emptyFields) {
    Object.assign(state, emptyFields);
    if (state.saleScope !== null) {
      state.saleScope = 'all';
      state.usePresetLimits = false;
    }
  }

  // Use the same decisions for the result and the scope breakdown. Count
  // each rejection only once, in display order, even for overlapping rules.
  function scopeInventory(rows, state, onSale, limits = []) {
    const active = state.usePresetLimits === false ? [] : limits.slice();
    if (state.saleScope === 'onSale') active.unshift(['onSale', onSale]);
    const steps = [];
    let remaining = rows;
    for (const [key, accepts] of active) {
      const before = remaining.length;
      remaining = remaining.filter(accepts);
      steps.push({key, removed: before - remaining.length, count: remaining.length});
    }
    return {rows:remaining, steps};
  }

  function sourceCoverage(rows, sources, read, verified=(_,seen)=>seen.size) {
    const perSource=Object.fromEntries(sources.map(id=>[id,0]));
    let twoSource=0, threeSource=0;
    for (const row of rows) {
      const seen=new Set(read(row));
      const count=verified(row,seen);
      if (count===2) twoSource++;
      if (count>=3) threeSource++;
      for (const source of seen) {
        if (Object.hasOwn(perSource,source)) perSource[source]++;
      }
    }
    return {perSource,twoSource,threeSource};
  }

  // Stable cross-market identifiers. Only compare coverage, never infer that
  // local feature definitions or test procedures are interchangeable.
  const vehicleFields = Object.freeze({
    length_mm:'mm', width_mm:'mm', height_mm:'mm', wheelbase_mm:'mm',
    seats:'count', doors:'count', kerb_kg:'kg', accel_s:'s', top_kmh:'km/h',
    drag_cd:'1', turn_radius_m:'m', boot_l:'L',
    city_noa:null, phone_key:null, sentry:null
  });

  // A market supplies the final filter values and the supporting reports
  // separately. A report can be withheld, stale or reference-only. It must
  // never promote a missing filter value, even if several sources agree.
  function evidenceCatalogue({market, fields, identify, read, reports, localFields, unit}) {
    const shared = Object.keys(vehicleFields);
    for (const key of shared) {
      if (!Object.hasOwn(fields,key) || !fields[key]) throw Error('Missing market field ' + key);
    }
    // A market can change the field list when loading a new catalogue. Local
    // names never shadow a portable ID, even for a field named "constructor".
    function definitions() {
      const names = new Set(shared.map(key=>fields[key]));
      const all = new Map(shared.map(key=>[key,fields[key]]));
      if (localFields) for (const field of localFields()) {
        if (typeof field !== 'string' || !field.trim()) throw Error('Invalid market field');
        if (!names.has(field)) all.set('local:'+field, field);
      }
      return all;
    }
    function selection(key) {
      if (key == null || key==='') return shared.map(id=>[id,fields[id]]);
      const all=definitions();
      if (!all.has(key)) throw Error('Unknown evidence field');
      return [[key,all.get(key)]];
    }
    function cell(row,key,field) {
      const {values, conflict=false, pending=false, applicable=true} = read(row,field,key);
      const local=!Object.hasOwn(vehicleFields,key);
      if (!Array.isArray(values) || values.some(v=>!local && vehicleFields[key]!==null
        ? !Number.isFinite(v) : !(typeof v==='boolean' || (typeof v==='string' && v.trim()) ||
          (local && Number.isFinite(v))))) {
        throw Error('Invalid observations for ' + key);
      }
      const observed = applicable && values.length>0;
      return {observed, values:applicable ? values : [],
        status:!applicable ? 'inapplicable' : conflict ? 'conflict' : pending ? 'pending' :
          observed ? 'reported' : 'unknown'};
    }
    function coverage(rows,selected) {
      const requested=new Map(selection(selected));
      return fieldCoverage(rows,requested.keys(),{
        classify(row,key) {
          const record=cell(row,key,requested.get(key));
          return {observed:record.observed,flags:[record.status]};
        }
      }).map(stat=>{
        const total=stat.total-(stat.counts.inapplicable||0);
        const missing=total-stat.observed;
        return {...stat,total,missing,missingRate:total ? missing/total : null};
      });
    }
    function snapshot(rows,selected) {
      const requested=selection(selected);
      const variants=Array.from(rows,row=>{
        const cells=Object.create(null);
        for (const [key,field] of requested) {
          const evidence=Array.from(reports(row,field,key),item=>({
            source:item.source, sourceId:item.sourceId ?? null,
            date:item.date ?? null, reference:item.reference ?? null,
            scope:item.scope ?? null, value:item.value, status:item.status ?? null,
          }));
          cells[key]={...cell(row,key,field),evidence};
        }
        return {identity:identify(row),cells};
      });
      const units=Object.fromEntries(requested.map(([key,field])=>
        [key,Object.hasOwn(vehicleFields,key) ? vehicleFields[key] : unit?.(field) ?? null]));
      return {schema:1,market,units,fields:Object.fromEntries(requested),variants};
    }
    return {coverage,snapshot,definitions};
  }

  // Expensive evidence extraction is opt-in. A refresh invalidates both
  // counts and the download, including when the selected market view changes.
  function evidencePanel(doc, catalogue, {labels, caption, fileName}) {
    const panel=doc.getElementById('catalogueEvidence');
    if (!panel || !panel.replaceChildren) return () => {};
    const summary=doc.createElement('summary');
    const scroll=nodeWithClass(doc,'div','evidence-scroll');
    const button=doc.createElement('button');
    button.type='button';
    button.className='text-button';
    const controls=nodeWithClass(doc,'div','evidence-options');
    const search=doc.createElement('input'), pick=doc.createElement('select');
    search.type='search';
    controls.append(search,pick);
    panel.replaceChildren(summary,controls,scroll,button);
    let rows=null, lastLabels=null, choices=null;
    function options() {
      const term=search.value.trim().toLowerCase();
      const wanted=pick.value;
      const option=(value,title)=>{
        const node=doc.createElement('option');
        node.value=value;
        node.textContent=title;
        return node;
      };
      const entries=term ? [] : [option('',lastLabels.group)];
      for (const [key,title] of choices) {
        if (term && !title.toLowerCase().includes(term) && !key.toLowerCase().includes(term)) continue;
        entries.push(option(key,title));
      }
      button.disabled=pick.disabled=!entries.length;
      if (!entries.length) entries.push(option('',lastLabels.none));
      pick.replaceChildren(...entries);
      pick.value=entries.some(entry=>entry.value===wanted) ? wanted : entries[0].value;
    }
    function draw() {
      if (!panel.open || !rows) return;
      if (!choices) {
        choices=new Map(Array.from(catalogue.definitions(),([key,field])=>[key,caption(key,field)]));
        controls.hidden=!lastLabels.group;
        if (!controls.hidden) {
          search.placeholder=lastLabels.search;
          search.setAttribute('aria-label',lastLabels.search);
          pick.setAttribute('aria-label',lastLabels.select);
          options();
        }
      }
      if (pick.disabled) { scroll.replaceChildren(); return; }
      const table=doc.createElement('table');
      const rowOf=(values,heading)=>{
        const tr=doc.createElement('tr');
        for (const value of values) {
          const c=doc.createElement(heading?'th':'td');
          c.textContent=String(value);
          tr.appendChild(c);
        }
        table.appendChild(tr);
      };
      rowOf(lastLabels.headings,true);
      for (const stat of catalogue.coverage(rows,pick.value)) {
        rowOf([choices.get(stat.field),stat.observed,stat.missing,stat.counts.conflict||0,
          stat.counts.pending||0,stat.total ? (100*stat.observed/stat.total).toFixed(1)+'%' : '—']);
      }
      scroll.replaceChildren(table);
    }
    panel.addEventListener('toggle',draw);
    search.addEventListener('input',()=>{
      if (!choices || !rows) return;
      options();
      draw();
    });
    pick.addEventListener('change',draw);
    button.addEventListener('click',()=>{
      if (rows && !pick.disabled) download(doc,fileName,'application/json',JSON.stringify(catalogue.snapshot(rows,pick.value)));
    });
    return items=>{
      panel.hidden=items==null;
      choices=null;
      rows=items;
      if (!rows) { scroll.replaceChildren(); return; }
      lastLabels=labels();
      summary.textContent=lastLabels.title;
      button.textContent=lastLabels.download;
      draw();
    };
  }

  // classify(row, field) returns {observed, flags} or an empty result for a
  // gap. Each flag in the list counts once per row, even for reference-only
  // evidence. Local applicability determines each field's denominator.
  function fieldCoverage(rows, fields, { classify, applicable = () => true }) {
    const stats = Array.from(fields, field => ({
      field, total: 0, observed: 0, counts: Object.create(null),
    }));
    for (const row of rows) {
      for (const stat of stats) {
        if (!applicable(row, stat.field)) continue;
        stat.total++;
        const cell = classify(row, stat.field);
        if (cell?.observed) stat.observed++;
        if (cell?.flags) {
          for (const flag of new Set(cell.flags)) {
            stat.counts[flag] = (stat.counts[flag] ?? 0) + 1;
          }
        }
      }
    }
    for (const stat of stats) {
      stat.missing = stat.total - stat.observed;
      stat.missingRate = stat.total ? stat.missing / stat.total : null;
    }
    return stats;
  }

  // Call once per independently ranked group. Keep its leading entries and
  // advance the remaining slots by a full window, wrapping within the tail.
  function rankedWindow(ranked, { limit, fixed = 0, cycle = 0 }) {
    if (![limit, fixed, cycle].every(n => Number.isSafeInteger(n) && n >= 0) || fixed > limit) {
      throw new RangeError('Invalid ranked window');
    }
    if (ranked.length <= limit || fixed === limit) return ranked.slice(0, limit);
    const result = ranked.slice(0, fixed);
    const tail = ranked.length - fixed;
    const width = limit - fixed;
    const start = Number(BigInt(cycle) * BigInt(width) % BigInt(tail));
    for (let i = 0; i < width; i++) result.push(ranked[fixed + (start + i) % tail]);
    return result;
  }

  // Build a sortRows comparator. Adapters apply direction and priority only
  // to present values. Two missing values tie so the next level can decide.
  function compareByValue(valueOf, compare, isPresent = value => value != null) {
    return (left, right, level) => {
      const a = valueOf(left, level);
      const b = valueOf(right, level);
      const hasA = Boolean(isPresent(a, level));
      const hasB = Boolean(isPresent(b, level));
      if (!hasA || !hasB) return Number(hasB) - Number(hasA);
      return compare(a, b, level);
    };
  }

  // identityOf returns {key, name}. Keep members in input order. Among all
  // values yielded by valuesOf(row), the first row with the best value under
  // compare represents the group. Unranked groups use their first row and
  // sort last. With no valuesOf, breakTies can order groups by name alone.
  function groupRows(rows, identityOf, {
    valuesOf, compare = (a, b) => a - b, isPresent = Number.isFinite, breakTies,
  } = {}) {
    const groups = new Map();
    for (const row of rows) {
      const {key, name} = identityOf(row);
      let group = groups.get(key);
      if (!group) {
        group = {key, name, rows: [], representative: row, rank: null, order: groups.size};
        groups.set(key, group);
      }
      group.rows.push(row);
      if (!valuesOf) continue;
      for (const value of valuesOf(row) ?? []) {
        if (value == null || !isPresent(value)) continue;
        if (group.rank === null || compare(value, group.rank) < 0) {
          group.rank = value;
          group.representative = row;
        }
      }
    }
    const list = Array.from(groups.values());
    if (!valuesOf && !breakTies) return list;
    const compareRank = compareByValue(group => group.rank, compare);
    return list.sort((a, b) => compareRank(a, b) || breakTies?.(a, b) || 0);
  }

  function sortRows(rows, levels, sourceCount, compare, sourceField) {
    const bySource = levels.find(level => level.field === sourceField);
    const counts = new Map();
    if (bySource || !levels.length) {
      for (const row of rows) counts.set(row, sourceCount(row));
    }
    return rows.slice().sort((left, right) => {
      if (bySource || !levels.length) {
        const delta = counts.get(left) - counts.get(right);
        if (delta) return bySource?.dir === 'asc' ? delta : -delta;
      }
      for (const level of levels) {
        if (level.field === sourceField) continue;
        const order = compare(left, right, level);
        if (order) return order;
      }
      return 0;
    });
  }

  const groupEnds = { '(': ')）', '（': ')）', '[': ']］', '［': ']］', '【': '】' };

  // Adapters can add boundaries using offsets in the decoded text. Never
  // delegate characters inside a group, even when separators are nested.
  function splitEnumList(report, extraBoundary) {
    const text = report.replace(/／/g, '/').replace(/＋/g, '+')
      .replace(/＆|&amp;/gi, '&').replace(/&nbsp;/gi, ' ');
    const parts = [];
    const closers = [];
    let start = 0;
    for (let index = 0; index < text.length; index++) {
      const ch = text[index];
      if (groupEnds[ch]) {
        closers.push(groupEnds[ch]);
        continue;
      }
      if (')）]］】'.includes(ch)) {
        if (closers.at(-1)?.includes(ch)) closers.pop();
        continue;
      }
      if (closers.length) continue;
      const boundary = /[、，;；\n]/.test(ch)
        || (ch === ',' && !(/\d/.test(text[index - 1]) && /\d/.test(text[index + 1])))
        || (ch === '/' && (/\s/.test(text[index - 1]) || /\s/.test(text[index + 1])))
        || (extraBoundary && extraBoundary(ch, text, start, index));
      if (boundary) {
        parts.push(text.slice(start, index).trim());
        start = index + 1;
      }
    }
    parts.push(text.slice(start).trim());
    return parts.filter(Boolean);
  }

  function enumMembers(reports, split, normalize) {
    const terms = new Set();
    for (const report of reports) {
      for (const part of split(report)) {
        const facets = normalize(part, report);
        for (const facet of Array.isArray(facets) ? facets : [facets]) {
          if (typeof facet === 'string' && facet.trim()) terms.add(facet);
        }
      }
    }
    return Array.from(terms);
  }

  // classify(part, report) supplies {name, key?, grade?}. Skip null parts.
  // A denial or invalid grade vetoes the projection. Preserve the first
  // spelling and keep ungraded evidence separate from explicit assignments.
  function gradedMembers(reports, { split = report => [report], classify, compare }) {
    const groups = new Map();
    for (const report of reports) {
      for (const part of split(report)) {
        const term = classify(part, report);
        if (term == null) continue;
        const { name, key = name, grade = null } = term;
        if (typeof name !== 'string' || !name.trim() || !validReadingKey(key) ||
            (grade !== null && grade !== 'standard' && grade !== 'optional')) return null;
        if (!groups.has(key)) groups.set(key, {key, name, evidence: new Map()});
        const {evidence} = groups.get(key);
        if (!evidence.has(grade)) evidence.set(grade, new Set());
        evidence.get(grade).add(report);
      }
    }
    if (!groups.size) return null;
    const members = [];
    let conflict = false;
    for (const grade of ['standard', 'optional', null]) {
      for (const group of groups.values()) {
        const {evidence} = group;
        if (!evidence.has(grade) || (grade === null && evidence.size > 1)) continue;
        const disputed = evidence.has('standard') && evidence.has('optional');
        if (disputed) conflict = true;
        members.push({...group, grade, disputed});
      }
    }
    if (compare) members.sort(compare);
    return {members, conflict};
  }

  // Pass normalized members directly or supply the same hooks as enumMembers.
  // Sort a fresh array for evidence comparison and encode member boundaries.
  function enumSetKey(reports, split = report => [report], normalize = part => part) {
    return JSON.stringify(enumMembers(reports, split, normalize).sort());
  }

  function matchesEnum(choices, members, previousReports = []) {
    // A saved compound selection keeps its original exact-match semantics.
    const matches = term => choices.includes(term);
    return members.some(matches) || previousReports.some(matches);
  }

  // For conditions where one unselected report vetoes the entire choice.
  function matchesAllChoices(choices, values) {
    return values.length > 0 && values.every(value => choices.includes(value));
  }

  // Keep one instance per choice group. A temporary restriction hides picks
  // until the next edit. Restoring a snapshot always discards hidden picks.
  function choiceControls(values, { allowed = () => true, title } = {}) {
    const known = new Set(values);
    let restricted = false;
    let picks = new Set();
    const enabled = value => known.has(value) && (!restricted || Boolean(allowed(value)));
    const selected = () => Array.from(picks).filter(enabled);

    function reset(saved = [], active = false, normalize = value => value) {
      restricted = Boolean(active);
      picks = new Set(Array.isArray(saved) ? saved.map(value => normalize(value)).filter(enabled) : []);
      return selected();
    }
    function restrict(active) {
      restricted = Boolean(active);
      return selected();
    }
    function change(value, checked) {
      if (enabled(value) && Boolean(checked) !== picks.has(value)) {
        if (restricted) picks = new Set(selected());
        if (checked) picks.add(value);
        else picks.delete(value);
      }
      return selected();
    }
    function sync(input, label, value) {
      input.type = 'checkbox';
      input.disabled = !enabled(value);
      input.checked = !input.disabled && picks.has(value);
      if (title && label) label.title = title(value, input.disabled) ?? '';
    }
    return { reset, restrict, change, selected, enabled, sync };
  }

  // Shared plug-in exclusion and energy choice policy across markets.
  // Mild hybrids (48V / MHEV) fold into the hybrid choice via aliases/fold;
  // no catch-all "other" option is offered. When plug-in exclusion is active,
  // non-plug choices are disabled and hidden from active selections until edited.
  function energyControls({
    values = ['bev', 'erev', 'phev', 'hev', 'ice'],
    plugIn = ['bev', 'erev', 'phev'],
    aliases = {},
    legacy = {},
    fold,
    title,
  } = {}) {
    if (!Array.isArray(values) || !values.length ||
        values.some(v => typeof v !== 'string' || !v.trim())) {
      throw new TypeError('Expected a non-empty list of energy choices');
    }
    const ordered = Object.freeze([...values]);
    const known = new Set(ordered);
    if (known.size !== ordered.length) throw new TypeError('Duplicate energy choice');
    if (!Array.isArray(plugIn) || !plugIn.length ||
        plugIn.some(v => typeof v !== 'string' || !known.has(v))) {
      throw new TypeError('Plug-in choices must be a non-empty subset of energy choices');
    }
    const plugList = Object.freeze(Array.from(new Set(plugIn)));
    const plugSet = new Set(plugList);
    for (const [name, map] of [['aliases', aliases], ['legacy', legacy]]) {
      if (!map || typeof map !== 'object' || Array.isArray(map)) {
        throw new TypeError(`Expected an object map for ${name}`);
      }
      for (const target of Object.values(map)) {
        if (typeof target !== 'string' || !known.has(target)) {
          throw new TypeError(`Unknown ${name} target energy choice`);
        }
      }
    }
    if (fold !== undefined && typeof fold !== 'function') {
      throw new TypeError('Expected fold to be a function');
    }
    function normalizeObservation(raw) {
      const folded = fold ? fold(raw) : raw;
      return typeof folded === 'string' && Object.hasOwn(aliases, folded)
        ? aliases[folded] : folded;
    }
    function normalizeSaved(raw) {
      const base = normalizeObservation(raw);
      return typeof base === 'string' && Object.hasOwn(legacy, base)
        ? legacy[base] : base;
    }
    const controls = choiceControls(ordered, {
      allowed: value => plugSet.has(value),
      title,
    });
    let activeRestriction = false;
    function isPlugIn(raw) {
      return plugSet.has(normalizeObservation(raw));
    }
    function matchesPlugIn(readings) {
      return Array.isArray(readings) && readings.length > 0 && readings.every(isPlugIn);
    }
    function matchesChoices(choices, readings) {
      if (!Array.isArray(choices) || !Array.isArray(readings)) return false;
      return matchesAllChoices(choices, readings.map(normalizeObservation));
    }
    function reset(saved = [], excludeNonPlug = false, normalize) {
      activeRestriction = Boolean(excludeNonPlug);
      return controls.reset(saved, activeRestriction, value => {
        const mapped = normalizeSaved(value);
        return normalize ? normalize(mapped) : mapped;
      });
    }
    function restrict(excludeNonPlug) {
      activeRestriction = Boolean(excludeNonPlug);
      return controls.restrict(activeRestriction);
    }
    function change(value, checked) {
      return controls.change(normalizeObservation(value), checked);
    }
    function enabled(value) {
      return controls.enabled(normalizeObservation(value));
    }
    function sync(input, label, value) {
      controls.sync(input, label, normalizeObservation(value));
    }
    function syncAll(entries) {
      for (const [input, label, value] of entries) sync(input, label, value);
    }
    return {
      values: ordered,
      plugIn: plugList,
      fold: normalizeObservation,
      isPlugIn,
      matchesPlugIn,
      matchesChoices,
      reset,
      restrict,
      change,
      selected: controls.selected,
      enabled,
      restricted: () => activeRestriction,
      sync,
      syncAll,
    };
  }

  // Extra pins are already local field IDs. Shared roles map through localKey.
  // exclude_non_plug is shared across markets; legacy adapters whose localKey
  // omits it (returning undefined) stay compatible until upgraded, and legacy
  // callers still passing it in extraPinned are accepted without duplication.
  function filterLayout(brandExclusion, localKey = id => id, { extraPinned = [] } = {}) {
    if (!Array.isArray(extraPinned)) throw new TypeError('Expected a list of pinned filters');
    const order = ['remote_start', brandExclusion, 'bluetooth_key', 'auto_headlight',
      'tire_pressure_display', 'bev_heat_pump', 'rain_sensor_wiper'].map(localKey);
    const nonPlug = localKey('exclude_non_plug');
    if (nonPlug !== undefined) order.push(nonPlug);
    const extraSeen = new Set();
    for (const id of extraPinned) {
      if (typeof id !== 'string' || !id.trim() || extraSeen.has(id)) {
        throw new TypeError('Missing or duplicate core filter');
      }
      extraSeen.add(id);
      if (nonPlug !== undefined && id === nonPlug) continue;
      order.push(id);
    }
    const pinned = new Set(order);
    if (pinned.size !== order.length || order.some(id => typeof id !== 'string' || !id.trim())) {
      throw new TypeError('Missing or duplicate core filter');
    }
    function resetCommon(current, defaults = {}, keep = () => true) {
      // An unchecked core option stays unchecked, even if enabled by default.
      return Object.fromEntries([
        ...Object.entries(defaults).filter(([key]) => !pinned.has(key)),
        ...Object.entries(current).filter(([key, rule]) => pinned.has(key) && keep(rule, key))
      ]);
    }
    function commonGroups(categories, ids) {
      const available = new Set(ids);
      const used = new Set();
      return categories.map(group => ({...group, sections: (group.sections || []).map(section => ({
        ...section, conditionIds: (section.conditionIds || []).filter(id => {
          if (!available.has(id) || pinned.has(id) || used.has(id)) return false;
          used.add(id);
          return true;
        })
      })).filter(s => s.conditionIds.length)})).filter(group => group.sections.length);
    }
    return { order: Object.freeze(order), isCore: id => pinned.has(id), resetCommon, commonGroups };
  }

  // Section controls remain owned by the caller, including range units,
  // localized labels, option policies and existing input listeners.
  function renderFilterGroups(doc, target, categories, {
    makeItem, mobile = false, active = '', count = () => 0,
    caption = (el, group) => { el.textContent = group.label; },
    railLabel = '', paneLabel = '', onTab
  }) {
    const add = (parent, tag, css) => {
      const node = doc.createElement(tag);
      node.className = css;
      parent.appendChild(node);
      return node;
    };
    target.textContent = '';
    if (!categories.length) return '';
    if (!categories.some(group => group.id === active)) active = categories[0].id;
    let rail, pane = target;
    if (mobile) {
      const layout = add(target, 'div', 'mobile-filter-layout');
      rail = add(layout, 'nav', 'major-category-rail');
      rail.setAttribute('role', 'tablist');
      rail.setAttribute('aria-orientation', 'vertical');
      rail.setAttribute('aria-label', railLabel);
      pane = add(layout, 'div', 'minor-content-pane');
      pane.setAttribute('aria-label', paneLabel);
    }
    for (const group of categories) {
      const panel = add(pane, 'section', mobile ? 'mobile-category-panel' : 'condition-major-group');
      if (mobile) {
        const selected = active === group.id;
        const tab = add(rail, 'button', 'major-category-button' + (selected ? ' active' : ''));
        tab.type = 'button';
        tab.id = 'mobile-category-tab-' + group.id;
        tab.dataset.categoryId = panel.dataset.categoryId = group.id;
        panel.id = 'mobile-category-pane-' + group.id;
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-controls', panel.id);
        tab.setAttribute('aria-selected', String(selected));
        panel.setAttribute('tabindex', '-1');
        panel.setAttribute('role', 'tabpanel');
        panel.setAttribute('aria-labelledby', tab.id);
        panel.hidden = !selected;
        caption(add(tab, 'span', 'major-category-label'), group);
        const badge = add(tab, 'span', 'major-category-badge');
        const n = count(group);
        badge.textContent = String(n);
        badge.hidden = !n;
        badge.keys = group.sections.flatMap(section => section.conditionIds);
        if (onTab) tab.addEventListener('click', () => onTab(group.id, panel));
      }
      caption(add(panel, 'h3', mobile ? 'mobile-category-title' : ''), group);
      for (const section of group.sections) {
        const box = add(panel, mobile ? 'section' : 'div', mobile ? 'mobile-minor-section' : 'condition-minor-group');
        const heading = add(box, 'h4', mobile ? 'mobile-minor-title' : '');
        caption(heading, section);
        if (mobile) {
          heading.id = 'mobile-minor-title-' + group.id + '-' + section.id;
          box.setAttribute('aria-labelledby', heading.id);
        }
        const list = mobile ? add(box, 'div', 'mobile-option-grid') : box;
        for (const id of section.conditionIds) {
          const item = makeItem(id);
          if (item) list.appendChild(item);
        }
      }
    }
    return active;
  }

  // One opt-in, offline visual layer. Base styles and market-only panels
  // still work if the host is a static renderer without a browser head.
  // Runtime template. Only static, trusted elements are created here. A
  // site keeps the localized copy and mounts optional panels around slots.
  function catalogueShell(doc, {label, search, modeLabel, reset, cards, empty, layout={}}) {
    function element(tag,id,cls) {
      const node=doc.createElement(tag);
      if (id) node.id=id;
      if (cls) node.className=cls;
      return node;
    }
    function button(id,cls='text-button') {
      const node=element('button',id,cls);
      node.type='button';
      label(node,id);
      return node;
    }
    function install(id,build) {
      const slot=doc.querySelector?.('template#'+id);
      if (slot) slot.replaceWith(...build(slot.content));
    }
    function caption(tag,key,id,cls) {
      const node=element(tag,id,cls);
      label(node,key);
      return node;
    }
    // Market fragments are authored in the host HTML. Only move DOM nodes,
    // never interpret a label or an observation as markup.
    function project(target,slots,name) {
      const fragment=slots.querySelector('template[data-part="'+name+'"]');
      if (fragment) target.appendChild(fragment.content);
    }
    install('catalogueConditions',slots=>['core','common'].map(kind=>{
      const main=kind==='core';
      const section=element('section',kind+'ConditionSection');
      const heading=element('div',null,'center-section-header');
      const title=caption('h3',kind+'Heading',kind+'Heading');
      const note=element('small',kind+'Note');
      if (layout.note) note.textContent=layout.note;
      heading.append(title,note);
      const actions=element('div',null,'center-section-actions');
      if (main) project(actions,slots,'coreActions');
      else {
        const clear=button('clearCoreFilters'), restore=button('restoreCoreDefaults');
        if (layout.clearHint) clear.title=layout.clearHint;
        if (layout.restoreHint) restore.title=layout.restoreHint;
        actions.append(clear,restore);
      }
      if (actions.childElementCount) heading.appendChild(actions);
      section.append(heading,element('div',main?'coreConditionList':'centerConditionList','center-condition-list'));
      return section;
    }));
    install('catalogueSelected',()=>{
      const bar=element('div',null,'selected-tags-bar');
      const tags=element('div','selectedTags','selected-tags');
      if (layout.active) tags.setAttribute('aria-label',layout.active);
      const refresh=button('applyFilterRefresh','text-button apply-refresh-btn');
      if (layout.refreshHint) refresh.title=layout.refreshHint;
      bar.append(tags,refresh);
      return [bar];
    });
    install('cataloguePaging',slots=>{
      const panel=element('div',null,'quick-filters');
      const view=element('label'), size=element('label');
      const display=element('select','tableDisplayMode');
      project(display,slots,'displayOptions');
      view.append(caption('span','displayLabel','displayLabel'),display);
      const input=element('input','pageSize');
      input.type='number';
      input.min='1';
      input.step='1';
      input.value='100';
      input.setAttribute('list','pageSizeOptions');
      const sizes=element('datalist','pageSizeOptions');
      for (const count of layout.pageSizes || [20,50,100,200,500]) {
        const option=element('option');
        option.value=String(count);
        sizes.appendChild(option);
      }
      size.append(caption('span','rowsPerPage'),input);
      const status=element('span','tableRenderStatus');
      status.setAttribute('role','status');
      status.setAttribute('aria-live','polite');
      panel.append(view,size,sizes,button('applyPageSize'),status);
      project(panel,slots,'quickActions');
      return [panel];
    });
    install('catalogueSidebar',slots=>{
      function section(key,id,bodyId,toggleId,buttons=[]) {
        const region=element('section',id), heading=element('div',null,'panel-title-row');
        const toggle=element('button',toggleId,'link-button panel-toggle');
        toggle.type='button';
        toggle.setAttribute('aria-controls',bodyId);
        toggle.setAttribute('aria-expanded','true');
        if (layout.collapse) toggle.textContent=layout.collapse;
        heading.appendChild(caption('h2',key));
        if (buttons.length) {
          const controls=element('div');
          controls.append(...buttons,toggle);
          heading.appendChild(controls);
        } else heading.appendChild(toggle);
        const body=element('div',bodyId);
        region.append(heading,body);
        return {region,body};
      }
      const fields=section('fieldHeading','fieldFilterSection','fieldFilterBody','toggleFieldFilterPanel');
      const editor=element('div',null,'field-filter');
      const operator=element('select','fieldOperator');
      if (layout.operator) operator.setAttribute('aria-label',layout.operator);
      project(operator,slots,'operators');
      editor.append(element('select','fieldSelect'),operator);
      project(editor,slots,'fieldInputs');
      const apply=element('div',null,'field-actions');
      const clear=button('clearFieldFilters','link-button');
      clear.hidden=!!layout.hideClear;
      apply.append(button('applyFieldFilter',''),button('applyObservedFieldFilter',''),clear);
      editor.appendChild(apply);
      project(fields.body,slots,'beforeFields');
      fields.body.append(editor,element('div','activeFilters','active-filters'));
      const history=section('historyHeading','historySection','historyBody','toggleHistoryPanel');
      const sync=element('label',null,'history-sync');
      const code=element('input','historySyncId');
      code.type='text';
      code.autocomplete='off';
      sync.append(caption('span','historyCode'),code);
      project(history.body,slots,'beforeCode');
      history.body.appendChild(sync);
      project(history.body,slots,'afterCode');
      const actions=element('div',null,'history-actions');
      actions.append(button('copySyncId','link-button'),button('loadHistory','link-button'));
      project(actions,slots,'historyActions');
      const status=element('p','historyStatus','history-status');
      status.setAttribute('role','status');
      if (layout.waiting) status.textContent=layout.waiting;
      history.body.append(actions,status);
      project(history.body,slots,'historyFiles');
      history.body.appendChild(element('div','historyList','history-list'));
      const columns=section('columnsHeading',null,'columnPanelBody','toggleColumnPanel',
        [button('showCoreColumns','link-button'),button('showAllColumns','link-button')]);
      const find=element('label',null,'column-search');
      const field=element('input','columnSearch');
      field.type='search';
      if (layout.columnHint) field.placeholder=layout.columnHint;
      find.append(caption('span','findColumn'),field);
      columns.body.append(find,element('div','columnList','column-list'));
      const files=element('section'), list=element('div','downloadList','download-list');
      project(list,slots,'waitingFiles');
      files.append(caption('h2','downloadsHeading'),list);
      return [fields.region,history.region,columns.region,files];
    });
    install('catalogueTools',()=>{
      const modes=element('div','modes','segmented');
      modes.setAttribute('role','group');
      modes.setAttribute('aria-label',modeLabel);
      modes.append(button('centerMode','segment active'),button('tableMode','segment'));
      const find=element('label',null,'search-control');
      const text=element('span'), input=element('input','globalSearch');
      label(text,'search');
      input.type='search';
      input.autocomplete='off';
      input.placeholder=search;
      find.append(text,input);
      const restore=element('button','resetFilters','icon-button');
      restore.type='button';
      restore.title=reset;
      restore.setAttribute('aria-label',reset);
      restore.textContent='↺';
      const toggle=button('toggleSidePanel','text-button side-panel-toggle');
      toggle.setAttribute('aria-expanded','true');
      toggle.setAttribute('aria-controls','sidePanel');
      return [modes,find,restore,toggle,button('saveHistory'),button('exportCsv'),button('exportJson')];
    });
    install('catalogueCards',()=>{
      const list=element('div','cardList','card-list');
      list.tabIndex=-1;
      list.setAttribute('aria-label',cards);
      const actions=element('div','centerActions','center-actions');
      actions.append(button('loadMoreCards'));
      return [list,actions];
    });
    install('catalogueTable',()=>{
      const sort=element('div','customSortPanel','custom-sort-panel');
      const title=element('h2'), hint=element('p');
      label(title,'sortTitle');
      label(hint,'sortHint');
      const actions=element('div',null,'custom-sort-actions');
      actions.append(button('addSortLevel'),button('clearSortLevels'));
      sort.append(title,hint,element('div','customSortLevels'),actions);
      const wrap=element('div','tableWrap','table-wrap');
      const table=element('table','carTable');
      table.append(element('thead','tableHead'),element('tbody','tableBody'));
      const placeholder=element('div','emptyState','empty-state');
      placeholder.hidden=true;
      empty?.(placeholder);
      wrap.append(table,placeholder);
      return [sort,wrap];
    });
  }

  // Both offline apps use one control path. State is read at dispatch time:
  // switching datasets or restoring history may replace the current object.
  function catalogueElements(doc,extra=[],pagerId='tablePager') {
    const ids=[
      'dataMeta','globalSearch','resetFilters','clearCoreFilters','restoreCoreDefaults',
      'saveHistory','exportCsv','exportJson','pageSize','tableDisplayMode','applyPageSize',
      'tableRenderStatus','tableWrap','carTable','tableHead','tableBody','emptyState',
      'prevPage','nextPage','pageInfo','pageJump','goPage','fieldSelect','fieldOperator',
      'applyFieldFilter','applyObservedFieldFilter','clearFieldFilters','activeFilters',
      'showCoreColumns','showAllColumns','toggleColumnPanel','columnPanelBody','columnSearch',
      'columnList','sidePanel','toggleSidePanel','historySyncId','copySyncId','loadHistory',
      'historyStatus','historyList','toggleFieldFilterPanel','fieldFilterBody','toggleHistoryPanel',
      'historyBody','cardToolbar','centerActions','mobileFilterActions','saleScopeOnSale',
      'saleScopeAll','saleScopeSection','downloadList','centerMode','tableMode','filterCenter',
      'tableRegion','workspace','centerHero','coreConditionList','centerConditionList',
      'selectedTags','applyFilterRefresh','cardList','centerVisibleCount','mobileRestoreDefaults',
      'mobileViewResults','loadMoreCards','cardSortSelect','customSortLevels','addSortLevel',
      'clearSortLevels',...extra,
    ];
    const els=Object.fromEntries(ids.map(id=>[id,doc.getElementById(id)]));
    els.tablePager=doc.getElementById(pagerId);
    return els;
  }

  function bindCatalogue(doc, actions) {
    const byId=id=>doc.getElementById(id);
    const click=(id,action)=>byId(id)?.addEventListener('click',action);
    for (const mode of ['center','table']) click(mode+'Mode',()=>actions.mode(mode));
    for (const [id,scope] of [['saleScopeOnSale','onSale'],['saleScopeAll','all']]) {
      click(id,()=>actions.scope(scope));
    }
    bindSearch(byId('globalSearch'),actions.search);
    for (const id of ['resetFilters','mobileRestoreDefaults']) click(id,actions.reset);
    click('saveHistory',actions.save);
    if (actions.clearAll) click('clearAllFilters',actions.clearAll);
    click('clearCoreFilters',actions.clearCommon);
    click('restoreCoreDefaults',actions.resetCommon);
    click('applyFilterRefresh',actions.refresh);
    click('loadMoreCards',actions.more);
    click('exportCsv',actions.csv);
    click('exportJson',actions.json);
    byId('cardSortSelect')?.addEventListener('change',event=>actions.order(event.target.value));
  }

  // The query runs once per render. Cards, counts, table and export state
  // see the same set of variants even during inline filter edits.
  function catalogueApp(adapter) {
    function render(edit) {
      adapter.prepare?.();
      const {exact,review=[],gaps=[]}=adapter.query();
      adapter.receive?.(exact,review,gaps);
      const groups=adapter.group(exact);
      const {columns,keepHeader=false}=adapter.columns(exact,edit);
      adapter.overview(exact,groups,columns);
      const table=adapter.tableMode();
      if (!table || adapter.bothViews) adapter.cards(groups);
      if (table || adapter.bothViews) adapter.table(exact,columns,keepHeader);
      adapter.finish?.();
    }
    function redraw() {
      adapter.configure?.();
      adapter.layout();
      adapter.filters();
      adapter.history();
      adapter.columnsPanel();
      adapter.sort();
      render(false);
      adapter.afterRedraw?.();
    }
    return {render,redraw};
  }

  function mountCatalogue(doc) {
    const shell = doc.querySelector?.('.app-shell');
    if (!shell || !doc.head || shell.dataset.catalogueLayout) return;
    const sheet = doc.createElement('style');
    sheet.id = 'catalogue-layout';
    sheet.textContent = `
[data-catalogue-layout] {
  --accent:#087f8c; --accent-strong:#045f69; --accent-soft:#e5f5f7;
  --surface:#fff; --surface-soft:#f1f5f7; --border:#dbe3e8; --radius:8px;
  --text:#172026; --muted:#65727c; --catalogue-gap:8px;
}
[data-catalogue-layout] .topbar { align-items:center; gap:12px; border-bottom:1px solid var(--border); }
[data-catalogue-layout] .toolbar { align-items:center; gap:6px; }
[data-catalogue-layout] .toolbar button { border-radius:6px; }
[data-catalogue-layout] .summary-strip { grid-column:1/-1; border-radius:var(--radius); }
[data-catalogue-layout] .summary-label { font-weight:600; }
[data-catalogue-layout] .workspace > .scope-note:not([hidden]) { display:block; grid-column:1/-1; margin:0; }
[data-catalogue-layout] .center-choice-options label:has(input:disabled) {
  color:var(--muted); opacity:0.65; cursor:not-allowed;
}
[data-catalogue-layout] .center-choice-options input:disabled { cursor:not-allowed; }
[data-catalogue-layout] .center-filters { display:grid; grid-template-columns:minmax(0,1fr); gap:6px; }
[data-catalogue-layout] .center-filters > section,
[data-catalogue-layout] .center-hero, [data-catalogue-layout] .series-card,
[data-catalogue-layout] .custom-sort-panel, [data-catalogue-layout] .side-panel > section {
  min-width:0; background:var(--surface); border:1px solid var(--border); border-radius:var(--radius);
}
[data-catalogue-layout] .center-section-header,
[data-catalogue-layout] .center-section-actions {
  display:flex; flex-wrap:wrap; gap:var(--catalogue-gap); align-items:center;
}
[data-catalogue-layout] .center-section-header { justify-content:flex-start; margin-bottom:8px; }
[data-catalogue-layout] .center-section-header h3 { font-size:14px; margin:0; }
[data-catalogue-layout] .center-section-header > small { color:var(--muted); font-size:12px; }
[data-catalogue-layout] .center-section-actions { margin-left:auto; }
[data-catalogue-layout] #coreConditionList { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
[data-catalogue-layout] #coreConditionList .center-condition-item { display:inline-flex; margin:0; }
[data-catalogue-layout] #coreConditionList .center-condition-item > :is(label,button) {
  display:inline-flex; align-items:center; gap:6px; padding:5px 10px; min-height:32px;
  font-size:13px; font-weight:600; border:1px solid var(--border); border-radius:8px;
  color:var(--text); background:var(--surface); cursor:pointer;
}
[data-catalogue-layout] #coreConditionList label:has(input:checked),
[data-catalogue-layout] #coreConditionList button[aria-pressed="true"] {
  background:var(--accent-soft); border-color:var(--accent); color:var(--accent-strong);
}
[data-catalogue-layout] .selected-tags-bar { display:flex; gap:8px; align-items:flex-start; justify-content:space-between; }
[data-catalogue-layout] .selected-tags { min-width:0; flex-wrap:wrap; }
[data-catalogue-layout] .card-toolbar { gap:8px; align-items:center; }
[data-catalogue-layout] .card-list { gap:var(--catalogue-gap); }
[data-catalogue-layout] .series-card-toggle h3 { font-size:16px; margin:0 0 3px; }
[data-catalogue-layout] .table-filter-range { display:flex; gap:4px; }
[data-catalogue-layout] .table-filter-range > input { min-width:0; flex:1; }
[data-catalogue-layout] #tableBody td.cell-selected { background:#d6f3ef; box-shadow:inset 0 0 0 1px #36998d; }
[data-catalogue-layout] .pager { gap:6px; flex-wrap:wrap; }
[data-catalogue-layout] .side-panel h2 { font-size:14px; }
@media (min-width:721px) {
  [data-catalogue-layout] .center-filters > section { padding:7px 10px; margin-bottom:0; }
  [data-catalogue-layout] .center-section-header { margin-bottom:5px; gap:6px; }
  [data-catalogue-layout] #centerConditionList { display:block; column-width:290px; column-gap:10px; font-size:12px; }
  [data-catalogue-layout] #centerConditionList > .condition-major-group {
    display:inline-block; vertical-align:top; break-inside:avoid-column; width:100%;
    margin:0 0 4px; padding:0 0 4px; border:0; border-bottom:1px solid var(--border);
    border-radius:0; background:transparent; box-shadow:none;
  }
  [data-catalogue-layout] #centerConditionList > .condition-major-group:last-child { margin-bottom:0; padding-bottom:0; border-bottom:0; }
  [data-catalogue-layout] #centerConditionList > .condition-major-group > h3 { margin:0 0 3px; font-size:12px; line-height:1.3; }
  [data-catalogue-layout] #centerConditionList .condition-minor-group {
    display:inline-flex; flex-wrap:wrap; align-items:center; gap:3px 4px;
    min-width:0; max-width:100%; padding:0; margin:0 8px 3px 0; border:0; vertical-align:top;
  }
  [data-catalogue-layout] #centerConditionList .condition-minor-group:last-child { margin-bottom:0; }
  [data-catalogue-layout] #centerConditionList .condition-minor-group > h4 {
    margin:0 2px 0 0; font-size:11px; font-weight:600; line-height:1.3; color:var(--muted); white-space:nowrap;
  }
  [data-catalogue-layout] #centerConditionList .center-condition-item {
    display:inline-flex; align-items:center; max-width:100%; flex-wrap:wrap; margin:0; gap:3px; font-size:12px;
  }
  [data-catalogue-layout] #centerConditionList .center-condition-item > span { font-size:11.5px; color:var(--muted); }
  [data-catalogue-layout] #centerConditionList .center-condition-item label {
    min-height:23px; padding:2px 5px; font-size:12px; line-height:1.25; gap:3px;
  }
  [data-catalogue-layout] #centerConditionList .center-choice-options { display:contents; }
  [data-catalogue-layout] #centerConditionList .center-range-inputs { gap:3px; }
  [data-catalogue-layout] #centerConditionList .center-range-inputs input {
    width:58px; min-height:23px; padding:2px 4px; font-size:12px;
  }
  [data-catalogue-layout] #centerConditionList :is(h3, h4, label) small[lang] {
    display:inline; margin:0 0 0 4px; font-size:11px;
  }
  [data-catalogue-layout] .center-hero { padding:10px 12px; margin:6px 0; }
}
@media (max-width:720px) {
  [data-catalogue-layout] #coreConditionList { padding:0 10px 10px; display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); }
  [data-catalogue-layout] #coreConditionList .center-condition-item > :is(label,button) {
    min-height:44px; width:100%; white-space:normal; text-align:left; padding:5px 7px; overflow-wrap:anywhere;
  }
  [data-catalogue-layout] .center-section-actions { margin-left:0; }
  [data-catalogue-layout] .center-section-actions button { min-height:44px; white-space:normal; }
  [data-catalogue-layout] .mobile-filter-layout { display:grid; grid-template-columns:minmax(82px,27%) minmax(0,1fr); }
  [data-catalogue-layout] .mobile-category-panel[hidden] { display:none; }
  [data-catalogue-layout] .major-category-button { min-height:44px; }
  [data-catalogue-layout] .minor-content-pane { min-width:0; }
  [data-catalogue-layout] .center-filters { order:2; }
  [data-catalogue-layout] .selected-tags-bar { order:3; }
  [data-catalogue-layout] .center-hero { order:4; }
  [data-catalogue-layout] .card-toolbar { order:5; }
  [data-catalogue-layout] .card-list { order:6; }
  [data-catalogue-layout] .center-actions { order:7; }
}
[data-catalogue-layout] input[type=number][data-range-side] { appearance:auto; font-variant-numeric:tabular-nums; }
[data-catalogue-layout] input[type=number][data-range-side]::-webkit-inner-spin-button { opacity:1; cursor:pointer; }
`;
    doc.head.appendChild(sheet);
    shell.dataset.catalogueLayout = 'shared';
  }

  return {
    delimitedCell, csvText, download, bindGrid, groupHeaders, measureHeader, renderRows,
    applyGridPlan, applyHeaderWidths, columnHeaders, renderGrid, verifyAsset, verifiedParts, verifiedRanges,
    textPixels, quantile, packLines, columnSamples, compactColumn, tablePlan, setCellWidth, fitScrollBoxes,
    filterPriority, enforceRequired, requiredFilterControls, mergeSaved,
    pageWindow, renderPager, bindPager, bindSearch, renderSidebar, renderView, bindPanel,
    columnTree, renderHistory, renderSortEditor, placePopup,
    filterLayout, clearCatalogueFilters, scopeInventory, choiceControls, energyControls, renderFilterGroups, mountCatalogue,
    catalogueShell, catalogueElements, bindCatalogue, catalogueApp, vehicleFields, evidenceCatalogue, evidencePanel,
    buildInventory, belowRangeLimit, choiceCounts, coverageProfile,
    activateFilterTab, bindFilterTabs, updateFilterBadges,
    representativeStep, rangeBoundText, normalizeRangeBounds, rangeControls,
    monthIndex, listingMonths, inListingWindow, gridBounds,
    groupEvidence, hasConflict, agreedReading, resolveAvailability, uniqueIndex,
    resolveEvidence, evidenceVerdict, reportsByField, dateInInterval, readingOutcome, countOutcomes,
    validSheet, sheetColumn, decodeSheets, bindColumns, specificationDetails,
    detailReadings, reviewIssues, issueBlock, variantDetails, seriesCard, variantRow,
    withinBounds, assessConditions, partitionMatches,
    subsetCounts, populatedFields, countReportedFields, fieldCoverage, sourceCoverage, rankedWindow,
    compareByValue, groupRows, sortRows,
    splitEnumList, enumMembers, gradedMembers, enumSetKey, matchesEnum, matchesAllChoices,
  };
})();
// END cars-data-core

  var HISTORY_PROVIDER = window.CARS_FILTER_HISTORY_PROVIDER || "worker";
  var HISTORY_API = window.CARS_FILTER_HISTORY_API || "/api/filter-history";
  var GITHUB_HISTORY = window.CARS_GITHUB_HISTORY || null;
  var DEFAULT_SYNC_ID = window.CARS_DEFAULT_FILTER_SYNC_ID || "";
  var DEFAULT_SORT_FIELD = "官方指导价";
  var STORAGE_SYNC_KEY = "cars_filter_sync_id";
  var STORAGE_HISTORY_KEY = "cars_filter_history_cache";
  var STORAGE_GITHUB_TOKEN_KEY = "cars_filter_github_token";

  var SAMPLE_ROWS = [
    {
      "数据来源": "示例",
      "品牌": "示例品牌",
      "车系": "示例车系",
      "车型名称": "等待 GitHub Pages 发布最新数据",
      "年款": "2026",
      "长*宽*高(mm)": "4890*1920*1685",
      "百公里加速(s)": "6.8",
      "纯电续航(km)": "200",
      "NOA城市领航": "支持",
      "远程启动": "支持",
      "远程控制": "车门控制|空调控制",
      "蓝牙/数字钥匙": "蓝牙钥匙",
      "座椅记忆": "驾驶位",
      "外后视镜记忆": "支持"
    }
  ];

  var DEFAULT_RANGE_FILTERS = {
    msrp: { min: "", max: "35" },
    zero_to_hundred: { min: "0", max: "7" },
    top_speed: { min: "180", max: "" },
    ev_range: { min: "200", max: "" },
    curb_weight: { min: "", max: "2200" },
    turning_radius: { min: "", max: "5.7" },
    drag_coefficient: { min: "", max: "0.25" }
  };
  var VALUE_COLUMN_PATTERN = /^(.+?)\s+-\s+(\S+.*)$/;
  var DEFAULT_FEATURE_FILTERS = {
    exclude_hima: true,
    exclude_non_plug: true,
    exclude_rear_torsion_beam: true,
    city_navigation: true,
    remote_start: true,
    remote_control: true,
    bluetooth_key: true,
    seat_memory: true,
    mirror_memory: true,
    rain_sensor_wiper: true,
    auto_headlight: true,
    sentry_mode: true,
    tire_pressure_display: true,
    bev_heat_pump: true
  };

  var fallbackConfig = {
    defaultDataset: "latest",
    hiddenByDefault: ["数据来源", "ABS防抱死", "制动防抱死", "刹车防抱死"],
    dropIfUniformPositive: ["ABS防抱死", "制动防抱死", "刹车防抱死"],
    defaultVisibleColumns: ["车型名称", "能源类型", "官方指导价", "上市时间", "百公里加速(s)", "纯电续航(km)", "最高车速(km/h)", "长(mm)", "高(mm)", "整备质量(kg)", "最小转弯半径(m)", "风阻系数(Cd)", "前悬挂形式", "后悬挂形式", "车门数(个)", "驱动方式", "辅助驾驶级别", "OTA升级", "驱动电机数"],
    conditions: [],
    centerConditionGroups: []
  };

  var state = {
    manifest: null,
    config: fallbackConfig,
    rows: [],
    publishedRawRows: null,
    columns: [],
    visibleColumns: new Set(),
    columnFilters: {},
    numericColumns: new Map(),
    rangeFilters: Object.assign({}, DEFAULT_RANGE_FILTERS),
    savedRangeFilters: {},
    featureFilters: Object.assign({}, DEFAULT_FEATURE_FILTERS),
    search: "",
    brand: "",
    series: "",
    sortField: DEFAULT_SORT_FIELD,
    sortDir: "asc",
    sortLevels: [],
    mode: "center",
    cardLimit: 24,
    cardSort: null,
    expandedSeries: new Set(),
    yicheSkuSlugs: {},
    seriesViewSignature: "",
    mobileCategoryId: "",
    page: 1,
    pageSize: 100,
    pageSizeDraft: null,
    tableDisplayMode: "paged",
    tableRenderEpoch: 0,
    lastResultSignature: "",
    columnSearch: "",
    composing: false,
    saleScope: "onSale",
    sidePanelCollapsed: { center: false, table: false },
    syncId: "",
    githubToken: "",
    histories: []
  };

  const catalogueLabels={
    coreHeading:"核心条件",commonHeading:"常见条件",clearCoreFilters:"清空常见和字段条件",restoreCoreDefaults:"恢复常见条件默认值",
    applyFilterRefresh:"应用刷新",displayLabel:"SKU 显示方式",rowsPerPage:"每页条数",applyPageSize:"应用每页条数",
    fieldHeading:"字段筛选",applyFieldFilter:"添加条件",applyObservedFieldFilter:"有有效值",clearFieldFilters:"清空筛选",
    historyHeading:"筛选历史",historyCode:"同步码",copySyncId:"复制",loadHistory:"载入",
    columnsHeading:"显示列",showCoreColumns:"常用",showAllColumns:"全部",findColumn:"查找列",downloadsHeading:"原始文件",
    centerMode:"筛选中心",tableMode:"数据表/高级模式",search:"搜索",toggleSidePanel:"收起右侧工具栏 »",
    saveHistory:"保存筛选",exportCsv:"导出当前CSV",exportJson:"导出当前JSON",loadMoreCards:"加载更多",
    sortTitle:"自定义排序",sortHint:"添加多个排序级别，可为每级填写按逗号或换行分隔的关键字顺序。",
    addSortLevel:"增加排序级别",clearSortLevels:"清空排序"
  };
  CarsCore.catalogueShell(document,{
    layout:{
      active:"已选条件",note:"含 ● 标配和 ○ 选配",pageSizes:[20,50,100,200,500,1000],
      clearHint:"一键清空常见条件与字段筛选（不影响核心条件）",restoreHint:"恢复常见条件默认筛选（不影响核心条件）",
      refreshHint:"重新读取当前全部筛选条件并立即刷新结果",collapse:"收起",operator:"筛选方式",
      hideClear:true,waiting:"等待同步",columnHint:"配置名称"
    },
    modeLabel:"模式切换",search:"车型名称、功能与配置项...",reset:"恢复默认筛选",cards:"匹配车系结果",
    label(node,key){node.textContent=catalogueLabels[key];},
    empty(node){
      const title=document.createElement("h2"), note=document.createElement("p");
      title.textContent="没有匹配的数据";
      note.textContent="恢复默认筛选或等待合并工作流生成最新数据。";
      node.append(title,note);
    }
  });

  var els = CarsCore.catalogueElements(document,[
    "visibleCount","totalCount","columnCount","verifiedCount","tripleVerifiedCount","dongchediCount",
    "autohomeCount","yicheCount","brandFilter","seriesFilter","conditionList","advancedConditionSection",
    "fieldValue","fieldMin","fieldMax","githubToken","saveGithubToken","clearGithubToken",
    "centerBrandFilter","centerSeriesFilter","mobileResultCount"
  ]);

  function fetchJson(url) {
    return fetch(url, { cache: "no-store" }).then(function (response) {
      if (!response.ok) {
        throw new Error("HTTP " + response.status + " " + url);
      }
      return response.json();
    });
  }

  function assetMessages(path) {
    return {size:"分片文件大小不符: "+path,checksum:"分片校验失败: "+path,
      crypto:"完整数据校验需要支持 WebCrypto 的 HTTPS 浏览器"};
  }
  function verifyPublishedBytes(bytes,size,digest,path) {
    return CarsCore.verifyAsset(bytes,size,digest,window.crypto?.subtle,assetMessages(path));
  }
  function loadPublishedChunks(chunks,expectedCount) {
    return CarsCore.verifiedParts(chunks,expectedCount,{
      subtle:window.crypto?.subtle,
      pathAllowed:path=>/^data\/[A-Za-z0-9._/-]+\.json$/.test(path) && !path.split("/").includes(".."),
      read:path=>fetch(path,{cache:"no-store"}),
      errors:{manifest:"分片清单或总行数无效",crypto:assetMessages("").crypto,descriptor:"数据分片描述无效",
        total:"分片清单行数与完整数据不一致",rows:"分片行数不符: ",asset:assetMessages}
    });
  }

  function loadPublishedRows(manifest) {
    var files = manifest.files || {};
    if (Object.prototype.hasOwnProperty.call(files, "latestJsonChunks")) {
      return loadPublishedChunks(files.latestJsonChunks, manifest.rowCount);
    }
    return fetchJson(files.latestJson || "data/latest.json");
  }

  function normalizeText(value) {
    return String(value == null ? "" : value).toLowerCase();
  }

  function cleanText(value) {
    return String(value == null ? "" : value).replace(/\s+/g, "").toLowerCase();
  }

  function cloneDefaultRangeFilters() {
    var result = {};
    (state.config.conditions || []).forEach(function (condition) {
      if (condition.type === "range" && condition.defaultEnabled !== false) {
        var norm = normalizeRangeBounds(
          condition.defaultMin != null ? String(condition.defaultMin) : "",
          condition.defaultMax != null ? String(condition.defaultMax) : "",
          "",
          conditionHardMax(condition),
          true
        );
        result[condition.id] = { min: norm.min, max: norm.max };
      }
    });
    return result;
  }

  function isFeatureCondition(condition) {
    return Boolean(condition) && (condition.type === "feature" || condition.type === "pagesFeature" ||
      condition.type === "pagesEquipment" || condition.type === "pagesExclusion");
  }

  function lockedInCenter(id) {
    return id === "remote_start" && state.usePresetLimits !== false;
  }

  function applyFeatureCheckbox(input, id) {
    if (lockedInCenter(id)) { input.checked = true; input.disabled = true; }
    if (id==="exclude_non_plug") {
      saveChoices("energy_type",energyChoices.restrict(input.checked));
    }
    if (input.checked) { state.featureFilters[id] = true; }
    else { delete state.featureFilters[id]; }
  }

  var PLUG_ENERGIES=new Set(["bev","erev","phev"]);
  var energyChoices=CarsCore.choiceControls([...PLUG_ENERGIES,"ice","hev"], {
    allowed:value=>PLUG_ENERGIES.has(value),
    title:(_,disabled)=>disabled ? "取消“排除不能插电的车型”后可选" : ""
  });

  function saveChoices(id, values) {
    if (values.length) { state.featureFilters[id]=values; }
    else { delete state.featureFilters[id]; }
  }

  function replaceFeatureFilters(filters) {
    state.featureFilters=(state.config.conditions || []).some(c=>lockedInCenter(c.id)) ?
      CarsCore.enforceRequired(filters,["remote_start"],()=>true) : filters;
    saveChoices("energy_type",energyChoices.reset(filters.energy_type,filters.exclude_non_plug,
      value=>value==="other" ? "hev" : value));
  }

  var choiceGroups=new WeakMap();
  function choicesFor(condition) {
    if (condition.id==="energy_type") { return energyChoices; }
    if (!choiceGroups.has(condition)) {
      choiceGroups.set(condition,CarsCore.choiceControls((condition.choices || []).map(item=>item.value)));
    }
    var controls=choiceGroups.get(condition);
    controls.reset(state.featureFilters[condition.id]);
    return controls;
  }

  function hasActiveFeatureFilter(id) {
    if (lockedInCenter(id)) { return true; }
    var value = state.featureFilters[id];
    return Array.isArray(value) ? value.length > 0 : Boolean(value);
  }

  function cloneDefaultFeatureFilters() {
    var result = {};
    (state.config.conditions || []).forEach(function (condition) {
      if (condition.type === "pagesChoice") {
        var defaults = (condition.defaultValues || []).slice();
        if (defaults.length) {
          result[condition.id] = defaults;
        }
      } else if (isFeatureCondition(condition) && condition.defaultEnabled !== false) {
        result[condition.id] = true;
      }
    });
    return result;
  }

  function cleanModelText(value) {
    return cleanText(value)
      .replace(/改款/g, "")
      .replace(/[·・,，.。/／\\()（）\-_+]/g, "");
  }

  function firstNumber(value) {
    var match = String(value == null ? "" : value).match(/\d+(?:\.\d+)?/);
    return match ? Number(match[0]) : null;
  }

  function uniqueValues(rows, field) {
    return Array.from(new Set(rows.map(function (row) {
      return field === "品牌" ? normBrand(row[field], row["车系"]) : String(row[field] || "").trim();
    }).filter(Boolean))).sort(function (a, b) {
      return a.localeCompare(b, "zh-Hans", { numeric: true });
    });
  }

  // ---- 可见值规范化（分来源段解析） ----
  // 一根线上值会带多源写法：`懂车帝:纯电动|易车:纯电`、`35.8万|35.80万`。
  // 逐段剥来源前缀后再按语义去重，只去掉"同一件事换写法"，不去掉"真的不同"。
  // 顺序即优先级：`增程式纯电动` 先命中增程，绝不能被后面的纯电规则读成 BEV。
  // 归属（class）用来判"是不是同一种能源"；显示写法保留源里那条（除 `纯电` 统一写 `纯电动`），
  // 所以 增程/增程式、插混/插电式混合动力 各自去重，但油混/插混/增程三者永不互并。
  var ENERGY_CLASS_RULES = [
    { pattern: /增程|EREV/i, cls: "erev" },
    { pattern: /插电|插混|PHEV/i, cls: "phev" },
    { pattern: /油电|混动|轻混|48\s*V|HEV/i, cls: "hev" },
    { pattern: /纯电|BEV/i, cls: "bev" },
    { pattern: /汽油|燃油|柴油|^ICE$/i, cls: "ice" }
  ];
  function energyClassOf(text) {
    var value = String(text == null ? "" : text);
    for (var i = 0; i < ENERGY_CLASS_RULES.length; i += 1) {
      if (ENERGY_CLASS_RULES[i].pattern.test(value)) { return ENERGY_CLASS_RULES[i].cls; }
    }
    return "";
  }

  var DRIVE_CLASS_RULES = [
    { pattern: /四驱/, cls: "awd" },
    { pattern: /前驱/, cls: "fwd" },
    { pattern: /后驱/, cls: "rwd" }
  ];
  function driveClassOf(text) {
    var value = String(text == null ? "" : text);
    for (var i = 0; i < DRIVE_CLASS_RULES.length; i += 1) {
      if (DRIVE_CLASS_RULES[i].pattern.test(value)) { return DRIVE_CLASS_RULES[i].cls; }
    }
    return "";
  }

  function splitDisplaySegments(value) {
    return String(value == null ? "" : value).split("|").map(function (part) {
      return part.trim();
    }).filter(Boolean);
  }

  function stripSourceSegmentPrefix(part) {
    return String(part == null ? "" : part).replace(/^\s*(?:汽车之家|懂车帝|易车)\s*[:：]\s*/, "").trim();
  }

  var UNOBSERVED_COLUMN_SEGMENT = /^(?:[-－—]+|×|待查|未知|暂无(?:报价)?|未公布|未提供|N\/A|none|null|nan|false|不支持|未配备|没有|无|否)$/i;

  function isObservedColumnSegment(value) {
    return Boolean(value) && !UNOBSERVED_COLUMN_SEGMENT.test(value);
  }

  function columnObservedTerms(value) {
    if (Array.isArray(value) && value.every(Number.isFinite)) { return value.map(String); }
    if (value == null || value === false || typeof value === "object") { return []; }
    return splitDisplaySegments(value).map(stripSourceSegmentPrefix).filter(isObservedColumnSegment);
  }

  function canonicalEnergyValue(text) {
    var stripped = stripSourceSegmentPrefix(text);
    var synonyms = {
      "纯电": "纯电动", "增程": "增程式", "增程式纯电动": "增程式",
      "插混": "插电式混合动力", "插电混合": "插电式混合动力", "插电混动": "插电式混合动力",
      "油混": "油电混合", "油电混合动力": "油电混合"
    };
    return synonyms[stripped] || stripped;
  }

  function normalizeEnergyText(value) {
    var seen = new Set();
    var items = [];
    String(value == null ? "" : value).split(/[|/]/).forEach(function (part) {
      var canonical = canonicalEnergyValue(part);
      if (!canonical || seen.has(canonical)) { return; }
      seen.add(canonical);
      var prefix = part.trim().match(/^(汽车之家|懂车帝|易车)\s*[:：]/);
      items.push({ value: canonical, source: prefix ? prefix[1] + ":" : "" });
    });
    if (items.length === 1) { return items[0].value; }
    return items.length ? items.map(function (item) { return item.source + item.value; }).join("|") : value;
  }

  function canonicalDecimal(value) {
    var parts = String(value).split(".");
    var integer = parts[0].replace(/^0+(?=\d)/, "");
    var decimal = (parts[1] || "").replace(/0+$/, "");
    return integer + (decimal ? "." + decimal : "");
  }

  function priceSegment(part) {
    var stripped = stripSourceSegmentPrefix(part);
    var match = stripped.match(/^(\d+(?:\.\d+)?)\s*(万元|万|元)?$/);
    if (!match) { return null; }
    var amount = match[1];
    if (match[2] === "元") {
      // Exact decimal shift; no floating-point rounding when deciding equality.
      var pieces = amount.split(".");
      var integer = pieces[0].padStart(5, "0");
      amount = integer.slice(0, -4) + "." + integer.slice(-4) + (pieces[1] || "");
    }
    return canonicalDecimal(amount);
  }

  function normalizePriceText(value) {
    var seen = new Set();
    var items = [];
    splitDisplaySegments(value).forEach(function (part) {
      var number = priceSegment(part);
      var text = number === null ? part : (number === "0" ? "未提供" : number + "万");
      var key = number === null ? part : "price:" + number;
      if (seen.has(key)) { return; }
      seen.add(key);
      var prefix = part.match(/^(汽车之家|懂车帝|易车)\s*[:：]/);
      items.push({value: text, source: number !== null && prefix ? prefix[1] + ":" : ""});
    });
    if (items.length === 1) { return items[0].value; }
    return items.length ? items.map(function (item) { return item.source + item.value; }).join("|") : value;
  }

  function cycleMeasurementUnitPattern(column) {
    return column && /(?:油耗|燃料消耗量)/.test(column) ? "(?:L\\/100km|L|升)" : "(?:km|公里)";
  }

  function parseMeasurementValues(value, isRange, unitPattern) {
    var observations = [];
    var blocks = String(value).split(/[;；·]/);
    var unitRe = new RegExp("^(\\d+(?:\\.\\d+)?)\\s*" + (unitPattern || "(?:km|公里)") + "?$", "i");
    for (var i = 0; i < blocks.length; i += 1) {
      var source = "";
      var standard = "";
      var parts = blocks[i].trim().replace(/([:：])\s+/g, "$1")
        .split(/\s*(?:[|｜]|[\/／](?!100km))\s*|\s+(?=(?:汽车之家|懂车帝|易车|CLTC|WLTC|NEDC|WLTP|EPA|工信部)\s*[:：])/i);
      for (var j = 0; j < parts.length; j += 1) {
        var part = parts[j].trim();
        var provider = part.match(/^(汽车之家|懂车帝|易车)\s*[:：]\s*/);
        if (provider) {
          source = provider[1];
          standard = "";
          part = part.slice(provider[0].length);
        }
        var cycle = isRange && part.match(/^(CLTC|WLTC|NEDC|WLTP|EPA|工信部)\s*[:：]\s*/i);
        if (cycle) {
          standard = cycle[1] === "工信部" ? "工信部" : cycle[1].toUpperCase();
          part = part.slice(cycle[0].length);
        }
        var number = isRange ? part.match(unitRe)
          : part.match(/^(\d+(?:\.\d+)?)\s*(?:s|秒)?$/i);
        if (!number) { return null; }
        observations.push({ source: source, standard: standard, number: canonicalDecimal(number[1]), rawNumber: number[1] });
      }
    }
    return observations;
  }

  function normalizeMeasurementText(values, isRange, summarize, unitPattern) {
    var groups = [];
    var measurementGroups = new Map();
    var parsedList = [];
    var qualifiedNumbers = new Set();
    var seen = new Set();
    values.forEach(function (value) {
      var observations = parseMeasurementValues(value, isRange, unitPattern);
      parsedList.push({ value: value, observations: observations });
      if (isRange && observations) {
        observations.forEach(function (obs) {
          if (obs.standard) { qualifiedNumbers.add(obs.number); }
        });
      }
    });
    parsedList.forEach(function (item) {
      var observations = item.observations;
      if (!observations) {
        var text = String(item.value);
        if (!seen.has(text)) {
          seen.add(text);
          groups.push({ text: text });
        }
        return;
      }
      observations.forEach(function (observation) {
        if (isRange && !observation.standard && qualifiedNumbers.has(observation.number)) { return; }
        var key = observation.standard + ":" + observation.number;
        if (seen.has(key)) { return; }
        seen.add(key);
        var groupKey = observation.source + ":" + observation.standard;
        var group = measurementGroups.get(groupKey);
        if (!group) {
          group = { source: observation.source, standard: observation.standard, numbers: [] };
          measurementGroups.set(groupKey, group);
          groups.push(group);
        }
        group.numbers.push(observation.number);
      });
    });
    // Keep the existing min-max card summary for comparable, unlabeled readings.
    if (summarize && groups.length && groups.every(function (group) { return !group.standard && group.numbers; })) {
      var numbers = groups.flatMap(function (group) { return group.numbers; })
        .filter(function (number) { return !isRange || number !== "999"; });
      if (!numbers.length) { return ""; }
      var min = Math.min.apply(null, numbers);
      var max = Math.max.apply(null, numbers);
      return min === max ? String(min) : min + "-" + max;
    }
    return groups.map(function (group) {
      if (group.text != null) { return group.text; }
      var source = group.source ? group.source + ":" : "";
      var standard = group.standard ? group.standard + ":" : "";
      return source + standard + group.numbers.join("/");
    }).join(" · ");
  }

  var GENERAL_CELL_SKIP_COLS = {
    "品牌": true, "车系": true, "车型名称": true, "年款": true, "级别": true,
    "上市时间": true, "数据来源": true, "交叉核验": true, "能源类型": true,
    "官方指导价": true, "纯电续航(km)": true, "百公里加速(s)": true,
    "综合续航(km)": true, "综合油耗(L/100km)": true, "最低荷电状态油耗(L/100km)": true
  };
  var STANDARD_POSITIVE_TOKEN = /^(?:●|标配|标准配置|支持)$/;
  var UNKNOWN_PLACEHOLDER_TOKEN = /^(?:待查|未知|暂无(?:报价)?|未公布|未提供|[-－—]+)$/;
  var CONFLICT_OR_MISSING_TOKEN = /^(?:○(?:\s|$)|选配(?:\s|$)|选装(?:\s|$)|不支持$|无$|未配备$|没有$|否$|待查$|未知$|暂无(?:报价)?$|未公布$|未提供$|[-－—]+$|×$)|○|选[装配]|\d+\s*元/;
  var TIRE_SPEC_COLUMNS = new Set(["前轮胎规格", "后轮胎规格"]);
  var CONCRETE_SPEC_COLUMNS = new Set(
    "前轮胎规格|后轮胎规格|前制动器类型|后制动器类型|轮圈材质|方向盘材质|座椅材质|备胎|扬声器数量|中控屏幕尺寸|中控屏幕分辨率|中控屏幕材质|中控下屏幕尺寸|中控下屏幕分辨率|中控下屏幕材质|仪表屏幕材质|近光灯|远光灯|天窗类型|座椅布局|音响品牌|语音助手唤醒词|辅助驾驶系统|辅助驾驶级别|辅助驾驶芯片|辅助驾驶芯片算力(TOPS)|激光雷达品牌|激光雷达型号|激光雷达数量|功放最大输出功率(W)|车机系统存储(GB)|车机系统内存(GB)|副驾屏幕尺寸(英寸)|行车电脑显示屏|内后视镜功能|换挡形式|驾驶辅助级别|驾驶辅助影像|巡航系统|感应雨刷功能|胎压监测系统|车内氛围灯|行李舱电源接口|VTOL最大对外放电功率|最大快充功率(kw)|后排座椅放倒".split("|")
  );

  var DRIVING_ASSIST_TOPS_COLUMN = "辅助驾驶芯片算力(TOPS)";
  var PAIRED_DRIVING_ASSIST_TOPS = /^(标配|选配)\s+(.+?)\s+·\s+(\d+(?:\.\d+)?)\s*TOPS$/i;
  // Rare source exceptions are data, not inference rules for unrelated models.
  function reviewedRules(name) {
    var tables = (state.config && state.config.reviewedEvidence) || {};
    return Array.isArray(tables[name]) ? tables[name] : [];
  }

  function matchesTrimScope(row, rule) {
    return rule && rule.brand === row["品牌"] && rule.series === row["车系"] &&
      String(rule.year) === modelYear(row);
  }

  function canonicalGeneralSegment(column, body) {
    var text = String(body == null ? "" : body).trim();
    if (!text) { return ""; }
    if (column === "空调控制方式") {
      return text.replace(/^(自动|手动)空调$/, "$1");
    }
    if (column === "温度分区控制") {
      return text.replace(/^(单|双|三|四|五)区空调$/, "$1区");
    }
    if (column === "前悬挂形式" || column === "后悬挂形式") {
      return text.replace(/悬挂/g, "悬架");
    }
    if (column === "前排座椅功能") {
      return text
        .replace(/([（(])(?:仅?主驾(?:驶位?)?|驾驶位)([）)])/g, "(仅驾驶位)")
        .replace(/([（(])(?:仅?副驾(?:驶位?)?|副驾驶位)([）)])/g, "(仅副驾驶位)");
    }
    if (column === "辅助驾驶级别" || column === "驾驶辅助级别") {
      var levelMatch = /^L(\d)\s*(?:级)?$/i.exec(text);
      if (levelMatch) { return "L" + levelMatch[1]; }
    }
    if (column === DRIVING_ASSIST_TOPS_COLUMN) {
      if (PAIRED_DRIVING_ASSIST_TOPS.test(text)) { return text; }
      if (STANDARD_POSITIVE_TOKEN.test(text) || text === "○") { return "待查"; }
      var normalizedTops = text.replace(/(\d+(?:\.\d+)?)\s*TOPS\b/gi, function (_m, num) {
        return canonicalDecimal(num);
      }).trim();
      var bareTops = /^(\d+(?:\.\d+)?)$/.exec(normalizedTops);
      return bareTops ? canonicalDecimal(bareTops[1]) : normalizedTops;
    }
    if (column === "VTOL最大对外放电功率") {
      var dischargeMatch = /^(\d+(?:\.\d+)?)\s*(?:kw)?$/i.exec(text);
      if (dischargeMatch) { return canonicalDecimal(dischargeMatch[1]) + "kW"; }
    }
    if (column === "换挡形式") {
      if (/^(?:旋转式电子怀挡|旋钮式怀挡)$/.test(text)) { return "旋钮式电子怀挡"; }
      if (/^电子式?怀挡(?:换挡)?$/.test(text)) { return "电子怀挡换挡"; }
      if (/^电子式?挡把(?:换挡)?$/.test(text)) { return "电子挡把换挡"; }
      if (/^机械式?挡把(?:换挡)?$/.test(text)) { return "机械挡把换挡"; }
      if (/^电子式?旋钮(?:换挡)?$/.test(text)) { return "电子旋钮换挡"; }
    }
    return text;
  }

  function numericUnitEquivalenceKey(column, body) {
    var match;
    if (column === "激光雷达点云数量(万/秒)") {
      match = /^(\d+(?:\.\d+)?)(?:[-~](\d+(?:\.\d+)?))?(?:万\/秒)?$/.exec(body);
      if (match) {
        var range = canonicalDecimal(match[1]) + (match[2] ? "-" + canonicalDecimal(match[2]) : "");
        return {key:range, display:range};
      }
    } else if (column === "扬声器数量") {
      match = /^(\d+)\s*(?:个|喇叭)?$/.exec(body);
      if (match) {
        var cnt = canonicalDecimal(match[1]);
        return { key: cnt, display: cnt };
      }
    } else if (column === "经销商参考价") {
      match = /^(\d+(?:\.\d+)?)\s*万起?$/.exec(body);
      if (match) {
        var price = canonicalDecimal(match[1]);
        return { key: price, display: price + "万" };
      }
    } else if (column === "VTOL最大对外放电功率") {
      match = /^(\d+(?:\.\d+)?)\s*(?:kw)?$/i.exec(body);
      if (match) {
        var discharge = canonicalDecimal(match[1]);
        return { key: discharge, display: discharge + "kW" };
      }
    } else if (column === "最大快充功率(kw)") {
      match = /^(\d+(?:\.\d+)?)\s*(?:kw)?$/i.exec(body);
      if (match) {
        var charge = canonicalDecimal(match[1]);
        return { key: charge, display: charge };
      }
    }
    return null;
  }

  function warrantyText(text) {
    // Only normalize quantities with units. Never rewrite 三电 or 首任车主.
    var digits = "零一二三四五六七八九";
    return text.replace(/[（(]责任免除条款以官方为[准则主][）)]/g, "（责任免除条款以官方为准）")
      .replace(/[一二三四五六七八九十两]+(?=年|万公里)/g, function (word) {
        var match = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(word);
        if (match) { return String((match[1] ? digits.indexOf(match[1]) : 1) * 10 + digits.indexOf(match[2])); }
        if (word === "两") { return "2"; }
        return word.length === 1 ? String(digits.indexOf(word)) : word;
      });
  }

  function displayListingMonths(value) {
    var groups = new Map();
    var parts = splitDisplaySegments(value);
    for (var i = 0; i < parts.length; i += 1) {
      var m = /^(?:(汽车之家|懂车帝|易车)\s*[:：]\s*)?((?:19|20)\d{2})\s*[.\/年-]\s*(0?[1-9]|1[0-2])(?:月(?:\d{1,2}日)?|[.\/-]\d{1,2})?$/.exec(parts[i]);
      if (!m) { return value; }
      var month = m[2] + "-" + m[3].padStart(2, "0");
      if (!groups.has(month)) { groups.set(month, new Set()); }
      if (m[1]) { groups.get(month).add(m[1]); }
    }
    if (!groups.size) { return value; }
    return Array.from(groups.keys()).sort().map(function (month) {
      var providers = Array.from(groups.get(month));
      return (groups.size > 1 && providers.length ? providers.join("、") + ":" : "") + month;
    }).join("|");
  }

  var AUDIO_BRAND = "音响品牌";
  var AMPLIFIER = "功放最大输出功率(W)";
  var typeSource, typeIndex = new Map();
  var numericKinds = new Set(["number","interval"]);
  function columnType(column) {
    var types = state.config && state.config.columnTypes;
    if (typeSource !== types) {
      typeIndex.clear();
      typeSource=types;
      for (var [kind,fields] of Object.entries(types || {})) {
        if (!Array.isArray(fields)) { continue; }
        fields.forEach(name => typeIndex.set(name,kind));
      }
    }
    return typeIndex.get(column) || (column===AMPLIFIER ? "number" : column===AUDIO_BRAND ? "multiEnum" : "");
  }

  // Ignore stand-alone availability and prices only in quantity columns.
  // They still belong to the original source record and equipment audit.
  function quantityPlaceholder(text) {
    var value=stripSourceSegmentPrefix(text).trim();
    return !isObservedColumnSegment(value) || /^(?:待查|未知|[-－—]+)(?:吋|英寸|W|个|GB|PPI)$/i.test(value) ||
      /^(?:[●○◯]|标配|选配|选装|有|支持|是|标准配置)(?:\s*(?:标配|选配|选装|暂无价格|[\d.]+万?元))?$/.test(value) ||
      /^(?:待定|暂无价格|未披露|不详|暂无数据|未知|[-－—]+)$/.test(value);
  }

  function quantityParts(value) {
    return splitDisplaySegments(value).filter(p=>!quantityPlaceholder(p));
  }

  // Match the whole reading, including the unit. Never mine numbers from
  // option prices, model identifiers or free-form descriptions.
  function declaredMeasurements(column, parts) {
    var unitMatch=/(?:\(([^()]+)\)|\[([^\[\]]+)\])$/.exec(column);
    var unit=unitMatch ? (unitMatch[1]||unitMatch[2]).toLowerCase() : "";
    var suffix={
      "扬声器数量":"个|只|喇叭|扬声器","车外扬声器数量":"个|只|喇叭",
      "VTOL最大对外放电功率":"kw","手机无线充电功率":"w|瓦","电池充电倍率":"c",
      "零整比":"%","激光雷达10%反射率探测距离":"米|m","电动机总马力(Ps)":"马力|ps"
    }[column];
    var numbers=[];
    for (var piece of parts) {
      var raw=stripSourceSegmentPrefix(piece).normalize("NFKC").replace(/\s+/g,"")
        .replace(/^(?:[●○◯]|标配|选配|选装)[:：]?/,"").replace(/(?:\((?:选配|标配|选装)\)|[●○◯])$/,"");
      raw=raw.replace(/[\u200b-\u200d\ufeff]/g,"").replace(/[–—]/g,"-");
      if (column==="压缩比") { raw=raw.replace(/:1(?=-|$)/g,""); }
      if (column.endsWith("(rpm)")) { raw=raw.replace(/(\d),(?=\d{3}(?:\D|$))/g,"$1"); }
      if (column==="电动机总马力(Ps)") { raw=raw.replace(/^(?:纯电动|增程式)/,""); }
      if (column==="手机无线充电功率") { raw=raw.replace(/(?:前排|后排)(?=\d)/g,""); }
      if (/屏幕尺寸/.test(column)) {
        raw=raw.replace(/^双(?=\d)/,"").replace(/\+(?=\d)/g,"/").replace(/(?:\*|×)2$/,"");
      }
      if (column==="后轮转向角度(°)") { raw=raw.replace(/^±/,""); }
      if (/^.+(?:屏幕尺寸|仪表尺寸|抬头尺寸)/.test(column)) { suffix="吋|英寸|in"; }
      if (column.includes("像素密度")) { suffix="ppi"; }
      if (column.endsWith("数量") && !suffix) { suffix="个|颗"; }
      if (column==="激光雷达线数(线)") { suffix="线"; }
      if (unit==="m") { suffix="米|m"; }
      if (unit==="w") { suffix="瓦|w"; }
      if (unit==="h") { suffix="小时|h"; }
      if (unit==="min") { suffix="分钟|min"; }
      if (unit==="kw") { raw=raw.replace(/\(\d+(?:\.\d+)?ps\)$/i,""); }
      var pieces=raw.split(/[/／](?=(?:[○●])?\d)/);
      if (/\/(?:100km|h|kg)$/i.test(raw)) { pieces=[raw]; }
      for (var term of pieces) {
        if (columnType(column)==="interval") {
          term=term.replace(/%([-~至])/,"$1");
        }
        var m=/^(?:[●○◯])?([+-]?\d+(?:\.\d+)?)(?:[-~至](\d+(?:\.\d+)?))?(.*)$/.exec(term);
        if (!m || (m[2] && columnType(column)!=="interval")) { return null; }
        var ending=m[3].toLowerCase();
        if (ending && ending!==unit && !(suffix && suffix.split("|").includes(ending))) { return null; }
        if (m[2] && Number(m[1])>Number(m[2])) { return null; }
        numbers.push(Number(m[1]));
        if (m[2]) { numbers.push(Number(m[2])); }
      }
    }
    return numbers.every(Number.isFinite) ? Array.from(new Set(numbers)) : null;
  }

  var measurementPatterns = new Map([
    ["最小转弯半径(m)", /^(\d+(?:\.\d+)?)\s*(?:m|米)?$/i],
    ["6万公里保养总成本预估(元)", /^(\d+(?:\.\d+)?)\s*元?$/]
  ]);

  function measurementValue(column, rawValue) {
    var pattern = measurementPatterns.get(column);
    var readings = new Set();
    var parts = splitDisplaySegments(rawValue).map(stripSourceSegmentPrefix);
    for (var i = 0; i < parts.length; i += 1) {
      if (!isObservedColumnSegment(parts[i])) { continue; }
      var match = pattern.exec(parts[i]);
      if (!match || !Number.isFinite(Number(match[1]))) { return rawValue; }
      readings.add(Number(match[1]));
    }
    var values = Array.from(readings);
    return values.length > 1 ? values : values.length ? values[0] : rawValue;
  }

  function manufacturerPrice(value) {
    return /^(?:[¥￥]\s*)?\d+(?:\.\d+)?\s*(?:万(?:元)?|元)(?:起)?$/.test(String(value).trim());
  }

  function normalizeGeneralCellDisplay(column, rawValue) {
    if (measurementPatterns.has(column)) { return measurementValue(column, rawValue); }
    if (GENERAL_CELL_SKIP_COLS[column] || typeof rawValue !== "string") { return rawValue; }
    var text = String(rawValue).trim();
    if (!text) { return rawValue; }
    var parts = splitDisplaySegments(text);
    if (!parts.length) { return rawValue; }

    var entries = parts.map(function (part) {
      var match = /^\s*(汽车之家|懂车帝|易车)\s*[:：]\s*(.*)$/.exec(part);
      var source = match ? match[1] : "";
      var body = canonicalGeneralSegment(column, match ? match[2] : part);
      return { source: source, body: body };
    }).filter(function (entry) { return Boolean(entry.body); });
    if (!entries.length) { return rawValue; }

    if (column === "厂商") {
      entries = entries.filter(entry => !manufacturerPrice(entry.body)).map(function (entry) {
        return {source:entry.source,body:entry.body.replace(/[·・]新能源$/, "")};
      });
      if (!entries.length) { return "-"; }
    }
    if (column === "激光雷达点云数量(万/秒)") {
      // Some feeds include a standalone presence marker alongside the count.
      // Retain any incompatible values, sources and genuine option markers.
      var readings = entries.filter(e => !/^(?:●|标配|支持)$/.test(e.body));
      var parsed = readings.map(e => numericUnitEquivalenceKey(column,e.body));
      if (parsed.length && parsed.every(Boolean)) {
        entries = readings.map((e,i) => ({source:e.source,body:parsed[i].display}));
      }
    }

    if (/质保|保修/.test(column)) {
      entries.forEach(function (entry) { entry.body = warrantyText(entry.body); });
      // Preserve the stricter wording only for matching scope and disclaimer.
      var terms = new Set(entries.map(function (entry) { return entry.body; }));
      entries = entries.filter(function (entry) {
        var match = /^(首任车主)?(?:不限年限[／/]不限里程|终身质保)(（责任免除条款以官方为准）)?$/.exec(entry.body);
        if (!match) { return true; }
        var base = (match[1] || "") + "终身质保";
        var notice = match[2] || "";
        if (terms.has(base + "/非营运" + notice)) { return false; }
        return entry.body === base + notice || !terms.has(base + notice);
      });
    }

    if (CONCRETE_SPEC_COLUMNS.has(column)) {
      var hasConcreteSpec = entries.some(function (entry) {
        return !STANDARD_POSITIVE_TOKEN.test(entry.body) && !CONFLICT_OR_MISSING_TOKEN.test(entry.body);
      });
      if (hasConcreteSpec) {
        entries = entries.filter(function (entry) { return !STANDARD_POSITIVE_TOKEN.test(entry.body); });
      }
    }

    if (column === "后排座椅放倒" && entries.some(function (entry) { return /\d+:\d+/.test(entry.body); })) {
      entries = entries.filter(function (entry) { return !/^比例放倒$/.test(entry.body); });
    }

    if (entries.length > 1 && entries.some(function (entry) { return !UNKNOWN_PLACEHOLDER_TOKEN.test(entry.body); })) {
      entries = entries.filter(function (entry) { return !UNKNOWN_PLACEHOLDER_TOKEN.test(entry.body); });
    }

    var hasConflictMarker = entries.some(function (entry) {
      return CONFLICT_OR_MISSING_TOKEN.test(entry.body);
    });
    if (hasConflictMarker) {
      if (entries.length > 1) {
        var conflictBodies = new Set(entries.map(function (entry) { return entry.body; }));
        if (conflictBodies.size === 1) { return entries[0].body; }
      }
      return entries.map(function (entry) {
        return entry.source ? entry.source + ":" + entry.body : entry.body;
      }).join("|");
    }

    if (entries.length > 1 && (column === "扬声器数量" || column === "经销商参考价" || column === "VTOL最大对外放电功率" || column === "最大快充功率(kw)")) {
      var unitKeys = entries.map(function (entry) { return numericUnitEquivalenceKey(column, entry.body); });
      if (unitKeys.every(Boolean)) {
        var firstKey = unitKeys[0].key;
        if (unitKeys.every(function (item) { return item.key === firstKey; })) {
          return unitKeys[0].display;
        }
      }
    }

    if (entries.length === 1) {
      var onlyBody = entries[0].body;
      if (TIRE_SPEC_COLUMNS.has(column) && STANDARD_POSITIVE_TOKEN.test(onlyBody)) { return "-"; }
      if (/^(?:标配|标准配置)$/.test(onlyBody)) { return "●"; }
      return onlyBody;
    }

    var positives = entries.filter(function (entry) { return STANDARD_POSITIVE_TOKEN.test(entry.body); });
    var concretes = entries.filter(function (entry) { return !STANDARD_POSITIVE_TOKEN.test(entry.body); });
    if (!concretes.length) {
      return TIRE_SPEC_COLUMNS.has(column) ? "-" : "●";
    }
    var kept = positives.length ? concretes : entries;

    if (column === "前悬挂形式" || column === "后悬挂形式") {
      var keptBodies = kept.map(function (entry) { return entry.body; });
      if (keptBodies.some(function (b) { return /^[三四五]连杆式独立悬架$/.test(b); })) {
        kept = kept.filter(function (entry) { return entry.body !== "多连杆式独立悬架"; });
      }
      if (kept.some(function (entry) { return entry.body === "纵臂扭转梁式非独立悬架"; })) {
        kept = kept.filter(function (entry) { return entry.body !== "扭力梁式非独立悬架"; });
      }
    }

    var byBody = [];
    var seenBody = new Set();
    kept.forEach(function (entry) {
      if (!seenBody.has(entry.body)) {
        seenBody.add(entry.body);
        byBody.push(entry);
      }
    });
    if (byBody.length === 1) {
      return byBody[0].body;
    }
    return kept.map(function (entry) {
      return entry.source ? entry.source + ":" + entry.body : entry.body;
    }).join("|");
  }

  var RAW_NUMERIC_PRECISION = Symbol("rawNumericPrecision");

  function canonicalPrecisionField(field, aliasMap) {
    var key = String(field || "").trim();
    if (aliasMap && aliasMap[key]) { key = aliasMap[key]; }
    if (VERIFIED_SPELLING_ALIASES[key]) { key = VERIFIED_SPELLING_ALIASES[key]; }
    if (key === "液晶仪表尺寸" || key === "仪表屏幕尺寸(英寸)") { return INSTRUMENT_SIZE_COLUMN; }
    if (key === "中控屏幕尺寸(英寸)") { return "中控屏幕尺寸"; }
    return key;
  }

  function mergeRawPrecisionEntry(target, key, rawVal) {
    if (!key) { return; }
    if (Array.isArray(rawVal)) {
      rawVal.forEach(function (v) { mergeRawPrecisionEntry(target, key, v); });
      return;
    }
    if (typeof rawVal !== "string" || !/\.\d*0(?:\D|$)/.test(rawVal)) { return; }
    if (!target[key]) { target[key] = []; }
    if (!target[key].includes(rawVal)) { target[key].push(rawVal); }
  }

  function tagCycleRawPrecision(field, canon, rawVal) {
    var trimmed = String(field || "").trim();
    if (!canon || canon === trimmed || !(CYCLE_MEASUREMENT_COLUMNS.has(canon) || canon === ENERGY_USE || canon === ROAD_TEST_USE)) { return rawVal; }
    var cycleTag = trimmed.match(/CLTC|WLTC|NEDC|WLTP|EPA|工信部/i);
    if (!cycleTag) { return rawVal; }
    var tag = cycleTag[0] === "工信部" ? "工信部" : cycleTag[0].toUpperCase();
    return splitDisplaySegments(rawVal).map(function (seg) {
      var body = stripSourceSegmentPrefix(seg);
      return /^\d/.test(body) ? tag + ":" + body : body;
    }).filter(Boolean).join("|") || rawVal;
  }

  function captureRowRawPrecision(row, aliasMap) {
    if (!row || typeof row !== "object") { return null; }
    var rawPrecision = null;
    function put(key, val) {
      if (!rawPrecision) { rawPrecision = Object.create(null); }
      mergeRawPrecisionEntry(rawPrecision, key, val);
    }
    var existing = row[RAW_NUMERIC_PRECISION];
    if (existing) {
      Object.keys(existing).forEach(function (field) {
        put(field, existing[field]);
        var canon = canonicalPrecisionField(field, aliasMap);
        if (canon && canon !== field) {
          var vals = Array.isArray(existing[field]) ? existing[field] : [existing[field]];
          vals.forEach(function (v) { put(canon, tagCycleRawPrecision(field, canon, v)); });
        }
      });
    }
    Object.keys(row).forEach(function (field) {
      var rawVal = row[field];
      if (typeof rawVal !== "string" || !/\.\d*0(?:\D|$)/.test(rawVal)) { return; }
      var trimmed = String(field).trim();
      put(trimmed, rawVal);
      var canon = canonicalPrecisionField(trimmed, aliasMap);
      if (canon && canon !== trimmed) {
        put(canon, tagCycleRawPrecision(trimmed, canon, rawVal));
      }
    });
    return rawPrecision;
  }

  function normalizeDisplayValues(rows) {
    // 只在展示行上做：`publishedRawRows` 的完整 JSON/CSV 下载仍是原始值，不进这里。
    var aliasMap = columnAliasMap();
    return rows.map(function (row) {
      var next = Object.assign({}, row);
      var rawPrecision = captureRowRawPrecision(row, aliasMap);
      if (rawPrecision) { next[RAW_NUMERIC_PRECISION] = rawPrecision; }
      if (row && row.__roadSegmentEvidence !== undefined) {
        Object.defineProperty(next, "__roadSegmentEvidence", {
          value: row.__roadSegmentEvidence,
          enumerable: false,
          configurable: true,
          writable: true
        });
      }
      if (next["上市时间"]) { next["上市时间"] = displayListingMonths(next["上市时间"]); }
      if (next["能源类型"] != null) { next["能源类型"] = normalizeEnergyText(next["能源类型"]); }
      if (next["官方指导价"] != null) { next["官方指导价"] = normalizePriceText(next["官方指导价"]); }
      ["纯电续航(km)", "综合续航(km)", "综合油耗(L/100km)", "最低荷电状态油耗(L/100km)", "百公里加速(s)"].forEach(function (field) {
        var isCycleField = CYCLE_MEASUREMENT_COLUMNS.has(field);
        if (next[field] != null) {
          next[field] = normalizeMeasurementText([next[field]], isCycleField, false, cycleMeasurementUnitPattern(field));
        }
      });
      Object.keys(next).forEach(function (field) {
        if (!GENERAL_CELL_SKIP_COLS[field] && next[field] != null) {
          next[field] = normalizeGeneralCellDisplay(field, next[field]);
        }
      });
      return next;
    });
  }

  function isDimensionColumn(column) {
    var text = String(column || "").replace(/\s/g, "");
    return text.indexOf("长宽高") !== -1 ||
      text.indexOf("长*宽*高") !== -1 ||
      text.indexOf("长×宽×高") !== -1 ||
      text.indexOf("长x宽x高") !== -1 ||
      text.indexOf("车身尺寸") !== -1 ||
      (text.indexOf("长度") !== -1 && text.indexOf("宽度") !== -1 && text.indexOf("高度") !== -1);
  }

  function parseDimensionValue(value) {
    var numbers = String(value == null ? "" : value).match(/\d+(?:\.\d+)?/g);
    return numbers && numbers.length >= 3 ? numbers.slice(0, 3) : null;
  }

  function hasPositiveValue(value) {
    var text = String(value == null ? "" : value).trim();
    if (!text || text === "-") {
      return false;
    }
    return ["无", "不支持", "否", "没有", "未配备", "不提供", "0", "0.0"].indexOf(text) === -1;
  }

  function modelYear(row) {
    var fields = [row["年款"], row["车型名称"]];
    for (var i = 0; i < fields.length; i += 1) {
      var match = String(fields[i] == null ? "" : fields[i]).match(/(?:19|20)\d{2}/);
      if (match) {
        return match[0];
      }
    }
    return "";
  }

  function atomicSources(value) {
    var text = String(value == null ? "" : value).trim();
    var sources = new Set();
    var knownSources = ["懂车帝", "汽车之家", "易车"];
    text.split(/[+＋/／|、,，;；]+/).forEach(function (part) {
      var item = part.trim();
      var recognized = false;
      knownSources.forEach(function (source) {
        if (item.indexOf(source) !== -1) {
          sources.add(source);
          recognized = true;
        }
      });
      if (item && !recognized) {
        sources.add(item);
      }
    });
    return Array.from(sources);
  }

  function rowHasSource(row, source) {
    return atomicSources(row["数据来源"] || row["核验来源"]).indexOf(source) !== -1;
  }

  function rowAllowsMissingYear(row) {
    return rowHasSource(row, "易车");
  }

  function beijingMonth(now) {
    return CarsCore.monthIndex(now || new Date(), 480);
  }

  function keepListingMonth(row, current) {
    return CarsCore.inListingWindow(current, CarsCore.listingMonths(row["上市时间"]), modelYear(row), {
      allowMissingYear: rowAllowsMissingYear(row), modelYearLead: 1
    });
  }

  function shortRangeBev(row) {
    var energy = strictEnergyPresence(row["能源类型"] || row["燃料形式"]);
    if (!energy.bev || energy.other) { return false; }
    var aliases = (state.config.columnAliases || {})[ELECTRIC_RANGE_STANDARD] || [];
    const ranges=[ELECTRIC_RANGE_STANDARD].concat(aliases).flatMap(key=>
      String(row[key] ?? "").split(/[;；·|／/]/).flatMap(part=>
        (parseMeasurementValues(part,true)||[]).map(entry=>entry.number)));
    return CarsCore.belowRangeLimit(ranges,300,999);
  }

  function canonicalModelName(row) {
    var name = String(row["车型名称"] || "").trim();
    var series = String(row["车系"] || "").trim();
    var year = modelYear(row);
    var cleanName = cleanModelText(name);
    var parts = [];

    if (series && cleanName.indexOf(cleanModelText(series)) === -1) {
      parts.push(series);
    }
    if (year && cleanName.indexOf(year + "款") === -1 && cleanName.indexOf(year) === -1) {
      parts.push(year + "款");
    }
    if (name) {
      parts.push(name);
    }
    return cleanModelText(parts.join(" "));
  }

  function rowKey(row) {
    var auditedComponent = String(row["跨源归并ID"] || "").trim();
    if (auditedComponent) {
      return "audited|" + auditedComponent;
    }
    var modelKey = canonicalModelName(row);
    if (modelKey) {
      return "model|" + modelKey;
    }
    return "fallback|" + [row["品牌"], row["车系"], row["车型名称"], row["年款"]].map(cleanText).join("|");
  }

  var SKU_SOURCE_PREFIX = /^\s*(?:懂车帝|汽车之家|易车)\s*[:：]\s*/;
  var SKU_YEAR_TOKEN = /(^|[\s（(])\s*(?:20\d{2}|\d{2})\s*款/g;
  var SKU_ENGINE_TOKEN = /(\d+(?:\.\d+)?)\s*([TtLl])(?![a-zA-Z])/g;
  var SKU_ENGINE_FIND = /(\d+(?:\.\d+)?)\s*([TtLl])(?![a-zA-Z])/;
  var SKU_RANGE_TOKEN = /\d+(?:\.\d+)?\s*km/ig;
  var SKU_DRIVE_TOKEN = /(前驱|后驱|四驱|两驱|全驱)/;

  function skuStripLead(text, token) {
    var target = cleanText(token);
    if (!target) { return text; }
    var acc = "";
    var index = 0;
    while (index < text.length && acc.length < target.length) {
      var ch = text.charAt(index);
      if (!/\s/.test(ch)) { acc += ch.toLowerCase(); }
      index += 1;
    }
    return acc === target ? text.slice(index).replace(/^\s+/, "") : text;
  }

  function skuTrimName(name, row) {
    var text = String(name == null ? "" : name).replace(SKU_SOURCE_PREFIX, "").trim();
    var tokens = [row["车系"], row["品牌"]].map(cleanText).filter(Boolean)
      .sort(function (a, b) { return b.length - a.length; });
    var changed = true;
    while (changed) {
      changed = false;
      tokens.forEach(function (token) {
        var next = skuStripLead(text, token);
        if (next !== text) { text = next; changed = true; }
      });
    }
    text = text.replace(SKU_YEAR_TOKEN, "$1")
      .replace(SKU_ENGINE_TOKEN, " ")
      .replace(SKU_RANGE_TOKEN, " ")
      .replace(SKU_DRIVE_TOKEN, " ");
    return text.replace(/\s+/g, " ").trim();
  }

  function skuTrim(row) {
    var trimmed = skuTrimName(row["车型名称"], row);
    return trimmed || cleanModelText(row["车型名称"]);
  }

  function skuEngineParts(row) {
    // 排量/进气字母分开记：跨源常一边只有 `排量(L)=1.5`、另一边 `发动机=1.5T`。
    // 合并时"1.5"与"1.5t"其实是同一台增程器，字母差异是缺值产物，不算真实动力冲突；
    // 数字(1.5 vs 2.4)与两边都写明的字母(2.4L vs 2.4T)仍必须一致。
    var fields = [row["发动机"], row["排量(L)"], row["排量"]];
    for (var i = 0; i < fields.length; i += 1) {
      var text = String(fields[i] == null ? "" : fields[i]);
      var match = SKU_ENGINE_FIND.exec(text);
      if (match) { return { size: match[1], letter: match[2].toLowerCase() }; }
      if (i > 0) {
        var number = text.match(/\d+(?:\.\d+)?/);
        if (number) { return { size: number[0], letter: "" }; }
      }
    }
    var name = SKU_ENGINE_FIND.exec(String(row["车型名称"] || ""));
    return name ? { size: name[1], letter: name[2].toLowerCase() } : null;
  }

  function skuPriceSet(row) {
    var values = [];
    splitDisplaySegments(row["官方指导价"]).forEach(function (part) {
      var value = priceSegment(part);
      if (value === null && /[0-9]/.test(part)) {
        // An interval, starting price or numeric annotation is evidence, not an absent price.
        // Preserve it exactly and conservatively refuse equivalence with a different observation.
        value = "unparsed:" + stripSourceSegmentPrefix(part);
      }
      if (value !== null && (value.indexOf("unparsed:") === 0 || Number(value) > 0) && values.indexOf(value) === -1) { values.push(value); }
    });
    return values;
  }

  function skuPrice(row) {
    var values = skuPriceSet(row).map(Number).filter(function (value) { return Number.isFinite(value) && value > 0; });
    return values.length ? Math.min.apply(null, values) : null;
  }

  function skuRangeSet(row) {
    var numbers = String(row["纯电续航(km)"] == null ? "" : row["纯电续航(km)"]).match(/\d+(?:\.\d+)?/g);
    return numbers ? numbers.map(Number) : [];
  }

  function skuDrive(row) {
    var text = normalizeText(row["驱动方式"]) + " " + normalizeText(row["车型名称"]);
    var match = text.match(SKU_DRIVE_TOKEN);
    return match ? match[1] : "";
  }

  function skuEnergy(row) {
    var values = [];
    String(row["能源类型"] || "").split(/[|/]/).forEach(function (part) {
      var value = canonicalEnergyValue(part);
      if (value && values.indexOf(value) === -1) { values.push(value); }
    });
    return values.sort().join("/");
  }

  function skuSourceId(value) {
    var text = String(value == null ? "" : value).trim();
    return /^[1-9][0-9]{0,11}$/.test(text) ? text : "";
  }

  function skuProviderIds(row) {
    return ["汽车之家", "懂车帝", "易车"].map(function (source) {
      var native = skuSourceId(row["车款ID_" + source]);
      if (native) { return native; }
      if (source === "懂车帝") { return skuSourceId(row["懂车帝车型ID"]); }
      if (source === "易车") {
        var candidate = skuSourceId(row["易车车型ID"]) || skuSourceId(row["车款ID"]);
        // A declared pair must pass its catalogue checks before joining an independent legacy record.
        if (candidate && (state.config.verifiedCatalogSkuPairs || []).some(function (pair) {
          return pair.yicheId === candidate && (pair.yicheBrand || pair.brand) === row["品牌"] &&
            pair.yicheSeries === row["车系"];
        })) {
          var link = skuSourceLinks(row).find(function (item) { return item.source === "易车"; });
          return link ? link.id : "";
        }
      }
      return "";
    });
  }

  function skuProviderConflict(a, b, verifiedPair) {
    var left = skuProviderIds(a), right = skuProviderIds(b);
    var shared = left.some(function (id, index) { return id && right[index]; });
    if (left.some(function (id, index) { return id && right[index] && id !== right[index]; })) {
      return true;
    }
    var generic = skuSourceId(a["车款ID"]);
    return !verifiedPair && !shared && left.some(Boolean) && right.some(Boolean) &&
      generic && generic === skuSourceId(b["车款ID"]);
  }

  function skuIdNameKey(row) {
    // 与 tests/pages_ui.test.js 线上不变式同一口径：空白全去掉 + 小写。
    var id = String(row["车款ID"] == null ? "" : row["车款ID"]).trim();
    if (!id || id === "-") { return ""; }
    var name = String(row["车型名称"] == null ? "" : row["车型名称"]).replace(/\s+/g, "").toLowerCase();
    return name ? id + "\u0000" + name : "";
  }

  var SKU_ATOM_WORDS = [
    "激光雷达", "双电机", "三电机", "四电机", "超长续航", "长续航", "高性能",
    "增程", "纯电", "智驾", "猎装", "骑士", "性能", "豪华", "尊贵", "旗舰",
    "卓越", "超越", "领先", "探索", "标准", "舒适", "运动"
  ];
  var SKU_ATOM_SUFFIX = /[版型款]+$/g;

  function skuCjkAtoms(run, out) {
    // 已知词优先切分，其余连续汉字作为一个原子；`版/型/款`只作后缀，不进键。
    var index = 0;
    var buffer = "";
    while (index < run.length) {
      var word = "";
      for (var i = 0; i < SKU_ATOM_WORDS.length; i += 1) {
        if (run.substr(index, SKU_ATOM_WORDS[i].length) === SKU_ATOM_WORDS[i]) { word = SKU_ATOM_WORDS[i]; break; }
      }
      if (word) {
        if (buffer) { out.push(buffer); buffer = ""; }
        out.push(word);
        index += word.length;
      } else {
        buffer += run.charAt(index);
        index += 1;
      }
    }
    if (buffer) { out.push(buffer); }
  }

  function skuNameAtoms(text) {
    var atoms = [];
    var pattern = /[A-Za-z0-9][A-Za-z0-9+._-]*|[\u4e00-\u9fa5]+/g;
    var match;
    while ((match = pattern.exec(String(text == null ? "" : text)))) {
      var token = match[0];
      if (/^[A-Za-z0-9]/.test(token)) { atoms.push(token.toLowerCase()); continue; }
      skuCjkAtoms(token, atoms);
    }
    return atoms.map(function (atom) {
      return atom.replace(SKU_ATOM_SUFFIX, "");
    }).filter(Boolean).sort();
  }

  function skuCoarseKey(row) {
    // 键用**原子集合**（排序后），这样 `Max纯电版` 与 `纯电版 650km 后驱Max`、`Pro版` 与 `Pro`、
    // `激光雷达 型` 与 `激光雷达型` 落在同一组；是否真合并交给 skuCompatible（价格/续航/动力/驱动）。
    // 原子是集合比较，仍然区分 `智驾版 550km 卓越型`（智驾+卓越）与 `550km 卓越型`（卓越），
    // 不会因为同价同续航把智驾/非智驾并掉。
    return [cleanText(row["车系"]), modelYear(row), skuEnergy(row), skuNameAtoms(skuTrim(row)).join("|")].join("|");
  }

  function skuEngineCompatible(a, b) {
    var ea = skuEngineParts(a), eb = skuEngineParts(b);
    if (!ea || !eb) { return true; }
    if (ea.size !== eb.size) { return false; }
    if (ea.letter && eb.letter && ea.letter !== eb.letter) { return false; }
    return true;
  }

  function skuCompatible(a, b, verifiedBatteryKwh, verifiedPair) {
    if (skuProviderConflict(a, b, verifiedPair) || !skuEngineCompatible(a, b)) { return false; }
    // Known conflicting hardware must not be swallowed by a name-only equivalence.
    var hardware = [
      ["电池容量(kWh)", "电池能量(kWh)"], ["电动机总功率(kW)"],
      ["激光雷达数量", "激光雷达数量(个)"], ["驱动电机数"]
    ];
    for (var h = 0; h < hardware.length; h += 1) {
      var values = [a, b].map(function (row) {
        var out = [];
        hardware[h].forEach(function (field) {
          var found = String(row[field] == null ? "" : row[field]).match(/\d+(?:\.\d+)?/g) || [];
          found.map(Number).forEach(function (n) { if ((h >= 2 ? n >= 0 : n > 0) && out.indexOf(n) === -1) { out.push(n); } });
        });
        return out;
      });
      if (values[0].length && values[1].length && !values[0].some(function (v) { return values[1].indexOf(v) !== -1; })) {
        var sameVerifiedBattery = h === 0 && Array.isArray(verifiedBatteryKwh) && verifiedBatteryKwh.length === 2 &&
          Math.abs(verifiedBatteryKwh[0] - verifiedBatteryKwh[1]) < 0.1 &&
          values[0].length === 1 && values[1].length === 1 &&
          values[0][0] === verifiedBatteryKwh[0] && values[1][0] === verifiedBatteryKwh[1];
        if (!sameVerifiedBattery) { return false; }
      }
    }
    var pa = skuPriceSet(a), pb = skuPriceSet(b);
    if (pa.length && pb.length) {
      var samePrice = pa.some(function (value) { return pb.indexOf(value) !== -1; });
      if (!samePrice) { return false; }
    }
    var ra = skuRangeSet(a), rb = skuRangeSet(b);
    if (verifiedPair === "catalog") {
      // The sparse catalog used a zero EV-range sentinel for unknown data.
      ra = ra.filter(function (value) { return value > 0; });
      rb = rb.filter(function (value) { return value > 0; });
    }
    if (ra.length && rb.length) {
      var common = ra.some(function (value) { return rb.indexOf(value) !== -1; });
      if (!common) { return false; }
    }
    var da = skuDrive(a), db = skuDrive(b);
    if (da && db && da !== db) { return false; }
    return true;
  }

  function skuCoarseProviderConflict(left, right) {
    var a = skuProviderIds(left), b = skuProviderIds(right);
    // Equal names and specifications cannot prove identity across disjoint providers.
    return skuProviderConflict(left, right, false) ||
      (a.some(Boolean) && b.some(Boolean) && !a.some(function (id, index) { return id && id === b[index]; }));
  }

  function clusterSkuRows(items) {
    // **完全链接**：一条行只有当它与目标簇里**现有每一条**都兼容时才并入。
    // 单链接并查集（原实现）会被桥接行串成大簇：实测 A(58.98万/2.0T)+B(缺价缺动力)+C(62.98万/2.4L)
    // 经 B 合成 1 行、C 静默消失（step 家族票 P1 的复现形状）。完全链接下 C 留在自己簇里，
    // 互斥的 SKU 不再被桥接行吞掉；偏向"漏合"而不是"误合"。
    if (items.length === 1) { return [items]; }
    var clusters = [];
    var exactByRow = new Map();
    var seenByProvider = new Map();
    var conflictingLinks = false;
    items.forEach(function (item) {
      var links = new Map();
      skuSourceLinks(item).forEach(function (link) {
        links.set(link.source, link.id);
        if (seenByProvider.has(link.source) && seenByProvider.get(link.source) !== link.id) {
          conflictingLinks = true;
        }
        seenByProvider.set(link.source, link.id);
      });
      exactByRow.set(item, links);
    });

    function compatible(left, right) {
      if (skuCoarseProviderConflict(left, right) || !skuCompatible(left, right)) { return false; }
      if (!conflictingLinks) { return true; }
      var rightLinks = exactByRow.get(right);
      for (var entry of exactByRow.get(left)) {
        if (rightLinks.has(entry[0]) && rightLinks.get(entry[0]) !== entry[1]) { return false; }
      }
      return true;
    }

    var ambiguousLinks = new Set();
    if (conflictingLinks) {
      // A different price, range or powertrain can rule out a competing trim
      // before its source ID is considered ambiguous.
      items.forEach(function (item) {
        var possible = new Map();
        for (var candidate of items) {
          if (candidate === item || !compatible(item, candidate)) { continue; }
          for (var entry of exactByRow.get(candidate)) {
            if (possible.has(entry[0]) && possible.get(entry[0]) !== entry[1]) {
              ambiguousLinks.add(item);
              return;
            }
            possible.set(entry[0], entry[1]);
          }
        }
      });
    }

    function sharedExactIdentity(left, right) {
      var rightLinks = exactByRow.get(right);
      for (var entry of exactByRow.get(left)) {
        if (rightLinks.get(entry[0]) === entry[1]) { return true; }
      }
      return false;
    }

    var qualified = items.filter(function (item) { return skuProviderIds(item).some(Boolean); });
    var ambiguous = qualified.some(function (left, i) {
      return qualified.slice(i + 1).some(function (right) { return skuCoarseProviderConflict(left, right); });
    });
    items.forEach(function (item) {
      for (var i = 0; i < clusters.length; i += 1) {
        if (ambiguous && (!skuProviderIds(item).some(Boolean) ||
            clusters[i].some(function (member) { return !skuProviderIds(member).some(Boolean); }))) { continue; }
        if (clusters[i].every(function (member) {
          // A shared source ID is required when multiple compatible trims
          // still compete for either of these records.
          return compatible(member, item) &&
            (!(ambiguousLinks.has(member) || ambiguousLinks.has(item)) || sharedExactIdentity(member, item));
        })) {
          clusters[i].push(item);
          return;
        }
      }
      clusters.push([item]);
    });
    return clusters;
  }

  function skuDisplayName(items) {
    var best = items[0];
    var bestScore = -1;
    items.forEach(function (row) {
      var name = String(row["车型名称"] || "");
      // 信息量优先：名字里带动力/续航的那条比只有前缀的更完整（E7 的 1.5T/230km 不能丢）。
      var score = cleanText(name).length
        + (/(\d+(?:\.\d+)?)\s*[TtLl](?![a-zA-Z])/.test(name) ? 20 : 0)
        + (/\d+(?:\.\d+)?\s*km/i.test(name) ? 20 : 0);
      if (score > bestScore) { bestScore = score; best = row; }
    });
    var text = String(best["车型名称"] || "").replace(SKU_SOURCE_PREFIX, "").trim();
    var year = modelYear(best);
    // 年款写法就地归一（26款 -> 2026款），不把车系/动力 token 挪位、也不硬塞没有的年款：
    // 车系列已单列；保留源名里的车系/配置顺序，避免改写展示语义和既有断言。
    text = text.replace(/(^|[\s（(])\s*(?:20\d{2}|\d{2})\s*款/, function (match, prefix) {
      return year ? prefix + year + "款" : match;
    });
    return text.replace(/\s+/g, " ").trim();
  }

  function typedEquipmentColumns() {
    var fields = [];
    (state.config.conditions || []).forEach(function (condition) {
      if (["remote_control", "remote_start", "city_navigation", "bluetooth_key"].indexOf(condition.id) !== -1) {
        fields = fields.concat(condition.fields || [], condition.genericFields || []);
      }
    });
    return new Set(fields.map(strictEquipmentKey));
  }

  var SKU_SOURCE_LINKS = Symbol("sku-source-links");
  var WIPER_MODE = "感应雨刷方式";
  var WIPER_FIELDS = new Set([WIPER_MODE, "感应雨刷功能", "雨量感应式雨刷"]);
  var RAIN_WIPER_MATCH = Symbol("available-rain-wiper");

  function wiperMode(text) {
    if (/^(?:雨量|雨水)感应(?:式)?(?:雨刷|雨刮)?$/.test(text)) { return "雨量感应式"; }
    if (/^(?:车速|速度)感应(?:式)?(?:雨刷|雨刮)?$/.test(text)) { return "车速感应式"; }
    return "";
  }

  function collectWiperValue(observations, field, value, subtype, rowSource) {
    var sources = atomicSources(rowSource);
    var splitMode = wiperMode(subtype || "") || String(subtype || "").trim();
    splitDisplaySegments(value).forEach(function (segment) {
      var prefix = /^(汽车之家|懂车帝|易车)\s*[:：]\s*/.exec(segment);
      var source = prefix ? prefix[1] : sources.length === 1 ? sources[0] : "";
      if (prefix) { segment = segment.slice(prefix[0].length); }
      var state = "standard";
      segment.split(/[/／、]/).forEach(function (part) {
        var text = part.trim();
        if (!text || /^[-－—]+$/.test(text)) { return; }
        var price = /\s*[（(]?\s*(暂无价格|\d+(?:\.\d+)?\s*元)\s*[）)]?$/.exec(text);
        if (price) { text = text.slice(0, price.index).trim(); }
        var denied = /^(?:不支持|未配备|无|否|×)/.test(text);
        var optional = /[○]|选配|选装/.test(text);
        if (denied || optional || /^(?:●|标配|支持)/.test(text)) {
          state = denied ? "absent" : optional ? "optional" : "standard";
        }
        var body = text.replace(/^(?:●|○|不支持|未配备|无|否|×|选配|选装|标配|支持)\s*/, "")
          .replace(/[（(](?:标配|选装|选配)[）)]$/, "").trim();
        var mode = splitMode || wiperMode(body);
        var marker = /^(?:●|○|标配|标准配置|支持|具备|是|有|不支持|未配备|无|否|×|选装|选配)$/.test(text);
        if (splitMode && !marker && !wiperMode(body)) { return; }
        if (!mode && !marker && body !== "感应方式未注明" && body !== "感应雨刷") { mode = body || text; }
        // Dongchedi's native field asks specifically about rain. The old general
        // header mapping also placed AutoHome/Yiche presence flags in this field.
        if (!mode && marker && field === "雨量感应式雨刷" && source === "懂车帝") { mode = "雨量感应式"; }
        observations.push({ source: source, mode: mode, state: state, price: price ? price[1] : "" });
      });
    });
  }

  function hasRainWiper(observations) {
    return observations.some(function (v) { return v.mode === "雨量感应式" && v.state !== "absent"; }) &&
      !observations.some(function (v) { return (!v.mode || v.mode === "雨量感应式") && v.state === "absent"; });
  }

  function setWiperDisplay(row, observations) {
    if (!observations.length) { return; }
    var values = observations.filter(function (v) {
      return v.mode || v.price || v.state !== "standard" || !observations.some(function (other) {
        return other.source === v.source && isObservedColumnSegment(other.mode) && other.state === "standard";
      });
    });
    var sources = new Set(values.map(function (v) { return v.source; }));
    var labels = values.map(function (v) {
      var label = v.mode || (v.state === "absent" ? "感应雨刷" : "感应方式未注明");
      if (v.price) { label += "（" + v.price + "）"; }
      return v.state === "optional" ? "选配 " + label : v.state === "absent" ? "不支持" + label : label;
    });
    var scoped = sources.size > 1 && new Set(labels).size > 1;
    row[WIPER_MODE] = Array.from(new Set(values.map(function (v, i) {
      return scoped && v.source ? v.source + ":" + labels[i] : labels[i];
    }))).join("|");
    row[RAIN_WIPER_MATCH] = hasRainWiper(observations);
  }

  function seriesOnlySources(value) {
    var series = new Set(), sku = new Set();
    var text = String(value || "");
    if (text.indexOf("车系级") === -1) { return series; }
    text.split(/[+＋/／|｜、,，;；]+/).forEach(function (part) {
      var match = /^(?:仅)?(汽车之家|懂车帝|易车)(?:\s*[(（]\s*(车系级)\s*[)）])?$/.exec(part.trim());
      if (match) { (match[2] ? series : sku).add(match[1]); }
    });
    sku.forEach(function (source) { series.delete(source); });
    return series;
  }

  function matchesLegacyYicheQuote(row, pair) {
    if (!pair.yicheLegacySource || row["数据来源"] !== pair.yicheLegacySource ||
        String(row["车系ID"]) !== pair.legacyObservationSeriesId || skuEnergy(row) !== pair.energy) { return false; }
    var dates = splitDisplaySegments(row["上市时间"]).filter(function (part) { return /^易车\s*[:：]/.test(part); });
    var prices = skuPriceSet(row);
    var plannedMonth = listingYearMonth(pair.listingMonth);
    if (dates.length !== 1 || !plannedMonth || plannedMonth !== listingYearMonth(dates[0]) ||
        prices.length !== 1 || prices[0] !== pair.msrp) { return false; }
    var range = parseMeasurementValues(row["纯电续航(km)"], true) || [];
    return range.length === 1 && range[0].standard === "CLTC" && Number(range[0].number) === pair.rangeKm &&
      [["座位数(个)", pair.seats], ["轴距(mm)", pair.wheelbaseMm], ["电动机总功率(kW)", pair.motorKw]].every(function (fact) {
        return Number.isFinite(fact[1]) && fact[1] > 0 &&
          withinNumericBounds(numericObservations(fact[0], row[fact[0]]), { min: fact[1], max: fact[1] });
      });
  }

  function verifiedYicheQuoteLink(row, id, sources) {
    if (!id || sources.indexOf("易车") === -1) { return ""; }
    var independent = sources.length === 1;
    var urls = new Set();
    (state.config.verifiedCatalogSkuPairs || []).forEach(function (pair) {
      if (!pair.yicheUrl || pair.yicheId !== id || row["品牌"] !== pair.brand || row["车系"] !== pair.yicheSeries ||
          row["车型名称"] !== pair.yicheName || modelYear(row) !== pair.modelYear ||
          (!independent && !matchesLegacyYicheQuote(row, pair))) { return; }
      var quote = /^https:\/\/(?:dealer\.yiche\.com\/[1-9]\d*\/price_detail\/|dealer\.m\.yiche\.com\/d[1-9]\d*\/price_detail_)([1-9]\d{0,11})\.html(?:\?leads_source=[a-z0-9]+)?$/.exec(pair.yicheUrl);
      if (quote && quote[1] === id) { urls.add(pair.yicheUrl); }
    });
    return urls.size === 1 ? Array.from(urls)[0] : "";
  }

  function mergeYicheSkuSlugs(archived, additions) {
    var result = Object.create(null);
    if (archived && typeof archived === "object" && !Array.isArray(archived)) {
      Object.assign(result, archived);
    }
    if (!additions || typeof additions !== "object" || Array.isArray(additions)) return result;
    Object.keys(additions).forEach(function (key) {
      var slug = additions[key];
      if (/^[^|]{1,100}\|[^|]{1,100}$/.test(key)
          && !Object.prototype.hasOwnProperty.call(result, key)
          && typeof slug === "string" && /^[a-z][a-z0-9-]*$/.test(slug)) {
        result[key] = slug;
      }
    });
    return result;
  }

  function skuSourceLinks(row) {
    var sources = atomicSources(row["数据来源"]);
    var seriesOnly = seriesOnlySources(row["数据来源"]);
    var links = [];
    function recordedId(current, legacy, fallback, verifyFallback) {
      var ids = new Set([current, legacy].map(skuSourceId).filter(Boolean));
      var generic = skuSourceId(fallback);
      if (verifyFallback && generic) { ids.add(generic); }
      return ids.size > 1 ? null : Array.from(ids)[0] || generic;
    }
    function add(source, id, url) {
      if (!seriesOnly.has(source)) { links.push({ source: source, id: id, url: url }); }
    }
    var dcd = recordedId(row["车款ID_懂车帝"], row["懂车帝车型ID"], "");
    if (dcd) { add("懂车帝", dcd, "https://www.dongchedi.com/auto/params-carIds-" + dcd); }
    var autohomeFallback = sources.indexOf("汽车之家") !== -1 && sources.indexOf("易车") === -1 ? row["车款ID"] : "";
    var autohome = recordedId(row["车款ID_汽车之家"], row["汽车之家车款ID"], autohomeFallback, sources.length === 1);
    if (autohome) { add("汽车之家", autohome, "https://car.autohome.com.cn/config/spec/" + autohome + ".html"); }

    var yicheFallback = sources.length === 1 && sources[0] === "易车" ? row["车款ID"] : "";
    var yiche = recordedId(row["车款ID_易车"], row["易车车型ID"], yicheFallback, sources.length === 1);
    var yicheUrl = String(row["易车车型链接"] || "").trim();
    var exact = /^https:\/\/car\.yiche\.com\/[a-z][a-z0-9-]*\/m([1-9][0-9]{0,11})(?:\/peizhi)?\/$/.exec(yicheUrl);
    if (yiche !== null && exact && (!yiche || exact[1] === yiche) && sources.indexOf("易车") !== -1) {
      add("易车", exact[1], yicheUrl);
    } else if (yiche && !exact) {
      var brand = String(row["品牌"] || "").trim().replace(/[·・]新能源$/, "");
      var key = brand + "|" + String(row["车系"] || "").trim();
      var slug = state.yicheSkuSlugs[key];
      if (typeof slug === "string" && /^[a-z][a-z0-9-]*$/.test(slug)) {
        add("易车", yiche, "https://car.yiche.com/" + slug + "/m" + yiche + "/peizhi/");
      } else {
        var quote = verifiedYicheQuoteLink(row, yiche, sources);
        if (quote) { add("易车", yiche, quote); }
      }
    } else if (yiche === "" && !exact && sources.indexOf("易车") !== -1) {
      var legacyId = skuSourceId(row["车款ID"]);
      var verifiedQuote = verifiedYicheQuoteLink(row, legacyId, sources);
      if (verifiedQuote) { add("易车", legacyId, verifiedQuote); }
    }
    return links;
  }

  var SOURCE_SALE_STATUS_COLUMNS = ["上市状态_汽车之家", "上市状态_懂车帝", "上市状态_易车",
    "易车上市状态", "销售状态", "在售状态"];

  // Original objects stay outside the display schema; never attribute a mixed
  // row to individual providers unless a value carries an explicit label.
  var SKU_INPUTS = Symbol("sku-inputs");
  var AUDIT = Symbol("field-evidence");
  var OWNER_TERMS = {
    "电池组质保": "首任车主电池组质保",
    "三电系统质保": "三电首任车主质保政策",
    "整车质保": "首任车主质保政策",
    "电驱系统质保": "首任车主电驱系统质保",
    "电控系统质保": "首任车主电控系统质保"
  };

  var CORE_WARRANTY="核心零部件质保";

  // Compare plan membership, not duration alone. A fixed warranty cannot
  // replace a set of terms from which the purchaser must choose.
  function reconcileWarrantyTerms(column, row, facts, notes) {
    if (facts.length<2) { return false; }
    var policies=facts.map(f=>warrantyText(f.text).normalize("NFKC").replace(/\s+/g,"")
      .replace(/,责任免除条款以官方为准$/,"(责任免除条款以官方为准)"));
    var hasNotice=policies.map(v=>v.endsWith("(责任免除条款以官方为准)"));
    var terms=policies.map(v=>v.replace(/\(责任免除条款以官方为准\)$/,""));
    var result="", basis="";
    if (terms.some(v=>/^可选:/.test(v))) {
      var plans=terms.map(v=>v.replace(/^可选:/,"").split("/"));
      if (plans.some(p=>p.length<2 || new Set(p).size!==p.length ||
          !p.every(t=>/^\d+年或\d+(?:\.\d+)?万公里$/.test(t)))) { return false; }
      var signature=plans[0].slice().sort().join("|");
      if (!plans.every(p=>p.slice().sort().join("|")===signature)) { return false; }
      result="可选："+plans[0].join(" / ");
      basis="全部可选期限和里程逐项一致";
    } else if (Object.values(OWNER_TERMS).includes(column)) {
      var labels=terms.map(v=>v.replace(/^首任车主/,"")
        .replace(/^非营运车:终身质保\(年行驶里程≤(\d+(?:\.\d+)?)万公里\)$/,"终身质保(非营运车年行驶里程≤$1万公里)")
        .replace(/^不限年限\/(?:不限)?里程$/,"终身质保")
        .replace(/^(\d+年不限(?:里程|公里))质保$/,"$1").replace(/不限公里$/,"不限里程"));
      var precise=new Set(labels.filter(v=>v!=="终身质保"));
      if (!precise.size) {
        result="首任车主终身质保";
      } else if (precise.size===1) {
        var detail=precise.values().next().value;
        if (/^\d+年不限里程$/.test(detail) && labels.every(v=>v===detail)) {
          result="首任车主"+detail;
        } else if (labels.includes("终身质保") &&
            /^终身质保(?:\/非营运|\(非营运车年行驶里程≤\d+(?:\.\d+)?万公里\))$/.test(detail) &&
            !(detail.includes("年行驶") && terms.some(v=>/不限里程/.test(v)))) {
          result="首任车主"+detail;
          basis="在首任车主范围内保留来源明确写出的适用限制";
        }
      }
      if (!basis && result) { basis="相同首任车主期限和里程，保留免责说明"; }
    }
    if (!result || new Set(facts.map(f=>f.text)).size<2) { return false; }
    if (!terms.some(v=>v.startsWith("首任车主"))) { result=result.replace(/^首任车主/,""); }
    if (hasNotice.some(Boolean)) { result+="（责任免除条款以官方为准）"; }
    notes.set(column,{column,facts,status:"同范围质保已核对",
      resolution:{kind:"warranty",value:result,previous:row[column],basis}});
    row[column]=result;
    return true;
  }

  function scopedWarranty(column, value, emit) {
    splitDisplaySegments(value).forEach(function (part) {
      var source = /^(汽车之家|懂车帝|易车)\s*[:：]/.exec(part);
      var body = warrantyText(stripSourceSegmentPrefix(part));
      var owner = OWNER_TERMS[column];
      if (!isObservedColumnSegment(body) || /^[●○]$/.test(body)) { return; }
      function add(key, term) { emit(key, source ? source[1] : "", term.trim()); }
      if (owner && /^首任车主/.test(body)) { add(owner, body); return; }
      // A parts-only maximum cannot establish the vehicle warranty.
      if (column==="整车质保" && /^(?:至高|最高)?\d+年或\d+(?:\.\d+)?万公里[（(]核心零部件[）)]/.test(body)) {
        add(CORE_WARRANTY,body.replace(/[（(]核心零部件[）)]/,""));
        return;
      }
      var pair = owner && /^(\d+年或[\d.]+万公里)\s*[（(](首任车主.+)[）)]$/.exec(body);
      if (pair) { add(column, pair[1]); add(owner, pair[2]); return; }
      add(column, body);
    });
  }

  // China catalogue conventions. A generic term may be less specific than a
  // trim-level measurement. It must not overrule different detailed reports.
  function marketFact(column, v) {
    if (column === "厂商") { return v.replace(/\s+/g, "").replace(/[·・]新能源(?=\(进口\)|$)/g, ""); }
    if (column === "燃油标号") { return v.replace(/^(\d+)\s*(?:#|号)(?:汽油)?$/, "$1号"); }
    if (/悬挂形式$/.test(column)) {
      return v.replace(/悬挂/g,"悬架").replace("扭转梁","扭力梁").replace(/双球头/g,"双球节")
        .replace(/^纵臂扭力梁式非独立悬架$/, "扭力梁式非独立悬架")
        .replace(/^多连杆非独立悬架$/, "多连杆式非独立悬架")
        .replace(/^双横臂螺旋弹簧独立悬架$/, "双横臂式独立悬架")
        .replace(/^双球节麦弗逊独立悬架$/, "双球节麦弗逊式独立悬架")
        .replace(/^螺旋弹簧独立悬架$/, "螺旋弹簧式独立悬架");
    }
    if (column === "中控彩色屏幕") { return v.replace("触控式","触控"); }
    if (column === "变速箱类型" && /^(?:电动车单速变速箱|固定齿比(?:变速箱)?)$/.test(v)) { return "固定齿比变速箱"; }
    if (column === "变速箱描述") { return v.replace(/(\d+)档/g, "$1挡"); }
    if (column === "中央差速器结构") { return v.replace(/式?(?:中央)?差速器$/, ""); }
    if (column === "语音助手唤醒词") { return v.replace(/[，,\s]/g, ""); }
    if (column === "电机类型") {
      return v.replace(/\s+/g, "").replace(/(永磁|交流|感应)\/(同步|异步)/g, "$1$2").replace(/\/(?=后)/g, "");
    }
    if (/^(?:手机无线充电|安全带未系提醒|多层隔音玻璃|无钥匙进入|无钥匙进入范围|车窗一键升降|前\/后扶手|中央安全气囊|电动吸合车门)$/.test(column)) {
      return v.replace(/^第一排$/, "前排").replace(/^(?:主驾驶位|主驾)$/, "驾驶位");
    }
    if (column === "车内化妆镜") {
      return v.replace(/^(主|副)(?:驾驶位?|驾位?|驾化妆镜|化妆镜)(?=\+|$)/, "$1驾驶位");
    }
    if (column === "变速箱类型") {
      var cvt=/^(?:CVT无级变速(?:箱)?\(模拟(\d+)挡\)|(\d+)挡\s*无级变速(?:箱)?\(CVT\))$/i.exec(v);
      if (cvt) { return "CVT模拟"+(cvt[1] || cvt[2])+"挡"; }
      if (/^CVT无级变速(?:箱)?$/i.test(v)) { return "无级变速(CVT)"; }
      return v.replace(/^(手自一体|自动|干式双离合|湿式双离合|电子无级变速|无级变速|混合动力专用)(?:变速箱|箱)?\((E-CVT|AT|CVT|DCT|DHT)\)$/i,"$1($2)");
    }
    if (column === "车载智能系统") { return v.toLowerCase().replace(/\s+/g,""); }
    if (column === "语音分区域唤醒识别") { return v.replace(/([单双两三四五六])音区$/, "$1区域"); }
    if (column === "膝部气囊") { return v.replace(/(主驾|副驾)膝部气囊$/,"$1"); }
    if (column === "感应雨刷方式") { return v.replace(/^速度感应/, "车速感应"); }
    if (column === "手机互联映射") { return phoneLinkLabel(v).replace(/\s+/g,""); }
    if (column === AUDIO_BRAND) { return canonicalAudioBrand(v); }
    if (column === "备胎") { return v.replace(/^仅补胎工具$/, "补胎工具"); }
    if (column === "可变悬架功能") { return v.replace(/^(?:悬架)?(软硬|高低)(?:调节)?$/, "$1调节"); }
    if (column === "辅助驾驶级别") { return v.replace(/^(L\d)级$/, "$1"); }
    if (column === "辅助驾驶系统") {
      return v.replace(/\.\s+/g, ".").replace(/([\u4e00-\u9fff])-(?=[\u4e00-\u9fff])/g, "$1")
        .replace(/^华为乾[崑坤](?:智驾)?\s*ADS$/i,"HUAWEI ADS")
        .replace(/^HUAWEI\s*ADS$/i,"HUAWEI ADS");
    }
    if (/^(?:辅助驾驶芯片|车载智能芯片)$/.test(column)) {
      return v.replace(/\s+/g,"").replace(/^(\d+)颗(.+)$/,"$2*$1")
        .replace(/[龍龙][鷹鹰]一号/g,"龙鹰一号").replace(/(?:英伟达|NVIDIA)(?:DRIVE)?/ig,"英伟达").replace(/Orin-X/ig,"OrinX")
        .replace(/^高通SA(\d+[A-Z]?)(?=\*\d+$|$)/i,"高通骁龙$1").replace(/^(地平线)?征程J(6[A-Z])(?=\*\d+$|$)/i,"$1征程$2")
        .replace(/^(?:高通)?(?:骁龙)?(?:SA)?8155P?(?=\*\d+$|$)/i, column === "车载智能芯片" ? "高通骁龙8155P" : "$&");
    }
    if (column === "电池类型") { return v.replace(/^镍钴锰(?:酸锂)?电池$/, "镍钴锰酸锂电池"); }
    if (column === "备胎放置方式") { return v === "隐藏式" ? "后备厢内" : v; }
    if (column === "前方感知摄像头") { return v.replace(/^单目\s*[x×*]\s*3$/i, "三目"); }
    if (column === "零重力座椅") { return v.replace(/[（()）]/g, "").replace(/^(主|副)驾$/, "$1驾驶"); }
    if (column === "行李舱容积(L)") { return v.replace(/(\d)\s*[~～至—–]\s*(?=\d)/g, "$1-"); }
    if (/分辨率/.test(column)) { return v.replace(/(\d)\s*[×X*]\s*(?=\d)/g, "$1x").replace(/^(\d{4})(\d{4})$/, "$1x$2"); }
    if (column === "激光雷达型号") { return v.replace(/^(RS-LiDAR)\s+(?=[A-Z])/i, "$1-"); }
    if (/转速/.test(column)) { return v.replace(/(\d)\s*[~～至]\s*(?=\d)/g,"$1-"); }
    if (/^(?:快充|慢充)电量\(%\)$/.test(column)) {
      return v.replace(/\s*%\s*/g, "").replace(/[~～至–—]/g, "-");
    }
    if (/^(?:最大功率|发动机最大功率)\(kW\)$/i.test(column)) {
      var power = /^([\d.]+)(?:kW)?\s*\(([\d.]+)Ps\)$/i.exec(v);
      if (power && Math.abs(Number(power[1]) * 1.35962 - Number(power[2])) <= 1) { return canonicalDecimal(power[1]); }
    }
    var num = /^(\d+(?:\.\d+)?)\s*([a-zA-Z个英寸吋万米线°]+)?$/.exec(v);
    if (!num) { return null; }
    var unit = (num[2] || "").toLowerCase();
    if (/屏幕尺寸|HUD抬头尺寸/.test(column) && ["英寸","吋","in",""].includes(unit) ||
        /功率/.test(column) && (unit === "w" || unit === "kw") && column.toLowerCase().endsWith("(" + unit + ")") ||
        /^(?:手机无线充电功率|USB\/Type-C最大充电功率)$/.test(column) && ["w",""].includes(unit) ||
        /最大探测距离|反射率探测距离|最小转弯半径/.test(column) && ["米","m",""].includes(unit) ||
        /数量(?:\(个\))?$/.test(column) && ["个",""].includes(unit) ||
        /激光雷达线数/.test(column) && ["线",""].includes(unit) ||
        /像素密度/.test(column) && ["ppi",""].includes(unit)) { return canonicalDecimal(num[1]); }
    return null;
  }

  function comparableDetail(column, keys) {
    if (keys.length !== 2) { return ""; }
    var pairs = {
      "车内氛围灯": ["多色", /^(?:[2-9]|\d{2,})万?色$/],
      "变速箱类型": ["无级变速(CVT)", /^CVT模拟\d+挡$/],
      "车载智能系统": ["hondaconnect", /^hondaconnect\d+(?:\.\d+)?$/],
      "天窗类型": ["不可开启全景天窗", /^分段式不可开启全景天窗$/],
      "方向盘材质": ["皮质", /^(?:真皮|仿皮|超纤皮)$/],
      "座椅材质": ["皮质", /^(?:真皮|仿皮|超纤皮)$/],
      "激光雷达型号": ["M2", /^RS-LiDAR-M2$/i],
      "前制动器类型": ["盘式", /^(?:实心|通风|陶瓷通风)盘式$/],
      "后制动器类型": ["盘式", /^(?:实心|通风|陶瓷通风)盘式$/],
      "缸盖材料": ["铝", /^铝合金$/],
      "前悬挂形式": ["多连杆式独立悬架", /^[三四五六]连杆式独立悬架$/],
      "后悬挂形式": ["多连杆式独立悬架", /^[三四五六]连杆式独立悬架$/],
      "后排座椅放倒": ["比例放倒", /^\d+(?::\d+){1,2}$/]
    };
    var pair = pairs[column];
    if (Array.isArray(pair) && keys.includes(pair[0])) { var pm = keys.find(k => pair[1].test(k)); if (pm) { return pm; } }
    if (column === "电芯品牌") {
      return keys.find(k => {
        var match = /^([^()]+)\(([^()]+)\)$/.exec(k);
        return match && (keys.includes(match[1]) || keys.includes(match[2]));
      }) || "";
    }
    if (["安全带未系提醒", "手机无线充电", "无钥匙进入"].includes(column) && keys.includes("●")) {
      return keys.find(k => /^(前排|全车|主驾驶位|主驾|驾驶位)$/.test(k)) || "";
    }
    if (column === "电机类型" && keys.includes("永磁") && keys.includes("永磁同步")) { return "永磁同步"; }
    if (column === "天窗类型") {
      if (keys.includes("分段式不可开启天窗") && keys.includes("分段式不可开启全景天窗")) { return "分段式不可开启全景天窗"; }
      if (keys.includes("不可开启全景天窗") && keys.includes("分段式不可开启天窗")) { return "分段式不可开启天窗"; }
      if (keys.includes("不可开启全景天窗") && keys.includes("全景天幕")) { return "不可开启全景天窗"; }
      if (keys.includes("全景天幕") && keys.includes("分段式不可开启天窗")) { return "分段式不可开启天窗"; }
      if (keys.includes("分段式电动天窗") && keys.includes("分段式可开启全景天窗")) { return "分段式可开启全景天窗"; }
      if (keys.includes("电动天窗") && keys.includes("单天窗")) { return "单天窗"; }
      if (keys.includes("不可开启全景天窗") && keys.includes("不可开启天窗")) { return "不可开启全景天窗"; }
      if (keys.includes("全景天窗") && keys.includes("可开启全景天窗")) { return "可开启全景天窗"; }
    }
    if (column === "电池类型" && keys.includes("锂离子电池")) {
      return keys.find(k => /^(磷酸铁锂|三元锂|磷酸锰铁锂)电池$/.test(k)) || "";
    }
    if (column === "电池类型" && keys.includes("三元锂电池") && keys.includes("镍钴锰酸锂电池")) {
      return "镍钴锰酸锂电池";
    }
    if (column === "变速箱类型") {
      if (keys.includes("混合动力专用(DHT)")) {
        var dht = keys.find(k => /^\d+挡DHT$/i.test(k));
        if (dht) { return dht; }
      }
      if (keys.includes("自动(AT)") && keys.includes("手自一体(AT)")) { return "手自一体(AT)"; }
      if (keys.includes("机械式自动变速箱(AMT)")) {
        var amt = keys.find(k => /^AMT\(组合\d+挡\)$/i.test(k));
        if (amt) { return amt; }
      }
    }
    if (column === "换挡形式" && keys.includes("电子怀挡换挡") && keys.includes("旋钮式电子怀挡")) {
      return "旋钮式电子怀挡";
    }
    if (column === "行李舱容积(L)") {
      var singleVol = keys.find(k => /^\d+$/.test(k));
      var rangeVol = keys.find(k => /^\d+-\d+$/.test(k));
      if (singleVol && rangeVol) {
        var bounds = rangeVol.split("-");
        if (bounds[0] === singleVol && Number(bounds[1]) > Number(bounds[0])) { return rangeVol; }
      }
    }
    if (column === "发动机特有技术") {
      var abbr = keys.find(k => /^[A-Za-z][A-Za-z0-9\-]{2,15}$/.test(k));
      if (abbr) {
        var fullTech = keys.find(k => k !== abbr && k.startsWith(abbr) && /^[\u4e00-\u9fff]/.test(k.slice(abbr.length)));
        if (fullTech) { return fullTech; }
      }
      var techParts = keys.map(k => Array.from(new Set(k.split(/[，,、]/).map(s => s.trim()).filter(Boolean))));
      if (techParts[0].length && techParts[1].length && techParts[0].length !== techParts[1].length) {
        var smaller = techParts[0].length < techParts[1].length ? 0 : 1;
        var larger = 1 - smaller;
        if (techParts[smaller].every(tok => techParts[larger].includes(tok))) { return keys[larger]; }
      }
    }
    if (column === "USB/Type-C接口数量") {
      var bareLoc = keys.find(k => /^(?:前排|后排|第一排|第二排|第三排)$/.test(k));
      if (bareLoc) {
        var withCount = keys.find(k => k !== bareLoc && k.startsWith(bareLoc) && /^\d+个$/.test(k.slice(bareLoc.length)));
        if (withCount) { return withCount; }
      }
    }
    if (column === "方向盘调节") {
      var bare = keys.find(k => /^(?:上下(?:\+前后)?|前后(?:\+上下)?)(?:调节)?$/.test(k));
      if (bare) {
        var dir = bare.replace(/调节$/, "");
        var full = keys.find(k => k !== bare && (k === "手动" + dir + "调节" || k === "电动" + dir + "调节"));
        if (full) { return full; }
      }
    }
    return "";
  }

  // A unit may belong to the source header or to each observation. Match the
  // entire token before comparing; a missing pixel scale is not a declaration.
  function scopedMeasurement(column, fact) {
    var text=fact.text.normalize("NFKC").trim();
    var header=fact.raw.split(" · ")[0].normalize("NFKC");
    if (/^(?:前方感知|环视|环境感知)摄像头像素$/.test(column)) {
      var pixel=/^(\d+(?:\.\d+)?)\s*(万(?:像素)?)?$/.exec(text);
      if (!pixel || (!pixel[2] && !/摄像头像素(?:\[万\]|\(万\))$/.test(header))) { return null; }
      return [["",canonicalDecimal(pixel[1])+"万"]];
    }
    if (column==="VTOL最大对外放电功率") {
      if (/VTOV|对车|直流/i.test(header)) { return null; }
      var kw=/^(\d+(?:\.\d+)?)\s*(?:kW|千瓦)?$/i.exec(text);
      return kw ? [["",canonicalDecimal(kw[1])+"kW"]] : null;
    }
    var result=[];
    for (var part of text.split(/\s*\/\s*/)) {
      var reading=/^(前排|后排|第一排|第二排|第三排)?\s*(\d+(?:\.\d+)?)\s*(?:W|瓦)?$/i.exec(part);
      if (!reading) { return null; }
      result.push([reading[1] || "",canonicalDecimal(reading[2])+"W"]);
    }
    return result;
  }

  function reconcileMeasurementScopes(row,column,facts,notes) {
    if (!/^(?:手机无线充电功率|USB\/Type-C最大充电功率|VTOL最大对外放电功率|(?:前方感知|环视|环境感知)摄像头像素)$/.test(column)) { return false; }
    if (facts.length<2 || /[○◯×]|选装|选配/.test(String(row[column]))) { return false; }
    var scopes=new Map(), names=new Set();
    for (var fact of facts) {
      if (/^(?:●|支持|标配|标准配置)$/.test(fact.text.trim())) { continue; }
      var group=scopedMeasurement(column,fact);
      if (!group) { return false; }
      names.add(fact.text);
      for (var [location,amount] of group) {
        if (scopes.has(location) && scopes.get(location)!==amount) { return false; }
        scopes.set(location,amount);
      }
    }
    if (names.size<2) { return false; }
    var generic=scopes.get("");
    if (generic && scopes.size>1) {
      var distinct=Array.from(new Set(scopes.values()));
      // A port-specific lower rating does not contradict an explicitly
      // declared maximum. Never infer the location from the amount alone.
      if (distinct.length>1 && (column!=="USB/Type-C最大充电功率" ||
          distinct.some(v=>parseFloat(v)>parseFloat(generic)))) { return false; }
      if (!Array.from(scopes).some(([key,v])=>key && v===generic)) { return false; }
      scopes.delete("");
    }
    var order=["","前排","第一排","后排","第二排","第三排"];
    var parts=order.filter(k=>scopes.has(k)).map(k=>k+scopes.get(k));
    var value=parts.join("|");
    if (!value) { return false; }
    var aliases=[];
    for (var name of names) {
      var measurements=scopedMeasurement(column,facts.find(f=>f.text===name));
      if (measurements.length!==1) { continue; }
      var [place,reading]=measurements[0];
      var replacement=parts.find(p=>place ? p===place+reading : p.replace(/^(?:前排|后排|第[一二三]排)/,"")===reading);
      if (replacement && replacement!==name) { aliases.push([name,replacement]); }
    }
    notes.set(column,{column,facts,aliases,status:"单位与位置已核对",presentation:parts,
      resolution:{kind:"measurement",previous:row[column],value}});
    row[column]=value;
    return true;
  }

  // Bind each duration to a complete charging window from the same input
  // record. Keep reported precision in integer ticks of 1/100000 minute.
  function chargeDuration(raw, hours) {
    var match=/^(\d{1,3})(?:\.(\d{1,5}))?$/.exec(raw);
    if (!match) { return null; }
    var decimals=match[2] || "";
    var scale=hours ? 60 : 1;
    var ticks=Number(match[1]+decimals.padEnd(5,"0"))*scale;
    if (!ticks || ticks>60000000) { return null; }
    // The feeds omit trailing zeros. Never treat 0.2 h as a six-minute
    // tolerance. A coarser value must round correctly to at least 0.01 h.
    var step=scale*10**(5-Math.max(hours ? 2 : 0,decimals.length));
    return {raw,ticks,step};
  }

  function reconcileChargeWindows(row,items,notes,aliases) {
    var hour="快充时间[h]", minute="快充时间[min]", range="快充电量(%)";
    if (![hour,minute].some(k=>flagged(notes.get(k)))) { return; }
    var groups=new Map(), windows=new Set(), reported=new Map([[hour,new Set()],[minute,new Set()]]);
    for (var item of items) {
      var spans=new Set(), readings=[];
      for (var name of Object.keys(item)) {
        var column=aliases[name] || VERIFIED_SPELLING_ALIASES[name] || name;
        if (column!==hour && column!==minute && column!==range) { continue; }
        var value=String(item[name] ?? "").trim();
        if (!isObservedColumnSegment(value)) { continue; }
        // A pair of source-prefixed or already flattened lists cannot be
        // joined by position, even when they have equal lengths.
        if (column===range) {
          var match=/^(\d{1,2})%?\s*[-~至–—]\s*(\d{1,3})%?$/.exec(value);
          if (!match || +match[1]>=+match[2] || +match[2]>100) { return; }
          spans.add(Number(match[1])+"-"+Number(match[2]));
        } else {
          if (name==="快充时间") { return; }
          var point=chargeDuration(value,column===hour);
          if (!point) { return; }
          readings.push({column,point});
        }
      }
      if (spans.size>1 || (readings.length && spans.size!==1)) { return; }
      if (!spans.size) { continue; }
      var scope=spans.values().next().value;
      windows.add(scope);
      if (!readings.length) { continue; }
      if (!groups.has(scope)) { groups.set(scope,{[hour]:[],[minute]:[]}); }
      for (var entry of readings) {
        groups.get(scope)[entry.column].push(entry.point);
        reported.get(entry.column).add(entry.point.ticks);
      }
    }
    if (!groups.size || groups.size!==windows.size) { return; }
    for (var key of [hour,minute]) {
      var note=notes.get(key);
      if (note && !note.facts.every(f=>reported.get(key).has(chargeDuration(f.text,key===hour)?.ticks))) { return; }
    }
    var shown=splitDisplaySegments(row[range]).map(stripSourceSegmentPrefix);
    if (shown.length!==windows.size || !shown.every(v=>windows.has(v))) { return; }
    var records=[];
    for (var [window,units] of groups) {
      var points=units[hour].concat(units[minute]);
      var precise=points.reduce((best,p)=>p.step<best.step ? p : best);
      if (!(Math.max.apply(null, points.map(p => 2 * p.ticks - p.step)) < Math.min.apply(null, points.map(p => 2 * p.ticks + p.step)))) { return; }
      if (groups.size===1 && (!units[hour].length || !units[minute].length)) { return; }
      var record={window};
      for (var field of [hour,minute]) {
        if (!units[field].length) { continue; }
        // Display only a value actually published in this unit.
        var detail=units[field].reduce((best,p)=>p.step<best.step ? p : best);
        record[field]=canonicalDecimal(detail.raw);
      }
      records.push(record);
    }
    var separate=records.length>1;
    for (var key of [hour,minute,range]) {
      var note=notes.get(key);
      if (!separate && !flagged(note)) { continue; }
      var list=records.filter(r=>key===range || r[key]);
      if (!list.length) { continue; }
      var values=Array.from(new Set(list.map(r=>key===range ? r.window : r[key])));
      var value=values.join("|");
      var observations=note?.facts || [];
      if (!observations.length && row[key]!=null) {
        observations=[{source:"原始记录",text:String(row[key]),raw:key+" · "+row[key]}];
      }
      var next={...note,column:key,facts:observations,status:separate ? "充电区间分列" : "时间精度已核对"};
      next.resolution={kind:"charge",previous:row[key],value,records};
      if (separate) {
        next.presentation=list.map(r=>r.window.replace("-","%–")+"%"+(key===range ? "" : "："+r[key]));
      }
      row[key]=value;
      notes.set(key,next);
    }
  }

  function chargeReports(column, row, facts, notes) {
    var byValue = new Map();
    for (var fact of facts) {
      var value = marketFact(column, fact.text.normalize("NFKC"));
      var match = /^(\d{1,3})(?:-(\d{1,3}))?$/.exec(value);
      if (!match || +match[1] > 100 || (match[2] && (+match[1] >= +match[2] || +match[2] > 100))) { return false; }
      byValue.set(value, match[2] || match[1]);
    }
    var ranges = Array.from(byValue.keys()).filter(v => v.includes("-"));
    var singles = Array.from(byValue.keys()).filter(v => !v.includes("-"));
    var conflict = ranges.length > 1 || new Set(byValue.values()).size > 1;
    var display = ranges.concat(singles.filter(v => !ranges.some(r => byValue.get(r) === v)));
    row[column] = display.join("|");
    var known = facts.every(f => f.source !== "来源未细分") && new Set(facts.map(f => f.source)).size > 1;
    notes.set(column, {column, facts, status: conflict ? (known ? "冲突" : "差异待核") :
      (singles.length && ranges.length ? "终点相同，单值未注明起点" : "原始记录")});
    return true;
  }

  function factKey(column, value) {
    var v = String(value).normalize("NFKC").trim();
    if (/^(?:●|标配|有|支持|是|标准配置)$/.test(v)) { return "●"; }
    if (/^(?:选装|选配|○)(?:\s*(?:选配|暂无价格|[\d.]+元))?$/.test(v)) { return "○"; }
    if (column === "备胎" && v === "无备胎") { return "×"; }
    if (/^(?:无|不支持|未配备|没有|否|×)$/.test(v)) { return "×"; }
    if (column === "激光雷达点云数量(万/秒)") {
      var reading = numericUnitEquivalenceKey(column,v);
      if (reading) { return reading.key; }
    }
    var canonical = marketFact(column, v);
    if (canonical !== null) { return canonical; }
    if (/质保|保修/.test(column)) {
      v = warrantyText(v).replace(/不限公里/g, "不限里程")
        .replace(/\s*[（(]?\s*责任免除条款以官方为准[）)]?$/, "");
      if (/首任/.test(column)) {
        v = v.replace(/^首任车主/, "").replace(/[（(]详见售后保修手册[）)]$/, "");
        if (/^首任非营运车主(?:不限年限\/(?:不限)?里程|终身质保)$/.test(v)) { return "终身质保/非营运"; }
      }
      return v.replace(/^不限年限\/(?:不限)?里程$/, "终身质保");
    }
    if (column === "上市时间") { return displayListingMonths(v); }
    if (column === "变速箱类型" && v === "电动车单速变速箱") { return "固定齿比变速箱"; }

    if (column === "官方指导价") { return normalizePriceText(v); }
    if (column === "能源类型") { return canonicalEnergyValue(v); }
    if (isDimensionColumn(column)) { return v.replace(/[×X*]/g, "x").replace(/\s+/g, ""); }
    if (column === "环保标准") { return v.replace(/^国六/, "国VI").replace(/^国五/, "国V").replace(/^国四/, "国IV").replace(/^国三/, "国III").replace(/\s+/g, "").toLowerCase(); }
    if (column === "扬声器数量") { v = v.replace(/(个|喇叭)$/, ""); }
    if (column === "电机类型") { return v.replace(/\s+/g, "").replace(/(永磁|交流|感应)\/(同步|异步)/g, "$1$2"); }
    if (column === "供油方式" && v === "直喷") { return "缸内直喷"; }
    var scalar = /^([+-]?\d+(?:\.\d+)?)\s*([a-zA-Z%万米元]*)$/.exec(v);
    if (scalar) {
      var unit = scalar[2].toLowerCase().replace(/^米$/, "m");
      if (column.toLowerCase().endsWith("(" + unit + ")") || (column === "官方指导价" && unit === "万")) { unit = ""; }
      return canonicalDecimal(scalar[1]) + unit;
    }
    return canonicalGeneralSegment(column, v);
  }

  var ENERGY_USE = "百公里耗电量(kWh/100km)";
  var ROAD_TEST_USE = "实测平均电耗(kWh/100km)";

  function consumptionField(name) {
    var normalized = String(name).normalize("NFKC").replace(/\s+/g, "");
    if (!/^(?:官方|厂家|申报|实测|路测|实测平均|工信部|CLTC|WLTC|NEDC|WLTP|EPA)?(?:百公里耗电量|百公里电耗|平均电耗|综合电耗|电耗|电能消耗量|综合工况电能消耗量)(?:\(kWh\/100km\))?$/i.test(normalized)) { return ""; }
    return /实测|路测/.test(normalized) ? ROAD_TEST_USE : ENERGY_USE;
  }

  function consumptionReading(column, field, raw) {
    var text = stripSourceSegmentPrefix(raw).normalize("NFKC").replace(/\s+/g, "");
    var match = /^(?:(实测|路测|官方|申报|厂家)[:：]?)?(?:(CLTC|WLTC|NEDC|WLTP|EPA|工信部)[:：]?)?(\d+(?:\.\d+)?)(?:kwh[/／]100km|度[/／]百公里)?$/i.exec(text);
    if (!match || !(Number(match[3]) > 0 && Number(match[3]) < 200)) { return null; }
    var declared = /CLTC|WLTC|NEDC|WLTP|EPA|工信部/i.exec(field);
    if (declared && match[2] && declared[0].toUpperCase() !== match[2].toUpperCase()) { return null; }
    var measured = column === ROAD_TEST_USE || /实测|路测/.test(match[1] || "");
    return {column:measured ? ROAD_TEST_USE : ENERGY_USE, amount:canonicalDecimal(match[3]),
      cycle:(match[2] || (declared && declared[0]) || "").toUpperCase()};
  }

  function reconcileConsumption(row, column, reports, notes, official) {
    // Compare numbers only within an explicit test basis. A second, equal
    // number is corroboration, never evidence of the other source's protocol.
    var facts = reports.slice();
    if (official) { facts.push(official); }
    var groups = new Map(), cycles = new Map(), amounts = new Set();
    for (var fact of facts) {
      var r = consumptionReading(column, fact.field || column, fact.text);
      if (!r || r.column !== column) { return false; }
      var key = r.cycle + "|" + r.amount;
      if (!groups.has(key)) { groups.set(key,{reading:r, sources:new Set()}); }
      groups.get(key).sources.add(fact.source);
      amounts.add(r.amount);
      if (!cycles.has(r.cycle)) { cycles.set(r.cycle,new Set()); }
      cycles.get(r.cycle).add(r.amount);
    }
    if (!groups.size) { return false; }
    var conflict = Array.from(cycles).some(([cycle, values]) => cycle && values.size > 1);
    var unknown = cycles.has("") && amounts.size > 1;
    var status = conflict ? "冲突" : unknown ? "差异待核" : !reports.length && official ? "厂家补充" :
      cycles.size > 1 ? "按工况列示" : "原始记录";
    var keys = Array.from(groups.values());
    var lines = keys.map(function (entry) {
      var r = entry.reading;
      var sources = Array.from(entry.sources).filter(s => s !== "来源未细分" || entry.sources.size === 1);
      // A platform number is a quoted specification unless explicitly measured.
      // Do not attribute a cycle (or a factory endorsement) to an unlabelled value.
      var scope = [column === ROAD_TEST_USE ? "实测" : "",r.cycle].filter(Boolean).join(" ");
      return (scope ? scope + " " : "") + r.amount + " · " + sources.join("、");
    });
    var note = {column:column,facts:reports,status:status};
    if (keys.length > 1 || official) { note.presentation = lines; }
    if (official) {
      note.official = official.meta;
      var matching = reports.filter(f => consumptionReading(column, f.field || column, f.text).amount === official.amount);
      var sources = Array.from(new Set(matching.map(f => f.source).filter(s => s !== "来源未细分")));
      note.official.comparison = sources.length ? "与" + sources.join("、") + "数值相同" : "厂家单列，未替代平台值";
      if (unknown) { note.official.comparison += "，未注明工况的读数保留待核"; }
      if (!flagged(note) && amounts.size === 1 && matching.length) { note.status = "厂家与平台同值"; }
    }
    // Preserve raw readings in notes, without making a matching unlabelled
    // reading count twice in numeric filters or the exported measurement.
    row[column] = keys.filter(({reading:r}) => r.cycle ||
      !keys.some(g => g.reading.cycle && g.reading.amount === r.amount))
      .map(({reading:r}) => (r.cycle ? r.cycle+":" : "") + r.amount).join("|");
    notes.set(column,note);
    return true;
  }

  var BODY_STYLE="车身结构", BODY_FRAME="车体结构";
  var BODY_GENERAL=new Map([
    ["SUV跨界车","SUV"],["三厢车","轿车"],["两厢车","轿车"],["掀背车","轿车"],
    ["硬顶跑车","跑车"],["软顶跑车","跑车"],["软顶敞篷车","敞篷车"],["硬顶敞篷车","敞篷车"],
    ["旅行跨界车","旅行车"],["两厢跨界车","两厢车"],["三厢跨界车","三厢车"]
  ]);

  function parseBodyClaim(text) {
    var v=String(text).normalize("NFKC").replace(/\s/g,"");
    var frame=/^((?:非|半)?承载式|空间框架式|车架式)(?:车身|结构)?$/.exec(v);
    if (frame) { return {field:BODY_FRAME,name:frame[1]}; }
    var shape=/^(?:(\d{1,2})门)?(?:(\d{1,2}(?:\/\d{1,2})*)座)?(SUV(?:跨界车)?|MPV|皮卡|轿车|(?:两厢|三厢|旅行)(?:跨界)?车|掀背车|(?:硬顶|软顶)?(?:跑车|敞篷车)|越野车|面包车)$/i.exec(v);
    if (!shape) { return null; }
    return {field:BODY_STYLE,name:shape[3].replace(/^(suv|mpv)/i,s=>s.toUpperCase()),
      doors:shape[1],seats:shape[2]?.split("/")};
  }

  function coversStyle(name, parent) {
    for (var key=name;key;key=BODY_GENERAL.get(key)) {
      if (key===parent) { return true; }
    }
    return false;
  }

  // Use the original, already matched SKU inputs: older releases can have
  // shape, door and seat counts and frame construction in either column.
  function projectBody(row, items, notes) {
    var claims=new Map([[BODY_STYLE,[]],[BODY_FRAME,[]]]);
    for (var item of items) {
      var providers=atomicSources(item["数据来源"]), seriesOnly=seriesOnlySources(item["数据来源"]);
      for (var field of claims.keys()) {
        var raw=item[field];
        if (!raw) { continue; }
        var source=providers.length===1 ? providers[0] : "来源未细分";
        var text=String(raw).replace(/\bN\/A\b/gi,"-").replace(/(\d)\s*[／/]\s*(?=\d)/g,"$1/");
        for (var token of text.split(/[|｜、;；]|(?<!\d)[／/]/)) {
          var part=token.trim(), prefix=/^(汽车之家|懂车帝|易车)\s*[:：]\s*/.exec(part);
          if (prefix) { source=prefix[1]; part=part.slice(prefix[0].length); }
          // A series-level donor may describe the coupe sibling of a convertible.
          if (seriesOnly.has(source) || !isObservedColumnSegment(part) ||
              /^(?:●|○|标配|选配|支持)$/.test(part)) { continue; }
          var parsed=parseBodyClaim(part) || {field,name:part};
          claims.get(parsed.field).push({...parsed,source,text:parsed.name,raw:field+" · "+token.trim()});
        }
      }
    }
    for (var [key,facts] of claims) {
      delete row[key];
      if (!facts.length) { continue; }
      var names=Array.from(new Set(facts.map(f=>f.name)));
      if (key===BODY_STYLE) {
        names=names.filter(name=>!names.some(other=>other!==name && coversStyle(other,name)));
      }
      row[key]=names.join("|");
      var note={column:key,facts,evidence:Array.from(new Set(facts.map(f=>f.source+" · "+f.raw))),
        status:"按结构分项",presentation:names};
      if (names.length>1) {
        note.status="差异待核";
        note.presentation=names.map(name=>name+"（"+Array.from(new Set(facts.filter(f=>f.name===name)
          .map(f=>f.source))).join("、")+"）");
      }
      notes.set(key,note);
    }
    // A detailed shape may supply missing counts. Do not relabel two
    // alternative seat counts as standard and optional, or replace a conflict.
    for (var [column,property] of [["车门数(个)","doors"],["座位数(个)","seats"]]) {
      var named=claims.get(BODY_STYLE).filter(f=>f[property]);
      if (!named.length) { continue; }
      var defined=columnObservedTerms(row[column]), values=new Set();
      for (var fact of named) {
        for (var n of [fact[property]].flat()) { if (Number(n)>0) { values.add(n); } }
      }
      if (!values.size) { continue; }
      if (!defined.length && values.size===1) { row[column]=Array.from(values)[0]; continue; }
      var reported=defined.flatMap(v=>v.match(/\d+/g) || []);
      if (!defined.length && named.every(f=>String(f[property])===String(named[0][property]))) {
        row[column]=Array.from(values).join("/"); continue;
      }
      var extra=Array.from(values).filter(n=>!reported.includes(n));
      if (!extra.length) { continue; }
      if (!defined.length) { row[column]=extra.join("|"); }
      var prior=notes.get(column), lines=prior?.presentation || defined;
      notes.set(column,{column,status:"差异待核",facts:(prior?.facts || []).concat(named),
        presentation:lines.concat(extra.map(n=>n+"（车身结构）")),
        evidence:Array.from(new Set(named.map(f=>f.source+" · "+f.raw)))});
    }
  }

  // A saved "5门5座SUV" filter must not widen into all SUVs.
  function matchBodyChoice(row, field, value) {
    var claim=parseBodyClaim(value);
    if (!claim) { return columnObservedTerms(row[field]).includes(value); }
    if (claim.field!==field) { return false; }
    if (!columnObservedTerms(row[claim.field]).some(name=>coversStyle(name,claim.name))) { return false; }
    if (!claim.doors && !claim.seats) { return true; }
    return row[AUDIT]?.notes.get(BODY_STYLE)?.facts.some(f=>coversStyle(f.name,claim.name) &&
      (!claim.doors || claim.doors===f.doors) && (!claim.seats || claim.seats.every(n=>f.seats?.includes(n))));
  }

  // Generic maximum output fields can contain a motor or full-system figure.
  // Split only when the engine value and every competing scope are evidenced.
  function reconcileHybridOutputs(row, inputs) {
    var notes=row[AUDIT].notes;
    if (!/^(?:增程式|插电式混合动力|油电混合)$/.test(skuEnergy(row)) ||
        flagged(notes.get("能源类型")) || flagged(notes.get("发动机型号"))) { return; }
    if (!["最大功率(kW)","最大扭矩(N·m)"].some(k=>flagged(notes.get(k)))) { return; }
    function readings(value, power) {
      var out=new Set();
      for (var piece of splitDisplaySegments(value)) {
        var text=stripSourceSegmentPrefix(piece).normalize("NFKC").trim();
        if (!text || text==="-") { continue; }
        var match=(power ? /^(\d+(?:\.\d+)?)\s*(?:kW)?(?:\s*\((\d+(?:\.\d+)?)\s*Ps\))?$/i :
          /^(\d+(?:\.\d+)?)\s*(?:N[·.]?m)?$/i).exec(text);
        if (!match || !(Number(match[1])>0) || (match[2] && Math.abs(Number(match[1])*1.35962-Number(match[2]))>1)) { return null; }
        out.add(canonicalDecimal(match[1]));
      }
      return out;
    }
    function single(data,key,power) {
      var values=readings(data[key],power);
      return values?.size===1 ? values.values().next().value : "";
    }
    function engineRating(data, output) {
      var hp=single(data,"最大马力(Ps)",true);
      var labels=String(data["发动机描述"] || data["发动机"] || "");
      var named=Array.from(labels.matchAll(/(\d+(?:\.\d+)?)\s*马力/g),m=>Number(m[1]));
      if (named.some(n=>n!==Number(hp))) { return false; }
      return !!hp && (named.length>0 || (isObservedColumnSegment(data["发动机型号"]) && /^\d{3,5}(?:[-~～]\d{3,5})?(?:rpm)?$/i.test(cleanText(data["最大功率转速(rpm)"])))) &&
        Math.abs(Number(output)*1.35962-Number(hp))<=1;
    }
    for (var power of [true,false]) {
      var suffix=power ? "功率(kW)" : "扭矩(N·m)", column="最大"+suffix;
      var note=notes.get(column);
      if (!flagged(note) || note.official || note.alternatives || !note.facts.length) { continue; }
      var candidates=readings(row[column],power);
      if (candidates?.size!==2 || !note.facts.every(f=> {
        var seen=readings(f.text,power);
        return seen?.size===1 && candidates.has(seen.values().next().value);
      })) { continue; }
      var scopes=[];
      for (var field of ["电动机总"+suffix,"系统综合"+suffix]) {
        var separate=single(row,field,power);
        if (separate && candidates.has(separate) && !flagged(notes.get(field))) { scopes.push([field,separate]); }
      }
      if (new Set(scopes.map(s=>s[1])).size!==1) { continue; }
      var other=scopes[0][1], engine=Array.from(candidates).find(n=>n!==other);
      if (Math.abs(Number(engine)-Number(other))<1) { continue; }
      var explicit="发动机"+column;
      var known=single(row,explicit,power);
      if (flagged(notes.get(explicit)) || (isObservedColumnSegment(row[explicit]) && known!==engine)) { continue; }
      var basis=known===engine ? explicit : "";
      if (!basis && power && !flagged(notes.get("最大马力(Ps)")) && engineRating(row,engine) && !engineRating(row,other)) {
        basis="发动机马力与功率对应";
      }
      if (!basis && !power && inputs.some(item=>{
        // A torque never follows from horsepower. Require the actual torque,
        // its RPM and a separately stated motor or system total in one record.
        return single(item,column,false)===engine &&
          /^\d{3,5}(?:[-~～]\d{3,5})?(?:rpm)?$/i.test(cleanText(item["最大扭矩转速(rpm)"])) &&
          single(item,"最大功率(kW)",true)===single(row,"最大功率(kW)",true) &&
          engineRating(item,single(item,"最大功率(kW)",true)) &&
          scopes.some(([field,value])=>single(item,field,false)===value);
      })) { basis="同一车款的发动机功率、扭矩转速和独立总扭矩"; }
      if (!basis) { continue; }
      var parts=[[explicit,engine],...scopes];
      note.resolution={kind:"powertrain",previous:row[column],value:engine,priorStatus:note.status,parts,basis};
      note.status="动力参数分列";
      note.comparison=parts.map(([key,amount])=>key+"："+amount).join("\n")+"\n"+basis;
      delete note.presentation;
      row[column]=engine;
    }
  }

  function cycleVersion(row,label,energy) {
    var text=String(label || "").trim();
    if (text.startsWith(row["车系"])) { text=text.slice(row["车系"].length).trim(); }
    else if (energy==="插电式混合动力" && /\S\s*PHEV$/i.test(row["车系"])) {
      // Only a leading series label before the explicit model year. The
      // series field and energy type themselves must already agree.
      var prefix=row["车系"].replace(/\s*PHEV$/i,"新能源");
      if (text.startsWith(prefix) && /^\s*20\d\d款/.test(text.slice(prefix.length))) {
        text=text.slice(prefix.length).trim();
      }
    }
    text=text.replace(/^(?:20)?\d\d款\s*/,"");
    var leading={"增程式":/^增程(?:式)?\s+/,"插电式混合动力":/^插混\s+/,"纯电动":/^纯电(?:动)?\s+/};
    return leading[energy] ? cleanText(text.replace(leading[energy],"")) : "";
  }

  // A renamed native version can leave its unqualified predecessor behind.
  // Reunite only a single archived row with exactly one annotated counterpart.
  function attachRangePredecessors(rows,find,union,members) {
    var owners=new Map(), field=ELECTRIC_RANGE_STANDARD;
    rows.forEach(function (row,i) {
      var id=skuSourceId(row["车款ID"]);
      if (!id || !String(row["数据来源"]).includes("汽车之家") ||
          skuProviderIds(row).slice(1).some(Boolean)) { return; }
      var links=skuSourceLinks(row);
      if (links.length!==1 || links[0].source!=="汽车之家" || links[0].id!==id) { return; }
      if (!owners.has(id)) { owners.set(id,[]); }
      owners.get(id).push(i);
    });
    owners.forEach(function (indices,id) {
      if (indices.length!==2) { return; }
      var a=indices.find(i=>skuProviderIds(rows[i])[0]===id), b=indices.find(i=>!skuProviderIds(rows[i])[0]);
      if (a===undefined || b===undefined || find(a)===find(b) || members[find(b)].length!==1) { return; }
      var current=rows[a], legacy=rows[b], energy=skuEnergy(current);
      if (!/^(?:仅)?汽车之家$/.test(current["数据来源"]) ||
          legacy["跨源归并ID"] || isObservedColumnSegment(legacy["汽车之家车款ID"]) ||
          isObservedColumnSegment(legacy["车款ID_汽车之家"]) || !current["品牌"] || !current["车系"] ||
          ["品牌","车系"].some(k=>current[k]!==legacy[k]) || !modelYear(current) ||
          modelYear(current)!==modelYear(legacy) || energy!==skuEnergy(legacy)) { return; }
      var title=cycleVersion(current,current["车型名称"],energy), price=evidencePrice(current["官方指导价"]);
      if (!title || title!==cycleVersion(legacy,legacy["车型名称"],energy) ||
          !price || price!==evidencePrice(legacy["官方指导价"])) { return; }
      var values=parseMeasurementValues(current[field],true), former=parseMeasurementValues(legacy[field],true);
      if (!values?.length || !former?.length || values.some(v=>!v.standard || (v.source && v.source!=="汽车之家")) ||
          former.some(v=>v.standard || (v.source && v.source!=="汽车之家"))) { return; }
      var numbers=new Set(values.map(v=>v.number));
      if (numbers.size<2 || numbers.has("999") || numbers.has("0") ||
          new Set(values.map(v=>v.standard)).size!==values.length ||
          new Set(former.map(v=>v.number)).size!==numbers.size || former.some(v=>!numbers.has(v.number))) { return; }
      var checks=["轴距(mm)","座位数(个)","电动机总功率(kW)","电池能量(kWh)"], confirmed=0;
      for (var name of checks) {
        if (!isObservedColumnSegment(current[name]) || !isObservedColumnSegment(legacy[name])) { continue; }
        if (![current,legacy].every(r=>/^\d+(?:\.\d+)?$/.test(r[name]) && Number(r[name])>0) ||
            Number(current[name])!==Number(legacy[name])) { return; }
        confirmed++;
      }
      var bound=Object.assign({},legacy,{"车款ID_汽车之家":id});
      if (confirmed<2 || !members[find(a)].every(i=>skuCompatible(bound,rows[i]))) { return; }
      rows[b]=bound;
      union(a,b);
    });
  }

  function datedCycleEvidence(rows, byRow, field) {
    var stored=CarsCore.uniqueIndex(reviewedRules("rangeCycles").filter(r=>r?.key),r=>r.key);
    var market=state.marketFeed || {};
    var owners=indexMarketLinks(rows,r=>r[SKU_SOURCE_LINKS] || [],key=>stored.has(key) || market[key]?.rangeCycles);
    owners.forEach(function (owner,key) {
      if (!owner || owner.source!=="汽车之家") { return; }
      var row=rows[owner.index], notes=row[AUDIT].notes;
      if (!flagged(notes.get(field)) || flagged(notes.get("官方指导价")) || flagged(notes.get("能源类型"))) { return; }
      var saved=stored.get(key)?.record, live=market[key]?.rangeCycles;
      if (live && saved && live[0]?.[0]===saved[0]?.[0] &&
          JSON.stringify(live)!==JSON.stringify(saved)) { return; }
      var data=live && (!saved || live[0]?.[0]>=saved[0]?.[0]) ? live : saved;
      if (!Array.isArray(data) || data.length!==3 || !Array.isArray(data[0]) || data[0].length!==5) { return; }
      var [[tag,seriesId,title,msrp,digest],energy,cycles]=data;
      var year=modelYear(row);
      if (!/^aws-raw-20\d{6}T\d{6}Z$/.test(tag) || !/^[1-9]\d*$/.test(seriesId) ||
          !/^[a-f0-9]{64}$/.test(digest) || typeof title!=="string" || !title.startsWith(year+"款 ") ||
          !evidencePrice(msrp) || evidencePrice(msrp)!==evidencePrice(row["官方指导价"]) ||
          !["增程式","插电式混合动力","纯电动"].includes(energy) || skuEnergy(row)!==energy) { return; }
      var version=label=>cycleVersion(row,label,energy);
      var identity=market[key]?.trimIdentity;
      if (!version(title) || version(title)!==version(row["车型名称"]) ||
          (identity && identity[0]>=tag && (identity[1]!==seriesId || version(identity[2])!==version(title) ||
          evidencePrice(identity[3])!==evidencePrice(msrp) || (identity[0]===tag && identity[4]!==digest)))) { return; }
      var readings=Object.entries(cycles || {});
      if (new Set(readings.map(p=>p[1])).size<2 || !readings.every(([cycle,n])=>
          /^(CLTC|WLTC|WLTP|NEDC|EPA|工信部)$/.test(cycle) && typeof n==="string" &&
          /^[1-9]\d{0,3}(?:\.\d+)?$/.test(n) && Number(n)!==999)) { return; }
      if (!byRow.has(row)) { byRow.set(row,[]); }
      for (var [cycle,n] of readings) {
        byRow.get(row).push({source:owner.source,text:cycle+":"+n,raw:cycle+"纯电续航(km) · "+n,tag,digest});
      }
    });
  }

  // Recover test cycles from a second archive record only when it identifies
  // the same provider trim, same year, variant and MSRP. No ordering heuristics.
  function restoreRangeCycles(rows, sourceRows) {
    var field=ELECTRIC_RANGE_STANDARD, candidates=new Map();
    function key(row,link) {
      var price=priceSegment(row["官方指导价"]), year=modelYear(row);
      var label=cleanText(row["车型名称"]),series=cleanText(row["车系"]);
      if (!price || !year || !series || !label || !row["品牌"]) { return ""; }
      if (label.startsWith(series)) { label=label.slice(series.length); }
      label=label.replace(/^(?:20)?\d\d款/,"");
      return label ? JSON.stringify([link.source,link.id,row["品牌"],series,year,label,price]) : "";
    }
    for (var row of rows) {
      if (!flagged(row[AUDIT].notes.get(field)) || flagged(row[AUDIT].notes.get("官方指导价"))) { continue; }
      for (var link of row[SKU_SOURCE_LINKS] || []) {
        var id=key(row,link);
        if (id) { candidates.set(id,candidates.has(id) ? null : row); }
      }
    }
    if (!candidates.size) { return; }
    var byRow=new Map();
    for (var source of sourceRows) {
      var text=source[field];
      if (!/(?:CLTC|WLTC|WLTP|NEDC|EPA|工信部)\s*[:：]/i.test(text || "")) { continue; }
      var sources=atomicSources(source["数据来源"]);
      if (sources.length!==1) { continue; }
      for (var input of skuSourceLinks(source)) {
        if (input.source!==sources[0]) { continue; }
        var hit=candidates.get(key(source,input));
        if (!hit || skuEnergy(hit)!==skuEnergy(source)) { continue; }
        var readings=parseMeasurementValues(text,true);
        if (!readings?.length || readings.some(m=>!m.standard || ["999","0"].includes(m.number) ||
            (m.source && m.source!==input.source))) { continue; }
        if (!byRow.has(hit)) { byRow.set(hit,[]); }
        for (var m of readings) { byRow.get(hit).push({source:input.source,text:m.standard+":"+m.number,raw:field+" · "+text}); }
      }
    }
    datedCycleEvidence(rows,byRow,field);
    byRow.forEach((proof,row)=>{
      var note=row[AUDIT].notes.get(field), groups=new Map(), observed=new Set();
      for (var fact of note.facts) {
        var m=/^(?:(CLTC|WLTC|WLTP|NEDC|EPA|工信部):)?(\d+(?:\.\d+)?)$/.exec(fact.text);
        if (!m) { return; }
        observed.add(m[2]);
      }
      for (var fact of proof) {
        var [cycle,number]=fact.text.split(":");
        if (!observed.has(number) || (groups.has(cycle) && groups.get(cycle)!==number)) { return; }
        groups.set(cycle,number);
      }
      if (groups.size<2 || new Set(groups.values()).size!==observed.size ||
          !note.facts.every(f=>!f.text.includes(":") || proof.some(p=>p.text===f.text))) { return; }
      var qualified=normalizeMeasurementText(proof.map(f=>f.text),true,false);
      note.resolution={kind:"cycle",previous:row[field],value:qualified,priorStatus:note.status};
      note.facts=note.facts.concat(proof);
      note.status="同车款工况已核对";
      row[field]=qualified;
    });
  }

  var RADIUS = "最小转弯半径(m)";
  var FIELD_PROVIDERS = ["汽车之家","懂车帝","易车"];
  var METRIC_PROVIDERS = FIELD_PROVIDERS.concat(["太平洋汽车"]);

  var METRIC_FIELDS = new Map([[RADIUS,[2,15]],["风阻系数(Cd)",[0.1,1.5]],
    ["前备厢容积(L)",[0,2000]],["6万公里保养总成本预估(元)",[0,1000000]]]);

  function metricEdition(series, year, name, msrp) {
    var norm=s=>cleanText(String(s ?? "").normalize("NFKC"));
    var prefix=norm(series), trim=norm(name), price=priceSegment(msrp);
    if (!prefix || !/^20\d\d$/.test(year) || !price || Number(price)<=0) { return ""; }
    if (trim.startsWith(prefix)) { trim=trim.slice(prefix.length); }
    var marker=/^((?:20)?\d{2})款/.exec(trim);
    if (marker && !year.endsWith(marker[1])) { return ""; }
    if (marker) { trim=trim.slice(marker[0].length); }
    return trim && !trim.includes("|") ? JSON.stringify([prefix,year,trim,price]) : "";
  }

  function validMetricRecord(r) {
    if (!r || !/^[1-9]\d{0,11}$/.test(r.id) || !/^[1-9]\d{0,11}$/.test(r.seriesId) ||
        !/^20\d\d-\d\d-\d\d$/.test(r.observedOn) || !(Date.parse(r.observedOn)<=Date.now()) ||
        !/^[0-9a-f]{64}$/.test(r.sha256) || !r.values || !r.dimensions ||
        ![r.series,r.name,r.price,r.year,r.url].every(v=>typeof v==="string" && v.length>0 && v.length<=512)) { return false; }
    if (r.source==="太平洋汽车") {
      var route=/^https:\/\/price\.pcauto\.com\.cn\/(sg?)([1-9]\d{0,9})\/config\.html$/.exec(r.url);
      return route && (route[1]==="s" || route[2]===r.seriesId);
    }
    if (r.source!=="懂车帝") { return false; }
    var link=/^https:\/\/www\.dongchedi\.com\/(?:auto\/params-carIds-([1-9]\d{0,11}(?:-[1-9]\d{0,11}){0,19})|motor\/car_page\/(?:v4\/get_entity_json|v1\/get_entity)\/\?car_id_list=([1-9]\d{0,11}(?:,[1-9]\d{0,11}){0,19}))$/.exec(r.url);
    return link && (link[1] || link[2]).split(/[,-]/).filter(id=>id===r.id).length===1;
  }

  function metricOwners(rows, feed) {
    var matches=new Map();
    if (!feed || feed.schema!==1 || !Array.isArray(feed.records) || feed.records.length>60000) { return matches; }
    // The supplement has no power to create a SKU, change the name, or add a
    // primary source link. Require one owning SKU for a source's complete trim key.
    var candidates=CarsCore.uniqueIndex(feed.records.filter(validMetricRecord), r=>r.source+"|"+r.id);
    var references=CarsCore.uniqueIndex(Array.from(candidates.values()).filter(Boolean),
      r=>r.source+":"+metricEdition(r.series,r.year,r.name,r.price));
    var owners=new Map();
    for (var row of rows) {
      var price=priceSegment(row["官方指导价"]), year=modelYear(row);
      if (!price || !row[SKU_SOURCE_LINKS]?.length) { continue; }
      for (var item of row[SKU_INPUTS] || []) {
        if (modelYear(item)!==year || priceSegment(normalizePriceText(item["官方指导价"]))!==price ||
            cleanText(item["车系"])!==cleanText(row["车系"])) { continue; }
        var anchors=skuSourceLinks(item).filter(link=>row[SKU_SOURCE_LINKS].some(
          owner=>owner.source===link.source && owner.id===link.id));
        if (!anchors.length) { continue; }
        var identity=metricEdition(item["车系"],year,item["车型名称"],price);
        if (!identity) { continue; }
        for (var source of ["太平洋汽车","懂车帝"]) {
          var ref=references.get(source+":"+identity);
          if (!ref) { continue; }
          if (source==="懂车帝" && !anchors.some(l=>l.source===source && l.id===ref.id)) { continue; }
          if (["长(mm)","宽(mm)","高(mm)","轴距(mm)"].some(k=>ref.dimensions[k] &&
              row[k]!=null && !isMissingColumnObservation(row[k]) && Number(row[k])!==Number(ref.dimensions[k]))) { continue; }
          var ownersForRow=owners.get(ref);
          if (!ownersForRow) { owners.set(ref,ownersForRow=new Set()); }
          ownersForRow.add(row);
        }
      }
    }
    owners.forEach((set,ref)=>{
      var eligible=Array.from(set);
      if (eligible.length>1 && ref.source==="太平洋汽车") {
        // A compact syndicated label can collide with the original factory
        // spacing. Require a unique literal title plus matching physical axes.
        var literal=s=>String(s).normalize("NFKC").trim().replace(/\s+/g," ");
        eligible=eligible.filter(row=>{
          var aligned=["长(mm)","宽(mm)","高(mm)","轴距(mm)"].filter(k=>
            ref.dimensions[k] && Number(row[k])===Number(ref.dimensions[k]));
          if (aligned.length<3) { return false; }
          return (row[SKU_INPUTS] || []).some(item=>{
            var title=literal(item["车型名称"]);
            var series=literal(item["车系"]);
            if (title.startsWith(series)) { title=title.slice(series.length).trim(); }
            return title.replace(/^(?:20)?\d{2}款\s*/,"")===literal(ref.name) &&
              modelYear(item)===ref.year && priceSegment(normalizePriceText(item["官方指导价"]))===priceSegment(ref.price) &&
              skuSourceLinks(item).some(l=>row[SKU_SOURCE_LINKS].some(a=>a.source===l.source && a.id===l.id));
          });
        });
      }
      if (eligible.length!==1) { return; }
      var target=eligible[0];
      if (!matches.has(target)) { matches.set(target,[]); }
      matches.get(target).push(ref);
    });
    return matches;
  }

  function confirmMetric(note, column, records, held) {
    var reading=CarsCore.agreedReading(records, r=>{
      var value=r.values[column];
      return /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : null;
    }, held);
    if (!reading) {
      // A conflicting supplement must neither replace nor corroborate the
      // original. Keep its dated value available for inspection.
      if (Array.isArray(held) && held.length) for (var ref of records) {
        if (held.every(value=>value===Number(ref.values[column]))) continue;
        evidenceReference(note,ref.source+" · "+ref.observedOn+" · 车款 "+ref.id+
          " · "+column+" "+ref.values[column]+"（与当前值不同，待核）",[ref.url]);
      }
      return;
    }
    var known=new Set(note.facts.map(f=>f.source));
    for (var match of reading.facts) {
      if (known.has(match.source)) continue;
      known.add(match.source);
      note.facts.push({source:match.source,text:match.values[column],raw:column+" · "+match.values[column]});
      evidenceReference(note,match.source+" · "+match.observedOn+" · 车款 "+match.id,[match.url]);
    }
  }

  function fillMissingMetrics(row, records) {
    var notes=row[AUDIT].notes;
    if (!records || flagged(notes.get("官方指导价"))) { return; }
    for (var [column,[low,high]] of METRIC_FIELDS) {
      var prior=notes.get(column);
      if (flagged(prior) || prior?.alternatives) continue;
      var accepted=records.filter(r=>{
        var v=r.values[column];
        return typeof v==="string" && /^\d{1,7}(\.\d{1,6})?$/.test(v) && Number(v)>=low && Number(v)<=high;
      });
      if (!accepted.length) { continue; }
      if (prior?.resolution?.kind==="official-backfill" && prior.official?.trimVerified && !prior.facts.length) {
        confirmMetric(prior,column,accepted,[Number(prior.official.value)]);
      }
      if (prior?.official || prior?.resolution) continue;
      // A named observation is still eligible for corroboration. Check
      // all held and supplemental values before adding new providers.
      if (prior?.facts?.length) {
        confirmMetric(prior,column,accepted,numericObservations(column,row[column]) ?? null);
        continue;
      }
      if (!unreported(row[column])) continue;
      var supplements=accepted.map(r=>({source:r.source,id:r.id,url:r.url,date:r.observedOn,
        value:r.values[column],digest:r.sha256}));
      var reading=CarsCore.agreedReading(supplements,s=>Number(s.value));
      var facts=supplements.map(s=>({source:s.source,text:s.value,raw:column+" · "+s.value}));
      var note={column,facts,supplements,status:reading?"原始记录":"冲突",supplementFilled:Boolean(reading)};
      for (var reference of supplements) {
        evidenceReference(note,reference.source+" · "+reference.date+" · 车款 "+reference.id,[reference.url]);
      }
      row[column]=reading ? reading.value : Array.from(new Set(supplements.map(s=>Number(s.value))));
      notes.set(column,note);
    }
  }

  // Compare the source trim, before the SKU display name gains another
  // provider's range/drive suffix. A duplicate ID cannot identify a row.
  function comparisonPagesFor(rows, feed) {
    var result = new Map();
    var records = CarsCore.uniqueIndex(datedRecords(feed), item=>item?.id);
    if (!records.size) { return result; }
    var owners = CarsCore.uniqueIndex(rows.flatMap(row=>(row[SKU_SOURCE_LINKS] || [])
      .filter(link=>link.source==="懂车帝" && records.get(link.id)).map(link=>({row,id:link.id}))), x=>x.id);
    owners.forEach(function (owner, id) {
      if (!owner) { return; }
      var record=records.get(id), row=owner.row;
      var url=/^https:\/\/www\.dongchedi\.com\/auto\/params-carIds-([1-9]\d{0,11}(?:-[1-9]\d{0,11}){0,19})$/.exec(record.url);
      var value=/^(\d+(?:\.\d+)?)m$/.exec(record["最小转弯半径"]);
      if (!url || url[1].split("-").filter(x=>x===id).length!==1 || !value || !officialScalar(RADIUS,value[1]) ||
          typeof record.name!=="string" || !record.name || !record.series || !/^\d+(\.\d+)?$/.test(record.price) ||
          !/^20\d\d$/.test(record.year) || !/^[1-9]\d{0,11}$/.test(record.seriesId) ||
          record.series!==row["车系"] || record.year!==modelYear(row) ||
          priceSegment(row["官方指导价"])!==priceSegment(record.price)) { return; }
      var inputs=(row[SKU_INPUTS] || []).filter(item=>skuSourceLinks(item).some(link=>
        link.source==="懂车帝" && link.id===id));
      if (inputs.length!==1) { return; }
      var item=inputs[0];
      if (!rowHasSource(item,"懂车帝") || String(item["车系ID"])!==record.seriesId ||
          item["车系"]!==record.series || modelYear(item)!==record.year ||
          makerTrimKey(item["车系"],item["车型名称"],item["官方指导价"])!==
          makerTrimKey(record.series,record.name,record.price)) { return; }
      result.set(row,{url:record.url,text:value[0],date:feed.observedOn});
    });
    return result;
  }

  // A fact belongs to a particular source edition. Do not turn a series
  // match into a source link, or assign all providers to an old collapsed cell.
  var CATALOGUE_READINGS=Symbol("catalogue-readings");
  function sameProviderSeries(row,ref,link) {
    var current=cleanText(row["车系"]), reported=cleanText(ref.series);
    if (current===reported) { return true; }
    if (!link || !link.id || link.id!==ref.id || link.source!==ref.source) { return false; }
    var brand=cleanText(row["品牌"]).replace(/汽车$/,"");
    if (brand && (current===brand+reported || reported===brand+current)) { return true; }
    var cls=energyClassOf(row["能源类型"]);
    var base=cls==="phev" ? /(?:dm-i|dmi|dm|phev)$/ : cls==="bev" ? /ev$/ : null;
    return Boolean(base && current.replace(base,"")===reported.replace(base,"") &&
      (current.replace(base,"")===reported || reported.replace(base,"")===current));
  }
  var EDITION_FIELDS=new Set(["车身结构","车体结构","能源类型","驱动方式","变速箱类型","车门开启方式",
    "前悬挂形式","后悬挂形式","转向类型","前制动器类型","后制动器类型","驻车制动类型",
    "车门数(个)","座位数(个)","整备质量(kg)","满载质量(kg)","长(mm)","高(mm)","宽(mm)","轴距(mm)",
    "前轮距(mm)","后轮距(mm)","最高车速(km/h)"]);

  function catalogueProofs(rows,feed,excluded) {
    var entries=feed?.version===1 && Array.isArray(feed.records) && feed.records.length<=30000 &&
      /^20\d\d-\d\d-\d\d$/.test(feed.observedOn) && Date.parse(feed.observedOn)<=Date.now() ? feed.records : [];
    var eligible=entries.filter(r=>r && METRIC_PROVIDERS.includes(r.source) &&
      /^[1-9]\d{0,11}$/.test(r.id) && /^[1-9]\d{0,11}$/.test(r.seriesId) && /^[a-f0-9]{64}$/.test(r.sha256) &&
      typeof r.series==="string" && r.series && typeof r.name==="string" && r.name &&
      /^20\d\d$/.test(r.year) && /^\d{1,4}(?:\.\d+)?$/.test(r.price) &&
      r.values && typeof r.values==="object" && !Array.isArray(r.values));
    var byId=CarsCore.uniqueIndex(eligible,r=>r.source+"|"+r.id);
    var byEdition=CarsCore.uniqueIndex(Array.from(byId.values()).filter(Boolean),r=>
      r.source+"|"+metricEdition(r.series,r.year,r.name,r.price));
    var owners=CarsCore.uniqueIndex(rows.flatMap(row=>(row[SKU_SOURCE_LINKS]||[])
      .map(l=>({row,id:l.source+"|"+l.id}))),x=>x.id);
    for (var row of rows) {
      var price=priceSegment(normalizePriceText(row["官方指导价"])),year=modelYear(row);
      if (!price || !year) { continue; }
      var sources=row[SKU_SOURCE_LINKS]||[], found=new Set();
      function bind(r,link) {
        if (!r || found.has(r) || r.year!==year || priceSegment(r.price)!==price ||
            !sameProviderSeries(row,r,link)) { return; }
        if (r.source==="太平洋汽车" && excluded?.get(row)?.has(r.id)) return;
        var values=r.values;
        if (["长(mm)","高(mm)","宽(mm)","轴距(mm)"].some(k=>values[k] && Number(row[k])>0 &&
            Number(row[k])!==Number(values[k]))) { return; }
        var set=row[CATALOGUE_READINGS] ||= new Map();
        for (var [field,value] of Object.entries(values)) {
          if (!(EDITION_FIELDS.has(field) || TIRE_SPEC_COLUMNS.has(field) ||
                METRIC_FIELDS.has(field) || gradedEquipment(field)) ||
              typeof value!=="string" || !value || value.length>800 || /[<>\x00-\x1f]|:\/\//.test(value)) { continue; }
          if (!set.has(field)) { set.set(field,[]); }
          set.get(field).push({source:r.source,value,id:r.id,url:link?.url,day:r.day || feed.observedOn});
        }
        found.add(r);
      }
      for (var link of sources) {
        var key=link.source+"|"+link.id;
        if (owners.get(key)?.row!==row) { continue; }
        var ref=byId.get(key);
        // The name displayed by the combined row can be the longer title
        // from another provider. The exact ID, year, series and MSRP still bind it.
        bind(ref,link);
        var provider=state.marketFeed?.[marketKey(row,link.source,link.id)];
        var live={...provider?.measurements,...provider?.tyreReadings};
        for (var [field,sample] of Object.entries(live)) {
          if ((!METRIC_FIELDS.has(field) && !TIRE_SPEC_COLUMNS.has(field)) ||
              !Array.isArray(sample) || !/^aws-raw-\d{8}T\d{6}Z$/.test(sample[0]) ||
              !sample[1] || !sample[2]) { continue; }
          bind({source:link.source,id:link.id,series:row["车系"],year,price:sample[2],
            values:{[field]:sample[3]},day:sample[0].slice(8,16)},link);
        }
      }
      for (var item of row[SKU_INPUTS]||[]) {
        var edition=metricEdition(item["车系"],modelYear(item),item["车型名称"],normalizePriceText(item["官方指导价"]));
        if (!edition || modelYear(item)!==year) { continue; }
        for (var source of METRIC_PROVIDERS) {
          if (sources.some(l=>l.source===source) || atomicSources(item["数据来源"]).includes(source) && sources.length) { continue; }
          var match=byEdition.get(source+"|"+edition);
          if (!match) { continue; }
          if (source==="太平洋汽车") {
            if (match.editionId && !/^[1-9]\d{0,9}$/.test(match.editionId)) { continue; }
            bind(match,{url:"https://price.pcauto.com.cn/"+(match.editionId?"s"+match.editionId:"sg"+match.seriesId)+"/config.html"});
          } else if (source==="汽车之家") {
            bind(match,{url:"https://car.autohome.com.cn/config/spec/"+match.id+".html"});
          } else if (source==="易车") { bind(match); }
          else if (source==="懂车帝") { bind(match,{url:"https://www.dongchedi.com/auto/params-carIds-"+match.id}); }
        }
      }
    }
  }

  function unreported(value) {
    return value==null || /^(?:[-－—]+|未知|未提供|待查|待公布|未公布|暂无|N\/A)?$/i.test(String(value).trim());
  }

  function concreteTerms(value) {
    return splitDisplaySegments(value).map(stripSourceSegmentPrefix).filter(t=>
      isObservedColumnSegment(t) && !flagSymbol(t) && !/^[●○◯]?\s*(?:暂无价格|[\d,.]+元)$/.test(t));
  }

  function restoreObservedFields(row,reports,notes) {
    var captures=row[CATALOGUE_READINGS] || new Map();
    for (var [field,facts] of reports) {
      if (!TIRE_SPEC_COLUMNS.has(field) && !gradedEquipment(field)) { continue; }
      var value=row[field];
      if (concreteTerms(value).length || (!unreported(value) && !flagSymbol(stripSourceSegmentPrefix(value)))) { continue; }
      var details=facts.flatMap(f=>concreteTerms(f.text));
      if (!details.length || facts.some(f=>flagSymbol(f.text)==="-")) { continue; }
      row[field]=Array.from(new Set(details)).join("|");
    }
    for (var [field,refs] of captures) {
      var old=notes.get(field), raw=row[field], metric=METRIC_FIELDS.has(field);
      if (flagged(old) || old?.resolution || old?.official || old?.alternatives) { continue; }
      var missing=unreported(raw);
      if (!metric && (!missing || !EDITION_FIELDS.has(field))) { continue; }
      var held=metric && !missing ? numericObservations(field,raw) : undefined;
      if (metric) {
        var bounds=METRIC_FIELDS.get(field);
        refs=refs.filter(r=>/^\d+(?:\.\d+)?$/.test(r.value) && Number(r.value)>=bounds[0] && Number(r.value)<=bounds[1]);
        // Only matching captures may document a reading already present on this row.
        if (!missing) { refs=refs.filter(r=>Number(r.value)===held?.[0]); }
      }
      var reading=CarsCore.agreedReading(refs,r=>metric ? Number(r.value) : r.value,held);
      if (!reading) { continue; }
      if (missing) {
        if (old?.facts?.length) { continue; }
        row[field]=normalizeGeneralCellDisplay(field,reading.facts[0].value);
      }
      var note=old || {column:field,facts:[],status:"原始记录"};
      for (var source of reading.facts) {
        if (!note.facts.some(f=>f.source===source.source)) {
          note.facts.push({source:source.source,text:source.value,raw:field+" · "+source.value});
        }
      }
      note.rechecked=reading.facts.map(x=>x.source+" "+x.id+" · "+x.day);
      notes.set(field,note);
    }
  }

  function attachCapturedEquipment(row) {
    var captures=row[CATALOGUE_READINGS];
    if (!captures) { return; }
    for (var [field,refs] of captures) {
      if (!TIRE_SPEC_COLUMNS.has(field) && !gradedEquipment(field)) { continue; }
      var groups=row[EQUIPMENT_FACTS] ||= new Map(), grades=groups.get(field)||[];
      for (var ref of refs) {
        var supplied=splitDisplaySegments(ref.value), standard=[], optional=[];
        for (var part of supplied) {
          var name=part.replace(/^[●○◯]\s*/,"");
          if (!concreteTerms(name).length) { continue; }
          if (/^[○◯]/.test(part)) { optional.push(name); }
          else if (part.startsWith("●")) { standard.push(name); }
        }
        if (standard.length || optional.length) {
          var fresh=grades.find(f=>f.source===ref.source);
          if (fresh && fresh.tag?.slice(8,16)>ref.day.replace(/-/g,"")) { continue; }
          grades=grades.filter(f=>f.source!==ref.source);
          grades.push({source:ref.source,standard,optional,tag:ref.day,url:ref.url});
        }
      }
      if (grades.length) { groups.set(field,grades); }
      if (TIRE_SPEC_COLUMNS.has(field) && unreported(row[field])) {
        var sizes=Array.from(new Set(refs.flatMap(ref=>concreteTerms(ref.value))));
        if (sizes.length) { row[field]=sizes.join("|"); }
      }
    }
    delete row[CATALOGUE_READINGS];
  }

  // One capability can be reported in a dedicated switch or as a member of
  // another list. The list and its individual members have different owners.
  var FILTER_FEATURES = {
    remote_start:"远程启动", bluetooth_key:"蓝牙/数字钥匙", auto_headlight:"自动大灯",
    tire_pressure_display:"胎压监测系统", bev_heat_pump:"热泵空调", rain_sensor_wiper:"感应雨刷方式",
    city_navigation:"NOA城市领航",
    seat_memory:"座椅记忆", mirror_memory:"外后视镜记忆", sentry_mode:"哨兵模式/千里眼",
    rear_wheel_steering:"整体主动转向系统", front_seat_flat:"前排座椅放平", remote_control:"远程控制"
  };
  var SCOPED_FILTER_NAMES = new Set(["大灯功能","遥控钥匙类型","钥匙类型","雨量感应式雨刷",
    "感应雨刷方式","感应雨刷功能","远程控制功能","远程操控","手机APP远程功能","远程控制","手机App远程控制",
    "座椅功能","前排座椅功能","第二排座椅功能","主驾驶座椅功能","副驾驶座椅功能","电动座椅记忆功能",
    "电动座椅记忆","座椅记忆功能","外后视镜功能"]);
  var filterFieldCache = new WeakMap();
  function featureColumns() {
    if (filterFieldCache.has(state.config)) return filterFieldCache.get(state.config);
    var fields=new Set(SCOPED_FILTER_NAMES);
    for (var condition of state.config.conditions || []) {
      if (!Object.hasOwn(FILTER_FEATURES,condition.id)) continue;
      for (var key of [...(condition.fields||[]),...(condition.genericFields||[])]) fields.add(key);
    }
    filterFieldCache.set(state.config,fields);
    return fields;
  }

  // A compact name alone does not prove that two providers have the same
  // edition. For aliases and split listings require an independent, dated
  // physical profile. Keep each original row and each provider ID intact.
  function profileSeriesCandidates(row) {
    var name=cleanText(row["车系"]), brand=row["品牌"];
    var out=[name], add=v=>{ if (v && !out.includes(v)) out.push(v); };
    var m;
    if (brand==="比亚迪") {
      if ((m=/^(海豹0[678]|海狮0[5678])(?:ev|dm(?:-?i)?)$/.exec(name))) add(m[1]);
      else if ((m=/^(宋pro|宋plus|唐|秦plus|汉|大唐)(?:ev|dm(?:-?i)?)$/.exec(name))) { add(m[1]); add(m[1]+"新能源"); }
    } else if (brand==="东风奕派" && /^奕派00[78]$/.test(name)) {
      add("eπ"+name.slice(2));
    } else if (["极氪","ZEEKR"].includes(brand) && (m=/^zeekr(\d{3}(?:gt)?|[789]x)$/.exec(name))) {
      add("极氪"+m[1]);
    } else if (brand==="捷途山海" && (m=/^(山海[lt]\d+(?:plus)?)$/.exec(name))) {
      add("捷途"+m[1]);
    } else if (brand==="凯翼") {
      if (name==="昆仑") add("凯翼昆仑");
      else if (name==="昆仑ihd" || name==="凯翼昆仑ihd") { add("凯翼昆仑"); add("凯翼昆仑新能源"); }
    } else if (brand==="奔驰" && (m=/^奔驰([a-z]{2,4})级$/.exec(name))) {
      add("奔驰"+m[1]);
    } else if (brand==="哈弗" && name==="哈弗猛龙phev") {
      add("哈弗猛龙新能源");
    } else if (brand==="吉利银河" && (m=/^(银河星舰\d+)(?:em-?i|ev|phev)$/.exec(name))) {
      add(m[1]);
    } else if (brand==="吉利汽车" && name==="牛仔") {
      add("吉利牛仔");
    } else if (brand==="长安" && (m=/^(长安cs55plus|逸动|长安uni-z)phev$/.exec(name))) {
      add(m[1]); add(m[1]+"新能源");
    } else if (brand==="领克" && (m=/^(领克0[69])em-?p$/.exec(name))) {
      add(m[1]);
    } else if (brand==="东风风神") {
      if (/^风神(?:l7x|l7|l8)$/.test(name)) add("东风"+name);
      else if (name==="东风风神l8phev") add("东风风神l8");
    } else if (brand==="大众" && (m=/^(帕萨特|途观l)(?:phev|插电混动)$/.exec(name))) {
      add(m[1]);
    } else if (brand==="腾势" && (m=/^(腾势(?:n9|n8l|z9gt))(?:dm|ev|phev)$/.exec(name))) {
      add(m[1]);
    } else if (brand==="沃尔沃" && (m=/^(沃尔沃xc[69]0)phev$/.exec(name))) {
      add(m[1]);
    } else if (brand==="路虎" && name==="路虎卫士") {
      add("卫士");
    } else if (brand==="五菱汽车" && name==="五菱宏光miniev") {
      add("宏光miniev");
    } else if (brand==="奇瑞QQ" && name==="qq3ev") {
      add("奇瑞qq3ev");
    } else if (brand==="宾利" && (m=/^(飞驰|欧陆|添越)phev$/.exec(name))) {
      add(m[1]);
    } else if (brand==="现代" && name==="现代ix35") {
      add("北京现代ix35");
    } else if (brand==="星途" && name==="瑶光c-dm") {
      add("星途瑶光c-dm"); add("星途瑶光");
    } else if (brand==="宝骏" && (m=/^(宝骏(?:云海|享境))(?:ev|phev)$/.exec(name))) {
      add(m[1]);
    } else if (brand==="方程豹" && (m=/^(钛\d+)phev$/.exec(name))) {
      add(m[1]);
    } else if (brand==="魏牌" && name==="魏牌v9xphev") {
      add("魏牌v9x");
    } else if (brand==="仰望" && (m=/^(仰望u\d+)(?:ev|phev)$/.exec(name))) {
      add(m[1]);
    } else if (brand==="MG" && name==="mg07ev") {
      add("mg07");
    } else if (brand==="福特" && (m=/^(领睿|领裕)(?:phev|插电混动)$/.exec(name))) {
      add(m[1]); add(m[1]+"新能源");
    } else if (brand==="本田" && name==="皓影phev") {
      add("皓影"); add("皓影新能源");
    } else if (brand==="丰田" && name==="威兰达phev") {
      add("威兰达"); add("威兰达新能源");
    } else if (brand==="雷克萨斯" && name==="雷克萨斯nxphev") {
      add("雷克萨斯nx"); add("雷克萨斯nx新能源");
    } else if (brand==="电动屋" && name==="电动屋悦01") {
      add("悦01");
    } else if (brand==="英力士" && name==="掷弹兵") {
      add("英力士掷弹兵");
    }
    return out;
  }

  function profileSeries(row) {
    var list=profileSeriesCandidates(row);
    return list[list.length-1];
  }

  function profileTrim(series,name,year,price,profile) {
    var edition=metricEdition(series,year,name,price);
    if (!edition) return "";
    var text=JSON.parse(edition)[2];
    if (/^海豹0[678]$/.test(series) && /^(?:dm-i|ev)/.test(text)) {
      text=text.replace(/(\d{3,4})km/,"$1");
    }
    if (/^eπ00[78]$/.test(series)) {
      // Only remove a test-cycle distance independently supplied by this column.
      text=text.replace(/^(纯电|增程)版/,"$1");
      var distance=profile?.["CLTC纯电续航(km)"];
      if (/^\d{2,4}$/.test(distance)) text=text.replace(new RegExp("^(纯电|增程)"+distance+"km"),"$1");
    }
    return text;
  }

  var SEAT_CN_WORDS={2:"两二",3:"三",4:"四",5:"五",6:"六",7:"七",8:"八",9:"九"};
  function normalizeTurbodieselToken(text) {
    return text.replace(/(\d\.\d)t(?:ci(?![a-z])|d(?!ct|sg|ht)(?=xwd|dct|dsg|dht|cvt|at|[^a-z]|$))-?/g,"$1t");
  }
  function gearboxFamily(text,extra="") {
    var combined=String(text||"")+" "+String(extra||"");
    if (!combined.trim()) return "";
    var normalized=normalizeTurbodieselToken(combined.toLowerCase());
    var found=new Set();
    if (/(?:^|(?<=[^a-z\d]|\d\.\d[tl]))(?:1[0-2]|[1-9])?(?:dct|dsg)(?=xwd|[^a-z]|$)|双离合/.test(normalized)) found.add("dct");
    if (/(?:^|(?<=[^a-z\d]|\d\.\d[tl]))(?:e-?cvt|cvt)(?=xwd|[^a-z]|$)|无级变速/.test(normalized)) found.add("cvt");
    if (/(?:^|(?<=[^a-z\d]|\d\.\d[tl]))(?:1[0-2]|[1-9])?dht(?=xwd|[^a-z]|$)|混动专用/.test(normalized)) found.add("dht");
    if (/(?:^|(?<=[^a-z\d]|\d\.\d[tl]))(?:1[0-2]|[1-9])?amt(?=xwd|[^a-z]|$)|机械式自动|序列变速|(?:^|[^a-z])isr(?![a-z])/.test(normalized)) found.add("amt");
    if (/(?:^|(?<=[^a-z\d]|\d\.\d[tl]))(?:1[0-2]|[1-9])?at(?=xwd|[^a-z]|$)|手自一体|液力变矩/.test(normalized)) found.add("at");
    if (/固定齿比|单速变速/.test(normalized)) found.add("single");
    return found.size===1 ? Array.from(found)[0] : found.size>1 ? "mixed" : "";
  }
  function gearboxGearCount(text,extra="") {
    var combined=String(text||"")+" "+String(extra||"");
    if (!combined.trim()) return "";
    var normalized=normalizeTurbodieselToken(combined.toLowerCase());
    var found=new Set();
    for (var m of normalized.matchAll(/(?:^|(?<=[^a-z\d]|\d\.\d[tl]))(1[0-2]|[1-9])(?:(?:dct|dsg|dht|amt|at|mt)(?=xwd|[^a-z]|$)|[挡档速])/g)) {
      found.add(m[1]);
    }
    return found.size===1 ? Array.from(found)[0] : found.size>1 ? "mixed" : "";
  }
  function extractDisplacements(text) {
    var norm=normalizeTurbodieselToken(String(text||"").toLowerCase());
    return Array.from(new Set(norm.match(/(?<!\d)\d\.\d[tl](?=xwd|awd|fwd|rwd|dct|dsg|dht|e-?cvt|cvt|amt|at|mt|[^a-z]|$)/g) || []));
  }
  function stripVerifiedNonPowertrain(series,text,info) {
    var out=text;
    var code=/([a-z]{2,5})$/.exec(series);
    if (code && out.startsWith(code[1]) && /^\d/.test(out.slice(code[1].length))) {
      out=out.slice(code[1].length);
    }
    var range=info["CLTC纯电续航(km)"];
    if (/^\d{2,4}$/.test(range)) out=out.replace(new RegExp(range+"km","g"),range);
    var seats=Number(info["座位数(个)"]);
    if (SEAT_CN_WORDS[seats]) {
      out=out.replace(new RegExp("(?:"+seats+"|["+SEAT_CN_WORDS[seats]+"])座","g"),"");
    }
    var energy=energyClassOf(profileEnergy(info));
    if (energy==="bev") out=out.replace(/纯电版?/g,"");
    else if (energy==="erev") out=out.replace(/增程版?/g,"");
    else if (energy==="phev") out=out.replace(/插电混动|插混|phev|dm-?i/g,"");
    else if (energy==="hev") out=out.replace(/智能电混双擎|双擎/g,"");
    var drive=driveClassOf(info["驱动方式"]);
    if (drive==="awd") out=out.replace(/双电机四驱|四驱|双电机/g,"");
    else if (drive==="fwd") out=out.replace(/两驱|前驱|单电机/g,"");
    else if (drive==="rwd") out=out.replace(/两驱|后驱|单电机/g,"");
    return out;
  }
  function canonicalProfileTrim(series,text,info,row,otherText) {
    if (!text || !info) return "";
    // Strip only verified non-powertrain tokens first, then guard manual/MT,
    // displacement, intake, gearbox family, and gear count before stripping
    // gearbox or displacement tokens.
    var out=stripVerifiedNonPowertrain(series,text,info);
    var otherOut=stripVerifiedNonPowertrain(series,otherText,info);
    var gearFields=Object.keys(row).filter(k=>k.includes("变速")).map(k=>String(row[k]||"")).join(" ");
    var speedFields=Object.keys(row).filter(k=>k.includes("挡位") || k.includes("档位")).map(k=>{
      var v=cleanText(row[k]);
      return /^(?:1[0-2]|[1-9])$/.test(v) ? v+"挡" : v;
    }).join(" ");
    var allGearFields=(gearFields+" "+speedFields).trim();
    var manual=/手动|(?:^|[^a-z])(?:\d{1,2})?mt(?![a-z])/i.test(text+" "+out+" "+otherText+" "+otherOut+" "+allGearFields);
    var dispA=extractDisplacements(text+" "+out), dispB=extractDisplacements(otherText+" "+otherOut);
    if (dispA.length && dispB.length && dispA.join(",")!==dispB.join(",")) return "";
    var rowDispRaw=cleanText(row["排量(L)"]);
    var rowDispMatch=/^(\d+(?:\.\d+)?)\s*[tl]?$/i.exec(rowDispRaw);
    var intakeRaw=cleanText(row["进气形式"]);
    var rowTurbo=intakeRaw && !/[|/]/.test(intakeRaw) && /增压/.test(intakeRaw);
    var rowNa=intakeRaw && !/[|/]/.test(intakeRaw) && /自然吸气/.test(intakeRaw);
    if (rowDispMatch || rowTurbo || rowNa) {
      var rowDisp=rowDispMatch ? Number(rowDispMatch[1]).toFixed(1) : "";
      for (var d of dispA.concat(dispB)) {
        if (rowDisp && Number(d.slice(0,-1)).toFixed(1)!==rowDisp) return "";
        if (rowTurbo && d.endsWith("l")) return "";
        if (rowNa && d.endsWith("t")) return "";
      }
    }
    var gearA=gearboxFamily(text+" "+out,allGearFields), gearB=gearboxFamily(otherText+" "+otherOut);
    if (gearA==="mixed" || gearB==="mixed" || (gearA && gearB && gearA!==gearB)) return "";
    var gearsA=gearboxGearCount(text+" "+out,allGearFields), gearsB=gearboxGearCount(otherText+" "+otherOut);
    if (gearsA==="mixed" || gearsB==="mixed" || (gearsA && gearsB && gearsA!==gearsB)) return "";
    if (!manual) {
      out=normalizeTurbodieselToken(out)
        .replace(/(?:^|(?<=[^a-z\d]|\d\.\d[tl]))(?:1[0-2]|[1-9])?(?:dct|dsg|dht)(?=xwd|[^a-z]|$)/g,"")
        .replace(/(?:^|(?<=[^a-z\d]|\d\.\d[tl]))(?:e-?cvt|cvt)(?=xwd|[^a-z]|$)/g,"")
        .replace(/(?:^|(?<=[^a-z\d]|\d\.\d[tl]))(?:1[0-2]|[1-9])?at(?=xwd|[^a-z]|$)/g,"")
        .replace(/手自一体|(?:^|(?<=\d\.\d[tl]|xwd))自动(?!泊车|驾驶|巡航|领航|大灯|头灯|空调|启停|驻车|变道|避让|导航|跟车|防眩|折叠|雨刷|雨刮|闭锁|解锁|尾门)/g,"");
    }
    if (info["发动机最大功率(kW)"] && !unreported(row["发动机最大功率(kW)"])) {
      out=out.replace(/(?<!\d)\d\.\d[tl](?=xwd|[^a-z]|$)/g,"");
    }
    // Keep the number of each revision and the exact drivetrain. A missing
    // revision, sport designation or performance suffix is not equivalent.
    out=out.replace(/^第?([二三四五六七八九])次改款/,"改款$1");
    if (row["品牌"]==="奔驰" && driveClassOf(info["驱动方式"])==="awd") {
      if (/^奔驰(?:gl[ace]|gle|gls)轿跑$/.test(series)) out=out.replace(/轿跑suv/,"");
      if (series==="奔驰eqesuv") out=out.replace(/^eqesuv(?=\d{3}4matic)/,"");
      out=out.replace(/^((?:改款[二三四五六七八九]?)?[a-z]{1,4}\d{3}l?)(运动版|运动型|时尚型|豪华型)4matic$/,
        (_,model,grade)=>model+"4matic"+grade);
    }
    out=out.replace(/[-·]/g,"");
    if (out.length>2 && out.endsWith("版")) out=out.slice(0,-1);
    return out.length>=2 ? out : "";
  }

  function profileEnergy(info) {
    var fuel=info["能源类型"];
    return (fuel==="汽油" || fuel==="柴油") && info["发动机特有技术"]==="48V+启发电机" ?
      fuel+"+48V轻混系统" : fuel;
  }

  // Profiles are checked before the display layer reconciles energy labels.
  // Match the two 48V spellings only when each side independently names
  // the same base fuel. Keep the raw row and any unresolved split intact.
  function profileFuelReading(row, info) {
    var raw=row["能源类型"];
    if (typeof raw!=="string" || !raw.includes("|") || !/48\s*v/i.test(raw)) return raw;
    var fuel=cleanText(profileEnergy(info));
    if (!/^(?:汽油|柴油)\+48v轻混(?:系统)?$/.test(fuel)) return raw;
    var names=new Map();
    for (var part of splitDisplaySegments(raw)) {
      var label=stripSourceSegmentPrefix(part);
      names.set(cleanText(label),label);
    }
    var explicit=qualifiedReport("能源类型",names,row);
    return explicit && cleanText(explicit).slice(0,2)===fuel.slice(0,2) ? explicit : raw;
  }

  function contraryProfile(row,info) {
    if (!info) return false;
    for (var [key,classify] of [["能源类型",energyClassOf],["驱动方式",driveClassOf]]) {
      if (!info[key] || unreported(row[key])) continue;
      var target=key==="能源类型" ? profileEnergy(info) : info[key];
      var reading=key==="能源类型" ? profileFuelReading(row,info) : row[key];
      var expected=classify(target), present=classify(reading);
      if (key==="能源类型" && /48V/i.test(target) &&
          (!/48V/i.test(reading) || (/柴油/.test(reading) && target.startsWith("汽油")) ||
           (/汽油/.test(reading) && target.startsWith("柴油")))) return true;
      if (/[|/]/.test(reading) || (expected && present && expected!==present)) return true;
    }
    if (info["座位数(个)"] && !unreported(row["座位数(个)"]) &&
        Number(info["座位数(个)"])!==Number(row["座位数(个)"])) return true;
    for (var field of ["发动机最大功率(kW)","电动机总功率(kW)"]) {
      if (!info[field] || unreported(row[field])) continue;
      var power=/^(\d+(?:\.\d+)?)(?:\(\d+Ps\))?$/i.exec(cleanText(row[field]));
      if (!power || Number(power[1])!==Number(info[field])) return true;
    }
    return false;
  }

  function matchesProfile(row,ref,allowCanonical=false) {
    var info=ref.profile;
    var refSeries=cleanText(ref.series);
    if (!info || modelYear(row)!==ref.year || priceSegment(row["官方指导价"])!==priceSegment(ref.price) ||
        !profileSeriesCandidates(row).includes(refSeries) ||
        !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(info["上市时间"]) || row["上市时间"]!==info["上市时间"]) return false;
    for (var field of ["长(mm)","宽(mm)","高(mm)","轴距(mm)","整备质量(kg)","座位数(个)"]) {
      var expected=ref.dimensions[field] || info[field];
      if (!expected && field==="轴距(mm)") continue;
      if (!(Number(expected)>0) || Number(row[field])!==Number(expected)) return false;
    }
    // Resolve a compound label in the canonical pass, after exact owners.
    var rowFuel=profileFuelReading(row,info);
    if (!allowCanonical && rowFuel!==row["能源类型"]) return false;
    rowFuel=String(rowFuel||"");
    var energy=energyClassOf(rowFuel), drive=driveClassOf(row["驱动方式"]);
    var profFuel=profileEnergy(info);
    if (!energy || energy!==energyClassOf(profFuel) || !drive || drive!==driveClassOf(info["驱动方式"]) ||
        /[|/]/.test(rowFuel+row["驱动方式"]) ||
        (/柴油/.test(rowFuel) && /汽油/.test(profFuel)) || (/汽油/.test(rowFuel) && /柴油/.test(profFuel))) return false;
    if (contraryProfile(row,info)) return false;
    var range=info["CLTC纯电续航(km)"];
    var rangeText=String(row["纯电续航(km)"] || "");
    var verifiedRange=range && rangeText.split(/\s*[·|/]\s*/).includes("CLTC:"+range);
    var namedDistance=/^\d{2,4}$/.test(range) && new RegExp("(?<!\\d)"+range+"km","i");
    // Two identical model names can quote the same distance without the
    // local row specifying its cycle. Do not promote the unlabelled range.
    var bothNamed=namedDistance && namedDistance.test(cleanText(row["车型名称"])) && namedDistance.test(cleanText(ref.name));
    if (range && /\d{2,4}km/i.test(row["车型名称"]) && !verifiedRange &&
        !(bothNamed && rangeText===range)) return false;
    var title=cleanText(row["车型名称"]), original=cleanText(row["车系"]);
    if (title.startsWith(original)) title=title.slice(original.length);
    var a=profileTrim(refSeries,title,ref.year,ref.price,info);
    var b=profileTrim(refSeries,ref.name,ref.year,ref.price,info);
    if (!!a && a===b) return true;
    if (!allowCanonical || !a || !b) return false;
    var ca=canonicalProfileTrim(refSeries,a,info,row,b);
    var cb=canonicalProfileTrim(refSeries,b,info,row,a);
    if (!ca || !cb) return false;
    if (ca===cb) return true;
    if (!namedDistance || (!verifiedRange && !bothNamed)) return false;
    // Omit a named CLTC distance only when the full remaining grade is
    // independently identical. Never strip bare numbers such as 500 or 4MATIC.
    function grade(title,canonical) {
      if (!namedDistance.test(title)) return canonical;
      var parts=canonical.split(range);
      if (parts.length!==2 || /\d$/.test(parts[0]) || /^\d/.test(parts[1])) return canonical;
      return parts.join("");
    }
    var left=grade(a,ca), right=grade(b,cb);
    return left.length>=2 && left===right && /[a-z\u4e00-\u9fff]/.test(left);
  }

  function sameConditionHardware(peers) {
    // Both aliases describe the same component. A common value in two
    // different option sets is insufficient to verify the edition.
    var hardware=[["电动机总功率(kW)"],["电池容量(kWh)","电池能量(kWh)"],
      ["激光雷达数量","激光雷达数量(个)"],["驱动电机数"],["发动机最大功率(kW)"]];
    if (hardware.some(fields=>{
      var readings=new Set();
      for (var row of peers) for (var field of fields) {
        for (var part of splitDisplaySegments(row[field])) {
          var text=stripSourceSegmentPrefix(part);
          if (unreported(text)) continue;
          if (/[/／、·;；]/.test(text)) return true;
          readings.add(cleanText(text));
        }
      }
      return readings.size>1;
    })) return false;
    // Compare the complete cycle-to-distance mapping, including any
    // unlabeled reading. Never align CLTC and WLTC by sorting numbers.
    var ranges=new Set();
    if (peers.some(row=>{
      if (unreported(row[ELECTRIC_RANGE_STANDARD])) return false;
      var values=parseMeasurementValues(row[ELECTRIC_RANGE_STANDARD],true);
      if (!values?.length) return true;
      var readings=new Map();
      for (var {standard,number} of values) {
        if (readings.has(standard) && readings.get(standard)!==number) return true;
        readings.set(standard,number);
      }
      ranges.add(JSON.stringify([...readings].sort()));
      return ranges.size>1;
    })) return false;
    return true;
  }

  // Only relax a generic ID collision for one independently dated PCauto column.
  // Legacy composite records sometimes repeat another supplier's trim ID
  // in the unscoped 车款ID slot. Keep votes and links tied to native IDs.
  function profileListingsCompatible(group, owners) {
    if (group.every(row=>group.every(other=>row===other || skuCompatible(row,other)))) return true;
    if (!owners || !sameConditionHardware(group)) return false;
    var links=group.flatMap(row=>row[SKU_SOURCE_LINKS]);
    if (!group.every(row=>row[SKU_SOURCE_LINKS].every(l=>owners.get(l.source+"|"+l.id)===row))) return false;
    for (var a of group) for (var b of group) {
      if (a===b || skuCompatible(a,b)) continue;
      var id=skuSourceId(a["车款ID"]);
      if (!id || id!==skuSourceId(b["车款ID"])) return false;
      var scoped=links.filter(l=>l.id===id);
      if (scoped.length!==1) return false;
      var source=scoped[0].source;
      var owner=owners.get(source+"|"+id);
      if ((owner!==a && owner!==b) || skuProviderIds(owner)[FIELD_PROVIDERS.indexOf(source)]!==id) return false;
      var echo=owner===a ? b : a;
      // The display summary drops "series only". Require the declaration
      // on the input which actually supplied the unscoped ID.
      var raw=(echo[SKU_INPUTS] || []).filter(item=>skuSourceId(item["车款ID"])===id);
      if (!raw.length || !raw.every(item=>{
        var names=String(item["数据来源"]||"").split(/[+＋/／|、,，;；]+/).map(t=>t.trim().replace(/^仅/,""));
        return names.includes(source) && !seriesOnlySources(item["数据来源"]).has(source) &&
          echo[SKU_SOURCE_LINKS].some(l=>names.includes(l.source));
      }) || skuProviderIds(echo).includes(id) || !skuCompatible(a,b,null,"profile")) return false;
    }
    return true;
  }

  function datedProfileOwners(rows,refs,owners) {
    var offers=new Map();
    for (var ref of refs) {
      if (!ref.profile) continue;
      var key=JSON.stringify([cleanText(ref.series),ref.year,priceSegment(ref.price)]);
      if (!offers.has(key)) offers.set(key,[]);
      offers.get(key).push(ref);
    }
    var matches=new Map(), claimed=new Map();
    for (var allowCanonical of [false,true]) {
      var groups=new Map();
      for (var row of rows) {
        if (matches.has(row)) continue;
        var seen=new Set(), pool=[];
        for (var candSeries of profileSeriesCandidates(row)) {
          var key=JSON.stringify([candSeries,modelYear(row),priceSegment(row["官方指导价"])]);
          for (var r of offers.get(key) || []) {
            if (seen.has(r)) continue;
            seen.add(r);
            if (matchesProfile(row,r,allowCanonical)) pool.push(r);
          }
        }
        for (var ref of pool) {
          if (!groups.has(ref)) groups.set(ref,[]);
          groups.get(ref).push(pool.length===1 && row[SKU_SOURCE_LINKS]?.length ? row : null);
        }
      }
      for (var [ref,candidates] of groups) {
        if (candidates.includes(null)) continue;
        // A second website can spell the same dated grade differently.
        // Retain exact owners and apply the full collision checks to all
        // peers before sharing the observation. No price-only matches.
        var group=(claimed.get(ref) || []).concat(candidates);
        var links=group.flatMap(row=>row[SKU_SOURCE_LINKS]);
        if (new Set(links.map(l=>l.source)).size!==links.length ||
            new Set(group.map(row=>row["品牌"])).size!==1) continue;
        if (!profileListingsCompatible(group,owners)) continue;
        claimed.set(ref,group);
        for (var row of group) matches.set(row,ref);
      }
    }
    return matches;
  }

  // Legacy Autohome batches captured selected equipment groups, not a
  // replacement filter sheet. A later group supersedes its aliases together.
  // Keep untouched observations in their original dated record.
  function earlierFilterFields(values, partial) {
    const observed=new Set(Object.keys(partial).map(strictEquipmentKey));
    const replaced=new Set(observed);
    const extra={
      auto_headlight:["大灯功能"],bluetooth_key:["钥匙类型"],mirror_memory:["外后视镜功能"],
      seat_memory:["座椅记忆功能","电动座椅记忆","电动座椅记忆功能","座椅功能","前排座椅功能",
        "第二排座椅功能","主驾驶座椅功能","副驾驶座椅功能"]
    };
    for (const rule of state.config.conditions || []) {
      if (!Object.hasOwn(FILTER_FEATURES,rule.id)) continue;
      const group=[...(rule.fields||[]),...(rule.genericFields||[]),...(extra[rule.id]||[])].map(strictEquipmentKey);
      if (group.some(field=>observed.has(field))) for (const field of group) replaced.add(field);
    }
    return Object.fromEntries(Object.entries(values).filter(([field])=>!replaced.has(strictEquipmentKey(field))));
  }

  // Match complete editions before consuming an individual feature. The
  // extra source never changes the SKU, its price, or its primary links.
  function conditionProofs(rows,feed,excluded=new Map()) {
    var matched=new Map(), pc=new Map(), axes=["长(mm)","宽(mm)","高(mm)","轴距(mm)"];
    var native=key=>typeof key==="string" && /^[1-9]\d{0,11}$/.test(key);
    var dated=day=>typeof day==="string" && /^20\d\d-\d\d-\d\d$/.test(day) &&
      Date.parse(day)<=Date.now() && new Date(day).toISOString().slice(0,10)===day;
    var byId=new Map(), owners=new Map(), editions=new Map(), requests=new Map();
    function keep(row,ref) {
      if (!matched.has(row)) matched.set(row,[]);
      matched.get(row).push(ref);
    }
    function remember(ref) {
      var key=ref.source+"|"+ref.id;
      if (!byId.has(key)) { byId.set(key,ref); return; }
      var prev=byId.get(key);
      if (!prev || prev.day===ref.day && (prev.sha256!==ref.sha256 || prev.name!==ref.name || prev.price!==ref.price ||
          prev.year!==ref.year || prev.series!==ref.series || prev.seriesId!==ref.seriesId)) { byId.set(key,null); return; }
      if (ref.day>prev.day) byId.set(key,ref);
    }
    if (feed?.version===1 && dated(feed.observedOn) && Array.isArray(feed.records) && feed.records.length<=30000) {
      for (var item of feed.records) {
        var day=item?.day ?? feed.observedOn;
        if (!item || !METRIC_PROVIDERS.includes(item.source) || !native(item.id) || !native(item.seriesId) ||
            !dated(day) || day>feed.observedOn || !/^[a-f0-9]{64}$/.test(item.sha256) ||
            ![item.name,item.series,item.year,item.price].every(s=>typeof s==="string" && s.length && s.length<=512) ||
            !metricEdition(item.series,item.year,item.name,item.price) || !item.values || typeof item.values!=="object" ||
            Array.isArray(item.values)) continue;
        var ref={...item,day};
        if (ref.source==="太平洋汽车") {
          if ("editionId" in ref && !native(ref.editionId)) continue;
          ref.url="https://price.pcauto.com.cn/"+(ref.editionId?"s"+ref.editionId:"sg"+ref.seriesId)+"/config.html";
          ref.dimensions=ref.values;
          ref.observedOn=day;
          ref.features=ref.values;
        }
        remember(ref);
      }
    }
    var supplementary=state.conditionProfiles;
    if (supplementary?.version===1 && Array.isArray(supplementary.records) && supplementary.records.length<=30000) {
      for (var item of supplementary.records) {
        if (!item || !native(item.id) || !native(item.seriesId) || !dated(item.day) ||
            ("editionId" in item && !native(item.editionId)) ||
            ![item.features,item.profile,item.values,item.dimensions].every(v=>v && typeof v==="object" && !Array.isArray(v))) continue;
        var url="https://price.pcauto.com.cn/"+(item.editionId ? "s"+item.editionId : "sg"+item.seriesId)+"/config.html";
        var ref={...item,url,source:"太平洋汽车",observedOn:item.day};
        if (!validMetricRecord(ref) || !metricEdition(item.series,item.year,item.name,item.price)) continue;
        var prior=byId.get(ref.source+"|"+ref.id);
        if (prior?.day===item.day && prior.sha256===item.sha256 && prior.seriesId===ref.seriesId &&
            prior.series===ref.series && prior.price===ref.price && prior.name===ref.name && prior.year===ref.year) {
          byId.set(ref.source+"|"+ref.id,ref);
        } else remember(ref);
      }
    }
    var current=state.metricFeed?.featureRecords;
    if (state.metricFeed?.schema===1 && Array.isArray(current) && current.length<=30000) {
      for (var fact of current) {
        if (fact?.source==="太平洋汽车" && validMetricRecord(fact) && dated(fact.observedOn) &&
            fact.features && typeof fact.features==="object" && !Array.isArray(fact.features)) {
          remember({...fact,day:fact.observedOn});
        }
      }
    }
    for (var ref of byId.values()) {
      if (!ref) continue;
      if (ref.source==="太平洋汽车") { pc.set(ref.id,ref); continue; }
      var key=ref.source+"|"+metricEdition(ref.series,ref.year,ref.name,ref.price);
      editions.set(key,editions.has(key) ? null : ref);
    }
    function aligned(row,values,minimum) {
      var count=0;
      for (var field of axes) {
        if (!values[field] || unreported(row[field]) || isMissingColumnObservation(row[field])) continue;
        if (!(Number(values[field])>0) || Number(values[field])!==Number(row[field])) return false;
        count++;
      }
      return count>=minimum;
    }
    for (var row of rows) {
      for (var link of row[SKU_SOURCE_LINKS]||[]) {
        var key=link.source+"|"+link.id;
        owners.set(key,owners.has(key) ? null : row);
      }
    }
    var precise=new Map();
    if (pc.size) {
      var hits=metricOwners(rows,{schema:1,records:Array.from(pc.values())});
      precise=datedProfileOwners(rows,pc.values(),owners);
      for (var [row,ref] of precise) {
        if (!hits.has(row)) hits.set(row,[ref]);
      }
      for (var [row,refs] of hits) for (var ref of refs) {
        var month=ref.profile?.["上市时间"];
        // The ordinary exact-title path checks fewer dimensions. A combined
        // 48V label must bind to this specific full profile before use.
        var resolvedFuel=ref.profile && profileFuelReading(row,ref.profile)!==row["能源类型"];
        if ((resolvedFuel && precise.get(row)!==ref) || contraryProfile(row,ref.profile) ||
            (month && /^\d{4}-\d{2}$/.test(row["上市时间"]) && month!==row["上市时间"])) {
          // The same edition can also enter through archived measurements.
          // A contradiction belongs to the row and this PCauto ID only.
          if (!excluded.has(row)) excluded.set(row,new Set());
          excluded.get(row).add(ref.id);
          continue;
        }
        if (!aligned(row,ref.dimensions,3)) continue;
        if (precise.has(row) && precise.get(row)!==ref) continue;
        keep(row,{...ref,measurements:ref.values,values:ref.features});
      }
    }
    for (var row of rows) {
      var links=row[SKU_SOURCE_LINKS]||[], series=row["车系"],year=modelYear(row);
      var price=priceSegment(normalizePriceText(row["官方指导价"]));
      if (!links.length || !price || !year) continue;
      var inputs=(row[SKU_INPUTS]||[]).filter(it=>modelYear(it)===year && cleanText(it["车系"])===cleanText(series) &&
        priceSegment(normalizePriceText(it["官方指导价"]))===price);
      for (var link of links) {
        var key=link.source+"|"+link.id;
        if (owners.get(key)!==row) continue;
        var names=new Set(inputs.filter(it=>skuSourceLinks(it).some(l=>l.source===link.source && l.id===link.id))
          .map(it=>metricEdition(series,year,it["车型名称"],price)).filter(Boolean));
        if (!names.size) continue;
        var ref=byId.get(key);
        var exact=ref && year===ref.year && sameProviderSeries(row,ref,link) && aligned(row,ref.values,0) &&
          names.has(metricEdition(series,year,ref.name,ref.price));
        var market=state.marketFeed?.[marketKey(row,link.source,link.id)];
        var batch=market?.filterReadings;
        var sample=Array.isArray(batch) ? batch : null;
        var identity=market?.trimIdentity;
        if (!sample && Array.isArray(identity) && identity.length===5 && native(identity[1]) &&
            /^[a-f0-9]{64}$/.test(identity[4])) {
          // Earlier batches stored individual groups. Only the identity
          // captured in that exact batch can anchor one of those groups.
          var values=Object.create(null), tag=identity[0];
          for (var field of ["远程启动","远程控制"]) {
            var tuple=market[field];
            if (Array.isArray(tuple) && tuple[1]===tag) values[field]=tuple[2];
          }
          for (var [field,group] of Object.entries(market.equipment||{})) {
            if (!Array.isArray(group) || group[0]!==tag || !Array.isArray(group[1]) || !Array.isArray(group[2])) continue;
            var tokens=group[1].map(t=>"●"+t).concat(group[2].map(t=>"○"+t));
            if (tokens.length && !Object.hasOwn(values,field)) values[field]=tokens.join("|");
          }
          sample=[tag,identity[2],identity[3],values];
        }
        var stamp=sample && /^aws-raw-(\d{4})(\d\d)(\d\d)T\d{6}Z$/.exec(sample[0]);
        var day=stamp && stamp.slice(1).join("-");
        var live=sample && dated(day) && typeof sample[1]==="string" && typeof sample[2]==="string" &&
          names.has(metricEdition(series,year,sample[1],sample[2])) && sample[3] && typeof sample[3]==="object";
        if (live && (!exact || day>=ref.day)) keep(row,{...link,day,values:sample[3]});
        if (exact && (!live || day<ref.day || day===ref.day && !batch)) keep(row,{...ref,url:link.url});
        else if (exact && live && aligned(row,ref.values,3) && !contraryProfile(row,ref.values) &&
            metricEdition(series,year,sample[1],sample[2])===metricEdition(series,year,ref.name,ref.price)) {
          if (batch===undefined && link.source==="汽车之家" && identity[1]===ref.seriesId) {
            keep(row,{...ref,url:link.url,values:earlierFilterFields(ref.values,sample[3])});
          } else if (Array.isArray(batch) && batch.length===4 && !Array.isArray(sample[3]) &&
              (identity?.[0]!==sample[0] || Array.isArray(identity) && identity[1]===ref.seriesId &&
                metricEdition(series,year,identity[2],identity[3])===metricEdition(series,year,ref.name,ref.price)) &&
              Object.keys(sample[3]).length && Object.entries(sample[3]).every(([field,text])=>
                featureColumns().has(field) && typeof text==="string" && text.length && text.length<=800 &&
                !/[:：<>\x00-\x1f]/.test(text))) {
            // capture_wide intentionally omits dimensions and specifications.
            // Keep their original timestamp and price. A new feature list
            // still replaces every earlier feature, even an omitted one.
            const specs=Object.entries(ref.values).filter(([field])=>EDITION_FIELDS.has(field));
            keep(row,{...ref,url:link.url,values:Object.fromEntries(specs)});
          }
        }
      }
      for (var it of inputs) {
        var edition=metricEdition(series,year,it["车型名称"],price);
        if (!edition || !skuSourceLinks(it).some(l=>owners.get(l.source+"|"+l.id)===row)) continue;
        for (var source of ["汽车之家","易车","懂车帝"]) {
          if (links.some(l=>l.source===source) || atomicSources(it["数据来源"]).includes(source)) continue;
          var ref=editions.get(source+"|"+edition);
          if (!ref || owners.has(source+"|"+ref.id) || !aligned(row,ref.values,3)) continue;
          if (["整备质量(kg)","座位数(个)","能源类型","驱动方式"].some(k=>ref.values[k] &&
              !unreported(row[k]) && !isMissingColumnObservation(row[k]) && cleanText(row[k])!==cleanText(ref.values[k]))) continue;
          if (!requests.has(ref)) requests.set(ref,new Set());
          requests.get(ref).add(row);
        }
      }
    }
    for (var [ref,set] of requests) {
      if (set.size!==1) continue;
      var target=set.values().next().value;
      var url=skuSourceLinks({"品牌":target["品牌"],"车系":target["车系"],"数据来源":ref.source,
        ["车款ID_"+ref.source]:ref.id}).find(l=>l.source===ref.source && l.id===ref.id)?.url;
      if (url) keep(target,{...ref,url});
    }
    // Disjoint Chinese listings remain separate SKUs. Use the original
    // supplier's dated filter evidence only after checking the full edition.
    var physical=["长(mm)","宽(mm)","高(mm)","轴距(mm)","整备质量(kg)","座位数(个)"];
    function grade(row) {
      var key=metricEdition(row["车系"],modelYear(row),row["车型名称"],row["官方指导价"]);
      if (!key) return "";
      var text=JSON.parse(key)[2];
      if (energyClassOf(row["能源类型"])==="bev") text=text.replace(/^纯电版?(?=\d)/,"");
      if (energyClassOf(row["能源类型"])==="erev") text=text.replace(/^增程版?(?=\d)/,"");
      return text.length>2 ? text.replace(/版$/,"") : text;
    }
    var candidates=rows.filter(row=>row[SKU_SOURCE_LINKS]?.length && row["品牌"] &&
      /^\d{4}-(?:0[1-9]|1[0-2])$/.test(row["上市时间"]) &&
      energyClassOf(row["能源类型"]) && driveClassOf(row["驱动方式"]) &&
      !/[|/]/.test(row["能源类型"]+row["驱动方式"]) && skuPriceSet(row).length===1 &&
      physical.every(field=>Number(row[field])>0) && grade(row));
    var cohorts=CarsCore.groupRows(candidates,row=>({key:JSON.stringify([
      row["品牌"],cleanText(row["车系"]),modelYear(row),priceSegment(row["官方指导价"]),
      row["上市时间"],cleanText(row["能源类型"]),cleanText(row["驱动方式"]),
      ...physical.map(field=>Number(row[field]))
    ])}));
    for (var {rows:peers} of cohorts) {
      if (peers.length<2 || peers.length>3) continue;
      var links=peers.flatMap(row=>row[SKU_SOURCE_LINKS]);
      if (new Set(links.map(l=>l.source)).size!==links.length ||
          !peers.every(row=>row[SKU_SOURCE_LINKS].every(l=>owners.get(l.source+"|"+l.id)===row))) continue;
      // Distinct grade names require the same independently matched PCauto
      // column. Neither a common price nor a transitive match can anchor it.
      var ids=new Set(peers.flatMap(row=>(matched.get(row)||[]).filter(r=>r.source==="太平洋汽车").map(r=>r.id)));
      var sameProfile=ids.size===1 && peers.every(row=>ids.has(precise.get(row)?.id));
      if (ids.size>1 || (!sameProfile && new Set(peers.map(grade)).size!==1) ||
          !profileListingsCompatible(peers,sameProfile ? owners : null) || !sameConditionHardware(peers)) continue;
      // Snapshot the native claims before adding anything. Keep every
      // reading from a provider together, including negatives and options.
      var nativeFacts=peers.flatMap(row=>(matched.get(row)||[]).filter(ref=>
        ref.source!=="太平洋汽车" && ref.url && owners.get(ref.source+"|"+ref.id)===row));
      for (var target of peers) {
        var present=new Set((matched.get(target)||[]).map(r=>r.source));
        for (var ref of nativeFacts) {
          if (!present.has(ref.source)) keep(target,ref);
        }
      }
    }
    return matched;
  }

  function attachConditionProofs(row,proofs) {
    if (!proofs?.length) return;
    var index=row[AUDIT].capabilities;
    row[AUDIT].conditionProofs=proofs;
    for (var {source,id,day,url,values} of proofs) {
      // PCauto can explicitly supply vehicle start over the phone even when
      // its separate switch is absent. Neither cell describes the other.
      var appStart=source==="太平洋汽车" && values["远程启动"]==="×" &&
        typeof values["手机App远程控制"]==="string" && !/[:：<>\x00-\x1f]/.test(values["手机App远程控制"]) &&
        values["手机App远程控制"].length<=800 && /(?:^|\|)[●○]车辆启动(?:\||$)/.test(values["手机App远程控制"]);
      for (var [field,text] of Object.entries(values)) {
        if (!featureColumns().has(field) || typeof text!=="string" || !text || text.length>800 ||
            /[:：<>\x00-\x1f]/.test(text)) continue;
        if (appStart && field==="远程启动") continue;
        var proof={id,day,url};
        if (appStart && field==="手机App远程控制") proof.scope="独立远程启动项为无，App 列明车辆启动";
        if (source==="太平洋汽车" && field==="远程启动" && text==="×" &&
            values["手机App远程控制"]!=="×") {
          proof.switchOnly=true;
          proof.scope="防盗配置的独立启动项，未否定 App 车辆启动";
        }
        captureCapability(index,field,text,source,proof);
      }
    }
  }

  function profileMeasurements(metrics,row,proofs) {
    if (!proofs) return;
    for (var ref of proofs) {
      if (ref.source!=="太平洋汽车" || !ref.profile || !ref.measurements) continue;
      // Join the profile to the same evidence pool before resolving any
      // empty field. A profile is not a second vote from the same site.
      var entries=metrics.get(row) || [];
      var previous=entries.filter(r=>r.source===ref.source);
      if (previous.some(r=>r.id!==ref.id)) continue;
      var values={};
      for (var [field,value] of Object.entries(ref.measurements)) {
        if (!METRIC_FIELDS.has(field) || typeof value!=="string" || !/^\d{1,7}(?:\.\d{1,6})?$/.test(value)) continue;
        if (!previous.some(r=>Object.hasOwn(r.values,field) && Number(r.values[field])===Number(value))) values[field]=value;
      }
      if (Object.keys(values).length) metrics.set(row,[...entries,{...ref,values}]);
    }
  }

  var PROFILE_FIELDS=["官方指导价","长(mm)","宽(mm)","高(mm)","轴距(mm)","座位数(个)",
    "整备质量(kg)","能源类型","驱动方式","后悬挂形式","百公里加速(s)","最高车速(km/h)","纯电续航(km)"];

  function agreesWithProfile(field,value,sample) {
    if (typeof sample!=="string" || unreported(sample) || unreported(value) ||
        sample.length>64 || /[<>|\x00-\x1f]|:\/\//.test(sample)) return false;
    if (field==="官方指导价") return !!priceSegment(sample) && priceSegment(value)===priceSegment(sample);
    if (field==="纯电续航(km)") {
      // A CLTC observation cannot corroborate the other cycles in a mixed cell.
      return /^\d{2,4}$/.test(sample) && cleanText(value)==="cltc:"+sample;
    }
    if (field==="能源类型") {
      if (value==="48V轻混系统" && /^(?:汽油|柴油)\+48V轻混系统$/.test(sample)) return true;
      return canonicalEnergyValue(String(value))===canonicalEnergyValue(sample);
    }
    if (field==="后悬挂形式") return marketFact(field,String(value))===marketFact(field,sample);
    if (field==="驱动方式") return cleanText(value)===cleanText(sample);
    return /^\d+(?:\.\d+)?$/.test(sample) && Number(sample)>0 && Number(value)===Number(sample);
  }

  // A merged export can still contain an unattributed, older number.
  // Count independent providers, including exact dated specifications,
  // only when every named reading agrees with one of the original numbers.
  function confirmDatedNumbers(row,proofs) {
    for (const field of ["长(mm)","高(mm)","百公里加速(s)","最高车速(km/h)"]) {
      const note=row[AUDIT].notes.get(field);
      if (note?.status!=="差异待核" || !note.facts?.length || note.official || note.alternatives ||
          note.resolution || note.panelStatus || row[MANUFACTURER_REPORTS]?.has(field)) continue;
      const original=note.facts, anonymous=original.filter(f=>f.source==="来源未细分");
      if (!anonymous.length || !original.every(f=>agreesWithProfile(field,f.text,f.text))) continue;
      const named=original.filter(f=>f.source!=="来源未细分");
      if (!named.every(f=>METRIC_PROVIDERS.includes(f.source))) continue;
      const key=field==="百公里加速(s)" ? "官方0-100km/h加速(s)" : field;
      const reports=[];
      for (const ref of proofs) {
        const value=ref.source==="太平洋汽车" ? (ref.profile?.[key] ?? ref.dimensions?.[key]) : ref.values[key];
        if (value!=null) reports.push({source:ref.source,text:value});
      }
      if (!reports.length) continue;
      const all=named.concat(reports), value=reports[0].text;
      if (new Set(all.map(f=>f.source)).size<2 || !all.every(f=>agreesWithProfile(field,value,f.text)) ||
          !original.some(f=>agreesWithProfile(field,value,f.text))) continue;
      const displayed=columnObservedTerms(row[field]);
      if (!displayed.some(v=>agreesWithProfile(field,v,value)) ||
          !displayed.every(v=>original.some(f=>agreesWithProfile(field,v,f.text)))) continue;
      row[field]=value;
      note.status="多源一致（忽略未细分旧值）";
      note.previousReadings=[...new Set(anonymous.map(f=>f.text).filter(v=>Number(v)!==Number(value)))];
    }
  }

  function confirmProfileFields(row) {
    var audit=row[AUDIT], proofs=audit.conditionProofs;
    delete audit.conditionProofs;
    if (!proofs || flagged(audit.notes.get("官方指导价"))) return;
    confirmDatedNumbers(row,proofs);
    for (var ref of proofs) {
      var info=ref.source==="太平洋汽车" ? {...ref.dimensions,...ref.profile} : ref.values;
      for (var field of PROFILE_FIELDS) {
        var sample=field==="官方指导价" ? ref.price : field==="能源类型" ? profileEnergy(info) :
          info[field==="百公里加速(s)" ? "官方0-100km/h加速(s)" : field==="纯电续航(km)" ? "CLTC纯电续航(km)" : field];
        if (!sample) continue;
        var note=audit.notes.get(field);
        if (flagged(note) || note?.resolution || note?.alternatives ||
            !agreesWithProfile(field,row[field],sample)) continue;
        // A broad weight label is useful only for corroborating an existing
        // curb mass. Never use it to fill, or to choose between conflicting values.
        var index=audit.profileMatches ||= new Map();
        if (!index.has(field)) index.set(field,new Map());
        var original=field==="能源类型" && info["发动机特有技术"] && sample!==info["能源类型"] ?
          info["能源类型"]+" · 发动机特有技术 "+info["发动机特有技术"] : sample;
        index.get(field).set(ref.source,{id:ref.id,day:ref.day,url:ref.url,value:original});
      }
    }
  }

  // Two suppliers can disagree on the precise geometry or powertrain
  // while giving the same answer to a narrower exclusion. Never clear the
  // raw field dispute, and require an explicit classification for every term.
  function checkExclusions(row) {
    function check(column,id,pattern,explanation) {
      const note=row[AUDIT].notes.get(column);
      if (!flagged(note) || !note.facts?.length || note.official || note.alternatives || note.resolution ||
          note.panelStatus || row[MANUFACTURER_REPORTS]?.has(column)) return;
      const values=columnObservedTerms(row[column]);
      if (!values.length || !values.every(v=>pattern.test(v)) || !note.facts.every(f=>pattern.test(f.text))) return;
      const named=new Set(note.facts.map(f=>f.source).filter(s=>FIELD_PROVIDERS.includes(s)));
      if (named.size>=2) note.filterAgreement={id,explanation};
    }
    check("后悬挂形式","exclude_rear_torsion_beam",
      /^(?:双叉臂|梯形连杆|连杆支柱|(?:双|三|四|五|多)连杆)式?独立悬[架挂]$/,
      "多源均指向独立后悬架，排除扭力梁的筛选结果一致，具体结构仍待核");
    check("能源类型","exclude_non_plug",/^(?:汽油|柴油)(?:\+48V轻混系统)?$/,
      "多源均指向不可插电车型，具体能源类型仍待核");
  }

  function projectConditionSupport(row) {
    // The trim adapter can normalize a folding-seat option even when the
    // manufacturer's original label is not a direct filter column.
    const flat=FILTER_FEATURES.front_seat_flat;
    const table=row[MANUFACTURER_REPORTS]?.get(flat) || [];
    const verified=row[AUDIT].notes.get(flat)?.official;
    const reports=table.map(item=>item.reference);
    if (verified) reports.push(verified);
    for (const ref of reports) {
      if (ref?.trimVerified && /^[●○]$/.test(ref.value)) {
        captureCapability(row[AUDIT].capabilities,flat,ref.value,"车企",{url:ref.url,day:ref.date});
      }
    }
    // Restore the capability, never a stronger grade than the evidence.
    // Keep the full list and option grades in the source details.
    for (var id of ["remote_start","bev_heat_pump","rain_sensor_wiper","mirror_memory","seat_memory","sentry_mode","rear_wheel_steering"]) {
      var field=FILTER_FEATURES[id], facts=row[AUDIT].capabilities.get(id);
      if (!facts || !unreported(row[field]) || flagged(row[AUDIT].notes.get(field)) ||
          facts.some(f=>f.negative) || !facts.some(f=>f.positive && f.proof)) continue;
      if (id==="bev_heat_pump" && energyClassOf(row["能源类型"])!=="bev") continue;
      row[field]=id==="rain_sensor_wiper" ? "雨量感应式" : "支持";
    }
  }

  function addCapability(index,id,source,label,text,positive,negative,proof,optional) {
    if (!positive && !negative) return;
    if (!index.has(id)) index.set(id,[]);
    var list=index.get(id);
    var hit=list.find(f=>f.source===source && f.label===label && f.text===text);
    if (!hit) {
      hit={source,label,text,positive:!!positive,negative:!!negative,proof};
      list.push(hit);
    } else if (proof && (!hit.proof || hit.proof.day<proof.day)) hit.proof=proof;
    if (optional) hit.optional=true;
  }

  function captureCapability(index,field,raw,origin,proof) {
    var split=VALUE_COLUMN_PATTERN.exec(field);
    var label=split ? split[1] : field;
    if (!featureColumns().has(label)) return;
    var grouped=new Map(),source=origin;
    for (var part of splitDisplaySegments(raw)) {
      var provider=/^(汽车之家|懂车帝|易车)\s*[:：]/.exec(part);
      if (provider) source=provider[1];
      if (!grouped.has(source)) grouped.set(source,[]);
      grouped.get(source).push(stripSourceSegmentPrefix(part));
    }
    for (var [source,parts] of grouped) {
      var text=parts.join("|"), value=split ? parts.map(x=>x+" "+split[2]).join("|") : text;
      if (!text || unreported(text)) continue;
      function record(id,result) {
        addCapability(index,id,source,field,text,result.positive,result.negative,proof,id==="city_navigation" && result.optional);
      }
      for (var rule of state.config.conditions || []) {
        if (!Object.hasOwn(FILTER_FEATURES,rule.id)) continue;
        var direct=rule.fields?.includes(label), group=rule.genericFields?.includes(label);
        if (rule.id==="city_navigation" && (direct || group)) {
          const road=label==="辅助驾驶路段";
          const accepted=direct || road ? rule.cityNavigationValues || [] : navigationCityValues(rule);
          // An unmarked road type, or a whole navigation group with only
          // highway coverage, says nothing about availability in the city.
          if (split && !accepted.includes(split[2])) continue;
          if (group && !/城市|城区/.test(value)) continue;
          record(rule.id,typedEquipmentValueEvidence(value,accepted,direct,road || !!proof && group));
        } else if (rule.id==="seat_memory" && (direct || /^(?:电动)?座椅记忆(?:功能)?$/.test(label))) {
          var memory=typedEquipmentValueEvidence(value,["驾驶位","主驾驶位","副驾驶位","驾驶席","副驾驶席","主驾","副驾","前排","后排","第二排","第三排","记忆"],true);
          record(rule.id,memory);
        } else if ((rule.id==="seat_memory" && /座椅功能$/.test(label)) ||
                   (rule.id==="mirror_memory" && label==="外后视镜功能")) {
          var member=typedEquipmentValueEvidence(value,["记忆","位置记忆","电动记忆",rule.id==="mirror_memory"?"后视镜记忆":"座椅记忆"],false);
          if (member.positive) record(rule.id,member);
        } else if (rule.id==="remote_control" && direct) {
          var commands=typedEquipmentValueEvidence(value,rule.controlValues || [],!group);
          if (commands.positive) record(rule.id,commands);
        } else if (direct && rule.id==="mirror_memory") {
          var legacy=label==="外后视镜记忆" && !proof;
          var memory=typedEquipmentValueEvidence(value,MIRROR_MEMORY_VALUES,!legacy);
          if (legacy && /^(?:支持|是|有)$/.test(value)) memory.positive=true;
          record(rule.id,memory);
        } else if (direct && ["sentry_mode","rear_wheel_steering","front_seat_flat"].includes(rule.id)) {
          record(rule.id,strictEquipmentEvidence(value,{}));
        } else if (rule.id==="auto_headlight" && label==="大灯功能") {
          record(rule.id,typedEquipmentValueEvidence(value,["自动开闭","自动大灯","自动头灯"],false));
        } else if (rule.id==="rain_sensor_wiper" && WIPER_FIELDS.has(label)) {
          var modes=[];
          collectWiperValue(modes,label,text,split?.[2],source);
          record(rule.id,{positive:hasRainWiper(modes),negative:modes.some(v=>v.state==="absent" && (!v.mode||v.mode==="雨量感应式"))});
        } else if (rule.id==="remote_start" && (direct || group)) {
          var startup=typedEquipmentValueEvidence(value,["车辆启动","发动机启动","远程启动"],direct);
          // A bare negative in the app list does not negate a dedicated switch.
          if (group && !startup.positive && !/车辆启动|发动机启动|远程启动/.test(value)) continue;
          record(rule.id,startup);
        } else if (rule.id==="bluetooth_key" && (direct || label==="钥匙类型")) {
          var keyTypes=rule.keyTechnologies?.flat() || [];
          var keys=typedEquipmentValueEvidence(value,keyTypes,keyTypes.includes(label));
          // A denial of one key technology is not a denial of the alternatives.
          if (keys.positive) record(rule.id,{positive:true});
        } else if (rule.id==="tire_pressure_display" && (direct||group)) {
          var display=group ? typedEquipmentValueEvidence(value,["胎压显示","胎压胎温显示"],false) : strictEquipmentEvidence(text,{});
          record(rule.id,{positive:display.positive,negative:display.negative && (!group || /胎压显示/.test(value))});
        } else if (direct && !split && (rule.id==="auto_headlight" || rule.id==="bev_heat_pump")) {
          record(rule.id,strictEquipmentEvidence(text,{}));
        }
      }
    }
  }

  // Positive compound headings are manufacturer statements about particular
  // equipment. A dash or cross for a bundle or a seat never negates its peers.
  var officialFeatureLabels=new Map();
  for (const [featureId,headings] of Object.entries({
    auto_headlight:["自动开启前大灯","大灯感光自动开闭","前大灯感光自动开启功能","自动大灯(大灯高度可调,可延时照明)",
      "大灯自动感应开启/关闭","大灯自动启闭及未关提醒","自动大灯带延时照明","自动感应式头灯",
      "自动LED大灯","大灯自动开启&延时关闭功能","自动大灯+高度电动调节","矩阵式LED自动大灯"],
    rain_sensor_wiper:["带雨量传感器的风挡玻璃雨刮器","车速雨量双感应无骨雨刮"],
    bev_heat_pump:["热泵自动空调","高效节能热泵","寒区冬季极热空调(热泵+风暖PTC+水暖PTC)"],
    bluetooth_key:["手机无感蓝牙钥匙","手机蓝牙无感车钥匙","手机蓝牙钥匙功能","智能蓝牙钥匙","无感蓝牙钥匙","数字蓝牙钥匙",
      "手机数字钥匙+蓝牙钥匙","智能数字钥匙**(UWB*/NFC*)","手机UWB钥匙","智能手机蓝牙钥匙",
      "手机智能蓝牙钥匙","数字钥匙3.0(包含UWB数字钥匙)",
      "APP智能蓝牙钥匙(主要包括钥匙分享、车门解锁、车门闭锁、车辆启动等)",
      "车辆控制·蓝牙钥匙(钥匙分享、车门解锁/上锁等)"],
    remote_control:["APP远程操控/监测","手机APP远程控制/监测","智云互联手机远程控制及服务",
      "APP远程车控","手机APP远程车控","远程APP车控","手机远程控车","APP远程控车",
      "手机APP远程操控(空调,车窗)","APP智能远程控制(主要包括控制车门/空调/鸣笛/近光灯/双闪等)",
      "手机远程控制(远程开启车辆/空调/座椅加热/后备箱等)",
      "车辆控制·手机APP(一键备车、远程控制车门/车窗、充电管理、能量管理)"],
    seat_memory:["主驾座椅记忆带迎宾功能","副驾座椅记忆带迎宾功能","前排座椅记忆及礼让迎宾",
      "前排座椅记忆及礼让功能","主驾座椅记忆及迎宾功能","前排座椅记忆系统","前排座椅记忆+迎宾",
      "带记忆功能的可电动调节驾驶员座椅","驾驶席座椅记忆及智能进出功能","主副驾座椅记忆",
      "主/副驾座椅记忆/迎宾","驾驶席座椅调节·记忆功能","驾驶席座椅记忆功能","主驾座椅记忆(3档)",
      "前排座椅带记忆功能","前排座椅记忆及轻松进出","主驾座椅记忆+迎宾功能","副驾座椅记忆功能",
      "前排座椅电动调节+记忆","主驾座椅·位置记忆","司机侧座椅记忆功能","主驾座椅记忆系统",
      "主驾座椅-记忆","前排座椅加热/通风/按摩/记忆","前排座椅电动调节,驾驶者座椅带记忆功能",
      "主驾驶席座椅记忆功能","主驾座椅记忆/迎宾/通风/加热","副驾座椅记忆/通风/加热/老板键"],
    mirror_memory:["外后视镜(带电动折叠/加热/记忆/盲区监测)","外后视镜加热/记忆功能/电动折叠/倒车下翻",
      "可加热电动折叠外后视镜·记忆功能及倒车自动角度调节","外后视镜电加热+电调带记忆+倒车自调节+照地灯",
      "多功能外后视镜(带LED转向灯、电动调节、加热功能、记忆功能、停车自动折叠)",
      "外后视镜电动调节、加热、电动折叠、自动防眩目、记忆、倒车下翻","外后视镜电动折叠/加热/记忆功能",
      "可加热自动折叠外后视镜(驾驶席防眩光,倒车自动角度调节,带记忆功能)","多功能外后视镜(带记忆功能)",
      "外后视镜自动折叠、电动调节记忆、电加热除雾、倒车自动下翻"],
    rear_wheel_steering:["线控后轮转向","智慧四轮转向系统","整体式主动后轮转向系统"],
    sentry_mode:["哨兵模式/远程视频监控","千里眼(即时查看车辆周边情况)4","哨兵模式1"]
  })) {
    for (const heading of headings) officialFeatureLabels.set(heading.toLowerCase(),featureId);
  }

  function officialCapability(field,text,additional=[]) {
    var name=field.normalize("NFKC").replace(/\s/g,"");
    var rawTrim=String(text||"").trim();
    var val=rawTrim.normalize("NFKC");
    if (/选装包|套装|套餐|权益|赠送|升级包|需另|可订阅|即将|后续|暂未|待开放|需开通/.test(name+val)) return;
    var mark=rawTrim==="〇" || /^(?:●|标配|标准配置|支持|是|○|选配|选装)$/.test(val);
    var absent=/^(?:×|不支持|未配备)$/.test(val);
    if (mark && /^(?:车辆控制·)?APP智能远程控制\(主要包括远程启动车辆\/控制车门\/空调\/(?:鸣笛\/)?近光灯(?:\/双闪)?等\)$/i.test(name)) {
      additional.push(["remote_control",true]);
      return ["remote_start",true];
    }
    if (mark && /^(?:发动机远程启动\/关闭|智慧魔方钥匙_远程启动发动机)$/.test(name)) return ["remote_start",true];
    if (mark && name==="手机APP及钥匙远程启动") {
      additional.push(["remote_control",true]);
      return ["remote_start",true];
    }
    if ((mark || /^[●○]\(\d+年\)$/.test(val)) &&
        /^(?:车辆控制·)?APP智能蓝牙钥匙\(主要包括(?:钥匙分享、)?车门解锁、车门闭锁、车辆启动(?:、后备箱开锁)?等\)$/.test(name)) {
      return ["bluetooth_key",true];
    }
    var role=officialFeatureLabels.get(name.toLowerCase());
    if (mark && role) return [role,true];
    // Multiple explicit functions in one cell retain one original statement.
    if (mark && /^手机(?:APP)?远程控制(?:及|\+)蓝牙(?:数字)?钥匙$/i.test(name)) {
      additional.push(["remote_control",true]);
      return ["bluetooth_key",true];
    }
    if (/^(?:(?:智能|(?:手机)?APP|钥匙|发动机|智慧魔方钥匙-)?远程(?:遥控)?启动(?:发动机|功能|系统)?|(?:钥匙)?遥控启动|远程发动机启动)$/i.test(name) && (mark||absent)) {
      if (mark && /^(?:手机)?APP远程启动$/i.test(name)) additional.push(["remote_control",true]);
      return ["remote_start",!absent];
    }
    if (/^(?:(?:手机APP|手机|APP)?远程控制(?:功能)?|手机APP控制功能|手机APP远程功能)$/i.test(name) &&
        !/不支持|不含|未配备|未开放|不提供|暂不|禁止|限制|×/.test(val)) {
      var startup=/(?:^|[、,，/|\s])(?:●|○)?(?:车辆启动|发动机启动|远程启动)(?:$|[、,，/|\s])/.test(val) ||
        (name==="远程控制" && /(?:^|[\s、,，/|])[●○]引擎(?:$|[\s、,，/|])/.test(val));
      var remote=(/^(?:手机|APP)/i.test(name) && (/(?:^|[\s、,])[●○](?:车门控制|车窗控制|车锁控制|空调控制)(?:$|[\s、,])/.test(val) ||
        (name==="手机APP控制功能" && /^远程启动、车锁、车窗、/.test(val)))) ||
        (name==="远程控制" && /(?:^|[\s、,，/|])[●○](?:车门|车窗|空调)(?:$|[\s、,，/|])/.test(val));
      if (startup && remote) additional.push(["remote_control",true]);
      if (startup) return ["remote_start",true];
      if (remote) return ["remote_control",true];
    }
    if (mark && /^(?:蓝牙数字钥匙|手机APP蓝牙钥匙|手机蓝牙钥匙3\.0)\*\d{1,2}$/i.test(name)) return ["bluetooth_key",true];
    if ((name==="数字钥匙" && /^蓝牙\/NFC(?:\/UWB)?$/i.test(val)) ||
        (name==="钥匙类型" && /^●遥控实体\s*●手机蓝牙\s*●手机星闪\s*●NFC卡片$/.test(val)) ||
        (name==="钥匙" && /(?:^|\s)●数字钥匙\(蓝牙\+星闪\s*\d{0,2}\s*\)(?:\s*[●○]|$)/.test(val) &&
          !/不支持|未配备|×/.test(val))) return ["bluetooth_key",true];
    if (name==="感应雨刷功能" && /^[●○]\s*雨量感应式雨刷$/.test(val)) return ["rain_sensor_wiper",true];
    if (/^(?:前排|电动|驾驶位)?座椅(?:位置)?记忆(?:功能)?$/.test(name) &&
        /^[●○](?:主驾|驾驶位|\(仅主驾\)|3组|主\/(?:-|●)副)$/.test(val)) return ["seat_memory",true];
    if (/^外后视镜(?:功能)?$/.test(name) && !/不|未|×|无\s*(?:后视镜)?记忆|关闭记忆|取消/.test(val) &&
        /(?:^|[\s、])[●○]?(?:后视镜记忆|记忆)(?:$|[\s、])/.test(val)) return ["mirror_memory",true];
    if (mark && /^(?:手机(?:APP)?蓝牙(?:车|虚拟)?钥匙|(?:手机)?蓝牙数字钥匙|蓝牙钥匙|(?:手机)?UWB数字钥匙|BLE数字钥匙|数字钥匙\(手机蓝牙控制\)|手机钱包数字钥匙\(UWB&NFC\))$/i.test(name)) return ["bluetooth_key",true];
    if (/^(?:车钥匙|钥匙类型|遥控钥匙类型|数字钥匙)$/.test(name) &&
        /(?:^|[、,，/|\s])(?:●|○)?(?:手机)?(?:蓝牙|UWB数字|蓝牙数字)钥匙(?:$|[、,，/|\s×x])/i.test(val) &&
        !/未配备|不支持|手表|实体/.test(val)) return ["bluetooth_key",true];
    if (/热泵空调系统$/.test(name) && !/非热泵|不含|无热泵|预留/.test(name) && /^(?:双|三|四)温区$/.test(val)) {
      return ["bev_heat_pump",true];
    }
    if (mark||absent) {
      if (/^(?:主驾(?:\/副驾)?|驾驶员|前排|电动)?座椅(?:位置)?记忆(?:功能)?$/.test(name)) return ["seat_memory",!absent];
      if (/^(?:电动)?外后视镜(?:位置)?记忆(?:功能|系统)?$/.test(name)) return ["mirror_memory",!absent];
      if (/^(?:哨兵模式|千里眼|哨兵模式\/千里眼)$/.test(name)) return ["sentry_mode",!absent];
      if (/^(?:主动)?(?:后轮|后桥|四轮)(?:主动)?转向(?:系统)?$/.test(name)) return ["rear_wheel_steering",!absent];
      if (/^前排座椅(?:完全)?放平(?:功能)?$/.test(name)) return ["front_seat_flat",!absent];
      if (/^手机(?:APP)?远程控制(?:功能|系统)?$/i.test(name)) return ["remote_control",!absent];
      if (/^(?:LED)?(?:前?大灯自动(?:感光)?(?:开启(?:\/关闭)?|启闭|开闭|开关|感应开启)(?:系统|功能)?|自动(?:感应)?(?:前大灯|大灯|头灯)(?:系统|功能)?)$/i.test(name)) return ["auto_headlight",!absent];
      if (/(?:胎压|TPMS)/i.test(name) && /数显|显示/.test(name) && !/报警灯|不显示/.test(name)) return ["tire_pressure_display",!absent];
      if (/热泵(?:空调|系统)|(?:空调|热管理系统).*含热泵/.test(name) && !/非热泵|不含|无热泵|预留/.test(name)) return ["bev_heat_pump",!absent];
      if (/雨量感应/.test(name) && /雨(?:刷|刮)/.test(name)) return ["rain_sensor_wiper",!absent];
    }
    if (/(?:胎压|TPMS)/i.test(name) && /^(?:[●○]\s*)?(?:胎压显示|\(数字显示\)|数值显示)$/.test(val)) return ["tire_pressure_display",true];
    // This establishes documented availability, not a current subscription.
    // Keep the stated duration in the source line, never infer it from remote control alone.
    if (mark && /^远程车控\(含发动机启动(?:,服务有效期\d+年\)|\)\(有效期\d+年\))$/.test(name)) {
      return ["remote_start",true];
    }
    if (/雨(?:刷|刮)/.test(name) && /^(?:[●○]\s*)?雨量感应式?$/.test(val)) return ["rain_sensor_wiper",true];
  }

  function capabilityVerdict(row,id) {
    var facts=row[AUDIT]?.capabilities?.get(id);
    if (!facts?.length) return null;
    var positive=facts.some(f=>f.positive);
    // PCauto's anti-theft switch and the phone's vehicle-start action are
    // separate controls. Do not let a dash in one deny the other channel.
    var appOnly=id==="remote_start" && positive && facts.filter(f=>f.positive).every(f=>
      METRIC_PROVIDERS.includes(f.source) && /远程控制|远程操控|远程功能/i.test(f.label) &&
      /车辆启动|发动机启动|远程启动/.test(f.text));
    var negative=facts.some(f=>f.negative && !(appOnly && f.proof?.switchOnly));
    var sources=new Set(facts.filter(f=>f.positive && (METRIC_PROVIDERS.includes(f.source)||f.source==="车企")).map(f=>f.source));
    return {facts,positive,negative,sources,appOnly,status:positive && negative ? "冲突" :
      !positive ? "不支持" : sources.size>1 ? "多源一致" : sources.size===1 ? "单源提供" : "待补证"};
  }

  const cabinFields = {
    vehicle_fridge:"车载冰箱", magnetic_mount:"可磁吸点位", powered_threaded_port:"螺纹供电接口"
  };
  function cabinConfigured(id) {
    return (state.config?.conditions||[]).some(c=>c.id===id);
  }
  const cabinHiddenInputs=new Set(["下沉式车载冰箱_2","冰箱+越野包","冰箱包","智享冰箱桌板套装","智能冷暖冰箱","豪华座舱套装(含冰箱)"]);
  const cabinHint=/冰箱|冷暖箱|冷藏箱|冷藏柜|磁吸|螺纹/;
  const powerDenied=/(?:非|未|不|无|无法|没有|不含|不支持|不带|不可|不能|未提供|不提供)(?:带电|取电|供电|充电|通电|电源|支持供电)|无源|(?:^|[^0-9])0个带电螺纹/;
  const powerClaim=/^(?:[●○])?(?:可|自带|支持)?(?:带电|供电|取电|[1-9]\d*(?:\.\d+)?W)(?:供电)?$/i;
  function cabinKind(name, value) {
    // A control, the trim around an appliance and a separately sold accessory
    // do not establish that the vehicle has the corresponding hardware.
    if (/便携|移动式|外接|改装|预留|预装位|安装位|选购附件|冰箱(?:贴|饰板|面板|支架|电源|插座|接口|控制|开关|盖板)|(?:冷暖箱|冷藏箱)控制/.test(name)) return;
    if (/^(?:不含|不带|无|未配备)(?!菌|痕)/.test(name) && !(powerDenied.test(name) && /螺纹/.test(name))) return;
    if (/^(?:冰箱包|冰箱\+越野包|(?:豪华)?座舱套装\(含冰箱\)|智[能享]冰箱桌板套装\d*)$/.test(name)) return "vehicle_fridge";
    if (/(?:车载|内置|中央|中控|扶手|集成|冷热|冷暖|压缩机|智能|恒冷|双温|冷藏|后排|[0-9](?:L|升)).{0,16}(?:冰箱|冷暖箱|冷藏箱|冷藏柜)|^(?:冰箱|冷暖箱|冷藏箱|冷藏柜)$/.test(name)) {
      return "vehicle_fridge";
    }
    if (!/非磁吸|不支持磁吸|无磁吸/.test(name) && /磁吸(?:点位?|安装点|挂点|固定点|位|[1-9]\d*个|(?:生态|多功能)?(?:拓展|扩展)?(?:接口|点位?|位置|空间|位|坞))/.test(name) &&
        !/拓展件|扩展件|磁吸(?:式)?无线充|手机支架|磁吸.*差速锁|MagSafe/i.test(name)) return "magnetic_mount";
    // Require a power claim on the same connector, not a wattage from a
    // neighbouring charger. A count of mechanical threads alone is neutral.
    if (!/螺纹/.test(name)) return;
    if (/挂钩|转接|适配器|充电器|支架|拓展件|扩展件|电源线|延长线|充电线|保护盖|防尘盖|数据线/.test(name+value)) return;
    if (/螺纹(?:式|生态)?(?:供电|取电|带电|电源)(?:接)?(?:口|孔|座)/.test(name)) return "powered_threaded_port";
    const port=/螺纹(?:生态|拓展|扩展|安装|标准)?(?:接)?(?:口|孔|座|点位?)/;
    if (!port.test(name)) return;
    // An explicit denial on the connector is counter-evidence, even if
    // another source lists powered threads for this trim.
    if (powerDenied.test(name) || powerDenied.test(value)) return "powered_threaded_port";
    const power=/(?:带电|供电|取电|充电|电源|[1-9]\d*(?:\.\d+)?W)(?:的|式|1\/4["″]?(?:英寸)?|标准|生态)*螺纹|螺纹(?:生态|拓展|扩展|标准)?(?:接)?(?:口|孔|座|点位?)[(,，:：]*(?:本身|可|自带|新增|带有|支持|内置)*(?:[1-9]\d*(?:\.\d+)?W|供电|带电|取电|充电|电源)/i;
    if (power.test(name) || power.test(value) || /螺纹接口(?:供电)?功率\(W\)/i.test(name) ||
        powerClaim.test(value)) return "powered_threaded_port";
  }
  function captureCabin(facts, field, raw, origin, reference, packaged=false) {
    // _1 is a package description. Only _2 or a structured package
    // status can show whether the package is offered on this particular SKU.
    if (!cabinHint.test(field) || /_1$/.test(field) || raw==null || typeof raw==="object") return;
    packaged=packaged || /_2$/.test(field);
    const label=field.normalize("NFKC").replace(/\s+/g,"").replace(/_\d+$/,"");
    for (const part of splitDisplaySegments(raw)) {
      const source=/^(汽车之家|懂车帝|易车)\s*[:：]/.exec(part)?.[1] || origin;
      const text=stripSourceSegmentPrefix(part).trim();
      const value=text.normalize("NFKC").replace(/\s+/g,"");
      if (!value || /^(?:[-—―━–－]+|暂无|待查|未知|待定|未公布|未提供|N\/A|null)$/i.test(value)) continue;
      const id=cabinKind(label,value);
      if (!id) continue;
      const unavailable=/^(?:[×✕✖]|无$|否$|没有|未配|不配|不提供|不支持|不带|不含|不可选|无法选|停止选|已取消|0(?:个|处|组|L|W)?$)/i.test(value);
      const deniesPower=id==="powered_threaded_port" && powerDenied.test(label);
      if (deniesPower && unavailable) continue;
      const negative=unavailable || deniesPower || (id==="powered_threaded_port" && powerDenied.test(value));
      // A missing package does not deny the same equipment in another bundle.
      if (negative && (packaged || /套装|冰箱包|配置包|升级包|座椅|空调|扬声器|\+/.test(label))) continue;
      if (!negative && /不支持|不供电|无供电|无电|无源|未配备|不带电|仅预留|预告|暂未|需另购|商城购买|待开放|不含/.test(label+value)) continue;
      const optional=/^(?:○|选装|选配|可选|可选装|¥[1-9]|[1-9][\d,]*元)/.test(value);
      const standard=/^(?:●|标配|标准配置)/.test(value);
      const offered=/^(?:是|有|支持|配备|具备|提供|已配备|可用)$/.test(value);
      const present=/^(?:带电|供电|取电)$/.test(value) ||
        (id==="powered_threaded_port" && powerClaim.test(value)) ||
        (id==="vehicle_fridge" && /^(?:冷藏|冷冻|制冷|保鲜|压缩机|电动开[合启]|[1-9]\d*(?:\.\d+)?(?:L|升))/i.test(value)) ||
        (id!=="vehicle_fridge" && /^(?:[1-9]\d*(?:个|处|组|W)?(?:\(|$)|(?:支持)?[1-9]\d*W供电|.*带电螺纹孔)/i.test(value));
      if (!(negative || standard || optional || offered || (!packaged && present))) continue;
      const grade=negative?"absent":optional?"optional":standard?"standard":"reported";
      if (!facts.has(id)) facts.set(id,[]);
      const list=facts.get(id);
      if (!list.some(f=>f.source===source && f.label===field && f.text===text))
        list.push({source,label:field,text,grade,reference});
    }
  }
  function cabinInput(facts,item,source) {
    for (const key of Object.keys(item)) {
      if (cabinHint.test(key)) captureCabin(facts,key,item[key],source);
    }
    // The description alone says nothing about availability on this trim.
    for (const [name,pack] of Object.entries(readOptionPackages(item["选装包列表"]))) {
      if (!pack || !pack["状态"]) continue;
      for (const part of [name,...String(pack["描述"]||"").split(/[、，,;；+\n]/)]) {
        if (cabinHint.test(part) && !/不含|未配|不提供|不支持|另购/.test(part))
          captureCabin(facts,part,pack["状态"],source,null,true);
      }
    }
  }
  function cabinGrade(id,list) {
    return CarsCore.resolveAvailability(list,id,f=>[id,f.grade==="reported"?"standard":f.grade]);
  }
  function projectCabin(row) {
    const facts=row[AUDIT].cabin;
    const panel=row[OEM_PANEL];
    if (panel && !panel.trim.highlights) {
      for (const [name,raw] of panel.entries) captureCabin(facts,name,raw,"车企",panel.url);
    }
    for (const rule of reviewedRules("cabinInterfaces")) {
      if (!matchesTrimScope(row,rule)) continue;
      const trim=cleanText(row["车型名称"]).replace(/\s/g,"").replace(/^(?:小米)?(?:YU7|SU7)/i,"")
        .replace(/^(?:20\d\d款)?(?:\d+km)?/i,"");
      if (!rule.versions.some(name=>cleanText(name)===trim)) continue;
      for (const [id,label] of Object.entries(rule.features)) {
        if (Object.hasOwn(cabinFields,id)) captureCabin(facts,label,"支持","车型资料",rule.url);
      }
    }
    for (const [id,list] of facts) {
      if (!cabinConfigured(id)) continue;
      const field=cabinFields[id], grade=cabinGrade(id,list);
      const conflict=grade==="absent" && list.some(f=>f.grade!=="absent");
      const status=conflict?"冲突":grade==="absent"?"未配备":grade==="optional"?"选配":
        list.some(f=>f.grade==="standard")?"标配":"支持";
      row[field]=status;
      // Only a matched table column or a reviewed trim reference supplies
      // a URL here. A list of SKUs and an unattributed cell supply no votes.
      const sources=new Set(list.map(f=>f.source).filter(s=>METRIC_PROVIDERS.includes(s)));
      const linked=source=>list.some(f=>f.source===source && /^https:\/\/[^/\s]+\//.test(f.reference));
      if (linked("车企")) sources.add("车企");
      // Reviewed material may itself quote the OEM or a platform. It can
      // establish a single source but never a second independent vote.
      if (!sources.size && linked("车型资料")) sources.add("车型资料");
      row[AUDIT].notes.set(field,{column:field,status:conflict?"冲突":"原始记录",
        cabin:{id,grade,sources:[...sources]},
        facts:list.map(f=>({source:f.source,text:f.label+" · "+f.text,reference:f.reference}))});
    }
  }

  function fieldAudit(row, aliases, reverseAliases, page) {
    var items = row[SKU_INPUTS] || [];
    var capabilities = new Map();
    const cabin=new Map();
    var watched = featureColumns();
    var reports = new Map();
    var notes = new Map();
    var witnesses = 0;
    var presentWarranties = Object.keys(row).filter(function (key) { return /质保|保修/.test(key); });
    var links = new Set((row[SKU_SOURCE_LINKS] || []).map(function (link) { return link.source; }));
    function add(key, source, text, raw, rawScalar) {
      if (!text || /^(?:[-－—]+|未知|暂无|待查|未提供|未公布|暂无报价|待公布|N\/A)$/i.test(text)) { return; }
      if (!reports.has(key)) { reports.set(key, []); }
      var entry = {source:source, text:text, raw:raw};
      if (rawScalar) { entry.rawScalar = rawScalar; }
      reports.get(key).push(entry);
    }
    items.forEach(function (item) {
      var sources = atomicSources(item["数据来源"]);
      var origin = sources.length === 1 && !seriesOnlySources(item["数据来源"]).has(sources[0]) ? sources[0] : "来源未细分";
      cabinInput(cabin,item,origin);
      Object.keys(item).forEach(function (field) {
        var raw = item[field];
        if (raw == null || raw === "" || raw === "-" || typeof raw === "object") { return; }
        if (/^__|ID$|链接$|^上市状态|^选装包列表$|^(?:数据来源|交叉核验|核验来源|车系|车型名称|品牌|年款|源车型名称|易车上市状态)$/.test(field)) { return; }
        var key = field === "遥控钥匙类型" ? KEY_TYPES : aliases[field] || VERIFIED_SPELLING_ALIASES[field] || field;
        if (watched.has(field) || watched.has(key)) {
          captureCapability(capabilities,watched.has(field) ? field : key,raw,origin);
        }
        // Keep the provider while folding unitless sensor columns. Never reintroduce
        // a retired list when a clean, unit-qualified field has already replaced it.
        if (SENSOR_COUNT_FIELDS.includes(key) && row[key]==null && item[key+"(个)"]==null &&
            String(row[key+"(个)"] || "").includes("|")) {
          key+="(个)";
        }
        if (key===BODY_STYLE || key===BODY_FRAME) { return; }
        if (SCOPED_SPECS.has(key)) {
          var reportSource=origin;
          splitDisplaySegments(raw).forEach(function (part) {
            var tag=/^(汽车之家|懂车帝|易车)[:：]/.exec(part);
            if (tag) { reportSource=tag[1]; }
            add(key,reportSource,stripSourceSegmentPrefix(part),field+" · "+part);
          });
          return;
        }
        if (key===AUDIO_BRAND || key===AMPLIFIER) {
          // Keep the source boundary until both the name/value and status
          // have been read. A status-only report cannot label another source.
          add(key,origin,String(raw),field+" · "+raw);
          return;
        }
        if (field==="充电时间(小时)") {
          durationParts(raw).forEach(function ([name,reading,rawNum]) {
            var provider=/^(汽车之家|懂车帝|易车)[:：]/.exec(reading);
            add(name,provider?provider[1]:origin,stripSourceSegmentPrefix(reading),field+" · "+raw,rawNum);
          });
          return;
        }
        var use = field==="power_consumption_v3" ? ENERGY_USE :
          /(?:电耗|耗电|电能消耗)/.test(field) && consumptionField(field);
        if (use) {
          var pieces = splitDisplaySegments(raw).filter(part => isObservedColumnSegment(stripSourceSegmentPrefix(part)));
          var readings = pieces.map(part => consumptionReading(use,field,part));
          if (readings.length && readings.every(Boolean)) {
            readings.forEach(function (reading, i) {
              var source = /^(汽车之家|懂车帝|易车)\s*[:：]/.exec(pieces[i]);
              var name = reading.column;
              if (!reports.has(name)) { reports.set(name, []); }
              reports.get(name).push({source:source ? source[1] : origin, text:stripSourceSegmentPrefix(pieces[i]),
                field:field, raw:field + " · " + pieces[i]});
            });
            if (field !== ENERGY_USE && field !== ROAD_TEST_USE) { delete row[field]; }
            if (use === ENERGY_USE && field === use && readings.every(r => r.column === ROAD_TEST_USE)) {
              delete row[use];
            }
            return;
          }
        }
        if (/质保|保修/.test(key)) {
          scopedWarranty(key, raw, function (scoped, provider, term) {
            add(scoped, provider || origin, term, field + " · " + raw);
          });
          return;
        }
        if (items.length === 1 && !String(raw).includes("|") && key === field && !Object.prototype.hasOwnProperty.call(reverseAliases, key)) { return; }
        if (row[key] == null && !(field === "遥控钥匙类型" && row[field])) { return; }
        if (CYCLE_MEASUREMENT_COLUMNS.has(key)) {
          var blocks = splitDisplaySegments(raw).map(function (piece) {
            return parseMeasurementValues(piece, true, cycleMeasurementUnitPattern(key));
          });
          if (blocks.every(Boolean)) {
            var measurements = blocks.flat();
            var fieldCycle = field.match(/CLTC|WLTC|NEDC|WLTP|EPA|工信部/i);
            measurements.forEach(function (m) {
              var tag = m.standard || (fieldCycle ? (fieldCycle[0] === "工信部" ? "工信部" : fieldCycle[0].toUpperCase()) : "");
              if (key === ELECTRIC_RANGE_STANDARD && (m.number === "999" || m.number === "0")) { return; }
              add(key, m.source || origin, (tag ? tag + ":" : "") + m.number, field + " · " + raw, (tag ? tag + ":" : "") + (m.rawNumber || m.number));
            });
            return;
          }
        }
        var bucketSource=origin;
        splitDisplaySegments(raw).forEach(function (piece) {
          var provider = /^(汽车之家|懂车帝|易车)\s*[:：]/.exec(piece);
          if (provider) bucketSource=provider[1];
          var value = stripSourceSegmentPrefix(piece);
          if (isSensorCountColumn(key) &&
              /^\d{1,2}\s*个(?:\s*[／/]\s*\d{1,2}\s*个)+$/.test(value)) {
            value.split(/[／/]/).forEach(count=>add(key,bucketSource,
              count.replace(/\s*个\s*$/,"").trim(),field+" · "+piece));
            return;
          }
          if (key === "厂商" && manufacturerPrice(value)) { return; }
          if (CYCLE_MEASUREMENT_COLUMNS.has(key)) {
            var cycle = field.match(/CLTC|WLTC|NEDC|WLTP|EPA|工信部/i);
            if (cycle && /^\d/.test(value)) { value = cycle[0] + ":" + value; }
          }
          add(key, bucketSource, value, field + " · " + piece);
        });
      });
    });
    if (page) {
      var prior=reports.get(RADIUS) || [];
      if (prior.some(f=>f.source==="懂车帝" || !measurementPatterns.get(RADIUS).test(f.text))) {
        page=null;
      } else {
        add(RADIUS,"懂车帝",page.text,"懂车帝参数页 · "+page.text);
        if (!prior.length) { row[RADIUS]=measurementValue(RADIUS,page.text); }
      }
    }
    presentWarranties.forEach(function (key) {
      if (!reports.has(key) && ((OWNER_TERMS[key] && reports.has(OWNER_TERMS[key])) ||
          (key==="整车质保" && reports.has(CORE_WARRANTY)))) { delete row[key]; }
    });
    // Keep simple source labels apart from the heavier disagreement records.
    var origins = [[],[],[]];
    reports.forEach(function (facts, column) {
      if (METRIC_FIELDS.has(column)) {
        notes.set(column,{column,facts,status:"原始记录"});
      }
      if (facts.length===1 && String(row[column])===facts[0].text) {
        var slot=FIELD_PROVIDERS.indexOf(facts[0].source);
        if (slot>=0) { origins[slot].push(column); }
      }
      if (SCOPED_SPECS.has(column)) {
        // Reconcile these after attaching the exact provider/trim option records.
        notes.set(column,{column,facts,status:"原始记录"});
        return;
      }
      if (column===AUDIO_BRAND || column===AMPLIFIER) {
        // Count only independently linked reports of the same nonempty set.
        var seen=new Map();
        for (var fact of facts) {
          for (var entry of audioEntries(column,fact.text,fact.source)) {
            if (!seen.has(entry.source)) { seen.set(entry.source,new Set()); }
            seen.get(entry.source).add(entry.name);
          }
        }
        if (seen.size>1 && Array.from(seen.keys()).every(source=>links.has(source)) &&
            new Set(Array.from(seen.values(),items=>JSON.stringify(Array.from(items).sort()))).size===1) { witnesses++; }
        notes.set(column,{column,facts,status:"原始记录"});
        return;
      }
      if ((column === ENERGY_USE || column === ROAD_TEST_USE) &&
          reconcileConsumption(row,column,facts,notes)) { return; }
      if (reconcileMeasurementScopes(row,column,facts,notes)) { return; }
      var warranty = /质保|保修/.test(column);
      if (facts.length < 2 && !warranty) { return; }
      if (/^(快充|慢充)电量\(%\)$/.test(column) && chargeReports(column,row,facts,notes)) { return; }
      if (column === "发动机型号") {
        var descriptions = facts.filter(f => /(?:\d+马力|\d+(?:\.\d+)?[TL]\s+\d+|增程器\s*\d+)/i.test(f.text));
        if (descriptions.length && descriptions.length < facts.length) {
          var codes = facts.filter(f => !descriptions.includes(f));
          if (codes.every(f => /^[A-Z0-9][A-Z0-9 /._-]{1,30}$/i.test(f.text))) {
            row["发动机"] = Array.from(new Set(splitDisplaySegments(row["发动机"]).filter(isObservedColumnSegment)
              .concat(descriptions.map(f => f.text)))).join("|");
            row[column] = Array.from(new Set(codes.map(f => f.text))).join("|");
            notes.set(column, {column, facts:facts.slice(), status:"发动机描述与型号分列"});
            if (new Set(codes.map(f => f.text)).size === 1) { return; }
            facts = codes;
          }
        }
      }
      // A provider can mark the selected option "无备胎" with a bullet.
      // Bind it only inside that same named source; retain all cross-provider disagreements.
      if (column==="备胎" && facts.some(f=>f.text==="无备胎")) {
        var unmarked=facts.filter(f=>f.source!=="来源未细分" && f.text==="无备胎").map(f=>f.source);
        if (unmarked.length) {
          var observed=facts;
          facts=facts.filter(f=>f.text!=="●" || !unmarked.includes(f.source));
          if (facts.length!==observed.length) { notes.set(column,{column,facts:observed,status:"原始记录"}); }
        }
        if (facts.every(f=>factKey(column,f.text)==="×")) {
          row[column]="无备胎";
          return;
        }
      }
      if (column === "胎压监测系统") {
        var tireClean = facts.filter(function (f) { return factKey(column, f.text) !== "●"; });
        if (tireClean.length && tireClean.length <= facts.length && tireClean.every(function (f) {
          var parts = String(f.text || "").split(/\s*[\/／、]\s*/).map(function (s) { return s.trim(); }).filter(Boolean);
          return parts.length > 0 && parts.every(function (part) { return part === "胎压报警" || part === "胎压显示"; });
        })) {
          var tireBySrc = new Map();
          tireClean.forEach(function (f) {
            if (!tireBySrc.has(f.source)) { tireBySrc.set(f.source, new Set()); }
            String(f.text || "").split(/\s*[\/／、]\s*/).forEach(function (s) {
              var part = s.trim();
              if (part === "胎压报警" || part === "胎压显示") { tireBySrc.get(f.source).add(part); }
            });
          });
          var tireSigs = new Set(Array.from(tireBySrc.values(), function (s) { return Array.from(s).sort().join("|"); }));
          if (tireSigs.size === 1) {
            var tireModes = Array.from(tireBySrc.values().next().value).sort();
            row[column] = tireModes.join("|");
            notes.set(column, {column: column, facts: facts, presentation: tireModes, status: "按属性口径归并"});
            return;
          }
          facts = tireClean;
        }
      }
      var grouped = CarsCore.groupEvidence(facts, function (fact) {
        return factKey(column, fact.text);
      }, function (fact) {
        var scope = /^(?:○|选配|选装)|[（(]选[配装][）)]$/.test(fact.text) ? "选配" : "常规";
        var cycle = /^(CLTC|WLTC|NEDC|WLTP|EPA|工信部)\s*[:：]/i.exec(fact.text);
        if (CYCLE_MEASUREMENT_COLUMNS.has(column)) { scope += cycle ? cycle[1].toUpperCase() : "未知工况"; }
        return scope;
      });
      var groups = grouped.groups, byScope = grouped.byScope;
      if (column === "语音分区域唤醒识别" && groups.size === 2) {
        var locations = facts.filter(f => /^(?:主驾|第一排|前排|全车)$/.test(f.text));
        var zones = facts.filter(f => /^[单双两三四五六](?:音区|区域)$/.test(f.text));
        if (locations.length && zones.length) {
          row[column] = zones[0].text + "（" + locations[0].text + "）";
          notes.set(column, {column,facts,status:"音区数量与覆盖范围"});
          return;
        }
      }
      if (column === "中控彩色屏幕" && groups.size === 2 && groups.has("大屏") &&
          Array.from(groups.keys()).some(k => /触控|液晶|OLED/.test(k))) {
        row[column] = Array.from(new Set(facts.map(f => f.text))).join(" / ");
        notes.set(column, {column,facts,status:"屏幕尺寸描述与类型"});
        return;
      }
      if (groups.size === 1 && Array.from(groups.values())[0].size >= 2 &&
          Array.from(groups.values().next().value).every(function (name) { return links.has(name); })) {
        witnesses += 1;
        for (var name of groups.values().next().value) {
          var slot=FIELD_PROVIDERS.indexOf(name);
          if (slot>=0) { origins[slot].push(column); }
        }
      }
      if (CYCLE_MEASUREMENT_COLUMNS.has(column)) {
        var labeled = new Set(facts.filter(function (f) { return f.text.includes(":"); })
          .map(function (f) { return f.text.split(":").pop(); }));
        var plain = byScope.get("常规未知工况");
        if (plain) { labeled.forEach(function (n) { plain.delete(n); }); }
      }
      // A scalar picked when the SKU was first joined is not the entire
      // fuel/range record. Keep every compatible cycle and conflicting amount.
      if (CYCLE_MEASUREMENT_COLUMNS.has(column) && facts.length>1) {
        var pattern=cycleMeasurementUnitPattern(column);
        if (facts.every(f=>parseMeasurementValues(f.text,true,pattern)?.length===1)) {
          var priorReadings=parseMeasurementValues(row[column],true,pattern);
          if (priorReadings?.length && facts.some(f=>f.text.includes(":"))) {
            row[column]=normalizeMeasurementText([row[column],...facts.map(f=>f.text)],true,false,pattern);
          }
        }
      }
      var divergent = CarsCore.hasConflict(byScope);
      var comparableKeys = Array.from(groups.keys());
      // A bare availability marker is not another named version or specification.
      if (gradedEquipment(column) && comparableKeys.length > 2 && !groups.has("○") && !groups.has("×")) {
        comparableKeys = comparableKeys.filter(key => key !== "●");
      }
      var specific = comparableDetail(column, comparableKeys);
      if (specific && divergent && byScope.size === 1 && !groups.has("×")) {
        row[column] = facts.find(f => factKey(column, f.text) === specific).text;
        notes.set(column,{column, facts, status:"同类细分，保留具体描述"});
        return;
      }
      if (groups.size === 1 && !warranty && !CYCLE_MEASUREMENT_COLUMNS.has(column) &&
          !measurementPatterns.has(column) && marketFact(column, facts[0].text.normalize("NFKC")) !== null &&
          String(row[column]).includes("|")) {
        row[column] = normalizeGeneralCellDisplay(column, facts[0].text);
      }
      if (groups.size === 1 && knownEnums.has(column) && facts.length > 1 &&
          !/[●○]/.test(facts[0].text)) {
        row[column] = normalizeGeneralCellDisplay(column, facts[0].text);
      }
      if (!warranty && !divergent && !String(row[column]).includes("|") && byScope.has("常规") && byScope.has("选配") &&
          !CYCLE_MEASUREMENT_COLUMNS.has(column) && !measurementPatterns.has(column)) {
        row[column] = Array.from(new Set(facts.map(function (f) { return f.text; }))).join("|");
      }
      if (warranty) {
        var terms = [];
        groups.forEach(function (_, key) {
          var same = facts.filter(function (f) { return factKey(column, f.text) === key; });
          terms.push(same.reduce(function (a,b) { return a.text.length >= b.text.length ? a : b; }).text);
        });
        row[column] = normalizeGeneralCellDisplay(column, terms.join("|"));
        if (!String(row[column]).includes("|")) { divergent = false; }
      }
      if (!divergent && !warranty) {
        if (groups.size > 1 || facts.some(function (f) { return f.text !== facts[0].text; })) {
          notes.set(column, {column:column, facts:facts, status:"原始记录"});
        }
        return;
      }
      if (column === KEY_TYPES && facts.every(f => /钥匙|蓝牙|UWB|NFC|RFID/.test(f.text) && !/不支持|没有|未配备|不可选/.test(f.text))) {
        var keyTokens = [];
        facts.forEach(function (f) {
          splitEquipmentList(KEY_TYPES, f.text).forEach(function (part) {
            var norm = optionName(KEY_TYPES, part);
            if (norm) { keyTokens.push(norm); }
          });
        });
        row[column] = Array.from(new Set(keyTokens)).join("|");
        notes.set(column,{column,facts,status:"分项钥匙能力"});
        return;
      }
      var multipleProviders = new Set(facts.map(function (f) { return f.source; })).size > 1;
      var keys = Array.from(groups.keys());
      var negative = groups.has("×") && groups.has("●");
      var numeric = keys.every(function (v) { return /^\d+(\.\d+)?$/.test(v); });
      var qualified = keys.some(function (v) { return /非营运|营运车|首任|出租|改装|按年/.test(v); });
      var detailed = keys.some(function (key) {
        return keys.some(function (other) {
          if (key === other) { return false; }
          return (column === "环保标准" && other.startsWith(key)) ||
            (column === "缸体材料" && (key === "铁" || key === "铝") && other.includes(key));
        });
      });
      var sourceKnown = multipleProviders && !facts.some(function (f) { return f.source === "来源未细分"; });
      var scalar = numeric || knownEnums.has(column) || warranty || column === "上市时间" ||
        column === "能源类型" || column === "官方指导价" || CYCLE_MEASUREMENT_COLUMNS.has(column);
      var perProvider = new Map();
      facts.forEach(function (f) {
        if (!perProvider.has(f.source)) { perProvider.set(f.source, new Set()); }
        perProvider.get(f.source).add(factKey(column, f.text));
      });
      var singlePerSource = Array.from(perProvider.values()).every(function (set) { return set.size === 1; });
      var certain = divergent && (negative || (singlePerSource && sourceKnown && scalar && !qualified && !detailed &&
        !CYCLE_MEASUREMENT_COLUMNS.has(column) && !groups.has("●") && !groups.has("○")));
      // A feature list may be complementary (e.g. driving modes). Preserve
      // its reports, but don't turn every spelling or granularity gap into an alarm.
      var pending = divergent && !detailed && (scalar || negative || groups.has("×") ||
        (sourceKnown && facts.length === 2 && !detailed && !keys.some(function (v) {
          return /[+、/]|^●|^○/.test(v);
        })));
      if (column === "经销商参考价" && sourceKnown && facts.every(f => /^\d+(?:\.\d+)?万元?起?$/.test(f.text))) {
        // Prices quoted by different sellers or regions are independent observations.
        row[column] = Array.from(new Set(facts.map(f => f.source + ":" + f.text))).join("|");
        notes.set(column, {column, facts, status:"分来源行情"});
        return;
      }
      if (divergent && !warranty && !["上市时间","官方指导价",DRIVING_ASSIST_TOPS_COLUMN].includes(column) && !CYCLE_MEASUREMENT_COLUMNS.has(column)) {
        var numbers = facts.map(function (f) { return numericObservations(column, f.text); });
        if (numbers.every(function (values) { return values && values.length === 1; })) {
          var distinct = Array.from(new Set(numbers.map(function (values) { return values[0]; })));
          if (distinct.length > 1) {
            row[column] = measurementPatterns.has(column) ? distinct : distinct.join("|");
          }
        } else if (knownEnums.has(column) && !detailed) {
          row[column] = Array.from(groups.keys()).map(function (key) {
            return facts.find(function (f) { return factKey(column, f.text) === key; }).text;
          }).join("|");
        }
      }
      var originalFacts = notes.has(column) ? notes.get(column).facts : facts;
      if (divergent && column === "风阻系数(Cd)") {
        var cdValues = facts.map(function (f) { return String(f.text || "").trim(); });
        if (cdValues.length >= 2 && cdValues.every(function (v) { return /^0\.\d+$/.test(v); })) {
          var cdMaxLen = Math.max.apply(null, cdValues.map(function (v) { return v.length - 2; }));
          var cdFinest = Array.from(new Set(cdValues.filter(function (v) { return v.length - 2 === cdMaxLen; })));
          if (cdFinest.length === 1) {
            var cdDigits = cdFinest[0].slice(2);
            var cdMatches = cdValues.every(function (v) {
              var d = v.slice(2);
              if (d.length === cdMaxLen) { return d === cdDigits; }
              var prefix = d.length ? BigInt(cdDigits.slice(0, d.length)) : 0n;
              var rounded = Number(cdDigits[d.length]) >= 5 ? prefix + 1n : prefix;
              return rounded === BigInt(d);
            });
            if (cdMatches) {
              row[column] = cdFinest[0];
              notes.set(column, {column: column, facts: originalFacts, status: "精度已核对"});
              return;
            }
          }
        }
      }
      if (divergent && !warranty && !CYCLE_MEASUREMENT_COLUMNS.has(column) && !negative && !detailed && !qualified) {
        var directByProvider = new Map();
        facts.forEach(function (f) {
          if (f.source === "来源未细分") { return; }
          if (!directByProvider.has(f.source)) { directByProvider.set(f.source, new Set()); }
          directByProvider.get(f.source).add(factKey(column, f.text));
        });
        if (directByProvider.size >= 2 && Array.from(directByProvider.values()).every(function (s) { return s.size === 1; })) {
          var consensusKeys = new Set(Array.from(directByProvider.values(), function (s) { return s.values().next().value; }));
          if (consensusKeys.size === 1) {
            var consensusKey = consensusKeys.values().next().value;
            var onlyUnknownDissents = facts.every(function (f) {
              return f.source === "来源未细分" || factKey(column, f.text) === consensusKey;
            });
            if (onlyUnknownDissents) {
              var consensusFact = facts.find(function (f) {
                return f.source !== "来源未细分" && factKey(column, f.text) === consensusKey;
              });
              if (consensusFact) {
                row[column] = normalizeGeneralCellDisplay(column, consensusFact.text);
                notes.set(column, {column: column, facts: originalFacts, status: "多源一致（忽略未细分旧值）"});
                return;
              }
            }
          }
        }
      }
      notes.set(column, {column:column, facts:originalFacts,
        status:pending ? (certain ? "冲突" : "差异待核") : "原始记录"});
    });
    notes.forEach(function (note,key) {
      if (flagged(note) && /质保|保修/.test(key)) { reconcileWarrantyTerms(key,row,note.facts,notes); }
    });
    if (reports.has(CORE_WARRANTY)) {
      var core=notes.get(CORE_WARRANTY);
      if (core && !flagged(core)) {
        core.resolution={kind:"coverage",value:row[CORE_WARRANTY],basis:"仅适用于核心零部件，不扩大为整车期限"};
        core.status="按部件分列";
      }
    }
    reconcileChargeWindows(row,items,notes,aliases);
    var center=notes.get("中控屏幕尺寸");
    if (flagged(center)) { separateInstrumentReading(row,center,items); }
    // Keep the provenance of agreeing totals while an axle reading is disputed.
    // The ordinary display path discards duplicate agreeing observations.
    for (var unit of ["功率(kW)","扭矩(N·m)"]) {
      if (!["前","后"].some(side=>flagged(notes.get(side+"电动机最大"+unit)))) { continue; }
      var total="电动机总"+unit, observed=reports.get(total);
      if (!observed?.length || notes.has(total) ||
          !observed.every(f=>links.has(f.source) && officialScalar(total,f.text)===String(row[total]))) { continue; }
      notes.set(total,{column:total,status:"原始记录",facts:observed});
    }
    auditSensorOptions(row,notes,items);
    projectBody(row,items.length ? items : [row],notes);
    row[ENTRY_REPORTS]=collectEntry(items.length ? items : [row]);
    rememberSensorInputs(row,items);
    if (items.some(item=>item[UNMARKED_GROUPS] || item[UNSELECTED_COUNTS]) ||
        reviewedRules("historicalTrimTables").some(t=>t && t.series===row["车系"] && t.brand===row["品牌"])) {
      row[YEAR_INPUTS]=items;
    }
    delete row[SKU_INPUTS];
    if (page && notes.has(RADIUS)) {
      evidenceReference(notes.get(RADIUS),"懂车帝参数页 · "+page.date+" · "+page.text,[page.url]);
    }
    var rawPrecision = new Map();
    function addRawPrecisionSegs(target, val) {
      var segs = [];
      if (CYCLE_MEASUREMENT_COLUMNS.has(target)) {
        var parsed = parseMeasurementValues(val, true, cycleMeasurementUnitPattern(target));
        if (parsed && parsed.length) {
          segs = parsed.map(function (m) {
            return (m.standard ? m.standard + ":" : "") + (m.rawNumber || m.number);
          }).filter(function (s) { return /\.\d*0(?:\D|$)/.test(s); });
        }
      }
      if (!segs.length) {
        segs = splitDisplaySegments(val).map(stripSourceSegmentPrefix).filter(function (s) {
          return Boolean(s) && /\.\d*0(?:\D|$)/.test(s);
        });
      }
      if (!segs.length) { return; }
      if (!rawPrecision.has(target)) { rawPrecision.set(target, []); }
      var list = rawPrecision.get(target);
      segs.forEach(function (s) { if (!list.includes(s)) { list.push(s); } });
    }
    function recordRawPrecision(field, rawVal) {
      if (Array.isArray(rawVal)) { rawVal.forEach(function (v) { recordRawPrecision(field, v); }); return; }
      if (typeof rawVal !== "string" || !/\.\d*0(?:\D|$)/.test(rawVal)) { return; }
      addRawPrecisionSegs(field, rawVal);
      var canon = canonicalPrecisionField(field, aliases);
      if (canon && canon !== field) {
        addRawPrecisionSegs(canon, tagCycleRawPrecision(field, canon, rawVal));
      }
    }
    var rowRawMap = row && row[RAW_NUMERIC_PRECISION];
    if (rowRawMap) {
      Object.keys(rowRawMap).forEach(function (field) { recordRawPrecision(field, rowRawMap[field]); });
    }
    items.forEach(function (item) {
      if (!item || typeof item !== "object") { return; }
      Object.keys(item).forEach(function (field) { recordRawPrecision(field, item[field]); });
      var map = item[RAW_NUMERIC_PRECISION];
      if (map) {
        Object.keys(map).forEach(function (field) { recordRawPrecision(field, map[field]); });
      }
    });
    row[AUDIT] = {notes:notes, agrees:witnesses, origins, capabilities, rawPrecision,cabin};
    restoreObservedFields(row,reports,notes);
    reconcileHybridOutputs(row,items);
    return row;
  }

  function mergeSkuCluster(items, evidenceColumns) {
    var merged = {};
    merged[SKU_INPUTS] = items;
    var excluded=items.flatMap(item=>item[UNSELECTED_COUNTS] || []);
    if (excluded.length) { merged[UNSELECTED_COUNTS]=excluded; }
    var sources = new Set();
    var rawNames = [];
    var wipers = [];
    items.forEach(function (row) {
      atomicSources(row["数据来源"]).forEach(function (source) { sources.add(source); });
      Object.keys(row).forEach(function (column) {
        var valueColumn = VALUE_COLUMN_PATTERN.exec(column);
        var evidenceColumn = valueColumn ? valueColumn[1] : column;
        if (WIPER_FIELDS.has(evidenceColumn)) {
          collectWiperValue(wipers, evidenceColumn, row[column], valueColumn && valueColumn[2], row["数据来源"]);
          return;
        }
        if (evidenceColumns.has(strictEquipmentKey(evidenceColumn)) || column === "前排座椅放平") {
          // These filters and boolean OEM-backfill columns need negative/optional source evidence as well as yes.
          if (!Object.prototype.hasOwnProperty.call(merged, column)) {
            merged[column] = row[column];
          } else {
            var values = splitDisplaySegments(merged[column]);
            splitDisplaySegments(row[column]).forEach(function (part) {
              if (values.indexOf(part) === -1) { values.push(part); }
            });
            if (values.length) { merged[column] = values.join("|"); }
          }
        } else if (column === "上市状态" || SOURCE_SALE_STATUS_COLUMNS.indexOf(column) !== -1 ||
                   ["激光雷达数量", "激光雷达数量(个)", "驱动电机数", "前备厢容积(L)", "前部行李舱容积(L)",
                    "6万公里保养总成本预估", "6万公里保养总成本预估(元)"].indexOf(column) !== -1) {
          // Negative statuses and numeric zero counts are evidence, not missing values.
          var status = String(row[column] == null ? "" : row[column]).trim();
          var observed = String(merged[column] == null ? "" : merged[column]).split("|").filter(Boolean);
          if (status && status !== "-" && observed.indexOf(status) === -1) { observed.push(status); }
          if (observed.length) { merged[column] = observed.join("|"); }
        } else if ((column === "能源类型" || column === "官方指导价") && hasPositiveValue(row[column])) {
          merged[column] = mergeDistinctColumnValues(merged[column], row[column]);
        } else if (!hasPositiveValue(merged[column]) && hasPositiveValue(row[column])) {
          merged[column] = row[column];
        }
      });
      var name = String(row["车型名称"] || "").trim();
      if (name && rawNames.indexOf(name) === -1) { rawNames.push(name); }
    });
    var sourceList = Array.from(sources).sort(function (a, b) {
      return a.localeCompare(b, "zh-Hans");
    });
    setWiperDisplay(merged, wipers);
    merged["数据来源"] = sourceList.join(" + ") || merged["数据来源"] || "-";
    merged["源车型名称"] = rawNames.join(" / ");
    merged["车型名称"] = skuDisplayName(items);
    var linksBySource = new Map();
    items.forEach(function (row) {
      skuSourceLinks(row).forEach(function (link) {
        if (!linksBySource.has(link.source)) {
          linksBySource.set(link.source, link);
        } else {
          var prior = linksBySource.get(link.source);
          if (prior && prior.id !== link.id) { linksBySource.set(link.source, null); }
        }
      });
    });
    merged[SKU_SOURCE_LINKS] = Array.from(linksBySource.values()).filter(Boolean);
    merged["核验来源"] = merged[SKU_SOURCE_LINKS].map(function (link) { return link.source; }).sort(function (a, b) {
      return a.localeCompare(b, "zh-Hans");
    }).join(" + ") || "-";
    var verifiedSources = merged[SKU_SOURCE_LINKS].length;
    merged["交叉核验"] = verifiedSources === 3 ? "三源核验" : verifiedSources === 2 ? "双源核验" :
      sourceList.length >= 2 ? "多源记录" : "单源数据";
    return merged;
  }

  function attachDongchediSaleRows(rows, clusters, consumed) {
    var targets = new Map();
    clusters.forEach(function (block) {
      if (block.some(function (row) {
        var nativeId = String(row["懂车帝车型ID"] || "").trim();
        var sale = String(row["上市状态_懂车帝"] || "").trim();
        return (nativeId && nativeId !== "-") || (sale && sale !== "-");
      })) { return; }
      var hasAutohomeId = block.some(function (row) {
        return /^[1-9][0-9]{0,11}$/.test(String(row["车款ID_汽车之家"] || "")) &&
          atomicSources(row["数据来源"]).indexOf("汽车之家") !== -1;
      });
      var hasLegacyDongchedi = block.some(function (row) {
        return atomicSources(row["数据来源"]).indexOf("懂车帝") !== -1;
      });
      if (!hasAutohomeId || !hasLegacyDongchedi) { return; }
      var key = skuCoarseKey(block[0]);
      if (!block.every(function (row) { return skuCoarseKey(row) === key; })) { return; }
      if (!targets.has(key)) { targets.set(key, []); }
      targets.get(key).push(block);
    });

    var matches = new Map();
    rows.forEach(function (row) {
      if (consumed.has(row) || !/^(在售|停售)$/.test(String(row["上市状态_懂车帝"] || "")) ||
          !/^[1-9][0-9]{0,11}$/.test(String(row["懂车帝车型ID"] || "")) ||
          !modelYear(row) || !skuEnergy(row)) { return; }
      var sources = atomicSources(row["数据来源"]);
      if (sources.length !== 1 || sources[0] !== "懂车帝") { return; }
      var seats = String(row["座位数(个)"] || "").trim();
      var prices = skuPriceSet(row);
      if (!/^[1-9][0-9]?$/.test(seats) || prices.length !== 1 || !(Number(prices[0]) > 0)) { return; }
      var eligible = (targets.get(skuCoarseKey(row)) || []).filter(function (block) {
        return block.every(function (member) {
          var memberPrices = skuPriceSet(member);
          return String(member["座位数(个)"] || "").trim() === seats &&
            memberPrices.length === 1 && memberPrices[0] === prices[0] && skuCompatible(member, row);
        });
      });
      if (eligible.length !== 1) { return; }
      var target = eligible[0];
      if (!matches.has(target)) { matches.set(target, []); }
      matches.get(target).push(row);
    });
    matches.forEach(function (observations, block) {
      if (observations.length !== 1) { return; }
      block.push(observations[0]);
      consumed.add(observations[0]);
    });
  }

  function attachExistingDongchediEvidence(rows, find, union, members) {
    // A historical series-level row can carry an unverified model ID.
    // Only an independent observation of that same ID can corroborate it.
    var candidates = new Map();
    rows.forEach(function (row, index) {
      var sources = atomicSources(row["数据来源"]);
      var isDirect = sources.length === 1 && sources[0] === "懂车帝";
      var isLegacy = seriesOnlySources(row["数据来源"]).has("懂车帝");
      if (!isDirect && !isLegacy) { return; }
      var links = skuSourceLinks(row);
      var direct = isDirect && links.find(function (link) { return link.source === "懂车帝"; });
      var id = direct ? direct.id : "";
      if (!id) {
        if (!isLegacy || !links.some(function (link) { return link.source === "汽车之家"; })) { return; }
        var legacyIds = new Set([row["懂车帝车型ID"], row["车款ID_懂车帝"]].map(skuSourceId).filter(Boolean));
        if (legacyIds.size !== 1) { return; }
        id = Array.from(legacyIds)[0];
      }
      var price = skuPriceSet(row);
      var title = skuStripLead(String(row["车型名称"] || "").replace(SKU_SOURCE_PREFIX, "").trim(), row["车系"])
        .replace(/^(?:19|20)?\d{2}\s*款\s*/, "");
      var key = [cleanText(row["品牌"]), cleanText(row["车系"]), modelYear(row), cleanText(title), price[0]];
      if (price.length !== 1 || !(Number(price[0]) > 0) || !key.every(Boolean)) { return; }
      if (!candidates.has(id)) { candidates.set(id, {direct: [], legacy: []}); }
      candidates.get(id)[direct ? "direct" : "legacy"].push({root: find(index), key: JSON.stringify(key)});
    });
    var proposed = [], usage = new Map();
    candidates.forEach(function (group) {
      var left = new Set(group.legacy.map(function (entry) { return entry.root; }));
      var right = new Set(group.direct.map(function (entry) { return entry.root; }));
      if (left.size !== 1 || right.size !== 1) { return; }
      var a = group.legacy[0].root, b = group.direct[0].root;
      if (a === b || !group.legacy.some(function (l) {
        return group.direct.some(function (r) { return l.key === r.key; });
      })) { return; }
      if (!members[a].every(function (i) {
        return members[b].every(function (j) {
          var l = rows[i], r = rows[j], le = skuEnergy(l), re = skuEnergy(r);
          return (!le || !re || le === re) && skuCompatible(l, r, undefined, re ? undefined : "catalog") &&
            ["轴距(mm)", "座位数(个)"].every(function (field) {
              var lv = numericObservations(field, l[field]), rv = numericObservations(field, r[field]);
              return !lv || !rv || !lv.length || !rv.length ||
                lv.some(function (value) { return rv.indexOf(value) !== -1; });
            });
        });
      })) { return; }
      proposed.push([a, b]);
      [a, b].forEach(function (root) { usage.set(root, (usage.get(root) || 0) + 1); });
    });
    proposed.forEach(function (pair) {
      if (pair.every(function (root) { return usage.get(root) === 1; })) { union(pair[0], pair[1], true); }
    });
  }

  // The Oct 15 archive (cnb-data-20261015T041723Z-cnb-6as-1k4ujn7mr,
  // data/latest.json) still contains the independent 易车 row for these mixed IDs.
  // Bind a generic ID only after the native Autohome peer also passes matches().
  function archivedYicheObservation(row, pair) {
    return pair.archivedYicheName && row["数据来源"] === "汽车之家+易车" &&
      row["易车上市状态"] === "approved" && row["上市时间"] === pair.listingDate &&
      skuSourceId(row["车款ID"]) === pair.yicheId && pair.yicheId !== pair.autohomeId &&
      !["车系ID","车款ID_汽车之家","汽车之家车款ID","易车车型ID","车款ID_易车","易车车型链接"]
        .some(key=>isObservedColumnSegment(row[key])) && !skuSourceLinks(row).length;
  }

  function attachVerifiedSkuPairs(rows, find, union) {
    var pairs = (state.config.verifiedEvSkuPairs || []).concat(state.config.verifiedCatalogSkuPairs || []);
    var canonicalNames = new Map();
    if (!pairs.length) { return canonicalNames; }
    var members = new Map();
    var byAutohomeId = new Map();
    var byDongchediId = new Map();
    var byYicheId = new Map();
    var legacyAutohomeIds = new Set(pairs.filter(function (pair) {
      return pair.autohomeName && pair.autohomeSeriesId && pair.yicheName;
    }).map(function (pair) { return pair.autohomeId; }));
    function index(map, id, index) {
      if (!id) { return; }
      var key = String(id);
      if (!map.has(key)) { map.set(key, []); }
      map.get(key).push(index);
    }
    rows.forEach(function (row, i) {
      index(members, String(find(i)), i);
      var autohomeId = skuSourceId(row["车款ID_汽车之家"]);
      var primarySources = atomicSources(row["数据来源"]);
      if (!autohomeId && primarySources.length === 1 && primarySources[0] === "汽车之家" &&
          legacyAutohomeIds.has(skuSourceId(row["车款ID"]))) {
        var scopedAutohome = skuSourceLinks(row).find(function (link) { return link.source === "汽车之家"; });
        autohomeId = scopedAutohome && scopedAutohome.id;
      }
      index(byAutohomeId, autohomeId, i);
      index(byDongchediId, row["懂车帝车型ID"], i);
      // This is only a candidate index; matches() checks a sole YiChe source and the exact link.
      var yicheId = skuSourceId(row["车款ID_易车"]) || skuSourceId(row["易车车型ID"]) || skuSourceId(row["车款ID"]);
      index(byYicheId, yicheId, i);
    });
    function matches(row, pair, series, provider) {
      var prices = skuPriceSet(row);
      if (pair.autohomeName && (pair.dongchediName || pair.yicheName)) {
        var autohome = provider === "汽车之家", yiche = provider === "易车";
        var expectedName = autohome ? pair.autohomeName : (yiche ? pair.yicheName : pair.dongchediName);
        var expectedId = autohome ? pair.autohomeId : (yiche ? pair.yicheId : pair.dongchediId);
        var expectedSeries = autohome ? pair.autohomeSeriesId : pair.dongchediSeriesId;
        var energy = skuEnergy(row);
        var sources = atomicSources(row["数据来源"]);
        var seriesOnly = seriesOnlySources(row["数据来源"]);
        var links = skuSourceLinks(row);
        var direct = sources.indexOf(provider) !== -1 && !seriesOnly.has(provider) &&
          sources.every(function (source) { return source === provider || seriesOnly.has(source); });
        var needsDualScope = autohome && pair.existingDongchediId;
        var knownDual = needsDualScope && sources.length === 2 && sources.indexOf(provider) !== -1 &&
          sources.indexOf("懂车帝") !== -1 && links.length === 2 &&
          links.some(function (link) { return link.source === "懂车帝" && link.id === pair.existingDongchediId; });
        var scopedLegacy = yiche && links.length === 1 && matchesLegacyYicheQuote(row, pair);
        var archived = yiche && archivedYicheObservation(row, pair);
        var pairedHome = provider === "懂车帝" && pair.dongchediWithAutohome &&
          sources.length === 2 && sources.includes("汽车之家") && sources.includes(provider) &&
          links.length === 2 && links.some(link=>link.source==="汽车之家" && link.id===pair.autohomeId);
        var pairedDcd = yiche && pair.yicheWithDongchedi && String(row["车系ID"])===pair.dongchediSeriesId &&
          sources.length === 2 && sources.includes("懂车帝") && sources.includes(provider) &&
          links.length === 2 && links.some(link=>link.source==="懂车帝" && link.id===pair.dongchediId);
        var mixedOnly = provider === "懂车帝" && pair.dongchediWithAutohome || yiche && pair.yicheWithDongchedi;
        var identityMatches = (knownDual || scopedLegacy || archived || pairedHome || pairedDcd ||
          direct && !mixedOnly && (!needsDualScope || links.length === 1)) &&
          row["品牌"] === (yiche && pair.yicheBrand || pair.brand) && row["车系"] === series && modelYear(row) === pair.modelYear &&
          (yiche || String(row["车系ID"]) === expectedSeries) &&
          String(row["车型名称"]).trim() === (yiche && !archived && pair.archivedYicheName || expectedName) &&
          (scopedLegacy || listingYearMonth(row["上市时间"]) === listingYearMonth(pair.listingMonth)) &&
          prices.length === 1 && prices[0] === pair.msrp &&
          (energy === pair.energy || (provider === "懂车帝" && !energy)) &&
          (archived || links.some(function (link) { return link.source === provider && link.id === expectedId; }));
        if (!identityMatches) { return false; }
        var specifications = [["座位数(个)", pair.seats], ["轴距(mm)", pair.wheelbaseMm], ["电动机总功率(kW)", pair.motorKw]];
        var sparseDongchedi = provider === "懂车帝" && pair.dongchediSparseSpec === true;
        var declaredSpecs = specifications.filter(function (entry) { return entry[1] !== undefined; });
        if (!declaredSpecs.every(function (entry) {
          var readings = numericObservations(entry[0], row[entry[0]]);
          return Number.isFinite(entry[1]) && entry[1] > 0 &&
            ((sparseDongchedi && readings && !readings.length) ||
              withinNumericBounds(readings, { min: entry[1], max: entry[1] }));
        })) { return false; }
        if (!pair.yicheName && !pair.rangeKm) { return true; }
        if (pair.engineModel) {
          var enginePower = numericObservations("最大功率(kW)", row["最大功率(kW)"]);
          return pair.energy === "汽油" && declaredSpecs.length === 2 &&
            String(row["发动机型号"] || "").trim() === pair.engineModel &&
            Number.isFinite(pair.engineKw) && pair.engineKw > 0 && enginePower &&
            enginePower.length === 1 && enginePower[0] === pair.engineKw;
        }
        var storedRange = row["纯电续航(km)"];
        var dongchediLegacyRange = provider === "懂车帝" && pair.dongchediRangeUnlabelled === true;
        if (dongchediLegacyRange && !storedRange) { storedRange = row["纯电续航里程(km)"]; }
        var readings = parseMeasurementValues(storedRange, true) || [];
        var cltc = readings.filter(function (item) { return item.standard === "CLTC"; });
        // A pinned observation can use the exact unlabelled figure in its source record.
        var allowUnlabelled = autohome && pair.autohomeRangeUnlabelled === true || dongchediLegacyRange;
        var unlabelledMatch = allowUnlabelled && readings.length === 1 &&
          !readings[0].standard && Number(readings[0].number) === pair.rangeKm;
        var rawRange = stripSourceSegmentPrefix(row["纯电续航(km)"]);
        // This catalog records a bare zero where the archived SKU had no range observation.
        var sparseRange = sparseDongchedi && (!rawRange || /^0(?:\.0+)?$/.test(rawRange)) &&
          ["纯电续航(CLTC)", "CLTC纯电续航(km)", "纯电续航里程(km)"].every(function (field) {
            var other = stripSourceSegmentPrefix(row[field]);
            return !isObservedColumnSegment(other) || /^0(?:\.0+)?$/.test(other) || Number(other) === pair.rangeKm;
          });
        return declaredSpecs.length === specifications.length && (unlabelledMatch || sparseRange ||
          cltc.length > 0 && cltc.every(function (item) { return Number(item.number) === pair.rangeKm; }));
      }
      var range = row["纯电续航(CLTC)"] || row["CLTC纯电续航(km)"] || row["纯电续航(km)"] || row["纯电续航里程(km)"];
      return row["品牌"] === pair.brand && row["车系"] === series && modelYear(row) === pair.modelYear &&
        skuEnergy(row) === "纯电动" && atomicSources(row["数据来源"]).indexOf(provider) !== -1 &&
        prices.length === 1 && prices[0] === pair.msrp &&
        withinNumericBounds(numericObservations("纯电续航(km)", range), { min: pair.rangeKm, max: pair.rangeKm }) &&
        [["座位数(个)", pair.seats], ["轴距(mm)", pair.wheelbaseMm], ["电动机总功率(kW)", pair.motorKw]].every(function (entry) {
          return withinNumericBounds(numericObservations(entry[0], row[entry[0]]), { min: entry[1], max: entry[1] });
        });
    }
    var proposed = [];
    var uses = new Map();
    pairs.forEach(function (pair) {
      var left = (byAutohomeId.get(pair.autohomeId) || []).filter(function (i) {
        return matches(rows[i], pair, pair.autohomeSeries, "汽车之家");
      });
      var leftRoots = Array.from(new Set(left.map(find)));
      if (leftRoots.length !== 1) { return; }
      var anchor = leftRoots[0];
      var roots = [anchor];
      var canonicalSeries = "";
      var archivedIndex;
      [
        { provider: "易车", indexes: byYicheId.get(pair.yicheId), series: pair.yicheSeries },
        { provider: "懂车帝", indexes: byDongchediId.get(pair.dongchediId), series: pair.dongchediSeries }
      ].forEach(function (side) {
        var right = (side.indexes || []).filter(function (i) {
          return matches(rows[i], pair, side.series, side.provider);
        });
        var rightRoots = Array.from(new Set(right.map(find)));
        if (rightRoots.length !== 1 || roots.indexOf(rightRoots[0]) !== -1) { return; }
        var other = rightRoots[0], rightMembers = members.get(String(other));
        var compatible = roots.every(function (root) {
          var battery = root === anchor ? pair.batteryKwh : undefined;
          return members.get(String(root)).every(function (i) {
            return rightMembers.every(function (j) {
              return skuCompatible(rows[i], rows[j], battery, pair.autohomeName ? "catalog" : true);
            });
          });
        });
        if (!compatible) { return; }
        if (side.provider === "易车" && archivedYicheObservation(rows[right[0]], pair)) {
          var bound = Object.assign({}, rows[right[0]], {"车款ID_易车": pair.yicheId});
          if (right.length !== 1 || rightMembers.length !== 1 || side.indexes.length !== 1 ||
              members.get(String(anchor)).some(i => skuProviderIds(rows[i])[2]) ||
              !skuSourceLinks(bound).some(link => link.source === "易车" && link.id === pair.yicheId)) { return; }
          archivedIndex = right[0];
        }
        canonicalSeries = canonicalSeries || side.series;
        roots.push(other);
      });
      if (roots.length < 2) { return; }
      proposed.push({ roots: roots, rows: roots.flatMap(function (root) { return members.get(String(root)); }),
        archivedIndex, brand: pair.yicheBrand && pair.brand, series: pair.canonicalSeries || canonicalSeries });
      roots.forEach(function (key) { uses.set(key, (uses.get(key) || 0) + 1); });
    });
    proposed.forEach(function (pair) {
      if (pair.roots.some(function (root) { return uses.get(root) !== 1; })) { return; }
      if (pair.archivedIndex !== undefined) {
        var prior = rows[pair.archivedIndex];
        rows[pair.archivedIndex] = Object.assign({},prior,{"车款ID_易车":skuSourceId(prior["车款ID"])});
      }
      pair.roots.slice(1).forEach(function (root) { union(pair.roots[0], root, true); });
      pair.rows.forEach(function (i) { canonicalNames.set(rows[i], pair); });
    });
    return canonicalNames;
  }

  var RECOVERED_AUTOHOME=Symbol("recovered-autohome");

  // An exact Autohome match moves the mixed record out of coarse clustering.
  // Keep its unique, compatible Dongchedi peer with it. A shared name or a
  // coincidentally equal unqualified ID is insufficient for this join.
  function retainDongchediPeers(rows,find,union,members) {
    var byId=new Map();
    rows.forEach(function (row,i) {
      var id=skuProviderIds(row)[1];
      if (!id || !atomicSources(row["数据来源"]).includes("懂车帝") ||
          seriesOnlySources(row["数据来源"]).has("懂车帝")) { return; }
      if (!byId.has(id)) { byId.set(id,[]); }
      byId.get(id).push(i);
    });
    byId.forEach(function (indices,id) {
      if (indices.length!==2) { return; }
      var anchors=indices.filter(i=>rows[i][RECOVERED_AUTOHOME]);
      if (anchors.length!==1) { return; }
      var index=anchors[0], other=indices.find(i=>i!==index);
      var anchor=rows[index], peer=rows[other], root=find(index);
      if (root===find(other) || members[find(other)].length!==1 || members[root].length!==2 ||
          !members[root].some(i=>i!==index && skuProviderIds(rows[i])[0]===anchor[RECOVERED_AUTOHOME])) { return; }
      if (cleanText(anchor["品牌"])!==cleanText(peer["品牌"]) ||
          skuCoarseKey(peer)!==skuCoarseKey(anchor) ||
          priceSegment(peer["官方指导价"])!==priceSegment(anchor["官方指导价"])) { return; }
      var links=skuSourceLinks(peer);
      if (links.length!==1 || links[0].source!=="懂车帝" || links[0].id!==id) { return; }
      if (!members[root].every(i=>skuCompatible(rows[i],peer))) { return; }
      union(index,other,false);
    });
  }

  // A verified archive can have a generic Autohome ID on a mixed row and
  // an explicit one on a native row. Bind the legacy ID before clustering,
  // but never infer a provider from equal bare integers on their own.
  function recoverAutohomeIds(rows) {
    var native=new Map(), legacy=new Map();
    function unique(map,key,index) { map.set(key,map.has(key) ? null : index); }
    rows.forEach(function (row,index) {
      var generic=skuSourceId(row["车款ID"]);
      if (!generic) { return; }
      var sources=atomicSources(row["数据来源"]);
      if (!sources.includes("汽车之家") || sources.includes("易车") ||
          seriesOnlySources(row["数据来源"]).has("汽车之家")) { return; }
      var explicit=skuSourceId(row["车款ID_汽车之家"]) || skuSourceId(row["汽车之家车款ID"]);
      if (!skuSourceLinks(row).some(link=>link.source==="汽车之家" && link.id===generic)) { return; }
      if (sources.length===1 && explicit===generic) { unique(native,generic,index); }
      if (sources.length===2 && sources.includes("懂车帝") && !explicit &&
          !isObservedColumnSegment(row["车款ID_汽车之家"]) && !isObservedColumnSegment(row["汽车之家车款ID"])) {
        var dcd=skuSourceLinks(row).find(link=>link.source==="懂车帝");
        if (dcd && dcd.id!==generic) { unique(legacy,generic,index); }
      }
    });
    var result=rows.slice();
    legacy.forEach(function (index,id) {
      var peer=native.get(id);
      if (peer==null || index==null) { return; }
      var a=rows[index], b=rows[peer];
      if (!["品牌","车系","车型名称","年款"].every(k=>isObservedColumnSegment(a[k]) &&
          cleanText(a[k])===cleanText(b[k])) || !modelYear(a) || !skuEnergy(a) ||
          skuEnergy(a).includes("/") || skuEnergy(a)!==skuEnergy(b)) { return; }
      var price=priceSegment(a["官方指导价"]);
      if (!price || Number(price)<=0 || priceSegment(b["官方指导价"])!==price) { return; }
      var bound=Object.assign({},a,{"车款ID_汽车之家":id});
      if (skuCompatible(bound,b) && !skuProviderConflict(bound,b,false)) {
        bound[RECOVERED_AUTOHOME]=id;
        result[index]=bound;
      }
    });
    return result;
  }

  // Price spelling differences are common on retained series. Keep each
  // amount exact and reject a real disagreement, range or missing segment.
  function evidencePrice(text) {
    if (typeof text!=="string" || text.length>256) { return ""; }
    var parts=text.split("|").map(v=>v.trim());
    if (!parts.every(v=>/^[1-9]\d{0,3}(?:\.\d+)?万$/.test(v))) { return ""; }
    var prices=new Set(parts.map(priceSegment));
    return prices.size===1 ? prices.values().next().value : "";
  }

  var YEAR_INPUTS=Symbol("historical-trim-inputs");
  var UNMARKED_GROUPS=Symbol("unmarked-sensor-groups");
  var UNSELECTED_COUNTS=Symbol("unselected-counts");

  // Remove an exact legacy expansion only when the original trim said 待查
  // for both the parent and every alternative, never by sibling frequency.
  function removeUnselectedCounts(row, supplement) {
    var origins=atomicSources(row["数据来源"]);
    if (origins.length!==1 || origins[0]!=="懂车帝" || seriesOnlySources(row["数据来源"]).has("懂车帝")) { return row; }
    var links=skuSourceLinks(row).filter(link=>link.source==="懂车帝");
    if (links.length!==1) { return row; }
    var key=marketKey(row,"懂车帝",links[0].id);
    var archive=state.equipmentSnapshot?.trimReadings, live=state.marketFeed?.[key];
    var archived=archive?.unselected?.[key], latest=live?.unselected;
    if (archived && !/^[a-f0-9]{64}$/.test(archive.manifests?.[archived[0]] || "")) { archived=null; }
    var extra=supplement?.get(key);
    if (!archived && !latest && extra && /^[a-f0-9]{64}$/.test(extra.sha256)) { archived=extra.record; }
    if (latest && archived && latest[0]===archived[0] &&
        JSON.stringify(latest)!==JSON.stringify(archived)) { return row; }
    var proof=latest && (!archived || latest[0]>=archived[0]) ? latest : archived;
    if (!Array.isArray(proof) || proof.length!==4 || !/^aws-raw-20\d{6}T\d{6}Z$/.test(proof[0]) ||
        typeof proof[1]!=="string" || !cleanText(proof[1]) || cleanText(proof[1])!==cleanText(row["车型名称"]) ||
        !evidencePrice(proof[2]) || evidencePrice(proof[2])!==evidencePrice(row["官方指导价"])) { return row; }
    var next=row;
    for (var field of ["摄像头数量","毫米波雷达数量","超声波雷达数量"]) {
      var confirmed=[live?.trimReadings?.[field],live?.equipment?.[field],archive?.records?.[key]?.[field]];
      if (confirmed.some(record=>record && record[0]>=proof[0])) { continue; }
      var choices=proof[3]?.[field];
      if (!Array.isArray(choices) || choices.length<2 || choices.length>32 ||
          !choices.every(n=>typeof n==="string" && /^[1-9]\d?$/.test(n) && Number(n)<80) ||
          new Set(choices).size!==choices.length || typeof row[field]!=="string") { continue; }
      var terms=row[field].split("|").map(v=>v.trim());
      // The legacy unit migration could move the entire list to "(个)" or
      // a merged record, leaving only the parent placeholder on the native row.
      // Carry the original proof. A placeholder alone cannot select any count.
      if (terms.length===1 && terms[0]==="待查") {
        if (next===row) { next=Object.assign({},row); }
        (next[UNMARKED_GROUPS] ||= []).push({field,raw:row[field],tag:proof[0],id:links[0].id,
          choices:choices.slice(),detached:true});
        continue;
      }
      // Never suppress an unmarked reading on its own. It may only be
      // reconsidered with a separately identified historical source below.
      if (terms.length===choices.length && choices.every(n=>terms.includes(n))) {
        if (next===row) { next=Object.assign({},row); }
        (next[UNMARKED_GROUPS] ||= []).push({field,raw:row[field],tag:proof[0],id:links[0].id});
        continue;
      }
      if (terms.length!==choices.length+1 || !terms.includes("待查") ||
          !choices.every(n=>terms.includes(n))) { continue; }
      if (next===row) { next=Object.assign({},row); }
      (next[UNSELECTED_COUNTS] ||= []).push({field,raw:row[field],tag:proof[0],id:links[0].id});
      delete next[field];
    }
    return next;
  }

  // Legacy releases sometimes paired equal-price siblings under one
  // annotation. Reconsider an edge only if all three native identities
  // have dated tables and the competing edition from that same provider
  // agrees on the complete label, launch month, body and curb mass.
  function conflictingEditionPairs(rows,feed) {
    var result=new Map();
    if (feed?.version!==1 || !Array.isArray(feed.records) || feed.records.length>30000 ||
        !/^20\d\d-\d\d-\d\d$/.test(feed.observedOn) || !(Date.parse(feed.observedOn)<=Date.now())) return result;
    var verified=CarsCore.uniqueIndex(feed.records.filter(r=>r && FIELD_PROVIDERS.includes(r.source) &&
      /^[a-f0-9]{64}$/.test(r.sha256) && /^[1-9]\d{0,11}$/.test(r.id) && r.values &&
      (!r.day || (/^20\d\d-\d\d-\d\d$/.test(r.day) && r.day<=feed.observedOn))),
      r=>r.source+"|"+r.id);
    var byGroup=new Map(), byEdition=new Map(), bySource=new Map(), legacy=new Map();
    function add(map,key,item) {
      if (!map.has(key)) map.set(key,[]);
      map.get(key).push(item);
    }
    rows.forEach((row,index)=>{
      var group=row["跨源归并ID"];
      if (group) add(byGroup,group,index);
      var single=/^仅(易车|汽车之家|懂车帝)$/.exec(row["数据来源"]);
      if (!single) {
        var generic=skuSourceId(row["车款ID"]);
        if (generic && !group && !skuProviderIds(row).some(Boolean) && !skuSourceLinks(row).length &&
            atomicSources(row["数据来源"]).length>1) add(legacy,generic,index);
        return;
      }
      var links=skuSourceLinks(row);
      if (links.length!==1 || links[0].source!==single[1]) return;
      var key=single[1]+"|"+links[0].id, ref=verified.get(key);
      if (!ref || cleanText(ref.series)!==cleanText(row["车系"]) || ref.year!==modelYear(row)) return;
      var price=priceSegment(normalizePriceText(row["官方指导价"]));
      var edition=metricEdition(row["车系"],ref.year,row["车型名称"],price);
      var month=/^(20\d\d)[./-](0?[1-9]|1[012])(?:[./-]\d{1,2})?$/.exec(row["上市时间"]);
      if (!month || !edition || edition!==metricEdition(ref.series,ref.year,ref.name,ref.price)) return;
      var axes=["长(mm)","宽(mm)","高(mm)","轴距(mm)","整备质量(kg)"];
      if (!axes.every(k=>Number(row[k])>0 && Number(ref.values[k])===Number(row[k]))) return;
      var brand=cleanText(row["品牌"]);
      if (!brand) return;
      var item={index,group,edition,price,brand,source:ref.source,id:ref.id,key,
        month:month[1]+month[2].padStart(2,"0"),body:axes.map(k=>Number(row[k])).join("/")};
      add(byEdition,edition,item);
      add(bySource,key,item);
    });
    var qualified=new Map();
    for (var set of bySource.values()) if (set.length===1) qualified.set(set[0].index,set[0]);
    for (var [i,a] of qualified) {
      var group=byGroup.get(a.group);
      if (group?.length!==2) continue;
      var b=qualified.get(group.find(n=>n!==i));
      if (!b || b.brand!==a.brand || b.source===a.source || b.price!==a.price ||
          b.month===a.month || b.edition===a.edition || modelYear(rows[i])!==modelYear(rows[b.index]) ||
          cleanText(rows[i]["车系"])!==cleanText(rows[b.index]["车系"])) continue;
      var siblings=byEdition.get(a.edition).filter(x=>x.source===b.source && x.brand===a.brand);
      if (siblings.length!==1) continue;
      var sibling=siblings[0];
      if (sibling.group || !qualified.has(sibling.index) || sibling.id===b.id || a.month!==sibling.month ||
          a.body!==sibling.body || !skuCompatible(rows[i],rows[sibling.index])) continue;
      var peers=byEdition.get(a.edition).filter(x=>x.brand===a.brand && x.index!==i);
      var sources=new Set(peers.map(x=>x.source));
      if (sources.size!==peers.length || sources.has(a.source) ||
          peers.some(x=>x.group || !qualified.has(x.index) || x.month!==a.month || x.body!==a.body)) continue;
      var joined=[i,...peers.map(x=>x.index)];
      // Some rows still carry the old, unqualified ID in the combined
      // record. It can follow a proven pair, never establish one.
      var echoes=(legacy.get(a.id)||[]).filter(j=>{
        var old=rows[j], date=String(old["上市时间"]||"").replace(/[./-]/g,"");
        var labels=atomicSources(old["数据来源"]);
        return cleanText(old["品牌"])===a.brand && cleanText(old["车系"])===cleanText(rows[i]["车系"]) &&
          labels.includes(a.source) && labels.every(s=>s===a.source || sources.has(s)) &&
          date.slice(0,6)===a.month && skuEnergy(old)===skuEnergy(rows[i]) &&
          metricEdition(old["车系"],modelYear(old),old["车型名称"],priceSegment(normalizePriceText(old["官方指导价"])))===a.edition &&
          ["长(mm)","宽(mm)","高(mm)","轴距(mm)","整备质量(kg)"].every(k=>Number(old[k])===Number(rows[i][k]));
      });
      if (echoes.length===1) joined.push(echoes[0]);
      if (joined.every(x=>joined.every(y=>x===y || skuCompatible(rows[x],rows[y])))) result.set(i,joined.slice(1));
    }
    return result;
  }

  function mergeVerifiedRows(rows) {
    rows=rows.slice();
    var rebound=conflictingEditionPairs(rows,state.conditionFeed);
    for (var index of rebound.keys()) {
      rows[index]={...rows[index]};
      delete rows[index]["跨源归并ID"];
    }
    // 两条"同一个 SKU"的证据必须在同一趟里生效：跨源归并注解（visible-f-v3 组件）
    // 与源侧主键 (车款ID, 归一后车型名称)。旧写法先把行按"带不带注解"分成两个桶，
    // 主键规则只作用在不带注解的桶里，于是一行带注解、一行不带时两张卡谁也不并谁
    // （线上 182656：易车把同一 SKU 挂在 `奔驰GLE 插电混动` 与 `奔驰GLE 插电混动(进口)`
    // 两个车系名下，只有其中一行带注解）。现在按完全链接取连通块：
    // 同注解 ⇒ 同块，同主键 ⇒ 同块，块内 ≥2 行才并；剩下的单行仍走粗键 + 兼容闸，
    // 跨源不同主键的行（如 E7 的 186452/76217）不会被这条规则牵连。
    var parent = [];
    var members = [];
    function find(index) {
      while (parent[index] !== index) {
        parent[index] = parent[parent[index]];
        index = parent[index];
      }
      return index;
    }
    function union(left, right, verifiedPair) {
      var a = find(left), b = find(right);
      if (a === b || members[a].some(function (i) {
        return members[b].some(function (j) { return skuProviderConflict(rows[i], rows[j], verifiedPair); });
      })) { return; }
      var root = Math.min(a, b), child = Math.max(a, b);
      parent[child] = root;
      members[root] = members[root].concat(members[child]);
      members[child] = [];
    }
    rows.forEach(function (row, index) { parent[index] = index; members[index] = [index]; });
    for (var [candidate,owners] of rebound) for (var owner of owners) union(candidate,owner,false);
    [function (row) {
      var id = String(row["跨源归并ID"] || "").trim();
      return id ? "annotated|" + id : "";
    }, skuIdNameKey].forEach(function (edgeOf, kind) {
      var groups = new Map();
      rows.forEach(function (row, index) {
        var key = edgeOf(row);
        if (!key) { return; }
        if (!groups.has(key)) { groups.set(key, []); }
        groups.get(key).push(index);
      });
      groups.forEach(function (items) {
        var anchors = [];
        var qualified = items.filter(function (i) { return skuProviderIds(rows[i]).some(Boolean); });
        var ambiguous = qualified.some(function (i, position) {
          return qualified.slice(position + 1).some(function (j) { return skuProviderConflict(rows[i], rows[j], false); });
        });
        items.forEach(function (index) {
          var ids = skuProviderIds(rows[index]);
          if (ambiguous && !ids.some(Boolean)) { return; }
          var matching = anchors.find(function (other) {
            if (skuProviderConflict(rows[other], rows[index], kind === 0)) { return false; }
            if (!ambiguous) { return true; }
            var prior = skuProviderIds(rows[other]);
            return ids.some(function (id, position) { return id && id === prior[position]; });
          });
          if (matching !== undefined) { union(matching, index, kind === 0); }
          if (matching === undefined || find(matching) !== find(index)) { anchors.push(index); }
        });
      });
    });
    var canonicalNames = attachVerifiedSkuPairs(rows, find, union);
    attachExistingDongchediEvidence(rows, find, union, members);
    retainDongchediPeers(rows,find,union,members);
    attachRangePredecessors(rows,find,union,members);
    var blocks = {};
    rows.forEach(function (row, index) {
      var root = find(index);
      if (!blocks[root]) { blocks[root] = []; }
      blocks[root].push(row);
    });
    var clusters = [];
    var consumed = new Set();
    Object.keys(blocks).forEach(function (root) {
      var block = blocks[root];
      if (block.length < 2) { return; }
      block.forEach(function (row) { consumed.add(row); });
      clusters.push(block);
    });
    attachDongchediSaleRows(rows, clusters, consumed);
    var coarse = {};
    rows.forEach(function (row) {
      if (consumed.has(row)) { return; }
      var ckey = skuCoarseKey(row);
      if (!coarse[ckey]) { coarse[ckey] = []; }
      coarse[ckey].push(row);
    });
    Object.keys(coarse).forEach(function (key) {
      clusters = clusters.concat(clusterSkuRows(coarse[key]));
    });
    var evidenceColumns = typedEquipmentColumns();
    // A sparse 懂车帝 待查 must not mask another source's heat pump marker.
    evidenceColumns.add(strictEquipmentKey("热泵空调"));
    return clusters.map(function (items) {
      var merged = mergeSkuCluster(items, evidenceColumns);
      var verified = canonicalNames.get(items[0]);
      if (verified) {
        merged["车系"] = verified.series;
        if (verified.brand) { merged["品牌"] = verified.brand; }
      }
      return merged;
    });
  }

  function withDerivedDimensions(rows) {
    return rows.map(function (row) {
      var next = Object.assign({}, row);
      var dimensionColumn = Object.keys(row).find(isDimensionColumn);
      var dimensions = dimensionColumn ? parseDimensionValue(row[dimensionColumn]) : null;
      if (dimensions) {
        next["长度(mm)"] = next["长度(mm)"] || dimensions[0];
        next["宽度(mm)"] = next["宽度(mm)"] || dimensions[1];
        next["高度(mm)"] = next["高度(mm)"] || dimensions[2];
      }
      return next;
    });
  }

  var OPTION_SUFFIX_PATTERN = /^(.+?)_(\d+)$/;

  function addOptionPackageColumns(target, name) {
    var base = String(name || "").trim();
    if (!base) { return; }
    if (isPackageName(base)) { target.add(base); }
    target.add(base + "_1");
    target.add(base + "_2");
  }

  function isPackageName(name) {
    return /选装|选配|套装|套件|包(?:$|[（(0-9]|\s+(?:高端版|高级版|基础版|标准版|豪华版|Plus|Pro|Max)(?:$|[（(\s]))/i.test(name);
  }

  // Manufacturer or model-level specification identifies these as bundles.
  // Some historical feeds flattened them to fields and lost the package metadata.
  var VERIFIED_OPTION_PACKAGE_NAMES = new Set([
    "后排座椅组件增强版", "后排座椅舒适组件增强版", "尊贵内饰组件增强版",
    "领航辅助驾驶包", "领航辅助驾驶包(激光版)", "AMG空气动力学组件"
  ]);

  function isOptionStatus(value) {
    return /^(?:[●○]|选配|选装|标配)(?:$|\s|[|/])/.test(value);
  }

  function isPackageDescription(value) {
    return value.length > 2 && !isOptionStatus(value) && !/^(?:支持|不支持|\d+(?:\.\d+)?)$/.test(value);
  }

  function isSpecificOptionValue(name) {
    return /^\d+座_\d+$/.test(name) ||
      /^[1-9]\d*\s*扬声器(?:.*音响(?:系统)?(?:[（(].+[）)])?)?$/.test(name) ||
      /^音响品牌[（(][^（）()]+[）)]$/.test(name) ||
      /^(?:Bang\s*&\s*Olufsen\s*豪华音响系统(?:(?:带|[+＋])头枕音响)?|Bowers\s*&\s*Wilkins\s*(?:钻石环绕4D|环绕式)音响系统)$/i.test(name) ||
      /^[1-9]\d*\s*辐\S*设计车轮$/.test(name) ||
      /^前\d+(?:\.\d+)?\s*英寸[，,]\s*后\d+(?:\.\d+)?\s*英寸.+(?:轮圈|轮毂|车轮)/.test(name) ||
      /^\d+(?:\.\d+)?\s*(?:(?:英寸|寸|幅)\s*.+(?:车轮|轮圈|轮毂|轮毅)(?:[\u4e00-\u9fff]+版)?|(?:英寸|寸)\s*(?:.+(?:液晶仪表|TFT仪表|液晶屏|智慧屏)|.+样式))(?:_\d+)?$/i.test(name) ||
      /^360°全场景安全系统\d+$/.test(name) ||
      /^\d+(?:\.\d+)?\s*kW\s*智能家充桩套餐_\d+米_$/i.test(name) ||
      /^\d{4}款\s+AMG动态增强版组件$/i.test(name) ||
      /^(?:扬声器数量|副驾驶屏幕尺寸|激光雷达数量|毫米波雷达数量)(?:[（(]个[）)])?[（(][1-9]\d*(?:\.\d+)?[）)]$/.test(name) ||
      /×\s*[1-9]\d*$/.test(name);
  }

  function readOptionPackages(raw) {
    if (!raw || raw === "-") { return {}; }
    try {
      var packages = typeof raw === "string" ? JSON.parse(raw) : raw;
      return packages && typeof packages === "object" && !Array.isArray(packages) ? packages : {};
    } catch (error) {
      // Invalid historical metadata is not evidence for hiding any column.
      return {};
    }
  }

  function splitMarked(text, numeric) {
    var byStatus = new Map();
    for (var token of splitDisplaySegments(text)) {
      var match = /^(?:([●○])|(标配|选装|选配))\s*(.+)$/.exec(stripSourceSegmentPrefix(token));
      if (!match) { return null; }
      var status = match[1] || (match[2] === "标配" ? "●" : "○");
      var value = match[3].trim();
      if (numeric) {
        if (!/^\d+(?:\.\d+)?\s*(?:TOPS)?$/i.test(value)) { return null; }
        value = Number.parseFloat(value);
        if (!(value > 0 && value < 100000)) { return null; }
      }
      if (byStatus.has(status) && byStatus.get(status) !== value) { return null; }
      byStatus.set(status,value);
    }
    return byStatus.size === 2 ? byStatus : null;
  }

  function restoreComputeOptions(row, index) {
    var field = DRIVING_ASSIST_TOPS_COLUMN;
    if (row[AUDIT].notes.get(field)?.official || PAIRED_DRIVING_ASSIST_TOPS.test(String(row[field] || ""))) { return; }
    var native = (row[SKU_SOURCE_LINKS] || []).find(s => s.source === "汽车之家");
    var item = native && index.get(native.id);
    var key = makerTrimKey(row["车系"],row["车型名称"],row["官方指导价"]);
    if (item && (!key || modelYear(row)!==item.year ||
        makerTrimKey(item.series,item.name,item.price)!==key)) { item=null; }
    var counts = splitMarked(item ? item.tops : row[field], true);
    if (!counts) { return; }
    var readings = numericObservations(field,row[field]) || [];
    if (!readings.length || readings.some(v => !Array.from(counts.values()).includes(v)) ||
        !Array.from(counts.values()).every(v=>readings.includes(v))) { return; }
    var models = splitMarked(item ? item.chip : row["辅助驾驶芯片"], false);
    var note = row[AUDIT].notes.get(field) || {column:field,facts:[]};
    if (!note.facts.length) { note.facts.push({source:"归档",text:String(row[field]),raw:String(row[field])}); }
    if (item) {
      note.facts.push({source:"汽车之家",text:item.tops,raw:item.tops + " · " + item.chip});
    }
    note.status="按标配与选配分列";
    row[AUDIT].notes.set(field,note);
    var flags = ["●","○"];
    row[field] = flags.map(function (sign) {
      var amount = counts.get(sign)+" TOPS";
      return models ? (sign === "●" ? "标配 " : "选配 ") + models.get(sign) + " · " + amount : sign+" "+amount;
    }).join("|");
    if (!models) { return; } // A missing model must not inherit the adjacent marker.
    var chip = "辅助驾驶芯片";
    var old = row[AUDIT].notes.get(chip) || {column:chip,facts:[]};
    if (flagged(old)) { return; }
    if (!old.facts.length && row[chip]) { old.facts.push({source:"归档",text:row[chip],raw:row[chip]}); }
    old.status="按标配与选配分列";
    if (item) { old.facts.push({source:"汽车之家",text:item.chip,raw:item.chip}); }
    row[AUDIT].notes.set(chip,old);
    row[chip] = flags.map(sign => sign+" "+models.get(sign)).join("|");
  }

  function applyComputeOptions(rows, feed) {
    var index = new Map();
    if (feed && Array.isArray(feed.documents)) {
      feed.documents.forEach(function (doc) {
        if (!doc || !/^[0-9a-f]{64}$/.test(doc.sha256) || !/^\d+$/.test(doc.seriesId) || !doc.records) { return; }
        Object.entries(doc.records).forEach(function (entry) {
          index.set(entry[0],index.has(entry[0]) ? null : entry[1]);
        });
      });
    }
    rows.forEach(row => restoreComputeOptions(row,index));
  }

  function applyVerifiedDrivingAssistPairs(row) {
    // Source IDs bind the reviewed *exception*. New models use provider
    // subitem markers or a manufacturer table, never another model's TOPS.
    var rules = reviewedRules("packageCompute").filter(rule => matchesTrimScope(row,rule));
    if (!rules.length) { return row; }
    var links = row[SKU_SOURCE_LINKS] || skuSourceLinks(row);
    var token = s => cleanText(s).replace(/[-－]/g, "");
    function includesTerm(value, term) {
      var text = String(value || "").toLowerCase().replace(/[-－]/g, ""), needle = token(term);
      if (!needle) { return false; }
      for (var i = text.indexOf(needle); i >= 0; i = text.indexOf(needle,i+1)) {
        if (!(/[a-z0-9]/.test(needle[0]) && /[a-z0-9]/.test(text.charAt(i-1))) &&
            !(/[a-z0-9]/.test(needle.slice(-1)) && /[a-z0-9]/.test(text.charAt(i+needle.length)))) { return true; }
      }
      return false;
    }
    var chips = row["辅助驾驶芯片"];
    var packages = Object.values(readOptionPackages(row["选装包列表"]));
    var field = DRIVING_ASSIST_TOPS_COLUMN;
    if (row[AUDIT].notes.get(field)?.official || /[●○]|标配|选配/.test(String(row[field] || ""))) { return row; }
    var observed = (numericObservations(field,row[field]) || []).concat(numericObservations(field,row["芯片总算力"]) || []);
    var hits = rules.filter(function (rule) {
      if (!Array.isArray(rule.ids) || !links.some(link => link.source === rule.source && rule.ids.includes(link.id))) { return false; }
      var pair = [rule.standard,rule.optional];
      if (!pair.every(c => c && c.token && c.chip && Number.isFinite(c.tops) && c.tops>0 &&
          includesTerm(chips,c.token)) || observed.some(n => !pair.some(c => c.tops===n))) { return false; }
      return Array.isArray(rule.packageTerms) && rule.packageTerms.length && packages.some(function (entry) {
        return entry && /^(?:选配|选装)$/.test(entry["状态"]) &&
          String(entry["描述"] || "").split(/[，、；;]/).some(segment => rule.packageTerms.every(term =>
            includesTerm(segment,term)));
      });
    });
    if (hits.length !== 1) { return row; }
    var item=hits[0];
    row[field]=["standard","optional"].map(function (key) {
      return (key==="standard" ? "标配 " : "选配 ")+item[key].chip+" · "+item[key].tops+" TOPS";
    }).join("|");
    return row;
  }

  function optionContentNames(value, names) {
    if (typeof value !== "string") { return; }
    var text = value.replace(/^包含\s*[:：]\s*/, "");
    var brackets = { "(": ")", "（": "）", "[": "]", "【": "】" };
    var pending = [];
    var parts = [];
    var start = 0;
    for (var i = 0; i < text.length; i += 1) {
      var ch = text[i];
      if (brackets[ch]) {
        pending.push(brackets[ch]);
      } else if (/[)）\]】]/.test(ch)) {
        if (pending.pop() !== ch) { return; }
      } else if (!pending.length && /[、，,；;＋+\n]/.test(ch)) {
        parts.push(text.slice(start, i));
        start = i + 1;
      }
    }
    // An incomplete qualifier cannot establish an exact package-content name.
    if (pending.length) { return; }
    parts.push(text.slice(start));
    parts.forEach(function (part) {
      var name = part.trim();
      if (name) { names.add(name); }
    });
  }

  function declaredOptionIndependentColumns() {
    var config = state.config || {};
    var names = new Set(config.defaultVisibleColumns || []);
    Object.keys(config.columnAliases || {}).forEach(function (name) { names.add(name); });
    (config.conditions || []).forEach(function (condition) {
      (condition.fields || []).concat(condition.field || []).forEach(function (name) { names.add(name); });
    });
    Object.keys(config.columnHierarchy || {}).forEach(function (parent) {
      names.add(parent);
      var children = config.columnHierarchy[parent];
      if (Array.isArray(children)) {
        children.forEach(function (child) { names.add(child); });
      }
    });
    getFilterTaxonomy().forEach(function (group) {
      (group.sections || []).forEach(function (section) {
        (section.columns || []).forEach(function (name) { names.add(name); });
      });
    });
    return names;
  }

  function collectEquipmentColumns(rows) {
    var columns = new Set();
    var descriptions = new Set();
    var options = new Set();
    var contentNames = new Set();
    var presenceColumns = new Set();
    var independentStandardColumns = new Set();
    var legacyPresenceColumns = new Set();
    var legacySubstantiveColumns = new Set();
    var substantiveColumns = new Set();
    var descriptionsByColumn = new Map();
    var descriptionsBySeries = new Map();
    var optionalPackagesBySeries = new Set();
    var specificOptions = new Set();
    var specificStandardValues = new Set();
    var datasetBrands = new Set();
    var columnObservations = new Map();
    var columnHasExplicitOption = new Set();
    var columnHasPackDesc = new Set();
    var columnHasNonPackDesc = new Set();
    var columnHasMixedOptDesc = new Set();
    var columnHasDescInMixed = new Set();
    var columnHasNonOptOrDesc = new Set();
    var columnHasNonPresence = new Set();
    var columnHasSelfEcho = new Set();
    var columnHasNonSelfEcho = new Set();
    var unpairedSuffixValues = new Map();
    function normHeaderCompare(text) {
      return String(text || "").replace(/\s+/g, "").replace(/（/g, "(").replace(/）/g, ")").toLowerCase();
    }
    function isPackDescText(text, colName) {
      if (!text) { return false; }
      if (/^包含\s*[:：]/.test(text)) { return true; }
      if (colName && normHeaderCompare(text).indexOf(normHeaderCompare(colName)) === 0 && text.length >= colName.length) { return true; }
      return text.length >= 8 && (/[、,，+＋\n]/.test(text) || /(?:搭载|含|配备|标配|带|（)/.test(text)) && !/质保|公里|营运/.test(text);
    }
    function recordColumnObservation(column, value, brand, rawSignals, signals) {
      var effectiveSignals = signals.filter(function (part) {
        return part && !/^[-－—]+$/.test(part) && !isMissingColumnObservation(part) && !/^(?:不提供|否|无|不支持)$/.test(part);
      });
      // Keep all-missing columns available for the visibility check below.
      if (!columnObservations.has(column)) {
        columnObservations.set(column, {option: Object.create(null), other: Object.create(null)});
      }
      if (!effectiveSignals.length) { return; }
      // Count a cell once, even if several sources reported the same option.
      var kind = effectiveSignals.every(part => part === "○") ? "option" : "other";
      var byBrand = columnObservations.get(column)[kind];
      var brandKey = brand && brand !== "-" ? brand : "";
      byBrand[brandKey] = (byBrand[brandKey] || 0) + 1;
      var strippedSegments = rawSignals.map(stripSourceSegmentPrefix).filter(Boolean);
      if (kind === "option" && strippedSegments.some(function (part) { return /(?:选配|选装|暂无价格|元)/.test(part); })) {
        columnHasExplicitOption.add(column);
      }
      if (value.length >= 16 && /[、,，+＋\n]/.test(value) && !/质保|公里|营运/.test(value)) {
        columnHasPackDesc.add(column);
      } else {
        columnHasNonPackDesc.add(column);
      }
      var rowHasOptOrDesc = effectiveSignals.every(function (part) {
        return part === "○" || part === "免费" || isPackDescText(part, column);
      });
      if (rowHasOptOrDesc) {
        if (effectiveSignals.some(function (part) { return part === "○"; })) { columnHasMixedOptDesc.add(column); }
        if (effectiveSignals.some(function (part) { return part !== "○" && isPackDescText(part, column); })) { columnHasDescInMixed.add(column); }
      } else {
        columnHasNonOptOrDesc.add(column);
      }
      if (!effectiveSignals.every(function (part) { return /^(?:[●○]|标配|选配|选装|支持|有|是)$/.test(part); })) {
        columnHasNonPresence.add(column);
      }
      if (strippedSegments.length && strippedSegments.every(function (part) { return part === column; })) {
        columnHasSelfEcho.add(column);
      } else {
        columnHasNonSelfEcho.add(column);
      }
    }
    (rows || []).forEach(function (row) {
      var rowPackageContent = new Set();
      var packages = readOptionPackages(row["选装包列表"]);
      Object.keys(packages).forEach(function (name) {
        addOptionPackageColumns(columns, name);
        contentNames.add(name);
        var value = packages[name];
        rowPackageContent.add(name);
        optionContentNames(typeof value === "string" ? value : value && value["描述"], rowPackageContent);
      });

      rowPackageContent.forEach(function (name) { contentNames.add(name); });
      var pairs = Object.create(null);
      var series = String(row["车系"] || "").replace(/\s+/g, "");
      var brand = normBrand(row["品牌"], series);
      if (brand && brand !== "-") { datasetBrands.add(brand); }
      var seriesKey = brand && brand !== "-" && series && series !== "-" ? brand + "|" + series + "|" : "";
      Object.keys(row).forEach(function (column) {
        var value = String(row[column] == null ? "" : row[column]).trim();
        if (value) {
          var rawSignals = splitDisplaySegments(value);
          var specific = isSpecificOptionValue(column);
          var signals = rawSignals.map(function (part) {
            var text = stripSourceSegmentPrefix(part);
            if (/^(?:○(?:\s*[（(]?\s*(?:选配|选装)\s*[)）]?)?|●\s*[（(]\s*(?:选配|选装)\s*[)）]|(?:选配|选装))(?:\s*(?:暂无价格|(?:[1-9]\d*|0)(?:\.\d+)?\s*(?:万元|元)))?$/.test(text)) {
              return "○";
            }
            if (/^●\s*[（(]?\s*(?:标配|标准配置)\s*[)）]?$/.test(text)) {
              return "●";
            }
            return text;
          });
          recordColumnObservation(column, value, brand, rawSignals, signals);
          if (!substantiveColumns.has(column) || !legacySubstantiveColumns.has(column)) {
            if (seriesKey && isPackageName(column) && !OPTION_SUFFIX_PATTERN.test(column) &&
                signals.indexOf("○") !== -1 && signals.every(function (part) { return /^(?:[-－—]+|○)$/.test(part); })) {
              optionalPackagesBySeries.add(seriesKey + column);
            }
            if (specific) {
              if (signals.indexOf("○") !== -1) {
                specificOptions.add(column);
              }
              if (signals.some(function (part) { return !/^(?:[-－—○]|选配|选装)$/.test(part); })) {
                specificStandardValues.add(column);
              }
            }
            var legacySignals = specific ? signals : rawSignals;
            if (legacySignals.some(function (part) { return !/^(?:[-－—●○]|有|无|支持|不支持|选配|选装|标配|是|否)$/.test(part) && !(specific && isMissingColumnObservation(part)); })) {
              legacySubstantiveColumns.add(column);
            } else if (legacySignals.some(function (part) { return /^(?:[●○]|有|无|选配|选装|标配)$/.test(part); })) {
              legacyPresenceColumns.add(column);
            }
            if (signals.some(function (part) { return !/^(?:[-－—●○]|有|无|支持|不支持|选配|选装|标配|是|否)$/.test(part) && !isMissingColumnObservation(part); })) {
              substantiveColumns.add(column);
            } else if (signals.some(function (part) { return /^(?:[●○]|有|无|选配|选装|标配)$/.test(part); })) {
              presenceColumns.add(column);
              if (!rowPackageContent.has(column) && signals.some(function (part) {
                return /^(?:●|标配|支持|有|是)$/.test(part);
              })) {
                independentStandardColumns.add(column);
              }
            }
          }
        }
        var match = OPTION_SUFFIX_PATTERN.exec(column);
        if (!match) { return; }
        if (!pairs[match[1]]) { pairs[match[1]] = Object.create(null); }
        pairs[match[1]][match[2]] = row[column];
        if ((match[2] === "1" || match[2] === "2") && value && !isMissingColumnObservation(value)) {
          if (!unpairedSuffixValues.has(column)) { unpairedSuffixValues.set(column, []); }
          unpairedSuffixValues.get(column).push({ suffix: match[2], base: match[1], value: value });
        }
        if (match[2] === "1" && isPackageDescription(value)) {
          descriptions.add(match[1]);
          if (seriesKey && isPackageName(match[1])) {
            if (!descriptionsBySeries.has(column)) { descriptionsBySeries.set(column, new Set()); }
            descriptionsBySeries.get(column).add(seriesKey + match[1]);
          }
          if (!descriptionsByColumn.has(column)) { descriptionsByColumn.set(column, new Set()); }
          descriptionsByColumn.get(column).add(value);
        }
        if (match[2] === "2" && isOptionStatus(value)) {
          options.add(match[1]);
        }
      });
      Object.keys(pairs).forEach(function (base) {
        var suffixes = Object.keys(pairs[base]).sort();
        var first = pairs[base]["1"];
        var second = pairs[base]["2"];
        if (suffixes.length === 2 && suffixes[0] === "1" && suffixes[1] === "2" &&
            isPackageDescription(String(first == null ? "" : first).trim()) &&
            isOptionStatus(String(second == null ? "" : second).trim())) {
          addOptionPackageColumns(columns, base);
        }
      });
    });
    descriptions.forEach(function (name) {
      if (options.has(name) && isPackageName(name)) {
        addOptionPackageColumns(columns, name);
      }
    });
    descriptionsByColumn.forEach(function (values, column) {
      if (columns.has(column)) {
        values.forEach(function (value) { optionContentNames(value, contentNames); });
      }
    });
    descriptionsBySeries.forEach(function (seriesKeys, column) {
      if (Array.from(seriesKeys).every(function (key) { return optionalPackagesBySeries.has(key); })) {
        columns.add(column);
      }
    });
    var declared = declaredOptionIndependentColumns();
    var hasMultiBrandDataset = datasetBrands.size >= 3;
    var hasCatalogMultiBrandDataset = datasetBrands.size >= 10;
    legacyPresenceColumns.forEach(function (name) {
      var originalEvidence = contentNames.has(name) || isPackageName(name) ||
        /[：:]须与.+一起选$/.test(name) || (specificOptions.has(name) && !specificStandardValues.has(name));
      if (!legacySubstantiveColumns.has(name) && !declared.has(name) && originalEvidence) {
        columns.add(name);
      }
    });
    presenceColumns.forEach(function (name) {
      var hasOptionEvidence = (contentNames.has(name) && !independentStandardColumns.has(name)) || isPackageName(name) ||
        /[：:]须与.+一起选$/.test(name) || (specificOptions.has(name) && !specificStandardValues.has(name));
      if (!substantiveColumns.has(name) && !declared.has(name) && hasOptionEvidence) {
        columns.add(name);
      }
    });
    var columnStats = new Map();
    columnObservations.forEach(function (byKind, column) {
      var observed = CarsCore.subsetCounts(byKind);
      if (!observed) {
        if (hasMultiBrandDataset && !declared.has(column)) { columns.add(column); }
        return;
      }
      // Unbranded observations affect the total and option status only.
      columnStats.set(column, {
        brandCount: CarsCore.countReportedFields(observed.partitions, {
          fieldsOf: kind => byKind[kind],
          isPresent: (_count, brand) => brand !== ""
        }),
        onlyOption: !observed.partitions.includes("other"),
        total: observed.total
      });
    });
    // 识别未成对的 _1/_2 选装包后缀、自反值列名及低品牌覆盖的“属性值作列名”字段。
    unpairedSuffixValues.forEach(function (items, column) {
      if (declared.has(column) || columns.has(column)) { return; }
      var suffix = items[0].suffix;
      var baseKey = normHeaderCompare(items[0].base);
      var brandCount = columnStats.get(column)?.brandCount || 0;
      if (suffix === "1" && items.every(function (it) {
        var txt = it.value;
        var valKey = normHeaderCompare(txt);
        // Old catalogues can carry only the description half of a package.
        // Require affirmative description evidence, never a bare "_1".
        return valKey === baseKey || (baseKey && (valKey.startsWith(baseKey) || valKey.endsWith(baseKey))) ||
          (isPackageName(it.base) && isPackageDescription(txt) && /(?:^包含.+|[、+＋/／])/.test(txt)) ||
          (/(主驾|副驾)$/.test(it.base) && /^(主驾|副驾)\d+向.+座椅$/.test(txt) && it.base.endsWith(txt.slice(0,2))) ||
          (txt.length >= 12 && /[、,，+＋\n]/.test(txt) && !/质保|公里|营运/.test(txt)) ||
          /^包含\s*[:：]/.test(txt);
      })) {
        columns.add(column);
      } else if (suffix === "2" && items.every(function (it) {
        var parts = splitDisplaySegments(it.value).map(stripSourceSegmentPrefix);
        var onlyOpt = parts.every(function (part) {
          return !part || /^[-－—]+$/.test(part) || isMissingColumnObservation(part) ||
            /^(?:○(?:\s*\d+(?:\.\d+)?万?元|\s*暂无价格|\s*选配|\s*选装)?|选配|选装)$/.test(part);
        });
        var onlyPres = brandCount >= 1 && parts.every(function (part) {
          return !part || /^[-－—]+$/.test(part) || isMissingColumnObservation(part) ||
            /^(?:●|○(?:\s*\d+(?:\.\d+)?万?元|\s*暂无价格|\s*选配|\s*选装)?|标配|选配|选装|支持|不支持|有|无|是|否)$/.test(part);
        });
        return onlyOpt || onlyPres;
      })) {
        columns.add(column);
      }
    });
    columnStats.forEach(function (stats, column) {
      if (declared.has(column) || columns.has(column)) { return; }
      // Presence-only columns that encode a combination or a measurement value
      // are evidence about equipment, not independent attribute headers.
      var parts = column.split(/[+＋、]/).map(function (part) { return part.trim(); });
      var isCombinedValue = parts.length > 1 && parts.every(function (part) {
        return (part.match(/[\u3400-\u9fff]/g) || []).length >= 3;
      });
      var isMeasurementValue = /(?:功率|容量|尺寸|电量|电压|扭矩|对外放电)\s*[:：]?\s*\d+(?:\.\d+)?\s*(?:kWh?|W|V|N[·.]?m|英寸|mm)$/i.test(column) || /×\s*[1-9]\d*$/.test(column);
      if (!columnHasNonPresence.has(column) && (isCombinedValue || isMeasurementValue)) {
        columns.add(column);
        return;
      }
      if (columnHasSelfEcho.has(column) && !columnHasNonSelfEcho.has(column)) {
        columns.add(column);
        return;
      }
      if (!columnHasNonPresence.has(column) && /[(（\[](?:Hz|万色|PPI|px|nit)[)）\]]$/i.test(column)) {
        columns.add(column);
        return;
      }
      var brandCount = stats.brandCount;
      var isLowBrand = brandCount >= 1 && brandCount <= 2;
      if (!isLowBrand) { return; }
      var onlyOption = stats.onlyOption;
      var onlyPackDesc = columnHasPackDesc.has(column) && !columnHasNonPackDesc.has(column);
      var onlyMixedOptDesc = columnHasMixedOptDesc.has(column) && columnHasDescInMixed.has(column) && !columnHasNonOptOrDesc.has(column);
      var onlyPresence = !columnHasNonPresence.has(column);
      var obsCount = stats.total;
      var isBundlePackageHeader = /(?:组件增强版|空气动力学组件|纪念版内饰|内外部标识|NAD服务)$|^(?:一|二|三|\d+)号格栅$/i.test(column);
      var isValueShapedHeader =
        /(?:包|组件|套装|套件|装备|礼包|套餐|方案)(?:\s*[-+＋（(]|\s*[A-Za-z0-9]+|\s*(?:Pro|Plus|Max|I{1,3}|基础版|高级版|豪华版|尊享版|运动版|哑光版|限量版|增强版|已停售))*$/i.test(column) ||
        isBundlePackageHeader ||
        /^[一二三四五六七八九十\d]+座$/.test(column) ||
        /(?:专享定制|个性化定制|定制专属|专属设计|选装包|限时赠送|须与.+一起选)/.test(column) ||
        /^\d+(?:\.\d+)?\s*(?:(?:厘米|幅|辐|座|扬|段|L|m|㎡|kW|km\/h|°|D)|(?:英寸|寸|吋)\s*.+(?:屏|仪表|车轮|样式))/i.test(column) ||
        /(?:车轮|轮毂|轮圈|轮辋|卡钳|车漆|漆饰|涂装|拉花|饰板|饰条|车标|脚垫|车衣|贴膜|尾翼|前脸|排气管|软车顶)/.test(column) ||
        column.length >= 16 ||
        /[+＋,，]/.test(column);
      if (onlyPackDesc || (hasMultiBrandDataset && onlyMixedOptDesc) || (hasMultiBrandDataset && brandCount === 1 && isBundlePackageHeader)) {
        columns.add(column);
        return;
      }
      if (onlyOption && (columnHasExplicitOption.has(column) || isValueShapedHeader ||
          (hasCatalogMultiBrandDataset && brandCount === 1) ||
          (hasMultiBrandDataset && (obsCount >= 2 || /[A-Za-z0-9]/.test(column))))) {
        columns.add(column);
        return;
      }
      if (onlyPresence && (
        (hasCatalogMultiBrandDataset && brandCount === 1) ||
        /^.+?：.+$/.test(column) ||
        /^.+_v[23]_.+$/i.test(column) ||
        /_\d+$/.test(column) ||
        ((isValueShapedHeader ||
          /^(?:AMG|Audi|MANUFAKTUR|MBUX|BMW|M运动|M碳纤维|M高性能|RS |GTS|MSO|NOMI|Flyme|IQ\.|IM AD|Brembo|Bilstein|DJI)/i.test(column)) &&
          !/^\d+(?:\.\d+)?\s*英寸.+轮毂$/.test(column))
      )) {
        columns.add(column);
      }
    });
    // Legacy BYD status cells duplicate a standard image value where both
    // were recorded. Optional or contradictory observations keep their column.
    var legacySurroundColumn = "360°全景透明影像系统_2";
    if (columnStats.has(legacySurroundColumn) && rows.every(function (row) {
        var statuses = splitDisplaySegments(row[legacySurroundColumn]).map(stripSourceSegmentPrefix).filter(function (status) {
          return status && !/^[-－—]+$/.test(status);
        });
        if (!statuses.length) { return true; }
        var views = splitDisplaySegments(row["驾驶辅助影像"]).map(stripSourceSegmentPrefix);
        return statuses.every(function (status) { return status === "●"; }) &&
          views.indexOf("540°全景影像") !== -1 &&
          !views.some(function (view) { return /^(?:×|否|无|不支持|未配备)$/.test(view); });
      })) {
      columns.add(legacySurroundColumn);
    }
    return columns;
  }

  function isEquipmentColumn(column, rows, equipmentColumns) {
    var name = String(column || "");
    var known = equipmentColumns || collectEquipmentColumns(rows);
    return known.has(name) || known.has(name.replace(/\s+(_[12])$/, "$1"));
  }

  var MODEL_FACETS = ["品牌","车系","年款"];
  var INTERNAL_COLUMNS = new Set(["车系ID","车款ID","车型ID","源车型名称","数据来源","核验来源","交叉核验",
    "零整比来源明细","排量(L)分组","定速巡航"]);
  function internalColumn(column) {
    return column===ELECTRIC_HANDLE || column==="远程控制功能" || INTERNAL_COLUMNS.has(column) || MODEL_FACETS.includes(column) ||
      /^(?:懂车帝|汽车之家|易车)?(?:车款|车型|车系)ID(?:_.*)?$/i.test(column) ||
      /^选装\d+$/.test(column) || FACET_PARENT.has(column);
  }

  function shouldHideColumn(column, rows, equipmentColumns) {
    if (cabinHiddenInputs.has(column.normalize("NFKC"))) return true;
    for (const [id,field] of Object.entries(cabinFields)) {
      if (field===column && cabinConfigured(id)) return false;
    }
    if (internalColumn(column)) { return true; }
    var defaultVisible = state.config.defaultVisibleColumns || [];
    var hidden = state.config.hiddenByDefault || [];
    var dropUniform = state.config.dropIfUniformPositive || [];
    if (column === "__header_normalization_evidence") {
      // 内部审计字段（如 __header_normalization_evidence）永不作为列展示。
      return true;
    }
    if (["懂车帝车型ID", "车款ID_汽车之家", "车款ID_懂车帝", "车款ID_易车",
         "易车车型链接", "选装包列表", "跨源归并ID", "跨源归并证据",
         "上市状态_汽车之家", "上市状态_懂车帝", "上市状态_易车", "易车上市状态"].indexOf(column) !== -1) {
      // 来源车款主键用于归并和跳转。
      return true;
    }
    // These catalog filter buckets duplicate observed SKU attributes.
    if (["filter_group_car_year", "filter_group_driver_form", "filter_group_gearbox_type",
         "年款分组", "驱动形式分组", "变速箱类型分组"].indexOf(column) !== -1) {
      return true;
    }
    if (VERIFIED_OPTION_PACKAGE_NAMES.has(String(column).replace(/_[12]$/, "").replace(/（/g, "(").replace(/）/g, ")"))) {
      return true;
    }
    if (Object.prototype.hasOwnProperty.call(VERIFIED_LABEL_VALUES, column) && !VERIFIED_LABEL_VALUES[column][2]) {
      return true;
    }
    if (defaultVisible.indexOf(column) !== -1) {
      return false;
    }
    if (hidden.indexOf(column) !== -1) {
      return true;
    }
    if (isEquipmentColumn(column, rows, equipmentColumns) ||
        /^(?:支持|不支持|标配|选配|黑色|白色|[二两三四五六七八九十]座|\d+(?:\.\d+)?\s*(?:英寸|寸|km|kW|W|L|°|个|点|座|幅|款)?)$/i.test(column)) {
      return true;
    }
    if (dropUniform.indexOf(column) !== -1) {
      var values = rows.map(function (row) { return row[column]; }).filter(function (value) {
        return value != null && value !== "";
      });
      return values.length > 0 && values.every(hasPositiveValue);
    }
    return false;
  }

  function columnAliasMap() {
    var map = { "最小转弯半径": "最小转弯半径(m)", "6万公里保养总成本预估": "6万公里保养总成本预估(元)" };
    var aliases = (state.config && state.config.columnAliases) || {};
    Object.keys(aliases).forEach(function (standard) {
      (aliases[standard] || []).forEach(function (alias) {
        map[alias] = standard;
      });
    });
    return map;
  }

  function mergeDistinctColumnValues(existing, incoming) {
    if (!hasPositiveValue(existing)) { return incoming; }
    if (!hasPositiveValue(incoming)) { return existing; }
    var incomingText = String(incoming).trim();
    var parts = String(existing).split("|").map(function (part) { return part.trim(); });
    return parts.indexOf(incomingText) === -1 ? String(existing) + "|" + incomingText : existing;
  }

  var ELECTRIC_RANGE_STANDARD = "纯电续航(km)";
  var CYCLE_MEASUREMENT_COLUMNS = new Set([
    "纯电续航(km)",
    "综合续航(km)",
    "综合油耗(L/100km)",
    "最低荷电状态油耗(L/100km)"
  ]);
  function rowHasElectricEnergy(row) {
    var text = String(row["能源类型"] || row["燃料形式"] || "").toLowerCase();
    return /纯电|插电|增程|混动|phev|erev|hev|bev/.test(text);
  }
  function electricRangeAliasAllowed(row, value) {
    // 懂车帝用 999 表示“无纯电续航”（燃油车），不能当真实里程并入。
    var number = firstNumber(value);
    return number !== null && number > 0 && number !== 999 && rowHasElectricEnergy(row);
  }

  function mergeCycleMeasurementAlias(existing, incoming, column, targetStandard) {
    var standardName = targetStandard || ELECTRIC_RANGE_STANDARD;
    var unitPattern = cycleMeasurementUnitPattern(standardName);
    var cycle = String(column || "").match(/CLTC|WLTC|NEDC|WLTP|EPA|工信部/i);
    var colCycle = cycle ? (cycle[0] === "工信部" ? "工信部" : cycle[0].toUpperCase()) : "";
    var prior = hasPositiveValue(existing) ? parseMeasurementValues(existing, true, unitPattern) : [];
    var observations = parseMeasurementValues(incoming, true, unitPattern);
    var result = hasPositiveValue(existing) ? [existing] : [];
    if (!observations) { return result.concat(incoming).join(" · "); }
    observations.forEach(function (reading) {
      var standard = reading.standard || colCycle;
      if (reading.number === "0" || (standardName === ELECTRIC_RANGE_STANDARD && reading.number === "999")) { return; }
      if (prior && prior.some(function (item) {
        return item.number === reading.number && (!standard || item.standard === standard);
      })) { return; }
      var prefix = reading.source ? reading.source + ":" : "";
      result.push(prefix + (standard ? standard + ":" : "") + reading.number);
      if (prior) { prior.push({ standard: standard, number: reading.number }); }
    });
    return result.length ? result.join(" · ") : existing;
  }

  function mergeElectricRangeAlias(existing, incoming, column) {
    return mergeCycleMeasurementAlias(existing, incoming, column, ELECTRIC_RANGE_STANDARD);
  }

  function mergeNavigationAssistAlias(existing, incoming) {
    if (!hasPositiveValue(incoming)) { return existing; }
    if (!hasPositiveValue(existing)) { return incoming; }
    var existingText = String(existing);
    var tokens = String(incoming).split(/\s*[|/／]\s*/).map(function (part) { return part.trim(); }).filter(Boolean);
    var extra = tokens.filter(function (token) {
      var clean = stripSourceSegmentPrefix(token);
      if (/^高速路段$/.test(clean) && /高快领航|高速(?:领航|NOA|NOP|导航)/.test(existingText)) { return false; }
      if (/^城市路段$/.test(clean) && /城市(?:领航|NOA|NOP|导航)|城区(?:领航|NOA|NOP|导航)/.test(existingText)) { return false; }
      return existingText.indexOf(token) === -1 && existingText.indexOf(clean) === -1;
    });
    if (!extra.length) { return existing; }
    return mergeDistinctColumnValues(existing, extra.join("|"));
  }

  var INSTRUMENT_SIZE_COLUMN = "液晶仪表尺寸(in)";

  function instrumentSizeReadings(value) {
    var parts = value.split(/\s*[/／+＋]\s*/);
    // An unqualified slash can denote a fraction; explicit inches on every item prove a list.
    var unit = /[/／]/.test(value) ? /\s*(?:in(?:ch(?:es)?)?|英寸|寸|["″])$/i : null;
    var readings = parts.map(function (part) {
      if (unit && !unit.test(part)) { return ""; }
      var match = /^(\d+(?:\.\d+)?)\s*(?:in(?:ch(?:es)?)?|英寸|寸|["″])?$/i.exec(part);
      return match && Number(match[1]) > 0 ? canonicalDecimal(match[1]) : "";
    });
    return readings.every(Boolean) ? readings : [];
  }

  function normalizeInstrumentSize(row, next) {
    var readings = new Map();
    ["液晶仪表尺寸", "仪表屏幕尺寸(英寸)", INSTRUMENT_SIZE_COLUMN].forEach(function (name) {
      var unknown = [];
      var source = "";
      splitDisplaySegments(row[name]).forEach(function (part) {
        var prefix = /^(汽车之家|懂车帝|易车)\s*[:：]\s*/.exec(part);
        if (prefix) { source = prefix[1]; }
        var value = stripSourceSegmentPrefix(part);
        var measurements = instrumentSizeReadings(value);
        if (measurements.length) {
          measurements.forEach(function (number) {
            if (!readings.has(number) || (!readings.get(number) && source)) { readings.set(number, source); }
          });
        } else if (!/^(?:[-－—]+|[●○]|标配|支持|有|无|否|不支持|待查|未知|暂无|未公布|未提供|0(?:\.0+)?)$/.test(value)) {
          unknown.push(part);
        }
      });
      if (unknown.length) { next[name] = unknown.join("|"); }
      else { delete next[name]; }
    });
    if (readings.size) {
      var values = Array.from(readings, function (entry) {
        return (entry[1] ? entry[1] + ":" : "") + entry[0];
      });
      if (next[INSTRUMENT_SIZE_COLUMN]) { values.push(next[INSTRUMENT_SIZE_COLUMN]); }
      next[INSTRUMENT_SIZE_COLUMN] = values.join("|");
    }
  }

  function normalizeCenterDisplaySize(row) {
    var column = "中控屏幕尺寸", alias = "中控屏幕尺寸(英寸)";
    var sourcePrefix = /^(汽车之家|懂车帝|易车)\s*[:：]/;
    function parse(value, keepOtherValues) {
      var segments = splitDisplaySegments(value);
      var normalized = [];
      for (var i = 0; i < segments.length; i += 1) {
        var part = segments[i];
        var readings = instrumentSizeReadings(stripSourceSegmentPrefix(part));
        if (!readings.length) {
          if (!keepOtherValues) { return []; }
          normalized.push(part);
          continue;
        }
        var prefix = sourcePrefix.exec(part);
        normalized.push((prefix ? prefix[1] + ":" : "") + readings.map(function (number) {
          return number + "英寸";
        }).join("/"));
      }
      return normalized;
    }
    var extra = parse(row[alias], false);
    if (!extra.length) { return; }
    row[column] = mergeSpellingAliasValues([parse(row[column], true).join("|"), extra.join("|")]);
    delete row[alias];
  }

  var SENSOR_COUNT_FIELDS = ["车内摄像头数量", "车外摄像头数量", "激光雷达数量", "毫米波雷达数量", "超声波雷达数量"];

  function isLegacyPollutedSensorSeries(value) {
    if (typeof value !== "string" || value.indexOf("|") === -1) { return false; }
    if (/(?:汽车之家|懂车帝|易车)\s*[:：]|○|选[装配]/.test(value)) { return false; }
    var parts = value.split("|").map(function (part) { return part.trim(); }).filter(Boolean);
    if (parts.length < 2) { return false; }
    var hasNum = false;
    for (var i = 0; i < parts.length; i += 1) {
      if (/^\d+(?:\.0+)?\s*个?$/.test(parts[i])) { hasNum = true; }
      else if (!UNKNOWN_PLACEHOLDER_TOKEN.test(parts[i])) { return false; }
    }
    return hasNum;
  }

  function singleCleanSensorCount(value) {
    if (value == null) { return ""; }
    var text = String(value).trim();
    if (!text || /[|\/／]|^(?:汽车之家|懂车帝|易车)\s*[:：]/.test(text)) { return ""; }
    var match = /^(\d+)(?:\.0+)?\s*个?$/.exec(text);
    return match ? canonicalDecimal(match[1]) : "";
  }

  function normalizeSensorCounts(row) {
    SENSOR_COUNT_FIELDS.forEach(function (field) {
      var canonical = field + "(个)";
      if (!Object.prototype.hasOwnProperty.call(row, field) &&
          !Object.prototype.hasOwnProperty.call(row, canonical)) { return; }
      if (singleCleanSensorCount(row[canonical]) && isLegacyPollutedSensorSeries(row[field])) {
        delete row[field];
      }

      var counts = new Set();
      var presence = [];
      [canonical, field].forEach(function (column) {
        var other = [];
        var source = "";
        splitDisplaySegments(row[column]).forEach(function (part) {
          var prefix = /^(汽车之家|懂车帝|易车)\s*[:：]\s*/.exec(part);
          if (prefix) {
            source = prefix[1] + ":";
            part = part.slice(prefix[0].length);
          }
          var items = part.split(/\s*[/／]\s*/);
          var readings = items.map(function (item) {
            var count = /^(\d+)(?:\.0+)?\s*(个)?$/.exec(item);
            return count && (items.length === 1 || count[2]) ? canonicalDecimal(count[1]) : "";
          });
          if (readings.every(Boolean)) {
            readings.forEach(function (count) { counts.add(source + count); });
          } else if (field === "毫米波雷达数量" && /^(?:●|○|标配|支持|选配|选装)$/.test(part)) {
            presence.push(source + part);
          } else {
            other.push(source + part);
          }
        });
        if (other.length) { row[column] = other.join("|"); }
        else { delete row[column]; }
      });
      if (counts.size) {
        var measurements = Array.from(counts).join("|");
        row[canonical] = row[canonical] ? measurements + "|" + row[canonical] : measurements;
      }
      if (presence.length) {
        var unqualified = presence.filter(function (value) { return value.indexOf(":") === -1; });
        var qualified = presence.filter(function (value) { return value.indexOf(":") !== -1; });
        row["毫米波雷达"] = mergeSpellingAliasValues(unqualified.concat(row["毫米波雷达"], qualified));
      }
    });
  }

  var VERIFIED_SPELLING_ALIASES = {
    "power_consumption_v3": "百公里耗电量(kWh/100km)",
    "180°透明底盘": "底盘透视",
    "180°透明底盘系统": "底盘透视",
    "180°透明底盘_2": "底盘透视",
    "底盘透视_2": "底盘透视",
    "透明底盘_2": "底盘透视",
    "540°百万高清全景影像带透明底盘": "底盘透视",
    "540°高清全景影像(透明底盘)_2": "底盘透视",
    "540°全景影像带底盘透视功能_2": "底盘透视",
    "540°全景影像系统_带透明底盘_": "底盘透视",
    "540°智能影像(透明底盘)": "底盘透视",
    "MBUX 智能人机交互系统实景穿越导航": "MBUX智能人机交互系统实景穿越导航",
    "MBUX 智能人机交互系统实景穿越导航_2": "MBUX智能人机交互系统实景穿越导航_2",
    "AMG 扰流板": "AMG扰流板",
    "无钥匙启动系统": "无钥匙启动",
    "V2X通讯": "V2X通信",
    "Wi-Fi热点": "WiFi热点",
    "v2x_communication_v4": "V2X通信",
    "high_precision_map_v4": "高精度地图",
    "approach_angle": "接近角(°)",
    "departure_angle": "离去角(°)",
    "max_grade": "最大爬坡度(%)",
    "traction_weight": "牵引重量(kg)",
    "engine_description": "发动机描述",
    "electric_description": "动力描述",
    "电机描述": "动力描述",
    "electric_drive_number": "驱动电机数",
    "空气悬挂": "空气悬架",
    "空气悬挂类型": "空气悬架类型",
    "electric_layout": "电机布局",
    "electric_type": "电机类型",
    "engine_max_power": "发动机最大功率(kW)",
    "engine_max_torque": "发动机最大扭矩(N·m)",
    "electric_max_power": "电机最大功率(kW)",
    "electric_max_torque": "电机最大扭矩(N·m)",
    "total_electric_power": "电动机总功率(kW)",
    "total_electric_torque": "电动机总扭矩(N·m)",
    "fuel_consumption": "综合油耗(L/100km)",
    "filter_group_capacity_l": "排量(L)分组",
    "ota_version": "OTA版本",
    "electric_door": "自动开合车门",
    "可调式运动排气声浪": "可变排气声浪",
    "可调式高性能运动排气声浪": "可变排气声浪",
    "循迹倒车功能": "循迹倒车",
    "前排膝部红外加热": "前排膝部红外加热系统",
    "智能扭矩控制系统i-TAC": "iTAC智能扭矩控制系统",
    "后风挡安全气囊": "后风窗安全气囊",
    "后风挡气囊": "后风窗安全气囊",
    "流媒体外后视镜显示屏": "电子外后视镜显示屏",
    "对外放电": "对外放电(V2L)",
    "电吸后尾门": "电吸尾门",
    "液晶仪表屏幕像素密度(PPI)": "仪表屏幕像素密度(PPI)",
    "仪表盘屏幕像素密度": "仪表屏幕像素密度(PPI)",
    "仪表屏幕像素密度[PPI]": "仪表屏幕像素密度(PPI)",
    "仪表盘屏幕分辨率_px_": "仪表屏幕分辨率(px)",
    "仪表盘屏幕分辨率(px)": "仪表屏幕分辨率(px)",
    "仪表屏幕分辨率[px]": "仪表屏幕分辨率(px)",
    "液晶仪表分辨率": "仪表屏幕分辨率(px)",
    "仪表屏幕刷新率[Hz]": "仪表屏幕刷新率(Hz)",
    "中控屏幕刷新率[Hz]": "中控屏幕刷新率(Hz)",
    "副驾屏幕刷新率[Hz]": "副驾屏幕刷新率(Hz)",
    "屏幕刷新率[Hz]": "屏幕刷新率(Hz)",
    "仪表屏幕亮度[nit]": "仪表屏幕亮度(nit)",
    "仪表屏幕色彩[万色]": "仪表屏幕色彩(万色)",
    "实测快充时间_小时_": "实测快充时间(h)",
    "AR增强实景导航": "AR实景导航",
    "增强现实抬头显示系统(AR-HUD)": "AR-HUD增强现实抬头显示",
    "官方100-0km_h制动(m)": "官方100-0km/h制动(m)",
    "实测100-0km_h制动(m)": "实测100-0km/h制动(m)"
  };

  var SCALAR_LEGACY_ALIAS_COLUMNS = new Set([
    "接近角(°)", "离去角(°)", "最大爬坡度(%)", "牵引重量(kg)",
    "发动机最大扭矩(N·m)", "电机最大扭矩(N·m)", "电动机总扭矩(N·m)"
  ]);

  function mergeSpellingAliasValues(values, numericColumn) {
    var observations = new Set();
    values.forEach(function (value) {
      var source = "";
      splitDisplaySegments(value).forEach(function (part) {
        var prefix = /^(汽车之家|懂车帝|易车)\s*[:：]\s*/.exec(part);
        if (prefix) {
          source = prefix[1] + ":";
          part = part.slice(prefix[0].length);
        }
        if (numericColumn) {
          var readings = numericObservations(numericColumn, part);
          if (readings && readings.length === 1) { part = String(readings[0]); }
        }
        if (part) { observations.add(source + part); }
      });
    });
    return Array.from(observations).join("|");
  }

  var INSTRUMENT_RESOLUTION_COLUMN = "仪表屏幕分辨率(px)";
  var DISPLAY_MEASUREMENT_COLUMNS = [
    "仪表屏幕像素密度(PPI)", INSTRUMENT_RESOLUTION_COLUMN, "仪表屏幕刷新率(Hz)", "中控屏幕刷新率(Hz)",
    "副驾屏幕刷新率(Hz)", "屏幕刷新率(Hz)", "仪表屏幕亮度(nit)", "仪表屏幕色彩(万色)"
  ];

  function normalizeDisplayMeasurements(row) {
    DISPLAY_MEASUREMENT_COLUMNS.forEach(function (column) {
      if (!Object.prototype.hasOwnProperty.call(row, column)) { return; }
      var observations = splitDisplaySegments(mergeSpellingAliasValues([row[column]])).map(function (part) {
        var text = stripSourceSegmentPrefix(part);
        var source = /^(汽车之家|懂车帝|易车)\s*[:：]/.exec(part);
        var value = "";
        if (column === INSTRUMENT_RESOLUTION_COLUMN) {
          var pixels = /^([1-9]\d*)\s*[x×]\s*([1-9]\d*)$/i.exec(text);
          if (pixels) { value = pixels[1] + "x" + pixels[2]; }
          else if (/^[1-9]\d*(?:\.\d+)?k$/i.test(text)) { value = text.toUpperCase(); }
        } else {
          var numbers = numericObservations(column, text);
          if (numbers && numbers.length === 1 && numbers[0] > 0) { value = String(numbers[0]); }
        }
        return value && (source ? source[1] + ":" : "") + value;
      }).filter(Boolean);
      if (observations.length) { row[column] = mergeSpellingAliasValues(observations); }
      else { delete row[column]; }
    });
  }

  // These names denote measurements of distinct equipment, verified against
  // manufacturer specs. A priced option or conflicting marker is not a reading.
  var VERIFIED_HEADER_MEASUREMENTS = {
    "35.4英寸4K一体远端屏": ["远端屏尺寸(in)", "35.4"],
    "48 英寸 Skyline 数字天际线": ["远端屏尺寸(in)", "48"],
    "40W外置扬声器": ["外置扬声器功率(W)", "40"],
    "移动电站3.3kw对外放电": ["VTOL最大对外放电功率", "3.3"],
    "2个涉水雷达": ["涉水雷达数量(个)", "2"],
    "全车9处磁吸生态接口": ["磁吸生态接口数量(个)", "9"]
  };

  function normalizeHeaderMeasurements(row) {
    Object.entries(VERIFIED_HEADER_MEASUREMENTS).forEach(function (entry) {
      var column = entry[0], field = entry[1][0], number = entry[1][1];
      var readings = splitDisplaySegments(row[column]).map(function (part) {
        var text = stripSourceSegmentPrefix(part);
        var source = /^(汽车之家|懂车帝|易车)\s*[:：]/.exec(part);
        return /^(?:●|标配|支持)$/.test(text) ? (source ? source[1] + ":" : "") + number : null;
      });
      if (!readings.length || !readings.every(Boolean)) { return; }
      var existing = numericObservations(field, row[field]);
      if (!existing || existing.indexOf(Number(number)) === -1) {
        row[field] = mergeSpellingAliasValues([row[field]].concat(readings));
      }
      delete row[column];
    });
  }

  var VERIFIED_PAREN_VALUE_PARENTS = new Set([
    "温度分区控制",
    "车内氛围灯",
    "音响品牌",
    "近光灯",
    "远光灯",
    "手机互联映射",
    "第三排座椅折叠形式"
  ]);

  function normalizeParenthesizedValueColumns(row) {
    Object.keys(row).forEach(function (column) {
      var match = /^(.+?)[(（]([^()（）]+)[)）]$/.exec(column);
      if (!match) { return; }
      var parent = match[1].trim();
      var valueText = match[2].trim();
      if (!VERIFIED_PAREN_VALUE_PARENTS.has(parent) || !valueText) { return; }
      var parts = splitDisplaySegments(row[column]);
      if (!parts.length) { return; }
      var readings = [];
      var source = "";
      var onlyMarkers = parts.every(function (part) {
        var text = stripSourceSegmentPrefix(part);
        var prefix = /^(汽车之家|懂车帝|易车)\s*[:：]\s*/.exec(part);
        if (prefix) { source = prefix[1] + ":"; }
        if (/^(?:●|标配|支持)$/.test(text)) {
          readings.push(source + valueText);
          return true;
        }
        var option = /^(?:○\s*(?:选配|选装)?|选配|选装)\s*(暂无价格|\d+(?:\.\d+)?\s*万?元)?$/.exec(text);
        if (option) {
          readings.push(source + "选配 " + valueText + (option[1] ? "（" + option[1] + "）" : ""));
          return true;
        }
        return /^(?:[-－—]+|无|不支持|待查|未知|暂无|未公布|未提供)$/.test(text);
      });
      if (!onlyMarkers) { return; }
      if (readings.length) {
        row[parent] = mergeSpellingAliasValues([row[parent]].concat(readings));
      }
      delete row[column];
    });
  }

  var VERIFIED_LABEL_VALUES = {
    "10%-70%闪充时间5分钟": ["特定条件闪充记录", "10%–70%，5分钟"],
    "-30℃ 20%-97%闪充时间12分钟": ["特定条件闪充记录", "-30℃，20%–97%，12分钟"],
    "28点马尔代夫电动按摩椅模式": ["座椅按摩模式", "28点马尔代夫电动按摩"],
    "十周年纪念版内饰": ["内饰版本", "十周年纪念版内饰"],
    "侧滑门": ["车门开启方式", "侧滑门", true]
  };

  var SEAT_LAYOUT_OPTION_LABELS = "2座 3座 4座 5座 6座 7座 8座 9座 10座 二座 两座 三座 四座 五座 六座 七座 八座 九座 十座".split(" ");
  var SEAT_LAYOUT_OPTION_COLUMNS = SEAT_LAYOUT_OPTION_LABELS.concat(SEAT_LAYOUT_OPTION_LABELS.map(function (label) {
    return label + "_2";
  }));

  function normalizeSeatLayoutOptions(row) {
    var labels = SEAT_LAYOUT_OPTION_COLUMNS.filter(function (column) {
      return Object.prototype.hasOwnProperty.call(row, column) &&
        (!column.endsWith("_2") || !Object.prototype.hasOwnProperty.call(row, column.slice(0, -1) + "1"));
    });
    if (!labels.length) { return; }
    var standardSeats = numericObservations("座位数(个)", row["座位数(个)"]);
    if (!standardSeats || !standardSeats.length) { return; }
    var sources = atomicSources(row["数据来源"]);
    labels.forEach(function (column) {
      var observations = splitDisplaySegments(row[column]);
      if (!observations.length || !observations.every(function (part) {
        return /^(?:○|选配|选装)(?:$|\s)/.test(stripSourceSegmentPrefix(part));
      })) { return; }
      var layout = observations.map(function (part) {
        var prefix = /^(汽车之家|懂车帝|易车)\s*[:：]/.exec(part);
        var source = prefix ? prefix[1] : "";
        if (!source && sources.length === 1 && /^(汽车之家|懂车帝|易车)$/.test(sources[0])) { source = sources[0]; }
        return (source ? source + ":" : "") + stripSourceSegmentPrefix(part) + " " + column.replace(/_2$/, "");
      });
      row["座椅布局"] = mergeSpellingAliasValues([row["座椅布局"]].concat(layout));
      delete row[column];
    });
  }

  function normalizeLabelValues(row) {
    var sourcePattern = /^(汽车之家|懂车帝|易车)\s*[:：]/;
    Object.entries(VERIFIED_LABEL_VALUES).forEach(function (entry) {
      var column = entry[0], field = entry[1][0], label = entry[1][1], requireParentValue = entry[1][2];
      var observations = splitDisplaySegments(row[column]);
      if (!observations.length || !observations.every(function (part) {
        return /^(?:●|标配|支持)$/.test(stripSourceSegmentPrefix(part));
      })) { return; }
      if (requireParentValue) {
        // A marker expresses a value only where the same SKU supplies the parent.
        var represented = splitDisplaySegments(row[field]).filter(function (part) {
          return stripSourceSegmentPrefix(part).split(/[+＋/／]/).some(function (value) { return value.trim() === label; });
        });
        if (!represented.length) { return; }
        var recordedSources = new Set(represented.map(function (part) { return (sourcePattern.exec(part) || [])[1]; }));
        observations = observations.filter(function (part) {
          var source = (sourcePattern.exec(part) || [])[1];
          return source && !recordedSources.has(source);
        });
      }
      var values = observations.map(function (part) {
        var prefix = sourcePattern.exec(part);
        return (prefix ? prefix[1] + ":" : "") + label;
      });
      if (values.length) { row[field] = mergeSpellingAliasValues([row[field]].concat(values)); }
      delete row[column];
    });
  }

  var ENTRY="无钥匙进入", ENTRY_SCOPE="无钥匙进入范围";
  var ENTRY_FIELDS=[ENTRY,ENTRY_SCOPE,"无钥匙进入功能","无钥匙进入系统"];
  var ENTRY_REPORTS=Symbol("keylessEntryReports");
  var ENTRY_NAMES=new Map([
    ["驾驶位","主驾驶位"],["主驾","主驾驶位"],["主驾驶","主驾驶位"],["主驾驶位","主驾驶位"],
    ["副驾驶位","副驾驶位"],["副驾","副驾驶位"],["第一排","前排"],["前排","前排"],
    ["后排","后排"],["第二排","第二排"],["全车","全车"],["四门","四门"]
  ]);

  // Read before alias folding: providers put a location, an availability
  // symbol or both under any of these headings. Retain negative evidence.
  function collectEntry(items) {
    var facts=[];
    items.forEach(function (item) {
      var sources=atomicSources(item["数据来源"]), series=seriesOnlySources(item["数据来源"]);
      if (sources.length && sources.every(source=>series.has(source))) { return; }
      var origin=sources.length===1 && !series.has(sources[0]) ? sources[0] : "来源未细分";
      ENTRY_FIELDS.forEach(function (field) {
        splitDisplaySegments(item[field]).forEach(function (raw) {
          var provider=/^(汽车之家|懂车帝|易车)[:：]/.exec(raw);
          if (provider && series.has(provider[1])) { return; }
          var source=provider ? provider[1] : origin;
          stripSourceSegmentPrefix(raw).split(/\s*[／/、]\s*/).forEach(function (piece) {
            var text=piece.trim();
            var mark=/^(?:○|◯|选配|选装)|[（(]选[配装][）)]$/.test(text) ? "○" :
              /^(?:●|标配|标准配置)/.test(text) ? "●" : /^(?:×|无|不支持|未配备|否|没有)$/.test(text) ? "×" : "";
            var location=ENTRY_NAMES.get(text.replace(/^(?:●|○|◯|标配|支持|选装|选配)\s*/,"")
              .replace(/[（(](?:标配|选装|选配)[）)]$/,"").trim()) || "";
            if (mark || location || /^(?:有|是|支持|配备)$/.test(text)) {
              facts.push({source,field,mark,location,text,raw:field+" · "+raw});
            }
          });
        });
      });
    });
    return facts;
  }

  function projectEntry(rows) {
    var records=new Map();
    reviewedRules("entryScopes").forEach(function (group) {
      if (!/^[a-f0-9]{64}$/.test(group.sha256) || !/^\d{4}-\d\d-\d\d$/.test(group.snapshotDate) ||
          !Array.isArray(group.trims)) { return; }
      group.trims.forEach(function (item) {
        if (Array.isArray(item) && /^\d+$/.test(item[0])) {
          records.set(item[0],records.has(item[0]) ? null : {group,item});
        }
      });
    });
    var unique=CarsCore.uniqueIndex(rows.flatMap(row=>(row[SKU_SOURCE_LINKS]||[])
      .filter(link=>link.source==="汽车之家" && records.get(link.id)).map(link=>({row,link}))),e=>e.link.id);
    var proofs=new Map();
    unique.forEach(function (hit,id) {
      if (!hit) { return; }
      var {group,item}=records.get(id),r=hit.row;
      var year=/^(20\d\d)款/.exec(item[1]);
      if (!year || year[1]!==modelYear(r) || cleanText(group.series)!==cleanText(r["车系"]) ||
          !priceSegment(item[2]) || priceSegment(item[2])!==priceSegment(r["官方指导价"]) ||
          flagged(r[AUDIT].notes.get("官方指导价")) || !Array.isArray(item[3]) ||
          !item[3].every(v=>/^[●○]/.test(v) && ENTRY_NAMES.has(v.slice(1)))) { return; }
      proofs.set(r,proofs.has(r) ? null : {source:"汽车之家",date:group.snapshotDate,terms:item[3],url:hit.link.url});
    });
    rows.forEach(function (row) {
      var original=row[ENTRY_REPORTS] || [], evidence=[], proof=proofs.get(row);
      delete row[ENTRY_REPORTS];
      var facts=original.slice();
      for (var field of ENTRY_FIELDS) {
        for (var fact of row[EQUIPMENT_FACTS]?.get(field) || []) {
          if (fact.source==="汽车之家" && proof && fact.tag.slice(8,16)<=proof.date.replace(/-/g,"")) { continue; }
          if (fact.source==="汽车之家") { proof=null; }
          for (var [key,mark] of [["standard","●"],["optional","○"]]) {
            for (var name of fact[key]) {
              var location=ENTRY_NAMES.get(name);
              if (location) { facts.push({source:fact.source,field,mark,location,text:mark+name,raw:fact.tag}); }
            }
          }
        }
      }
      if (proof) {
        evidence.push(proof.url);
        proof.terms.forEach(function (value) {
          facts.push({source:proof.source,field:"无钥匙进入功能",mark:value[0],location:ENTRY_NAMES.get(value.slice(1)),
            text:value,raw:proof.url});
        });
      }
      if (!facts.length) {
        if (seriesOnlySources(row["数据来源"]).size) { ENTRY_FIELDS.forEach(field=>{ delete row[field]; }); }
        return;
      }
      var notes=row[AUDIT].notes;
      ENTRY_FIELDS.forEach(function (name) { delete row[name]; notes.delete(name); });
      var scopes=new Map(), flags=new Set();
      facts.forEach(function (fact) {
        if (fact.mark) { flags.add(fact.mark); }
        if (!fact.location) { return; }
        if (!scopes.has(fact.location)) { scopes.set(fact.location,new Map()); }
        var claims=scopes.get(fact.location);
        if (!claims.has(fact.mark)) { claims.set(fact.mark,new Set()); }
        claims.get(fact.mark).add(fact.source);
      });
      var statusConflict=flags.has("×") && facts.some(f=>f.mark!=="×");
      var split=flags.has("○") && flags.has("●");
      var upgrades=split && facts.some(a=>a.location && a.mark==="●" && facts.some(b=>
        b.mark==="○" && b.source===a.source && b.field===a.field &&
        MORE_SPECIFIC["位置"][b.location]?.includes(a.location)));
      var conflict=statusConflict || (split && !upgrades);
      var status=conflict ? "差异待核" : flags.has("×") ? "不支持" :
        flags.has("●") ? "标配" : flags.has("○") ? "选配" : "支持";
      var labels={"标配":"● 标配","选配":"○ 选配","不支持":"× 不支持","支持":"支持"};
      var sources=Array.from(new Set(facts.map(f=>f.source+" · "+f.field+"："+f.text)));
      var lines=conflict ? Array.from(new Set(facts.filter(f=>f.mark || statusConflict)
        .map(f=>f.source+"："+(f.mark==="×" ? "不支持" : f.mark==="○" ? "选配" : f.mark==="●" ? "标配" : "支持"))))
        : [labels[status]];
      row[ENTRY]=conflict ? (statusConflict ? "支持|不支持" : "支持") : status;
      notes.set(ENTRY,{column:ENTRY,status:conflict ? "冲突" : "按配置分项",facts,presentation:lines,
        evidence:evidence.concat(sources),terms:statusConflict ? [] : conflict ? ["支持"] : [status]});
      if (!scopes.size) { return; }
      var readings=[], sameScopeConflict=false;
      scopes.forEach(function (claims,name) {
        if (claims.size>1) { claims.delete(""); }
        if (claims.size>1) { sameScopeConflict=true; }
        claims.forEach((providers,mark)=>readings.push({name,mark,providers:Array.from(providers)}));
      });
      readings.sort((a,b)=>["●","","○"].indexOf(a.mark)-["●","","○"].indexOf(b.mark));
      var corroboratedWide = !statusConflict && !sameScopeConflict && scopes.size > 1 && readings.some(function (cand) {
        if (cand.mark === "○" || cand.providers.length < 2) { return false; }
        var named = cand.providers.filter(function (s) { return s !== "来源未细分"; });
        if (named.length < 2) { return false; }
        return readings.every(function (other) {
          if (other.name === cand.name) { return true; }
          if (!other.providers.some(function (s) { return named.includes(s); })) { return false; }
          return Boolean((MORE_SPECIFIC["位置"][cand.name] || []).includes(other.name));
        });
      });
      if (corroboratedWide) {
        var bestWide = readings.find(function (cand) { return cand.mark !== "○" && cand.providers.filter(function (s) { return s !== "来源未细分"; }).length >= 2; });
        readings = bestWide ? [bestWide] : readings;
      }
      var disputed=statusConflict || sameScopeConflict || (scopes.size>1 && !corroboratedWide && !(upgrades && readings.length===2));
      var scopeLines=readings.map(function (v) {
        return (v.mark ? v.mark+" " : "")+v.name+(disputed ? "（"+v.providers.join("、")+"）" : "");
      });
      var terms=readings.map(v=>v.name+(v.mark==="○" ? "（选配）" : ""));
      if (disputed) {
        // Filter on the intersection only. Never promote the widest report.
        var levels=readings.map(v=>[v.name,...(MORE_SPECIFIC["位置"][v.name] || [])]);
        terms=statusConflict ? [] : levels[0].filter(name=>levels.every(set=>set.includes(name)));
      }
      row[ENTRY_SCOPE]=readings.map(v=>(v.mark ? v.mark+" " : "")+v.name).join("|");
      notes.set(ENTRY_SCOPE,{column:ENTRY_SCOPE,status:disputed ? "差异待核" : "按配置分项",
        facts,presentation:scopeLines,terms,evidence:evidence.concat(sources)});
    });
  }

  var MIRROR_MEMORY_VALUES = ["记忆", "位置记忆", "记忆功能", "后视镜记忆", "外后视镜记忆", "后视镜记忆功能", "外后视镜记忆功能"];
  var EXTERIOR_MIRROR_FUNCTIONS = new Set([
    "电动调节", "手动调节", "电动折叠", "手动折叠", "锁车自动折叠", "加热", "后视镜加热", "外后视镜加热",
    "倒车自动下翻", "自动防眩目", "流媒体后视镜", "自动折叠"
  ]);

  function exteriorMirrorReadings(value) {
    var readings = [];
    var source = "";
    var optional = false;
    splitDisplaySegments(value).forEach(function (part) {
      var prefix = /^(汽车之家|懂车帝|易车)\s*[:：]\s*/.exec(part);
      if (prefix && prefix[1] !== source) {
        source = prefix[1];
        optional = false;
      }
      stripSourceSegmentPrefix(part).split(/[/／、,，;；]/).forEach(function (piece) {
        var text = piece.trim();
        if (/^(?:●|标配|标准配置)$/.test(text)) { optional = false; }
        if (/^(?:○|选装|选配)/.test(text)) { optional = true; }
        var name = text.replace(/^(?:[●○]|不支持|不提供|不具备|不配备|不带|未支持|未标配|未配备|未安装|没有|无|选装|选配|标配|支持|具备|配备|有)\s*[:：]?\s*/, "")
          .replace(/[（(](?:标配|选装|选配|不支持|未标配)[）)]$/, "").trim();
        var markedOptional = /^(?:○|选装|选配)|[（(](?:选装|选配)[）)]$/.test(text);
        readings.push({ name: name, observation: (source ? source + ":" : "") +
          (optional && !markedOptional ? "选装 " : "") + text });
      });
    });
    return readings;
  }

  function separateExteriorMirrorMemory(row) {
    var memory = "外后视镜记忆";
    var functions = "外后视镜功能";
    // Earlier releases collapsed the whole mirror group into the memory
    // column. A standalone group icon cannot identify any particular member.
    if (row[SKU_SOURCE_LINKS]?.length && row[memory] && splitDisplaySegments(row[memory]).every(
        part=>/^(?:●|○|标配|选配|选装)$/.test(stripSourceSegmentPrefix(part)))) {
      row=Object.assign({},row);
      delete row[memory];
    }
    var legacyList = exteriorMirrorReadings(row[memory]).some(function (part) {
      return EXTERIOR_MIRROR_FUNCTIONS.has(part.name);
    });
    var readings = legacyList ? [row[functions], row[memory]] : [row[functions]];
    var extracted = readings.flatMap(exteriorMirrorReadings).filter(function (part) {
      return MIRROR_MEMORY_VALUES.indexOf(part.name) !== -1;
    }).map(function (part) { return part.observation; });
    if (!legacyList && !extracted.length) { return row; }
    var next = Object.assign({}, row);
    if (legacyList) {
      next[functions] = mergeSpellingAliasValues(readings);
      delete next[memory];
    }
    if (extracted.length) {
      next[memory] = mergeSpellingAliasValues([next[memory]].concat(extracted));
    }
    return next;
  }

  function mergePhoneRemoteControlAlias(existing, incoming) {
    var mapped = [];
    splitDisplaySegments(incoming).forEach(function (part) {
      var prefix = /^(汽车之家|懂车帝|易车)\s*[:：]\s*/.exec(part);
      var source = prefix ? prefix[1] + ":" : "";
      var body = prefix ? part.slice(prefix[0].length).trim() : String(part || "").trim();
      if (!body) { return; }
      if (/^(?:●+|标配|标准配置|支持|具备|配备|有)(?:[（(](?:标配|标准配置)[）)])?$/.test(body)) {
        mapped.push(source + "远程控制");
      } else if (/^(?:○+|选配|选装)$/.test(body) || /^●+[（(](?:选装|选配)[）)]$/.test(body)) {
        mapped.push(source + "○ 远程控制");
      } else {
        mapped.push(source + body);
      }
    });
    return mapped.length ? mergeSpellingAliasValues([existing, mapped.join("|")]) : existing;
  }

  function durationParts(raw) {
    var parts = [];
    for (var entry of splitDisplaySegments(raw)) {
      var src = /^(?:汽车之家|懂车帝|易车)[:：]/.exec(entry);
      for (var item of stripSourceSegmentPrefix(entry).split(/\s*[,，、／/]\s*/)) {
        var m = /^(快充|慢充)\s*(\d+(?:\.\d+)?)\s*(?:小时|h)$/i.exec(item.trim());
        if (!m || !(Number(m[2])>0)) { return []; }
        parts.push([m[1]+"时间[h]",(src ? src[0] : "")+canonicalDecimal(m[2]),m[2]]);
      }
    }
    return parts;
  }

  function normalizeRowColumns(rows) {
    var aliasMap = columnAliasMap();
    var evidenceColumns = typedEquipmentColumns();
    return rows.map(function (row) {
      row = separateExteriorMirrorMemory(row);
      var next = Object.assign({}, row);
      var rawPrecision = captureRowRawPrecision(row, aliasMap);
      if (rawPrecision) { next[RAW_NUMERIC_PRECISION] = rawPrecision; }
      Object.keys(row).forEach(function (sourceColumn) {
        var value = row[sourceColumn];
        var column = String(sourceColumn).trim();
        if (column !== sourceColumn) {
          delete next[sourceColumn];
        }
        var valueMatch = VALUE_COLUMN_PATTERN.exec(column);
        if (valueMatch) {
          var parent = valueMatch[1].trim();
          if (evidenceColumns.has(strictEquipmentKey(parent))) {
            var explicit = typedEquipmentValueEvidence(value, [], true);
            if (explicit.positive && !explicit.negative) {
              var label = (explicit.optional ? "○ " : "") + valueMatch[2].trim();
              next[parent] = mergeDistinctColumnValues(next[parent], label);
            }
            return; // Keep the source column, including optional/negative evidence.
          }
          if (hasPositiveValue(value)) {
            var option = /^(?:[○◯]|选配|选装)/.test(stripSourceSegmentPrefix(value));
            next[parent] = mergeDistinctColumnValues(next[parent], (option ? "○ " : "") + valueMatch[2].trim());
          }
          delete next[column];
          return;
        }
        var standard = aliasMap[column];
        if (standard && standard !== column) {
          var isPhoneRemoteAlias = column === "手机远程控制" && standard === "手机App远程控制";
          var isRoadSegmentAlias = column === "辅助驾驶路段" && standard === "导航辅助驾驶";
          var acceptAlias = hasPositiveValue(value);
          if (acceptAlias && standard === ELECTRIC_RANGE_STANDARD) {
            acceptAlias = electricRangeAliasAllowed(row, value);
          }
          if (measurementPatterns.has(standard)) {
            next[standard] = [next[standard], value].filter(function (v) { return v != null && v !== ""; }).join("|");
            delete next[column];
          } else if (isPhoneRemoteAlias) {
            next[standard] = mergePhoneRemoteControlAlias(next[standard], value);
            delete next[column];
          } else if (isRoadSegmentAlias) {
            Object.defineProperty(next, "__roadSegmentEvidence", {
              value: value,
              enumerable: false,
              configurable: true,
              writable: true
            });
            if (acceptAlias) {
              next[standard] = mergeNavigationAssistAlias(next[standard], value);
            }
            delete next[column];
          } else {
            if (acceptAlias) {
              next[standard] = CYCLE_MEASUREMENT_COLUMNS.has(standard)
                ? mergeCycleMeasurementAlias(next[standard], value, column, standard)
                : mergeDistinctColumnValues(next[standard], value);
            }
            if (!evidenceColumns.has(strictEquipmentKey(column))) {
              delete next[column];
            }
          }
        } else if (column !== sourceColumn && hasPositiveValue(value)) {
          next[column] = mergeDistinctColumnValues(next[column], value);
        }
      });
      var spellingObservations = new Map();
      Object.keys(VERIFIED_SPELLING_ALIASES).forEach(function (alias) {
        if (!Object.prototype.hasOwnProperty.call(next, alias)) { return; }
        var standard = VERIFIED_SPELLING_ALIASES[alias];
        if (!spellingObservations.has(standard)) { spellingObservations.set(standard, [next[standard]]); }
        spellingObservations.get(standard).push(next[alias]);
        delete next[alias];
      });
      SCALAR_LEGACY_ALIAS_COLUMNS.forEach(function (standard) {
        if (!spellingObservations.has(standard) && Object.prototype.hasOwnProperty.call(next, standard)) {
          spellingObservations.set(standard, [next[standard]]);
        }
      });
      spellingObservations.forEach(function (values, standard) {
        if (CYCLE_MEASUREMENT_COLUMNS.has(standard)) {
          var merged = next[standard];
          values.slice(1).forEach(function (val) {
            if (hasPositiveValue(val)) {
              merged = mergeCycleMeasurementAlias(merged, val, "", standard);
            }
          });
          if (merged != null) { next[standard] = merged; }
        } else {
          next[standard] = mergeSpellingAliasValues(values, SCALAR_LEGACY_ALIAS_COLUMNS.has(standard) ? standard : "");
        }
      });
      if (next["充电时间(小时)"]) {
        var times=durationParts(next["充电时间(小时)"]);
        if (times.length) {
          times.forEach(([name,value])=>{ next[name]=mergeDistinctColumnValues(next[name],value); });
          delete next["充电时间(小时)"];
        } else {
          next["充电说明"]=mergeDistinctColumnValues(next["充电说明"],next["充电时间(小时)"]);
          delete next["充电时间(小时)"];
        }
      }
      normalizeInstrumentSize(row, next);
      normalizeCenterDisplaySize(next);
      normalizeDisplayMeasurements(next);
      normalizeHeaderMeasurements(next);
      normalizeLabelValues(next);
      normalizeSeatLayoutOptions(next);
      normalizeSensorCounts(next);
      normalizeParenthesizedValueColumns(next);
      normalizeTrunkPowerInterface(next);
      return next;
    });
  }

  function normalizeTrunkPowerInterface(row) {
    if (!row || !Object.prototype.hasOwnProperty.call(row, "行李舱电源接口")) { return; }
    var trunkParts = splitDisplaySegments(row["行李舱电源接口"]).map(stripSourceSegmentPrefix).filter(Boolean);
    if (!trunkParts.length || !trunkParts.every(function (part) { return STANDARD_POSITIVE_TOKEN.test(part); })) {
      return;
    }
    var twelveVoltParts = splitDisplaySegments(row["行李舱12V电源接口"]).map(stripSourceSegmentPrefix).filter(Boolean);
    if (
      twelveVoltParts.length &&
      twelveVoltParts.some(function (part) { return STANDARD_POSITIVE_TOKEN.test(part); }) &&
      twelveVoltParts.every(function (part) { return !CONFLICT_OR_MISSING_TOKEN.test(part); })
    ) {
      row["行李舱电源接口"] = "12V";
    }
  }

  // Project source-specific switches into lists on the display copy only.
  // These members describe capabilities. Independent settings (e.g. power
  // adjustment or window anti-pinch) remain separate filterable columns.
  var FEATURE_LISTS = {
    "前排安全气囊": {"主驾驶安全气囊":"主驾驶位", "副驾驶安全气囊":"副驾驶位"},
    "侧安全气囊": {"第一排侧气囊":"前排", "第二排侧气囊":"第二排", "第三排侧气囊":"第三排"},
    "侧安全气帘": {}, "膝部气囊": {}, "座椅电动调节": {},
    "驻车雷达": {"前驻车雷达":"前","后驻车雷达":"后"},
    "主动安全预警系统": {"前方碰撞预警":"前方碰撞预警","后方碰撞预警":"后方碰撞预警",
      "倒车车侧预警系统":"倒车车侧预警","车道偏离预警系统":"车道偏离预警","车道偏离预警":"车道偏离预警",
      "开门碰撞预警":"DOW开门预警","DOW开门预警":"DOW开门预警","前方交通穿行预警":"前方交通穿行预警",
      "后方交通预警":"后方交通预警","移动物体预警系统":"移动物体预警"},
    "巡航系统": {"自适应巡航(ACC)":"自适应巡航", "自适应巡航":"自适应巡航", "全速自适应巡航":"全速自适应巡航"},
    "方向盘功能": {"多功能方向盘":"多功能控制", "方向盘加热":"加热", "方向盘换挡":"换挡",
      "方向盘换挡拨片":"换挡", "方向盘记忆":"记忆", "方向盘离手检测":"离手检测"},
    "电动车窗": {"第一排电动车窗":"前排", "第二排电动车窗":"第二排"},
    "特色掉头技术": {"坦克转弯":"坦克转弯", "原地掉头":"原地掉头", "圆规掉头":"圆规掉头"},
    "大灯功能": {"大灯清洗功能":"清洗", "大灯清洗装置":"清洗", "大灯高度调节":"高度调节",
      "大灯延时关闭":"延时关闭", "自动大灯":"自动开闭", "自适应远近光":"自适应远近光",
      "前大灯雨雾模式":"雨雾模式", "大灯随动转向(AFS)":"随动转向(AFS)"}
  };
  var FACET_PARENT = new Map();
  Object.entries(FEATURE_LISTS).forEach(function ([parent, members]) {
    Object.keys(members).forEach(name => FACET_PARENT.set(name,parent));
  });

  var SEAT_POSITIONS = new Set(["前排安全气囊","膝部气囊","座椅电动调节"]);
  var ROW_POSITIONS = new Set(["侧安全气囊","侧安全气帘","电动车窗","驻车雷达"]);
  function positionLabel(parent, text) {
    if (SEAT_POSITIONS.has(parent)) {
      return text.replace(/^([主副])(?:驾(?:驶)?(?:位|座)?)?(?:膝部气囊|安全气囊)?$/, "$1驾驶位");
    }
    if (ROW_POSITIONS.has(parent)) {
      var label=text.replace(/^第一排$/,"前排").replace(/^([前后])$/, "$1排");
      return parent==="驻车雷达" ? label.replace(/^([前后])排$/, "$1") : label;
    }
    return text;
  }

  function cleanEquipmentList(value) {
    if (typeof value!=="string") { return value; }
    return value.replace(/(?:&(?:amp;)?nbsp;?|&#0*160;?|&#[xX]0*[aA]0;?|\u00a0|\u202f)/gi," ");
  }

  function featureListValue(row, parent, members) {
    var items = new Map(), generic = [];
    function add(name, mark, source) {
      if (ROW_POSITIONS.has(parent) && name==="第二排" && twoRowWindows(row)) { name="后排"; }
      if (!items.has(name)) { items.set(name,new Map()); }
      var variants = items.get(name);
      if (!variants.has(mark)) { variants.set(mark,new Set()); }
      if (source) { variants.get(mark).add(source); }
    }
    function read(value, child) {
      splitDisplaySegments(value).forEach(function (segment) {
        var source = /^(汽车之家|懂车帝|易车)\s*[:：]/.exec(segment);
        var text = cleanEquipmentList(stripSourceSegmentPrefix(segment)).trim();
        var positional = !child && (SEAT_POSITIONS.has(parent) || ROW_POSITIONS.has(parent));
        if (positional) {
          text=text.replace(/([●○◯]\s*(?:[主副](?:驾驶位|驾)?|[前后]排?|第[一二三]排))\s*(?=[●○◯]\s*(?:[主副前后]|第))/g,"$1/");
        }
        var parts = child ? [text] : text.split(/\s*[\/／、]\s*/);
        parts.forEach(function (part) {
          var front = /^(●|○|◯|标配|选装|选配)\s*[:：]?\s*/.exec(part);
          var end = /[（(](标配|选装|选配)[）)]$/.exec(part);
          var body = part.slice(front ? front[0].length : 0,end ? end.index : undefined).trim();
          var sign = (front || end || [])[1];
          var mark = !sign ? "" : /^(●|标配)$/.test(sign) ? "●" : "○";
          if (positional) {
            var side=/^([主副](?:驾(?:驶)?(?:位|座)?)?|[前后]排?|第[一二三]排)\s*([●○◯×－—-])$/.exec(body);
            if (side) {
              if (/[×－—-]/.test(side[2])) { return; }
              mark=side[2]==="●" ? "●" : "○";
              body=side[1];
            }
            body=positionLabel(parent,body);
          }
          if (child) {
            if (/^(?:无|否|×|未配备|不支持|不配备|没有)$/.test(body)) {
              add(child,"×",source && source[1]); return;
            }
            if (!mark && !/^(?:支持|有|是|标准配置)$/.test(body) && body !== child &&
                !(child === "自适应巡航" && /^自适应巡航控制系统(?:,|，|$)/.test(body))) { return; }
            if (/^(?:未|无|不支持)/.test(body)) { return; }
            add(child,mark,source && source[1]);
            return;
          }
          if (/^(?:支持|有|是|标准配置|暂无价格|[\d.]+元|)$/.test(body)) { generic.push(part); return; }
          if (!isObservedColumnSegment(body)) { return; }
          if (parent === "巡航系统") {
            // A bare cruise marker and conventional fixed-speed cruise cannot
            // establish an adaptive capability, or its standard/optional status.
            if (/^(?:全速域?自适应巡航|全速ACC)(?:[（(]ACC[）)])?$/i.test(body)) { body = "全速自适应巡航"; }
            else if (/^(?:自适应巡航(?:控制系统)?(?:[（(]ACC[）)])?|ACC)$/i.test(body)) { body = "自适应巡航"; }
            else { return; }
          }
          if (parent === "主动安全预警系统") {
            if (body === "前方交通穿行制动") {
              if (!row[body] && mark) { row[body]=mark; }
              else if (!row[body]) { row[body]="支持"; }
              return;
            }
            if (Object.prototype.hasOwnProperty.call(members,body)) { body=members[body]; }
          }
          if (parent === "大灯功能" && /^大灯清洗(?:装置|功能)?$/.test(body)) { body = "清洗"; }
          add(body,mark,source && source[1]);
        });
      });
    }
    read(markedEquipment(parent,cleanEquipmentList(row[parent]),row));
    Object.keys(members).forEach(function (child) {
      if (row[child] != null) { read(row[child],members[child]); }
    });
    // Keep positional source reports intact. The display projection below
    // resolves rear/second-row overlap without granting a third-row feature.
    if (parent==="膝部气囊" && items.has("主驾驶位") && items.has("副驾驶位") &&
        items.get("第一排")?.size===1 && items.get("第一排").has("")) { items.delete("第一排"); }
    var output = [], disputed = false;
    items.forEach(function (variants, name) {
      if (variants.size > 1 && (variants.has("●") || variants.has("○"))) { variants.delete(""); }
      if (variants.size === 1 && variants.has("×")) { return; }
      if (variants.size > 1) { disputed = true; }
      variants.forEach(function (sources,mark) {
        var prefix = variants.size > 1 && sources.size ? Array.from(sources).join("、")+":" : "";
        output.push(prefix + (mark ? mark+" " : "") + name);
      });
    });
    if (SEAT_POSITIONS.has(parent) || ROW_POSITIONS.has(parent)) {
      function rank(label) {
        if (/主驾驶位|前排|前$/.test(label)) { return 0; }
        if (/副驾驶位|第二排/.test(label)) { return 1; }
        if (/第三排/.test(label)) { return 2; }
        return 3;
      }
      output.sort((a,b) => rank(a)-rank(b));
    }
    if (output.length) { row[parent] = output.join("|"); }
    else if (parent === "巡航系统") { delete row[parent]; }
    else if (generic.length) { row[parent] = generic[0]; }
    else if (parent==="主动安全预警系统" || SEAT_POSITIONS.has(parent) || ROW_POSITIONS.has(parent)) { delete row[parent]; }
    var notes = row[AUDIT].notes, note = notes.get(parent);
    if (disputed) {
      var facts = note ? note.facts.slice() : [];
      Object.keys(members).forEach(function (child) {
        if (row[child] != null) { facts.push({source:"分项",text:members[child],raw:child+" · "+row[child]}); }
      });
      notes.set(parent,{column:parent,facts:facts,status:"差异待核",presentation:output});
    } else if (note && flagged(note) && !note.facts.some(f => /^(?:无|否|×|未配备|不支持|没有)$/.test(f.text)) &&
        (parent === "巡航系统" || output.length)) {
      note.status = "按配置分项";
    }
  }

  function projectFeatureLists(row) {
    Object.keys(FEATURE_LISTS).forEach(function (parent) {
      featureListValue(row,parent,FEATURE_LISTS[parent]);
    });
  }

  var PLACEHOLDER_SOURCE_COLUMNS = new Set([
    "battery_brand_v4", "camera_count_v4", "car_intelligent_chip_v4", "car_intelligent_system_v4",
    "cylinder_material", "driving_assist_chip_computing_v4", "driving_assist_chip_v4",
    "driving_assist_op_system_v4", "heat_pump_management_system_v4", "laser_radar_v4",
    "millimeter_wave_radar_v4", "mobile_remote_control_v4", "ultrasonic_radar_v4", "毫米波雷达数量"
  ]);

  function isMissingColumnObservation(value) {
    return /^(?:[-－—]+|×|待查|未知|暂无|未公布|N\/A)$/i.test(value);
  }

  function hasOnlySourcePlaceholders(rows, column) {
    return PLACEHOLDER_SOURCE_COLUMNS.has(column) && !rows.some(function (row) {
      return splitDisplaySegments(row[column]).some(function (part) {
        var text = stripSourceSegmentPrefix(part);
        return text && !isMissingColumnObservation(text);
      });
    });
  }

  function buildColumns(rows) {
    var seen = new Set();
    var columns = [];
    var awaitingObservation = new Set();
    var equipmentColumns = collectEquipmentColumns(rows);
    var required = new Set(state.config.requiredColumns || []);
    (state.config.defaultVisibleColumns || []).forEach(function (column) {
      var available = (rows.length > 0 && required.has(column)) ||
        rows.some(function (row) { return Object.prototype.hasOwnProperty.call(row, column); });
      if (available &&
          !shouldHideColumn(column, rows, equipmentColumns) && !hasOnlySourcePlaceholders(rows, column)) {
        seen.add(column);
        columns.push(column);
      }
    });
    rows.forEach(function (row) {
      Object.keys(row).forEach(function (column) {
        if (!seen.has(column)) {
          seen.add(column);
          if (!isDimensionColumn(column) && !shouldHideColumn(column, rows, equipmentColumns)) {
            columns.push(column);
            if (PLACEHOLDER_SOURCE_COLUMNS.has(column) || isPackageName(column)) {
              awaitingObservation.add(column);
            }
          }
        }
        if (awaitingObservation.has(column) && splitDisplaySegments(row[column]).some(function (part) {
          var text = stripSourceSegmentPrefix(part).trim();
          return text && !isMissingColumnObservation(text);
        })) {
          awaitingObservation.delete(column);
        }
      });
    });
    return columns.filter(function (column) { return !awaitingObservation.has(column); });
  }

  function strictEquipmentKey(value) {
    return String(value == null ? "" : value).replace(/\s+/g, "").toLowerCase();
  }

  function strictEquipmentEvidence(value, policy) {
    var options = policy || {};
    var positive = false;
    var negative = false;
    splitDisplaySegments(value).forEach(function (part) {
      var text = stripSourceSegmentPrefix(part).replace(/\s+/g, "");
      if (!text || text === "-") { return; }
      var optional = /○|选配|选装/.test(text);
      var denied = /不支持|不提供|不具备|不配备|不带|未支持|未配备|未安装|没有|不可选|不能选|无法选|不开放|不选[装配]|停止选[装配]|已取消|×/.test(text) ||
        (!optional && /未标配/.test(text)) ||
        /^无(?!线|钥匙)/.test(text) ||
        /^否(?:$|定|不)/.test(text);
      if (denied) { negative = true; return; }
      if (/待开通|未开通|未开放|未激活|未提供|待推出|未知|待查|待定|暂无(?!价格)/.test(text)) { return; }
      var affirmed = optional || /●|支持|标配|标准配置|配备|具备|已装/.test(text) ||
        /^是(?:$|[（(，,；;、])/.test(text) ||
        /^有(?:$|[（(，,；;、])/.test(text);
      if (options.requireExplicitValue) {
        affirmed = text.indexOf(options.requireExplicitValue) !== -1 && !denied;
      } else if (options.acceptExplicitValue && text.indexOf(options.acceptExplicitValue) !== -1) {
        affirmed = true;
      }
      if (affirmed) { positive = true; }
    });
    return { positive: positive, negative: negative };
  }

  function strictEquipmentFieldEvidence(row, fields, policy) {
    var expected = fields.map(strictEquipmentKey);
    var result = { positive: false, negative: false };
    Object.keys(row).forEach(function (key) {
      if (expected.indexOf(strictEquipmentKey(key)) === -1) { return; }
      var evidence = strictEquipmentEvidence(row[key], policy);
      result.positive = result.positive || evidence.positive;
      result.negative = result.negative || evidence.negative;
    });
    return result;
  }

  // A provider can explicitly offer a feature without including it in the base trim.
  // Match only the requested operation. An optional highway function says nothing
  // about city driving, and a price alone never establishes a feature.
  function typedEquipmentValueEvidence(value, acceptedValues, allowPresence, requireMarkedValue) {
    var result = { positive: false, negative: false, optional: false };
    var accepted = acceptedValues.map(strictEquipmentKey);
    splitDisplaySegments(value).forEach(function (part) {
      var text = stripSourceSegmentPrefix(part).replace(/\s+/g, "");
      text.split(/[/／、,，;；]/).forEach(function (piece) {
        piece = stripSourceSegmentPrefix(piece).replace(/[（(]?(?:暂无价格|[\d.]+元)[）)]?$/, "");
        if (!piece || /未知|待定|待查|暂无|待开通|未开通|未开放|未激活|未提供|待推出/.test(piece)) { return; }
        if (strictEquipmentEvidence(piece, {}).negative) {
          // Road aliases are also present in the general navigation field.
          // A denial scoped to motorway driving does not rule out urban driving.
          if (accepted.includes("城市领航") && /高速|高快/.test(piece) && !/城市|城区/.test(piece)) { return; }
          var deniedToken = strictEquipmentKey(piece
            .replace(/^(?:[●○×]|选装|选配|不支持|不提供|不具备|不配备|不带|未支持|未标配|未配备|未安装|没有|无|否|不可选装|不可选配|[-－—])+/g, "")
            .replace(/[（(](?:选装|选配|不支持|未标配)[）)]$/, ""));
          var otherMember=deniedToken && accepted.length && !accepted.includes(deniedToken) &&
            /^(?:空调控制|车门控制|车窗控制|充电管理|座椅加热|nfc钥匙|遥控钥匙|机械钥匙)$/.test(deniedToken);
          if (!otherMember && (!requireMarkedValue || accepted.includes(deniedToken))) { result.negative = true; }
          return;
        }
        var optional = /^(?:○|选装|选配)|[（(](?:选装|选配)[）)]$/.test(piece);
        var token = strictEquipmentKey(piece
          .replace(/^(?:(?:●|○|支持|标配|标准配置|具备|配备|选装|选配|有)[:：]?)+/, "")
          .replace(/[（(](?:标配|标准配置|选配|选装)[）)]$/, ""));
        var presence = /^(?:[●○]?(?:支持|标配|标准配置|选装|选配|是|有)|[●○])(?:[（(](?:标配|标准配置|选装|选配)[）)])?$/.test(piece);
        var marked = token !== strictEquipmentKey(piece);
        if ((allowPresence && presence) ||
            (accepted.indexOf(token) !== -1 && (!requireMarkedValue || marked))) {
          result.positive = true;
          result.optional = result.optional || optional;
        }
      });
    });
    return result;
  }

  function typedEquipmentFieldEvidence(row, fields, acceptedValues, allowPresence, requireMarkedValue) {
    var expected = fields.map(strictEquipmentKey);
    var accepted = acceptedValues.map(strictEquipmentKey);
    var result = { positive: false, negative: false, optional: false };
    Object.keys(row).forEach(function (key) {
      if (expected.indexOf(strictEquipmentKey(key)) === -1) {
        var option = VALUE_COLUMN_PATTERN.exec(key);
        if (!option || expected.indexOf(strictEquipmentKey(option[1])) === -1 ||
            accepted.indexOf(strictEquipmentKey(option[2])) === -1) { return; }
        var optionEvidence = typedEquipmentValueEvidence(row[key], [], true);
        result.positive = result.positive || optionEvidence.positive;
        result.negative = result.negative || optionEvidence.negative;
        result.optional = result.optional || optionEvidence.optional;
        return;
      }
      var evidence = typedEquipmentValueEvidence(row[key], acceptedValues, allowPresence, requireMarkedValue);
      result.optional = result.optional || evidence.optional;
      result.positive = result.positive || evidence.positive;
      result.negative = result.negative || evidence.negative;
    });
    return result;
  }

  function strictEnergyPresence(value) {
    var result = { bev: false, other: false };
    splitDisplaySegments(value).forEach(function (part) {
      part.split(/[\/／]/).forEach(function (piece) {
        var token = String(canonicalEnergyValue(piece)).replace(/\s+/g, "").toLowerCase();
        if (!token) { return; }
        if (/增程|插电|插混|油电|混动|汽油|燃油|柴油|48v|轻混|氢|燃料电池|phev|erev|hev|ice/.test(token)) {
          result.other = true;
        } else if (/纯电|bev/.test(token)) {
          result.bev = true;
        }
      });
    });
    return result;
  }

  function isSensorCountColumn(column) {
    return column.endsWith("(个)") && SENSOR_COUNT_FIELDS.indexOf(column.slice(0, -3)) !== -1;
  }

  function sensorCountObservations(value) {
    var parts = splitDisplaySegments(value).map(stripSourceSegmentPrefix).filter(function (part) {
      return !/^(?:[-－—]+|[●○]|支持|不支持|标配|选配|选装|有|无|待查|待公布|未知|暂无|未提供)$/.test(part);
    });
    var counts = parts.map(function (part) {
      var match = /^(\d+)(?:\.0+)?(?:\s*个)?$/.exec(part);
      return match ? Number(match[1]) : NaN;
    });
    return counts.every(Number.isSafeInteger) ? counts : null;
  }

  function numericObservations(column, value) {
    var declared = numericKinds.has(columnType(column));
    if ((declared || measurementPatterns.has(column)) && Array.isArray(value)) {
      return value.every(Number.isFinite) ? value : null;
    }
    if (column===AMPLIFIER) { return amplifierValues(value); }
    if (isSensorCountColumn(column)) { return sensorCountObservations(value); }
    if (column === ENERGY_USE || column === ROAD_TEST_USE) {
      var readings = splitDisplaySegments(value).filter(p => isObservedColumnSegment(stripSourceSegmentPrefix(p)))
        .map(p => consumptionReading(column,column,p));
      return readings.every(Boolean) ? readings.map(r => Number(r.amount)) : null;
    }
    var parts = (declared ? quantityParts(value) : splitDisplaySegments(value)).map(stripSourceSegmentPrefix).filter(function (part) {
      return !/^(?:-|—|暂无报价|未提供|待查|待公布|未知)$/.test(part);
    });
    if (!parts.length) { return []; }
    if (column === DRIVING_ASSIST_TOPS_COLUMN) {
      // Chip model numbers, option markers and unbound text cannot establish a TOPS reading.
      return parts.flatMap(function (part) {
        var pair = PAIRED_DRIVING_ASSIST_TOPS.exec(part);
        if (pair) { return [Number(pair[3])]; }
        var values = part.replace(/^(?:[●○]|选装|选配|标配)\s*/, "").split(/\s*[/／]\s*/);
        if (!values.every(v => /^\d+(?:\.\d+)?\s*(?:TOPS)?$/i.test(v))) { return []; }
        return values.map(v => parseFloat(v));
      });
    }
    if (column === "官方指导价") {
      var prices = parts.map(priceSegment);
      return prices.every(function (price) { return price !== null && Number(price) > 0; }) ? prices.map(Number) : null;
    }
    if (CYCLE_MEASUREMENT_COLUMNS.has(column) || column === "百公里加速(s)") {
      var values = parseMeasurementValues(parts.join("|"), CYCLE_MEASUREMENT_COLUMNS.has(column), cycleMeasurementUnitPattern(column));
      return values && values.map(function (entry) { return Number(entry.number); });
    }
    if (declared) { return declaredMeasurements(column,parts); }
    var unitMatch = /\(([^()]+)\)$/.exec(column);
    var unit = unitMatch ? unitMatch[1].toLowerCase() : "";
    var numbers = parts.map(function (part) {
      if (unit === "kw") {
        // The source lists kW followed by the equivalent metric horsepower.
        part = part.replace(/^(\d+(?:\.\d+)?)\s*(?:kW\s*)?[（(]\s*\d+(?:\.\d+)?\s*Ps\s*[）)]$/i, "$1");
      }
      var match = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*(.*?)$/.exec(part);
      return match && (!match[2] || (unit && match[2].toLowerCase() === unit)) ? Number(match[1]) : NaN;
    });
    return numbers.every(Number.isFinite) ? numbers : null;
  }

  function isNumericColumn(column) {
    var type=columnType(column);
    if (type) { return numericKinds.has(type); }
    if (!column || /(?:ID|链接|名称|日期|时间|编号|编码)$/i.test(column)) { return false; }
    if (!state.numericColumns.has(column)) {
      var defined = (state.config.conditions || []).some(function (condition) {
        return condition.type === "range" && condition.field === column;
      });
      if (defined || measurementPatterns.has(column) || isSensorCountColumn(column) ||
          column === ENERGY_USE || column === ROAD_TEST_USE || column === DRIVING_ASSIST_TOPS_COLUMN) {
        state.numericColumns.set(column, true);
        return true;
      }
      var observed = false;
      var numeric = state.rows.every(function (row) {
        var values = numericObservations(column, row[column]);
        if (values && values.length) { observed = true; }
        return values !== null;
      });
      state.numericColumns.set(column, numeric && observed);
    }
    return state.numericColumns.get(column);
  }

  var ranges = CarsCore.rangeControls({
    rows: function () { return state.rows; },
    read: function (row, column) { return numericObservations(column, row[column]); },
    messages: function (column, side) {
      return {
        placeholder: side === "min" ? "最小" : "最大",
        label: column + (side === "min" ? "下限" : "上限"),
        invalid: "请输入有效数值",
        inverted: function (min) { return "上限不能小于下限 " + min; }
      };
    }
  });
  var numericStepForColumn = ranges.step;
  var rangeBoundText = CarsCore.rangeBoundText;
  var normalizeRangeBounds = CarsCore.normalizeRangeBounds;
  var applyNormalizedRangeInputs = ranges.apply;
  var syncRangeInputAttrs = ranges.sync;

  function hasRangeBounds(filter) {
    return rangeBoundText(filter.min) !== "" || rangeBoundText(filter.max) !== "";
  }

  function withinNumericBounds(values, filter) {
    return CarsCore.withinBounds(values, filter.min, filter.max);
  }

  function columnRange(filter) {
    if (!filter) { return {}; }
    if (filter.operator === "range") { return filter; }
    if (filter.operator === "gte") { return { min: filter.value }; }
    if (filter.operator === "lte") { return { max: filter.value }; }
    return { min: filter.value, max: filter.value };
  }

  function navigationCityValues(condition) {
    return (condition.cityNavigationValues || []).filter(item=>item!=="城市路段" && item!=="城区路段");
  }

  function cityNavigationMarker(row, condition) {
    var values = condition.cityNavigationValues || [];
    var city = typedEquipmentFieldEvidence(row, condition.fields || [], values, true);
    var genericFields = condition.genericFields || [];
    var roadField = "辅助驾驶路段";
    var roadRow = Object.prototype.hasOwnProperty.call(row, roadField) ? row
      : (row.__roadSegmentEvidence !== undefined ? { "辅助驾驶路段": row.__roadSegmentEvidence } : row);
    var road = typedEquipmentFieldEvidence(roadRow, genericFields.filter(function (field) {
      return field === roadField;
    }), values, false, true);
    var navValues = navigationCityValues(condition);
    var navigation = typedEquipmentFieldEvidence(row, genericFields.filter(function (field) {
      return field !== roadField;
    }), navValues, false);
    var verified = row[ROAD_FACTS] && row[ROAD_FACTS].city;
    const reports=row[AUDIT]?.capabilities?.get("city_navigation") || [];
    var status = CarsCore.resolveAvailability([city, road, navigation, ...reports, {
      positive: Boolean(verified), negative: verified === "×", optional: verified === "○"
    }], "city", function (fact) {
      if (fact.negative) { return ["city", "absent"]; }
      return fact.positive ? ["city", fact.optional ? "optional" : "standard"] : null;
    });
    return status === "optional" ? "○" : status === "standard" ? "●" : "";
  }

  var ALL_REPORT_RANGES = new Set([
    "vehicle_length", "vehicle_height", "curb_weight", "turning_radius", "drag_coefficient"
  ]);

  function filterByConditions(rows, conditions) {
    var rules = conditions.filter(function (condition) {
      var id = condition.id;
      if (condition.type === "range") {
        var filter = state.rangeFilters[id];
        return filter && ((filter.min !== "" && filter.min != null) || (filter.max !== "" && filter.max != null));
      }
      if (condition.type === "pagesChoice") {
        return Array.isArray(state.featureFilters[id]) && hasActiveFeatureFilter(id);
      }
      return isFeatureCondition(condition) && hasActiveFeatureFilter(id);
    }).map(condition => [condition.id, condition]);
    if (!rules.length) { return rows; }

    var checks = {
      isCondition: (_, id, condition) => condition.type === "pagesChoice" ||
        (condition.type === "range" && condition.field !== "官方指导价" &&
          (ALL_REPORT_RANGES.has(id) || condition.allowMissing)),
      valuesOf: conditionValues,
      // An empty numeric report may be allowed. A malformed one returns null and must fail.
      allowMissing: (_, id, condition, values) => condition.type === "range" && condition.allowMissing && values !== null,
      matches: matchesConditionValue
    };
    return rows.filter(row => CarsCore.assessConditions(row, rules, checks) !== null);
  }

  function conditionValues(row, id, condition) {
    if (condition.type === "range") { return numericObservations(condition.field, row[condition.field]); }
    var classifier = id === "drive_mode" ? driveClassOf : energyClassOf;
    return splitDisplaySegments(row[condition.field]).flatMap(function (part) {
      return stripSourceSegmentPrefix(part).split(/[/／]/).map(function (value) {
        return classifier(value) || "other";
      });
    });
  }

  function matchesConditionValue(row, id, condition, values) {
    if (condition.type === "pagesChoice") {
      return CarsCore.matchesAllChoices(state.featureFilters[id], values);
    }
    if (condition.type === "range") {
      var filter = state.rangeFilters[id];
      if (values) { return withinNumericBounds(values, filter); }
      var hasMin = filter.min !== "" && filter.min != null;
      var hasMax = filter.max !== "" && filter.max != null;
      if (condition.field === "官方指导价") {
        // A conflicting cheaper observation cannot mask another observation above the budget.
        var prices = splitDisplaySegments(row[condition.field]).map(priceSegment);
        return prices.length > 0 && prices.every(function (value) {
          if (value === null || !(Number(value) > 0)) { return false; }
          return (!hasMin || Number(value) >= Number(filter.min)) && (!hasMax || Number(value) <= Number(filter.max));
        });
      }
      var audit = row[AUDIT] && row[AUDIT].notes.get(condition.field);
      if (flagged(audit) && !CYCLE_MEASUREMENT_COLUMNS.has(condition.field)) {
        var reported = numericObservations(condition.field, row[condition.field]);
        if (reported && reported.length > 1) { return withinNumericBounds(reported, filter); }
      }
      var rowValue = firstNumber(row[condition.field]);
      if (rowValue == null) {
        return false;
      }
      if (hasMin && rowValue < Number(filter.min)) { return false; }
      if (hasMax && rowValue > Number(filter.max)) { return false; }
      return true;
    }

    if (isFeatureCondition(condition)) {
      if (Object.hasOwn(cabinFields,id)) {
        let facts=row[AUDIT]?.cabin;
        if (!facts) { facts=new Map(); cabinInput(facts,row,"来源未细分"); }
        const grade=cabinGrade(id,facts.get(id)||[]);
        return grade==="standard" || grade==="optional";
      }
      if (id==="city_navigation") return Boolean(cityNavigationMarker(row,condition));
      var capability=capabilityVerdict(row,id);
      var witnessed=capability?.facts.some(f=>f.positive && f.proof);
      if (capability && (id!=="bev_heat_pump" || energyClassOf(row["能源类型"])==="bev")) {
        if (capability.negative && centerLayout.isCore(id)) { return false; }
        if (witnessed && !capability.negative && id!=="bluetooth_key" &&
            !strictEquipmentFieldEvidence(row,condition.fields || [],{}).negative) { return true; }
        if (id==="auto_headlight" && capability.positive) { return true; }
        if (capability.sources.has("车企") && centerLayout.isCore(id) && id!=="bluetooth_key" &&
            !strictEquipmentFieldEvidence(row,condition.fields || [],{}).negative) { return true; }
      }
      if (id === "exclude_non_plug") {
        var fuels=conditionValues(row,"energy_type",{field:row["能源类型"] ? "能源类型" : "燃料形式"});
        return fuels.length>0 && fuels.every(fuel=>PLUG_ENERGIES.has(fuel));
      }
      if (id === "exclude_hima") {
        var brand = normBrand(row["品牌"], row["车系"]);
        return !HIMA_SERIES_BRANDS.some(([name, canonical]) => brand === canonical || brand === name) &&
          !/^(?:鸿蒙智行|HIMA|AITO(?:问界)?|LUXEED(?:智界)?|STELATO(?:享界)?|MAEXTRO(?:尊界)?|SAIC尚界)$/i.test(cleanText(brand));
      }
      if (id === "exclude_rear_torsion_beam") {
        return !/扭[力转]梁/.test(cleanText(row["后悬挂形式"]));
      }
      if (condition.id === "rain_sensor_wiper") {
        if (typeof row[RAIN_WIPER_MATCH] === "boolean") { return row[RAIN_WIPER_MATCH]; }
        var wipers = [];
        Object.keys(row).forEach(function (key) {
          var split = VALUE_COLUMN_PATTERN.exec(key);
          var field = split ? split[1] : key;
          if (WIPER_FIELDS.has(field)) {
            collectWiperValue(wipers, field, row[key], split && split[2], row["数据来源"]);
          }
        });
        return hasRainWiper(wipers);
      }
      if (condition.id === "seat_memory") {
        var seatFields = (condition.fields || []).concat(["电动座椅记忆", "电动座椅记忆功能", "座椅记忆功能"]);
        var seats = strictEquipmentFieldEvidence(row, seatFields, {});
        if (seats.negative) { return false; }
        if (seats.positive || seatFields.some(function (name) {
          return /主驾|副驾|驾驶位|乘客位|前排|后排|第二排|第三排/.test(row[name] || "");
        })) { return true; }
        var functions = typedEquipmentFieldEvidence(row,
          ["前排座椅功能", "主驾驶座椅功能", "副驾驶座椅功能", "第二排座椅功能", "第三排座椅功能", "座椅功能"],
          ["记忆", "座椅记忆", "位置记忆", "电动座椅记忆"], false);
        return functions.positive && !functions.negative;
      }
      if (condition.id === "mirror_memory") {
        var memory = typedEquipmentFieldEvidence(row, condition.fields || [], MIRROR_MEMORY_VALUES, true);
        return memory.positive && !memory.negative;
      }
      if (condition.id === "auto_headlight" || condition.id === "rear_wheel_steering" || condition.type === "pagesEquipment") {
        var equipment = strictEquipmentFieldEvidence(row, condition.fields || [], {});
        if (id==="auto_headlight" && !equipment.negative) {
          var automatic=typedEquipmentValueEvidence(row["大灯功能"],["自动开闭","自动大灯","自动头灯"],false);
          if (automatic.negative) return false;
          if (automatic.positive) return true;
        }
        return equipment.positive && !equipment.negative;
      }
      if ((condition.id==="remote_control" || condition.id==="remote_start") && ORIGINAL_REMOTE in row) {
        row=Object.assign({},row,{"远程控制":row[ORIGINAL_REMOTE]});
      }
      if (condition.id === "remote_control") {
        var controlFields = (condition.fields || []).map(strictEquipmentKey);
        var genericControlFields = (condition.genericFields || []).map(strictEquipmentKey);
        return Object.keys(row).some(function (key) {
          var normalized = strictEquipmentKey(key);
          if (controlFields.indexOf(normalized) === -1) { return false; }
          var control = typedEquipmentValueEvidence(row[key], condition.controlValues || [],
            genericControlFields.indexOf(normalized) === -1);
          return control.positive && !control.negative;
        });
      }
      if (condition.id === "remote_start") {
        var startActions = ["远程启动", "车辆启动", "发动机启动"];
        var start = typedEquipmentFieldEvidence(row, condition.fields || [], startActions, true);
        if (start.negative) { return false; }
        if (start.positive) { return true; }
        var appStart = typedEquipmentFieldEvidence(row, condition.genericFields || [], startActions, false);
        return appStart.positive && !appStart.negative;
      }
      if (condition.id === "sentry_mode") {
        var sentry = strictEquipmentFieldEvidence(row, condition.fields || [], {});
        return sentry.positive && !sentry.negative;
      }
      if (condition.id === "tire_pressure_display") {
        var genericFields = condition.genericFields || [];
        var dedicatedFields = (condition.fields || []).filter(function (field) {
          return genericFields.indexOf(field) === -1;
        });
        var dedicated = strictEquipmentFieldEvidence(row, dedicatedFields, { acceptExplicitValue: "胎压显示" });
        var generic = strictEquipmentFieldEvidence(row, genericFields, { requireExplicitValue: "胎压显示" });
        var tire = {
          positive: dedicated.positive || generic.positive,
          negative: dedicated.negative || generic.negative
        };
        return tire.positive && !tire.negative;
      }
      if (condition.keyTechnologies) {
        var supportedKey=condition.keyTechnologies.some(function (names) {
          var dedicatedFields = names.filter(function (name) {
            return condition.fields.indexOf(name) !== -1;
          });
          var dedicated = strictEquipmentFieldEvidence(row, dedicatedFields, {});
          if (dedicated.negative) { return false; }
          return dedicated.positive || condition.fields.some(function (field) {
            var evidence = typedEquipmentValueEvidence(row[field], names, false);
            return evidence.positive && !evidence.negative;
          });
        });
        if (supportedKey) return true;
        return !!(capability?.sources.has("车企") || witnessed) &&
          !strictEquipmentFieldEvidence(row,condition.fields || [],{}).negative;
      }
      if (condition.id === "bev_heat_pump") {
        var energy = strictEnergyPresence(row["能源类型"] || row["燃料形式"]);
        if (!energy.bev && energy.other) { return true; }
        var heatPump = strictEquipmentFieldEvidence(row, condition.fields || [], {});
        return heatPump.positive && !heatPump.negative;
      }
      var fields = condition.fields || [];
      var keywords = condition.keywords || [];
      return Object.keys(row).some(function (key) {
        var val = row[key];
        if (!hasPositiveValue(val)) {
          return false;
        }
        var keyHit = fields.some(function (field) { return key.indexOf(field) !== -1 || field.indexOf(key) !== -1; });
        var valHit = keywords.some(function (keyword) { return String(val).indexOf(keyword) !== -1; });
        return condition.requireKeyword ? valHit : (keyHit || valHit);
      });
    }

    return true;
  }

  function rowMatchesDefaultRowType(row) {
    var config = state.config || {};
    var allowedConfig = config.defaultAllowedLevels || null;
    if (!allowedConfig) {
      return true;
    }
    var allowed = allowedConfig.allowed_levels || [];
    if (allowed.length === 0) {
      // 没有指定允许集合 -> 退化兼容：如果存在 _comment/single-key 层，则取全部 values
      allowed = [];
      Object.keys(allowedConfig).forEach(function (k) {
        if (k === "_comment") {
          return;
        }
        var v = allowedConfig[k];
        if (Array.isArray(v)) {
          allowed = allowed.concat(v);
        } else if (typeof v === "object" && v !== null) {
          Object.keys(v).forEach(function (kk) {
            var vv = v[kk];
            if (Array.isArray(vv)) {
              allowed = allowed.concat(vv);
            }
          });
        }
      });
    }
    if (allowed.length > 0) {
      var level = normalizeText(row["级别"] || "");
      if (!level) {
        return true; // 无级别字段时的兼容：不主动剔除
      }
      var match = allowed.some(function (lvl) { return normalizeText(lvl) === level; });
      if (!match) {
        return false;
      }
    }

    var brandPatterns = config.defaultHiddenBrandPatterns || [];
    if (brandPatterns.length > 0) {
      var brand = normalizeText(row["品牌"] || "");
      if (brandPatterns.some(function (p) { return brand.indexOf(normalizeText(p)) !== -1; })) {
        return false;
      }
    }

    var seriesPatterns = config.defaultHiddenSeriesPatterns || [];
    if (seriesPatterns.length > 0) {
      var series = normalizeText(row["车系"] || "");
      if (seriesPatterns.some(function (p) { return series.indexOf(normalizeText(p)) !== -1; })) {
        return false;
      }
    }
    return true;
  }


  function parseCustomOrder(text) {
    return String(text || "").split(/[\n,，]+/).map(function (item) { return normalizeText(item.trim()); }).filter(Boolean);
  }

  function customOrderToken(value, field) {
    if (field===AUDIO_BRAND) { return normalizeText(canonicalAudioBrand(String(value || ""))); }
    var text = normalizeText(value);
    if (field === "能源类型" || field === "驱动方式") {
      var classifier = field === "驱动方式" ? driveClassOf : energyClassOf;
      return CarsCore.enumSetKey([text], splitDisplaySegments, part => classifier(part) || stripSourceSegmentPrefix(part));
    }
    return text;
  }

  function customOrderIndex(value, orderText, field) {
    var valueText = customOrderToken(value, field);
    var order = parseCustomOrder(orderText);
    if (field===AUDIO_BRAND) {
      var names=audioEntries(field,value).map(entry=>normalizeText(entry.name));
      var rank=order.findIndex(term=>names.includes(customOrderToken(term,field)));
      return rank<0 ? order.length : rank;
    }
    var isClassField = field === "能源类型" || field === "驱动方式";
    for (var i = 0; i < order.length; i += 1) {
      var keyword = isClassField ? customOrderToken(order[i], field) : order[i];
      // Energy and drive classes are exact identities: "hev" is not a substring match for "phev".
      if (isClassField ? valueText === keyword : valueText.indexOf(keyword) !== -1) {
        return i;
      }
    }
    return order.length;
  }

  function sourceCount(row) {
    var value = String(row["数据来源"] || "").trim();
    if (!value) {
      return 0;
    }
    return value.split("+").length;
  }

  function comparePresentValues(a, b, level) {
    var result = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), "zh-Hans");
    return level.dir === "desc" ? -result : result;
  }

  var compareRowPrices = CarsCore.compareByValue((row, level) => validPrice(row, level.field), comparePresentValues);
  var compareCardRows = CarsCore.compareByValue(cardSortValue, comparePresentValues);

  function compareRowsByLevel(a, b, level) {
    var av = a[level.field];
    var bv = b[level.field];
    var order = parseCustomOrder(level.customOrder);
    var result;
    if (level.field === "数据来源") {
      result = sourceCount(a) - sourceCount(b);
      return level.dir === "desc" ? -result : result;
    }
    if (order.length) {
      result = customOrderIndex(av, level.customOrder, level.field) - customOrderIndex(bv, level.customOrder, level.field);
      if (result === 0) {
        result = String(av || "").localeCompare(String(bv || ""), "zh-Hans", { numeric: true });
      }
    } else if (level.field === DEFAULT_SORT_FIELD) {
      return compareRowPrices(a, b, level);
    } else if (numericKinds.has(columnType(level.field)) || level.field===AUDIO_BRAND ||
               level.field==="报价采集日期") {
      return compareCardRows(a,b,level);
    } else {
      var an = level.field === "上市时间" ? listingYearMonth(av) : firstNumber(av);
      var bn = level.field === "上市时间" ? listingYearMonth(bv) : firstNumber(bv);
      result = an !== null && bn !== null ? an - bn : String(av || "").localeCompare(String(bv || ""), "zh-Hans", { numeric: true });
    }
    return level.dir === "desc" ? -result : result;
  }

  function activeSortLevels() {
    var levels = (state.sortLevels || []).filter(function (level) { return level && level.field; });
    if (!levels.length && state.sortField) {
      levels = [{ field: state.sortField, dir: state.sortDir || "asc", customOrder: "" }];
    }
    return levels;
  }

  function sortRows(rows) {
    return CarsCore.sortRows(rows, activeSortLevels(), sourceCount, compareRowsByLevel, "数据来源");
  }

  function isPriceField(field) {
    return /(?:价格|指导价|售价|报价|落地价|裸车价|补贴价)/.test(String(field || ""));
  }

  function validPrice(row, field) {
    if (field === DEFAULT_SORT_FIELD) { return skuPrice(row); }
    var value = firstNumber(row[field]);
    return value !== null && Number.isFinite(value) && value > 0 ? value : null;
  }

  var BRAND_NORM = {
    "小鹏": "小鹏汽车",
    "AITO": "AITO 问界",
    "AITO问界": "AITO 问界",
    "岚图": "岚图汽车",
    "MG": "名爵",
    "iCAR": "iCAR汽车",
    "Lorinser": "Lorinser罗伦士",
    "昊铂": "广汽昊铂",
    "曹操": "曹操汽车",
    "英力士掷弹兵": "英力士",
    "KGM": "双龙",
    "钧天": "钧天汽车"
  };
  var HIMA_SERIES_BRANDS = [
    ["问界", "AITO 问界"],
    ["智界", "智界"],
    ["享界", "享界"],
    ["尊界", "尊界"],
    ["尚界", "尚界"]
  ];
  function normBrand(b, series) {
    var text = String(b || "").trim();
    var mapped = BRAND_NORM[text] || text;
    var s = String(series || "").trim();
    if (mapped === "鸿蒙智行") {
      for (var i = 0; i < HIMA_SERIES_BRANDS.length; i += 1) {
        if (s.indexOf(HIMA_SERIES_BRANDS[i][0]) === 0) { return HIMA_SERIES_BRANDS[i][1]; }
      }
    }
    if (mapped === "道朗格" && /太浩/.test(s)) { return "雪佛兰"; }
    if (mapped === "捷途" && /^捷途旅行者C-DM$/i.test(s.replace(/\s+/g, ""))) { return "捷途山海"; }
    return mapped;
  }
  function reviewedSeriesName(brand, series, energy) {
    var matches = reviewedRules("seriesLabels").filter(entry => Array.isArray(entry) &&
      entry[0] === brand && entry[1] === series && entry[2] === energy);
    return matches.length === 1 ? matches[0][3] : "";
  }

  function seriesIdentity(row) {
    // 只按已核实的品牌、车系和能源类型调整分组名。原始车系和车型 ID 用于来源追溯。
    var seriesRaw = String(row["车系"] || "").trim();
    var brand = normBrand(row["品牌"], seriesRaw);
    var seriesKey = seriesRaw.replace(/\s+/g, "");
    var displayName = reviewedSeriesName(brand, seriesKey, skuEnergy(row)) || seriesRaw;
    seriesKey = displayName.replace(/\s+/g, "");
    var model = String(row["车型名称"] || "").trim();
    var year = String(row["年款"] || "").trim();
    if (seriesKey) {
      return { key: "series|" + brand + "|" + seriesKey, name: displayName || seriesKey };
    }
    return {
      key: "model|" + brand + "|" + model + "|" + year,
      name: model || "未命名车系"
    };
  }

  function groupRowsBySeries(rows) {
    var levels = activeSortLevels();
    var priceLevel = levels.length && isPriceField(levels[0].field) ? levels[0] : null;

    function breakTies(a, b) {
      for (var i = 1; i < levels.length; i += 1) {
        var result = compareRowsByLevel(a.representative, b.representative, levels[i]);
        if (result !== 0) {
          return result;
        }
      }
      var nameResult = a.name.localeCompare(b.name, "zh-Hans", { numeric: true });
      return nameResult || a.key.localeCompare(b.key, "zh-Hans", { numeric: true }) || a.order - b.order;
    }

    var groups = CarsCore.groupRows(rows, seriesIdentity, priceLevel ? {
      valuesOf: row => [validPrice(row, priceLevel.field)],
      compare: (a, b) => comparePresentValues(a, b, priceLevel),
      breakTies
    } : {});
    return groups.map(({ key, name, rows, representative, rank, order }) => ({
      key, name, rows, representative, price: rank, order
    }));
  }

  function currentSeriesViewSignature() {
    return JSON.stringify({
      search: state.search,
      brand: state.brand,
      series: state.series,
      columnFilters: state.columnFilters,
      rangeFilters: state.rangeFilters,
      featureFilters: state.featureFilters,
      sortField: state.sortField,
      sortDir: state.sortDir,
      sortLevels: state.sortLevels,
      usePresetLimits: state.usePresetLimits !== false,
      saleScope: state.saleScope
    });
  }

  function syncSeriesViewState() {
    var signature = currentSeriesViewSignature();
    if (signature !== state.seriesViewSignature) {
      state.expandedSeries.clear();
      state.cardLimit = 24;
      state.seriesViewSignature = signature;
    }
  }

  var enumCache = new Map();
  var enumPopup = null;
  var knownEnums = new Set(["供油方式", "进气形式", "缸体材料", "环保标准", "发动机布局", "电机类型", "电池类型"]);

  // Some core switches refer to a list, not a yes/no column. Keep these
  // available for more precise selection in the field picker as well.
  var listEnums = new Set([
    "巡航系统", "导航辅助驾驶", "膝部气囊", "主动安全预警系统", "方向盘功能", "特色掉头技术", "大灯功能", "厂商",
    "蓝牙/数字钥匙", "遥控钥匙类型", "钥匙类型", "智能钥匙", "手机App远程控制", "远程控制",
    "家用充电桩", "前排安全气囊", "侧安全气囊", "侧安全气帘", "座椅电动调节", "前/后扶手", "驻车雷达", "电动车窗",
    "驾驶模式切换", "驾驶模式选择", "语音识别控制系统", "前排座椅功能", "第二排座椅功能",
    "第三排座椅功能", "座椅记忆", "外后视镜功能", "驾驶辅助影像", "手机互联", "多媒体充电接口"
  ]);

  // Separators are field-dependent: "+" denotes equipment in LED+激光 but
  // is intrinsic to a seat layout (2+3) or a product name (LSS+).
  var plusLists = new Set([
    "数据来源", "核验来源", "能源类型", "进气形式", "车门开启方式", "座椅皮质风格",
    "座椅材质", "方向盘材质", "远光灯", "近光灯", "多层隔音玻璃", "前方感知摄像头",
    "前悬挂形式", "后悬挂形式", "备胎", "前桥限滑方式", "后桥限滑方式", "可变悬架功能",
    "电池特有技术", "后排液晶屏幕尺寸"
  ]);
  var slashLists = new Set([
    "地图品牌", "座椅材质", "方向盘材质", "加热/制冷杯架", "环保标准", "座位数(个)",
    "前桥限滑方式", "后桥限滑方式", "电芯品牌", "电池特有技术", "发动机特有技术",
    "电动机品牌", "前电动机品牌", "后电动机品牌", "前电机型号", "后电机型号", "电动机型号",
    "辅助驾驶芯片", "车载智能芯片", "多媒体充电接口", "USB/Type-C接口", "4G/5G网络"
  ]);
  var searchableLists = new Set([
    "电芯品牌", "电池特有技术", "发动机特有技术", "电动机品牌", "前电动机品牌", "后电动机品牌",
    "前电机型号", "后电机型号", "电动机型号", "辅助驾驶芯片", "车载智能芯片", "辅助驾驶系统", "车载智能系统",
    "音响品牌", "厂商", "USB/Type-C最大充电功率", "中控屏幕分辨率", "后排液晶屏幕尺寸", "后排屏幕分辨率", "音响布局"
  ]);

  function isEnumList(column) {
    return columnType(column)==="multiEnum" || listEnums.has(column) || plusLists.has(column) || slashLists.has(column) ||
      searchableLists.has(column) || /摄像头像素$/.test(column);
  }

  function enumBoundary(column, text, start, i) {
    var ch = text[i];
    if (ch === ",") { return /摄像头像素$/.test(column); }
    if (ch === "&") { return /^(?:地图品牌|发动机特有技术|车载智能芯片|辅助驾驶芯片)$/.test(column); }
    if (ch !== "/" && ch !== "+") { return false; }
    if (ch === "+" && /^(?:前电机型号|后电机型号|电动机型号|辅助驾驶芯片|车载智能芯片|辅助驾驶系统)$/.test(column)) {
      return i > start && !!text.slice(i + 1).trim() && !/^\s*[+\/]/.test(text.slice(i + 1));
    }
    if (ch === "+" && (plusLists.has(column) || /座椅功能|电池类型|电机布局|可变悬挂调节/.test(column))) {
      return true;
    }
    var left = text.slice(start, i).trim();
    if (/钥匙/.test(column) && left.endsWith("钥匙")) { return true; }
    // Position-specific equipment and readings, including 主●/副○ and 前6个/后6个.
    if (/^(?:前|后|侧|主|副|左|右)(?:排|驾驶位?)?(?:[●○×—-]|\d+(?:\.\d+)?(?:个|W))$/i.test(left.replace(/^(?:[●○]|选配|选装|标配)\s*/, "")) &&
        /^\s*[前后侧主副左右]/.test(text.slice(i + 1))) { return true; }
    if (ch !== "/") { return false; }
    if (column === "导航辅助驾驶") { return true; }
    if (slashLists.has(column)) { return true; }
    return /座椅功能|识别控制系统|驾驶辅助影像|手机互联/.test(column) && !/^(?:USB|NFC|智能手表|手表)$/i.test(left);
  }

  function phoneLinkLabel(text) {
    var raw=text.normalize("NFKC").replace(/^支持\s*/,"").replace(/\(暂无价格\)$/,"").trim();
    var key=raw.replace(/\s/g,"").toLowerCase();
    return PHONE_LINKS.get(key) || raw;
  }
  var PHONE_LINKS=new Map([["carplay","CarPlay"],["applecarplay","CarPlay"],["carlife","CarLife"],
      ["carlink","Carlink"],["hicar","HUAWEI HiCar"],["华为hicar","HUAWEI HiCar"],
      ["huaweihicar","HUAWEI HiCar"],["flymelink","Flyme Link"],["androidauto","Android Auto"],
      ["原厂互联映射","原厂互联/映射"]]);

  function splitEnumList(column, term) {
    if (column==="手机互联映射") {
      term=term.replace(/原厂互联\s*[／/]\s*映射/g,"原厂互联映射");
    }
    var text = term.replace(/／/g, "/").replace(/＋/g, "+").replace(/&nbsp;/gi, " ")
      .replace(/(?:NFC\s*\/\s*RFID|手表\s*\/\s*手环|车况查询\s*\/\s*诊断|车辆定位\s*\/\s*寻车|预约保养\s*\/\s*维修|标准\s*\/\s*舒适|自定义\s*\/\s*个性化)/gi,
        function (name) { return name.replace(/\s/g, ""); });
    if (column === "电机类型") {
      text = text.replace(/\s+/g, "").replace(/(同步|异步|待查)\/?(?=后|永磁|交流|感应|励磁)/g, "$1、");
    }
    if (column === "进气形式") { text = text.replace(/机械\+涡轮双?增压/g, "机械增压+涡轮增压"); }
    if (column === "座椅材质") { text = text.replace(/皮织混搭/g, "皮/织物"); }
    return CarsCore.splitEnumList(text, (ch, text, start, i) => enumBoundary(column, text, start, i));
  }

  // These are Chinese catalogue terms, not a general substring ordering.
  // An explicit option cannot replace an included feature (or vice versa).
  var POSITION_FIELDS = new Set(["车窗一键升降","无钥匙进入范围","安全带未系提醒"]);
  var MORE_SPECIFIC = {
    "巡航系统":{"全速自适应巡航":["自适应巡航"]},
    "电动车窗":{"第二排":["后排"]}, "侧安全气囊":{"第二排":["后排"]}, "侧安全气帘":{"第二排":["后排"]},
    "驾驶辅助影像":{"540°全景影像":["360°全景影像"]},
    "进气形式":{"双涡轮增压":["涡轮增压"]},
    "供油方式":{"柴油直喷":["直喷"]},
    "缸体材料":{"铝合金":["铝"],"铸铁":["铁"]},
    "环保标准":{"国VI b":["国VI"],"国VI a":["国VI"]},
    "电池特有技术":{"第二代刀片电池":["刀片电池"]},
    "电池类型":{"三元锂电池":["三元锂"],"磷酸铁锂电池":["磷酸铁锂"]},
    "制动器":{"陶瓷通风盘式":["通风盘式","盘式"],"碳陶通风盘式":["通风盘式","盘式"],
      "碳纤通风盘式":["通风盘式","盘式"],"通风盘式":["盘式"],"实心盘式":["盘式"]},
    "位置":{"全车":["前排","主驾驶位","第二排","后排","前两排"],"前排":["主驾驶位"],"前两排":["前排","主驾驶位","第二排"]}
  };
  var ENUM_SPELLINGS = {
    "多媒体充电接口":{"SD":"SD卡槽"},
    "驾驶模式选择":{"ECO":"经济","ECO/经济":"经济","标准舒适":"标准/舒适","自定义/个性化":"个性化"},
    "驾驶辅助影像":{"360度全景影像":"360°全景影像","540度全景影像":"540°全景影像"},
    "换挡形式":{"按键式换挡":"按键式"},
    "位置":{"主驾":"主驾驶位","驾驶位":"主驾驶位","第一排":"前排"}
  };

  function twoRowWindows(row) {
    if (!row || isObservedColumnSegment(row["第三排座椅"])) { return false; }
    var layout = String(row["座椅布局"] || "");
    if (/\d\s*[+-]\s*\d\s*[+-]\s*\d/.test(layout)) { return false; }
    return /^[45]$/.test(String(row["座位数(个)"])) || /^\d[+-]\d$/.test(layout);
  }

  function enumGroup(column) {
    if (POSITION_FIELDS.has(column)) { return "位置"; }
    return /^(前|后)制动器类型$/.test(column) ? "制动器" : column;
  }

  function enumSpelling(column, name) {
    if (SCOPED_SPECS.has(column)) { return specName(column,name); }
    if (column===AUDIO_BRAND) { return audioChoice(name); }
    if (column==="导航辅助驾驶") { return roadName(name); }
    if (SEAT_POSITIONS.has(column) || ROW_POSITIONS.has(column)) { return positionLabel(column,name); }
    if (column==="主动安全预警系统" && Object.prototype.hasOwnProperty.call(FEATURE_LISTS[column],name)) {
      return FEATURE_LISTS[column][name];
    }
    var dict = ENUM_SPELLINGS[enumGroup(column)];
    if (dict && Object.prototype.hasOwnProperty.call(dict,name)) { return dict[name]; }
    if (column === "手机无线充电功率" && /^\d+(?:\.\d+)?$/.test(name)) { return name+"W"; }
    if (/^(?:中控下屏幕尺寸|后排液晶屏幕尺寸)$/.test(column)) {
      return name.replace(/^(\d+(?:\.\d+)?)(?:吋|英寸)?$/, "$1英寸");
    }
    return name;
  }

  function enumDisplay(column, text, row) {
    var key=enumGroup(column), rules=MORE_SPECIFIC[key];
    if ((!rules && !ENUM_SPELLINGS[key] && !/^(手机无线充电功率|中控下屏幕尺寸|后排液晶屏幕尺寸)$/.test(column)) ||
        /(?:汽车之家|懂车帝|易车)\s*[:：]|×/.test(text)) { return text; }
    var lines = text.split(/\s*(?:[|\n]| +[／/] +)\s*/).map(function (line) {
      var match = /^([●○]?)\s*(.*)$/.exec(line);
      var name = enumSpelling(column,match[2]);
      if (ROW_POSITIONS.has(column) && name==="第二排" && twoRowWindows(row)) { name="后排"; }
      return {mark:match[1],name:name};
    });
    var keep = lines.filter(function (line) {
      return !lines.some(function (other) {
        if (line.mark !== other.mark && !(line.mark === "" && other.mark === "●")) { return false; }
        if (line.name === other.name) { return line.mark === "" && other.mark === "●"; }
        var covered = rules && rules[other.name];
        return Array.isArray(covered) && covered.includes(line.name);
      });
    });
    return Array.from(new Set(keep.map(x=>(x.mark ? x.mark+" " : "")+x.name))).map(s=>s.trim()).join("\n");
  }

  function enumFacets(column, body) {
    body = enumSpelling(column,body);
    if (column === "座椅材质") { body = body.replace(/混搭$/, ""); }
    if (column === "可变悬架功能") { body = body.replace(/^(?:悬架)?(软硬|高低)(?:调节)?$/, "$1调节"); }
    if (column === "手机互联映射") { body = phoneLinkLabel(body); }
    if (column === "备胎") { body = body.replace(/^(非?全尺寸)轮胎$/, "$1"); }
    if (column === "USB/Type-C接口数量" && /^USB\/Type-C$/i.test(body)) { return []; }
    if (column === "方向盘调节") {
      var adjustment = /^(手动|电动)?(上下|前后)(?:\+(前后|上下))?(?:调节)?$/.exec(body);
      if (adjustment) { return adjustment.slice(1).filter(Boolean).map(function (v) { return v + "调节"; }); }
    }
    if (column === "空间模式" && body === "会客/对坐模式") { return ["会客模式", "对坐模式"]; }
    if (column === "电芯品牌") {
      var makers = /^([^（(]+)[（(]([^()（）]*[/、][^()（）]*)[）)]$/.exec(body);
      if (makers) {
        return makers[2].split(/[/、]/).map(function (part) {
          return makers[1] === part.trim() ? makers[1] : makers[1] + "(" + part.trim() + ")";
        });
      }
    }
    if (column === "车身结构" || column === "车体结构") {
      var seats = /^(\d+门)(\d+)\/(\d+)(座.+)$/.exec(body);
      if (seats) { return [seats[1]+seats[2]+seats[4], seats[1]+seats[3]+seats[4]]; }
    }
    if (column === "车内化妆镜") {
      body = body.replace(/^第二排/, "后排");
      var mirror = /^(主|副|后排)(?:驾驶位?|驾位?|驾化妆镜|化妆镜)?(?:\+(照明灯|有照明|无照明))?$/.exec(body);
      if (mirror) {
        var position = mirror[1] === "后排" ? "后排" : mirror[1] + "驾驶位";
        return mirror[2] ? [position, position + (mirror[2] === "无照明" ? "无照明" : "有照明")] : [position];
      }
    }
    if (column === "家用充电桩") {
      var charger = /^(\d+个)\s*充电桩功率([\d.]+)kw$/i.exec(body);
      if (charger) { return [charger[1], canonicalDecimal(charger[2]) + "kW"]; }
    }
    if (column === "驻车雷达") { body = body.replace(/^([前后])排$/, "$1"); }
    if (/摄像头像素$/.test(column)) { body = body.replace(/^(\d+万)\s*[*x×]\s*(\d+)个?$/i, "$1×$2个"); }
    if (/^(?:前排安全气囊|侧安全气囊|侧安全气帘|电动车窗|座椅电动调节|前\/后扶手)$/.test(column)) {
      body = body.replace(/^([主副])$/, "$1驾驶位").replace(/^([前后])$/, "$1排");
    }
    return [body];
  }

  // The highway and urban statuses are two independent claims about a trim.
  // Only explicit subitem evidence can turn either into an included option.
  var ROAD_FACTS = Symbol("roadFacts");
  var ROAD_LABELS = ["城市路段","高速路段"];
  function roadName(term) {
    if (/^(?:城区路段|城市路段|城市领航|城区领航|城市NOA|城区NOA)$/.test(term)) { return "城市路段"; }
    if (/^(?:高速路段|高快领航|高速领航|高速NOA)$/.test(term)) { return "高速路段"; }
    return term;
  }

  function navigationEvidence(rows) {
    var snapshots = new Map();
    const rule=(state.config.conditions || []).find(c=>c.id==="city_navigation");
    const watched=new Set([...(rule?.fields||[]),...(rule?.genericFields||[])]);
    reviewedRules("roadSections").forEach(function (group) {
      if (!group || !Array.isArray(group.trims) || !/^[a-f0-9]{64}$/.test(group.sha256) ||
          !/^\d{4}-\d\d-\d\d$/.test(group.snapshotDate)) { return; }
      group.trims.forEach(function (item) {
        if (!Array.isArray(item) || item.length!==5 || !/^\d+$/.test(item[0])) { return; }
        snapshots.set(item[0],snapshots.has(item[0]) ? null : {group,item});
      });
    });
    var unique = CarsCore.uniqueIndex(rows.flatMap(function (row) {
      return (row[SKU_SOURCE_LINKS] || []).filter(s=>s.source==="汽车之家" && snapshots.get(s.id))
        .map(s=>({row,id:s.id,url:s.url}));
    }),entry=>entry.id);
    var archive = new Map();
    unique.forEach(function (entry,id) {
      if (!entry) { return; }
      var {item,group}=snapshots.get(id), r=entry.row;
      var year=/^(20\d\d)款/.exec(item[1]);
      // A documented MSRP revision needs the reviewed historical archive
      // with the exact old price, series ID and full trim name. Keep both prices.
      var proof=group.confirmedVersions?.[id];
      var revised=proof && /^[a-f0-9]{64}$/.test(proof.archiveSha256) && proof.archiveSha256!==group.sha256 &&
        group.seriesId===String(r["车系ID"]) && String(r["车款ID_汽车之家"])===id &&
        proof.fullName===group.series+" "+item[1] && proof.fullName===r["车型名称"] &&
        proof.archivedPrice===r["官方指导价"] && priceSegment(proof.archivedPrice);
      if (group.series!==r["车系"] || !year || modelYear(r)!==year[1] || !priceSegment(item[2]) ||
          (!revised && priceSegment(item[2])!==priceSegment(r["官方指导价"])) ||
          flagged(r[AUDIT].notes.get("官方指导价"))) { return; }
      archive.set(r,{item,group,url:entry.url});
    });
    rows.forEach(function (row) {
      // datedInputs already ties each market observation to one source.
      // A composite row may contain other providers for the same column.
      for (const e of row[MARKET]||[]) {
        if (!watched.has(e.field) || typeof e.value!=="string" || /[:：<>\x00-\x1f]/.test(e.value)) continue;
        captureCapability(row[AUDIT].capabilities,e.field,e.value,e.source,{day:e.date,url:e.url});
      }
      var field="导航辅助驾驶", original=markedEquipment(field,row[field],row);
      if (!original && !archive.has(row) && !row["高速辅助驾驶"] && !row["NOA城市领航"]) { return; }
      var claims=new Map(), extras=[];
      function add(label,mark,source) {
        if (!claims.has(label)) { claims.set(label,new Map()); }
        if (mark) { claims.get(label).set(mark,source); }
      }
      function marker(text) {
        if (/^(?:○|◯|选装|选配)|[（(]选[装配][）)]$/.test(text)) { return "○"; }
        if (/^(?:●|标配|标准配置)|[（(]标配[）)]$/.test(text)) { return "●"; }
        if (/^(?:不支持|未配备|无|否|×)/.test(text)) { return "×"; }
        return "";
      }
      splitDisplaySegments(original).forEach(function (segment) {
        var prefix=/^(汽车之家|懂车帝|易车)[:：]/.exec(segment);
        stripSourceSegmentPrefix(segment).split(/\s*[\/／、]\s*/).forEach(function (part) {
          var label=roadName(part.replace(/^(?:●|○|◯|标配|选装|选配|不支持|未配备|×)\s*/,"")
            .replace(/[（(](?:标配|选配|选装)[）)]$/,"").trim());
          if (ROAD_LABELS.includes(label)) { add(label,marker(part),prefix ? prefix[1] : "路段"); }
          else if (isObservedColumnSegment(part)) { extras.push(part); }
        });
      });
      ["NOA城市领航","高速辅助驾驶"].forEach(function (name,i) {
        splitDisplaySegments(row[name]).forEach(function (part) {
          var status=marker(stripSourceSegmentPrefix(part));
          if (status && (status!=="×" || claims.has(ROAD_LABELS[i]))) { add(ROAD_LABELS[i],status,name); }
        });
      });
      // Only fill unmarked scopes. A second, conflicting independent
      // supplement is a dispute, not a reason to pick the better feature.
      var missing=new Set(ROAD_LABELS.filter(name=>claims.has(name) && !claims.get(name).size));
      var prior=archive.get(row), supplemented=false;
      if (prior && !(row[MARKET]||[]).some(e=>e.source==="汽车之家" && e.date>prior.group.snapshotDate &&
          [field,"辅助驾驶路段","NOA城市领航","高速辅助驾驶"].includes(e.field))) {
        ROAD_LABELS.forEach(function (name,i) {
          var status=prior.item[3+i];
          if (missing.has(name) && ["●","○"].includes(status)) {
            add(name,status,"汽车之家"); supplemented=true;
            if (rule && name==="城市路段") captureCapability(row[AUDIT].capabilities,"辅助驾驶路段",status+name,
              "汽车之家",{day:prior.group.snapshotDate,url:prior.url});
          }
        });
      }
      var matchedTable=row[VERIFIED_ROADS], tableUsed=false;
      if (matchedTable) {
        ROAD_LABELS.forEach(function (name) {
          var status=matchedTable.marks[name];
          if (missing.has(name) && ["●","○","×"].includes(status)) {
            add(name,status,"配置表"); tableUsed=true;
            if (rule && name==="城市路段") captureCapability(row[AUDIT].capabilities,"辅助驾驶路段",status+name,
              "车企",{url:matchedTable.url});
          }
        });
      }
      var lines=[], terms=[], conflict=false;
      ROAD_LABELS.forEach(function (name) {
        var reports=claims.get(name);
        if (!reports) { return; }
        if (!reports.size) { lines.push("？ "+name); terms.push(name); return; }
        if (reports.size>1) { conflict=true; }
        reports.forEach(function (source,mark) {
          lines.push(mark+" "+name+(reports.size>1 ? "（"+source+"）" : ""));
          if (mark!=="×") { terms.push(name+(mark==="○" ? "（选配）" : "")); }
        });
      });
      if (!lines.length) { return; }
      var urban=claims.get("城市路段");
      row[ROAD_FACTS]={lines:lines.concat(extras),terms:terms.concat(extras),conflict:conflict,
        city:urban && urban.size===1 ? urban.keys().next().value : "",
        source:[supplemented && prior.url,tableUsed && matchedTable.url].filter(Boolean).join("\n")};
      if (!original || isMissingColumnObservation(original)) { row[field]=lines.join("|"); }
    });
  }

  function enumTerms(column, value, row) {
    if (SCOPED_SPECS.has(column)) {
      var projected=row?.[AUDIT]?.notes.get(column);
      if (projected?.terms) { return projected.terms; }
    }
    if (column===ENTRY || column===ENTRY_SCOPE) {
      var entry=row?.[AUDIT]?.notes.get(column);
      if (entry?.terms) { return entry.terms; }
    }
    if (column===AUDIO_BRAND) {
      var named=row?.[AUDIT]?.notes.get(column)?.audio || audioProjection(column,value,row);
      return Array.from(new Set(named.entries.map(e=>e.name+(e.mark==="○" ? "（选配）" : ""))));
    }
    if (column==="导航辅助驾驶" && row && row[ROAD_FACTS]) { return row[ROAD_FACTS].terms; }
    value = markedEquipment(column, value, row);
    return CarsCore.enumMembers(columnObservedTerms(value), report => splitEnumList(column, report), function normalize(part, report) {
      var groupOptional = /^(?:○|选配|选装)/.test(report);
      var body = stripSourceSegmentPrefix(part);
      if (/^×/.test(body)) { return []; }
      if (column === "电机类型" && /^[前后](?:待查|未知|未提供|-)$/.test(body)) { return []; }
      var marker = /^(前|后|侧|主|副|左|右)(排|驾驶位?)?([●○×—-])$/.exec(body);
      if (marker && /[×—-]/.test(marker[3])) { return []; }
      var optional = marker ? marker[3] === "○" : /^(?:○|选配|选装)/.test(body) ||
        /[（(]选[装配][）)]$/.test(body) || (groupOptional && !/^(?:●|标配)/.test(body));
      body = marker ? body.slice(0,-1) : body.replace(/^(?:(?:[●○]|选配|选装|标配)\s*[:：]?\s*)+/, "")
        .replace(/[（(](?:选装|选配|标配)[）)]$/, "").trim();
      return enumFacets(column, body).filter(function (facet) {
        return isObservedColumnSegment(facet) && !/^(?:[●○]|标配|选装|选配|有|是|支持|不详|待定|暂无价格|[\d.]+元)$/.test(facet);
      }).map(function (facet) {
        return facet + (optional ? "（选配）" : "");
      });
    });
  }

  // Facets share the model filter in table headers, the sidebar and history.
  // Values are grouped by their field, so a series name never matches a trim
  // merely containing the same word (e.g. G6 vs G6 Plus).
  function modelFacetGroups(values) {
    var groups = new Map();
    (values || []).forEach(function (term) {
      var field = MODEL_FACETS.find(name => typeof term === "string" && term.startsWith(name + "："));
      if (!field) { return; }
      if (!groups.has(field)) { groups.set(field,new Set()); }
      groups.get(field).add(term.slice(field.length+1));
    });
    return groups;
  }

  function modelFacetText(row, name) {
    var text = String(row[name] || "").trim();
    return name === "年款" ? text.replace(/款$/, "") : text;
  }

  function modelFacetOptions() {
    if (!enumCache.has("车型名称")) {
      var options = [];
      MODEL_FACETS.forEach(function (field) {
        var values = new Set();
        state.rows.forEach(function (row) {
          var text = modelFacetText(row,field);
          if (isObservedColumnSegment(text) && !isMissingColumnObservation(text)) { values.add(text); }
        });
        Array.from(values).sort((a,b) => field === "年款" ? b.localeCompare(a) :
          a.localeCompare(b,"zh-Hans",{numeric:true})).forEach(v => options.push(field + "：" + v));
      });
      enumCache.set("车型名称",options);
    }
    return enumCache.get("车型名称");
  }

  function enumChoices(column) {
    if (column === "车型名称") { return modelFacetOptions(); }
    if (!column || isNumericColumn(column) || /(?:ID|名称|时间|日期|编号|链接|价格|质保|保修|描述|说明|备注|年款|网址|选装包)/i.test(column)) { return []; }
    if (enumCache.has(column)) { return enumCache.get(column); }
    var type=columnType(column);
    if (type==="text" || type==="date") { return []; }
    var known = type==="enum" || knownEnums.has(column) || isEnumList(column);
    // One menu choice includes both standard and optional equipment.
    var counts=CarsCore.choiceCounts(state.rows,
      row=>enumTerms(column,row[column],row).map(term=>term.replace(/（选配）$/, "")),{
        accept:term=>term.length<=48 && !/^[●○]|^https?:|[\r\n{}]/i.test(term),
        limit:searchableLists.has(column) ? 600 : known ? 120 : 48
      });
    if (column===HIDDEN_HANDLE && (counts.has(HANDLE_POWER) || counts.has(HANDLE_MANUAL)) && !counts.has(HANDLE_GENERIC)) {
      counts.set(HANDLE_GENERIC,0);
    }
    if (column === "巡航系统" && !counts.has("自适应巡航") &&
        (counts.has("全速自适应巡航") || counts.has("全速自适应巡航（选配）"))) {
      counts.set("自适应巡航",0);
    }
    var choices = Array.from(counts.keys()).sort(function (a, b) {
      return counts.get(b) - counts.get(a) || a.localeCompare(b, "zh-Hans", {numeric:true});
    });
    if (!known && (choices.length < 2 || choices.every(function (term) { return /^[\d.]+/.test(term); }))) {
      choices = [];
    }
    enumCache.set(column, choices);
    return choices;
  }

  function closeEnumPopup() {
    if (!enumPopup) { return; }
    enumPopup.input.setAttribute("aria-expanded", "false");
    enumPopup.panel.remove();
    enumPopup = null;
  }

  function positionEnumPopup() {
    if (!enumPopup) { return; }
    CarsCore.placePopup(window,enumPopup.panel,enumPopup.input,closeEnumPopup);
  }

  function bindEnumInput(input, getColumn, commit) {
    function open() {
      var column = getColumn();
      if (enumPopup && enumPopup.input === input && enumPopup.column === column) { return; }
      closeEnumPopup();
      var choices = enumChoices(column);
      if (!choices.length) { return; }
      var current = state.columnFilters[column];
      var selected = new Set(current && current.operator === "oneOf" && Array.isArray(current.values)
        ? current.values.map(v=>column===AUDIO_BRAND ? audioChoice(v) : v).filter(v=>choices.includes(v)) : []);
      var model = column === "车型名称";
      var panel = document.createElement("div");
      panel.className = "enum-popup";
      panel.setAttribute("role", "group");
      panel.setAttribute("aria-label", column + " 多选");
      var caption = document.createElement("strong");
      caption.textContent = model ? "同组任选，跨组同时满足" : column + " · 任一匹配";
      panel.appendChild(caption);
      var active = MODEL_FACETS[0], tabs = [], search;
      if (model) {
        panel.className += " model-facets";
        var bar = document.createElement("div");
        bar.className = "model-facet-tabs";
        MODEL_FACETS.forEach(function (name) {
          var button = document.createElement("button");
          button.type = "button";
          button.addEventListener("click",function () {
            active = name;
            search.value = "";
            draw("");
          });
          tabs.push(button);
          bar.appendChild(button);
        });
        panel.appendChild(bar);
        search = document.createElement("input");
        search.type = "search";
        search.setAttribute("aria-label","搜索车型筛选候选");
        search.addEventListener("input",function () { draw(normalizeText(search.value)); });
        panel.appendChild(search);
      }
      var list = document.createElement("div");
      list.className = "enum-list";
      panel.appendChild(list);
      var actions = document.createElement("div");
      actions.className = "enum-actions";
      var clear = document.createElement("button");
      clear.type = "button";
      clear.textContent = "清空";
      var apply = document.createElement("button");
      apply.type = "button";
      function update() {
        apply.textContent = "应用 (" + selected.size + ")";
        if (!model) { return; }
        var groups = modelFacetGroups(Array.from(selected));
        tabs.forEach(function (button,i) {
          var name = MODEL_FACETS[i], options = groups.get(name);
          button.textContent = name + (options ? " " + options.size : "");
          button.setAttribute("aria-pressed",String(active === name));
        });
      }
      function draw(query) {
        list.textContent = "";
        var series = null;
        if (model) {
          search.placeholder = "搜索" + active;
          list.scrollTop = 0;
          var brands = modelFacetGroups(Array.from(selected)).get("品牌");
          if (active === "车系" && brands) {
            series = new Set(state.rows.filter(r => brands.has(modelFacetText(r,"品牌"))).map(r => modelFacetText(r,"车系")));
          }
        }
        choices.forEach(function (term) {
          if (model && !term.startsWith(active + "：")) { return; }
          var display = model ? term.slice(active.length+1) : term;
          if (series && !series.has(display) && !selected.has(term)) { return; }
          if (!selected.has(term) && !(column===AUDIO_BRAND ? audioSearch(term) : normalizeText(term)).includes(query)) { return; }
          var label = document.createElement("label");
          var box = document.createElement("input");
          box.type = "checkbox";
          box.value = term;
          box.checked = selected.has(term);
          box.addEventListener("change", function () {
            if (box.checked) { selected.add(term); } else { selected.delete(term); }
            update();
          });
          label.appendChild(box);
          label.appendChild(document.createTextNode(display));
          list.appendChild(label);
        });
        if (!list.children.length) { list.textContent = "无匹配选项，可直接输入"; }
        update();
      }
      clear.addEventListener("click", function () {
        selected.clear();
        if (search) { search.value = ""; }
        draw("");
      });
      apply.addEventListener("click", function () {
        if (column !== getColumn()) { closeEnumPopup(); return; }
        closeEnumPopup();
        if (selected.size) { state.columnFilters[column] = {operator:"oneOf", values:Array.from(selected)}; }
        else { delete state.columnFilters[column]; }
        commit(column);
      });
      actions.appendChild(clear);
      actions.appendChild(apply);
      panel.appendChild(actions);
      draw("");
      document.body.appendChild(panel);
      enumPopup = {input:input, panel:panel, column:column, draw:draw};
      input.setAttribute("aria-expanded", "true");
      positionEnumPopup();
      if (selected.size && input.select) { input.select(); }
    }
    input.addEventListener("focus", open);
    input.addEventListener("click", open);
    input.addEventListener("input", function () {
      if (enumPopup && enumPopup.input === input) { enumPopup.draw(normalizeText(input.value)); }
    });
    input.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.isComposing) { closeEnumPopup(); }
      if (event.key === "ArrowDown") {
        open();
        if (enumPopup) {
          event.preventDefault();
          enumPopup.panel.querySelector("input,button").focus();
        }
      }
    });
  }

  function isActiveColumnFilter(filter) {
    if (!filter) { return false; }
    if (filter.operator === "oneOf") { return Array.isArray(filter.values) && filter.values.length > 0; }
    if (filter.operator === "present") { return true; }
    return filter.operator === "range" ? hasRangeBounds(filter) : filter.value !== "";
  }

  var FAST_CHARGE_FIELDS=["快充时间[h]","快充时间[min]","快充电量(%)"];
  function matchesChargeWindow(row, keys) {
    var proof=row[AUDIT]?.notes.get("快充电量(%)")?.resolution;
    if (proof?.kind!=="charge" || proof.records.length<2) { return null; }
    // The duration and both endpoints must be true of the same test.
    return proof.records.some(record=>keys.every(key=>{
      var value=key==="快充电量(%)" ? record.window : record[key];
      if (!value) { return false; }
      var filter=state.columnFilters[key];
      return filter.operator==="present" || withinNumericBounds(numericObservations(key,value),filter);
    }));
  }

  function fuelManual(row) {
    if (energyClassOf(row["能源类型"]) !== "ice") { return false; }
    // Only transmission fields can establish MT. A trim title can refer to manual seats.
    var manual = false;
    for (var field of ["变速箱类型", "变速箱描述", "变速器", "变速箱", "变速箱类型分组"]) {
      if (!row[field]) { continue; }
      for (var part of splitDisplaySegments(row[field])) {
        var gear = cleanText(stripSourceSegmentPrefix(part).normalize("NFKC"));
        if (/^(?:\d{1,2}[挡档]?)?(?:mt|手动(?:变速箱|[挡档])?(?:\(mt\))?)$/.test(gear)) {
          manual = true;
        } else if (/手自一体|自动|无级|双离合|固定齿比|单速|amt|dct|cvt|dht|(?:^|\d|[挡档(])at\b/.test(gear)) {
          return false;
        }
      }
    }
    return manual;
  }

  function getFilteredRows() {
    const cutoff = currentYearMonthKey();
    const limits = [];
    if (state.mode !== "table") limits.push(["manual", row => !fuelManual(row)]);
    limits.push(["types", rowMatchesDefaultRowType]);
    const scope = CarsCore.scopeInventory(state.rows.slice(), state, row=>rowIsOnSale(row,cutoff), limits);
    const conditions = state.config.conditions || [];
    const startup = conditions.filter(c=>c.id==="remote_start");
    var rows = filterByConditions(scope.rows, startup);
    if (startup.length && hasActiveFeatureFilter("remote_start")) {
      scope.steps.push({key:"start", removed:scope.rows.length-rows.length, count:rows.length});
    }
    state.scopeSteps = scope.steps;

    var search = normalizeText(state.search);

    if (state.source) {
      rows = rows.filter(function (row) { return String(row["数据来源"] || "").indexOf(state.source) !== -1; });
    }
    if (state.brand) {
      var targetBrand = normBrand(state.brand);
      rows = rows.filter(function (row) { return normBrand(row["品牌"], row["车系"]) === targetBrand; });
    }
    if (state.series) {
      rows = rows.filter(function (row) { return row["车系"] === state.series; });
    }
    if (search) {
      rows = rows.filter(function (row) {
        if (row[AUDIO_BRAND] && enumTerms(AUDIO_BRAND,row[AUDIO_BRAND],row).some(name=>audioSearch(name).includes(search))) {
          return true;
        }
        return Object.keys(row).some(function (key) {
          return normalizeText(row[key]).indexOf(search) !== -1 || normalizeText(key).indexOf(search) !== -1;
        });
      });
    }

    rows = filterByConditions(rows, conditions.filter(c=>c.id!=="remote_start"));

    var activeColumnFilterKeys = Object.keys(state.columnFilters).filter(function (column) {
      return isActiveColumnFilter(state.columnFilters[column]);
    });
    var visibleColsForFilter = activeColumnFilterKeys.indexOf("车型名称") !== -1 ? selectedResultColumns() : null;
    var windows=activeColumnFilterKeys.filter(k=>FAST_CHARGE_FIELDS.includes(k) &&
      ["range","present"].includes(state.columnFilters[k].operator));
    activeColumnFilterKeys.forEach(function (column) {
      var filter = state.columnFilters[column];
      var facets = column === "车型名称" && filter.operator === "oneOf" ? modelFacetGroups(filter.values) : null;
      var entryValues=filter.operator==="oneOf" ? filter.values : [filter.value];
      if (column===ENTRY && Array.isArray(entryValues) && entryValues.length &&
          entryValues.every(v=>ENTRY_NAMES.has(String(v).replace(/（选配）$/,"")))) { column=ENTRY_SCOPE; }
      rows = rows.filter(function (row) {
        if (windows.includes(column)) {
          var matches=matchesChargeWindow(row,windows);
          if (matches!==null) { return matches; }
        }
        if (facets && facets.size) {
          for (var [field, allowed] of facets) {
            if (!allowed.has(modelFacetText(row,field))) { return false; }
          }
          return true;
        }
        if (column===BODY_STYLE || column===BODY_FRAME) {
          if (filter.operator==="oneOf") {
            // Old mixed menus could put both domains into one OR expression.
            return filter.values.some(v=>matchBodyChoice(row,parseBodyClaim(v)?.field || column,v));
          }
          if (["contains","not_contains","equals"].includes(filter.operator) && parseBodyClaim(String(filter.value))) {
            var matches=matchBodyChoice(row,column,String(filter.value));
            return filter.operator==="not_contains" ? !matches : matches;
          }
        }
        if (filter.operator === "oneOf") {
          var terms = enumTerms(column, row[column], row);
          // In the Chinese catalogue the plain choice means available. Keep
          // the qualified choice for users explicitly requesting optional trims.
          var available = terms.map(function (term) { return term.replace(/（选配）$/, ""); });
          if (column===HIDDEN_HANDLE && available.some(v=>v===HANDLE_POWER || v===HANDLE_MANUAL)) {
            available.push(HANDLE_GENERIC);
          }
          for (var [alias,precise] of row[AUDIT]?.notes.get(column)?.aliases || []) {
            if (available.includes(precise) || row[column]===precise) { available.push(alias); }
          }
          if (column===ENTRY && available.some(v=>v==="标配" || v==="选配")) { available.push("支持"); }
          if (column === "巡航系统" && available.includes("全速自适应巡航")) {
            available.push("自适应巡航");
          }
          if (ROW_POSITIONS.has(column) && column!=="驻车雷达") {
            var twoRows=twoRowWindows(row);
            terms.slice().forEach(function (term) {
              var qualified=term.endsWith("（选配）") ? "（选配）" : "";
              if (term==="第二排"+qualified) { available.push("后排","后排"+qualified); }
              if (term==="后排"+qualified && twoRows) { available.push("第二排","第二排"+qualified); }
            });
          }
          if (POSITION_FIELDS.has(column)) {
            available.slice().forEach(function (name) {
              var covers = MORE_SPECIFIC["位置"][name];
              if (Array.isArray(covers)) { available.push(...covers); }
            });
          }
          var choices = filter.values.map(function (v) {
            return String(v).replace(/^(.+?)(（选配）)?$/,function (_,name,mark) {
              return enumSpelling(column,name)+(mark || "");
            });
          });
          if (column===ENTRY || column===ENTRY_SCOPE) { return choices.some(v=>available.includes(v) || terms.includes(v)); }
          return CarsCore.matchesEnum(choices,terms.concat(available),columnObservedTerms(row[column]));
        }
        if (column===ENTRY_SCOPE && ["contains","equals","not_contains"].includes(filter.operator) &&
            ENTRY_NAMES.has(filter.value)) {
          var locations=enumTerms(column,row[column],row).map(v=>v.replace(/（选配）$/,""));
          var match=locations.includes(ENTRY_NAMES.get(filter.value));
          return filter.operator==="not_contains" ? !match : match;
        }
        if (filter.operator === "present") {
          if (column===ENTRY_SCOPE || column===ENTRY) {
            return enumTerms(column,row[column],row).some(term=>term!=="不支持");
          }
          if (numericKinds.has(columnType(column))) { return Boolean(numericObservations(column,row[column])?.length); }
          return columnObservedTerms(row[column]).length > 0;
        }
        if (filter.operator === "range") {
          var observations = numericObservations(column, row[column]);
          if ((column===AMPLIFIER && row[AUDIT]?.notes.get(column)?.audio?.separate) ||
              (row[AUDIT]?.notes.get(column)?.namedOptions && !flagged(row[AUDIT].notes.get(column)))) {
            return observations.some(n=>withinNumericBounds([n],filter));
          }
          if (column === DRIVING_ASSIST_TOPS_COLUMN && splitDisplaySegments(row[column]).every(function (part) {
            return PAIRED_DRIVING_ASSIST_TOPS.test(part) || /^[●○]\s*\d+(?:\.\d+)?\s*TOPS$/i.test(part);
          })) {
            return observations.some(function (number) { return withinNumericBounds([number], filter); });
          }
          return withinNumericBounds(observations, filter);
        }
        var rawCellText = column === "车型名称" ? formatTableModelDisplayName(row, visibleColsForFilter) : row[column];
        var text = normalizeText(rawCellText);
        var value = normalizeText(filter.value);
        if (column===AUDIO_BRAND) {
          var brandNames=enumTerms(column,row[column],row);
          if (filter.operator==="equals") {
            return brandNames.some(name=>audioChoice(filter.value)===name || audioChoice(filter.value)===name.replace(/（选配）$/,""));
          }
          text=brandNames.map(audioSearch).join("\n");
        }
        var number = firstNumber(rawCellText);
        if (filter.operator === "contains") {
          return text.indexOf(value) !== -1;
        }
        if (filter.operator === "not_contains") {
          return text.indexOf(value) === -1;
        }
        if (filter.operator === "equals") { return text === value; }
        if (number == null) {
          return false;
        }
        if (filter.operator === "gte") {
          return number >= Number(filter.value);
        }
        if (filter.operator === "lte") {
          return number <= Number(filter.value);
        }
        return text.indexOf(value) !== -1;
      });
    });

    return sortRows(rows);
  }

  function renderOptions(select, values, label) {
    select.textContent = "";
    var allOption = document.createElement("option");
    allOption.value = "";
    allOption.textContent = "全部" + label;
    select.appendChild(allOption);
    values.forEach(function (value) {
      var option = document.createElement("option");
      option.value = value;
      option.textContent = value;
      select.appendChild(option);
    });
  }

  var columnPaths = new Map();
  var AUDITED_COLUMN_GROUPS = [
    {category: "power", id: "drive-description", label: "动力系统描述",
     columns: ["动力描述", "发动机描述"]},
    {category: "power", id: "external-discharge", label: "对外放电",
     columns: ["对外放电功能", "对外供电功能", "对外放电(V2L)", "V2L对外放电接口",
       "对外放电功率(kW)", "对外交流放电功率(kW)", "对外直流放电功率(kW)", "对外放电最低允许值(%)",
       "VTOL移动电站功能", "VTOL对外放电功率", "VTOL最大对外放电功率", "VTOV对外放电功率", "VTOV最大对外放电功率"]},
    {category: "assist", id: "braking-distance", label: "制动距离 · 官方与实测",
     columns: ["官方100-0km/h制动(m)", "实测100-0km/h制动(m)"]},
    {category: "seats", id: "powered-seat", label: "座椅电动调节 · 操作与防夹",
     columns: ["主、副驾座椅防夹", "第二排座椅防夹", "副驾座椅一键躺平/复位", "第二排座椅一键躺平/复位"]},
    {category: "external", id: "remote-app", label: "App 与远程操作",
     columns: ["手机远程控制", "手机App远程控制", "手机APP远程功能", "远程控制", "远程控制功能", "远程操控"]},
    {category: "external", id: "tailgate", label: "尾门开启与锁止",
     columns: ["电吸尾门", "电动后尾门", "感应式后尾门", "电动后尾门位置记忆"]},
    {category: "chassis", id: "terrain", label: "通过性与牵引",
     columns: ["接近角(°)", "离去角(°)", "通过角(°)", "纵向通过角(°)",
       "最大爬坡度(%)", "最大爬坡角度(°)", "牵引重量(kg)", "准拖挂车总质量(kg)",
       "拖挂钩", "拖车资质", "拖车取电口", "最大涉水深度(mm)", "涉水感应系统", "涉水喉", "涉水雷达数量(个)"]}
  ];

  function columnPath(column) {
    if (columnPaths.has(column)) { return columnPaths.get(column); }
    var found = null;
    var suspect = /^(?:\d+(?:\.\d+)?(?:\s*(?:英寸|寸|km\b|kW\b|W\b|L\b|°|个|点|座|幅|款)|$)|支持$|不支持$|标配$|选配$|黑色$|白色$)|(?:选装包|套件|套装)/i.test(column);
    // 声明过的精确列名/条件字段优先于任何类别宽正则；同级冲突仍按配置原顺序取第一个命中。
    var declaredFields = function (section) {
      var fields = (section.columns || []).slice();
      (state.config.conditions || []).forEach(function (condition) {
        if ((section.conditionIds || []).indexOf(condition.id) !== -1) {
          fields = fields.concat(condition.fields || [], condition.field || []);
        }
      });
      return fields;
    };
    var accept = function (category, section, major, minor) {
      found = {major: category.label, minor: section.label, rank: [major, minor], id: category.id + "/" + section.id};
    };
    var configuredTaxonomy = getFilterTaxonomy();
    var auditedGroup = AUDITED_COLUMN_GROUPS.find(function (group) { return group.columns.indexOf(column) !== -1; });
    if (auditedGroup) {
      var categoryIndex = configuredTaxonomy.findIndex(function (category) { return category.id === auditedGroup.category; });
      if (categoryIndex !== -1) {
        var category = configuredTaxonomy[categoryIndex];
        accept(category, auditedGroup, categoryIndex, (category.sections || []).length + AUDITED_COLUMN_GROUPS.indexOf(auditedGroup));
        columnPaths.set(column, found);
        return found;
      }
    }
    configuredTaxonomy.some(function (category, major) {
      return (category.sections || []).some(function (section, minor) {
        if (declaredFields(section).indexOf(column) === -1) { return false; }
        accept(category, section, major, minor);
        return true;
      });
    });
    if (!found && !suspect) {
      getFilterTaxonomy().some(function (category, major) {
        return (category.sections || []).some(function (section, minor) {
          var matches = (section.columnPatterns || []).some(function (pattern) {
            return new RegExp(pattern).test(column);
          });
          if (!matches) { return false; }
          accept(category, section, major, minor);
          return true;
        });
      });
    }
    if (!found) {
      found = {major: "未分类/待确认", minor: suspect ? "疑似属性值 · 字段待核验" : "属性待归类",
        rank: [10000, suspect ? 1 : 0], id: "unclassified/" + (suspect ? "suspect" : "unknown")};
    }
    columnPaths.set(column, found);
    return found;
  }

  // Keep the sales section at its first position even when core or custom
  // filters promote individual columns. Only move columns already selected.
  function groupSalesColumns(columns) {
    var sales = [], rest = [], position = -1;
    columns.forEach(function (name) {
      if (columnPath(name).id === "basic/budget") {
        if (position === -1) { position = rest.length; }
        sales.push(name);
      } else { rest.push(name); }
    });
    if (sales.length < 2) { return columns; }
    function priority(name) {
      return name === "官方指导价" ? 0 : name === DEALER ? 1 : 2;
    }
    sales.sort(function (a, b) { return priority(a) - priority(b); });
    return rest.slice(0, position).concat(sales, rest.slice(position));
  }

  function orderedColumns(columns) {
    var ordered = columns.map(function (name, index) { return {name: name, path: columnPath(name), index: index}; })
      .sort(function (a, b) { return a.path.rank[0] - b.path.rank[0] || a.path.rank[1] - b.path.rank[1] || a.index - b.index; })
      .map(function (entry) { return entry.name; });
    return groupSalesColumns(ordered);
  }

  function columnGroups(columns) {
    var groups = [];
    orderedColumns(columns).forEach(function (column) {
      var path = columnPath(column);
      var group = groups[groups.length - 1];
      if (!group || group.id !== path.id) { group = {id: path.id, path: path, columns: []}; groups.push(group); }
      group.columns.push(column);
    });
    return groups;
  }

  function appendColumnOptions(select, columns) {
    select.textContent = "";
    columnGroups(columns).forEach(function (group) {
      var optgroup = document.createElement("optgroup");
      optgroup.label = group.path.major + " / " + group.path.minor;
      group.columns.forEach(function (column) {
        var option = document.createElement("option");
        option.value = column;
        option.textContent = column === KEY_TYPES ? "钥匙类型" : column;
        optgroup.appendChild(option);
      });
      select.appendChild(optgroup);
    });
  }

  function excludedFieldFilterColumnSet() {
    var excluded = new Set();
    var aliases = columnAliasMap();
    (state.config.conditions || []).forEach(function (condition) {
      (condition.fields || []).concat(condition.field || []).forEach(function (field) {
        if (!field || listEnums.has(snapshotColumnName(field))) { return; }
        excluded.add(field);
        excluded.add(snapshotColumnName(field));
        if (aliases[field]) { excluded.add(aliases[field]); }
      });
    });
    Object.keys(state.columnFilters || {}).forEach(function (column) {
      if (isActiveColumnFilter(state.columnFilters[column])) {
        excluded.add(column);
      }
    });
    return excluded;
  }

  function availableFieldFilterColumns() {
    var excluded = excludedFieldFilterColumnSet();
    return state.columns.filter(function (column) {
      return !excluded.has(column);
    });
  }

  function renderFieldSelectOptions() {
    if (!els.fieldSelect) { return; }
    var previous = els.fieldSelect.value;
    var available = availableFieldFilterColumns();
    appendColumnOptions(els.fieldSelect, available);
    if (previous && available.indexOf(previous) !== -1) {
      els.fieldSelect.value = previous;
    } else if (available.length) {
      els.fieldSelect.value = available[0];
    } else {
      els.fieldSelect.value = "";
    }
    var disabled = available.length === 0;
    if (els.applyFieldFilter) { els.applyFieldFilter.disabled = disabled; }
    if (els.applyObservedFieldFilter) { els.applyObservedFieldFilter.disabled = disabled; }
    renderFieldFilterInputs();
  }

  function renderFilters() {
    if (els.brandFilter && els.seriesFilter) {
      var filterBrand = state.brand ? normBrand(state.brand) : "";
      renderOptions(els.brandFilter, uniqueValues(state.rows, "品牌"), "品牌");
      renderOptions(els.seriesFilter, uniqueValues(filterBrand ? state.rows.filter(function (row) {
        return normBrand(row["品牌"], row["车系"]) === filterBrand;
      }) : state.rows, "车系"), "车系");
      els.brandFilter.value = filterBrand;
      els.seriesFilter.value = state.series;
    }

    renderFieldSelectOptions();
  }

  function updateFieldValuePlaceholder() {
    if (!els.fieldValue || !els.fieldOperator) { return; }
    var op = els.fieldOperator.value;
    els.fieldValue.placeholder = op === "not_contains" ? "不包含关键字"
      : (op === "contains" ? "包含关键字" : "输入比较值");
  }

  function renderFieldFilterInputs() {
    var column = els.fieldSelect.value;
    var numeric = isNumericColumn(column);
    var filter = state.columnFilters[column];
    els.fieldSelect.dataset.fieldType=columnType(column) || (numeric ? "number" : "text");
    els.fieldOperator.hidden = els.fieldValue.hidden = numeric;
    els.fieldMin.hidden = els.fieldMax.hidden = !numeric;
    ranges.configure(els.fieldMin, numeric ? column : "", "min");
    ranges.configure(els.fieldMax, numeric ? column : "", "max");
    var hardMax = numeric ? conditionHardMax(column) : null;
    els.fieldMin.max = els.fieldMax.max = hardMax != null ? String(hardMax) : "";
    var range = columnRange(filter);
    els.fieldMin.value = numeric ? rangeBoundText(range.min) : "";
    els.fieldMax.value = numeric ? rangeBoundText(range.max) : "";
    if (numeric) { syncRangeInputAttrs(els.fieldMin, els.fieldMax, hardMax, { min: els.fieldMin.value, max: els.fieldMax.value }); }
    var textFilter = !numeric && filter && filter.operator !== "present" && filter.operator !== "oneOf";
    els.fieldValue.value = textFilter ? rangeBoundText(filter.value) : "";
    els.fieldOperator.value = textFilter ? filter.operator : "contains";
    updateFieldValuePlaceholder();
  }

  function renderConditions() {
    var fragment = document.createDocumentFragment();
    els.conditionList.textContent = "";
    var centerIds = centerConditionIds();
    var sideConditions = (state.config.conditions || []).filter(function (condition) {
      return !centerIds.has(condition.id);
    });
    if (els.advancedConditionSection) {
      els.advancedConditionSection.hidden = sideConditions.length === 0;
    }
    sideConditions.forEach(function (condition) {
      var item = document.createElement("div");
      item.className = "condition-item";
      item.dataset.conditionId = condition.id;

      var title = document.createElement("label");
      title.className = "condition-title";
      if (isFeatureCondition(condition)) {
        var checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = hasActiveFeatureFilter(condition.id);
        checkbox.disabled = lockedInCenter(condition.id);
        checkbox.dataset.conditionId = condition.id;
        title.appendChild(checkbox);
      }
      var text = document.createElement("span");
      text.textContent = conditionTagLabel(condition);
      title.appendChild(text);
      item.appendChild(title);

      if (condition.type === "range") {
        var controls = document.createElement("div");
        controls.className = "range-controls";
        var active = state.rangeFilters[condition.id] || {};
        var hardMax = conditionHardMax(condition);
        var minIn = null, maxIn = null;
        ["min", "max"].forEach(function (side) {
          var input = document.createElement("input");
          ranges.configure(input, condition.field, side);
          input.dataset.conditionId = condition.id;
          input.dataset.side = side;
          input.value = active[side] != null ? active[side] : (condition[side] != null ? condition[side] : "");
          if (side === "min") { minIn = input; } else { maxIn = input; }
          controls.appendChild(input);
        });
        syncRangeInputAttrs(minIn, maxIn, hardMax, { min: minIn.value, max: maxIn.value });
        var button = document.createElement("button");
        button.type = "button";
        button.dataset.conditionId = condition.id;
        button.textContent = "筛选";
        controls.appendChild(button);
        item.appendChild(controls);
      }

      fragment.appendChild(item);
    });
    els.conditionList.appendChild(fragment);
  }

  function sortMark(column) {
    if (state.sortField !== column) {
      return "";
    }
    return state.sortDir === "asc" ? "↑" : "↓";
  }

  function syncTableHeaderOffsets() {
    CarsCore.measureHeader(els.tableHead);
  }

  var IDENTITY_RESULT_COLUMNS = new Set(["车型名称"]);

  function booleanConditionColumnSet() {
    var cols = new Set();
    (state.config.conditions || []).forEach(function (condition) {
      if (!isFeatureCondition(condition)) { return; }
      (condition.fields || []).concat(condition.field || []).forEach(function (field) {
        if (field) { cols.add(field); }
      });
    });
    return cols;
  }

  function nonBooleanFilterColumns() {
    var boolCols = booleanConditionColumnSet();
    var seen = new Set();
    var result = [];
    function add(col) {
      if (!col || seen.has(col) || state.columns.indexOf(col) === -1) { return; }
      seen.add(col);
      result.push(col);
    }
    (state.config.conditions || []).forEach(function (condition) {
      if (condition.type === "range" || condition.type === "pagesChoice") {
        add(condition.field);
      }
    });
    Object.keys(state.columnFilters || {}).forEach(function (column) {
      if (isActiveColumnFilter(state.columnFilters[column]) && !boolCols.has(column)) {
        add(column);
      }
    });
    return result;
  }

  function selectedResultColumns() {
    var base = state.columns.filter(function (column) { return !internalColumn(column) && state.visibleColumns.has(column); });
    var filterCols = nonBooleanFilterColumns().filter(function (column) {
      return state.visibleColumns.has(column) && !IDENTITY_RESULT_COLUMNS.has(column);
    });
    if (!filterCols.length) { return hierarchyGroupEntries(base).map(entry => entry.name); }
    var filterSet = new Set(filterCols);
    var promoted = base.filter(function (column) { return IDENTITY_RESULT_COLUMNS.has(column); })
      .concat(filterCols)
      .concat(base.filter(function (column) { return !IDENTITY_RESULT_COLUMNS.has(column) && !filterSet.has(column); }));
    return hierarchyGroupEntries(groupSalesColumns(promoted)).map(entry => entry.name);
  }

  // A few sources fill combustion-only specs on BEVs with "0.0T", "T" or 0.
  // Decide applicability per SKU; unrelated zero measurements remain valid.
  var ENGINE_ONLY = new Set(["发动机", "供油方式", "进气形式", "排量(L)", "排量(mL)", "排量(L)分组",
    "气缸数", "气缸数(个)", "气缸排列形式", "每缸气门数", "每缸气门数(个)", "配气机构", "缸盖材料",
    "缸体材料", "燃油标号", "环保标准", "发动机型号", "发动机布局", "发动机启停技术"]);

  function resultCellHasData(row, column, engineOnly) {
    var value = row[column];
    if (row[AUDIT]?.notes.get(column)?.resolution?.kind==="series-reference") { return true; }
    if (value == null || value === "" || value === "-") { return false; }
    if (engineOnly) {
      var energy = strictEnergyPresence(row["能源类型"] || row["燃料形式"]);
      if (energy.bev && !energy.other) { return false; }
    }
    if (typeof value === "number") { return Number.isFinite(value); }
    if (Array.isArray(value)) { return value.length > 0; }
    if (numericKinds.has(columnType(column)) && !quantityParts(value).length) { return false; }
    // A negative answer, a real zero and an optional feature are all informative.
    return splitDisplaySegments(value).some(function (part) {
      var body = stripSourceSegmentPrefix(part);
      return body && !isMissingColumnObservation(body) && !UNKNOWN_PLACEHOLDER_TOKEN.test(body)
        && !/^(?:待公布|暂无数据|未披露|不详|null|none|nan|–+)$/i.test(body);
    });
  }

  function visibleResultColumns(rows) {
    var selected = selectedResultColumns();
    var matches = rows || getFilteredRows();
    var engineFields = (state.config.columnHierarchy || {})["发动机"] || [];
    var engineOnly = new Set([...ENGINE_ONLY, ...engineFields]);
    // Leave header filters available to edit when a query returns no matches.
    return CarsCore.populatedFields(selected, matches, function (row, column) {
      return resultCellHasData(row, column, engineOnly.has(column));
    }, { keepWhenEmpty: true });
  }

  var visualTextWidthPx=CarsCore.textPixels;

  var EXPLICIT_TWO_LINE_HEADERS = {
    "整备质量(kg)": "整备\n质量(kg)",
    "官方指导价": "官方\n指导价",
    "百公里加速(s)": "百公里\n加速(s)",
    "最小转弯半径(m)": "最小转弯\n半径(m)",
    "6万公里保养总成本预估(元)": "6万公里保养\n总成本预估(元)",
    "辅助驾驶芯片算力(TOPS)": "辅助驾驶芯片\n算力(TOPS)"
  };

  function formatColumnHeaderText(column) {
    if (column === KEY_TYPES) { return "钥匙类型"; }
    var text = String(column || "").trim();
    if (Object.prototype.hasOwnProperty.call(EXPLICIT_TWO_LINE_HEADERS, text)) {
      return EXPLICIT_TWO_LINE_HEADERS[text];
    }
    var unitMatch = /^(.+?)([(\[（][^)）\]]+[)\]）])$/.exec(text);
    if (unitMatch && visualTextWidthPx(unitMatch[1]) <= 65) {
      return unitMatch[1] + "\n" + unitMatch[2];
    }
    return text;
  }

  // The old wide table retained names but lost the individual equipment
  // markers. Rejoin only observations for the same provider, trim and field.
  var EQUIPMENT_FACTS = Symbol("equipment-facts");

  function attachEquipmentFacts(rows, aliases) {
    var snapshot = state.equipmentSnapshot || {};
    var records = snapshot.records || {};
    var batches = state.marketFeed || {};
    var owners = indexMarketLinks(rows, row => row[SKU_SOURCE_LINKS] || [],
      key => records[key] || (batches[key] && batches[key].equipment));
    owners.forEach(function (owner, key) {
      if (!owner) { return; }
      var groups = new Map();
      function accept(field, tag, standard, optional) {
        if (typeof tag !== "string" || !Array.isArray(standard) || !Array.isArray(optional)) { return; }
        var prior = groups.get(field);
        if (!prior || tag.slice(-16) > prior.tag.slice(-16)) {
          groups.set(field, {tag:tag, standard:standard, optional:optional, source:owner.source});
        }
      }
      var archived = records[key] || {};
      Object.keys(archived).forEach(function (tag) {
        if (!snapshot.manifests || !snapshot.manifests[tag] || !Array.isArray(archived[tag])) { return; }
        archived[tag].forEach(function (index) {
          var pattern = snapshot.patterns && snapshot.patterns[index];
          if (pattern) { accept(pattern[0], tag, pattern[1], pattern[2]); }
        });
      });
      var latest = batches[key] && batches[key].equipment || {};
      Object.keys(latest).forEach(function (field) {
        var fact = latest[field];
        if (Array.isArray(fact)) { accept(field, fact[0], fact[1], fact[2]); }
      });
      groups.forEach(function (fact, field) {
        var row = rows[owner.index];
        var name = field === "遥控钥匙类型" ? KEY_TYPES :
          /^(前|后)轮胎$/.test(field) ? field+"规格" : aliases[field] || VERIFIED_SPELLING_ALIASES[field] || field;
        if (!gradedEquipment(name) && name!==AMPLIFIER && name!==AUDIO_BRAND && !SCOPED_SPECS.has(name) && !SPEC_KEYS.includes(name) && !DIRECT_COUNTS.has(name) &&
            !ENTRY_FIELDS.includes(name) && !INSIDE_RELEASE.includes(name) && (typeof row[name] !== "string" || !isObservedColumnSegment(row[name]))) { return; }
        var facts = row[EQUIPMENT_FACTS] || (row[EQUIPMENT_FACTS] = new Map());
        if (!facts.has(name)) { facts.set(name, []); }
        facts.get(name).push(fact);
      });
    });
  }

  function categorical(column) {
    var type=columnType(column);
    return type==="enum" || type==="multiEnum";
  }

  // A symbol describes availability, never the option's name. Only restore
  // names from the already matched provider/trim/field, not another car.
  var ONLY_MARK=/^(●|○|◯|标配|选装|选配)(?:\s*暂无价格)?$/;
  var INSIDE_RELEASE=["前排车内开门方式","后排车内开门方式"];
  var HIDDEN_HANDLE="隐藏式门把手", ELECTRIC_HANDLE="隐藏电动门把手";
  var HANDLE_POWER="电动隐藏式", HANDLE_MANUAL="手动隐藏式", HANDLE_GENERIC="隐藏式";

  // A flush exterior shape says nothing about the actuator or the interior latch.
  function projectDoorEquipment(row) {
    for (var field of INSIDE_RELEASE) {
      var parts=splitDisplaySegments(row[field]);
      if (!parts.length) { continue; }
      var names=parts.filter(function (part) {
        var body=stripSourceSegmentPrefix(part);
        return isObservedColumnSegment(body) && !ONLY_MARK.test(body) &&
          !/^(?:标准配置|支持|是|有|配备|具备|暂无价格|[●○◯]?\s*[\d.]+元)$/.test(body);
      });
      if (!names.length) {
        delete row[field];
        row[AUDIT].notes.delete(field);
      } else if (names.length!==parts.length) {
        row[field]=names.join("|");
      }
    }
    if (!row[HIDDEN_HANDLE] && !row[ELECTRIC_HANDLE]) { return; }
    var facts=[], kinds=new Map(), negative=false;
    for (var col of [HIDDEN_HANDLE,ELECTRIC_HANDLE]) {
      for (var part of splitDisplaySegments(row[col])) {
        var text=stripSourceSegmentPrefix(part);
        if (!text || (isMissingColumnObservation(text) && text!=="×")) { continue; }
        facts.push({text,source:col,raw:part});
        if (/^(?:不支持|未配备|否|无|没有|×)$/.test(text)) {
          if (col===HIDDEN_HANDLE) { negative=true; }
          continue;
        }
        var mark=/^(?:○|◯|选装|选配)|[（(]选[装配][）)]$/.test(text) ? "○" :
          /^(?:●|标配|标准配置)/.test(text) ? "●" : "";
        var kind=col===ELECTRIC_HANDLE || /^(?:[●○]\s*)?(?:电动隐藏式|隐藏电动|电动弹出|电动$)/.test(text) ? HANDLE_POWER :
          /^(?:[●○]\s*)?(?:手动|机械按压|手按|机械式$)/.test(text) ? HANDLE_MANUAL : HANDLE_GENERIC;
        if (!isObservedColumnSegment(text) || /^(?:未提供|待定|暂无价格)$/.test(text)) { continue; }
        if (!kinds.has(kind)) { kinds.set(kind,new Set()); }
        kinds.get(kind).add(mark);
      }
    }
    delete row[ELECTRIC_HANDLE];
    row[AUDIT].notes.delete(ELECTRIC_HANDLE);
    if (!kinds.size) {
      if (negative) { row[HIDDEN_HANDLE]="-"; }
      return;
    }
    for (var marks of kinds.values()) { if (marks.size>1) { marks.delete(""); } }
    var base=kinds.get(HANDLE_GENERIC);
    if (base && kinds.size>1) {
      for (var detail of [HANDLE_POWER,HANDLE_MANUAL]) {
        var specific=kinds.get(detail);
        if (!specific) { continue; }
        base.delete("");
        if (specific.has("")) { base.delete("●"); }
        for (var known of specific) { base.delete(known); }
      }
      if (!base.size) { kinds.delete(HANDLE_GENERIC); }
    }
    var lines=[], disputed=negative;
    kinds.forEach(function (marks,kind) {
      if (marks.size>1) { disputed=true; }
      marks.forEach(mark=>lines.push((mark ? mark+" " : "")+kind));
    });
    lines.sort((a,b)=>Number(a.startsWith("○"))-Number(b.startsWith("○")));
    row[HIDDEN_HANDLE]=lines.join("|");
    row[AUDIT].notes.set(HIDDEN_HANDLE,{column:HIDDEN_HANDLE,facts,
      presentation:negative ? lines.concat("× 不支持") : lines,
      status:disputed ? "差异待核" : "按驱动方式分项",evidence:facts.map(f=>f.source+"："+f.raw)});
  }

  function restoreEnumDetails(row) {
    row[EQUIPMENT_FACTS]?.forEach(function (facts,column) {
      if (!categorical(column) || column===AUDIO_BRAND || SCOPED_SPECS.has(column) || column==="导航辅助驾驶") { return; }
      var parts=splitDisplaySegments(row[column]);
      if (gradedEquipment(column) && !INSIDE_RELEASE.includes(column) &&
          (unreported(row[column]) || parts.length && parts.every(p=>ONLY_MARK.test(stripSourceSegmentPrefix(p))))) {
        var named=new Set(), optionalOnly=parts.some(p=>flagSymbol(stripSourceSegmentPrefix(p))==="○");
        for (var fact of facts) {
          for (var [group,symbol] of [["standard","●"],["optional","○"]]) {
            if (optionalOnly && group==="standard") { continue; }
            for (var detail of fact[group]) {
              if (concreteTerms(detail).length) { named.add(symbol+" "+detail); }
            }
          }
        }
        if (named.size) { row[column]=Array.from(named).join("|"); return; }
      }
      if (INSIDE_RELEASE.includes(column) && !parts.length && facts.length===1) {
        // A matched, named trim observation can survive even if its parent was stripped.
        parts=[facts[0].standard.length ? "●" : "○"];
      }
      if (!parts.some(p=>ONLY_MARK.test(stripSourceSegmentPrefix(p)))) { return; }
      var restored=parts.flatMap(function (part) {
        var mark=ONLY_MARK.exec(stripSourceSegmentPrefix(part));
        if (!mark) { return [part]; }
        var optional=!/^(●|标配)$/.test(mark[1]);
        var prefix=/^(汽车之家|懂车帝|易车)[:：]/.exec(part);
        var matches=prefix ? facts.filter(f=>f.source===prefix[1]) : facts;
        if (matches.length!==1) { return [part]; }
        var fact=matches[0], values=[];
        for (var [key,symbol] of [["standard","●"],["optional","○"]]) {
          for (var name of fact[key]) {
            if (typeof name!=="string" || !isObservedColumnSegment(name) || ONLY_MARK.test(name) ||
                /^(?:暂无价格|不支持|标配|选配|有|无|是|否|支持|待查|[●○◯×]|[\d.]+元)$/.test(name)) { continue; }
            values.push((prefix ? prefix[0] : "")+symbol+" "+name);
          }
        }
        // A wholly optional parent cannot promote any of its members to standard.
        if (optional && fact.standard.length) { return [part]; }
        return values.length ? values : [part];
      });
      row[column]=Array.from(new Set(restored)).join("|");
    });
  }

  // Keep the original columns for the independent start/control predicates.
  // The app field groups services; the other two enumerate individual actions.
  var ORIGINAL_REMOTE=Symbol("remoteActions");
  function projectRemoteActions(row) {
    var alias="远程控制功能", field="远程控制";
    if (!row[alias] || isMissingColumnObservation(row[alias])) { return; }
    row[ORIGINAL_REMOTE]=row[field];
    var entries=new Map(), pending=[];
    [field,alias].forEach(function (column) {
      splitDisplaySegments(markedEquipment(column,row[column],row)).forEach(function (part) {
        displayParts(column,part).forEach(function (name) {
          var value=stripSourceSegmentPrefix(name);
          if (!isObservedColumnSegment(value)) { return; }
          if (ONLY_MARK.test(value)) { pending.push(name); return; }
          var mark=/^(●|○|◯|选配|选装|标配)\s*/.exec(value);
          var key=cleanText(mark ? value.slice(mark[0].length) : value).normalize("NFKC");
          var status=mark ? (/^(○|◯|选配|选装)$/.test(mark[1]) ? "○" : "●") : "";
          if (!entries.has(key)) { entries.set(key,new Map()); }
          var variants=entries.get(key);
          if (!variants.has(status)) { variants.set(status,name); }
        });
      });
    });
    var lines=[], disputed=false;
    entries.forEach(function (variants) {
      if (variants.size>1) { variants.delete(""); }
      if (variants.size>1) { disputed=true; }
      variants.forEach(name=>lines.push(name));
    });
    pending.forEach(function (part) {
      // A generic positive flag adds no operation to an existing detail list.
      if (!entries.size || /[○◯]|选[装配]/.test(part)) { lines.push(part); }
    });
    if (lines.length) {
      row[field]=Array.from(new Set(lines)).join("|");
      if (disputed) {
        var note=row[AUDIT].notes.get(field) || {column:field,facts:[]};
        note.status="冲突";
        note.presentation=lines;
        row[AUDIT].notes.set(field,note);
      }
    }
  }

  function withoutPending(value) {
    if (typeof value!=="string" || !value.includes("待查")) { return value; }
    return value.split("|").map(part=>part.split(/\s*[／/]\s*/).filter(s=>!s.includes("待查")).join("/"))
      .filter(Boolean).join("|");
  }

  function describeAvailability(column,text) {
    text=withoutPending(text);
    if (!text) { return "-"; }
    if ((!categorical(column) && columnType(column)!=="text") || !/[●○◯]/.test(text)) { return text; }
    return text.split("\n").filter(line=>!/^([●○◯])\s*((?:汽车之家|懂车帝|易车)[:：])?(?:方式未注明|具体项未注明)?$/.test(line))
      .join("\n") || "-";
  }

  function projectKnownValues(row) {
    for (var field of Object.keys(row)) {
      var raw=row[field];
      if (typeof raw==="string" && raw.includes("待查")) { row[field]=withoutPending(raw) || "-"; }
    }
    var field="手机互联映射", raw=row[field];
    if (!raw || raw==="-" || !isObservedColumnSegment(raw)) { return; }
    var groups=new Map();
    splitDisplaySegments(markedEquipment(field,raw,row)).forEach(function (report) {
      splitEnumList(field,stripSourceSegmentPrefix(report)).forEach(function (part) {
        var text=stripSourceSegmentPrefix(part);
        var mark=/^(?:○|◯|选配|选装)|[（(]选[配装][）)]$/.test(text) ? "○" : /^(?:●|标配)/.test(text) ? "●" : "";
        var name=phoneLinkLabel(text.replace(/^(?:●|○|◯|选配|选装|标配)\s*/,"").replace(/[（(]选[配装][）)]$/,""));
        if (!name || !isObservedColumnSegment(name) || name==="暂无价格") { return; }
        if (!groups.has(name)) { groups.set(name,new Set()); }
        groups.get(name).add(mark);
      });
    });
    var lines=[], conflict=false;
    groups.forEach(function (marks,name) {
      if (marks.size>1) { marks.delete(""); }
      if (marks.size>1) { conflict=true; }
      marks.forEach(mark=>lines.push((mark ? mark+" " : "")+name));
    });
    if (!lines.length) { return; }
    row[field]=lines.join("|");
    var note=row[AUDIT].notes.get(field) || {column:field,facts:[]};
    note.presentation=lines;
    if (conflict) { note.status="冲突"; }
    if (flagged(note) && note.facts.length) {
      // Keep a named discrepancy trace when the two source reports differ.
      note.evidence=Array.from(new Set(note.facts.map(f=>f.source+"："+f.text)));
    }
    row[AUDIT].notes.set(field,note);
  }

  var brandDictionary, brandNames=new Map();
  function brandToken(value) {
    return cleanText(value).normalize("NFKC").replace(/[·/\-_.()]/g,"");
  }
  function canonicalAudioBrand(name) {
    var aliases=state.config?.audioBrandAliases;
    if (aliases!==brandDictionary) {
      brandNames.clear();
      brandDictionary=aliases;
      for (var [canonical,spellings] of Object.entries(aliases || {})) {
        if (!Array.isArray(spellings)) { continue; }
        for (var spelling of [canonical,...spellings]) {
          var token=brandToken(spelling);
          if (!token) { continue; }
          brandNames.set(token,brandNames.has(token) && brandNames.get(token)!==canonical ? null : canonical);
        }
      }
    }
    return brandNames.get(brandToken(name)) || name;
  }

  function audioSearch(name) {
    var label=name.replace(/（选配）$/,"");
    var equivalents=state.config?.audioBrandAliases?.[label];
    return [name].concat(Array.isArray(equivalents) ? equivalents : []).map(normalizeText).join("\n");
  }

  function audioChoice(term) {
    var choice=audioEntries(AUDIO_BRAND,String(term));
    return choice.length===1 ? choice[0].name+(choice[0].mark==="○" ? "（选配）" : "") : term;
  }

  function watts(text) {
    var match=/^(\d+(?:\.\d+)?)\s*(W|瓦|kW|千瓦)?$/i.exec(text);
    if (!match) { return null; }
    var n=Number(match[1]);
    if (/^(?:kw|千瓦)$/i.test(match[2]||"")) { n=Number((n*1000).toFixed(9)); }
    return Number.isFinite(n) && n>0 ? n : null;
  }

  function audioEntries(column, value, source="") {
    var entries=[];
    for (var segment of splitDisplaySegments(Array.isArray(value) ? value.join("|") : value)) {
      var prefix=/^(汽车之家|易车|懂车帝)[:：]/.exec(segment);
      var raw=cleanEquipmentList(stripSourceSegmentPrefix(segment)).normalize("NFKC").trim();
      if (!raw) { continue; }
      // Slash is intrinsic in Harman/Kardon. Never split a name on '&'.
      if (column===AUDIO_BRAND) { raw=raw.replace(/Harman\s*\/\s*Kardon/ig,"Harman/Kardon"); }
      var pieces=column===AMPLIFIER ? raw.split(/\s*[、/]\s*/) :
        raw.replace(/([^●○◯\s][●○◯])\s+(?=[^○◯●]+[○◯●]$)/g,"$1|").split(/\s*(?:[|、;]| +\/ +|\n)\s*/);
      for (var part of pieces) {
        if (quantityPlaceholder(part)) { continue; }
        var cost=/\((暂无价格|\d+(?:\.\d+)?万?元)\)$/.exec(part);
        if (cost) { part=part.slice(0,cost.index).trim(); }
        var start=/^(●|○|◯|标配|选装|选配)\s*[:：]?\s*/.exec(part);
        var end=/(?:\((标配|选装|选配)\)|([●○◯]))$/.exec(part);
        var a=start && start[1], b=end && (end[1]||end[2]);
        var text=part.slice(start?start[0].length:0,end?end.index:undefined).trim();
        if (quantityPlaceholder(text) || /[●○◯]|^(?:暂无价格|[\d.]+万?元|未标明|未注明)$/.test(text)) { continue; }
        var name=column===AMPLIFIER ? watts(text) : canonicalAudioBrand(text);
        if (name==null || name==="") { continue; }
        var statuses=new Set([a,b].filter(Boolean));
        if (!statuses.size) { statuses.add(""); }
        for (var status of statuses) {
          var mark=!status ? "" : /^(?:●|标配)$/.test(status) ? "●" : "○";
          entries.push({name,mark,source:prefix?prefix[1]:source,cost:cost && cost[1]!=="暂无价格" ? cost[1] : ""});
        }
      }
    }
    return entries;
  }

  function amplifierValues(value) {
    return Array.from(new Set(audioEntries(AMPLIFIER,value).map(x=>x.name)));
  }

  function audioProjection(column, value, row) {
    var audit=row && row[AUDIT]?.notes.get(column);
    var records=row && row[EQUIPMENT_FACTS]?.get(column);
    var claims=new Map();
    function record(item) {
      if (!claims.has(item.name)) { claims.set(item.name,new Map()); }
      var byMark=claims.get(item.name);
      if (!byMark.has(item.mark)) { byMark.set(item.mark,{...item,sources:new Set(),prices:new Set()}); }
      var claim=byMark.get(item.mark);
      if (item.source && item.source!=="来源未细分") { claim.sources.add(item.source); }
      if (item.cost) { claim.prices.add(item.cost); }
    }
    for (var fact of audit?.facts || []) {
      for (var reading of audioEntries(column,fact.text,fact.source)) { record(reading); }
    }
    // Include spellings recovered from separate subcolumns, without using
    // their position in the merged string to infer standard/optional status.
    for (var reading of audioEntries(column,value)) { record(reading); }
    for (var rec of records || []) {
      for (var [key,mark] of [["standard","●"],["optional","○"]]) {
        for (var term of rec[key]) {
          for (var typed of audioEntries(column,term,rec.source)) {
            record({...typed,mark});
          }
        }
      }
    }
    var entries=[], dispute=false;
    claims.forEach(function (marks) {
      if (marks.size>1) { marks.delete(""); }
      if (marks.size>1) { dispute=true; }
      marks.forEach(item=>entries.push(item));
    });
    entries.sort((a,b)=>Number(a.mark==="○")-Number(b.mark==="○"));
    var options=entries.some(e=>e.mark==="○");
    var separate=options && entries.every(e=>e.mark) && !dispute;
    var sourceValues=new Map();
    entries.forEach(item=>item.sources.forEach(source=>{
      if (!sourceValues.has(source)) { sourceValues.set(source,new Set()); }
      sourceValues.get(source).add(item.name);
    }));
    var conflicting=claims.size>1 && !separate && !options && sourceValues.size>1 &&
      Array.from(sourceValues.values()).every(set=>set.size===1);
    var unresolved=column===AMPLIFIER && claims.size>1 && !separate && !entries.every(x=>x.mark==="○");
    var status=conflicting ? "冲突" : dispute || unresolved ? "差异待核" :
      separate ? "按配置分项" : claims.size ? "原始记录" : "未提供明确数值或品牌";
    var lines=entries.map(function (item) {
      var providers=(dispute || conflicting || unresolved) && item.sources.size ? " · "+Array.from(item.sources).join("、") : "";
      var cost=item.prices.size===1 && item.mark==="○" ? "（"+Array.from(item.prices)[0]+"）" : "";
      return (item.mark ? item.mark+" " : "")+item.name+cost+providers;
    });
    var values=Array.from(new Set(entries.map(x=>x.name)));
    return {lines,status,separate,entries,values};
  }

  function attachAudioSnapshots(rows) {
    var samples=new Map();
    reviewedRules("audioEquipment").forEach(function (group) {
      if (!group || !Array.isArray(group.trims) || !/^[a-f0-9]{64}$/.test(group.sha256) ||
          !/^\d{4}-\d\d-\d\d$/.test(group.snapshotDate)) { return; }
      group.trims.forEach(function (trim) {
        if (!Array.isArray(trim) || trim.length!==4 || !/^[1-9]\d*$/.test(trim[0]) || !trim[3]) { return; }
        samples.set(trim[0],samples.has(trim[0]) ? null : {trim,group});
      });
    });
    if (!samples.size) { return; }
    var owners=CarsCore.uniqueIndex(rows.flatMap(function (row) {
      return (row[SKU_SOURCE_LINKS] || []).filter(x=>x.source==="汽车之家" && samples.get(x.id))
        .map(link=>({row,link}));
    }),o=>o.link.id);
    owners.forEach(function (owner,id) {
      if (!owner) { return; }
      var row=owner.row, {group,trim}=samples.get(id);
      var year=/^(20\d\d)款/.exec(trim[1]);
      if (!year || year[1]!==modelYear(row) || group.series!==row["车系"] ||
          !priceSegment(trim[2]) || priceSegment(trim[2])!==priceSegment(row["官方指导价"]) ||
          flagged(row[AUDIT].notes.get("官方指导价"))) { return; }
      for (var field of [AUDIO_BRAND,AMPLIFIER,"扬声器数量"]) {
        var readings=trim[3][field];
        if (!Array.isArray(readings) || !readings.length ||
            !readings.every(v=>typeof v==="string" && /^[●○] [^|<>\r\n]{1,64}$/.test(v))) { continue; }
        var newer = row[EQUIPMENT_FACTS]?.get(field)?.some(f=>f.source==="汽车之家" &&
          String(f.tag).slice(-16, -8)>=group.snapshotDate.replace(/-/g,""));
        if (newer) { continue; }
        var notes=row[AUDIT].notes, note=notes.get(field) || {column:field,status:"原始记录",facts:[]};
        if (field==="扬声器数量") {
          if (!readings.every(v=>/^[●○] [1-9]\d?$/.test(v))) { continue; }
          var observed=numericObservations(field,row[field]);
          if (observed===null || observed.some(n=>!readings.some(v=>Number(v.slice(2))===n))) { continue; }
          if (/[●○]\s*\d/.test(row[field] || "")) { continue; }
          var confirmed=readings.map(v=>v.slice(2));
          if (new Set(confirmed).size!==confirmed.length) { continue; }
          if (!note.facts.length && row[field]) { note.facts.push({source:"归档",text:row[field],raw:String(row[field])}); }
          row[field]=readings.join("|");
          note.status="按配置分项";
          note.namedOptions=true;
          note.presentation=readings;
        }
        for (var reading of readings) {
          note.facts.push({source:"汽车之家",text:reading,raw:field+" · "+reading+" · "+group.snapshotDate});
        }
        notes.set(field,note);
      }
    });
  }

  function projectAudio(row) {
    for (var field of [AUDIO_BRAND,AMPLIFIER]) {
      if (row[field]==null && !row[AUDIT].notes.has(field) && !row[EQUIPMENT_FACTS]?.has(field)) { continue; }
      var result=audioProjection(field,row[field],row);
      var note=row[AUDIT].notes.get(field) || {column:field,facts:[]};
      note.status=result.status;
      note.audio=result;
      if (result.lines.length) { note.presentation=result.lines; }
      else { delete note.presentation; }
      row[AUDIT].notes.set(field,note);
      if (!result.values.length) { delete row[field]; continue; }
      if (field===AMPLIFIER) {
        row[field]=result.values.length===1 ? result.values[0] : result.values;
      } else {
        row[field]=result.entries.map(x=>(x.mark ? x.mark+" " : "")+x.name).join("|");
      }
    }
  }

  function equipmentLabelKey(label) {
    return cleanText(label).replace(/(\d)度全景/g, "$1°全景");
  }

  function markedEquipment(column, value, row, provider) {
    var report=row?.[AUDIT]?.notes.get(column);
    if (report?.scoped || report?.restoredOptions) { return value; }
    var facts = row && row[EQUIPMENT_FACTS] && row[EQUIPMENT_FACTS].get(column);
    if (typeof value !== "string" || (!facts && !/[○◯]|选[配装]/.test(value))) { return value; }
    var parts = splitDisplaySegments(value);
    if (facts) {
      parts = parts.flatMap(function (part) {
        var origin = /^(汽车之家|懂车帝|易车)[:：]/.exec(part);
        var raw = stripSourceSegmentPrefix(part);
        var names = TIRE_SPEC_COLUMNS.has(column)
          ? raw.split(/\s*[／/]\s*(?=(?:[●○]\s*)?\d{3}[／/]\d{2}\s*(?:Z?R)\s*\d{2})/i)
          : displayParts(column,raw);
        return names.map(name => (origin ? origin[0] : "") + name);
      });
    }
    var explicit = new Set();
    var labels = parts.map(function (part) {
      var source = /^(汽车之家|懂车帝|易车)\s*[:：]\s*/.exec(part);
      var body = stripSourceSegmentPrefix(part);
      var marker = /^(?:[●○◯]|标配|选配|选装)\s*[:：]?\s*/.exec(body);
      var suffix = /[（(](?:选配|选装|标配)[）)]$/.exec(body);
      var key = equipmentLabelKey(body.slice(marker ? marker[0].length : 0, suffix ? suffix.index : undefined));
      var origin = source ? source[1] : provider || "";
      if (key && (marker || suffix)) { explicit.add(origin + "|" + key); }
      return {origin:origin, body:body, key:key, marked:marker || suffix, part:part};
    });
    var result = [];
    labels.forEach(function (label) {
      if (label.marked || !label.key) { result.push(label.part); return; }
      var claims = new Map();
      (facts || []).forEach(function (fact) {
        if (label.origin && label.origin !== fact.source) { return; }
        function matches(term) { return equipmentLabelKey(term) === label.key; }
        if (fact.standard.some(matches)) { claims.set(fact.source, "●"); }
        if (fact.optional.some(matches)) { claims.set(fact.source, "○"); }
      });
      var marks = new Set(claims.values());
      if (marks.size > 1) {
        claims.forEach(function (mark, source) { result.push(source + ":" + mark + " " + label.body); });
      } else if (marks.size) {
        result.push((label.origin && !provider ? label.origin + ":" : "") + Array.from(marks)[0] + " " + label.body);
      } else if (!explicit.has(label.origin + "|" + label.key)) {
        // 易车's parent and split column sometimes repeat the same optional label.
        result.push(label.part);
      }
    });
    return Array.from(new Set(result)).join("|");
  }

  var KEY_TYPES = "蓝牙/数字钥匙";
  var CHARGE_LABEL = "电池充电";
  var THERMAL = "电池温度管理";
  var LIST_DISPLAY = new Set(["电芯品牌","电池特有技术","驾驶辅助影像", "巡航系统",THERMAL,KEY_TYPES]);

  function splitEquipmentList(column, value) {
    var parts = [], depth = 0, start = 0;
    for (var i = 0; i < value.length; i++) {
      var ch = value[i];
      if ("（(【[「《".includes(ch)) { depth++; }
      if ("）)】]」》".includes(ch)) { depth = Math.max(0, depth - 1); }
      if (depth || !"/／、".includes(ch)) { continue; }
      var left = value.slice(start, i).trim(), right = value.slice(i + 1).trim();
      if (/[/／]/.test(ch)) {
        if (keepInlineSlash(column,left,right)) { continue; }
        if (column === "电池特有技术" && !/\s/.test(value[i-1]) && !/\s/.test(value[i+1])) { continue; }
        if (/\d$/.test(left) && /^(?:\d|h\b|km\b)/i.test(right)) { continue; }
      }
      if (left) { parts.push(left); }
      start = i+1;
    }
    if (value.slice(start).trim()) { parts.push(value.slice(start).trim()); }
    return depth ? [value] : parts;
  }

  function batteryAndKeys(row) {
    // Do not present the names of a source's child fields as charging specifications.
    if (row[CHARGE_LABEL]) {
      var observed = splitDisplaySegments(row[CHARGE_LABEL]).filter(function (item) {
        return !/^(?:[○●]\s*)?(?:充电时间|快充接口)$/.test(stripSourceSegmentPrefix(item));
      });
      if (observed.length) { row["充电说明"] = mergeDistinctColumnValues(row["充电说明"],observed.join("|")); }
      delete row[CHARGE_LABEL];
    }
    var keys = [], from = [KEY_TYPES,"遥控钥匙类型"];
    from.forEach(function (field) {
      splitDisplaySegments(row[field]).forEach(function (part) {
        var source = /^(?:汽车之家|易车|懂车帝)[:：]/.exec(part);
        splitEquipmentList(KEY_TYPES,stripSourceSegmentPrefix(part)).forEach(function (item) {
          var name = item.replace(/手机蓝牙钥匙/g, "蓝牙钥匙").replace(/智能遥控钥匙/g, "遥控钥匙").replace(/NFC\s*[／/]\s*RFID/ig, "NFC/RFID");
          if (!isMissingColumnObservation(name)) { keys.push((source ? source[0] : "") + name); }
        });
      });
    });
    if (keys.length && row["遥控钥匙类型"]) {
      var details = keys.filter(k => !/^(●|标配|支持|是|有)$/.test(stripSourceSegmentPrefix(k)));
      var unique = new Map();
      (details.length ? details : keys).forEach(k => unique.set(stripSourceSegmentPrefix(k), k));
      row[KEY_TYPES] = Array.from(unique.values()).join("|");
    }
    delete row["遥控钥匙类型"];

  }

  var LEVEL="辅助驾驶级别", PLATFORM="高压快充平台", COOLING="电池冷却方式";
  var SCOPED_SPECS=new Set(["快充接口位置","慢充接口位置",PLATFORM,LEVEL,COOLING,THERMAL]);

  function specName(field,raw) {
    var value=String(raw).trim(), m;
    if (field===LEVEL && (m=/^L\s*([0-5])\s*级?$/i.exec(value))) { return "L"+m[1]; }
    if (field===PLATFORM && (m=/^(\d{3,4})(?:\.0+)?\s*(?:[vV伏](?:平台)?)?$/.exec(value))) { return m[1]+"V"; }
    if (field===THERMAL && value==="液冷") { return "液态冷却"; }
    if (field===COOLING && value==="液态冷却") { return "液冷"; }
    return value;
  }

  function scopedValue(field,raw) {
    var value=stripSourceSegmentPrefix(raw);
    if (!isObservedColumnSegment(value) || flagSymbol(value) || /^(?:暂无价格|[\d.]+元)$/.test(value)) { return null; }
    var mark=/^(?:○|◯|选装|选配)|[（(]选[装配][）)]$/.test(value) ? "○" :
      /^(?:●|标配|标准配置)|[（(]标配[）)]$/.test(value) ? "●" : "";
    var name=specName(field,value.replace(/^(?:[●○◯]|标配|标准配置|选配|选装|支持)\s*[:：]?\s*/,"")
      .replace(/[（(](?:标配|选配|选装|暂无价格)[）)]$/,""));
    if (!isObservedColumnSegment(name) || flagSymbol(name) || /^(?:暂无价格|[\d.]+元)$/.test(name)) { return null; }
    return {name,mark};
  }

  // Status belongs to a named item, not to its neighbour or its parent.
  // Keep raw observations in the audit and reconcile aliases before attaching grades.
  function projectScopedSpecs(row) {
    var notes=row[AUDIT].notes;
    for (var field of SCOPED_SPECS) {
      var note=notes.get(field), groups=row[EQUIPMENT_FACTS]?.get(field) || [];
      if (!row[field] && !note && !groups.length && field!==THERMAL) { continue; }
      var facts=note?.facts?.slice() || [], records=[];
      function take(raw,source,mark) {
        for (var part of splitDisplaySegments(raw)) {
          var token=stripSourceSegmentPrefix(part);
          if (/^(?:×|不支持|未配备|无|否)$/.test(token)) { continue; }
          var pieces=field===LEVEL || field===THERMAL || field===COOLING ?
            token.split(/\s*[／/、]\s*/) : [token];
          for (var piece of pieces) {
            var parsed=scopedValue(field,piece);
            if (parsed) { records.push({source,name:parsed.name,mark:mark || parsed.mark}); }
          }
        }
      }
      if (facts.length) { for (var f of facts) { take(f.text,f.source); } }
      else if (row[field]) { take(row[field],"归档"); }
      for (var group of groups) {
        for (var [set,mark] of [["standard","●"],["optional","○"]]) {
          for (var value of group[set]) {
            if (typeof value!=="string" || !value.trim()) { continue; }
            take(value,group.source,mark);
            facts.push({source:group.source,text:mark+" "+value,raw:group.tag+" · "+mark+" "+value});
          }
        }
      }
      if (field===THERMAL) {
        // Explicit named cooling and heating observations remain independent.
        var cooling=notes.get(COOLING);
        if (!records.some(x=>/冷却|风冷|直冷/.test(x.name)) && cooling?.terms?.length===1) {
          var method=cooling.terms[0].replace(/（选配）$/,"");
          if (/^(液冷|液态冷却|风冷|直冷|冷媒直冷|冷媒冷却)$/.test(method)) {
            take(method,COOLING,cooling.terms[0].endsWith("（选配）") ? "○" : "");
            facts.push({source:COOLING,text:method,raw:COOLING+" · "+row[COOLING]});
          }
        }
        if (!records.some(x=>/加热/.test(x.name))) {
          for (var heat of splitDisplaySegments(row["电池预加热"])) {
            var status=flagSymbol(stripSourceSegmentPrefix(heat));
            if (status==="●" || status==="○") {
              take("电池预加热","电池预加热",status);
              facts.push({source:"电池预加热",text:heat,raw:"电池预加热 · "+heat});
            }
          }
        }
      }
      if (!records.length) {
        if (row[field] && splitDisplaySegments(row[field]).every(x=>flagSymbol(stripSourceSegmentPrefix(x)))) {
          delete row[field];
        }
        continue;
      }
      var named=new Map();
      for (var item of records) {
        if (!named.has(item.name)) { named.set(item.name,new Map()); }
        var claims=named.get(item.name);
        if (!claims.has(item.mark)) { claims.set(item.mark,new Set()); }
        claims.get(item.mark).add(item.source);
      }
      // Adjacent descriptions are equivalent only on the same matched trim.
      // Retain a solitary landmark without inferring which side of the car it is on.
      var aliases=[];
      if (field==="快充接口位置" || field==="慢充接口位置") {
        for (var [coarse,precise] of [["左侧油箱位","车左后侧"],["右侧油箱位","车右后侧"],
          ["左侧翼子板","车左前侧"],["右侧翼子板","车右前侧"],["车头","车正前"],
          ["车正前","前车标后"],["车尾","后尾灯左侧面"]]) {
          if (!named.has(coarse) || !named.has(precise)) { continue; }
          var target=named.get(precise);
          named.get(coarse).forEach((providers,grade)=>{
            if (!target.has(grade)) { target.set(grade,new Set()); }
            providers.forEach(v=>target.get(grade).add(v));
          });
          aliases.push([coarse,precise]);
          named.delete(coarse);
        }
      }
      var choices=[],conflict=false;
      named.forEach(function (claims,name) {
        // An unmarked spelling cannot turn a verified option into a standard item.
        if (claims.size>1) { claims.delete(""); }
        if (claims.size>1) { conflict=true; }
        claims.forEach((sources,mark)=>choices.push({name,mark,sources:Array.from(sources)}));
      });
      choices.sort((a,b)=>Number(a.mark==="○")-Number(b.mark==="○"));
      var disputed=conflict || (valueSemantics(field)==="singleSpec" && choices.filter(x=>x.mark!=="○").length>1);
      var lines=[], values=[], terms=[];
      for (var choice of choices) {
        var optional=choice.mark==="○";
        var label=(optional ? "○ " : "")+choice.name;
        values.push(label);
        terms.push(choice.name+(optional ? "（选配）" : ""));
        lines.push((gradedEquipment(field) && !optional ? "● " : "")+label+
          (disputed ? "（"+choice.sources.join("、")+"）" : ""));
      }
      row[field]=values.join("|");
      notes.set(field,{...note,column:field,facts,scoped:true,terms,aliases,presentation:lines,
        evidence:Array.from(new Set(facts.map(f=>f.source+" · "+f.raw))),
        status:disputed ? "差异待核" : "按属性口径归并"});
    }
  }

  function optionName(field,raw) {
    var name=stripSourceSegmentPrefix(raw).normalize("NFKC").replace(/^(?:[●○◯]|标配|选装|选配)\s*/,"")
      .replace(/\((?:标配|选装|选配|暂无价格|[\d.]+元)\)$/,"").trim();
    name=stripSourceSegmentPrefix(name);
    if (field===KEY_TYPES) { name=name.replace(/^手机蓝牙钥匙$/,"蓝牙钥匙").replace(/^智能遥控钥匙$/,"遥控钥匙"); }
    if (field==="温度分区控制") { name=name.replace(/^([单双三四五六]区)空调$/,"$1"); }
    if (field==="备胎") { name=name.replace(/^仅补胎工具$/,"补胎工具"); }
    if (field==="内后视镜功能") { name=name.replace(/^流媒体后视镜$/,"流媒体"); }
    if (field==="座椅布局") { name=name.replace(/(\d)-(?=\d)/g,"$1+"); }
    if (field==="座椅材质") { name=name.replace(/^皮\/织物混搭$/,"皮织混搭"); }
    if (field==="零重力座椅") { name=name.replace(/^([主副])驾$/,"$1驾驶"); }
    if (field.includes("座椅调节方式")) { name=name.replace(/^腰部调节(?=\()/,"腰部支撑"); }
    if (field==="手机无线充电") { name=name.replace(/^第一排$/,"前排"); }
    if (field==="手机互联映射") { name=phoneLinkLabel(name); }
    if (field==="驾驶辅助影像") { name=name.replace(/(\d)度全景/g,"$1°全景"); }
    return enumSpelling(field,name);
  }

  function optionKey(field,name) {
    var key=equipmentLabelKey(optionName(field,name));
    if (field==="辅助驾驶芯片") { key=key.replace(/^1颗/,"").replace("征程加","征程"); }
    return key;
  }

  // An option may have been flattened to a parent flag or omitted entirely.
  // Only recover a named member of the same field on the matched source SKU.
  function recoverNamedOptions(row) {
    row[EQUIPMENT_FACTS]?.forEach(function (groups,field) {
      if (SCOPED_SPECS.has(field) || ENTRY_FIELDS.includes(field) || field===AUDIO_BRAND ||
          field==="导航辅助驾驶" || field===HIDDEN_HANDLE || field===ELECTRIC_HANDLE ||
          !groups.some(g=>g.optional.length) || !(categorical(field) || columnType(field)==="equipment")) { return; }
      var notes=row[AUDIT].notes, prior=notes.get(field);
      var raw=String(row[field] || ""), text=cellObservationText(field,raw,row);
      var alternatives=new Map(), reported=new Map();
      for (var group of groups) {
        for (var [kind,mark] of [["standard","●"],["optional","○"]]) {
          for (var label of group[kind]) {
            if (typeof label!=="string" || !isObservedColumnSegment(label) || flagSymbol(label) ||
                /[|<>]|^(?:暂无价格|[\d.]+元)$/.test(label) || (field==="巡航系统" && label==="定速巡航")) { continue; }
            var key=optionKey(field,label);
            if (!key) { continue; }
            if (!reported.has(key)) { reported.set(key,new Map()); }
            reported.get(key).set(mark,group.source);
            if (mark==="○") { alternatives.set(key,optionName(field,label)); }
          }
        }
      }
      if (!alternatives.size) { return; }
      var pieces=text.split(/[\n|]/).flatMap(function (part) {
        // A slash inside a named option (e.g. a USB port layout) is not
        // evidence of several independent optional features.
        if (reported.has(optionKey(field,part))) { return [part]; }
        var split=part.split(/\s+[／/]\s+/);
        return split.some(x=>reported.has(optionKey(field,x))) ? split : [part];
      });
      var present=new Set(pieces.filter(v=>/^(?:○|◯|选配|选装)/.test(stripSourceSegmentPrefix(v)))
        .map(v=>optionKey(field,v)));
      if (Array.from(alternatives.keys()).every(k=>present.has(k))) { return; }
      if (field==="辅助驾驶芯片" && row[DRIVING_ASSIST_TOPS_COLUMN] &&
          splitDisplaySegments(row[DRIVING_ASSIST_TOPS_COLUMN]).some(v=>PAIRED_DRIVING_ASSIST_TOPS.test(v))) { return; }
      var lines=new Set(), clash=false;
      for (var part of pieces) {
        var body=stripSourceSegmentPrefix(part);
        if (!body || flagSymbol(body) || isMissingColumnObservation(body)) { continue; }
        var key=optionKey(field,part);
        if (!alternatives.has(key)) { lines.add(part); continue; }
        if (reported.get(key).has("●") || /^(?:●|标配)/.test(body)) {
          clash=true;
          lines.add("● "+optionName(field,part));
        }
      }
      for (var [id,name] of alternatives) {
        if (reported.get(id).has("●")) {
          clash=true;
          lines.add("● "+name);
        }
        lines.add("○ "+name);
      }
      var presentation=enumDisplay(field,Array.from(lines).join("\n"),row).split("\n");
      var evidence=groups.flatMap(g=>g.optional.map(t=>g.source+" · "+g.tag+" · ○ "+t));
      notes.set(field,{...prior,column:field,facts:prior?.facts || [{source:"归档",text:raw,raw}],
        status:clash ? "冲突" : prior?.status || "车款分项已核实",presentation,restoredOptions:true,
        evidence:(prior?.evidence||[]).concat(evidence)});
      row[field]=presentation.join("|");
    });
  }

  // A transmission description can carry a gear count, a family and a
  // clutch subtype. Combine only non-conflicting components of one SKU.
  function oneGearbox(names) {
    var counts=new Set(), families=new Set(), clutch=new Set(), manual=false;
    for (var raw of names) {
      var name=raw.normalize("NFKC").replace(/\s+/g,"");
      name=name.replace(/^(\d{1,2})[挡档]/,(_,n)=>{counts.add(n);return "";});
      if (/^(?:固定齿比(?:变速箱)?|电动车单速变速箱)$/.test(name)) { families.add("固定齿比"); }
      else if (/^(?:湿式|干式)?双离合(?:变速箱)?(?:\(DCT\))?$/.test(name)) {
        families.add("双离合(DCT)");
        if (/^[干湿]式/.test(name)) { clutch.add(name.slice(0,2)); }
      } else if (/^(?:手自一体|自动)(?:变速箱)?(?:\(AT\))?$/.test(name)) {
        families.add("自动(AT)");
        if (name.startsWith("手自一体")) { manual=true; }
      } else if (/^(?:DHT|混合动力专用(?:变速箱)?\(DHT\))$/.test(name)) { families.add("混合动力专用(DHT)"); }
      else if (/^(?:E-CVT无级变速|电子无级变速(?:箱)?\(E-CVT\))$/.test(name)) { families.add("电子无级变速(E-CVT)"); }
      else if (/^(?:CVT无级变速|无级变速(?:箱)?\(CVT\))$/.test(name)) { families.add("无级变速(CVT)"); }
      else { return ""; }
    }
    if (families.size!==1 || counts.size>1 || clutch.size>1) { return ""; }
    if (names.includes("电动车单速变速箱")) { counts.add("1"); }
    if (counts.size>1) { return ""; }
    return (counts.size ? [...counts][0]+"挡" : "")+([...clutch][0] || "")+
      (manual ? "手自一体(AT)" : [...families][0]);
  }

  function reconcileSingleSpecs(row) {
    for (var field of state.config?.valueSemantics?.singleSpec || []) {
      var raw=row[field];
      if (SCOPED_SPECS.has(field) || typeof raw!=="string" || !raw.includes("|")) { continue; }
      var note=row[AUDIT].notes.get(field);
      if (note?.presentation || /[○◯]|选装|选配/.test(markedEquipment(field,raw,row))) { continue; }
      var names=Array.from(new Set(columnObservedTerms(raw).map(v=>v.replace(/^●\s*/,""))
        .filter(v=>!flagSymbol(v))));
      if (names.length<2) { continue; }
      var resolved=field==="变速箱类型" ? oneGearbox(names) : "";
      if (field==="后排座椅放倒" && names.every(v=>/^(?:整体|整排)放倒$/.test(v))) { resolved="整体放倒"; }
      var levels=MORE_SPECIFIC[enumGroup(field)];
      if (levels) {
        var normalized=names.map(v=>field==="环保标准" ? v.replace(/^国六$/,"国VI").replace(/^国五$/,"国V").replace(/^国四$/,"国IV").replace(/^国三$/,"国III") : v);
        resolved=normalized.find(v=>normalized.every(other=>other===v || levels[v]?.includes(other))) || resolved;
      }
      var facts=note?.facts || names.map(text=>({source:"归档",text,raw:text}));
      var change={...note,column:field,facts,evidence:Array.from(new Set(facts.map(f=>f.source+" · "+f.raw)))};
      if (resolved) {
        change.status="同一规格的不同详略";
        change.aliases=names.map(name=>[name,resolved]);
        row[field]=resolved;
      } else {
        change.status=flagged(note) ? note.status : "差异待核";
        change.presentation=names.map(name=>{
          var sources=Array.from(new Set(facts.filter(f=>f.text===name).map(f=>f.source)));
          return name+(sources.length ? "（"+sources.join("、")+"）" : "");
        });
      }
      row[AUDIT].notes.set(field,change);
    }
  }

  // Separators are a display convention, not evidence of an option.
  // The current table has room for about thirteen full-width glyphs.
  var CELL_LINE_PX = 169;
  var STACKED_EQUIPMENT = new Set([
    "电动机型号","前电机型号","后电机型号","电动机品牌","前电动机品牌","后电动机品牌",
    "电机类型","辅助驾驶芯片","车载智能芯片","激光雷达型号","激光雷达品牌","导航辅助驾驶",
    "前排安全气囊","侧安全气囊","侧安全气帘","膝部气囊","驻车雷达","电动车窗","座椅电动调节","前/后扶手",
    "超声波雷达","UWB雷达","主动安全预警系统","外后视镜功能","内后视镜功能","电子外后视镜功能",
    "安全带未系提醒","无钥匙进入范围","驻车制动类型","空调控制方式","发动机型号","中控屏幕类型","后排液晶屏幕类型",
    "主座椅调节方式","副座椅调节方式","第二排座椅调节","第三排座椅调节","主驾座椅整体调节",
    "副驾座椅整体调节","第二排座椅整体调节","主驾座椅局部调节","副驾座椅局部调节",
    "前排座椅功能","第二排座椅功能","第三排座椅功能","座椅记忆","驾驶模式切换","驾驶模式选择",
    "远程控制","手机App远程控制","远程控制功能","语音识别控制系统","手机互联映射",
    "方向盘功能","大灯功能","特色掉头技术","USB/Type-C接口数量","USB/Type-C最大充电功率","源车型名称"
  ]);

  function keepInlineSlash(column, left, right) {
    if (/^(?:车型名称|车身结构|座位数\(个\)|座椅布局|零整比来源明细)$/.test(column)) { return true; }
    if (/(?:NFC|手表|USB|车况查询|车辆定位|预约保养|永磁|感应|交流|加热|标准|ECO|自定义|经济|非营运|终身质保|不限年限)$/i.test(left) &&
        /^(?:RFID|手环|Type-C|诊断|寻车|维修|同步|异步|制冷|舒适|经济|个性化|标准|非营运|(?:不限)?里程)/i.test(right)) { return true; }
    if (/(?:kWh|km|万|元|[元兆千]?瓦|L|N·m)$/i.test(left) && /^(?:100km|h\b|秒|公里|年|km\b|rpm)/i.test(right)) { return true; }
    if (/\d$/.test(left) && /^\d/.test(right) && !/电机型号|电动机型号|电机品牌|电动机品牌/.test(column)) { return true; }
    if (/质保|保修/.test(column) && !/^(?:\d+年|终身质保|不限年限)/.test(right)) { return true; }
    return false;
  }

  function displayParts(column, value) {
    var list = STACKED_EQUIPMENT.has(column) || LIST_DISPLAY.has(column);
    var long = visualTextWidthPx(value) > CELL_LINE_PX;
    if (!list && !long && !/[●○]/.test(value)) { return [value]; }
    if (/^(?:车型名称|官方指导价|上市时间|经销商参考价)$/.test(column) ||
        TIRE_SPEC_COLUMNS.has(column) || CYCLE_MEASUREMENT_COLUMNS.has(column) ||
        /https?:\/\//.test(value)) { return [value]; }
    var text = value;
    if (column === "电机类型") {
      text = text.replace(/(同步|异步)\s*(?=后)/g,"$1、");
    }
    var parts = [], start = 0, depth = 0;
    for (var i=0; i<text.length; i++) {
      var ch = text[i];
      if ("（(【[「《".includes(ch)) { depth++; continue; }
      if ("）)】]」》".includes(ch)) { depth = Math.max(0,depth-1); continue; }
      if (depth) { continue; }
      if (!"/／、;；，,|".includes(ch)) { continue; }
      var left = text.slice(start,i).trim(), right = text.slice(i+1).trim();
      if (!left || !right) { continue; }
      if (ch === "/" || ch === "／") {
        if (keepInlineSlash(column,left,right)) { continue; }
        var spaced = /\s/.test(text[i-1]) || /\s/.test(text[i+1]);
        var positional = /^(前|后|主|副|侧|左|右)/.test(right) && /[●○×－—-]|\d+个|同步|异步/.test(left);
        var named = /电机型号|电动机型号|电机品牌|电动机品牌|电芯品牌|钥匙|影像|座椅功能|后视镜功能|驾驶路段|巡航系统/.test(column);
        if (!spaced && !positional && !named && !/^[●○]/.test(right)) { continue; }
      } else if (ch === "," || ch === "，") {
        if (!long || /唤醒词|颜色|名称|质保|保修|闪充/.test(column) ||
            (/\d$/.test(left) && /^\d/.test(right))) { continue; }
      }
      parts.push(left);
      start = i+1;
    }
    if (depth) { return [value]; }
    parts.push(text.slice(start).trim());
    return parts;
  }

  function layoutCell(column, text) {
    if (LIST_DISPLAY.has(column)) { return displayList(column,text); }
    if (!/[\/／、;；，,|]/.test(text) && column !== "电机类型") { return text; }
    return text.split("\n").map(line => displayParts(column,line).join("\n")).join("\n");
  }

  function displayList(column, value) {
    var seen = new Set();
    splitDisplaySegments(value).forEach(function (segment) {
      var source = /^(汽车之家|懂车帝|易车)[:：]/.exec(segment);
      splitEquipmentList(column,stripSourceSegmentPrefix(segment)).forEach(function (term) {
        seen.add((source ? source[0] : "") + term);
      });
    });
    if (column === THERMAL && seen.size === 1 && /^(?:支持|标配|●|○)$/.test(value)) {
      return (value === "○" ? "○" : "●") + " 方式未注明";
    }
    return Array.from(seen).join("\n");
  }

  function equipmentDisplayText(column, text, row) {
    text = text.replace(/(?:○|选装|选配)\s*暂无价格(?=$|[|\n])/g, "○");
    text = layoutCell(column, text);
    if (column === DRIVING_ASSIST_TOPS_COLUMN && /^\d+(?:\s*[/／]\s*\d+)+$/.test(text)) {
      return text.split(/\s*[/／]\s*/).map(v => v + " TOPS").join("\n");
    }
    // Keep the verified pair in the underlying row for numeric filters and exports.
    if (column === "辅助驾驶芯片" && row) {
      var pairs = splitDisplaySegments(row[DRIVING_ASSIST_TOPS_COLUMN]);
      if (pairs.length && pairs.every(function (part) { return PAIRED_DRIVING_ASSIST_TOPS.test(part); })) {
        text = pairs.map(function (part) {
          var match = PAIRED_DRIVING_ASSIST_TOPS.exec(part);
          return match[1] + " " + match[2];
        }).join("|");
      }
    }
    if (!/[○●]|选配|选装|标配/.test(text)) { return text; }
    var regular = [], optional = [];
    text.replace(/&nbsp;/gi, " ").split(/\s*(?:\||\n|[／/](?=\s*(?:前|后|主|副)?(?:[●○]|选[装配](?=\s|[:：]|$)))| +(?=[●○]))\s*/).forEach(function (part) {
      if (!part) { return; }
      var pair = column === DRIVING_ASSIST_TOPS_COLUMN && PAIRED_DRIVING_ASSIST_TOPS.exec(part);
      if (pair) { part = pair[1] + " " + pair[3] + " TOPS"; }
      var source = /^(?:汽车之家|懂车帝|易车)\s*[:：]\s*/.exec(part);
      var body = part.slice(source ? source[0].length : 0);
      var marker = /^(前|后|主|副)?(●|○|标配|选配|选装)(?:\s*[:：]\s*|\s+|(?=[●○])|$)/.exec(body)
        || /^(前|后|主|副)?(●|○)/.exec(body);
      var suffix = /[（(](标配|选装|选配)[）)]$/.exec(body);
      var line = part, bucket = regular;
      if (marker || suffix) {
        var option = /^(○|选配|选装)$/.test(suffix ? suffix[1] : marker[2]);
        if (option) { bucket = optional; }
        var value = body.slice(marker ? marker[0].length : 0, suffix ? suffix.index : undefined).trim();
        if (/^(?:选配|选装|标配)$/.test(value)) { value = ""; }
        line = ((option ? "○ " : "● ") + (source ? source[0] : "") +
          (marker && marker[1] || "") + value).trim();
      }
      if (bucket.indexOf(line) < 0) { bucket.push(line); }
    });
    return optional.length || regular.some(function (line) { return line.startsWith("●"); })
      ? regular.concat(optional).join("\n") : text;
  }

  function renderEquipmentText(element, text) {
    if (!/(?:^|\n)(?:(?:汽车之家|易车|懂车帝|来源未细分)[:：])?○/.test(text)) {
      element.textContent=text;
      return;
    }
    text.split("\n").forEach(function (line) {
      var entry = document.createElement("span");
      entry.className = "equipment-line"+(stripSourceSegmentPrefix(line).startsWith("○") ? " equipment-optional" : "");
      entry.textContent = line;
      element.appendChild(entry);
    });
  }

  var TRIM_PROOF=Symbol("trimProof");
  var SPEC_KEYS=["前轮胎规格","后轮胎规格","摄像头数量","毫米波雷达数量","超声波雷达数量","车内摄像头数量"];

  function reconcileEquipment(rows) {
    var sheets=new Map();
    reviewedRules("trimEquipment").forEach(function (sheet) {
      if (!/^[0-9a-f]{64}$/.test(sheet.sha256) || !/^\d{4}-\d\d-\d\d$/.test(sheet.snapshotDate) ||
          !Array.isArray(sheet.trims)) { return; }
      sheet.trims.forEach(function (item) {
        if (Array.isArray(item) && /^\d+$/.test(item[0])) {
          sheets.set(item[0],sheets.has(item[0]) ? null : {sheet,item});
        }
      });
    });
    var owners=CarsCore.uniqueIndex(rows.flatMap(row=>(row[SKU_SOURCE_LINKS] || [])
      .filter(link=>link.source==="汽车之家" && sheets.get(link.id))
      .map(link=>({link,row}))),entry=>entry.link.id);
    var verified=new Map();
    owners.forEach(function (entry,id) {
      if (!entry) { return; }
      var {sheet,item}=sheets.get(id), row=entry.row, year=/^(20\d\d)款/.exec(item[1]);
      if (!year || year[1]!==modelYear(row) || row["车系"]!==sheet.series ||
          !priceSegment(item[2]) || priceSegment(item[2])!==priceSegment(row["官方指导价"]) ||
          flagged(row[AUDIT].notes.get("官方指导价")) || verified.has(row)) { return; }
      verified.set(row,{sheet,item,url:entry.link.url});
    });
    rows.forEach(function (row) {
      var snapshot=verified.get(row);
      SPEC_KEYS.forEach(function (field,index) {
        var fresh=snapshot && snapshot.item[index+3];
        if (!Array.isArray(fresh) || (row[MARKET]||[]).some(e=>e.source==="汽车之家" &&
            e.date>snapshot.sheet.snapshotDate && e.field===field)) { fresh=[]; }
        var newer=(row[EQUIPMENT_FACTS]?.get(field) || []).find(f=>f.source==="汽车之家" &&
          /^aws-raw-\d{8}T\d{6}Z$/.test(f.tag) &&
          (!snapshot || f.tag.slice(8,16)>snapshot.sheet.snapshotDate.replace(/-/g,"")));
        if (newer) {
          fresh=newer.standard.map(s=>"●"+s).concat(newer.optional.map(s=>"○"+s))
            .map(s=>s.replace(/(?:颗|个)$/,""));
        }
        var ref=newer ? (row[SKU_SOURCE_LINKS] || []).find(s=>s.source==="汽车之家") : snapshot;
        if (index<2) { reconcileTyres(row,field,fresh,ref); }
        else { reconcileCount(row,field,fresh,ref); }
      });
    });
  }

  function reconcileTyres(row,field,fresh,snapshot) {
    var book=new Map(), proof=row[TRIM_PROOF];
    function include(term,origin) {
      var s=stripSourceSegmentPrefix(term).replace(/[\u2060\u200B]/g,"").trim();
      var match=/^([●○◯]?)\s*(\d{3})[／/](\d\d)\s*\/?\s*(Z?R\s*\d\d)$/i.exec(s);
      if (!match) { return false; }
      var size=match[2]+"/"+match[3]+" "+match[4].replace(/\s/g,"").toUpperCase();
      if (!book.has(size)) { book.set(size,new Map()); }
      if (match[1]) { book.get(size).set(match[1]==="●" ? "●" : "○",origin); }
      return true;
    }
    var original=unreported(row[field]) ? [] : tireDisplayText(String(row[field])).split("\n");
    if (!original.every(s=>include(s,"归档"))) { return; }
    for (var entry of row[AUDIT].notes.get(field)?.facts || []) {
      tireDisplayText(entry.text).split("\n").forEach(v=>include(v,entry.source));
    }
    for (var fact of row[EQUIPMENT_FACTS]?.get(field) || []) {
      fact.standard.forEach(name=>include("●"+name,fact.source));
      fact.optional.forEach(name=>include("○"+name,fact.source));
    }
    fresh.forEach(s=>include(s,"汽车之家"));
    for (var [name,mark] of Object.entries(proof?.trim.tyres?.[field] || {})) {
      if (mark==="○" || mark==="●") { include(mark+name,"配置表"); }
    }
    if (!book.size) { return; }
    var lines=[], conflict=false, values=[], ungraded=[];
    book.forEach(function (marks,size) {
      // Keep alternative fitments verbatim: size order alone is not an option code.
      if (!marks.size) { ungraded.push(size); values.push(size); }
      if (marks.size>1) { conflict=true; }
      marks.forEach(function (origin,mark) {
        lines.push(mark+" "+size+(marks.size>1 ? "（"+origin+"）" : ""));
        values.push(mark+" "+size);
      });
    });
    lines.sort((a,b)=>"●○".indexOf(a[0])-"●○".indexOf(b[0]));
    lines.push(...ungraded);
    var notes=row[AUDIT].notes, note=notes.get(field) || {column:field,facts:[]};
    if (book.size>1 && ungraded.length) {
      note.comparison="● 标配，○ 选配，？ 表示参数表列出该尺寸但没有标明配置等级";
    }
    if (conflict) {
      note.status="冲突";
      // The same size may have different grades at different providers.
      book.forEach((marks,size)=>{ if (marks.size>1) {
        marks.forEach((source,mark)=>note.facts.push({source,text:mark+" "+size,raw:mark+" "+size}));
      } });
    }
    note.presentation=lines;
    note.evidence=[fresh.length && snapshot?.url,proof?.trim.tyres?.[field] && proof.url].filter(Boolean);
    notes.set(field,note);
    row[field]=values.join("|");
  }

  // Keep camera totals, exterior and cabin counts separate. A mix of counts in
  // one legacy feed is not independent votes or proof of an optional package.
  // The wide archive sometimes retained every value offered for the series.
  // Resolve only against a separately captured reading for this exact, unique SKU.
  var DIRECT_COUNTS=new Set(["摄像头数量","车内摄像头数量","车外摄像头数量","超声波雷达数量",
    "毫米波雷达数量","激光雷达数量","扬声器数量"]);
  // A raw choice list can lose its grades in the numeric projection. Only one
  // original field on one SKU can establish a standard/option pair. Keep both
  // sets of facts when a different provider reports a conflicting count.
  function auditSensorOptions(row, notes, items) {
    for (var field of ["摄像头数量",...SENSOR_COUNT_FIELDS]) {
      var column=field==="摄像头数量" ? field : field+"(个)";
      var aliases=column===field ? [field] : [column,field];
      var facts=aliases.flatMap(k=>notes.get(k)?.facts || []);
      if (!facts.some(f=>/^(?:○|◯|选[装配])\s*\d/.test(f.text))) { continue; }
      // A single source can use "8|○ 12个" for the base and optional counts.
      // Require the full set in that original field. Do not borrow the missing
      // grade from another row, an unselected list or a source-qualified token.
      var ungraded=new Set(facts.filter(f=>/^\d/.test(f.text)).map(f=>trimTerm(field,f.text)));
      var implicit=ungraded.size===1 && items.some(item=>atomicSources(item["数据来源"]).length===1 &&
        aliases.some(k=>{
          var terms=splitDisplaySegments(item[k]);
          return terms.length>1 && terms.filter(v=>/^\d/.test(v)).length===1 &&
            terms.every(v=>/^(?:○|◯|选[配装])?\s*\d/.test(v) && trimTerm(field,v));
        }));
      if (!implicit && !facts.some(f=>/^(?:●|标配)\s*\d/.test(f.text)) && ungraded.size<2) { continue; }
      var all=new Set(facts.map(f=>trimTerm(field,f.text)));
      if (all.has("")) { continue; }
      var values=aliases.flatMap(k=>splitDisplaySegments(row[k]))
        .map(v=>trimTerm(field,stripSourceSegmentPrefix(v)));
      if (values.some(v=>!all.has(v))) { continue; }
      var standard=new Set(), optional=new Set(), unmarked=new Map();
      for (var fact of facts) {
        var number=trimTerm(field,fact.text);
        if (/^(?:●|标配)/.test(fact.text)) { standard.add(number); }
        else if (/^(?:○|◯|选[装配])/.test(fact.text)) { optional.add(number); }
        else {
          if (!unmarked.has(fact.source)) { unmarked.set(fact.source,new Set()); }
          unmarked.get(fact.source).add(number);
        }
      }
      if (implicit) { standard.add(ungraded.values().next().value); }
      var first=standard.values().next().value;
      var confirmed=standard.size===1 && !optional.has(first) && all.size===1+optional.size &&
        Array.from(unmarked.values()).every(v=>v.has(first)) &&
        items.some(item=>aliases.some(k=>{
          var parts=splitDisplaySegments(item[k]);
          if (!parts.length || !parts.every(v=>/^(?:●|○|◯|标配|选[配装])\s*\d/.test(v) ||
              (implicit && atomicSources(item["数据来源"]).length===1 && /^\d/.test(v)))) { return false; }
          var set=new Set(parts.map(v=>trimTerm(field,v)));
          return set.size===all.size && Array.from(all).every(v=>set.has(v));
        }));
      var note={column,facts,status:"差异待核"};
      var ordered=[first,...optional];
      if (confirmed) {
        note.sensorGrades=ordered;
      }
      if (column!==field) { delete row[field]; notes.delete(field); }
      row[column]=(confirmed ? ordered : Array.from(all)).join("|");
      notes.set(column,note);
    }
  }

  function trimTerm(field, value) {
    var text=String(value || "").trim().replace(/^(?:●|○|◯|标配|选配|选装)\s*/,"");
    if (field==="备胎") {
      if (/^(?:无|无备胎)$/.test(text)) { return "无备胎"; }
      if (/^(?:仅)?补胎工具$/.test(text)) { return "仅补胎工具"; }
      return /^(?:非?全尺寸)(?:备胎)?$/.test(text) ? text.replace(/备胎$/,"") : "";
    }
    var number=/^(0|[1-9]\d?)(?:\.0+)?\s*(个|颗|只|喇叭|扬声器)?$/.exec(text);
    if (!number || Number(number[1])>=80 ||
        (field!=="扬声器数量" && /只|喇叭|扬声器/.test(number[2]))) { return ""; }
    return number[1];
  }

  function trimReading(field, data, source) {
    if (!Array.isArray(data) || data.length!==3 || !/^aws-raw-20\d{6}T\d{6}Z$/.test(data[0]) ||
        typeof data[1]!=="string" || !Array.isArray(data[2]) || data[2].length>10) { return null; }
    var [tag,standard,optional]=data, terms=[standard,...optional];
    if (new Set(terms).size!==terms.length || !terms.every(v=>v && typeof v==="string" && trimTerm(field,v)===v)) { return null; }
    return {source,tag,standard,optional};
  }

  function reconcileTrimReading(row, column, note, readings) {
    if (!flagged(note) || note.official || note.alternatives || !readings.length) { return; }
    note.trimReadings=readings;
    var field=column.replace(/\(个\)$/,"");
    var primary=new Set(readings.map(r=>r.standard)), optional=new Set(readings.flatMap(r=>r.optional));
    // A repair kit adds detail to "no spare". Neither implies a full-size or temporary spare.
    if (field==="备胎" && primary.has("仅补胎工具")) { primary.delete("无备胎"); }
    if (primary.size!==1) { return; }
    var standard=primary.values().next().value;
    if (optional.has(standard)) { return; }
    var allowed=new Set([standard,...optional]), providers=new Map();
    for (var fact of note.facts) {
      var raw=String(fact.text || "").trim();
      // A bullet on its own can refer to the selected "no spare" subitem.
      // It does not assert that the vehicle carries a wheel.
      if (raw==="●" && field==="备胎" && ["易车","来源未细分"].includes(fact.source)) { continue; }
      var terms=raw.split(/\s+[／/]\s+/);
      for (var part of terms) {
        var term=trimTerm(field,part);
        if (!term) { return; }
        if (field==="备胎" && term==="无备胎" && standard==="仅补胎工具") { term=standard; }
        if (/^(?:○|◯|选[配装])/.test(part) && !optional.has(term)) { return; }
        if (/^(?:●|标配)/.test(part) && term!==standard) { return; }
        if (!providers.has(fact.source)) { providers.set(fact.source,new Set()); }
        providers.get(fact.source).add(term);
      }
    }
    if (!providers.size) { return; }
    for (var [source,terms] of providers) {
      // Never outvote a different singleton, or transfer a grade to an
      // unrelated reading. Unknown-source alternatives must all be covered.
      if (!terms.has(standard)) { return; }
      if (Array.from(terms).every(v=>allowed.has(v))) { continue; }
      var sameSource=readings.some(r=>r.source===source);
      var corroborated=Array.from(providers).some(([provider,values])=>
        provider!=="来源未细分" && values.size===1 && values.has(standard) &&
        readings.some(r=>r.source===provider));
      if (!sameSource && !corroborated) { return; }
    }
    var values=[standard,...optional];
    note.resolution={kind:"trim",previous:row[column],priorStatus:note.status,value:values.join("|")};
    note.status="车款原始配置已核对";
    note.namedOptions=field!=="备胎" && optional.size>0;
    note.presentation=optional.size ? ["● "+standard,...Array.from(optional,v=>"○ "+v)] : [standard];
    row[column]=values.join("|");
  }

  var SENSOR_INPUTS=Symbol("sensorInputs");
  var LEGACY_TOTALS=["摄像头数量","超声波雷达数量","毫米波雷达数量"];

  // Keep packet boundaries until the final trim and its independent readings
  // are known. An unassigned single reading must never join a list of choices.
  function rememberSensorInputs(row, items) {
    for (var field of LEGACY_TOTALS) {
      var keys=[field,field+"(个)"];
      if (items.some(item=>keys.some(k=>/待查\s*\|/.test(item[k])))) {
        row[SENSOR_INPUTS]=items;
        return;
      }
    }
  }

  function sensorPackets(items,field,owner,reading) {
    var choices=[], direct=false, allowed=[reading.standard,...reading.optional];
    for (var item of items) {
      var origins=atomicSources(item["数据来源"]);
      for (var key of [field,field+"(个)"]) {
        var packets=[], packet=null;
        for (var part of splitDisplaySegments(item[key])) {
          var prefix=/^(汽车之家|懂车帝|易车)\s*[:：]/.exec(part);
          if (!packet || prefix) {
            packet={source:prefix?.[1],parts:[]};
            packets.push(packet);
          }
          packet.parts.push(stripSourceSegmentPrefix(part));
        }
        for (var {source,parts} of packets) {
          if (parts.length===1 && /^(?:待查|未知|-|—)$/.test(parts[0])) { continue; }
          if (parts[0]==="待查") {
            var group=parts.slice(1);
            if ((source ? source!=="懂车帝" : !origins.includes("懂车帝")) ||
                group.length<2 || group.length>32 || new Set(group).size!==group.length ||
                !group.every(v=>/^(?:[1-9]|[1-7]\d)$/.test(v)) || !allowed.every(v=>group.includes(v))) { return; }
            choices.push(group);
            continue;
          }
          var seen=new Set(), standard=false;
          for (var v of parts) {
            var n=trimTerm(field,v), optional=/^(?:○|◯|选[装配])/.test(v);
            if (!n || (optional ? !reading.optional.includes(n) : n!==reading.standard)) { return; }
            if (!optional) { standard=true; }
            seen.add(n);
          }
          if (standard && allowed.every(n=>seen.has(n)) && (!source || source==="汽车之家") &&
              origins.includes("汽车之家") && !seriesOnlySources(item["数据来源"]).has("汽车之家") &&
              skuSourceLinks(item).some(l=>l.source==="汽车之家" && l.id===owner.id)) { direct=true; }
        }
      }
    }
    // A bare list without 待查, a second single count or an unverified
    // optional value above is a live disagreement, not a series header.
    if (direct && choices.length) { return choices; }
  }

  function resolveSensorPackets(row, owner, field, tables) {
    var column=field==="摄像头数量" ? field : field+"(个)", audit=row[AUDIT].notes;
    var note=audit.get(column);
    if (!flagged(note) || note.official || note.alternatives || note.resolution ||
        flagged(audit.get("官方指导价")) || flagged(audit.get("能源类型"))) { return; }
    var key=marketKey(row,owner.source,owner.id), snapshot=state.equipmentSnapshot || {};
    var reports=note.trimReadings || [];
    var reading=reports.find(r=>r.source==="汽车之家"), archived;
    if (!reading) {
      // A malformed, newer or ambiguous current observation cannot be replaced
      // by a historical table. Bind the table to the exact trim and MSRP.
      if (state.marketFeed?.[key]?.trimReadings?.[field] || snapshot.trimReadings?.records?.[key]?.[field]
          || row[EQUIPMENT_FACTS]?.get(field)?.length) { return; }
      archived=tables.get(owner.id);
      if (!archived || !/^[a-f0-9]{64}$/.test(archived.sha256) || !/^[1-9]\d*$/.test(archived.seriesId) ||
          archived.brand!==row["品牌"] || archived.series!==row["车系"] || archived.year!==modelYear(row) ||
          !archived.name || cleanText(archived.name)!==cleanText(row["车型名称"]) ||
          !priceSegment(archived.price) || priceSegment(archived.price)!==priceSegment(row["官方指导价"])) { return; }
      var amount=archived.counts?.[field];
      if (typeof amount!=="string" || !/^(?:[1-9]|[1-7]\d)$/.test(amount)) { return; }
      reading={standard:amount,optional:[]};
    }
    if (reports.some(r=>r.standard!==reading.standard ||
        r.optional.some(n=>!reading.optional.includes(n)))) { return; }
    var lists=sensorPackets(row[SENSOR_INPUTS],field,owner,reading);
    if (!lists) { return; }
    var values=[reading.standard,...reading.optional];
    var covered=new Set(values.concat(...lists));
    if (!note.facts.every(f=>covered.has(trimTerm(field,f.text))) ||
        !splitDisplaySegments(row[column]).every(v=>covered.has(trimTerm(field,stripSourceSegmentPrefix(v))))) { return; }
    note.resolution={kind:"sensor",priorStatus:note.status,previous:row[column],value:values.join("|"),
      lists,sourceId:owner.id,archive:archived?.sha256,tag:reading.tag};
    note.status="车款数量与历史候选已核对";
    note.namedOptions=values.length>1;
    note.presentation=note.namedOptions ? values.map((v,i)=>(i ? "○ " : "● ")+v) : values;
    row[column]=note.resolution.value;
  }

  // The year catalogue identifies trim versions, not just series. Do not use a
  // price alone, or collapse drive, trim suffixes, packages or battery ranges.
  function historicalVersion(brand,series,year,title,price) {
    var text=cleanText(title), amount=evidencePrice(price);
    if (!text || !amount || !/^20\d\d$/.test(year)) { return ""; }
    var model=cleanText(series);
    if (text.startsWith(model+year+"款")) { text=text.slice(model.length); }
    if (text.startsWith(year+"款")) { text=text.slice(5); }
    if (/20\d\d款|停产|停售|预售/.test(text)) { return ""; }
    // Only the explicit hybrid + displacement + transmission + drive pattern.
    // Bare gasoline, PHEV, another displacement or trim suffix stays distinct.
    text=text.replace(/^(?:智能电混双擎|油电混合)(\d\.\dl)e-cvt(?=两驱|四驱)/,"$1hev");
    text=text.replace(/^(\d{3,4})版$/,"$1");
    return text && JSON.stringify([brand,series,year,text,amount]);
  }

  function historicalCount(row, link, table, field, values) {
    if (!DIRECT_COUNTS.has(field) || !Array.isArray(values) || !values.length || values.length>10 ||
        !values.every(v=>typeof v==="string" && /^[1-9]\d?$/.test(v) && +v<80) ||
        new Set(values).size!==values.length) { return false; }
    var col=SENSOR_COUNT_FIELDS.includes(field) ? field+"(个)" : field;
    var notes=row[AUDIT].notes, old=notes.get(col), key=marketKey(row,"汽车之家",link.id);
    if (old?.official || old?.alternatives || old?.resolution || old?.namedOptions ||
        row[TRIM_PROOF]?.trim?.values?.[field] || row[EQUIPMENT_FACTS]?.get(field)?.length ||
        (!table.tag && state.marketFeed?.[key]?.trimReadings?.[field]) || old?.trimReadings?.length) { return false; }
    var items=row[YEAR_INPUTS], groups=items.flatMap(x=>x[UNMARKED_GROUPS] || [])
      .concat(row[UNSELECTED_COUNTS] || []).filter(g=>g.field===field);
    var dcd=(row[SKU_SOURCE_LINKS] || []).find(l=>l.source==="懂车帝");
    var proof=groups.find(g=>g.id===dcd?.id);
    if (table.tag && !proof) { return false; }
    var prior=row[col], single=singleCleanSensorCount(prior);
    var readings=values.map((v,i)=>(i ? "○ " : "● ")+v);
    // A confirmed scalar can differ even when a legacy sibling had no
    // usable counts. Do not let the incomplete sibling hide the disagreement.
    if (single && single!==values[0] && !flagged(old)) {
      var baseFacts=old?.facts?.slice() || [];
      if (!baseFacts.length) { baseFacts.push({source:"已存记录",text:single,raw:String(prior)}); }
      baseFacts.push({source:"汽车之家",text:readings.join(" / "),raw:table.sha256});
      notes.set(col,{...old,column:col,facts:baseFacts,status:"差异待核",
        presentation:["已存记录："+single,...readings.map(v=>"汽车之家："+v)]});
      return true;
    }
    var expected=proof && new Set(proof.choices || proof.raw.split("|").filter(s=>s!=="待查"));
    var facts=[], selected=new Set(), contradict=false, matched=false;
    for (var item of items) {
      for (var name of new Set([field,col])) {
        var raw=item[name];
        if (raw==null || /^(?:待查|-|—|)$/.test(String(raw))) { continue; }
        var parts=splitDisplaySegments(raw);
        var origins=atomicSources(item["数据来源"]);
        var source=origins.length===1 ? origins[0] : "来源未细分";
        if (expected && (name===field || proof.detached) && origins.includes("懂车帝") &&
            parts.length===expected.size && new Set(parts).size===expected.size &&
            parts.every(v=>expected.has(v))) {
          if (proof.detached && !skuSourceLinks(item).some(l=>
              l.source==="懂车帝" && l.id===dcd.id || l.source==="汽车之家" && l.id===link.id)) { return false; }
          matched=true;
          facts.push({source,text:String(raw),raw:name+" · "+raw});
          continue;
        }
        for (var part of parts) {
          var value=stripSourceSegmentPrefix(part), amount=trimTerm(field,value);
          if (!amount) { return false; }
          var marked=/^(?:○|◯|选装|选配)/.test(value);
          if ((marked && !values.slice(1).includes(amount)) ||
              (/^(?:●|标配)/.test(value) && amount!==values[0])) { return false; }
          if (!values.includes(amount) || (!marked && parts.length===1 && amount!==values[0])) {
            contradict=true;
          }
          selected.add(amount);
          facts.push({source,text:value,raw:name+" · "+part});
        }
      }
    }
    if (contradict || (proof?.detached && !matched)) { return false; }
    if (proof && !values.every(n=>expected.has(n)) && !selected.size) {
      // Keep the discrepancy and the independent value together. The supplier
      // did not select any of the alternatives, so do not infer an option.
      if (!flagged(old)) { return false; }
      old.comparison="汽车之家车款读数不在已留存的未选候选中，需核对数量口径";
      old.presentation=["懂车帝备选："+Array.from(expected).join(" / "),
        ...readings.map(v=>"汽车之家："+v)];
      old.facts.push({source:"汽车之家",text:readings.join(" / "),raw:table.sha256});
      return true;
    }
    var note={...old,column:col,facts:old?.facts?.slice() || facts};
    if (!proof && (values.length===1 || selected.size!==values.length)) { return false; }
    if (values.length>1 && selected.size && !selected.has(values[0])) { return false; }
    note.resolution={kind:"historical",priorStatus:note.status,previous:prior,value:values.join("|"),
      sourceId:link.id,archive:table.sha256,checked:table.checked,tag:table.tag,unselected:proof};
    note.status="历史车款配置已核对";
    note.namedOptions=values.length>1;
    note.presentation=note.namedOptions ? readings : values;
    row[col]=note.resolution.value;
    notes.set(col,note);
    return true;
  }

  // When a version label omits a unit or the two-wheel-drive qualifier,
  // require independent physical measurements as well as a unique version.
  function historyAlias(key) {
    if (!key) { return ""; }
    var parts=JSON.parse(key);
    parts[3]=parts[3].replace(/^(\d{3,4})km(?=[a-z\u4e00-\u9fff])/,"$1")
      .replace(/^(\d\.\d[lt])两驱/,"$1");
    return JSON.stringify(parts);
  }

  function checkedHistoricalAlias(row,t) {
    var inputs=t.anchors, matches=0;
    if (!inputs || !inputs["能源类型"] || inputs["能源类型"]!==skuEnergy(row)) { return false; }
    for (var k of ["长(mm)","轴距(mm)","整备质量(kg)"]) {
      if (!inputs[k] || !isObservedColumnSegment(row[k])) { continue; }
      if (flagged(row[AUDIT].notes.get(k)) || !/^[1-9]\d{2,3}$/.test(inputs[k]) ||
          String(row[k])!==inputs[k]) { return false; }
      matches++;
    }
    if (/两驱/.test(row["车型名称"]+t.name) && !["fwd","rwd"].includes(driveClassOf(row["驱动方式"]))) { return false; }
    return matches>=2;
  }

  // A processed batch carries the title and MSRP that accompanied its
  // readings. Never borrow a missing quantity from a different batch.
  function observedTrimTables(feed) {
    var tables=[];
    for (var [key,record] of Object.entries(feed || {})) {
      if (!key.startsWith("汽车之家|") || !Array.isArray(record?.trimIdentity) ||
          record.trimIdentity.length!==5) { continue; }
      var parts=key.split("|"), [tag,seriesId,name,price,sha256]=record.trimIdentity;
      if (parts.length!==5 || !parts[2] || !parts[3] || typeof name!=="string" ||
          /[<>|\r\n]/.test(name) || name.length>160 || !evidencePrice(price)) { continue; }
      var time=/^aws-raw-(20\d\d)(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(tag);
      if (!time) { continue; }
      var checked=Date.parse(time[1]+"-"+time[2]+"-"+time[3]+"T"+time[4]+":"+time[5]+":"+time[6]+"Z")/1000;
      if (!Number.isInteger(checked) || checked>Date.now()/1000+300) { continue; }
      var counts={};
      for (var field of LEGACY_TOTALS) {
        var fact=trimReading(field,record.trimReadings?.[field],"汽车之家");
        if (fact?.tag===tag) { counts[field]=[fact.standard,...fact.optional]; }
      }
      if (Object.keys(counts).length) {
        tables.push({brand:parts[2],series:parts[3],year:parts[4],seriesId,checked,tag,sha256,
          trims:[{id:parts[1],name,price,counts}]});
      }
    }
    return tables;
  }

  function applyHistoricalTables(rows) {
    var catalog=[], reviewed=reviewedRules("historicalTrimTables");
    var held=new Set(reviewed.flatMap(table=>Array.isArray(table?.trims) ? table.trims.map(t=>t?.id) : []));
    var live=observedTrimTables(state.marketFeed).filter(t=>!held.has(t.trims[0].id));
    for (var table of reviewed.concat(live)) {
      if (!table || !/^[a-f0-9]{64}$/.test(table.sha256) || !Number.isInteger(table.checked) ||
          table.checked<=0 || table.checked>Date.now()/1000+300 ||
          !/^[1-9]\d{0,9}$/.test(table.seriesId) || !Array.isArray(table.trims)) { continue; }
      for (var t of table.trims) {
        if (!t || typeof t.id!=="string" || skuSourceId(t.id)!==t.id || !t.id ||
            typeof t.name!=="string" || !t.name.startsWith(table.year+"款 ") || !t.counts) { continue; }
        var key=historicalVersion(table.brand,table.series,table.year,t.name,t.price);
        if (key) { catalog.push({key,table,t}); }
      }
    }
    var byName=CarsCore.uniqueIndex(catalog,item=>item.key);
    var byId=CarsCore.uniqueIndex(catalog,item=>item.t.id);
    var alternate=CarsCore.uniqueIndex(catalog,item=>historyAlias(item.key));
    var linked=CarsCore.uniqueIndex(rows.flatMap(row=>(row[SKU_SOURCE_LINKS] || [])
      .filter(l=>l.source==="汽车之家").map(l=>({id:l.id,row}))),item=>item.id);
    var version=r=>historicalVersion(r["品牌"],r["车系"],modelYear(r),r["车型名称"],r["官方指导价"]);
    var local=CarsCore.uniqueIndex(rows,version);
    var variants=CarsCore.uniqueIndex(rows,r=>historyAlias(version(r)));
    local.forEach(function (row,key) {
      if (!row?.[YEAR_INPUTS] || !key) { return; }
      var match=byName.get(key);
      if (!byName.has(key)) {
        var alias=historyAlias(key);
        match=alternate.get(alias);
        if (variants.get(alias)!==row || !match || !checkedHistoricalAlias(row,match.t)) { return; }
      }
      if (!match || byId.get(match.t.id)!==match ||
          flagged(row[AUDIT].notes.get("官方指导价")) || flagged(row[AUDIT].notes.get("能源类型"))) { return; }
      var {table,t}=match, links=row[SKU_SOURCE_LINKS] || [];
      var home=links.find(l=>l.source==="汽车之家");
      if ((home && home.id!==t.id) || (linked.has(t.id) && linked.get(t.id)?.row!==row)) { return; }
      if (!home && (links.length!==1 || links[0].source!=="懂车帝" ||
          row[YEAR_INPUTS].some(x=>atomicSources(x["数据来源"]).includes("汽车之家")))) { return; }
      if (/(?:\b|\dL\s*)HEV\b/i.test(t.name) && skuEnergy(row)!=="油电混合") { return; }
      if (/四驱/.test(t.name) && driveClassOf(row["驱动方式"])!=="awd") { return; }
      if (/两驱/.test(t.name) && !["fwd","rwd"].includes(driveClassOf(row["驱动方式"]))) { return; }
      var link={source:"汽车之家",id:t.id,url:"https://car.autohome.com.cn/config/spec/"+t.id+".html"};
      var used=false;
      for (var [field,values] of Object.entries(t.counts)) {
        if (historicalCount(row,link,table,field,values)) { used=true; }
      }
      if (used && !home) {
        row[SKU_SOURCE_LINKS]=links.concat(link);
        row["车款ID_汽车之家"]=t.id;
        row["数据来源"]=Array.from(new Set(atomicSources(row["数据来源"]).concat(link.source))).join(" + ");
        row["核验来源"]=row[SKU_SOURCE_LINKS].map(l=>l.source).join(" + ");
        row["交叉核验"]="双源核验";
      }
    });
    rows.forEach(row=>{ delete row[YEAR_INPUTS]; });
  }

  // Older wide tables appended a selected subheader to its already graded
  // parent ("○ X|X"). Only the unique provider's item record can retire X.
  function reconcileOptionEchoes(row) {
    var sources=atomicSources(row["数据来源"]);
    if (sources.length!==1 || !(row[SKU_SOURCE_LINKS] || []).some(link=>link.source===sources[0])) { return; }
    row[EQUIPMENT_FACTS]?.forEach(function (groups,field) {
      if (groups.length!==1 || groups[0].source!==sources[0]) { return; }
      var fact=groups[0], optional=new Set(fact.optional);
      if (!/^aws-raw-\d{8}T\d{6}Z$/.test(fact.tag) || !optional.size ||
          fact.standard.some(v=>optional.has(v))) { return; }
      var count=DIRECT_COUNTS.has(field), column=SENSOR_COUNT_FIELDS.includes(field) ? field+"(个)" : field;
      var notes=row[AUDIT].notes, note=notes.get(column);
      if (!note || note.official || note.resolution || note.alternatives || note.namedOptions ||
          note.facts.some(f=>f.source!==fact.source)) { return; }
      var terms=new Set(note.facts.map(f=>f.text));
      var echoed=Array.from(optional).filter(v=>typeof v==="string" && !ONLY_MARK.test(v) &&
        isObservedColumnSegment(v) && terms.has(v) && terms.has("○ "+v));
      if (!echoed.length) { return; }
      if (count) {
        if (fact.standard.length>1 || !fact.standard.length && optional.size>1 || note.trimReadings?.length) { return; }
        var names=fact.standard.concat(Array.from(optional));
        var numbers=names.map(v=>trimTerm(field,v));
        if (!numbers.every(Boolean) || new Set(numbers).size!==numbers.length ||
            !names.every(v=>terms.has(v) || terms.has("● "+v) || terms.has("○ "+v))) { return; }
        for (var text of terms) {
          var amount=trimTerm(field,text);
          if (!numbers.includes(amount) || (/^●/.test(text) && !fact.standard.includes(text.slice(1).trim())) ||
              (/^○/.test(text) && !optional.has(text.slice(1).trim()))) { return; }
        }
        note.presentation=numbers.map((n,i)=>(i<fact.standard.length ? "● " : "○ ")+n);
        note.namedOptions=true;
        note.status="车款选配标记已核对";
        note.resolution={kind:"gradeEcho",previous:row[column],value:numbers.join("|"),tag:fact.tag};
        row[column]=note.resolution.value;
        if (field!==column) { delete row[field]; notes.delete(field); }
      } else if (!flagged(note) && !note.presentation && categorical(column)) {
        var parts=splitDisplaySegments(row[column]);
        var clean=parts.filter(v=>!echoed.includes(v) || !parts.includes("○ "+v));
        if (clean.length && clean.length<parts.length) {
          note.resolution={kind:"gradeEcho",previous:row[column],value:clean.join("|"),tag:fact.tag};
          note.status="车款选配标记已核对";
          row[column]=note.resolution.value;
        }
      }
    });
  }

  function reconcileSensorPackets(rows) {
    // The verified data release pins the AWS snapshot. Historical tables
    // follow the reviewed frontend configuration, just like trimEquipment.
    var tables=CarsCore.uniqueIndex(reviewedRules("archivedSensorCounts")
      .filter(doc=>doc && typeof doc.id==="string" && /^[1-9]\d{0,11}$/.test(doc.id)),doc=>doc.id);
    var owners=CarsCore.uniqueIndex(rows.flatMap(row=>(row[SKU_SOURCE_LINKS] || [])
      .filter(link=>link.source==="汽车之家").map(link=>({link,row}))),item=>item.link.id);
    owners.forEach(function (entry) {
      if (!entry?.row[SENSOR_INPUTS]) { return; }
      for (var field of LEGACY_TOTALS) { resolveSensorPackets(entry.row,entry.link,field,tables); }
    });
    rows.forEach(row=>{ delete row[SENSOR_INPUTS]; });
  }

  function applyTrimReadings(rows) {
    var archive=state.equipmentSnapshot?.trimReadings || {}, market=state.marketFeed || {};
    var owners=indexMarketLinks(rows,row=>row[SKU_SOURCE_LINKS] || [],
      key=>archive.records?.[key] || market[key]?.trimReadings);
    var candidates=new Map();
    owners.forEach(function (owner,key) {
      if (!owner) { return; }
      var row=rows[owner.index], saved=archive.records?.[key] || {}, live=market[key]?.trimReadings || {};
      for (var field of new Set([...Object.keys(saved),...Object.keys(live)])) {
        if (!DIRECT_COUNTS.has(field) && field!=="备胎") { continue; }
        var column=SENSOR_COUNT_FIELDS.includes(field) ? field+"(个)" : field;
        var note=row[AUDIT].notes.get(column);
        if (!flagged(note) && !note?.sensorGrades) { continue; }
        var prior=trimReading(field,saved[field],owner.source);
        if (prior && !/^[a-f0-9]{64}$/.test(archive.manifests?.[prior.tag] || "")) { prior=null; }
        var latest=trimReading(field,live[field],owner.source);
        if (live[field] && !latest) { continue; }
        if (latest && prior && latest.tag===prior.tag &&
            (latest.standard!==prior.standard || latest.optional.join("|")!==prior.optional.join("|"))) { continue; }
        var current=latest && (!prior || latest.tag>=prior.tag) ? latest : prior;
        if (!current) { continue; }
        var facts=row[EQUIPMENT_FACTS]?.get(field) || [];
        if (facts.some(f=>f.source===owner.source && f.tag.slice(-16)>current.tag.slice(-16))) { continue; }
        if (!candidates.has(note)) { candidates.set(note,{row,column,readings:[]}); }
        candidates.get(note).readings.push(current);
      }
    });
    candidates.forEach(function ({row,column,readings},note) {
      if (note.sensorGrades && note.namedOptions) {
        var [primary,...extras]=note.sensorGrades;
        if (readings.some(r=>r.standard!==primary || r.optional.some(v=>!extras.includes(v)))) {
          note.status="差异待核";
          note.trimReadings=readings;
          delete note.presentation;
          delete note.namedOptions;
        }
        return;
      }
      reconcileTrimReading(row,column,note,readings);
    });
  }

  function reconcileCount(row,field,fresh,snapshot) {
    var notes=row[AUDIT].notes, canonical=field==="摄像头数量" ? field : field+"(个)";
    var legacy=notes.get(field), current=notes.get(canonical);
    var note=current || legacy;
    if (!note && typeof row[canonical]==="string" && row[canonical].includes("|")) {
      // A single provider's unitless field may already have been folded
      // into (个) before audit. Recover its observations without inventing a source.
      var folded=splitDisplaySegments(row[canonical]).map(function (part) {
        var origin=/^(汽车之家|懂车帝|易车)[:：]/.exec(part);
        return {source:origin ? origin[1] : "来源未细分",text:stripSourceSegmentPrefix(part),raw:part};
      });
      var quantities=folded.map(f=>/^(\d{1,2})(?:\.0+)?(?:个|颗)?$/.exec(f.text)?.[1]);
      if (quantities.every(Boolean) && new Set(quantities).size>1) {
        note=current={column:canonical,facts:folded,status:"差异待核"};
      }
    }
    if (!note || (!flagged(note) && !flagged(legacy) && !fresh.length)) { return; }
    if (note.sensorGrades && fresh.length) {
      var expected=note.sensorGrades.map((v,i)=>(i ? "○" : "●")+v);
      if (fresh.length!==expected.length || !expected.every(s=>fresh.includes(s))) {
        delete note.sensorGrades;
        note.comparison="另有车款分项："+fresh.join(" / ");
      }
    }
    var facts=Array.from(new Set([...(current?.facts || []),...(legacy?.facts || [])]));
    var reports=new Map(), proof=row[TRIM_PROOF];
    for (var f of facts) {
      var match=/^(\d{1,2})(?:\.0+)?(?:个|颗)?$/.exec(f.text);
      if (!match) { return; }
      if (!reports.has(f.source)) { reports.set(f.source,new Set()); }
      reports.get(f.source).add(match[1]);
    }
    var direct=singleCleanSensorCount(row[canonical]);
    if (canonical!==field && legacy && direct && isLegacyPollutedSensorSeries(row[field]) &&
        Array.from(reports.values()).every(values=>values.has(direct))) {
      // normalizeSensorCounts already isolated the exact unit-qualified reading.
      delete row[field];
      notes.delete(field);
      notes.set(canonical,{column:canonical,facts,status:"保留独立数量字段"});
      return;
    }
    var version=fresh.length && fresh.every(s=>/^[●○]\d{1,2}$/.test(s)) ? fresh : [];
    var stated=proof?.trim.values?.[field];
    if (!/^\d{1,2}$/.test(stated)) { stated=""; }
    var numbers=new Set(version.map(s=>s.slice(1)));
    var sourceLines=[];
    reports.forEach(function (values,source) {
      var text=Array.from(values);
      text.forEach(v=>numbers.add(v));
      if (version.length && source==="汽车之家" && text.every(n=>version.some(s=>s.slice(1)===n))) { return; }
      sourceLines.push(source+"："+text.join(" / "));
    });
    if (numbers.size<2 && !version.length) { return; }
    var consolidated={...note,column:canonical,facts};
    var covered=version.length && Array.from(numbers).every(n=>version.some(s=>s.slice(1)===n));
    // Fresh per-trim evidence may disambiguate an old list containing
    // that entire option set. An unmatched singleton always stays disputed.
    var confirmed=version.length && new Set(version.map(s=>s.slice(1))).size===version.length &&
      version.filter(s=>s.startsWith("●")).length===1 &&
      Array.from(reports.values()).every(values=>
        Array.from(values).every(n=>version.some(s=>s.slice(1)===n)) ||
        (values.size>1 && version.every(s=>values.has(s.slice(1)))));
    if (confirmed && (!stated || version.includes("●"+stated))) {
      consolidated.status=covered ? "车款分项已核实" : "已核对车款，保留历史多值";
      consolidated.presentation=version.map(s=>s[0]+" "+s.slice(1));
      consolidated.namedOptions=version.some(s=>s.startsWith("○"));
      if (!covered) { consolidated.comparison="车款配置与归档多值交叉核对\n"+sourceLines.join("\n"); }
      row[canonical]=version.map(s=>s.slice(1)).join("|");
    } else {
      consolidated.status=flagged(legacy) ? legacy.status : "差异待核";
      consolidated.presentation=version.map(s=>s[0]+" 汽车之家："+s.slice(1)).concat(sourceLines);
      if (stated && !numbers.has(stated)) { consolidated.status="冲突"; }
    }
    consolidated.evidence=[version.length && snapshot?.url,stated && proof.url].filter(Boolean);
    if (stated) {
      consolidated.comparison=[consolidated.comparison,"同口径配置表 "+stated+" 个"+
        (proof.exact ? "" : "（年款未注明）")].filter(Boolean).join("\n");
    }
    if (canonical!==field) {
      if (!isObservedColumnSegment(row[canonical])) { row[canonical]=Array.from(numbers).join("|"); }
      notes.delete(field);
      delete row[field];
    }
    notes.set(canonical,consolidated);
  }

  function tireDisplayText(text) {
    // A second complete tyre size may be another homologated fitment.
    // Neither order nor the slash gives an equipment status.
    var lines = [];
    splitDisplaySegments(text).forEach(function (report) {
      var sizes = report.split(/\s*[／/]\s*(?=(?:[●○]\s*)?\d{3}[／/]\d{2}\s*(?:Z?R)\s*\d{2})/i);
      sizes.forEach(function (size) {
        var line = size.trim();
        if (line && lines.indexOf(line) < 0) { lines.push(line); }
      });
    });
    return lines.filter(function (line) {
      return !lines.includes("● " + line) && !lines.includes("○ " + line);
    }).join("\n");
  }

  // Cardinality and grading are independent of the enum filter widget.
  var semanticsSource,semanticsByColumn=new Map();
  function valueSemantics(column) {
    var schema=state.config?.valueSemantics;
    if (semanticsSource!==schema) {
      semanticsByColumn.clear();
      semanticsSource=schema;
      for (var [kind,columns] of Object.entries(schema||{})) {
        if (Array.isArray(columns)) columns.forEach(k=>semanticsByColumn.set(k,kind));
      }
    }
    return semanticsByColumn.get(column);
  }

  function gradedEquipment(column) {
    var kind=valueSemantics(column);
    return kind==="equipmentSet" || kind==="equipmentChoice";
  }

  const STATUS_ONLY=/^(?:●|○|◯|选配|选装|标配|标准配置|支持|是|有|具备|配备|提供|不支持|未配备|无|否|×|-)(?:\s*(?:暂无价格|[\d,.]+元|[（(]?(?:标配|选配|选装|支持)[）)]?))?$/;

  function flagSymbol(text) {
    if (!STATUS_ONLY.test(text)) { return ""; }
    if (/^(?:×|不支持|未配备|无|否|-)/.test(text)) { return "-"; }
    return /[○◯]|选[配装]/.test(text) ? "○" : "●";
  }

  function presentEquipment(column,text) {
    if (!text || text==="-") { return "-"; }
    var type=columnType(column);
    var flag=type==="equipment" || column===ENTRY;
    if (!flag && !categorical(column)) { return text; }
    var graded=gradedEquipment(column);
    var result=new Set();
    for (var line of String(text).split(/[|\n]/)) {
      line=line.trim();
      if (!line) { continue; }
      var marker=/^([●○◯？×])\s*/.exec(line);
      var value=marker ? line.slice(marker[0].length) : line;
      var source=/^(?:汽车之家|懂车帝|易车|来源未细分)[:：]\s*/.exec(value);
      var body=(source ? value.slice(source[0].length) : value).replace(/[（(]暂无价格[）)]$/,"");
      var prefix=source ? source[0] : "";
      var mark=marker ? marker[1].replace("◯","○") : "";
      var symbol=flagSymbol(mark+body);
      if (symbol) {
        if (flag) { result.add(prefix+symbol); }
        continue;
      }
      if (mark==="●") { body=body.replace(/^(?:标准配置|标配)\s*/,""); }
      if (mark==="○") { body=body.replace(/^(?:选装|选配)\s*/,""); }
      if (!body || /^(?:未知|未提供|暂无价格|暂无|待查|[-—－]+)$/.test(body)) { continue; }
      if (!mark && /^[●○◯]/.test(body)) {
        mark=body[0].replace("◯","○");
        body=body.slice(1).trim();
      }
      if (!body || isMissingColumnObservation(body) || /^(?:感应)?方式未注明$/.test(body)) { continue; }
      // Apply the catalogue default only after all named option evidence
      // has been reconciled. Never convert placeholders or denials to defaults.
      if (column==="备胎" && body==="无备胎") { mark=""; }
      else if (!mark && graded && !/^(?:不支持|未配备|无此|没有|不可用|待核|未开放|未开通)/.test(body)) { mark="●"; }
      if (!flag && !graded && mark==="●") { mark=""; }
      result.add((mark ? mark+" " : "")+prefix+body);
    }
    if (flag && result.size>1) {
      var symbols=new Set(Array.from(result,stripSourceSegmentPrefix));
      if (symbols.size===1 && ["●","○","-"].includes([...symbols][0])) { return [...symbols][0]; }
    }
    return Array.from(result).join("\n") || "-";
  }

  // Unlike a list of independent functions, competing default choices
  // need review. Keep legitimate standard + optional upgrades separate.
  function auditChoiceGrades(row) {
    for (var field of state.config?.valueSemantics?.equipmentChoice || []) {
      var raw=row[field],notes=row[AUDIT].notes,prior=notes.get(field);
      if (!raw || typeof raw!=="string" || !/[|／/、]/.test(raw) || flagged(prior) ||
          prior?.presentation || field===ENTRY_SCOPE || field===AUDIO_BRAND || field===HIDDEN_HANDLE) { continue; }
      var lines=cellObservationText(field,raw,row).split(/\n|\|/);
      var main=new Set(lines.map(stripSourceSegmentPrefix).filter(v=>v && !/^[○◯×？-]/.test(v) &&
        !flagSymbol(v)).map(v=>factKey(field,v.replace(/^●\s*/,""))));
      if (main.size<=1) { continue; }
      var facts=prior?.facts || lines.map(v=>({source:"归档",text:v,raw:v}));
      var specific = field === "天窗类型" && !lines.some(v => {
        var seg = stripSourceSegmentPrefix(v);
        var sym = flagSymbol(seg);
        return /^[○◯×？-]/.test(seg) || sym === "-" || sym === "○" ||
          /^(?:不支持|未配备|没有|无|否|选配|选装|不可选)|[（(](?:选配|选装|不支持|未配备)[）)]/.test(seg);
      }) ? comparableDetail(field, Array.from(main)) : "";
      if (specific) {
        var picked = lines.map(v => stripSourceSegmentPrefix(v).replace(/^●\s*/, ""))
          .find(v => factKey(field, v) === specific) || specific;
        row[field] = picked;
        notes.set(field, {...prior, column: field, status: "同类细分，保留具体描述", facts});
        continue;
      }
      notes.set(field,{...prior,column:field,status:"差异待核",facts,presentation:lines,
        evidence:facts.map(f=>f.source+" · "+f.raw)});
    }
  }

  function seatFunctionOrder(name) {
    var rank=["加热","通风","按摩","记忆","头枕扬声器"].findIndex(n=>name.startsWith(n));
    return rank<0 ? 5 : rank;
  }

  function projectNamedLists(row) {
    var notes=row[AUDIT].notes;
    for (var field of Object.keys(row)) {
      var raw=row[field];
      if (typeof raw!=="string" ||
          (!gradedEquipment(field) && columnType(field)!=="multiEnum") ||
          TIRE_SPEC_COLUMNS.has(field) || SCOPED_SPECS.has(field) || field===AUDIO_BRAND ||
          field===AMPLIFIER || field===ENTRY || field===ENTRY_SCOPE || field==="导航辅助驾驶") { continue; }
      var note=notes.get(field);
      if (note?.resolution || note?.scoped ||
          !/(?:汽车之家|易车|懂车帝)[:：]/.test(raw) && !/排座椅功能$/.test(field) &&
          !row[EQUIPMENT_FACTS]?.has(field)) { continue; }
      var marked=markedEquipment(field,raw,row);
      if (!/[|/、／+]/.test(marked)) { continue; }
      if (!/(?:汽车之家|易车|懂车帝)[:：]/.test(marked) && !/排座椅功能$/.test(field) &&
          !/(?:汽车之家|易车|懂车帝)[:：]/.test(raw)) { continue; }
      var evidence=[], positions=new Map(), seats=/排座椅功能$/.test(field);
      var projection=CarsCore.gradedMembers(splitDisplaySegments(marked), {
        split(part) {
          var body=stripSourceSegmentPrefix(part).replace(/^([●○◯])\s*(汽车之家|易车|懂车帝)[:：]\s*/,"$1 ");
          if (flagSymbol(body)==="-" && !unreported(body)) { return [null]; }
          if (!isObservedColumnSegment(body) || flagSymbol(body)) { return []; }
          evidence.push(part);
          return splitEnumList(field,body);
        },
        classify(token,part) {
          if (token===null) { return {name:part,grade:"absent"}; }
          var marker=/^(●|○|◯|标配|选装|选配)\s*/.exec(token);
          var name=stripSourceSegmentPrefix(marker ? token.slice(marker[0].length) : token).trim();
          if (!name || flagSymbol(name) || unreported(name)) { return null; }
          if (field==="手机互联映射") { name=phoneLinkLabel(name); }
          if (seats) {
            name=name.normalize("NFKC").replace(/\(主驾(?:驶位?)?\)$/,"(仅驾驶位)")
              .replace(/\(副驾(?:驶位?)?\)$/,"(仅副驾驶位)");
          }
          if (/^(?:不支持|未配备|×|？)/.test(name)) { return {name,grade:"absent"}; }
          var key=cleanText(name.normalize("NFKC"));
          if (!positions.has(key)) { positions.set(key,positions.size); }
          return {name,key,grade:marker && (/^(●|标配)$/.test(marker[1]) ? "standard" : "optional")};
        },
        compare(a,b) {
          // Unmarked and standard items share the original display order.
          return Number(a.grade==="optional")-Number(b.grade==="optional") ||
            (seats && seatFunctionOrder(a.name)-seatFunctionOrder(b.name)) ||
            positions.get(a.key)-positions.get(b.key);
        }
      });
      if (!projection) { continue; }
      var lines=projection.members.map(({grade,name})=>
        (grade==="standard" ? "● " : grade==="optional" ? "○ " : "")+name);
      var facts=note?.facts || evidence.map(part=>({source:/^(汽车之家|易车|懂车帝)[:：]/.exec(part)?.[1] || "归档",
        text:stripSourceSegmentPrefix(part),raw:part}));
      notes.set(field,{...note,column:field,facts,atomicList:true,presentation:lines,
        status:projection.conflict ? "冲突" : note?.status || "原始记录",
        evidence:Array.from(new Set([...(note?.evidence || []),...evidence]))});
      row[field]=lines.join("|");
    }
  }

  function formatTableCellDisplayText(column, rawValue, row) {
    var text=cellObservationText(column,rawValue,row);
    if (TIRE_SPEC_COLUMNS.has(column)) {
      var sizes=Array.from(new Set(text.split("\n").map(stripSourceSegmentPrefix)
        .map(v=>v.replace(/^(●|○|◯)\s*/,"$1 ").trim()).filter(v=>v && !unreported(v) && !flagSymbol(v))));
      if (sizes.length<=1) { return sizes.length ? sizes[0].replace(/^●\s*/,"") : "-"; }
      return sizes.map(v=>/^[●○◯？]/.test(v) ? v : "？ "+v).join("\n");
    }
    return presentEquipment(column,text);
  }

  function cellObservationText(column, rawValue, row) {
    if (column==="导航辅助驾驶" && row && row[ROAD_FACTS]) { return row[ROAD_FACTS].lines.join("\n"); }
    var report = row && row[AUDIT] && row[AUDIT].notes.get(column);
    if (report && report.presentation) { return describeAvailability(column,report.presentation.join("\n")); }
    if (column===AMPLIFIER || column===AUDIO_BRAND) {
      return audioProjection(column,rawValue,row).lines.join("\n") || "-";
    }
    if (numericKinds.has(columnType(column)) && typeof rawValue==="string") {
      rawValue=quantityParts(rawValue).join("|");
    }
    if (measurementPatterns.has(column) && Array.isArray(rawValue)) { return rawValue.join(" | "); }
    rawValue=withoutPending(rawValue);
    var text = rawValue == null || rawValue === "" ? "-" : String(rawValue);
    text = markedEquipment(column, text, row);
    if (TIRE_SPEC_COLUMNS.has(column)) { text = tireDisplayText(text); }
    if (column === DEALER && (!isObservedColumnSegment(text) || text === "暂无价格")) { return "暂无报价"; }
    if (column === DEALER && row) {
      var quotes = (row[MARKET] || []).filter(function (e) { return e.field === DEALER; });
      if (quotes.length) { return quotes.map(quoteLine).join("\n"); }
      if (/\d/.test(text)) {
        var date = row["报价采集日期"];
        return text + "\n" + (/^\d{4}-\d\d-\d\d$/.test(date) ? "采集 " + date : "历史 · 日期不详");
      }
    }
    if (/^(?:快充|慢充)电量\(%\)$/.test(column) && /^\d+(?:\.\d+)?%?$/.test(text)) {
      return text.replace(/%$/, "") + "%（未注明起点）";
    }
    if (column === "上市时间") { return text.split("|").join("\n"); }
    return describeAvailability(column,enumDisplay(column,equipmentDisplayText(column, text, row),row));
  }

  function formatTableModelDisplayName(row, visibleColumns) {
    var brand = String(row["品牌"] || "").trim();
    var series = String(row["车系"] || "").trim();
    var year = String(row["年款"] || "").trim();
    var model = String(row["车型名称"] || "").trim();
    if (series && series !== "-" && model && model !== "-" && !cleanText(model).includes(cleanText(series))) {
      var strippedModel = stripCardSeriesLeadCandidates(model, cardSeriesLeadCandidates(row, null, true));
      if (strippedModel && strippedModel !== model) {
        model = strippedModel;
      }
    }
    var parts = [];
    var stem = cleanText(brand).replace(/汽车$/, "");
    if (brand && brand !== "-" && stem && !(series && cleanText(series).startsWith(stem)) &&
        !(model && cleanText(model).startsWith(stem))) {
      parts.push(brand);
    }
    if (series && series !== "-" && !cleanText(model).includes(cleanText(series))) {
      parts.push(series);
    }
    if (year && year !== "-" && (!model || model.indexOf(year) === -1)) {
      parts.push(/^\d{4}$/.test(year) ? year + "款" : year);
    }
    if (model && model !== "-") {
      parts.push(model);
    }
    return parts.join(" ") || "-";
  }

  function idealTwoLineHeaderPx(column) {
    var text = String(column || "").trim();
    if (Object.prototype.hasOwnProperty.call(EXPLICIT_TWO_LINE_HEADERS, text)) {
      var explicitLines = EXPLICIT_TWO_LINE_HEADERS[text].split("\n");
      return Math.ceil(Math.max(visualTextWidthPx(explicitLines[0]), visualTextWidthPx(explicitLines[1]))) + 14;
    }
    var unitMatch = /^(.+?)([(\[（][^)）\]]+[)\]）])$/.exec(text);
    if (unitMatch && visualTextWidthPx(unitMatch[1]) <= 65) {
      return Math.ceil(Math.max(visualTextWidthPx(unitMatch[1]), visualTextWidthPx(unitMatch[2]))) + 18;
    }
    var total = visualTextWidthPx(text);
    if (total <= 86) { return Math.ceil(total) + 22; }
    var half = total / 2;
    var bestIdx = Math.ceil(text.length / 2);
    var bestScore = Infinity;
    var acc = 0;
    for (var i = 1; i < text.length; i += 1) {
      acc += text.charCodeAt(i - 1) <= 0x00ff ? 7.2 : 13;
      var maxLine = Math.max(acc, total - acc);
      var bonus = /[/(（]|^(?:总|功|尺|质|续|分|放|算|保)/.test(text.slice(i, i + 1)) ? -4 : 0;
      var score = maxLine + Math.abs(acc - half) * 0.25 + bonus;
      if (score < bestScore) { bestScore = score; bestIdx = i; }
    }
    var line1 = visualTextWidthPx(text.slice(0, bestIdx));
    var line2 = visualTextWidthPx(text.slice(bestIdx));
    return Math.ceil(Math.max(line1, line2)) + 24;
  }

  var DENSE_TABLE_VALUE_FONT_SCALE = 11 / 13;
  var COLOR_LIST_COLUMNS = new Set(["外观颜色", "内饰颜色"]);
  var BASELINE_DENSE_COLUMN_RE = /^(?:主动安全预警系统|遥控钥匙类型|钥匙类型|智能钥匙|远程控制|手机App远程控制|手机APP远程功能|手机远程控制|远程控制功能|远程操控|外后视镜功能|电子外后视镜功能|主座椅调节方式|副座椅调节方式|语音识别控制系统|大灯功能|外观颜色|内饰颜色)$|质保政策|保修期限|(?:整车|电池组|三电(?:系统)?|电驱系统|电控系统|核心零部件)质保/;

  function columnNeedsCompactFont(column, stats, spacious) {
    return column!=="车型名称" && !isNumericColumn(column) && CarsCore.compactColumn(stats,spacious);
  }

  function readLayoutCell(row,column,columns) {
    var model=column==="车型名称";
    var raw=model ? formatTableModelDisplayName(row,columns) : row[column];
    if (raw==null || raw==="" || raw==="-") { return null; }
    var note=!model && row[AUDIT]?.notes?.get(column);
    return {text:String(model ? raw : formatTableCellDisplayText(column,raw,row)),
      minLines:flagged(note) ? (note.presentation || note.facts || []).length+1 : 0};
  }

  function collectTableColumnStats(columns, sample) {
    return CarsCore.columnSamples(columns,sample,(row,key)=>readLayoutCell(row,key,columns));
  }

  function currentTableViewportWidth() {
    if (els.tableWrap && typeof els.tableWrap.clientWidth === "number" && els.tableWrap.clientWidth > 0) {
      return els.tableWrap.clientWidth;
    }
    return 0;
  }

  function planTableLayout(visibleColumns, rows, viewportWidth) {
    var columns=visibleColumns || [];
    var viewport=typeof viewportWidth==="number" ? viewportWidth : currentTableViewportWidth();
    return CarsCore.tablePlan(columns,rows || [],viewport,{
      identity:"车型名称",numeric:isNumericColumn,smallScale:DENSE_TABLE_VALUE_FONT_SCALE,
      read:(row,key)=>readLayoutCell(row,key,columns),headerWidth:idealTwoLineHeaderPx,
      minWidth:key=>key===DRIVING_ASSIST_TOPS_COLUMN ? 116 : 0,
      grid:(key,text,scale)=>compactList(key,text,{scale,maxCols:2})
    });
  }

  function isDenseTableValueColumn(column, rows) {
    if (rows === undefined && state.tableLayoutPlan && state.tableLayoutPlan.denseColumns &&
        state.renderedTableColumns && state.renderedTableColumns.indexOf(column) !== -1) {
      return state.tableLayoutPlan.denseColumns.has(column);
    }
    var sample = (rows || state.lastRenderedTableRows || state.rows || []).slice(0, 120);
    if (!sample.length) {
      var name = String(column || "").trim();
      return name === KEY_TYPES || BASELINE_DENSE_COLUMN_RE.test(name);
    }
    var stats = collectTableColumnStats([column], sample).get(column);
    return columnNeedsCompactFont(column, stats, false);
  }

  function computeTableColumnWidthMap(visibleColumns, rows, viewportWidth) {
    return planTableLayout(visibleColumns, rows, viewportWidth).widths;
  }

  function tableColumnWidthClass(column) {
    var name = String(column || "").trim();
    if (name === "品牌") { return "col-compact-brand"; }
    if (name === "车系") { return "col-compact-series"; }
    if (isNumericColumn(column) && name.length <= 10) { return "col-compact-range"; }
    return "";
  }

  function renderTableHead(visibleColumns, widthMap) {
    var active = document.activeElement;
    var editing = active && active.dataset && active.dataset.column && els.tableHead.contains(active)
      && active.classList.contains("filter-input") ? active : null;
    var replacement = null;
    if (enumPopup && enumPopup.input !== els.fieldValue) { closeEnumPopup(); }
    visibleColumns = visibleColumns || visibleResultColumns();
    state.renderedTableColumns = visibleColumns;
    widthMap = widthMap || computeTableColumnWidthMap(visibleColumns, state.lastRenderedTableRows || state.rows);
    var hierarchy=columnHierarchyIndex();
    CarsCore.columnHeaders(document,els.tableHead,visibleColumns,{
      classes:tableColumnWidthClass,widths:widthMap,
      path(column) {
        var path=columnPath(column);
        return [{id:path.major,label:path.major},{id:path.id,label:path.minor}];
      },
      sort(column,{title:th,button,name,mark}) {
        var trail = columnLineage(column,hierarchy);
        if (trail.length > 1) { th.dataset.parent = trail[trail.length-2]; }
        button.title = [columnPath(column).major,columnPath(column).minor].concat(trail).join(" / ") + " · 点击排序，拖选复制表头";
        if (column===HIDDEN_HANDLE) { button.title+="\n隐藏式包括各驱动方式，只有来源明确说明时才标电动或手动。"; }
        if (columnType(column)==="equipment" || column===ENTRY) { button.title+="\n● 配有或支持　○ 选配　- 未配备或暂无记录"; }
        else if (gradedEquipment(column)) { button.title+="\n● 标配　○ 选配"; }
        if (column===BODY_STYLE) { button.title+="\n车身形式，如 SUV、三厢车、掀背车。门数和座位数单独列出。"; }
        if (column===BODY_FRAME) { button.title+="\n车体的承载与构造方式，如承载式、非承载式。"; }
        name.textContent=formatColumnHeaderText(column);
        mark.textContent=sortMark(column);
      },
      filter(column,th,widthClass) {
        var numeric = isNumericColumn(column);
        var filter = state.columnFilters[column];
        var controls = numeric ? document.createElement("div") : th;
        if (numeric) { controls.className = "table-filter-range"; }
        var range = columnRange(filter);
        var hardMax = numeric ? conditionHardMax(column) : null;
        var inputs = [];
        (numeric ? ["min", "max"] : [""]).forEach(function (side) {
          var input = document.createElement("input");
          input.className = "filter-input";
          input.dataset.column = column;
          if (side) {
            ranges.configure(input, column, side);
            input.dataset.columnBound = side;
          }
          if (editing && editing.dataset.column === column && (editing.dataset.columnBound || "") === side) {
            replacement = input;
          }
          if (!numeric) { bindEnumInput(input, function () { return column; }, renderEverything); }
          input.value = filter && filter.operator === "oneOf" && Array.isArray(filter.values)
            ? filter.values.join("、") : rangeBoundText(side ? range[side] : filter && filter.value);
          input.placeholder = side ? (side === "min" ? "最小" : "最大") : (widthClass ? "筛选" : "筛选 " + (column === KEY_TYPES ? "钥匙类型" : column));
          if (column === "车型名称") { input.placeholder = "输入车型或选品牌、车系、年款"; }
          input.dataset.fieldType=columnType(column) || (numeric ? "number" : "text");
          input.setAttribute("aria-label", column + (side ? " " + input.placeholder : " 筛选"));
          inputs.push(input);
          controls.appendChild(input);
        });
        if (numeric) { syncRangeInputAttrs(inputs[0], inputs[1], hardMax, { min: inputs[0].value, max: inputs[1].value }); }
        if (numeric) { th.appendChild(controls); }
      }
    });
    if (replacement) {
      replacement.focus({preventScroll:true});
      if (typeof editing.selectionStart === "number") {
        replacement.setSelectionRange(editing.selectionStart, editing.selectionEnd);
      }
    }
    syncTableHeaderOffsets();
  }

  // Public evidence contains no scripts or remote selectors. A policy scoped
  // to a family is not a promise about the eligibility of an individual VIN.
  var MANUFACTURERS = {
    star: ["五菱汽车", "https://www.sgmw.com.cn/carDetail?id=289", ["五菱星光"], {year:"2025"}],
    starS: ["五菱汽车", "https://www.sgmw.com.cn/carDetail?id=301", ["五菱星光S"], {year:"2025"}],
    toyota: ["丰田", "https://www.gac-toyota.com.cn/faq/sandanze.html", ["铂智3X", "铂智7"], {series:true}],
    benz: ["奔驰", "https://asset.prod.cms.mercedes-benz.com.cn/dots-oneweb/PDF/cs/_e05fbd67ac.pdf", ["奔驰EQE", "奔驰EQE SUV"], {series:true, page:"#page=2", qualification:"（延保不含出租车）"}],
    tesla: ["特斯拉", "https://www.tesla.cn/support/vehicle-warranty", ["Model Y", "Model 3"], {variant:true, qualification:"（最低容量70%）"}]
  };
  var MAKER_FIELDS = {
    star: ["三电系统质保", "三电首任车主质保政策", "最高车速(km/h)", "轴距(mm)", "电池类型"],
    starS: ["整车质保", "三电系统质保", "三电首任车主质保政策", "最高车速(km/h)", "轴距(mm)", "整备质量(kg)", "电池类型"],
    toyota: ["三电系统质保", "三电首任车主质保政策"],
    benz: ["电池组质保", "电驱系统质保", "电控系统质保"],
    tesla: ["电池组质保"]
  };

  function makerIndex(feed, now) {
    var index = new Map();
    if (!feed || feed.version !== 1 || !Number.isInteger(feed.checked) || feed.checked > now + 300 ||
        now - feed.checked > 7 * 86400 || !Array.isArray(feed.documents) || feed.documents.length > 5) { return index; }
    feed.documents.forEach(function (doc) {
      if (!doc || !Object.prototype.hasOwnProperty.call(MANUFACTURERS, doc.id)) { return; }
      var spec = MANUFACTURERS[doc.id];
      if (doc.url !== spec[1] || !/^[a-f0-9]{64}$/.test(doc.sha256) || !Array.isArray(doc.rules) || doc.rules.length > 32) { return; }
      doc.rules.forEach(function (rule) {
        if (!rule || !spec[2].includes(rule.series) || !rule.values || typeof rule.values !== "object") { return; }
        var fields = Object.keys(rule.values);
        if (!fields.length || !fields.every(function (name) {
          var v = rule.values[name];
          return MAKER_FIELDS[doc.id].includes(name) && typeof v === "string" && v.length > 0 &&
            v.length < 120 && !/[|<>\n]/.test(v) &&
            (!/\((?:kg|mm|km\/h)\)$/.test(name) || /^\d{2,4}$/.test(v));
        })) { return; }
        var key = spec[0] + "|" + rule.series;
        if (!index.has(key)) { index.set(key, []); }
        index.get(key).push({rule:rule, id:doc.id, scope:spec[3], digest:doc.sha256, url:doc.url + (spec[3].page || ""),
          date:new Date((doc.checked || feed.checked) * 1000).toISOString().slice(0, 10) + (doc.provider ? " · " + doc.provider : "")});
      });
    });
    return index;
  }

  function makerCandidate(row, index) {
    var options = index.get(row["品牌"] + "|" + row["车系"]);
    if (!options || !/^\d{4}$/.test(String(row["年款"] || ""))) { return null; }
    var name = cleanText(row["车型名称"]).replace(/^.*?20\d\d款/, "");
    var series = cleanText(row["车系"]);
    if (name.startsWith(series)) { name = name.slice(series.length); }
    if (/出租|营运|网约|公务|海外|进口|出口/.test(String(row["车型名称"]) + String(row["源车型名称"] || ""))) { return null; }
    var energy = skuEnergy(row);
    var matches = options.filter(function (item) {
      var rule = item.rule;
      if (item.scope.year) {
        var trim = name.replace(/^(插电混动1\.5l|纯电动)/, "");
        return rule.year === item.scope.year && String(row["年款"]) === rule.year &&
          rule.variant && trim === cleanText(rule.variant) && energy === rule.energy &&
          priceSegment(row["官方指导价"]) !== null && priceSegment(row["官方指导价"]) === priceSegment(rule.price);
      }
      if (energy !== "纯电动") { return false; }
      if (item.scope.variant) { return rule.variant && cleanText(rule.variant) === name; }
      return item.scope.series === true;
    });
    return matches.length === 1 ? matches[0] : null;
  }

  // Match only a unique trim. A close name or a series-level match cannot
  // settle a conflict. Prices here are manufacturer list prices in 万元.
  function makerTrimKey(series, name, price) {
    var prefix = cleanText(series);
    var label = cleanText(name);
    if (label.startsWith(prefix)) { label = label.slice(prefix.length); }
    label = label.replace(/^(?:20)?\d{2}款/, "");
    // Omit only the grammatical suffix, never the lidar/trim qualifier.
    label = label.replace(/激光版$/, "激光");
    var msrp = priceSegment(price);
    return prefix && label && msrp ? [prefix,label,msrp].join("|") : "";
  }

  // A series FAQ is not a measurement of every wheel/drive variant. Show it
  // only for the proven catalogue match and keep it out of numeric filters.
  function seriesReferences(doc) {
    if (!doc.id.startsWith("mg:") || !Array.isArray(doc.seriesFacts) || doc.seriesFacts.length>12) { return []; }
    var model=cleanText(doc.series);
    if (!/^mg[a-z0-9]+$/.test(model) || model!==doc.id.slice(3)) { return []; }
    return doc.seriesFacts.filter(function (fact) {
      if (!fact || !["风阻系数(Cd)","最小转弯半径(m)"].includes(fact.field) ||
          !officialScalar(fact.field,fact.value) || typeof fact.url!=="string" ||
          !/^[a-f0-9]{64}$/.test(fact.sha256) || typeof fact.qualifier!=="string" ||
          !/^[\u4e00-\u9fff，]{0,36}$/.test(fact.qualifier)) { return false; }
      // Trim tables and FAQ answers can have different observation times.
      var checked=doc.seriesFactChecks===undefined ? doc.checked : doc.seriesFactChecks?.[fact.field];
      var now=Math.floor(Date.now()/1000);
      if (!Number.isInteger(checked) || checked>now+300 || now-checked>=7*86400) { return false; }
      var faq=/^https:\/\/www\.saicmg\.com\/faq\/mg-([a-z0-9]+)-[a-z0-9_-]{1,80}\.html$/.exec(fact.url);
      if (faq) {
        return faq[1]===model && /^20\d\d-\d\d-\d\d$/.test(fact.date) &&
          Date.parse(fact.date)<=checked*1000+86400000;
      }
      var vehicle=/^https:\/\/www\.saicmg\.com\/vehicles\/[a-z0-9_-]{2,24}\/([a-z0-9_-]{2,24})\.html$/.exec(fact.url);
      return vehicle && vehicle[1]===model && fact.date==="";
    });
  }

  var HIMA_MAKES = {zhijie:"智界",xiangjie:"享界",shangjie:"尚界",zunjie:"尊界",wenjie:"问界"};

  function himaDocument(doc) {
    var m = /^hima:(zhijie|xiangjie|shangjie|zunjie|wenjie):([a-z]{1,3}\d{1,3}t?(?:-new)?)$/.exec(doc.id);
    if (!m || doc.year || doc.url !== "https://hima.auto/"+m[1]+"/"+m[2]+"/configuration/") { return false; }
    var brand=HIMA_MAKES[m[1]], model=m[2].replace(/-new$/,"").toUpperCase();
    return doc.series===brand+model && new RegExp("^"+brand+"新?"+model+"(?:Ultra)?参数配置表?-(?:鸿蒙智行|华为)官网$").test(doc.title);
  }

  // A menu does not establish model year. Require a unique official variant,
  // price, energy and corroborating geometry. Discard a qualifier from the
  // identity comparison only when it agrees with that same trim's evidence.
  function himaMatches(row, doc, trim) {
    var make=HIMA_MAKES[doc.id.split(":")[1]];
    var brands=make==="问界" ? [make,"鸿蒙智行","AITO","AITO 问界","AITO问界"] : [make,"鸿蒙智行"];
    if (!brands.includes(row["品牌"]) || !["增程式","纯电动"].includes(trim.energy) ||
        skuEnergy(row)!==trim.energy || flagged(row[AUDIT].notes.get("能源类型"))) { return false; }
    var matched=0;
    for (var k of ["长(mm)","宽(mm)","轴距(mm)","座位数(个)"]) {
      var value=Number(row[k]);
      if (!trim.values[k] || !Number.isFinite(value) || !value) { continue; }
      if (Number(trim.values[k])!==value) { return false; }
      if (k!=="座位数(个)") { matched++; }
    }
    if (matched<2) { return false; }
    var version=cleanText(row["车型名称"]).normalize("NFKC");
    var series=cleanText(doc.series);
    if (version.startsWith(series)) { version=version.slice(series.length); }
    version=version.replace(/^(?:20)?\d{2}款/,"");
    var label=cleanText(trim.name).normalize("NFKC");
    function canonical(text) {
      return text.replace(/(纯电|增程)版/g,"$1").replace(/长续航版/g,"长续航")
        .replace(/(五座|六座|四驱|后驱)版/g,"$1");
    }
    version=canonical(version);
    label=canonical(label);
    if (trim.lidar && /^\d{2,4}线$/.test(trim.lidar)) {
      version=version.replace(/\((\d{2,4}线)(?:双光路图像级)?激光雷达\)$/, (s,n)=>n===trim.lidar ? "" : s);
    }
    if (trim.values["电池能量(kWh)"]) {
      version=version.replace(/(\d+(?:\.\d+)?)kwh/g,(s,n)=>Number(n)===Number(trim.values["电池能量(kWh)"]) ? "" : s);
    }
    if (["后驱","前驱","四驱"].includes(trim.drive)) {
      version=version.replace(trim.drive,"");
      label=label.replace(trim.drive,"");
    }
    var seats=/[五六]座/.exec(label);
    if (seats && version.includes(seats[0])) {
      label=label.replace(seats[0],"");
      version=version.replace(seats[0],"");
    }
    return Boolean(label) && label===version;
  }

  function trustedTable(doc, now) {
    if (!doc || typeof doc.id !== "string" || !/^[0-9a-f]{64}$/.test(doc.sha256) ||
        !Number.isInteger(doc.checked) || doc.checked > now + 300 || now-doc.checked > 7*86400 ||
        !Array.isArray(doc.trims) || !doc.trims.length || doc.trims.length > 80 ||
        typeof doc.series !== "string" || typeof doc.title !== "string" ||
        (doc.year && !/^20\d\d$/.test(doc.year))) { return false; }
    if (/^(?:chery|kia|mazda|changan|byd|galaxy|zeekr|im|hongqi|jetour|exeed|arcfox|avatr):/.test(doc.id)) { return catalogueDocument(doc); }
    if (doc.id.startsWith("hima:")) { return himaDocument(doc); }
    var aito=/^aito:wenjie:(m\d{1,2}(?:-new)?)$/.exec(doc.id);
    if (aito) {
      var model=aito[1].replace(/-new$/,"").toUpperCase();
      return !doc.year && doc.series==="问界"+model &&
        doc.url==="https://aito.auto/model/"+aito[1]+"/configuration/" &&
        new RegExp("^问界新?"+model+"(?:Ultra)?(?:参数配置表)?-赛力斯华为联合设计(?:-AITO)?$").test(doc.title) &&
        (!doc.title.includes("Ultra") || doc.trims.every(t=>t && String(t.name).includes("Ultra")));
    }
    var code = doc.id.split(":")[1];
    if (/^mg:[a-z0-9_-]{2,24}$/.test(doc.id)) {
      return doc.url === "https://www.saicmg.com/configure.html?vehicle=" + code &&
        /^MG/i.test(doc.series) && cleanText(doc.title).includes(cleanText(doc.series));
    }
    if (/^deep:[A-Z]{1,3}\d{1,3}$/.test(doc.id)) {
      return doc.url === "https://deepal.com.cn/car/configuration?car=" + code + "&source=1&sort=1" &&
        doc.series === "深蓝"+code && doc.title.includes(code);
    }
    return /^xp:[a-z0-9_]{2,24}$/.test(doc.id) && doc.url === "https://www.xiaopeng.com/"+code+"/configuration.html" &&
      /^小鹏/.test(doc.series) && cleanText(doc.title).includes(cleanText(doc.series).replace(/^小鹏/,""));
  }

  function selectTables(feeds) {
    var live = new Map(), ambiguous = new Set();
    (feeds || []).forEach(function (feed) {
      if (!feed || feed.version !== 1 || !Array.isArray(feed.documents)) { return; }
      feed.documents.forEach(function (doc) {
        if (!trustedTable(doc, Date.now()/1000)) { return; }
        var prev = live.get(doc.id);
        if (prev && prev.checked === doc.checked && prev.sha256 !== doc.sha256) { ambiguous.add(doc.id); }
        if (!prev || doc.checked > prev.checked) { live.set(doc.id, doc); ambiguous.delete(doc.id); }
      });
    });
    return Array.from(live.values()).filter(doc => !ambiguous.has(doc.id));
  }

  function officialNote(row, field, doc, value, status, exact) {
    var notes = row[AUDIT].notes, note = notes.get(field) || {column:field, facts:[]};
    if (!note.facts.length && row[field] != null) {
      note.facts.push({source:"归档",text:String(row[field]),raw:String(row[field])});
    }
    note.status = status;
    note.official = {url:doc.url, digest:doc.sha256, date:new Date(doc.checked*1000).toISOString().slice(0,10),
      value:value, exact:exact};
    notes.set(field,note);
  }

  function annotateChipOptions(row, doc, chips) {
    if (!Array.isArray(chips) || !chips.length || chips.length > 10 ||
        !chips.every(c => Array.isArray(c) && c.length === 4 && ["●","○"].includes(c[0]) &&
          typeof c[1] === "string" && /^[\u4e00-\u9fffA-Za-z0-9·. -]{2,45}$/.test(c[1]) &&
          Number.isInteger(c[2]) && c[2] > 0 && c[2] < 100000 && ["全车","辅助驾驶"].includes(c[3]))) { return; }
    var field = DRIVING_ASSIST_TOPS_COLUMN;
    var observed = numericObservations(field,row[field]) || [];
    var recorded = new Set(observed);
    var packages = Object.values(readOptionPackages(row["选装包列表"]));
    // A whole-car option is usable only when the exact ADAS reading also
    // occurs in this SKU's independent configuration and its named package.
    var bound = chips.filter(function (chip) {
      if (chip[3] === "辅助驾驶") { return doc.year || recorded.has(chip[2]); }
      if (recorded.size < 2 || !recorded.has(chip[2])) { return false; }
      if (chip[0] === "●") { return true; }
      return packages.some(function (item) {
        return item && /^(?:选装|选配)$/.test(item["状态"]) &&
          cleanText(item["描述"]).includes(cleanText(chip[1])) &&
          new RegExp("(^|[^0-9.])"+chip[2]+"tops","i").test(cleanText(item["描述"]));
      });
    });
    if (!observed.length || (recorded.size===1 && !flagged(row[AUDIT].notes.get(field))) ||
        bound.filter(c => c[0]==="●").length !== 1 ||
        (bound.some(c => c[3]==="全车") && !bound.some(c => c[0]==="○")) ||
        observed.some(n => !bound.some(c => c[2]===n))) { return; }
    var text = bound.map(c => (c[0]==="●" ? "标配 " : "选配 ") + c[1] + " · "+c[2]+" TOPS").join("|");
    var model = bound.map(c => c[0]+" "+c[1]).join("|");
    var current = String(row["辅助驾驶芯片"] || "");
    if (current && !isMissingColumnObservation(current) && !/^[●○]$/.test(current) &&
        !bound.some(c => cleanText(current).includes(cleanText(c[1]).replace(/^\d+颗/, "").replace(/芯片$/, "")))) { return; }
    officialNote(row,field,doc,text,"车款配置与选装包核对",true);
    officialNote(row,"辅助驾驶芯片",doc,model,"车款配置与选装包核对",true);
    row[field]=text;
    row["辅助驾驶芯片"]=model;
  }

  // A published sheet can resolve a discrepancy only in its own unit and scope.
  // Values used as identifiers, offerings or measured tests never enter this map.
  var SPEC_LIMITS = new Map([
    ["长(mm)",[2000,7000]],["宽(mm)",[1000,3000]],["高(mm)",[800,4000]],
    ["车门数(个)",[2,6]],["风阻系数(Cd)",[0.1,0.9]],
    ["轴距(mm)",[1200,6000]],["前轮距(mm)",[800,3000]],["后轮距(mm)",[800,3000]],
    ["整备质量(kg)",[400,6000]],["满载质量(kg)",[500,9000]],
    ["最小转弯半径(m)",[2,15]],["最高车速(km/h)",[60,500]],["座位数(个)",[1,12]],
    ["百公里加速(s)",[1,60]],["电池能量(kWh)",[1,300]],["油箱容积(L)",[1,300]],
    ["快充时间[min]",[1,600]],["接近角(°)",[1,90]],["离去角(°)",[1,90]],
    ["最大功率(kW)",[1,1500]],["最大净功率(kW)",[1,1500]],["最大扭矩(N·m)",[1,2000]],["最大马力(Ps)",[1,2000]],
    ["电动机总功率(kW)",[1,2000]],["电动机总扭矩(N·m)",[1,4000]],
    ["前电动机最大功率(kW)",[1,1500]],["后电动机最大功率(kW)",[1,1500]],
    ["前电动机最大扭矩(N·m)",[1,3000]],["后电动机最大扭矩(N·m)",[1,3000]],
    ["系统综合功率(kW)",[1,2500]],["系统综合扭矩(N·m)",[1,4000]],
    ["最小离地间隙(mm)",[50,500]],["满载最小离地间隙(mm)",[50,500]]
  ]);
  var SENSOR_TOTAL=/^(扬声器|车外摄像头|车内摄像头|摄像头|毫米波雷达|超声波雷达|激光雷达)数量(?:\(个\))?$/;
  var OFFICIAL_TEXT=new Set(["电池冷却方式","电芯品牌",THERMAL,"电池类型","电机类型","驱动方式",
    "前悬挂形式","后悬挂形式","车载智能芯片","辅助驾驶系统","车载智能系统","供油方式"]);
  function officialScalar(column, raw) {
    if (typeof raw!=="string" || !/^\d+(?:\.\d+)?$/.test(raw)) { return ""; }
    var count=SENSOR_TOTAL.test(column), bounds=count ? [0,79] : SPEC_LIMITS.get(column);
    var num=Number(raw);
    if (!bounds || num<bounds[0] || num>bounds[1] ||
        ((count || column==="座位数(个)" || column==="车门数(个)") && !Number.isInteger(num))) { return ""; }
    return canonicalDecimal(raw);
  }

  function cockpitPart(text) {
    var model=/^(?:高通(?:骁龙)?|骁龙)(?:sa)?(\d{4}[a-z]?)$/i.exec(cleanText(text));
    return model ? "高通骁龙"+model[1].toUpperCase() : "";
  }

  function compareNamedSources(column, note, value) {
    if (!note.official?.trimVerified) { return; }
    var normal=column==="车载智能芯片" ? cockpitPart : text=>officialScalar(column,
      column===RADIUS ? String(text).replace(/\s*(m|米)$/i,"") : String(text));
    var rawTarget=note.official?.value != null && String(note.official.value).trim() !== "" ? String(note.official.value).trim() : String(value);
    var target=normal(value);
    if (!target) { return; }
    var bySource=new Map(), factsBySource=new Map();
    for (var fact of note.facts) {
      if (!/^(汽车之家|懂车帝|易车)$/.test(fact.source)) { continue; }
      if (!bySource.has(fact.source)) { bySource.set(fact.source,new Set()); factsBySource.set(fact.source,[]); }
      bySource.get(fact.source).add(normal(fact.text));
      factsBySource.get(fact.source).push(fact);
    }
    var different=[];
    bySource.forEach(function (readings,source) {
      if (readings.size===1 && !readings.has("") && !readings.has(target)) {
        var sourceFacts=factsBySource.get(source) || [];
        if (column!=="车载智能芯片" && sourceFacts.length &&
            sourceFacts.every(f=>Boolean(factPrecisionPairMatch(column,rawTarget,f)))) { return; }
        different.push(source);
      }
    });
    if (different.length) {
      note.differingSources=different;
      note.official.comparison=(note.official.comparison || "已核对官网车款")+"。"+different.join("、")+"的记录与官网不符";
    }
  }

  function applyOfficialReading(row, column, note) {
    var ref=note.official;
    if (!ref || !ref.trimVerified || !flagged(note) || !note.facts.length) { return; }
    // One total is not interchangeable with a package, separate axles or a range.
    if (note.facts.some(f=>/○|◯|选[配装]|实测|路测/.test(f.text)) ||
        (note.presentation || []).some(v=>/[○◯]|选[装配]/.test(v))) { return; }
    if (column==="快充时间[min]" && (!ref.chargeWindow || ref.chargeWindow!==row["快充电量(%)"] ||
        flagged(row[AUDIT].notes.get("快充电量(%)")))) { return; }
    var retained=[], value=officialScalar(column, ref.value);
    if (column==="车载智能芯片") {
      value=cockpitPart(ref.value);
      if (!value || !note.facts.some(f=>cockpitPart(f.text)===value)) { return; }
    }
    if (column===ENERGY_USE) {
      var official=consumptionReading(column,column,ref.value);
      if (!official || official.column!==column) { return; }
      var separate=new Map(), eligible=false;
      for (var f of note.facts) {
        var reading=consumptionReading(column,f.field || column,f.text);
        if (!reading || reading.column!==column) { return; }
        if (!reading.cycle || reading.cycle===official.cycle) { eligible=true; continue; }
        if (separate.has(reading.cycle) && separate.get(reading.cycle)!==reading.amount) { return; }
        separate.set(reading.cycle,reading.amount);
      }
      if (!eligible) { return; }
      value=(official.cycle ? official.cycle+":" : "")+official.amount;
      separate.forEach((n,c)=>retained.push(c+":"+n));
    }
    if (!value) { return; }
    compareNamedSources(column,note,value);
    var officialPrec = column !== "车载智能芯片" && column !== ENERGY_USE && isPrecisionEligibleColumn(column)
      ? resolvePrecisionGroup(column, ref.value != null ? String(ref.value) : value, note.facts)
      : null;
    if (officialPrec && officialPrec.precisionDiff && officialPrec.finest) {
      value = officialPrec.finest;
    }
    note.resolution={kind:"official",previous:row[column],value:value,priorStatus:note.status};
    note.status="采用官网值";
    note.presentation=[value,...retained];
    row[column]=note.presentation.join("|");
  }

  // Only merge equivalences for a named attribute. Retain powertrain positions,
  // version numbers, chemistry, chip suffixes and option grades.
  function equivalentTerm(column, term, row) {
    var value=term.normalize("NFKC").trim(), key=cleanText(value);
    if (column==="厂商") {
      var vnorm = factKey(column, value);
      var brand = String(row["品牌"] || "");
      if (brand==="吉利银河" && /^(?:吉利汽车|吉利银河)$/.test(vnorm)) { return "吉利银河"; }
      if (brand==="智界" && /^(?:奇瑞汽车|LUXEED智界)$/i.test(vnorm)) { return "奇瑞汽车"; }
      if (brand.includes("昊铂") && /^(?:埃安|广汽埃安新能源|广汽埃安|昊铂)$/.test(vnorm)) { return "广汽埃安新能源"; }
      if (brand.includes("享界") && /^(?:STELATO享界|北汽新能源)$/i.test(vnorm)) { return "北汽新能源"; }
      if (brand.includes("蓝电") && /^(?:赛力斯汽车|赛力斯蓝电(?:汽车)?)$/.test(vnorm)) { return "赛力斯蓝电"; }
      if (brand==="长安启源" && /^(?:长安汽车|长安启源)$/.test(vnorm)) { return "长安启源"; }
      if (brand==="吉利几何" && /^(?:吉利汽车|吉利几何)$/.test(vnorm)) { return "吉利几何"; }
      if (brand==="英力士" && /^(?:INEOS|英力士)$/i.test(vnorm)) { return "英力士"; }
      if (/^(?:仰望|仰望汽车)$/.test(vnorm)) { return "仰望汽车"; }
      if (/^(?:AITO问界|赛力斯汽车)$/i.test(vnorm)) { return "赛力斯汽车"; }
      if (brand.includes("风云") && /^(?:奇瑞汽车|奇瑞风云)$/.test(vnorm)) { return "奇瑞风云"; }
      if (brand.includes("尊界") && /^(?:MAEXTRO尊界|江淮汽车)$/i.test(vnorm)) { return "江淮汽车"; }
      if (brand.includes("北京越野") && /^(?:北京汽车|北京越野)$/.test(vnorm)) { return "北京越野"; }
      if (/^(?:东风乘用车|奕派科技)$/.test(vnorm)) { return "奕派科技"; }
      if (/^(?:埃安|广汽埃安新能源|广汽埃安)$/.test(vnorm)) { return "广汽埃安"; }
      if (/^(?:莲花跑车|路特斯)$/.test(vnorm)) { return "莲花跑车"; }
      if (/^(?:北京奔驰|北京奔驰-EQ)$/i.test(vnorm)) { return "北京奔驰"; }
      if (/^(?:大众汽车\(?安徽\)?|大众安徽)$/.test(vnorm)) { return "大众安徽"; }
      if (brand==="起亚" && /^(?:起亚|悦达起亚)$/.test(vnorm)) { return "悦达起亚"; }
      if (brand==="五十铃" && /^(?:五十铃|江西五十铃)$/.test(vnorm)) { return "江西五十铃"; }
      return vnorm;
    }
    if (column==="电芯品牌") {
      if (/^(?:弗迪|比亚迪)$/.test(value)) { return "比亚迪(弗迪)"; }
      if (/^(?:大连泰星|泰星能源)$/.test(value)) { return "泰星能源"; }
      if (/^(?:宜昌楚能|楚能|楚能新能源)$/.test(value)) { return "楚能新能源"; }
      if (/^(?:江苏耀宁|耀宁新能源)$/.test(value)) { return "耀宁新能源"; }
      if (/^(?:江苏正力|苏州正力)$/.test(value)) { return "正力新能"; }
      if (/^(?:上汽时代|时代上汽|宁德时代\(时代上汽\))$/.test(value)) { return "宁德时代(时代上汽)"; }
      if (/^(?:时代长安|宁德时代\(时代长安\))$/.test(value)) { return "宁德时代(时代长安)"; }
    }
    if (column==="车载智能系统") {
      if (/^(?:harmonyos|harmonyspace)$/i.test(key)) { return "HarmonySpace"; }
      if (row["品牌"]==="蔚来" && /^(?:nt\.?)?cedars(?:雪松)?$/i.test(key)) { return "NT.Cedar S 雪松"; }
      if (row["品牌"]==="长安启源" && /^(?:天域os|天枢智能座舱|天枢os|启源os|sdaos)$/i.test(key)) { return "天枢智能座舱"; }
      if (/^(?:华为|huawei)hicar(?:车载系统)?$/.test(key)) { return "HUAWEI HiCar"; }
      if (/^[a-zα][a-zα0-9-]*os车载智能系统$/.test(key)) { return value.replace(/车载智能系统$/,"").trim(); }
      if (["奇瑞","奇瑞风云","星途"].includes(row["品牌"]) && /^(?:lion|雄狮智云|雄狮智联|雄狮系统|雄狮智云系统)$/.test(key)) {
        return "Lion 雄狮智云";
      }
      if (row["品牌"]==="马自达" && /^(?:mazdaconnect(?:马自达悦联系统)?|马自达悦联系统)$/.test(key)) { return "MAZDA CONNECT"; }
      if (row["品牌"]==="星途" && /^(?:exeed|星途)os$/.test(key)) { return "EXEED OS"; }
      if (row["品牌"]==="东风风神" && /^windlink(?:os)?$/.test(key)) { return "WindLink OS"; }
      if (row["品牌"]==="莲花跑车" && /^(?:lotus)?hyperos$/.test(key)) { return "Lotus Hyper OS"; }
      if (["北京越野","北京汽车"].includes(row["品牌"]) && /^(?:北京|beijing)os$/.test(key)) { return "北京OS"; }
      if (row["品牌"]==="智己汽车" && /^im(?:ai)?os$/.test(key)) { return "IM AIOS"; }
      if (row["品牌"]==="创维汽车" && /^(?:小维)?aios$/.test(key)) { return "小维AIOS"; }
      if (row["品牌"]==="零跑汽车" && /^(?:leapmotor|leap)os$/.test(key)) { return "Leapmotor OS"; }
    }
    if (column==="辅助驾驶系统") {
      if (row["品牌"]==="乐道" && /^(osd|onvosmartdriving)$/.test(key)) { return "ONVO Smart Driving"; }
      if (/^(?:huaweiads(?:[/／]华为乾[崑坤]智驾)?|华为乾[崑坤](?:智驾)?(?:ads)?)$/.test(key)) { return "HUAWEI ADS"; }
      if (/^deepaladpro(?:深蓝驾驶辅助)?$/.test(key)) { return "DEEPAL AD PRO"; }
      if (/^行云智能(?:辅助驾驶|驾驶辅助)$/.test(key)) { return "行云智能驾驶辅助"; }
      if (row["品牌"]==="长安启源" && /^(?:天枢智能驾驶辅助|天枢领航pro)$/i.test(key)) { return "天枢领航Pro"; }
      if (row["品牌"]==="马自达" && /^i-?active?sense$/.test(key)) { return "i-ACTIVSENSE"; }
      if (row["品牌"]==="启辰" && /^(?:启辰)?v-?pilot$/.test(key)) { return "启辰V-Pilot"; }
      var adasBase = value.replace(/(?:超级)?辅助驾驶系统$/, "").trim();
      if (adasBase !== value && /^[A-Za-zαβγ][A-Za-z0-9αβγ .+\-]{2,}$/.test(adasBase)) { return adasBase; }
    }
    if (column==="车载智能芯片" && /^mtk?\d{4}[a-z]?$/.test(key)) { return key.toUpperCase().replace(/^MTK?/, "MT"); }
    if (column==="车载智能芯片" && row["品牌"]==="比亚迪" && /^(?:比亚迪)?d100$/i.test(key)) { return "比亚迪D100"; }
    if (column==="车载智能芯片" && /^(?:高通)?(?:骁龙)?(?:sa)?8155p?$/i.test(key)) { return "高通骁龙8155P"; }
    if (column==="辅助驾驶芯片") {
      return value.replace(/^(\d+颗\s*)?高通\s*SA(\d+[A-Z]?)$/i, "$1高通骁龙$2")
        .replace(/^(\d+颗\s*)?(地平线)?\s*征程\s*J(6[A-Z])$/i, "$1$2征程$3");
    }
    if (column==="电池类型") {
      var parts=value.replace(/\s/g,"").split(/[+\/／]/).map(s=>s.replace(/电池$/,""));
      if (parts.length && parts.every(s=>/^(?:三元锂|磷酸铁锂|磷酸锰铁锂|钠离子|钴酸锂)$/.test(s))) {
        return Array.from(new Set(parts)).sort().map(s=>s+"电池").join("+");
      }
    }
    if (column==="备胎放置方式" && value==="隐藏式") { return "后备厢内"; }
    if (column==="电机类型") {
      return factKey(column,value.replace(/(?:交流感应|交流|感应)\/?异步(?:电机)?/g,"交流异步")
        .replace(/永磁\/?同步(?:电机)?/g,"永磁同步")).replace(/(异步|同步)后/g,"$1 后");
    }
    if (/^[前后]悬挂形式$/.test(column)) {
      return factKey(column,value).replace(/^双横臂(?:式)?独立悬架$/,"双叉臂式独立悬架");
    }
    if (column==="变速箱类型") {
      if (/^(?:e-cvt无级变速(?:箱)?|电子无级变速(?:箱)?\(e-cvt\))$/.test(key)) { return "电子无级变速箱(E-CVT)"; }
      var mt=/^(\d+挡)?手动(?:变速箱)?(?:\(mt\))?$/.exec(key);
      if (mt) { return (mt[1] || "")+"手动变速箱(MT)"; }
    }
    if (column==="中控彩色屏幕") { return value.replace("触控式","触控"); }
    if (column==="导航辅助驾驶") { return roadName(value); }
    if (column==="激光雷达品牌") {
      if (/^(?:HESAI)?禾赛(?:科技)?$/i.test(value)) { return "HESAI禾赛科技"; }
      if (/^(?:Innovusion|Seyond)图达通$/i.test(value)) { return "Seyond图达通"; }
    }
    if (column==="进气形式" && /^机械\+涡轮双?增压$/.test(value)) { return "机械+涡轮双增压"; }
    return value;
  }

  // Compare complete reports for one Chinese-market trim, never whole series.
  // A less detailed report is compatible with one qualification only. It must
  // not connect two fuels, versions, chip variants or equipment grades.
  function qualifiedReport(column, names, row) {
    var ids=Array.from(names.keys());
    if (column==="能源类型") {
      var explicit=ids.filter(v=>/^(汽油|柴油)\+48v轻混(?:系统)?$/.test(v));
      if (explicit.length!==1 || !ids.every(v=>v===explicit[0] || /^48v轻混(?:系统)?$/.test(v))) { return ""; }
      var fuel=explicit[0].slice(0,2);
      var other=fuel==="汽油" ? /柴油|甲醇|天然气|氢燃料/ : /汽油|甲醇|天然气|氢燃料/;
      if (["燃料形式","燃料类型","燃油类型","燃油标号","发动机类型"].some(k=>other.test(row[k] || ""))) { return ""; }
      return names.get(explicit[0]);
    }
    if (column==="车载智能芯片" && ids.length===2) {
      var counted=ids.find(k=>/[*×][1-9]$/.test(k));
      var base=counted && counted.slice(0,-2);
      if (base && cockpitPart(base) && names.has(base)) { return names.get(counted); }
    }
    if (column==="辅助驾驶芯片") {
      var chip="", count="", nvidiaOk=true;
      for (var id of ids) {
        var m=/^(?:([1-9]\d?)颗)?(?:英伟达|nvidia)(?:drive)?(agx)?(orin|thor)(?:-?([a-z]))?(?:[*×]([1-9]\d?))?$/.exec(id);
        if (!m || (m[1] && m[5])) { nvidiaOk=false; break; }
        var model=(m[2] ? "AGX " : "")+(m[3]==="orin" ? "Orin" : "Thor")+(m[4] ? "-"+m[4].toUpperCase() : "");
        var qty=m[1] || m[5] || "";
        if ((chip && chip!==model) || (count && qty && count!==qty)) { return ""; }
        chip=model;
        if (qty) { count=qty; }
      }
      if (nvidiaOk && chip) { return (count ? count+"颗 " : "")+"英伟达 Drive "+chip; }
      var baseKey="", baseLabel="", gCount="";
      for (var entry of names.entries()) {
        var gm=/^(?:([1-9]\d?)颗)?(.+?)(?:[*×]([1-9]\d?))?$/.exec(entry[0]);
        if (!gm || !gm[2] || (gm[1] && gm[3])) { return ""; }
        var gQty=gm[1] || gm[3] || "";
        if ((baseKey && baseKey!==gm[2]) || (gCount && gQty && gCount!==gQty)) { return ""; }
        baseKey=gm[2];
        if (gQty) { gCount=gQty; }
        if (!baseLabel || !/^(?:\d+颗)|[*×]\d+$/.test(entry[1])) {
          baseLabel=entry[1].replace(/^\d+颗\s*/,"").replace(/\s*[*×]\s*\d+$/,"").trim();
        }
      }
      return baseKey ? (gCount ? gCount+"颗 " : "")+baseLabel : "";
    }
    if (ids.length!==2) { return ""; }
    if (column==="辅助驾驶系统") {
      var branded=ids.find(k=>/^天神之眼[a-z]\(dipilot\d+\)$/.test(k));
      if (branded && (names.has(branded.slice(branded.indexOf("(")+1,-1)) || names.has("dipilot"))) { return names.get(branded); }
      var dipilotVer=ids.find(k=>/^dipilot\d{2,3}$/.test(k));
      if (dipilotVer && names.has("dipilot")) { return names.get(dipilotVer); }
      var ads=ids.find(k=>/^(?:华为乾[崑坤](?:智驾)?|huawei)ads\d+(?:\.\d+)?(?:max|pro|ultra)?(?:高阶版|超阶版|增强版)?$/.test(k));
      if (ads && names.has("huaweiads")) { return names.get(ads); }
      var qianli=ids.find(k=>/^千里浩瀚h\d+$/.test(k));
      if (qianli && names.has("千里浩瀚")) { return names.get(qianli); }
    }
    if (column==="车载智能系统" && ["比亚迪","方程豹","腾势","仰望"].includes(row["品牌"])) {
      var dilink = ids.find(k=>/^dilink\d{2,3}$/.test(k));
      if (dilink && names.has("dilink")) { return names.get(dilink); }
    }
    if (column==="车载智能系统" || column==="辅助驾驶系统") {
      for (var value of names.values()) {
        var version=/^(.+?)\s*\d+\.\d+(?:\.\d+)?(?:\s*(?:Max|Pro|Ultra|Plus))?$/i.exec(value);
        if (version && cleanText(version[1]).length >= 2 && names.has(cleanText(version[1]))) { return value; }
      }
    }
    return "";
  }

  function separateSystemLayers(row,column,note,readings) {
    if (note.official || note.alternatives || !["车载智能系统","辅助驾驶系统"].includes(column)) { return false; }
    // These are roles in the manufacturer's terminology, not interchangeable names.
    var roles=row["品牌"]==="蔚来" ? (column==="车载智能系统" ? [
      ["整车智能系统",/^(?:nt\.?)?cedars(?:雪松)?$/,"NT.Cedar S 雪松"],
      ["底层操作系统",/^skyos(?:[·・]?天枢)?$/,"SkyOS·天枢"]
    ] : [
      ["感知系统",/^aquila(?:蔚来超感系统)?$/,"AQUILA"],
      ["辅助驾驶",/^niopilot$/,"NIO Pilot"],
      ["领航功能",/^nop\+?$/]
    ]) : row["品牌"]==="别克" && column==="车载智能系统" ? [
      ["座舱系统",/^至境os$/,"至境 OS"],["互联技术",/^econnect$/,"eConnect"]
    ] : [];
    if (!roles.length) { return false; }
    var parts=new Map();
    for (var raw of readings) {
      var key=cleanText(raw);
      if (key==="●") { continue; }
      var hit=roles.find(r=>r[1].test(key));
      if (!hit) { return false; }
      var value=hit[2] || key.toUpperCase();
      if (parts.has(hit[0]) && parts.get(hit[0])!==value) { return false; }
      parts.set(hit[0],value);
    }
    if (parts.size<2) { return false; }
    var ordered=roles.map(r=>r[0]).filter(role=>parts.has(role));
    var primary=column==="辅助驾驶系统" ? (parts.get("辅助驾驶") || parts.get("领航功能")) : parts.get(ordered[0]);
    note.presentation=ordered.map(role=>role+"："+parts.get(role));
    note.resolution={kind:"layers",previous:row[column],value:primary,priorStatus:note.status};
    note.status="按系统用途分列";
    row[column]=primary;
    return true;
  }

  function reconcileTerms(row, column, note) {
    if (!/^(?:厂商|电芯品牌|能源类型|辅助驾驶芯片|车载智能系统|辅助驾驶系统|车载智能芯片|电池类型|电机类型|前悬挂形式|后悬挂形式|变速箱类型|中控彩色屏幕|备胎放置方式|导航辅助驾驶|激光雷达品牌|转向类型|进气形式|发动机特有技术)$/.test(column)) { return; }
    var qualified=["能源类型","辅助驾驶芯片","车载智能芯片","辅助驾驶系统","车载智能系统"].includes(column);
    if (qualified && (/[○◯×]|选装|选配/.test(String(row[column])+"|"+String(note.presentation || "")) ||
        (column==="辅助驾驶芯片" && /选配|○/.test(row[DRIVING_ASSIST_TOPS_COLUMN] || "")))) { return; }
    var readings=note.facts.map(f=>f.text);
    if (separateSystemLayers(row,column,note,readings)) { return; }
    if (note.official) { readings.push(note.official.value); }
    var names=new Map(), namedReadings=new Set();
    for (var raw of readings) {
      var text=String(raw || "").trim();
      if (/^(●|标配|标准配置|支持)$/.test(text)) { continue; }
      if (!text || /[○◯×]|选装|选配|未配备|不支持/.test(text) || flagSymbol(text)) { return; }
      var original=text.replace(/^(?:●|标配)\s*/,"");
      namedReadings.add(original);
      var name=equivalentTerm(column,original,row);
      if (!name || !isObservedColumnSegment(name)) { return; }
      var key=cleanText(name);
      if (!names.has(key)) { names.set(key,name); }
    }
    var precise=qualified && namedReadings.size>=2 && qualifiedReport(column,names,row);
    if (precise) {
      note.resolution={kind:"qualified",previous:row[column],value:precise,priorStatus:note.status};
      note.status="同一规格的不同详略";
      note.aliases=Array.from(namedReadings,v=>[v,precise]);
      delete note.presentation;
      row[column]=precise;
      return;
    }
    if (column==="能源类型" || column==="辅助驾驶芯片") { return; }
    if (names.size===2 && column==="电芯品牌") {
      var cvals = Array.from(names.values());
      var ckeys = Array.from(names.keys());
      var subIdx = cvals.findIndex(v => /^([^(]+)\([^()]+\)$/.test(v));
      if (subIdx !== -1) {
        var parentName = /^([^(]+)\(/.exec(cvals[subIdx])[1];
        var otherIdx = 1 - subIdx;
        if (cvals[otherIdx] === parentName) { names.delete(ckeys[otherIdx]); }
      }
    }
    if (names.size===2 && column==="变速箱类型" && Array.from(names.keys()).some(k=>/^\d+挡手动变速箱\(mt\)$/.test(k))) {
      names.delete("手动变速箱(mt)");
    }
    // Size and panel technology are complementary, never discard the size label.
    var complementary=column==="中控彩色屏幕" && names.size===2 && names.has("大屏") &&
      Array.from(names.keys()).some(k=>/^触控(?:液晶|oled)屏$/.test(k));
    if (names.size===2 && /悬挂形式$/.test(column)) {
      if (names.has("双球节麦弗逊式独立悬架")) { names.delete("麦弗逊式独立悬架"); }
      if (names.has("h臂多连杆式独立悬架")) { names.delete("多连杆式独立悬架"); }
    }
    if (names.size===2 && column==="发动机特有技术" && names.has("vtec") && names.has("vtecturbo") &&
        /涡轮增压/.test(String(row["进气形式"] || "")) && !flagged(row[AUDIT].notes.get("进气形式"))) {
      names.delete("vtec");
    }
    if (names.size===2 && column==="电机类型" && names.has("永磁同步") &&
        !flagged(row[AUDIT].notes.get("电机布局")) && !flagged(row[AUDIT].notes.get("驱动方式"))) {
      var motorCtx = String(row["电机布局"] || "") + " " + String(row["驱动方式"] || "");
      var multiMotor = /前\+后|双电机|三电机|四电机|四驱/.test(motorCtx);
      if (!multiMotor && names.has("后永磁同步") && (/后置/.test(motorCtx)) && !/前置/.test(motorCtx) &&
          !isObservedColumnSegment(row["前电动机最大功率(kW)"])) {
        names.delete("永磁同步");
      } else if (!multiMotor && names.has("前永磁同步") && (/前置/.test(motorCtx)) && !/后置/.test(motorCtx) &&
          !isObservedColumnSegment(row["后电动机最大功率(kW)"])) {
        names.delete("永磁同步");
      }
    }
    if ((!complementary && names.size!==1) || namedReadings.size<2) { return; }
    var value=Array.from(names.values()).join("|");
    note.resolution={kind:complementary ? "complementary" : "equivalent",previous:row[column],value,priorStatus:note.status};
    note.status=complementary ? "分项归并" : "同义归并";
    if (qualified) { note.aliases=Array.from(namedReadings,v=>[v,value]); }
    delete note.presentation;
    row[column]=value;
  }

  // Preserve candidate evidence until all providers, option packages and
  // unit aliases have been reconciled. Do not let an unrelated source vote.
  var MANUFACTURER_REPORTS=Symbol("manufacturer-reports");
  function rememberSpecification(row, field, value, reference, exact) {
    var records=row[MANUFACTURER_REPORTS] || (row[MANUFACTURER_REPORTS]=new Map());
    var key=field.replace(/数量\(个\)$/,"数量");
    if (!records.has(key)) { records.set(key,[]); }
    records.get(key).push({value,reference,exact});
  }

  var OFFICIAL_BACKFILL_COLUMNS = new Set(["最小转弯半径(m)", "风阻系数(Cd)", "前排座椅放平"]);
  var PRECISION_EXCLUDED_COLUMNS = new Set([
    "品牌", "车系", "厂商", "车型名称", "年款", "上市时间", "上市状态",
    "数据来源", "经销商参考价", "快充电量(%)", "快充时间[h]", "挡位数", "座位数(个)", "车门数(个)"
  ]);
  var PRECISION_UNIT_ALIASES = {
    "米": "m", "m": "m", "秒": "s", "s": "s", "小时": "h", "h": "h",
    "分钟": "min", "min": "min", "升": "l", "l": "l", "kw": "kw",
    "n·m": "nm", "nm": "nm", "kwh": "kwh", "km/h": "km/h", "km": "km",
    "cd": "cd", "°": "°", "mm": "mm", "kg": "kg", "wh/kg": "wh/kg",
    "l/100km": "l/100km", "kwh/100km": "kwh/100km", "英寸": "in", "寸": "in",
    "ps": "ps", "马力": "ps", "ml": "ml", "%": "%", "万": "万"
  };

  function isPrecisionEligibleColumn(column) {
    if (!column || PRECISION_EXCLUDED_COLUMNS.has(column) || SENSOR_TOTAL.test(column) ||
        TIRE_SPEC_COLUMNS.has(column) || columnType(column) === "equipment") { return false; }
    if (/分辨率|轮胎|质保|保修|ID|编码|编号|型号|接口|气囊|扬声器|摄像头|雷达|喇叭|数量|个数/i.test(column)) { return false; }
    if (!/(?:系数|指数|常数|倍数)/.test(column) && /数(?:\(个\))?$/.test(column)) { return false; }
    return true;
  }

  function decimalPlaceCount(numStr) {
    var idx = numStr.indexOf(".");
    return idx === -1 ? 0 : numStr.length - idx - 1;
  }

  function decimalHalfUpEqual(finest, coarser) {
    var fParts = finest.split("."), cParts = coarser.split(".");
    var fDec = fParts[1] || "", cDec = cParts[1] || "";
    if (cDec.length >= fDec.length) { return canonicalDecimal(finest) === canonicalDecimal(coarser); }
    var fInt = fParts[0], cInt = cParts[0];
    var scaled = BigInt(fInt + fDec.slice(0, cDec.length));
    var nextDigit = Number(fDec[cDec.length]);
    var rounded = nextDigit >= 5 ? scaled + 1n : scaled;
    return rounded === BigInt(cInt + cDec);
  }

  function columnExpectedUnit(column) {
    if (column === "官方指导价") { return "万"; }
    if (/屏幕尺寸|仪表尺寸/.test(column)) { return "in"; }
    var m = /[\(\[（](kWh\/100km|L\/100km|Wh\/kg|km\/h|N·m|kWh|min|Nm|kW|km|mm|kg|Cd|mL|Ps|°|%|m|s|h|L)[\)\]）]$/i.exec(column);
    if (!m) { return ""; }
    return PRECISION_UNIT_ALIASES[m[1].toLowerCase()] || m[1].toLowerCase();
  }

  function parsePrecisionScalar(column, raw) {
    if (!isPrecisionEligibleColumn(column) || raw == null) { return null; }
    var v = String(raw).normalize("NFKC").trim();
    if (!v || /[|○◯●选装标配实测路测~～±≤≥<>]/.test(v)) { return null; }
    var expectedUnit = columnExpectedUnit(column);
    var cycle = "", unit = "";
    if (column === "官方指导价") {
      if (/万$/.test(v)) { unit = "万"; v = v.replace(/\s*万$/, "").trim(); }
    } else if (/^(?:最大功率|发动机最大功率)\(kW\)$/i.test(column)) {
      var pm = /^(\d+(?:\.\d+)?)(?:kW)?\s*[（(]([\d.]+)\s*Ps[）)]$/i.exec(v);
      if (pm) {
        if (Math.abs(Number(pm[1]) * 1.35962 - Number(pm[2])) > 1) { return null; }
        v = pm[1];
        unit = "kw";
      }
    }
    var cm = /^(WLTC|CLTC|NEDC|WLTP|EPA|工信部)\s*[:：]\s*(.+)$/i.exec(v);
    if (cm) {
      cycle = cm[1] === "工信部" ? "工信部" : cm[1].toUpperCase();
      v = cm[2].trim();
    }
    var um = /^(\d+(?:\.\d+)?)\s*(kWh\/100km|L\/100km|Wh\/kg|km\/h|N·m|kWh|min|Nm|kW|km|mm|kg|Cd|mL|Ps|英寸|小时|分钟|马力|米|秒|升|寸|万|°|%|m|s|h|L)$/i.exec(v);
    if (um) {
      v = um[1];
      unit = PRECISION_UNIT_ALIASES[um[2].toLowerCase()] || um[2].toLowerCase();
    }
    if (unit && (!expectedUnit || unit !== expectedUnit)) { return null; }
    if (!/^\d+(?:\.\d+)?$/.test(v)) { return null; }
    return { num: v, dec: decimalPlaceCount(v), cycle: cycle, unit: unit || expectedUnit };
  }

  function precisionBoundsAllowed(column, minDec, maxDec) {
    if (column === "官方指导价") { return minDec >= 2 && maxDec >= 3 && maxDec <= 4; }
    if (column === "风阻系数(Cd)") { return minDec >= 2; }
    if (/油耗|耗电量|电耗|消耗量/.test(column) && minDec < 1) { return false; }
    return true;
  }

  function comparePrecisionScalars(column, pa, pb) {
    if (!pa || !pb) { return null; }
    if (pa.cycle !== pb.cycle) { return null; }
    if (pa.unit && pb.unit && pa.unit !== pb.unit) { return null; }
    var cyclePrefix = pa.cycle ? pa.cycle + ":" : "";
    if (pa.dec === pb.dec) {
      var ca = canonicalDecimal(pa.num), cb = canonicalDecimal(pb.num);
      return ca === cb ? { equal: true, precisionDiff: false, finest: cyclePrefix + ca, finestRaw: pa.num } : null;
    }
    var minDec = Math.min(pa.dec, pb.dec), maxDec = Math.max(pa.dec, pb.dec);
    if (!precisionBoundsAllowed(column, minDec, maxDec)) { return null; }
    var finest = pa.dec > pb.dec ? pa : pb, coarser = pa.dec > pb.dec ? pb : pa;
    if (!decimalHalfUpEqual(finest.num, coarser.num)) { return null; }
    return { equal: true, precisionDiff: true, finest: cyclePrefix + canonicalDecimal(finest.num), finestRaw: finest.num, coarserRaw: coarser.num };
  }

  function resolvePrecisionGroup(column, officialRaw, candidates) {
    var po = parsePrecisionScalar(column, officialRaw);
    if (!po || !candidates || !candidates.length) { return null; }
    var items = [po];
    for (var i = 0; i < candidates.length; i += 1) {
      var parsed = extractFactPrecisionScalar(column, candidates[i]);
      if (!parsed) { return null; }
      items.push(parsed);
    }
    if (new Set(items.map(function (x) { return x.cycle; })).size > 1) { return null; }
    if (new Set(items.map(function (x) { return x.unit; }).filter(Boolean)).size > 1) { return null; }
    var decs = items.map(function (x) { return x.dec; });
    var minDec = Math.min.apply(null, decs), maxDec = Math.max.apply(null, decs);
    var finestSet = Array.from(new Set(items.filter(function (x) { return x.dec === maxDec; }).map(function (x) { return x.num; })));
    if (finestSet.length !== 1) { return null; }
    var finestRaw = finestSet[0];
    if (minDec < maxDec && !precisionBoundsAllowed(column, minDec, maxDec)) { return null; }
    if (!items.every(function (x) { return decimalHalfUpEqual(finestRaw, x.num); })) { return null; }
    var cyclePrefix = po.cycle ? po.cycle + ":" : "";
    return {
      equal: true,
      precisionDiff: new Set(items.map(function (x) { return canonicalDecimal(x.num); })).size > 1,
      finest: cyclePrefix + canonicalDecimal(finestRaw),
      finestRaw: finestRaw
    };
  }

  function decimalPrecisionPairMatch(column, aRaw, bRaw) {
    return comparePrecisionScalars(column, parsePrecisionScalar(column, aRaw), parsePrecisionScalar(column, bRaw));
  }

  function extractFactPrecisionScalar(column, fact) {
    if (!fact || typeof fact !== "object") { return parsePrecisionScalar(column, fact); }
    var parsedText = parsePrecisionScalar(column, fact.text);
    var res = parsedText;
    if (fact.rawScalar != null && String(fact.rawScalar).trim() !== "") {
      var parsedScalar = parsePrecisionScalar(column, fact.rawScalar);
      if (parsedScalar && (!parsedText || canonicalDecimal(parsedScalar.num) === canonicalDecimal(parsedText.num))) {
        if (!parsedScalar.cycle && parsedText && parsedText.cycle) { parsedScalar.cycle = parsedText.cycle; }
        res = parsedScalar;
      }
    }
    var raw = fact.raw != null ? String(fact.raw).trim() : "";
    if (res === parsedText && raw) {
      var candidate = parsePrecisionScalar(column, raw);
      if (!candidate && !raw.includes("|") && raw.includes(" · ")) {
        var tail = stripSourceSegmentPrefix(raw.slice(raw.indexOf(" · ") + 3).trim());
        candidate = parsePrecisionScalar(column, tail);
      }
      if (candidate && (!parsedText || canonicalDecimal(candidate.num) === canonicalDecimal(parsedText.num))) {
        if (!candidate.cycle && parsedText && parsedText.cycle) { candidate.cycle = parsedText.cycle; }
        res = candidate;
      }
    }
    if (!res) { return null; }
    var fieldName = fact.field || (raw.includes(" · ") ? raw.slice(0, raw.indexOf(" · ")).trim() : "");
    if (column === ENERGY_USE || column === ROAD_TEST_USE) {
      var reading = consumptionReading(column, fieldName || column, fact.text);
      if (!reading || reading.column !== column) { return null; }
      if (!res.cycle && reading.cycle) { res = Object.assign({}, res, { cycle: reading.cycle }); }
    }
    if (!res.cycle && fieldName) {
      var fc = fieldName.match(/CLTC|WLTC|NEDC|WLTP|EPA|工信部/i);
      if (fc) { res = Object.assign({}, res, { cycle: fc[0] === "工信部" ? "工信部" : fc[0].toUpperCase() }); }
    }
    return res;
  }

  function factPrecisionPairMatch(column, target, fact) {
    return comparePrecisionScalars(column, parsePrecisionScalar(column, target), extractFactPrecisionScalar(column, fact));
  }

  function reconcileDecimalPrecision(row, column, note) {
    if (!isPrecisionEligibleColumn(column) || column === "快充时间[min]" || !flagged(note) || note.alternatives) { return false; }
    if (note.official && !note.official.trimVerified) { return false; }
    var items = (note.facts || []).map(function (f) {
      return extractFactPrecisionScalar(column, f);
    });
    if (note.official?.trimVerified && note.official.value != null && String(note.official.value).trim() !== "") {
      items.push(parsePrecisionScalar(column, note.official.value));
    }
    if (items.length < 2 || items.some(function (x) { return !x; })) { return false; }
    var cycles = new Set(items.map(function (x) { return x.cycle; }));
    var units = new Set(items.map(function (x) { return x.unit; }).filter(Boolean));
    if (cycles.size > 1 || units.size > 1) { return false; }
    var decs = items.map(function (x) { return x.dec; });
    var minDec = Math.min.apply(null, decs), maxDec = Math.max.apply(null, decs);
    if (minDec === maxDec || !precisionBoundsAllowed(column, minDec, maxDec)) { return false; }
    if (new Set(items.map(function (x) { return canonicalDecimal(x.num); })).size < 2) { return false; }
    var finestSet = Array.from(new Set(items.filter(function (x) { return x.dec === maxDec; }).map(function (x) { return x.num; })));
    if (finestSet.length !== 1) { return false; }
    var finest = finestSet[0];
    if (!items.every(function (x) { return decimalHalfUpEqual(finest, x.num); })) { return false; }
    var finestDisplay = canonicalDecimal(finest);
    var isPriceCol = column === "官方指导价";
    var sharedCycle = Array.from(cycles)[0] || "";
    var display = isPriceCol ? finestDisplay + "万" : (sharedCycle ? sharedCycle + ":" + finestDisplay : finestDisplay);
    note.resolution = {kind: "precision", previous: row[column], value: display, priorStatus: note.status};
    if (note.official?.trimVerified) {
      note.status = "车企核实";
      delete note.differingSources;
      note.panelStatus = "一致";
    } else {
      note.status = "精度已核对";
    }
    delete note.presentation;
    row[column] = display;
    return true;
  }

  function reconcileResolution(row, column, note) {
    if (!/分辨率/.test(column) || !flagged(note)) { return false; }
    var vals = (note.facts || []).map(function (f) { return String(f.text || "").trim(); }).filter(Boolean);
    if (vals.length < 2) { return false; }
    var parsed = vals.map(function (v) {
      var m = /^(\d+(?:\.\d+)?K)\s*[\(（]\s*(\d{3,4})\s*[x×*]\s*(\d{3,4})\s*[\)）]$/i.exec(v);
      if (m) { return {raw: v, tier: m[1].toUpperCase(), coords: m[2] + "x" + m[3]}; }
      var c = /^(\d{3,4})\s*[x×*]\s*(\d{3,4})$/i.exec(v);
      if (c) { return {raw: v, tier: "", coords: c[1] + "x" + c[2]}; }
      var compact = /^(\d{4})(\d{4})$/.exec(v);
      if (compact) { return {raw: v, tier: "", coords: compact[1] + "x" + compact[2]}; }
      var t = /^(\d+(?:\.\d+)?K)$/i.exec(v);
      if (t) { return {raw: v, tier: t[1].toUpperCase(), coords: ""}; }
      return null;
    });
    if (parsed.some(function (x) { return !x; })) { return false; }
    var coords = Array.from(new Set(parsed.map(function (x) { return x.coords; }).filter(Boolean)));
    var tiers = Array.from(new Set(parsed.map(function (x) { return x.tier; }).filter(Boolean)));
    if (coords.length > 1 || tiers.length > 1) { return false; }
    if (!coords.length && !tiers.length) { return false; }
    var best = parsed.find(function (x) { return x.tier && x.coords; }) || parsed.find(function (x) { return x.coords; }) || parsed[0];
    var value = best.tier && best.coords ? best.tier + "(" + best.coords + ")" : (best.coords || best.tier);
    note.resolution = {kind: "resolution", previous: row[column], value: value, priorStatus: note.status};
    note.status = "分辨率格式已核对";
    delete note.presentation;
    row[column] = value;
    return true;
  }

  function reconcileEngineShorthand(row, column, note) {
    if (column !== "发动机" || !flagged(note)) { return false; }
    var vals = (note.facts || []).map(function (f) { return String(f.text || "").trim(); }).filter(Boolean);
    if (vals.length < 2) { return false; }
    var full = [], shortHp = [];
    for (var i = 0; i < vals.length; i++) {
      var v = vals[i];
      var sh = /^增程器\s*(\d{2,4})\s*马力$/.exec(v);
      if (sh) { shortHp.push(sh[1]); continue; }
      var fm = /^(\d\.\d[TL])\s*(\d{2,4})\s*马力(\s*[LVH]\d+)?$/i.exec(v);
      if (fm) { full.push({text: v, hp: fm[2], pre: fm[1].toUpperCase(), suf: (fm[3] || "").trim().toUpperCase()}); continue; }
      return false;
    }
    if (full.length && shortHp.length) {
      var uniqueFull = Array.from(new Set(full.map(function (x) { return x.text; })));
      var hpSet = Array.from(new Set(full.map(function (x) { return x.hp; }).concat(shortHp)));
      if (uniqueFull.length !== 1 || hpSet.length !== 1) { return false; }
      note.resolution = {kind: "engine-shorthand", previous: row[column], value: uniqueFull[0], priorStatus: note.status};
      note.status = "同类细分，保留具体描述";
      delete note.presentation;
      row[column] = uniqueFull[0];
      return true;
    }
    if (full.length >= 2 && !shortHp.length) {
      var pres = new Set(full.map(function (x) { return x.pre + "|" + x.suf; }));
      var hps = full.map(function (x) { return Number(x.hp); });
      if (pres.size !== 1 || Math.max.apply(null, hps) - Math.min.apply(null, hps) !== 1) { return false; }
      var kw = 0;
      var kwCols = ["最大功率(kW)", "发动机最大功率(kW)"];
      for (var k = 0; k < kwCols.length; k++) {
        if (flagged(row[AUDIT].notes.get(kwCols[k]))) { continue; }
        var km = /^(\d+(?:\.\d+)?)/.exec(String(row[kwCols[k]] || "").trim());
        if (km && Number(km[1]) > 0) { kw = Number(km[1]); break; }
      }
      if (!kw) { return false; }
      var exp = kw * 1.359621617;
      if (!hps.every(function (n) { return Math.abs(n - Math.round(exp)) <= 1; })) { return false; }
      var pick = full.reduce(function (a, b) {
        return Math.abs(Number(a.hp) - exp) <= Math.abs(Number(b.hp) - exp) ? a : b;
      }).text;
      note.resolution = {kind: "kw-ps-rounding", previous: row[column], value: pick, priorStatus: note.status};
      note.status = "功率马力换算舍入核对";
      delete note.presentation;
      row[column] = pick;
      return true;
    }
    return false;
  }

  function reconcileKwPsRounding(row, column, note) {
    var kwCandidates = column === "最大马力(Ps)" ? ["最大功率(kW)", "发动机最大功率(kW)"]
      : column === "电动机总马力(Ps)" ? ["电动机总功率(kW)"]
      : column === "系统综合马力(Ps)" ? ["系统综合功率(kW)"] : null;
    if (!kwCandidates || !flagged(note)) { return false; }
    var kw = 0;
    for (var i = 0; i < kwCandidates.length; i++) {
      var kc = kwCandidates[i];
      if (flagged(row[AUDIT].notes.get(kc))) { continue; }
      var rawKw = String(row[kc] || "").trim();
      var m = /^(\d+(?:\.\d+)?)$/.exec(rawKw);
      if (m && Number(m[1]) > 0) { kw = Number(m[1]); break; }
    }
    if (!kw) { return false; }
    var psVals = (note.facts || []).map(function (f) { return String(f.text || "").trim(); }).filter(Boolean);
    if (psVals.length < 2 || !psVals.every(function (v) { return /^\d+(?:\.\d+)?$/.test(v); })) { return false; }
    var nums = psVals.map(Number);
    var expected = kw * 1.359621617;
    if (!nums.every(function (n) { return Math.abs(n - Math.round(expected)) <= 1; })) { return false; }
    if (Math.max.apply(null, nums) - Math.min.apply(null, nums) > 1.05) { return false; }
    var best = psVals.reduce(function (a, b) {
      return Math.abs(Number(a) - expected) <= Math.abs(Number(b) - expected) ? a : b;
    });
    note.resolution = {kind: "kw-ps-rounding", previous: row[column], value: best, priorStatus: note.status};
    note.status = "功率马力换算舍入核对";
    delete note.presentation;
    row[column] = best;
    return true;
  }

  function isValidEngineModelCode(text) {
    var compact = String(text || "").replace(/\s+/g, "");
    if (!/^[A-Z0-9][A-Z0-9\- ]{2,24}$/i.test(text)) { return false; }
    if (/^\d+(?:\.\d+)?[TL]?$/i.test(compact)) { return false; }
    return /[A-Z]/i.test(compact) || compact.length >= 6;
  }

  function reconcileEngineModel(row, column, note) {
    if (column !== "发动机型号" || !flagged(note)) { return false; }
    var facts = note.facts || [];
    if (facts.length < 2) { return false; }
    var codes = [];
    for (var i = 0; i < facts.length; i += 1) {
      var t = String(facts[i].text || "").normalize("NFKC").trim();
      if (!t || /^(?:0+(?:\.0+)?T?|T|-|—|待查|未知)$/i.test(t) || /^\d\.\d[TL]?\s*\d{2,4}\s*马力/i.test(t)) { continue; }
      if (!isValidEngineModelCode(t)) { return false; }
      codes.push(t);
    }
    if (!codes.length) { return false; }
    var uniq = Array.from(new Set(codes));
    var chosen = "";
    if (uniq.length === 1) {
      chosen = uniq[0];
    } else if (uniq.length === 2) {
      var sorted = uniq.slice().sort(function (a, b) { return b.length - a.length; });
      var full = sorted[0], shortCode = sorted[1];
      var fm = /^(?:EA\d{3}-?|ECOBOOST)([A-Z0-9]{3,})$/i.exec(full.replace(/\s+/g, ""));
      if (fm && fm[1].toUpperCase() === shortCode.replace(/\s+/g, "").toUpperCase()) {
        chosen = full;
      } else if (/^[A-Z0-9]{4,8}$/i.test(shortCode) && full.toUpperCase().startsWith(shortCode.toUpperCase() + "-") &&
          /^[A-Z0-9]{2,}$/i.test(full.slice(shortCode.length + 1))) {
        chosen = full;
      }
    }
    if (!chosen || !isValidEngineModelCode(chosen)) { return false; }
    note.resolution = {kind: "engine-model", previous: row[column], value: chosen, priorStatus: note.status};
    note.status = "发动机型号已核对";
    delete note.presentation;
    row[column] = chosen;
    return true;
  }

  function reconcileCameraPixels(row, column, note) {
    if (!/^(?:前方感知|环视|环境感知)摄像头像素$/.test(column) || !flagged(note)) { return false; }
    var facts = note.facts || [];
    if (facts.length < 2) { return false; }
    var pixels = new Set(), counts = new Set();
    for (var i = 0; i < facts.length; i += 1) {
      var text = String(facts[i].text || "").normalize("NFKC").trim();
      var header = String(facts[i].raw || "").split(" · ")[0].normalize("NFKC");
      if (/^(?:●|支持|标配|标准配置)$/.test(text)) { continue; }
      var m = /^(\d+(?:\.\d+)?)\s*(万(?:像素)?)?(?:\s*[x×*]\s*(\d+))?$/i.exec(text);
      if (!m) { return false; }
      if (!m[2] && !/摄像头像素(?:\[万\]|\(万\))$/.test(header)) { return false; }
      pixels.add(canonicalDecimal(m[1]));
      if (m[3]) { counts.add(Number(m[3])); }
    }
    if (pixels.size !== 1 || counts.size > 1) { return false; }
    var px = Array.from(pixels)[0];
    var cnt = counts.size === 1 ? Array.from(counts)[0] : 0;
    var value = cnt ? px + "万×" + cnt : px + "万";
    note.resolution = {kind: "camera-pixel", previous: row[column], value: value, priorStatus: note.status};
    note.status = "像素与数量已核对";
    delete note.presentation;
    row[column] = value;
    return true;
  }

  function reconcileFastChargeHourRounding(row, column, note) {
    if (column !== "快充时间[h]" || !flagged(note) || note.official || note.alternatives) { return false; }
    if (flagged(row[AUDIT].notes.get("快充电量(%)")) || flagged(row[AUDIT].notes.get("快充时间[min]"))) { return false; }
    var vals = (note.facts || []).map(function (f) { return String(f.text || "").trim(); });
    if (vals.length < 2 || !vals.every(function (v) { return /^\d+\.\d{2}$/.test(v); })) { return false; }
    var cents = Array.from(new Set(vals.map(function (v) { return Math.round(Number(v) * 100); }))).sort(function (a, b) { return a - b; });
    if (cents.length !== 2 || cents[1] - cents[0] !== 1) { return false; }
    var lo = cents[0], hi = cents[1];
    // 仅匹配严格落在 (lo/100, hi/100) 开区间内的唯一整数分钟，排除 0.24 vs 0.25 等边界或跨分钟差异。
    var minStart = Math.floor((lo * 60) / 100) + 1;
    var minEnd = Math.ceil((hi * 60) / 100) - 1;
    if (minStart !== minEnd || minStart <= 0) { return false; }
    var minute = minStart;
    var rawMin = String(row["快充时间[min]"] || "").trim();
    if (rawMin && !isMissingColumnObservation(rawMin)) {
      if (!/^\d+(?:\.\d+)?$/.test(rawMin) || Math.abs(Number(rawMin) - minute) > 1e-6) { return false; }
    }
    var rounded = (Math.round((minute * 100) / 60) / 100).toFixed(2);
    note.resolution = {kind: "charge-hour-rounding", previous: row[column], value: rounded, priorStatus: note.status};
    note.status = "快充小时分钟换算核对";
    delete note.presentation;
    row[column] = rounded;
    return true;
  }

  function reconcileDisplacementUnits(row, column, note) {
    if (column !== "排量(L)" || !flagged(note) || note.official || note.alternatives) { return false; }
    var vals = (note.facts || []).map(function (f) { return String(f.text || "").trim(); }).filter(Boolean);
    if (vals.length < 2) { return false; }
    var liters = [], mlCount = 0, norm = new Set();
    for (var i = 0; i < vals.length; i += 1) {
      var v = vals[i];
      if (/^\d+(?:\.\d+)?$/.test(v)) {
        var n = Number(v);
        if (n >= 0.3 && n <= 16) {
          liters.push(v);
          norm.add(n.toFixed(1));
          continue;
        }
        if (/^\d{3,5}$/.test(v) && n >= 500 && n <= 16000) {
          mlCount += 1;
          norm.add((Math.round(n / 100) / 10).toFixed(1));
          continue;
        }
      }
      return false;
    }
    if (!liters.length || !mlCount || norm.size !== 1) { return false; }
    var chosen = liters.find(function (v) { return v.includes("."); }) || Array.from(norm)[0];
    note.resolution = {kind: "displacement-unit", previous: row[column], value: chosen, priorStatus: note.status};
    note.status = "排量单位已核对";
    delete note.presentation;
    row[column] = chosen;
    return true;
  }

  function reconcileCvtGearCount(row, column, note) {
    if (column !== "挡位数" || !flagged(note) || note.official || note.alternatives) { return false; }
    var notes = row[AUDIT] && row[AUDIT].notes;
    var gbCols = ["变速箱类型", "变速箱", "变速箱描述"];
    var gbParts = [];
    for (var ci = 0; ci < gbCols.length; ci += 1) {
      if (flagged(notes && notes.get(gbCols[ci]))) { return false; }
      var rawGb = String(row[gbCols[ci]] || "").trim();
      if (!rawGb) { continue; }
      if (/[|｜]/.test(rawGb)) { return false; }
      gbParts.push(rawGb);
    }
    if (!gbParts.length) { return false; }
    var nonCvtRe = /(?:^|[^A-Za-z])(?:\d{1,2}\s*)?(?:AT|MT|AMT|DCT)(?:$|[^A-Za-z0-9])|双离合|手自一体|手动|(?:[2-9]|[1-9]\d+)\s*[挡档]\s*DHT/i;
    var singleDhtRe = /(?:^|[^0-9])(?:1|单)[挡档]\s*DHT|E-?CVT/i;
    var cvtRe = /CVT|无级变速/i;
    var sawSingleDht = false, sawPureCvt = false;
    for (var gi = 0; gi < gbParts.length; gi += 1) {
      var part = gbParts[gi];
      if (nonCvtRe.test(part)) { return false; }
      if (singleDhtRe.test(part)) { sawSingleDht = true; }
      else if (cvtRe.test(part)) { sawPureCvt = true; }
    }
    if (sawSingleDht && sawPureCvt) { return false; }
    var isSingleDht = sawSingleDht;
    var isCvt = sawPureCvt;
    if (!isCvt && !isSingleDht) { return false; }
    var vals = (note.facts || []).map(function (f) { return String(f.text || "").trim(); }).filter(Boolean);
    var uniq = Array.from(new Set(vals));
    if (uniq.length !== 2 || !uniq.includes("无级变速")) { return false; }
    var gears = uniq.find(function (v) { return v !== "无级变速"; });
    var ok = (isSingleDht && gears === "1") || (isCvt && /^(?:[6-9]|1[0-2])$/.test(gears));
    if (!ok) { return false; }
    note.resolution = {kind: "cvt-gears", previous: row[column], value: gears, priorStatus: note.status};
    note.status = isSingleDht && gears === "1" ? "单挡DHT挡位核对" : "CVT模拟挡位核对";
    delete note.presentation;
    row[column] = gears;
    return true;
  }

  function separateInstrumentReading(row,note,items) {
    function inches(v) {
      var m=/^(\d{1,2}(?:\.\d+)?)(?:英寸|吋|in)?$/.exec(cleanText(v));
      return m && Number(m[1])>0 ? canonicalDecimal(m[1]) : "";
    }
    var cluster=inches(row[INSTRUMENT_SIZE_COLUMN]);
    if (!cluster || note.official || note.alternatives) { return; }
    var values=new Set(), independent=new Set();
    for (var fact of note.facts) {
      var size=inches(fact.text);
      if (!size || !/^(汽车之家|易车|懂车帝)$/.test(fact.source)) { return; }
      values.add(size);
      if (size!==cluster) { independent.add(fact.source); }
    }
    if (values.size!==2 || !values.has(cluster) || independent.size<2) { return; }
    var duplicates=new Set();
    for (var input of items) {
      var sources=atomicSources(input["数据来源"]);
      if (sources.length!==1 || !independent.has(sources[0])) { continue; }
      var gauges=[INSTRUMENT_SIZE_COLUMN,"仪表屏幕尺寸(英寸)","液晶仪表尺寸"].filter(k=>input[k]);
      var sizes=splitDisplaySegments(input["中控屏幕尺寸"]).map(inches);
      if (gauges.length && gauges.every(k=>inches(input[k])===cluster) &&
          sizes.length===2 && new Set(sizes).size===2 && sizes.every(v=>values.has(v))) {
        duplicates.add(sources[0]);
      }
    }
    if (!duplicates.size || duplicates.size===independent.size ||
        note.facts.some(f=>inches(f.text)===cluster && !duplicates.has(f.source))) { return; }
    var center=Array.from(values).find(v=>v!==cluster);
    note.resolution={kind:"layers",previous:row[note.column],value:center,priorStatus:note.status};
    note.status="按中控和仪表分列";
    note.comparison=Array.from(duplicates).join("、")+"同时在仪表和中控列报告 "+cluster+" 英寸，中控另有两源一致读数。";
    note.presentation=[center+"英寸"];
    row[note.column]=center;
  }

  function reconcileScreenSizeNoise(row, column, note) {
    if (!/屏幕尺寸$/.test(column) || !flagged(note) || note.official || note.alternatives) { return false; }
    var vals = (note.facts || []).map(function (f) { return String(f.text || "").normalize("NFKC").trim(); }).filter(Boolean);
    if (vals.length < 2) { return false; }
    var inches = [], resCount = 0;
    for (var i = 0; i < vals.length; i += 1) {
      var v = vals[i];
      if (/^(?:\d+(?:\.\d+)?K\s*\(\s*\d{3,4}\s*[x×*]\s*\d{3,4}\s*\)|\d{3,4}\s*[x×*]\s*\d{3,4})$/i.test(v)) {
        resCount += 1;
        continue;
      }
      var im = /^(\d+(?:\.\d+)?)\s*(?:英寸|吋|in)?$/i.exec(v);
      if (im && Number(im[1]) >= 3 && Number(im[1]) <= 60) {
        inches.push({num: canonicalDecimal(im[1]), raw: v});
        continue;
      }
      return false;
    }
    if (!resCount || !inches.length) { return false; }
    var uniqNums = Array.from(new Set(inches.map(function (x) { return x.num; })));
    if (uniqNums.length !== 1) { return false; }
    var chosen = (inches.find(function (x) { return /英寸/.test(x.raw); }) || inches[0]).raw;
    note.resolution = {kind: "screen-size-noise", previous: row[column], value: chosen, priorStatus: note.status};
    note.status = "尺寸格式已核对";
    delete note.presentation;
    row[column] = chosen;
    return true;
  }

  function reconcileCatalogueTorque(row) {
    var field="最大扭矩(N·m)", notes=row[AUDIT].notes, note=notes.get(field);
    var proof=row[TRIM_PROOF], spec=proof?.trim.values;
    if (!flagged(note) || note.official || note.alternatives || !spec ||
        ["能源类型","最大功率(kW)","电机最大扭矩(N·m)"].some(k=>flagged(notes.get(k)))) { return; }
    var torque=officialScalar(field,spec[field]), power=officialScalar("最大功率(kW)",spec["最大功率(kW)"]);
    var values=new Set(note.facts.map(f=>officialScalar(field,String(f.text))));
    if (!torque || !power || values.size!==2 || !values.has(torque) || values.has("")) { return; }
    var motor=officialScalar(field,String(row["电机最大扭矩(N·m)"]));
    if (!motor) { return; }
    var energy=skuEnergy(row), basis;
    if (energy==="纯电动") {
      if (motor!==torque || power===torque || !values.has(power) ||
          String(row["电动机总功率(kW)"])!==power || flagged(notes.get("电动机总功率(kW)"))) { return; }
      basis="官网分别列出最大扭矩 "+torque+" N·m 和最大功率 "+power+" kW";
    } else if (energy==="插电式混合动力" || energy==="油电混合") {
      if (motor===torque || !values.has(motor) || String(row["电动机总扭矩(N·m)"])!==motor ||
          String(row["最大功率(kW)"])!==power || !/^\d{3,5}(?:[-~～]\d{3,5})?$/.test(row["最大扭矩转速(rpm)"]) ||
          ["电动机总扭矩(N·m)","最大扭矩转速(rpm)","发动机最大扭矩(N·m)"].some(k=>flagged(notes.get(k))) ||
          (row["发动机最大扭矩(N·m)"] && String(row["发动机最大扭矩(N·m)"])!==torque)) { return; }
      var axle=["前电动机最大扭矩(N·m)","后电动机最大扭矩(N·m)"];
      if (!axle.some(k=>spec[k]) || axle.some(k=>spec[k] && (flagged(notes.get(k)) ||
          String(row[k])!==spec[k] || spec[k]===torque))) { return; }
      basis="官网最大扭矩 "+torque+" N·m，电动机总扭矩 "+motor+" N·m 另列";
    } else { return; }
    note.resolution={kind:"powertrain",previous:row[field],value:torque,priorStatus:note.status};
    note.official={url:proof.url,digest:proof.digest,exact:proof.exact,trimVerified:true,value:torque,comparison:basis};
    if (energy==="纯电动") { compareNamedSources(field,note,torque); }
    note.comparison=note.official.comparison;
    note.status="官网动力参数分列";
    note.presentation=[torque];
    row[field]=torque;
  }

  // An unambiguous single traction motor has no second axle to share its output.
  // Check the identity and the total independently before resolving the axle.
  function reconcileSingleMotor(row) {
    if (skuEnergy(row)!=="纯电动" || !/^(?:单电机|1)$/.test(row["驱动电机数"])) { return; }
    var notes=row[AUDIT].notes;
    var axle=/^(前|后)置$/.exec(row["电机布局"]);
    if (!axle || ![axle[1]+"驱",axle[1]+"置"+axle[1]+"驱",axle[1]+"轮驱动"].includes(row["驱动方式"]) ||
        ["驱动电机数","电机布局","驱动方式","能源类型"].some(k=>flagged(notes.get(k)))) { return; }
    for (var unit of ["功率(kW)","扭矩(N·m)"]) {
      var other=(axle[1]==="前"?"后":"前")+"电动机最大"+unit;
      if (Number(row[other])>0 || flagged(notes.get(other)) || /[1-9]/.test(row[other] || "")) { return; }
    }
    for (var unit of ["功率(kW)","扭矩(N·m)"]) {
      var column=axle[1]+"电动机最大"+unit, total="电动机总"+unit;
      var note=notes.get(column), overall=notes.get(total);
      if (!flagged(note) || note.official || note.alternatives || flagged(overall) ||
          !note.facts?.length || !note.facts.every(f=>officialScalar(column,String(f.text)))) { continue; }
      var value=officialScalar(total,String(row[total]));
      if (!value || !note.facts.some(f=>officialScalar(column,String(f.text))===value)) { continue; }
      var trim=row[TRIM_PROOF], supplied=trim?.trim.values[total];
      if (supplied && officialScalar(total,supplied)!==value) { continue; }
      // Without a factory reading require two named, independent observations
      // of the total. A merged, unattributed number is insufficient.
      var corroboration=new Set((overall?.facts || []).filter(f=>
        /^(汽车之家|易车|懂车帝)$/.test(f.source) && officialScalar(total,String(f.text))===value).map(f=>f.source));
      if (!supplied && corroboration.size<2) { continue; }
      note.resolution={kind:"powertrain",previous:row[column],value,priorStatus:note.status};
      note.comparison="单电机"+axle[1]+"驱，与"+(supplied?"官网":"两源一致的")+total+"核对为 "+value;
      if (supplied) {
        note.official={value,url:trim.url,digest:trim.digest,exact:trim.exact,trimVerified:true,comparison:note.comparison};
        compareNamedSources(column,note,value);
        note.comparison=note.official.comparison;
      }
      note.status="单电机参数已核对";
      note.presentation=[value];
      row[column]=value;
    }
  }

  function reconcileDifferences(row) {
    var records=row[MANUFACTURER_REPORTS];
    // Motor count and engine position are complementary descriptions. Require
    // an unambiguous drive class and retain both descriptions for inspection.
    var drive=row[AUDIT].notes.get("驱动方式");
    if (flagged(drive) && !drive.official && !drive.alternatives && !drive.resolution) {
      var texts=new Set(drive.facts.map(f=>f.text));
      var motors=Array.from(texts).filter(v=>/^[双三四]电机四驱$/.test(v));
      if (texts.size===2 && texts.has("前置四驱") && motors.length===1 &&
          new Set(drive.facts.map(f=>f.source).filter(s=>FIELD_PROVIDERS.includes(s))).size>=2) {
        drive.status="四驱一致，描述角度不同";
        drive.comparison="厂商动力布置与电机数量分项保留，仅核对四驱这一筛选条件";
        drive.driveScope=true;
      }
    }
    // A single provider can also be corroborated or contradicted by the OEM.
    for (var key of [RADIUS,"风阻系数(Cd)"]) {
      var report=row[AUDIT].notes.get(key), refs=records?.get(key);
      if (!report?.facts?.length || flagged(report) || report.resolution || !refs?.length ||
          !refs.every(r=>r.reference?.trimVerified)) { continue; }
      var scalar=officialScalar(key,refs[0].value);
      if (!scalar || !refs.every(r=>officialScalar(key,r.value)===scalar)) { continue; }
      var readings=report.facts.map(f=>officialScalar(key,key===RADIUS ? f.text.replace(/\s*(m|米)$/i,"") : f.text));
      if (!readings.every(Boolean)) { continue; }
      var exactAll=readings.every(v=>v===scalar);
      var singlePrec=exactAll ? null : resolvePrecisionGroup(key,refs[0].value,report.facts.concat(refs.slice(1).map(r=>r.value)));
      if (exactAll || singlePrec) {
        report.official=Object.assign({},refs[0].reference,{exact:refs[0].exact,comparison:"与官网车款参数一致"});
        if (!exactAll && singlePrec.precisionDiff && singlePrec.finest!==String(row[key]).trim()) {
          var prevVal=String(row[key]);
          row[key]=singlePrec.finest;
          report.resolution={kind:"precision",previous:prevVal,value:singlePrec.finest};
        }
        report.status="车企核实";
      } else {
        report.status="冲突";
      }
    }
    row[AUDIT].notes.forEach(function(note,column) {
      if (!flagged(note)) { return; }
      var group=records?.get(column.replace(/数量\(个\)$/,"数量")) || [];
      if (note.sensorGrades && !note.official && !note.alternatives &&
          group.every(item=>item.value===note.sensorGrades[0])) {
        note.status="按配置分项";
        note.namedOptions=true;
        note.presentation=note.sensorGrades.map((v,i)=>(i ? "○ " : "● ")+v);
        return;
      }
      if (group.length && !note.official) {
        var {value,reference,exact}=group[0];
        if (group.every(item=>item.reference.value===reference.value)) {
          compareManufacturer(row,column,value,reference,exact);
        } else {
          note.alternatives=group.map(item=>item.reference);
          note.comparison="厂家资料存在不同读数，暂不取舍";
        }
      }
      if (note.alternatives) { return; }
      if (note.official) { applyOfficialReading(row,column,note); }
      if (flagged(note)) { reconcileDecimalPrecision(row,column,note); }
      if (flagged(note)) { reconcileKwPsRounding(row,column,note); }
      if (flagged(note)) { reconcileFastChargeHourRounding(row,column,note); }
      if (flagged(note)) { reconcileDisplacementUnits(row,column,note); }
      if (flagged(note)) { reconcileCvtGearCount(row,column,note); }
      if (flagged(note)) { reconcileResolution(row,column,note); }
      if (flagged(note)) { reconcileScreenSizeNoise(row,column,note); }
      if (flagged(note)) { reconcileEngineShorthand(row,column,note); }
      if (flagged(note)) { reconcileEngineModel(row,column,note); }
      if (flagged(note)) { reconcileCameraPixels(row,column,note); }
      if (flagged(note) && column === "备胎") {
        var spareFacts = (note.facts || []).map(function (f) { return String(f.text || "").trim(); });
        if (spareFacts.length >= 2 && spareFacts.every(function (v) { return /^(?:无备胎|仅?补胎工具)$/.test(v); }) &&
            spareFacts.some(function (v) { return /补胎工具/.test(v); })) {
          note.resolution = {kind: "spare-detail", previous: row[column], value: "补胎工具", priorStatus: note.status};
          note.status = "同类细分，保留具体描述";
          delete note.presentation;
          row[column] = "补胎工具";
        }
      }
      if (flagged(note)) { reconcileTerms(row,column,note); }
    });
    reconcileCatalogueTorque(row);
    reconcileSingleMotor(row);
    // Resync composite dimension cell once all three component axes are resolved.
    ["长x宽x高(mm)", "长*宽*高(mm)"].forEach(function (compCol) {
      var cnote = row[AUDIT].notes.get(compCol);
      if (!flagged(cnote)) { return; }
      var l = row["长(mm)"], w = row["宽(mm)"], ht = row["高(mm)"];
      if ([["长(mm)", l], ["宽(mm)", w], ["高(mm)", ht]].some(function (pair) {
        return flagged(row[AUDIT].notes.get(pair[0])) || !/^\d{3,4}$/.test(String(pair[1] || "").trim());
      })) { return; }
      var target = String(l).trim() + "*" + String(w).trim() + "*" + String(ht).trim();
      var hit = (cnote.facts || []).find(function (f) {
        return String(f.text || "").trim().replace(/[x×]/gi, "*") === target;
      });
      if (!hit) { return; }
      cnote.resolution = {kind: "dimensions-sync", previous: row[compCol], value: hit.text, priorStatus: cnote.status};
      cnote.status = "分项尺寸核对";
      delete cnote.presentation;
      row[compCol] = hit.text;
    });
    // Backfill truly missing turning radius / drag coefficient / front-seat flat folding from verified OEM trim sheets only.
    // Never overwrite explicit negative evidence (e.g. ×, 不支持, 未配备, 无, 否, false) or existing audited observations.
    OFFICIAL_BACKFILL_COLUMNS.forEach(function (col) {
      var rawVal = row[col];
      var existingNote = row[AUDIT].notes.get(col);
      if (existingNote && ((existingNote.facts && existingNote.facts.length) || flagged(existingNote))) { return; }
      if (rawVal != null && String(rawVal).trim() !== "") {
        var hasRealOrNegativeObs = splitDisplaySegments(rawVal).map(stripSourceSegmentPrefix).some(function (seg) {
          return !/^(?:[-－—]+|待查|未知|暂无(?:报价)?|未公布|未提供|N\/A|none|null|nan)$/i.test(seg);
        });
        if (hasRealOrNegativeObs) { return; }
      }
      var group = records?.get(col) || [];
      if (!group.length || !group.every(function (item) {
        return item.reference && item.reference.trimVerified === true && item.reference.value === group[0].reference.value;
      })) { return; }
      var scalar = col === "前排座椅放平"
        ? (/^[●○]$/.test(group[0].value) ? group[0].value : "")
        : officialScalar(col, group[0].value);
      if (!scalar) { return; }
      var ref = group[0].reference;
      row[col] = scalar;
      row[AUDIT].notes.set(col, {
        column: col,
        facts: [],
        status: "采用官网值",
        official: Object.assign({}, ref, {exact: group[0].exact, comparison: "官网参数补充"}),
        resolution: {kind: "official-backfill", previous: "", value: scalar}
      });
    });
    var series=row[TRIM_PROOF]?.seriesFacts || [];
    for (var col of ["风阻系数(Cd)","最小转弯半径(m)"]) {
      var refs=series.filter(f=>f.field===col), first=refs[0];
      if (!first || !refs.every(f=>f.value===first.value && f.qualifier===first.qualifier)) { continue; }
      var prior=row[AUDIT].notes.get(col);
      if (prior?.facts?.length || prior?.official || flagged(prior) ||
          (row[col]!=null && !/^(?:[-－—]+|待查|未知|暂无|未公布|未提供|N\/A)?$/i.test(String(row[col]).trim()))) { continue; }
      var display=first.qualifier+first.value;
      var simple=col==="风阻系数(Cd)" && (!first.qualifier || first.qualifier==="约");
      row[AUDIT].notes.set(col,{column:col, facts:[],status:simple?"车企核实":"官网车系参考",
        presentation:[simple ? first.value : display+"（车系参考）"],resolution:{kind:"series-reference",value:display},
        official:{url:first.url,digest:first.sha256,value:display,date:first.date,exact:false,
          comparison:"车企公布的车系参考值为"+display+"，未逐款列明，不参与数值筛选"}});
    }
    delete row[MANUFACTURER_REPORTS];
  }
  function compareManufacturer(row, column, value, reference, exact) {
    var note = row[AUDIT].notes.get(column);
    if (!flagged(note) || note.official || !note.facts.length) { return; }
    function comparable(raw) {
      var v=String(raw).trim();
      if (column==="车载智能芯片" && cockpitPart(v)) { return cockpitPart(v); }
      if (column===ENERGY_USE) {
        var usage=consumptionReading(column,column,v);
        if (usage) { return usage.amount; }
      }
      if (/数量(?:\(个\))?$/.test(column)) { v=v.replace(/(?:个|颗|只|喇叭)$/,""); }
      if (/^最大功率/.test(column)) { v=v.replace(/[（(][\d.]+\s*Ps[）)]$/i,""); }
      return factKey(column,v);
    }
    var expected = comparable(value);
    var hits = note.facts.filter(f=>comparable(f.text)===expected || Boolean(factPrecisionPairMatch(column,value,f)));
    var named = Array.from(new Set(hits.map(f=>f.source).filter(s=>s!=="来源未细分")));
    var comparison = named.length ? "与"+named.join("、")+"的一项一致" :
      hits.length ? "与已归档的一项一致" : "与已记录的数值不同";
    if (!exact) { comparison+=reference.trimVerified ? "，按唯一匹配的车款及尺寸核对（未标年款）" : "，年款或适用范围待核"; }
    note.official=Object.assign({},reference,{exact:exact,comparison:comparison});
    if (exact && hits.length) { note.corroborated=hits; }
  }

  var VERIFIED_ROADS=Symbol("verifiedRoads");

  // Called only after the trusted catalogue, unique version and MSRP checks.
  // An undated trim also needs two independent corroborating measurements.
  function equipmentTrimMatches(row, trim, exactYear) {
    var energy=skuEnergy(row), label=cleanText(trim.name).replace(/^20\d\d款/,"");
    if ((trim.energy && trim.energy!==energy) ||
        (/^纯电/.test(label) && energy!=="纯电动") ||
        (/^增程/.test(label) && energy!=="增程式") ||
        (/^混动/.test(label) && !["插电式混合动力","油电混合"].includes(energy))) { return false; }
    var anchors=0;
    for (var key of ["长(mm)","宽(mm)","轴距(mm)","最高车速(km/h)","整备质量(kg)"]) {
      if (!trim.values[key] || !Number(row[key])) { continue; }
      if (Number(trim.values[key])!==Number(row[key])) { return false; }
      anchors++;
    }
    return anchors >= (exactYear ? 1 : 2);
  }

  function catalogueDocument(doc) {
    var id=/^(kia|chery|mazda|changan|byd|galaxy|zeekr|im|hongqi|jetour|exeed|arcfox|avatr):([A-Za-z0-9_-]{1,35})$/.exec(doc.id);
    if (!id || doc.year || !doc.series || doc.series.length>40 || !doc.title ||
        !doc.trims.every(t=>t && typeof t.name==="string" && t.name.length<=96 && t.values &&
          typeof t.values==="object" && (!t.year || /^20\d{2}$/.test(t.year)))) { return false; }
    if (id[1]==="avatr") {
      return /^\d{2}$/.test(id[2]) && doc.series==="阿维塔"+id[2] &&
        doc.url==="https://www.avatr.com/configuration?car="+id[2] &&
        doc.title.startsWith(doc.series+"配置表CN");
    }
    if (id[1]==="mazda") {
      var model=/^MAZDA ([A-Z]{2}-\d{1,3}|3 昂克赛拉)$/.exec(doc.title);
      if (!model || id[2]!==model[1].split(" ")[0].toLowerCase()) { return false; }
      var series="马自达"+model[1]+(model[1]==="CX-50" ? "行也" : "");
      return doc.series===series && doc.url==="https://www.changan-mazda.com.cn/compare/?name="+
        encodeURIComponent(doc.title).replace(/%20/g,"+") &&
        doc.trims.every(t=>!t.year && ["增程","纯电","燃油"].includes(t.fuel) &&
          (t.fuel==="燃油" ? /^\d\.\dL/.test(t.name) : t.name.startsWith(t.fuel)));
    }
    if (id[1]==="changan") {
      var identity=new Map([
        ["cs85",["长安CS85 COUPE","CS85COUPE"]], ["cs55plusblue",["长安CS55PLUS","CS55PLUS蓝鲸版"]],
        ["cs55plus_2021",["长安CS55PLUS","第二代CS55PLUS"]], ["raeton_ccblue",["锐程CC","新锐程CC蓝鲸版"]]
      ]).get(id[2]);
      return !!identity && doc.series===identity[0] && doc.title===identity[1] &&
        doc.url==="https://www.changan.com.cn/cars/"+id[2]+"/"+(id[2]==="raeton_ccblue" ? "" : "index.html") &&
        doc.trims.every(t=>!t.year);
    }
    if (id[1]==="im") {
      return /^[a-z0-9]{2,12}$/.test(id[2]) && doc.series.startsWith("智己") &&
        doc.url==="https://www.immotors.com/website/vehicle_config/"+id[2];
    }
    if (id[1]==="galaxy") {
      return /^[A-Za-z0-9_-]{2,20}$/.test(id[2]) && /^(?:银河|吉利)/.test(doc.series) &&
        doc.url==="https://www.galaxy-geely.com/"+id[2];
    }
    if (id[1]==="byd") {
      return /^[1-9]\d{0,9}$/.test(id[2]) &&
        doc.url==="https://www.byd.com/cn/parameter-comparison?goodsId="+id[2];
    }
    if (id[1]==="zeekr") {
      return doc.series.startsWith("极氪") &&
        /^https:\/\/www\.zeekrlife\.com\/config\?modelYearCode=[A-Za-z0-9_-]{2,32}&modelInfoId=[1-9]\d{0,6}$/.test(doc.url);
    }
    if (id[1]==="hongqi") {
      return /^[a-z0-9-]{2,20}$/.test(id[2]) && doc.series.startsWith("红旗") &&
        /^https:\/\/hongqi\.faw\.cn\/ParameterConfig\/[A-Za-z0-9%_.-]{2,60}$/.test(doc.url);
    }
    if (id[1]==="jetour") {
      return /^[A-Za-z0-9_-]{2,35}$/.test(id[2]) && doc.series.startsWith("捷途") &&
        doc.url==="https://www.jetour.com.cn/vehicles/"+id[2]+"/";
    }
    if (id[1]==="exeed") {
      return /^[a-z0-9_-]{2,30}$/.test(id[2]) && doc.series.startsWith("星途") &&
        /^https:\/\/www\.exeedcars\.com\/(?:xt|xjy)\/[A-Za-z0-9_-]{2,30}\/config\/$/.test(doc.url);
    }
    if (id[1]==="arcfox") {
      return /^[a-z0-9_]{2,20}$/.test(id[2]) && /^(?:极狐|问道)/.test(doc.series) &&
        /^https:\/\/www\.arcfox\.com\.cn\/(?:deployment|configura)-[A-Za-z0-9_-]{2,30}\.html$/.test(doc.url);
    }
    if (!/^[a-z0-9-]{2,35}$/.test(id[2])) { return false; }
    if (id[1]==="kia") {
      var prefix="https://www.kia.cn/vehicles/"+id[2]+"/specs/";
      return doc.trims.every(t=>/^[1-9]\d{0,8}$/.test(t.modelId) && (!t.year || doc.title.startsWith(t.year+"款"))) &&
        doc.url===prefix+doc.trims[0].modelId+"/" && doc.title.includes(doc.series.replace(/^起亚/,""));
    }
    var product=/(瑞虎|艾瑞泽)(\d+)([a-z]*)/i.exec(cleanText(doc.title));
    if (!product || cleanText(doc.series)!==product[0]) { return false; }
    var stem=(product[1]==="瑞虎" ? "tiggo" : "arrizo")+product[2]+product[3];
    return id[2].startsWith(stem) && doc.url==="https://www.chery.cn/m/vehicles/"+id[2]+"/carconfig/" &&
      doc.trims.every(t=>!t.year || t.name.startsWith(t.year+"款") || doc.title.startsWith(t.year+"款"));
  }

  function bydPowertrainTrim(row,doc,trim,name,expected) {
    // Some plug-in brochures put engine type and driven axle on separate
    // lines and state only range and grade in the column heading.
    var parts=/^(\d\.\d[tl])(\d{2,4})(前驱|后驱|四驱)(.+)$/.exec(name);
    if (!parts || !/dm-?i$/i.test(doc.series) || parts[2]+parts[4]!==expected ||
        energyClassOf(row["能源类型"])!=="phev" || trim.electricKm!==parts[2] ||
        driveClassOf(row["驱动方式"])!==driveClassOf(parts[3]) ||
        !String(row["纯电续航(km)"]).split(/\s*[·|/]\s*/).includes("CLTC:"+parts[2]) ||
        priceSegment(trim.price)!==priceSegment(row["官方指导价"])) return false;
    for (var key of ["长(mm)","宽(mm)","高(mm)","轴距(mm)","整备质量(kg)"]) {
      if (!(Number(row[key])>0) || Number(row[key])!==Number(trim.values[key])) return false;
    }
    if (["驱动方式","能源类型","纯电续航(km)"].some(k=>flagged(row[AUDIT].notes.get(k)))) return false;
    var index=doc.trims.indexOf(trim);
    if (index<0) return false;
    for (var feed of state.trimFeeds || []) {
      var sheet=feed?.sheets?.[doc.id];
      if (!sheet || !CarsCore.validSheet(sheet,doc.sha256,doc.trims.map(t=>[t.name,t.price||"",t.year||""]))) continue;
      var pairs=CarsCore.sheetColumn(sheet[2],index);
      var motors=pairs.filter(([label])=>/^发动机型[号式]$/.test(label));
      var axles=pairs.filter(([label])=>/^驱动(?:形式|方式)$/.test(label));
      if (motors.length!==1 || axles.length!==1 || axles[0][1]!==parts[3]) return false;
      var codes=cleanText(motors[0][1]).match(/\d\.\d[tl]/g);
      return codes?.length===1 && codes[0]===parts[1];
    }
    return false;
  }

  function catalogueMatches(row, doc, trim) {
    var make=doc.id.split(":")[0], kia=make==="kia";
    var brands={kia:["起亚"],chery:["奇瑞"],mazda:["马自达"],changan:["长安","长安汽车"],
      byd:["比亚迪"],galaxy:["吉利银河","吉利汽车"],zeekr:["极氪"],im:["智己汽车","智己"],
      hongqi:["红旗","红旗金葵花"],jetour:["捷途","捷途山海"],exeed:["星途"],
      arcfox:["ARCFOX极狐","极狐","极狐汽车","问道"],avatr:["阿维塔","阿维塔科技"]};
    var exactYear=Boolean(trim.year && trim.year===modelYear(row));
    if (!brands[make]?.includes(row["品牌"]) ||
        (trim.year && !exactYear)) { return false; }
    var anchorCount=0;
    for (var col of ["长(mm)","宽(mm)","轴距(mm)","座位数(个)"]) {
      if (!trim.values[col]) { continue; }
      var expectedNum=Number(trim.values[col]);
      var v=Number(row[col]);
      if (!v) {
        var note=row[AUDIT]?.notes?.get(col);
        if (row[col] && flagged(note) && !(note.facts || []).some(f=>Number(f.text)===expectedNum)) { return false; }
        continue;
      }
      if (v!==expectedNum) {
        var dnote=row[AUDIT]?.notes?.get(col);
        if (flagged(dnote) && (dnote.facts || []).some(f=>Number(f.text)===expectedNum)) { continue; }
        return false;
      }
      if (col!=="座位数(个)") { anchorCount++; }
    }
    if (anchorCount<(exactYear ? 1 : 2) || flagged(row[AUDIT].notes.get("官方指导价"))) { return false; }
    var name=cleanText(row["车型名称"]).normalize("NFKC");
    var series=cleanText(doc.series);
    if (name.startsWith(series)) { name=name.slice(series.length); }
    else if (make==="byd" || make==="galaxy" || make==="zeekr" || make==="im" || make==="hongqi" || make==="jetour" || make==="exeed" || make==="arcfox") {
      var baseSeries=series.replace(/(?:dm-i|dmi|dm|ev|phev|c-dm)$/i,"");
      if (baseSeries && name.startsWith(baseSeries)) { name=name.slice(baseSeries.length); }
      else if (make==="jetour" && series.startsWith("捷途") && name.startsWith(series.slice(2))) { name=name.slice(series.slice(2).length); }
      else if (make==="arcfox" && series.startsWith("极狐") && name.startsWith(series.slice(2))) { name=name.slice(series.slice(2).length); }
    }
    name=name.replace(/^(?:20)?\d\d款/,"");
    var expected=cleanText(trim.name).normalize("NFKC").replace(/^20\d\d款/,"");
    if (make==="avatr") {
      var fuel=skuEnergy(row), range=trim.values["CLTC纯电续航(km)"];
      var prefix=fuel==="纯电动" ? "纯电版" : fuel==="增程式" ? "增程版" : "";
      var drive=/四驱$/.test(trim.drive) ? "四驱" : /后驱$/.test(trim.drive) ? "后驱" : "";
      if (!prefix || !drive || trim.energy!==fuel || !expected.endsWith(prefix) ||
          !String(row["驱动方式"]).includes(drive) || !/^\d{3,4}$/.test(range) ||
          !String(row["纯电续航(km)"]).split(/\s*[·|/]\s*/).includes("CLTC:"+range) ||
          ["驱动方式","能源类型","纯电续航(km)"].some(k=>flagged(row[AUDIT].notes.get(k)))) { return false; }
      return name===expected || name===prefix+range+"km"+drive+expected.slice(0,-prefix.length);
    }
    if (make==="mazda") {
      if (trim.fuel==="燃油") {
        if (!/^(?:汽油|燃油)$/.test(skuEnergy(row))) { return false; }
        expected=expected.replace(/(?:6)?at/,"自动").replace("mt","手动").replace("2wd","两驱").replace("awd","四驱");
      } else {
        if (skuEnergy(row)!==(trim.fuel==="纯电" ? "纯电动" : "增程式")) { return false; }
        name=name.replace(/^(纯电|增程)版/,"$1").replace(/(\d{3})km/,"$1");
        if (!expected.endsWith("版") && !name.endsWith("运动版")) { name=name.replace(/版$/,""); }
      }
      return name===expected;
    }
    if (make==="changan") {
      // Never match another generation on the basis of an identical trim and price alone.
      if (!/^(?:汽油|燃油)$/.test(skuEnergy(row))) { return false; }
      if (doc.title.startsWith("第二代") && !name.startsWith("第二代")) { return false; }
      if (doc.title.includes("蓝鲸版") && !name.includes("蓝鲸版")) { return false; }
      return name.replace(/^第二代/,"").replace("蓝鲸版","")===expected;
    }
    if (make==="byd" || make==="galaxy" || make==="zeekr" || make==="im") {
      var rowEnergy=skuEnergy(row);
      if (/ev$/i.test(series) && rowEnergy && rowEnergy!=="纯电动") { return false; }
      if (/(?:dm-i|dmi|phev)$/i.test(series) && rowEnergy && !/插电|混动|混合/.test(rowEnergy)) { return false; }
      var n1=name.replace(/(?:dm-i|dmi|ev|phev)/g,"").replace(/(\d{3,4})km/g,"$1").replace(/版$/,"");
      var e1=expected.replace(/(?:dm-i|dmi|ev|phev)/g,"").replace(/(\d{3,4})km/g,"$1").replace(/版$/,"");
      if (make==="byd" && n1!==e1 && bydPowertrainTrim(row,doc,trim,n1,e1)) return true;
      if (make==="zeekr") {
        n1=n1.replace(/(\d{2,3})kwh/g,"$1度");
        e1=e1.replace(/(\d{2,3})kwh/g,"$1度");
        var n2=n1.replace(/\d{2,3}度/g,"").replace(/\d{3,4}(?=(?:后驱|四驱|max|pro|ultra))/g,"");
        var e2=e1.replace(/\d{2,3}度/g,"").replace(/\d{3,4}(?=(?:后驱|四驱|max|pro|ultra))/g,"");
        if (n2 && n2===e2) { return true; }
      }
      if (make==="im") {
        var imCode = series.replace(/^智己/i,"");
        if (/^im:ls?\d+m\d+$/.test(doc.id) && trim.values["CLTC纯电续航(km)"]) {
          var range=trim.values["CLTC纯电续航(km)"];
          var battery=trim.values["电池能量(kWh)"];
          var drive=/四驱/.test(trim.drive) ? "四驱" : /后驱|后轮驱动/.test(trim.drive) ? "后驱" : "";
          if (rowEnergy!=="纯电动" || !/^\d{3,4}$/.test(range) || !drive ||
              !String(row["驱动方式"]).includes(drive) || flagged(row[AUDIT].notes.get("驱动方式")) ||
              flagged(row[AUDIT].notes.get("纯电续航(km)")) || flagged(row[AUDIT].notes.get("电池能量(kWh)")) ||
              (battery && row["电池能量(kWh)"] && Number(battery)!==Number(row["电池能量(kWh)"]))) { return false; }
          if (row["纯电续航(km)"]!=="CLTC:"+range) { return false; }
          if (e1.startsWith(imCode)) { e1=e1.slice(imCode.length); }
          if (battery && Number(battery)===Number(row["电池能量(kWh)"]) && e1.endsWith("("+battery+"kwh)")) {
            e1=e1.slice(0,-(battery.length+5)).replace(/版$/,"");
          }
          if (n1.startsWith(range)) { n1=n1.slice(range.length); }
          if (n1.startsWith(drive)) { n1=n1.slice(drive.length); }
          return !!n1 && n1===e1;
        }
        if (imCode && e1.startsWith(imCode)) { e1 = e1.slice(imCode.length); }
        n1=n1.replace(/\d{3,4}(?=(?:后驱|四驱|max|pro|ultra))/g,"");
        var nIm = n1.replace(/^(?:后驱|四驱)/,""), eIm = e1.replace(/^(?:后驱|四驱)/,"");
        if (nIm && nIm===eIm) { return true; }
      }
      return !!n1 && (n1===e1 || name===expected);
    }
    if (make==="hongqi") {
      var hqEnergy=skuEnergy(row);
      if (/phev/.test(expected) && hqEnergy && !/插电|混动|混合/.test(hqEnergy)) { return false; }
      if (/纯电/.test(expected) && hqEnergy && hqEnergy !== "纯电动") { return false; }
      var hqDrive=String(trim.drive||""), rowDrive=String(row["驱动方式"]||"");
      if (hqDrive) {
        if (/四驱/.test(hqDrive) && (/(?:两驱|前驱|后驱)/.test(name) || (rowDrive && !/四驱/.test(rowDrive)))) { return false; }
        if (/前驱/.test(hqDrive) && (/后驱|四驱/.test(name) || (rowDrive && /后驱|四驱/.test(rowDrive)))) { return false; }
        if (/后驱/.test(hqDrive) && (/前驱|四驱/.test(name) || (rowDrive && /前驱|四驱/.test(rowDrive)))) { return false; }
      }
      var hqCode=series.replace(/^红旗(?:金葵花)?/,"");
      var eHq=expected.replace(/^全新一代/,"").replace(/^新?红旗(?:金葵花)?/,"");
      if (hqCode && eHq.startsWith(hqCode)) { eHq=eHq.slice(hqCode.length); }
      eHq=eHq.replace(/^phev/,"").replace(/20\d\d款/g,"");
      var nHq=name.replace(/^(?:改款|全新一代)/,"");
      // Verify displacement & powertrain tokens rather than stripping conflicting ones.
      var nHqDisp=/^(1\.5t|1\.8t|2\.0t|3\.0t)(dct|双离合|自动|hev|phev)?/.exec(nHq);
      var eHqDisp=/^(1\.5t|1\.8t|2\.0t|3\.0t)(dct|双离合|自动|hev|phev)?/.exec(eHq);
      if (nHqDisp && eHqDisp) {
        if (nHqDisp[1] !== eHqDisp[1]) { return false; }
        if (nHqDisp[2] && eHqDisp[2] && nHqDisp[2] !== eHqDisp[2]) { return false; }
        nHq=nHq.slice(nHqDisp[0].length);
        eHq=eHq.slice(eHqDisp[0].length);
      } else if (nHqDisp && !eHqDisp) {
        var hqTrimDisp=trim.values && trim.values["排量(L)"] ? Number(trim.values["排量(L)"]) : NaN;
        if (!Number.isNaN(hqTrimDisp) && Math.abs(hqTrimDisp - Number(nHqDisp[1].slice(0,-1))) > 0.05) { return false; }
        var hqPowDisp=/(\d\.\d[tl])/.exec(cleanText(trim.power||""));
        if (hqPowDisp && hqPowDisp[1] !== nHqDisp[1]) { return false; }
        nHq=nHq.slice(nHqDisp[0].length);
      }
      if (/前驱/.test(hqDrive) && !/四驱/.test(hqDrive)) {
        nHq=nHq.replace(/(?:两驱|前驱)/g,"");
        eHq=eHq.replace(/(?:两驱|前驱)/g,"");
      } else if (/后驱/.test(hqDrive) && !/四驱/.test(hqDrive)) {
        nHq=nHq.replace(/(?:两驱|后驱)/g,"");
        eHq=eHq.replace(/(?:两驱|后驱)/g,"");
      }
      nHq=nHq.replace(/(\d{3})km/g,"$1").replace(/版$/,"");
      eHq=eHq.replace(/(\d{3})km/g,"$1").replace(/版$/,"");
      return !!nHq && (nHq===eHq || name===expected);
    }
    if (make==="jetour") {
      var jtPower=cleanText(trim.power), jtDisp=/(\d\.\d[tl])/.exec(jtPower);
      var nJt=name, eJt=expected;
      if (jtDisp) {
        var nJtDisp=/(\d\.\d[tl])d?(?:ci|gdi)?/.exec(nJt);
        var eJtDisp=/(\d\.\d[tl])d?(?:ci|gdi)?/.exec(eJt);
        if (nJtDisp) {
          if (nJtDisp[1] !== jtDisp[1]) { return false; }
          nJt=nJt.replace(nJtDisp[0],"");
        }
        if (eJtDisp) {
          if (eJtDisp[1] !== jtDisp[1]) { return false; }
          eJt=eJt.replace(eJtDisp[0],"");
        }
        var jtGear=/(\d+)?(dct|at|mt|cvt|dht)|双离合|自动|手动/.exec(jtPower);
        var nJtGear=/(\d+)?(dct|at|mt|cvt|dht)|双离合|自动|手动/.exec(nJt);
        var eJtGear=/(\d+)?(dct|at|mt|cvt|dht)|双离合|自动|手动/.exec(eJt);
        var normJtGear=function (m) {
          if (!m) { return null; }
          var raw=m[0];
          if (raw==="双离合") { return {kind:"dct", num:""}; }
          if (raw==="自动") { return {kind:"at", num:""}; }
          if (raw==="手动") { return {kind:"mt", num:""}; }
          return {kind:m[2], num:m[1]||""};
        };
        var gPow=normJtGear(jtGear), gN=normJtGear(nJtGear), gE=normJtGear(eJtGear);
        if (gPow && gN) {
          if (gPow.kind !== gN.kind || (gPow.num && gN.num && gPow.num !== gN.num)) { return false; }
          nJt=nJt.replace(nJtGear[0],"");
        }
        if (gPow && gE) {
          if (gPow.kind !== gE.kind || (gPow.num && gE.num && gPow.num !== gE.num)) { return false; }
          eJt=eJt.replace(eJtGear[0],"");
        }
      }
      nJt=nJt.replace(/(\d{2,3})km/g,"$1").replace(/(?:[5五])座$/,"5座").replace(/(?:[7七])座$/,"7座").replace(/[版型]$/,"");
      eJt=eJt.replace(/(\d{2,3})km/g,"$1").replace(/(?:[5五])座$/,"5座").replace(/(?:[7七])座$/,"7座").replace(/[版型]$/,"");
      if (!/[57]座$/.test(eJt) && /5座$/.test(nJt)) { nJt=nJt.replace(/5座$/,"").replace(/[版型]$/,""); }
      return !!nJt && (nJt===eJt || name===expected);
    }
    if (make==="exeed") {
      var exEnergy = skuEnergy(row);
      var exTrimEnergy = String(trim.energy || (trim.values && trim.values["能源类型"]) || "");
      var exDocText = cleanText(doc.series || "") + " " + cleanText(doc.title || "") + " " + expected + " " + exTrimEnergy;
      var trimEv = /纯电|(?:^|[^a-z])ev(?:$|[^a-z])/i.test(expected + " " + exTrimEnergy);
      var trimReev = /增程|reev/i.test(exDocText);
      var trimPhev = /c-?dm|phev|插电|混动/i.test(exDocText);
      var trimHasIce = Boolean(trim.values && (trim.values["排量(L)"] || trim.values["油箱容积(L)"] || trim.values["发动机最大功率(kW)"]));
      var rowEv = /纯电/.test(name) || exEnergy === "纯电动";
      var rowReev = /增程/.test(name) || /增程/.test(exEnergy);
      var rowPhev = /插电|混动|混合/.test(exEnergy);
      if (trimEv && exEnergy && exEnergy !== "纯电动") { return false; }
      if (trimReev && exEnergy && !/增程/.test(exEnergy)) { return false; }
      if (trimPhev && exEnergy && !/插电|混动|混合/.test(exEnergy)) { return false; }
      if (trimEv && (rowReev || rowPhev)) { return false; }
      if (trimReev && rowEv) { return false; }
      if (trimHasIce && rowEv) { return false; }
      // Require explicit OEM energy confirmation before matching EV or REEV rows so unlabeled trims cannot cross-match.
      if (rowReev && !trimReev) { return false; }
      if (rowEv && !trimEv) { return false; }
      if (exTrimEnergy && exEnergy && !exEnergy.includes(exTrimEnergy) && !exTrimEnergy.includes(exEnergy)) { return false; }
      var nEx=name.replace(/(\d{3})km/g,"$1").replace(/超长续航|长续航/g,"").replace(/(纯电|增程)版/g,"$1")
        .replace(/六座/g,"6座").replace(/七座/g,"7座").replace(/五座/g,"5座").replace(/-/g,"").replace(/版$/,"");
      var eEx=expected.replace(/(\d{3})km/g,"$1").replace(/超长续航|长续航/g,"").replace(/(纯电|增程)版/g,"$1")
        .replace(/六座/g,"6座").replace(/七座/g,"7座").replace(/五座/g,"5座").replace(/-/g,"").replace(/版$/,"");
      if (nEx===eEx || name===expected) { return true; }
      if ((nEx.includes("纯电") !== eEx.includes("纯电")) || (nEx.includes("增程") !== eEx.includes("增程"))) { return false; }
      var nEx2=nEx.replace(/^(?:增程|纯电)?\d{3}(?:后驱|两驱|四驱)?/,"").replace(/^(?:[234]00t|2\.0t|1\.6t)(?:双离合|自动)?/,"");
      var eEx2=eEx.replace(/^(?:增程|纯电)?(?:后驱|两驱|四驱)?/,"").replace(/^(?:[234]00t|2\.0t|1\.6t)(?:双离合|自动)?/,"");
      return Boolean(nEx2 && nEx2.length>=2 && nEx2===eEx2 &&
        (nEx.includes("四驱")===eEx.includes("四驱")) &&
        (nEx.includes("6座")===eEx.includes("6座")) &&
        (nEx.includes("7座")===eEx.includes("7座")));
    }
    if (make==="arcfox") {
      var afEnergy = skuEnergy(row);
      var afTrimEnergy = String(trim.energy || (trim.values && trim.values["能源类型"]) || "");
      var afDocText = cleanText(doc.series || "") + " " + cleanText(doc.title || "") + " " + expected + " " + afTrimEnergy;
      var afTrimEv = /纯电/.test(expected + " " + afTrimEnergy);
      var afTrimReev = /增程|reev/i.test(afDocText);
      var afTrimHasIce = Boolean(trim.values && (trim.values["排量(L)"] || trim.values["油箱容积(L)"] || trim.values["发动机最大功率(kW)"]));
      var afRowEv = /纯电/.test(name) || afEnergy === "纯电动";
      var afRowReev = /增程/.test(name) || /增程/.test(afEnergy);
      var afRowNonEv = Boolean(afEnergy && afEnergy !== "纯电动");
      if (afTrimEv && afEnergy && afEnergy !== "纯电动") { return false; }
      if (afTrimReev && afEnergy && !/增程/.test(afEnergy)) { return false; }
      if (afTrimEv && afRowReev) { return false; }
      if ((afTrimReev || afTrimHasIce) && afRowEv) { return false; }
      // Never match an unlabeled ARCFOX trim to a REEV or non-EV row (even if row title omits "增程").
      if ((afRowReev || afRowNonEv) && !afTrimReev && !afTrimHasIce && !afTrimEnergy) { return false; }
      if (afTrimEnergy && afEnergy && !afEnergy.includes(afTrimEnergy) && !afTrimEnergy.includes(afEnergy)) { return false; }
      var nAf=name.replace(/^(?:改款|全新)/,"").replace(/(纯电|增程)版/g,"$1")
        .replace(/(\d{3,4})km/g,"$1").replace(/[（(]整车购买[）)]/g,"").replace(/版$/,"");
      var eAf=expected.replace(/^(?:改款|全新)/,"").replace(/(纯电|增程)版/g,"$1")
        .replace(/(\d{3,4})km/g,"$1").replace(/[（(]整车购买[）)]/g,"").replace(/版$/,"");
      if (afTrimEnergy && afEnergy && (afEnergy.includes(afTrimEnergy) || afTrimEnergy.includes(afEnergy))) {
        nAf=nAf.replace(/^(?:纯电|增程)/,"");
        eAf=eAf.replace(/^(?:纯电|增程)/,"");
      }
      return !!nAf && (nAf===eAf || name===expected);
    }
    if (kia) {
      var drive=String(trim.drive||"");
      if (/前驱|前轮驱动/.test(drive)) { name=name.replace(/前驱|两驱/,""); }
      if (/后驱|后轮驱动/.test(drive)) { name=name.replace(/后驱|两驱/,""); }
      if (/四驱/.test(drive) && expected.includes("awd")) {
        name=name.replace("四驱",""); expected=expected.replace("awd","");
      }
      name=name.replace(/^(\d{3})km/,"$1");
      if (/^(?:IVT|CVT)$/i.test(trim.gear||"")) { name=name.replace(/cvt/,""); }
      if (/^\d+AT$/i.test(trim.gear||"")) { name=name.replace(/(?:\d+)?at/,""); }
    } else {
      var power=cleanText(trim.power), displacement=/(?:\d\.\d[tl]|\d{3}tgdi)/.exec(power);
      if (displacement && name.includes(displacement[0])) {
        name=name.replace(displacement[0],"").replace("鲲鹏","");
        if (/dct|自动|at/.test(power)) { name=name.replace(/自动|双离合|dct/,""); }
        if (power.includes("at")) { name=name.replace("at",""); }
      }
      var generation=cleanText(doc.title).replace(/配置表?$/,"").replace("·","");
      if (generation!==series && name.startsWith(generation.replace(series,""))) {
        name=name.slice(generation.replace(series,"").length);
      }
    }
    return !!name && name===expected;
  }

  // Both official catalogues publish the same Wenjie trims. Use a strict
  // superset only; never splice two variants or choose a disputed reading.
  function pairedCatalogue(fits) {
    if (fits.length!==2) { return null; }
    var a=fits.find(f=>f.doc.id.startsWith("aito:wenjie:"));
    var b=fits.find(f=>f.doc.id.startsWith("hima:wenjie:"));
    if (!a || !b || a.doc.id.split(":")[2]!==b.doc.id.split(":")[2] ||
        a.doc.series!==b.doc.series) { return null; }
    function contains(full,subset) {
      if (!subset || typeof subset!=="object") { return full===subset; }
      return full && typeof full==="object" && Object.keys(subset).every(k=>
        Object.prototype.hasOwnProperty.call(full,k) && contains(full[k],subset[k]));
    }
    return contains(a.trim,b.trim) ? a : contains(b.trim,a.trim) ? b : null;
  }

  function applyTrimTables(rows, documents) {
    var refs = new Map(), bySeriesPrice = new Map(), candidates = new Map(), count=0;
    if (!documents || !documents.length) { return 0; }
    documents.forEach(function (doc) {
      doc.trims.forEach(function (trim) {
        if (!trim || typeof trim.name !== "string" || !trim.values || !/^\d+(\.\d+)?$/.test(trim.price)) { return; }
        if (/^(hima|aito|chery|kia|mazda|changan|byd|galaxy|zeekr|im|hongqi|jetour|exeed|arcfox|avatr):/.test(doc.id)) {
          var group=doc.series+"|"+priceSegment(trim.price);
          if (!bySeriesPrice.has(group)) { bySeriesPrice.set(group,[]); }
          bySeriesPrice.get(group).push({doc,trim});
          return;
        }
        var key = makerTrimKey(doc.series,trim.name,trim.price);
        if (!key) { return; }
        if (!refs.has(key)) { refs.set(key, []); }
        refs.get(key).push({doc,trim});
      });
    });
    rows.forEach(function (row) {
      var price=priceSegment(row["官方指导价"]);
      var rowSeries=String(row["车系"] || "");
      var baseSeries=rowSeries.replace(/\s*(?:DM-i|DMI|DM|EV|PHEV)$/i,"").trim();
      // An EV and a plug-in trim can have the same MSRP. Inspect all
      // applicable tables before resolving the propulsion-specific variant.
      var families=new Set([rowSeries,baseSeries,baseSeries+"EV",baseSeries+"DM-i"]);
      if (rowSeries.startsWith("山海")) families.add("捷途"+rowSeries);
      var hima=price ? Array.from(families).flatMap(s=>bySeriesPrice.get(s+"|"+price) || []) : [];
      if (hima.length) {
        if (flagged(row[AUDIT].notes.get("官方指导价"))) { return; }
        var fits=hima.filter(({doc,trim})=>/^(?:aito|hima):/.test(doc.id) ?
          himaMatches(row,doc,trim) : catalogueMatches(row,doc,trim));
        var fit=fits.length===1 ? fits[0] : pairedCatalogue(fits);
        if (fit) { candidates.set(fit,candidates.has(fit) ? null : row); }
        return;
      }
      var key = makerTrimKey(rowSeries,row["车型名称"],row["官方指导价"]);
      if (!refs.has(key) && baseSeries!==rowSeries) {
        key = makerTrimKey(baseSeries,row["车型名称"],row["官方指导价"]);
      }
      // Some providers prefix a version with its energy type. Remove that
      // prefix only if the row explicitly agrees, retaining every variant token.
      if (!refs.has(key)) {
        var label = cleanText(row["车型名称"]).replace(/^.*?20\d\d款/,"");
        var prefix = /^(纯电动?|增程式?)(?=\d{3,4})/.exec(label);
        if (prefix && skuEnergy(row) === (prefix[1].startsWith("增程") ? "增程式" : "纯电动")) {
          key = makerTrimKey(row["车系"],label.slice(prefix[0].length),row["官方指导价"]);
        }
      }
      if (!refs.has(key) || flagged(row[AUDIT].notes.get("官方指导价"))) { return; }
      var eligible = refs.get(key).filter(function (entry) {
        var doc=entry.doc;
        var brands = {mg:["名爵","MG"],deep:["深蓝汽车","深蓝"],xp:["小鹏汽车","小鹏"]};
        return brands[doc.id.split(":")[0]].includes(row["品牌"]) &&
          (!doc.year || doc.year === modelYear(row));
      });
      if (eligible.length !== 1) { return; }
      var item=eligible[0];
      candidates.set(item,candidates.has(item) ? null : row);
    });
    candidates.forEach(function (row, entry) {
      if (!row) { return; }
      var doc=entry.doc, trim=entry.trim;
      var exactYear = Boolean((doc.year || trim.year) && (doc.year || trim.year) === modelYear(row));
      // Require independent dimensional agreement before using an undated table.
      var matches = ["长(mm)","轴距(mm)","宽(mm)","最高车速(km/h)"].some(function (name) {
        return trim.values[name] && Number(trim.values[name]) === Number(row[name]);
      });
      if (!exactYear && !matches) { return; }
      count++;
      var url=doc.id.startsWith("kia:") ? doc.url.replace(/\d+\/$/,trim.modelId+"/") : doc.url;
      if (doc.id.startsWith("xp:")) { annotateChipOptions(row,doc,trim.chips); }
      if (matches && equipmentTrimMatches(row,trim,exactYear)) {
        if (trim.roads) { row[VERIFIED_ROADS]={marks:trim.roads,url:url}; }
        row[TRIM_PROOF]={trim,url,exact:exactYear,digest:doc.sha256,seriesFacts:seriesReferences(doc),
          manual:doc.id==="im:l7" ? doc.manualEvidence : null,
          generation:doc.id.startsWith("avatr:") ? doc.assistGeneration : null};
        var display=trim.values["主驾驾舱屏尺寸(in)"];
        var screen=row[AUDIT].notes.get("中控屏幕尺寸");
        if (doc.id.startsWith("im:") && flagged(screen) && !screen.official &&
            /^\d{1,2}(?:\.\d)?$/.test(display) && Number(display)>=5 && Number(display)<=60) {
          screen.comparison="官网标注主驾驾舱屏 "+display+" 英寸，需核对各来源的中控屏口径。";
          screen.relatedScreen={url,value:display};
        }
      }
      Object.keys(trim.values).forEach(function (column) {
        var v=trim.values[column];
        if (typeof v!=="string" || !v || v.length>60 || /[<>|]/.test(v)) { return; }
        var ref={url:url,digest:doc.sha256,date:new Date(doc.checked*1000).toISOString().slice(0,10),value:v,
          chargeWindow:trim.values["快充电量(%)"],
          trimVerified:exactYear || row[TRIM_PROOF]?.trim===trim};
        if (column===ENERGY_USE) {
          if (consumptionReading(column,column,v)?.column!==column) { return; }
        } else if (column==="快充电量(%)") {
          if (!/^\d{1,2}-\d{2,3}$/.test(v)) { return; }
        } else if (column==="前排座椅放平") {
          if (!/^[●○]$/.test(v)) { return; }
        } else if (!OFFICIAL_TEXT.has(column) && !officialScalar(column,v)) { return; }
        // Engine readings cannot settle a traction motor or combined-system disagreement.
        if (/^最大(?:功率|扭矩|马力)/.test(column) && /混动|混合|增程|纯电|HEV|BEV|EV/i.test(row["能源类型"])) { return; }
        rememberSpecification(row,column,v,ref,exactYear);
      });
    });
    return count;
  }

  // Radius-only corroboration runs after supplements. It cannot confer any
  // other equipment, create a trim, or count a second website of the same maker.
  var RADIUS_SHEET=Symbol("verified radius sheet");
  function radiusSheet(doc, now) {
    if (!doc || typeof doc.id!=="string" || typeof doc.series!=="string" ||
        !Array.isArray(doc.trims) || !doc.trims.length || doc.trims.length>80 ||
        !Number.isInteger(doc.checked) || doc.checked>now+300 || now-doc.checked>7*86400 ||
        typeof doc.sha256!=="string" || !/^[a-f0-9]{64}$/.test(doc.sha256)) { return false; }
    var lexus=/^lexus:([a-z]{2})(\d{3}h?)?$/.exec(doc.id);
    if (lexus) {
      return !doc.year && doc.title===doc.series && doc.series==="雷克萨斯"+lexus[1].toUpperCase() &&
        doc.url==="https://www.lexus.com.cn/models/"+doc.id.slice(6)+"/spec";
    }
    var gac=/^gac:([a-z0-9]+)-\d$/.exec(doc.id);
    if (gac) {
      var models={camry:"凯美瑞",frontlander:"锋兰达",wildlander:"威兰达",sienna:"赛那",
        highlander:"汉兰达",highlander380t:"汉兰达380T",bz4x:"铂智4X",alphard:"埃尔法"};
      return !doc.year && models[gac[1]]===doc.series && doc.title===doc.series &&
        doc.url==="https://www.gac-toyota.com.cn/specs/3";
    }
    return /^(?:xp|mg|byd|im|galaxy):/.test(doc.id) && trustedTable(doc,now);
  }

  function radiusVersion(row,doc,trim) {
    var make=doc.id.split(":")[0];
    var brands={gac:["丰田","广汽丰田"],lexus:["雷克萨斯"],byd:["比亚迪"],im:["智己汽车","智己"],
      galaxy:["吉利银河","吉利汽车"],xp:["小鹏","小鹏汽车"],mg:["MG","名爵"]};
    var year=modelYear(row);
    if (!brands[make]?.includes(row["品牌"]) || !year ||
        (doc.year && doc.year!==year) || (trim.year && trim.year!==year) ||
        !trim.values || typeof trim.name!=="string" || !trim.name || trim.name.length>96) { return false; }
    var recorded=cleanText(row["车系"]), official=cleanText(doc.series);
    var base=s=>s.replace(/(?:新能源|dm-i|dm|ev|phev)$/,"");
    var name=cleanText(row["车型名称"]).normalize("NFKC"), expected=cleanText(trim.name).normalize("NFKC");
    for (var prefix of [recorded,base(recorded)]) {
      if (prefix && name.startsWith(prefix)) { name=name.slice(prefix.length); break; }
    }
    var marker=/^((?:20)?\d{2})款/.exec(name);
    if (marker && !year.endsWith(marker[1])) { return false; }
    if (marker) { name=name.slice(marker[0].length); }
    var energy=energyClassOf(row["能源类型"]);
    if (!energy || flagged(row[AUDIT].notes.get("能源类型")) || flagged(row[AUDIT].notes.get("驱动方式"))) { return false; }
    if (make==="byd") {
      var edition=/(飞驰版|旅行版|闪充版)$/.exec(official);
      if (edition) {
        var tag=edition[1];
        if (recorded.endsWith(tag)) { recorded=recorded.slice(0,-tag.length); }
        else {
          if (!name.startsWith(tag) && !name.startsWith("dm-i"+tag) && !name.startsWith("ev"+tag)) { return false; }
          name=name.replace(tag,"");
        }
        official=official.slice(0,-tag.length);
      }
      if (base(recorded)!==base(official) || /dm-p/.test(name+recorded)) { return false; }
      if (/ev$/.test(official) && energy!=="bev" || /dm(?:-i)?$/.test(official) && energy!=="phev") { return false; }
      if (/^ev/.test(name) && energy!=="bev" || /^dm/.test(name) && energy!=="phev") { return false; }
      if (/ev$/.test(official) && energy==="bev") { name=name.replace(/^纯电动?/,""); }
      if (cleanText(doc.title).includes("智驾版")) { name=name.replace(/^(ev|dm-i)?智驾版/,"$1"); }
      name=name.replace(/^(?:ev|dm-i)/,"");
      if (/^1\.5[lt]/.test(name) && !/^1\.5/.test(expected)) {
        if (!/dm-i$/.test(official) || !/^\d{3}/.test(expected)) { return false; }
        name=name.slice(4);
      }
      if (/^\d{3}km/.test(name) && !/^\d{3}/.test(expected) && energy==="bev") {
        var distance=/^(\d{3})km/.exec(name)[1];
        if ((trim.year!==year && trim.electricKm!==distance) || (trim.electricKm && trim.electricKm!==distance) ||
            flagged(row[AUDIT].notes.get("纯电续航(km)")) || flagged(row[AUDIT].notes.get("整备质量(kg)")) ||
            String(row["纯电续航(km)"])!=="CLTC:"+distance) { return false; }
        name=name.slice(5);
      }
    } else if (make==="lexus") {
      if (recorded.replace(/新能源$/,"")!==official) { return false; }
      var series=doc.id.split(":")[1].slice(0,2);
      if (!expected.startsWith(series)) { return false; }
      expected=expected.slice(2);
      var motor=/^\d{3}(h\+|h|e)?/.exec(expected);
      if (!motor || energy!==({"h+":"phev",h:"hev",e:"bev"}[motor[1]] || "ice")) { return false; }
      if (name.startsWith(series)) { name=name.slice(2); }
      if (/(?:前驱|两驱)/.test(name) && !/^(?:前|后)轮驱动$/.test(trim.drive) ||
          /(?:四驱|全驱)/.test(name) && !/全轮驱动|四轮驱动/.test(trim.drive)) { return false; }
      name=name.replace(/(?:前驱|两驱|全驱|四驱)/,"");
    } else {
      if (make==="galaxy" && recorded.endsWith("em") && energy==="phev") { recorded=recorded.slice(0,-2); }
      if (recorded!==official) { return false; }
      if (make==="gac") {
        if (/双擎/.test(expected+doc.tab) && energy!=="hev" ||
            /汽油/.test(expected+doc.tab) && energy!=="ice") { return false; }
        var toyota=t=>t.replace(/(?:智能电混双擎|双擎|汽油)/g,"");
        name=toyota(name); expected=toyota(expected);
      } else if (make==="im") {
        if (energy!=="bev") { return false; }
        var code=official.replace(/^智己/,"");
        if (expected.startsWith(code)) { expected=expected.slice(code.length); }
        var drive=/四驱/.test(trim.drive) ? "四驱" : /后驱|后轮驱动/.test(trim.drive) ? "后驱" : "";
        if (!drive || !String(row["驱动方式"]).includes(drive) || flagged(row[AUDIT].notes.get("驱动方式"))) { return false; }
        var range=trim.values["CLTC纯电续航(km)"];
        if (range && String(row["纯电续航(km)"])!=="CLTC:"+range) { return false; }
        if (range && name.startsWith(range+"km"+drive)) { name=name.slice(range.length+2+drive.length); }
      } else if (make==="xp") {
        var token=/^(纯电动?|增程式?)版?/.exec(name);
        if (token && energyClassOf(token[1])!==energy) { return false; }
        if (token) { name=name.slice(token[0].length); }
        if (official==="小鹏gx") {
          if (energyClassOf(trim.energy)!==energy || !/^(?:两驱|四驱)$/.test(trim.drive)) { return false; }
          if (trim.drive==="两驱" && /后驱/.test(name) && /后驱|后轮驱动/.test(row["驱动方式"]) &&
              !flagged(row[AUDIT].notes.get("驱动方式"))) { name=name.replace("后驱",""); }
          if (/四驱/.test(name)!==(trim.drive==="四驱")) { return false; }
        }
      }
    }
    var normalize=s=>s.replace(/(\d{3,4})km/g,"$1").replace(/版$/,"");
    if (!normalize(name) || normalize(name)!==normalize(expected)) { return false; }
    var anchors=0;
    for (var key of ["长(mm)","宽(mm)","高(mm)","轴距(mm)","座位数(个)","整备质量(kg)"]) {
      if (!trim.values[key]) { continue; }
      if (flagged(row[AUDIT].notes.get(key))) { return false; }
      if (!Number(row[key])) { continue; }
      if (Number(trim.values[key])!==Number(row[key])) { return false; }
      if (key==="长(mm)" || key==="宽(mm)" || key==="轴距(mm)") { anchors++; }
    }
    return anchors>=2 && Number(row["轴距(mm)"])>0 && Number(trim.values["轴距(mm)"])===Number(row["轴距(mm)"]);
  }

  function verifyPlatformRadii(rows, feeds) {
    var newest=new Map(), prices=new Map(), now=Date.now()/1000;
    for (var feed of feeds) {
      if (feed?.version!==1 || !Array.isArray(feed.documents) || feed.documents.length>500) { continue; }
      for (var doc of feed.documents) {
        if (!radiusSheet(doc,now)) { continue; }
        var old=newest.get(doc.id);
        if (!old || doc.checked>old.checked) { newest.set(doc.id,doc); }
        else if (doc.checked===old.checked && doc.sha256!==old.sha256) {
          newest.set(doc.id,{checked:doc.checked,ambiguous:true});
        }
      }
    }
    for (var doc of newest.values()) {
      if (doc.ambiguous) { continue; }
      for (var trim of doc.trims) {
        if (!trim || typeof trim.price!=="string" || !/^\d{1,4}(\.\d+)?$/.test(trim.price)) { continue; }
        var reading=trim.values?.[RADIUS] || (doc.id.startsWith("byd:") && trim.measuredRadius);
        if (typeof reading!=="string" || !/^\d+(?:\.\d+)?$/.test(reading) || !officialScalar(RADIUS,reading)) { continue; }
        var price=priceSegment(trim.price);
        if (!prices.has(price)) { prices.set(price,[]); }
        prices.get(price).push({doc,trim,reading});
      }
    }
    var checks=[], years=new Map();
    for (var row of rows) {
      var notes=row[AUDIT].notes, note=notes.get(RADIUS);
      if (flagged(notes.get("官方指导价"))) { continue; }
      var candidates=prices.get(priceSegment(row["官方指导价"])) || [];
      var matched=candidates.filter(c=>radiusVersion(row,c.doc,c.trim));
      if (!matched.length) { continue; }
      var dated=matched.filter(c=>c.doc.year || c.trim.year);
      if (dated.length) { matched=dated; }
      if (!dated.length) {
        for (var candidate of matched) {
          if (!years.has(candidate)) { years.set(candidate,new Set()); }
          years.get(candidate).add(modelYear(row));
        }
      }
      if (matched.length!==1 || !note?.facts?.length || flagged(note) || note.resolution ||
          note.official || measurementSource(note)==="待补证") { continue; }
      var value=measurementValue(RADIUS,row[RADIUS]);
      if (!Number.isFinite(value) || !note.facts.every(f=>measurementValue(RADIUS,f.text)===value)) { continue; }
      checks.push({hit:matched[0],note,value,dated:!!dated.length});
    }
    for (var check of checks) {
      var hit=check.hit, ref=hit.doc, note=check.note;
      if (years.get(hit)?.size>1) { continue; }
      var label=ref.id.startsWith("lexus:") ? "车轮最小转弯半径" :
        hit.trim.measuredRadius ? "实测最小转弯半径" : "最小转弯半径";
      var agrees=Number(hit.reading)===check.value;
      note[RADIUS_SHEET]={url:ref.url,digest:ref.sha256};
      note.official={url:ref.url,digest:ref.sha256,trimVerified:true,exact:check.dated,value:hit.reading,
        date:new Date(ref.checked*1000).toISOString().slice(0,10),
        comparison:ref.series+" "+hit.trim.name+" · 车企"+label+" "+hit.reading+" m"+(agrees ? "，与平台一致" : "，与平台不一致")+
          (check.dated ? "" : "（官网未标年款，按配置、指导价和尺寸核对）")};
      note.status=agrees ? "车企核实" : "冲突";
    }
  }

  // Independent of the radius rules. A page can establish the rest of
  // the equipment even when it contains no turning measurement.
  var OEM_PANEL=Symbol("public manufacturer table");
  function leapTable(doc) {
    var match=/^lp:([A-Za-z]{1,6}[0-9]{1,3})(增程)?$/.exec(doc.id);
    return match && doc.brand==="零跑汽车" && doc.series==="零跑"+match[1] &&
      doc.title===doc.series+(match[2] || "") && !doc.year &&
      doc.url==="https://cn.leapmotor.com/parameter-pk-web.html?platform=web&carTypeId=18";
  }
  function modelPanel(row,doc,trim) {
    if (!doc.id.startsWith("cn:") && !doc.id.startsWith("lp:")) { return false; }
    var id=doc.id.slice(3), name=cleanText(row["车型名称"]).normalize("NFKC");
    var series=cleanText(row["车系"]), expected=cleanText(trim.name).normalize("NFKC");
    if (row["品牌"]!==doc.brand || series!==cleanText(doc.series) || !modelYear(row) ||
        (trim.year && trim.year!==modelYear(row)) || !expected || !trim.values) { return false; }
    var notes=row[AUDIT].notes, energy=energyClassOf(row["能源类型"]);
    if (!energy || ["能源类型","驱动方式","官方指导价"].some(k=>flagged(notes.get(k)))) { return false; }
    if (name.startsWith(series)) { name=name.slice(series.length); }
    if (expected.startsWith(series)) { expected=expected.slice(series.length); }
    var ym=/^((?:20)?\d{2})款/.exec(name);
    if (ym && !modelYear(row).endsWith(ym[1])) { return false; }
    if (ym) { name=name.slice(ym[0].length); }
    var listPrice=priceSegment(row["官方指导价"]);
    if (!listPrice || (trim.price && listPrice!==priceSegment(trim.price))) { return false; }
    var v=trim.values, distance=v["CLTC纯电续航(km)"];
    var rangeOK=distance && !flagged(notes.get("纯电续航(km)")) &&
      String(row["纯电续航(km)"]).split("|").includes("CLTC:"+distance);
    if (id.startsWith("fawSpec")) {
      var code=id.slice(7), parts=cleanText(trim.name).normalize("NFKC").split("/");
      if (!/^[1-9]\d{0,5}$/.test(code) || parts.length!==2 || !trim.price ||
          doc.url!=="https://vw.faw-vw.com/api/business/home/attr/new?vsid="+code ||
          trim.sourceUrl!=="https://vw.faw-vw.com/#/CarParamDetails?vsid="+code ||
          energy!==(parts[0].includes("phev") ? "phev" : "ice")) { return false; }
      var model=parts[0].replace(/^全新/,"");
      expected=parts[1];
      for (var variantTag of ["3000万辆甄选款","猎装车"]) {
        if (model.includes(variantTag)!==name.includes(variantTag)) { return false; }
        model=model.replace(variantTag,"");
        name=name.replace(variantTag,"");
      }
      var suffix=/^(?:探岳|速腾)(l|s)$/.exec(model);
      if (suffix) {
        if (name.startsWith(model)) { name=name.slice(model.length); }
        else if (name.startsWith(suffix[1])) { name=name.slice(1); }
        else { return false; }
      }
      if (trim.gear==="dsg") { name=name.replace(/dsg|双离合/,""); }
      if (["auto","dsg"].includes(trim.gear)) {
        name=name.replace("自动","");expected=expected.replace("自动","");
      }
      if (/^\d{3}tsi/.test(name) && /^\d{3}(?:两驱|四驱)/.test(expected)) { name=name.replace("tsi",""); }
      if (id==="fawSpec26") { name=name.replace(/型$/,"版"); }
    }
    if (["benzCL","benzEL","benzGLB","benzMayS","benzMayGLS","benzGLEL","benzGLS"].includes(id)) {
      if (!trim.price || !["ice","hev"].includes(energy) || /柴油|插电|纯电/.test(row["能源类型"])) { return false; }
      if (id==="benzEL" && !name.endsWith("轿车") && !expected.includes("运动")) {
        expected=expected.replace(/轿车$/,"");
      }
      if (id==="benzCL" && /运动(?:经典|特别)?版$/.test(name) && expected.includes("运动轿车")) {
        expected=expected.replace("运动轿车","运动");
      }
      if (id==="benzMayS" || id==="benzMayGLS") {
        if (driveClassOf(row["驱动方式"])!=="awd") { return false; }
        name=name.replace(/^迈巴赫/,"").replace("4matic","");
        expected=expected.replace(/^迈巴赫/,"").replace("4matic","");
      }
      if (expected.includes("4matic")!==name.includes("4matic")) { return false; }
    }
    if (id==="saicA5") {
      if (energy!=="ice" || !trim.year || !trim.price || !name.includes("焕新款") ||
          /四驱/.test(row["驱动方式"])!==/四驱/.test(trim.drive)) { return false; }
    }
    if (id.startsWith("dfpv") || id.startsWith("haval")) {
      if (!trim.price || (trim.fuel && energyClassOf(trim.fuel) && energyClassOf(trim.fuel)!==energy)) { return false; }
      if (trim.year) { expected=expected.replace(/^20\d\d款|\(20\d\d款\)$/,""); }
      if (id.startsWith("dfpv")) {
        if (expected.endsWith("(马年款)")) { expected="马年款"+expected.slice(0,-5); }
        if (energy==="bev") {
          name=name.replace(/^纯电动?/,"");
          if (rangeOK && name.startsWith(distance+"km") && !expected.startsWith(distance+"km")) {
            name=name.slice(distance.length+2);
          }
        }
        if (trim.engine && !expected.includes(cleanText(trim.engine)) && name.startsWith(cleanText(trim.engine))) {
          name=name.slice(trim.engine.length);
        }
      } else {
        const motor=/^(\d\.\d)t/.exec(name);
        if (motor && trim.engineL===motor[1] && !expected.startsWith(motor[0])) { name=name.slice(motor[0].length); }
        if (/四驱/.test(trim.drive) && /四驱/.test(row["驱动方式"]) && !expected.includes("四驱")) {
          name=name.replace("四驱","");
        }
        if (/前驱|前轮驱动/.test(trim.drive) && /前驱|前轮驱动/.test(row["驱动方式"])) { name=name.replace("两驱",""); }
        if (v["座位数(个)"]==="5" && String(row["座位数(个)"])==="5") { name=name.replace("5座",""); }
        if (expected.startsWith("汽油") && name.endsWith("汽油")) { name="汽油"+name.slice(0,-2); }
        if (expected.startsWith("柴油") && name.endsWith("柴油")) { name="柴油"+name.slice(0,-2); }
        if (trim.battery && trim.battery===row["电池类型"] && trim.battery.startsWith("磷酸铁锂")) {
          name=name.replace(/磷酸铁锂(?:电池)?$/,"");
        }
      }
    }
    if (trim.highlights) {
      return id.startsWith("vw") && trim.year===modelYear(row) && !!trim.price && energy==="ice" &&
        !!expected && (expected===name || cleanText(trim.name)===name);
    }
    if (id.startsWith("ford")) {
      if (!trim.price || !/^https:\/\/www\.ford\.com\.cn\/cross-model-compare-detail\?keys=[A-Za-z0-9_.-]+%2B[A-Za-z0-9_.-]+$/.test(trim.sourceUrl) ||
          !/^[a-f0-9]{64}$/.test(trim.sourceHash) || energy!==(/混动/.test(expected)?"hev":"ice")) { return false; }
      expected=expected.replace(/®/g,"");
      name=name.replace(/®/g,"");
    }
    if (id.startsWith("aion")) {
      if (energy!=="bev") { return false; }
      if (trim.year) { expected=expected.replace(/^20\d\d款/,""); }
      if (id==="aion") { name=name.replace(/^埃安霸王龙家庭版/,""); }
      if (id==="aionFc1") { name=name.replace(/^plus/,""); }
      name=name.replace(/^(\d{3})km/,"$1");
    }
    if (id==="et" || id==="etold") {
      if (!rangeOK || (expected.startsWith("增程") ? energy!=="erev" : energy!=="bev")) { return false; }
      var drive=/四驱/.test(expected) ? "四驱" : "后驱";
      if (!String(row["驱动方式"]).includes(drive)) { return false; }
      var variant=t=>t.replace(/^(纯电|增程)版?/,"").replace(/(?:四驱|后驱|两驱)/g,"")
        .replace(/[()]/g,"").replace(/辅助驾驶版$/,"辅助驾驶");
      return variant(name).replace(new RegExp("^"+distance+"(?:km)?"),"")===variant(expected);
    }
    var matched=0, mass=false;
    for (var field of ["长(mm)","宽(mm)","高(mm)","轴距(mm)","整备质量(kg)","座位数(个)"]) {
      if (!v[field] || !Number(row[field])) { continue; }
      if (flagged(notes.get(field)) || Number(v[field])!==Number(row[field])) { return false; }
      if (field==="整备质量(kg)") { mass=true; }
      if (["长(mm)","宽(mm)","轴距(mm)"].includes(field)) { matched++; }
    }
    // An offer, time-limited price or undisclosed MSRP is never a list-price
    // anchor. Require independent mass or range and the full dimensional key.
    if (matched!==3) { return false; }
    if (id.startsWith("bmw")) {
      // A production-month condition cannot be inferred from a model year.
      if (!/^20\d\d-(?:0[1-9]|1[0-2])$/.test(trim.validFrom) ||
          !/^20\d\d-(?:0[1-9]|1[0-2])$/.test(row["上市时间"]) || row["上市时间"]<trim.validFrom) return false;
      if (id.startsWith("bmwWeb")) {
        if (id.slice(6)!==trim.modelCode || !/^[A-Za-z0-9_]{3,36}$/.test(trim.variantCode || "") ||
            !trim.price || !/^https:\/\/www\.bmw\.com\.cn\/(?:zh|zh_CN)\/all-models\/[\w/-]+\/specsheet\.html$/.test(doc.url)) return false;
        var seats=/\(([1-9])座\)$/.exec(expected);
        if (seats) {
          if (String(row["座位数(个)"])!==seats[1] || flagged(notes.get("座位数(个)"))) return false;
          expected=expected.replace(/\(([1-9])座\)$/,"$1座");
          name=name.replace(/\(([1-9])座\)$/,"$1座");
        }
        if (expected==="马年版" && /^(?:\d{3}li|xdrive\d{2}li?)马年版$/.test(name)) {
          var power=v["发动机最大功率(kW)"] || v["最大功率(kW)"];
          var reported=String(row["发动机最大功率(kW)"] || row["最大功率(kW)"] || "");
          if (!power || !/^\d+(?:\.\d+)?(?:\(\d+Ps\))?$/.test(reported) ||
              Number(power)!==parseFloat(reported) || flagged(notes.get("发动机最大功率(kW)"))) return false;
          name="马年版";
        }
      } else if (!trim.year) return false;
    } else if (!trim.price && !(mass || rangeOK)) { return false; }
    if (doc.id.startsWith("lp:")) {
      var prefix=cleanText(doc.title.slice(2)), extended=prefix.endsWith("增程");
      if (!expected.startsWith(prefix) || !trim.price || !distance || !(mass || rangeOK) ||
          energy!==(extended ? "erev" : "bev") || /增程/.test(name) && !extended ||
          /纯电/.test(name) && extended) { return false; }
      expected=expected.slice(prefix.length).replace(/六座$/,"6座").replace(/七座$/,"7座");
      name=name.replace(/^(纯电|增程)版?/,"").replace(/(\d{3})km/,"$1");
      if (!expected.startsWith(distance)) { return false; }
    }
    if (["ensCfg","qrc","qrc2","lingxi","dfn","df"].includes(id) && energy!=="bev") { return false; }
    if (id==="ensCfg" && rangeOK && name.startsWith(distance+"km")) { name=name.slice(distance.length+2); }
    if (id==="qijing") {
      if (energy!==(expected.endsWith("增程") ? "erev" : "bev")) { return false; }
      expected=expected.replace(/(纯电|增程)$/,"");
      if (rangeOK && name.startsWith(distance+"km") && /后驱|后轮驱动/.test(row["驱动方式"])) {
        name=name.slice(distance.length+2).replace(/^后驱/,"");
      }
    }
    if (id==="huajing") {
      if (energy!=="phev") { return false; }
      name=name.replace(/^1\.5t/,"");
    }
    if (id==="df5" || id==="df8") {
      if (!rangeOK || energy!==(expected.includes("增程")?"erev":"bev") ||
          Number(row["座位数(个)"])!==(id==="df5"?5:6)) { return false; }
    }
    if (id==="dfn" && rangeOK) { name=name.replace(distance+"km",distance); }
    if (id==="ghac" && energy==="ice" && !/四驱/.test(row["驱动方式"])) {
      name=name.replace(/^运动系列(?:锐·t动)?260turbo/,"运动系列");
    }
    if (id==="civicCfg" && trim.year) {
      if (energy!=="ice") { return false; }
      expected=expected.replace(/^20\d{2}/,"");
      name=name.replace(/^1\.5t/,"");
    }
    if (id==="civicHEV") {
      if (energy!=="hev") { return false; }
      name=name.replace(/^e:hev2\.0le-cvt/,"");
    }
    if (id==="gzBreeze" && energy==="ice") {
      if (/四驱/.test(row["驱动方式"])) { return false; }
      name=name.replace("两驱","");
      if (String(row["座位数(个)"])==="5") { name=name.replace(/5座$/,""); }
    }
    if (id==="gzBreeze" && energy==="hev" && !/四驱/.test(row["驱动方式"])) {
      name=name.replace(/^e:hev2\.0l两驱/,"2.0l");
    }
    return !!name && name.replace(/版$/,"")===expected.replace(/版$/,"");
  }

  function panelBooks(feeds) {
    var roots=new Map(), menus=new Map(), brandMenus=new Map(), sheets=new Map(), ambiguous=new Set();
    var brands=state.officialBrands?.version===1 && state.officialBrands.brands;
    for (var brand of Array.isArray(brands) ? brands : []) {
      for (var route of Array.isArray(brand?.sources) ? brand.sources : []) {
        if (!Array.isArray(route) || route.length!==3) { continue; }
        var [code,url,model]=route;
        if (model && /^https:\/\/[a-z0-9.-]+\//.test(url)) {
          roots.set("cn:"+code,{brand:brand.brand,url,series:model});
        } else if (!model && /^https:\/\/[a-z0-9.-]+\//.test(url)) {
          brandMenus.set(code,brand.brand);
          if (Array.isArray(brand.models)) {
            menus.set(code,{brand:brand.brand,origin:url.split("/").slice(0,3).join("/"),models:brand.models});
          }
        }
      }
    }
    for (var feed of feeds) {
      if (feed?.version!==1 || !feed.sheets || !Array.isArray(feed.documents) || feed.documents.length>500) { continue; }
      for (var doc of feed.documents) {
        if (!doc || typeof doc.id!=="string" || !Array.isArray(doc.trims) || doc.trims.length>80 ||
            !/^[a-f0-9]{64}$/.test(doc.sha256) || !Number.isInteger(doc.checked) ||
            doc.checked>Date.now()/1000+300 || doc.checked<Date.now()/1000-7*86400) { continue; }
        var source=roots.get(doc.id), menu=menus.get(doc.menu);
        var editions={"cn:benzCL":"奔驰C级","cn:benzEL":"奔驰E级","cn:benzGLB":"奔驰GLB",
          "cn:benzMayS":"迈巴赫S级","cn:benzMayGLS":"迈巴赫GLS","cn:benzGLEL":"奔驰GLE","cn:benzGLS":"奔驰GLS"};
        if (Object.hasOwn(editions,doc.id) && roots.get("cn:benznew")?.brand==="奔驰" &&
            /^https:\/\/asset\.prod\.cms\.mercedes-benz\.com\.cn\/dots-common\/API(?:\+|%20)Uploads\/DOTS_VMD_Brochure_PDF_Desktop_\d{14}_[a-f0-9]{10}\.pdf$/.test(doc.url)) {
          source={brand:"奔驰",url:doc.url,series:editions[doc.id]};
        }
        var dynBmw=/^cn:bmwWeb([A-Za-z0-9_]{2,20})$/.exec(doc.id);
        if (!source && dynBmw && doc.brand==="宝马" && typeof doc.series==="string" && doc.series.startsWith("宝马") &&
            brandMenus.get("bmwMap")==="宝马" &&
            /^https:\/\/www\.bmw\.com\.cn\/(?:zh|zh_CN)\/all-models\/[A-Za-z0-9_-]{2,32}\/[A-Za-z0-9_-]{1,40}\/20\d\d\/specsheet\.html$/.test(doc.url)) {
          source={brand:"宝马",url:doc.url,series:doc.series};
        }
        var dynFaw=/^cn:fawSpec([1-9]\d{0,5})$/.exec(doc.id);
        if (!source && dynFaw && doc.brand==="大众" && typeof doc.series==="string" && doc.series.length>=2 &&
            brandMenus.get("fawMenu")==="大众" &&
            doc.url==="https://vw.faw-vw.com/api/business/home/attr/new?vsid="+dynFaw[1]) {
          source={brand:"大众",url:doc.url,series:doc.series};
        }
        var dynHaval=/^cn:haval([a-z0-9_-]{1,24})$/.exec(doc.id);
        if (!source && dynHaval && doc.brand==="哈弗" && typeof doc.series==="string" && doc.series.length>=2 &&
            brandMenus.get("havalMap")==="哈弗" &&
            doc.url==="https://www.haval.com.cn/configure/"+dynHaval[1]+"/") {
          source={brand:"哈弗",url:doc.url,series:doc.series};
        }
        if (menu && doc.id.startsWith("cn:"+doc.menu+"-") && /^[a-f0-9]{12}$/.test(doc.id.slice(-12)) &&
            typeof doc.url==="string" && doc.url.startsWith(menu.origin+"/") && menu.models.includes(doc.series) &&
            /^\/[a-zA-Z0-9_/-]{1,120}(?:\.html?)?(?:\?(?:vehicle|model|series|cid)=[a-zA-Z0-9_-]{1,36})?$/
              .test(doc.url.slice(menu.origin.length))) {
          source={brand:menu.brand,url:doc.url,series:doc.series};
        }
        if (source ? doc.brand!==source.brand || doc.url!==source.url || doc.series!==source.series :
            !(leapTable(doc) || radiusSheet(doc,Date.now()/1000) || trustedTable(doc,Date.now()/1000))) { continue; }
        var record=feed.sheets[doc.id];
        if (!doc.trims.every(t=>t && typeof t.name==="string") || !CarsCore.validSheet(record,doc.sha256,
            doc.trims.map(t=>[t.name,t.price||"",t.year||""]))) { continue; }
        var prior=sheets.get(doc.id);
        if (prior && prior.doc.checked===doc.checked && prior.doc.sha256!==doc.sha256) { ambiguous.add(doc.id); }
        if (!prior || prior.doc.checked<doc.checked) { sheets.set(doc.id,{doc,lines:record[2]}); }
      }
    }
    for (var id of ambiguous) { sheets.delete(id); }
    return sheets;
  }

  function attachManufacturerPanels(rows,feeds) {
    var sheets=panelBooks(feeds);
    if (!sheets.size) { return; }
    var native=new Map(), prices=new Map(), bySeries=new Map();
    for (var {doc,lines} of sheets.values()) {
      doc.trims.forEach((trim,index)=>{
        var record={doc,trim,index,lines};
        native.set(trim,record);
        var portal=/^(cn|lp):/.test(doc.id), map=portal ? bySeries : prices;
        var key=portal ? doc.series : priceSegment(trim.price);
        if (!key) { return; }
        if (!map.has(key)) { map.set(key,[]); }
        map.get(key).push(record);
      });
    }
    var pairs=CarsCore.bindColumns(rows,{
      direct:row=>native.get(row[TRIM_PROOF]?.trim),scope:modelYear,
      preferred:choice=>choice.doc.year || choice.trim.year,
      candidates(row) {
        var choices=(bySeries.get(row["车系"]) || []).filter(x=>modelPanel(row,x.doc,x.trim));
        // The manufacturer's HTML and PDF editions of the same table
        // constitute one source. Prefer the priced column when identical.
        if (choices.length===2) {
          var web=choices.find(x=>x.doc.id==="cn:bmwWebG48" && x.trim.price);
          var pdf=choices.find(x=>x.doc.id==="cn:bmwg" && !x.trim.price);
          if (web && pdf && web.trim.year && web.trim.year===pdf.trim.year &&
              cleanText(web.trim.name)===cleanText(pdf.trim.name) && web.trim.validFrom===pdf.trim.validFrom) choices=[web];
        }
        if (choices.length || flagged(row[AUDIT].notes.get("官方指导价"))) { return choices; }
        return (prices.get(priceSegment(row["官方指导价"])) || []).filter(x=>
          /^(?:lexus|gac|byd|mg|xp|im|galaxy):/.test(x.doc.id) && radiusVersion(row,x.doc,x.trim));
      }
    });
    var aliases=columnAliasMap(), columns=new Set([...buildColumns(rows),...SPEC_LIMITS.keys(),...TIRE_SPEC_COLUMNS]);
    for (var [row,record] of pairs) {
      var {doc,trim,index,lines}=record;
      var entries=CarsCore.sheetColumn(lines,index);
      if (!entries.length) { continue; }
      var url=doc.id.startsWith("kia:") ? doc.url.replace(/\d+\/$/,trim.modelId+"/") : doc.url;
      if (doc.id.startsWith("cn:ford") || doc.id.startsWith("cn:fawSpec")) { url=trim.sourceUrl; }
      var panel={entries,url,doc,trim,checks:new Map()};
      row[OEM_PANEL]=panel;
      if (!trim.highlights) { compareManufacturerFields(row,panel,aliases,columns); }
    }
  }

  var OEM_KEYS = {
    "整车整备质量(kg)":"整备质量(kg)", "最大满载质量(kg)":"满载质量(kg)",
    "前备箱容积":"前备厢容积(L)", "前备厢容积":"前备厢容积(L)",
    "驱动形式":"驱动方式", "驱动类型":"驱动方式", "座位数":"座位数(个)", "座椅数":"座位数(个)",
    "后悬架类型":"后悬挂形式", "后悬架":"后悬挂形式", "前悬架":"前悬挂形式", "前悬架类型":"前悬挂形式",
    "轮胎尺寸 · 前":"前轮胎规格", "轮胎尺寸 · 后":"后轮胎规格",
    "前轮胎/车轮":"前轮胎规格", "后轮胎/车轮":"后轮胎规格",
    "制动系统(前)":"前制动器类型", "制动系统(后)":"后制动器类型",
    "悬架系统(前)":"前悬挂形式", "悬架系统(后)":"后悬挂形式",
    "胎压监测":"胎压监测系统", "自动头灯":"自动大灯", "后排空调出风口":"后排出风口",
    "手机互联/映射":"手机互联映射", "第一排座椅功能":"前排座椅功能",
    "前电机最大功率(kW)":"前电动机最大功率(kW)", "后电机最大功率(kW)":"后电动机最大功率(kW)",
    "动力电池容量(kW·h)":"电池能量(kWh)", "电池容量(kWh)":"电池能量(kWh)",
    "V2L对外放电功能":"对外放电(V2L)", "TPMS胎压监测":"胎压监测系统"
  };
  function publishedGuidePrice(label,raw) {
    if (!/^(?:(?:厂商|官方|上市)指导价|(?:全国)?建议零售价|厂商建议零售价格)(?:\((?:人民币|万元|元)\))?$/.test(label)) return "";
    var value=cleanText(raw).normalize("NFKC");
    var amount=/^(¥)?(\d{1,4}(?:,\d{3})+|\d{1,7}(?:\.\d{1,4})?)(万元?|元)?$/.exec(value);
    if (!amount) return "";
    var units=amount[3] || (label.endsWith("(万元)")?"万":amount[1] || /\((?:人民币|元)\)$/.test(label)?"元":"");
    if (!units || (amount[1] || label.endsWith("(元)")) && units!=="元" ||
        label.endsWith("(万元)") && units==="元") return "";
    return priceSegment(amount[2].replace(/,/g,"")+units);
  }
  function officialCycleRange(label,raw,energy) {
    var match=/^(CLTC|WLTC|WLTP|NEDC)(?:综合工况|工况)?(纯电)?(?:续驶|续航)(?:里程)?(?:\(满电\))?\(km\)$/i.exec(label);
    if (!match || (!match[2] && energy!=="bev") || !["bev","erev","phev"].includes(energy)) return "";
    var number=/^([1-9]\d{1,3})(?:km)?$/i.exec(cleanText(raw));
    return number && number[1]!=="999" ? match[1].toUpperCase()+":"+number[1] : "";
  }
  function compareManufacturerFields(row,panel,aliases,columns) {
    var notes=row[AUDIT].notes, observed=new Map();
    var {doc,trim}=panel;
    // Keep the exact canonical columns used for each original row. A raw
    // label may be an alias or supply separate front and rear readings.
    panel.entryColumns=new Map();
    function add(key,raw) {
      if (!columns.has(key) || raw==null || (typeof raw!=="number" && typeof raw!=="string")) { return; }
      if (/^(?:品牌|车系|厂商|车型名称|年款|官方指导价|上市时间|上市状态|数据来源|经销商参考价)$/.test(key)) { return; }
      var value=String(raw).trim();
      if (!value || /^(?:[-—―━–－]+|暂无|待定|N\/A|未知)$/i.test(value) ||
          /(?:实测|约为|选装包|特定模式|开启.+后|最高可达)/.test(value)) { return; }
      if (/^(?:最大功率|最大扭矩|最大马力)/.test(key) &&
          energyClassOf(row["能源类型"])!=="ice") { return; }
      if (key==="快充时间[min]" && (!trim.values["快充电量(%)"] ||
          trim.values["快充电量(%)"]!==row["快充电量(%)"])) { return; }
      if (!observed.has(key)) { observed.set(key,new Set()); }
      observed.get(key).add(value);
    }
    var guidePrices=new Set(), cycleRanges=new Set(), energy=energyClassOf(row["能源类型"]);
    for (var [key,value] of Object.entries(trim.values)) { add(key,value); }
    for (var entry of panel.entries) {
      var [name,raw]=entry;
      var entryKeys=new Set();
      panel.entryColumns.set(entry,entryKeys);
      var claims=[], primary=officialCapability(name,raw,claims);
      if (primary) claims.unshift(primary);
      for (var claim of claims) {
        addCapability(row[AUDIT].capabilities,claim[0],"车企",name,raw,claim[1],!claim[1]);
        if (!/有效期/.test(name) && ["remote_start","auto_headlight","bev_heat_pump","sentry_mode","rear_wheel_steering",
             "front_seat_flat","mirror_memory"].includes(claim[0]) && /^(●|○|标配|标准配置|选配|选装|×|未配备|不支持)$/.test(raw)) {
          entryKeys.add(FILTER_FEATURES[claim[0]]);
          add(FILTER_FEATURES[claim[0]],raw);
        }
      }
      var label=name.normalize("NFKC").trim(), compact=label.replace(/\s/g,"");
      var guide=publishedGuidePrice(compact,raw);
      if (guide) { guidePrices.add(guide); entryKeys.add("官方指导价"); }
      var cycle=officialCycleRange(compact,raw,energy);
      if (cycle) { cycleRanges.add(cycle); entryKeys.add("纯电续航(km)"); }
      if (/^(?:能源类型|动力类型|动力形式)$/.test(compact)) {
        entryKeys.add("能源类型");
        var fuel=cleanText(raw).normalize("NFKC");
        if (/^(?:ev(?:\(纯电动?\))?|bev纯电动|纯电动?)$/.test(fuel)) add("能源类型","纯电动");
        else if (/^(?:evr\(增程式混动\)|(?:reev)?增程式电动|增程式?)$/.test(fuel)) add("能源类型","增程式");
        else if (/^(?:phev|插电混动|插电式混合动力)$/.test(fuel)) add("能源类型","插电式混合动力");
        else add("能源类型",raw);
        continue;
      }
      if (compact==="轮胎规格") {
        var axes=/^(\d{3}\/\d{2}\s*Z?R\d{2})\(前轮\)\s*(\d{3}\/\d{2}\s*Z?R\d{2})\(后轮\)$/i.exec(raw);
        if (axes) {
          entryKeys.add("前轮胎规格"); entryKeys.add("后轮胎规格");
          add("前轮胎规格",axes[1]); add("后轮胎规格",axes[2]);
        }
      }
      var key=OEM_KEYS[label] || OEM_KEYS[compact] || aliases[label] || aliases[compact] || compact;
      if (!columns.has(key) || /选装包|套装|套餐|升级包|权益|赠送|优惠|价格|质保政策|经销商/.test(label)) continue;
      entryKeys.add(key);
      if (key===RADIUS || Object.hasOwn(trim.values,key)) continue;
      add(key,raw);
    }
    // Never use an identity anchor as a second price witness without the
    // published price row. Keep offers, unlabelled figures and ranges apart.
    if (guidePrices.size===1 && trim.price && guidePrices.has(priceSegment(trim.price)) &&
        priceSegment(row["官方指导价"])===priceSegment(trim.price)) {
      observed.set("官方指导价",new Set([priceSegment(trim.price)+"万"]));
    }
    if (cycleRanges.size===1 && cycleRanges.has(row["纯电续航(km)"])) {
      observed.set("纯电续航(km)",cycleRanges);
    }
    var measured=trim.diameter || trim.assistedRadius;
    if (!observed.has(RADIUS) && measured && /^\d+(?:\.\d+)?$/.test(measured)) {
      var derived=Number(measured)/(trim.diameter ? 2 : 1);
      // A conditional radius is kept on the original sheet. An exact
      // diameter conversion can confirm, but can never populate a blank.
      if (trim.diameter && measurementValue(RADIUS,row[RADIUS])===derived) {
        add(RADIUS,derived);
      }
    }
    for (var [key,items] of observed) {
      if (items.size!==1) { continue; }
      var v=items.values().next().value, raw=row[key], prior=notes.get(key);
      if (prior?.official || (prior?.resolution && prior.resolution.kind!=="precision")) { continue; }
      if (flagged(prior)) {
        // Arbitrate only an unqualified exact reading corroborated by a named
        // source. Preserve every conflicting observation and its original status.
        if (SPEC_LIMITS.has(key) && (trim.year || doc.year)===modelYear(row) && trim.price &&
            Object.hasOwn(trim.values,key) && officialScalar(key,v) &&
            !/最大|快充|充电|满载|离地|功率|扭矩|加速|续航/.test(key) &&
            prior.facts?.some(f=>METRIC_PROVIDERS.includes(f.source) && (officialScalar(key,f.text)===officialScalar(key,v) ||
              Boolean(factPrecisionPairMatch(key,v,f))))) {
          compareManufacturer(row,key,v,{trimVerified:true,digest:doc.sha256,url:panel.url,value:v,
            date:new Date(doc.checked*1000).toISOString().slice(0,10)},true);
          applyOfficialReading(row,key,prior);
          if (prior.resolution?.kind==="official") {
            prior.panelStatus="已核对分歧";
            panel.checks.set(key,{status:"已核对分歧",value:v,outcome:"matched"});
          }
        }
        continue;
      }
      var fill=unreported(raw) && !prior?.facts?.length;
      var match=false, allow=false, comparable=false, precisionResolved=null;
      if (key==="官方指导价") {
        match=priceSegment(raw)===priceSegment(v);
      } else if (key==="能源类型") {
        match=cleanText(raw)===cleanText(v) ||
          (["bev","erev","phev"].includes(energy) && energyClassOf(v)===energy &&
           splitDisplaySegments(raw).every(part=>energyClassOf(part)===energy));
      } else if (key==="驱动方式") {
        var driveName=text=>cleanText(text).replace(/^([前后])轮驱动$/,"$1驱");
        match=driveName(raw)===driveName(v);
        allow=Object.hasOwn(trim.values,key) && /^(?:前置|后置|双电机|单电机|三电机)?[前后四]驱$/.test(driveName(v));
      } else if (key==="后悬挂形式" || key==="前悬挂形式") {
        var suspension=text=>cleanText(text).replace(/悬架$/,"悬挂").replace(/式(非?独立悬挂)$/,"$1");
        match=suspension(raw)===suspension(v);
        allow=Object.hasOwn(trim.values,key) && !/[|,，/、○●]|选配|选装|不支持/.test(v);
      } else if (SPEC_LIMITS.has(key) || SENSOR_TOTAL.test(key)) {
        var rawOfficial=v;
        v=officialScalar(key,v);
        if (!v) { continue; }
        var numbers=numericObservations(key,raw) || [];
        comparable=numbers.length>0 && new Set(numbers).size===1;
        match=comparable && numbers[0]===Number(v);
        if (!match && comparable && !SENSOR_TOTAL.test(key)) {
          var rawCandidates=prior?.facts?.length ? prior.facts :
            [raw].concat((row[AUDIT]?.rawPrecision?.get(key) || []).filter(s=>Boolean(parsePrecisionScalar(key,s))));
          var precGroup=resolvePrecisionGroup(key,rawOfficial,rawCandidates);
          if (precGroup) {
            match=true;
            if (precGroup.precisionDiff) { precisionResolved=precGroup; }
          }
        }
        allow=Object.hasOwn(trim.values,key) && !SENSOR_TOTAL.test(key) &&
          !/^(?:最大|系统综合|快充|座位数|车门数|百公里加速|最小离地间隙)/.test(key);
      } else if (key==="前备厢容积(L)") {
        var liters=/^(\d{1,4})(?:L|升)$/i.exec(v);
        if (!liters || Number(liters[1])>2000) { continue; }
        v=liters[1]; allow=true;
        comparable=Number.isFinite(Number(raw)) && !unreported(raw);
        match=comparable && Number(raw)===Number(v);
      } else if (TIRE_SPEC_COLUMNS.has(key)) {
        var size=/^([●○]?)\s*(\d{3}\/\d{2})\s*(Z?R\d{2})(?:\s+\d{2,3}[A-Z])?$/i.exec(v);
        if (!size) { continue; }
        v=size[1]+size[2]+" "+size[3].toUpperCase();
        allow=true;
        match=cleanText(raw).replace(/^●/,"")===cleanText(v).replace(/^●/,"");
      } else if (columnType(key)==="equipment") {
        var marks={"●":"●","○":"○","标配":"●","选配":"○","选装":"○","未配备":"×","不支持":"×","×":"×"};
        if (!Object.hasOwn(marks,v)) { continue; }
        v=marks[v]; match=v===raw || v===marks[raw];
        comparable=/^[●○×]$/.test(raw);
        allow=(v==="●" || v==="○") && !/^[-－—]+$/.test(String(raw).trim()) &&
          !/手机互联|轮胎|座椅功能|钥匙类型|雷达数量/.test(key);
      } else {
        if (flagSymbol(v)) { continue; }
        match=cleanText(raw)===cleanText(v);
        if (!match && isPrecisionEligibleColumn(key) && !unreported(raw)) {
          var genOfficial=parsePrecisionScalar(key,v);
          var genCandidates=prior?.facts?.length ? prior.facts :
            [raw].concat((row[AUDIT]?.rawPrecision?.get(key) || []).filter(s=>Boolean(parsePrecisionScalar(key,s))));
          var genParsed=genOfficial ? genCandidates.map(r=>extractFactPrecisionScalar(key,r)) : [];
          var genSameCycle=Boolean(genOfficial) && genParsed.length>0 && genParsed.every(Boolean) &&
            genParsed.every(p=>p.cycle===genOfficial.cycle);
          if (genSameCycle) {
            comparable=true;
            var genGroup=resolvePrecisionGroup(key,v,genCandidates);
            if (genGroup) {
              match=true;
              if (genGroup.precisionDiff) { precisionResolved=genGroup; }
            }
          }
        }
        allow=OFFICIAL_TEXT.has(key) && Object.hasOwn(trim.values,key) &&
          !/[|,，/、○●]|选配|选装|不支持/.test(v);
      }
      var outcome=CarsCore.readingOutcome({missing:unreported(raw),equal:match,
        comparable,allowFill:fill && allow});
      if (!outcome) { continue; }
      var agrees=outcome==="matched", restore=outcome==="filled";
      var detail=trim.diameter && key===RADIUS ? "官网最小转弯直径 "+trim.diameter+" m，折算半径 "+v+" m" :
        "官网 "+key+" "+v;
      var status=agrees ? "一致" : restore ? "补齐" : "差异待核";
      panel.checks.set(key,{status,value:v,outcome});
      if (restore) { row[key]=v; }
      else if (agrees && precisionResolved && precisionResolved.finest &&
               precisionResolved.finest!==String(raw).trim()) {
        row[key]=precisionResolved.finest;
      }
      var facts=prior?.facts || [];
      if (!facts.length && !restore) {
        var names=FIELD_PROVIDERS.filter((s,i)=>row[AUDIT].origins?.[i]?.includes(key));
        if (!names.length) { names=["历史记录"]; }
        facts=names.map(source=>({source,text:String(raw),raw:String(raw)}));
      }
      var note=prior || {column:key,facts};
      note.facts=facts;
      note.panelStatus=status;
      note.official={url:panel.url,digest:doc.sha256,trimVerified:true,value:v,exact:!!(trim.year || doc.year),
        date:new Date(doc.checked*1000).toISOString().slice(0,10),
        comparison:doc.series+" "+trim.name+" · "+detail+
          (precisionResolved ? "（精度核对一致）" : "")+" · "+status+
          (!doc.year && !trim.year ? "（官网未标年款）" : "")};
      note.status=agrees || restore ? "车企核实" : "差异待核";
      if (restore) { note.resolution={kind:"official-backfill",value:v,previous:""}; }
      else if (agrees && precisionResolved) {
        note.resolution={kind:"precision",value:precisionResolved.finest,previous:String(raw)};
      } else if (!agrees && note.resolution?.kind==="precision") {
        delete note.resolution;
      }
      notes.set(key,note);
    }
  }

  function manufacturerTable(details,row) {
    var panel=row[OEM_PANEL];
    if (!panel) { return; }
    // Keep ordinary supplementary specifications searchable. The primary
    // view already holds matches, and disputes appear in the review list.
    const entries=panel.entries.filter(entry=>{
      const keys=panel.entryColumns?.get(entry);
      if (!keys?.size) return true;
      return !Array.from(keys).every(key=>{
        const outcome=panel.checks.get(key)?.outcome;
        return outcome==="matched" || outcome==="differences";
      });
    });
    if (!entries.length) return;
    const header=[];
    if (!panel.doc.year && !panel.trim.year) {
      const scope=document.createElement("small");
      scope.textContent="官网未标年款";
      header.push(scope);
    }
    details.appendChild(CarsCore.specificationDetails(document,entries,{
      caption:(panel.trim.highlights ? "车企配置亮点" : "车企配置表")+" · "+entries.length+" 项",
      header,label:"查找车企原表项目",placeholder:"搜索车企项目或参数值",normalize:cleanText
    }));
  }

  function applyManufacturerEvidence(rows, feed) {
    var index = makerIndex(feed, Date.now() / 1000);
    if (!index.size) { return 0; }
    var candidates = new Map(), applied = 0;
    rows.forEach(function (row) {
      var item = makerCandidate(row, index);
      if (!item) { return; }
      if (!candidates.has(item)) { candidates.set(item, []); }
      candidates.get(item).push(row);
    });
    candidates.forEach(function (matched, item) {
      var exact = Boolean(item.scope.year);
      if (exact && matched.length !== 1) { return; }
      matched.forEach(function (row) {
        var values = Object.assign({}, item.rule.values);
        if (!values["三电系统质保"] && values["电池组质保"] && values["电驱系统质保"] && values["电控系统质保"]) {
          values["三电系统质保"] = "按部件区分，见电池组、电驱及电控";
        }
        Object.keys(values).forEach(function (column) {
          var value = values[column];
          var suffix = item.scope.qualification || "";
          rememberSpecification(row,column,value,{url:item.url,digest:item.digest,date:item.date,
            value:value + suffix,trimVerified:exact && !suffix},exact);
          applied++;
        });
      });
    });
    return applied;
  }

  var makerFeeds = [
    ["GitHub", "https://cars.jiucai.eu.org/oem-verified.json"],
    ["Cloudflare", "https://cars2.jiucai.eu.org/api/oem"],
    ["Vercel", "https://crawl-cars-jiucai.vercel.app/api/oem"]
  ];

  function combineMakerFeeds(feeds, now) {
    var pool = new Map();
    var available = new Set();
    var changes = new Map();
    feeds.forEach(function (item) {
      var feed = item.data;
      if (!feed || feed.version !== 1 || !Number.isInteger(feed.checked) ||
          feed.checked > now + 300 || now - feed.checked > 7 * 86400 ||
          !Array.isArray(feed.documents) || feed.documents.length > 5) { return; }
      Object.entries(feed.pending || {}).forEach(function (pair) {
        if (["table_changed", "document_changed", "ValueError", "IndexError"].includes(pair[1])) {
          changes.set(pair[0], Math.max(changes.get(pair[0]) || 0, feed.checked));
        }
      });
      feed.documents.forEach(function (doc) {
        if (!doc) { return; }
        var valid = makerIndex({version:1,checked:feed.checked,documents:[doc]}, now);
        var size = 0;
        valid.forEach(function (rules) { size += rules.length; });
        if (!size || size !== doc.rules.length) { return; }
        if (!pool.has(doc.id)) { pool.set(doc.id, []); }
        pool.get(doc.id).push({doc:doc, checked:feed.checked, provider:item.name});
        available.add(item.name);
      });
    });
    var documents = [], disputed = [];
    pool.forEach(function (records, id) {
      var active = records.filter(function (r) { return r.provider !== "本地快照"; });
      var chosen = (active.length ? active : records).sort(function (a,b) { return b.checked - a.checked; });
      var latest = chosen[0];
      // Compare extracted claims, not HTML fingerprints (dynamic wrappers change).
      function signature(r) {
        return JSON.stringify(r.doc.rules.map(function (rule) {
          return JSON.stringify([rule.series, rule.year, rule.variant, rule.price, rule.energy,
            Object.entries(rule.values).sort()]);
        }).sort());
      }
      if ((changes.get(id) || 0) >= latest.checked ||
          chosen.some(function (r) { return signature(r) !== signature(latest); })) {
        disputed.push(id);
        return;
      }
      documents.push(Object.assign({}, latest.doc, {checked:latest.checked, provider:latest.provider}));
    });
    return {version:1, documents:documents, disputed:disputed, available:Array.from(available),
      checked:documents.reduce(function (oldest, doc) { return Math.min(oldest, doc.checked); }, Math.floor(now))};
  }

  var heldFeeds = new Set();

  function loadMakerFeed() {
    var entries = [["本地快照", "oem-snapshot.json"]].concat(makerFeeds);
    if (typeof window.setTimeout !== "function" || typeof AbortController !== "function") {
      return fetchJson("oem-snapshot.json").catch(function () { return null; });
    }
    var reads = entries.map(function (entry) {
      if (heldFeeds.has(entry[0])) { return null; }
      var controller = new AbortController();
      // Allow for a cold edge verification. Vehicle data downloads in parallel.
      var deadline = window.setTimeout(function () { controller.abort(); }, 15000);
      return fetch(entry[1], {credentials:"omit", referrerPolicy:"no-referrer", redirect:"error",
        signal:controller.signal}).then(function (r) {
        if ([401, 402, 403, 451].includes(r.status)) { heldFeeds.add(entry[0]); }
        if (!r.ok) { return null; }
        return r.json();
      }).then(function (data) { return {name:entry[0],data:data}; })
        .catch(function () { return null; }).finally(function () { window.clearTimeout(deadline); });
    });
    return Promise.all(reads).then(function (results) {
      return combineMakerFeeds(results.filter(Boolean), Date.now()/1000);
    });
  }

  function flagged(note) {
    return note && (note.status === "冲突" || note.status === "差异待核");
  }

  var MIIT_LABELS="https://yhgscx.miit.gov.cn/fuel-consumption-web/";
  var DECLARATION_LINK="https://app.sheitc.sh.gov.cn/res_base/sheitc_gov_cn_www/upload/cars/327133d66dd011f088c8fa163e8825cc.pdf#page=2";
  var IM_MANUAL="https://www.immotors.com/website/manual?type=l7m2&articleBookId=25";

  function datedRecords(feed) {
    if (!feed || feed.version!==1 || !Array.isArray(feed.records) || feed.records.length>5000 ||
        typeof feed.observedOn!=="string" || !/^20\d\d-\d\d-\d\d$/.test(feed.observedOn) ||
        !(Date.parse(feed.observedOn)<=Date.now())) { return []; }
    return feed.records;
  }

  function evidenceReference(note,text,urls) {
    note.checks=Array.from(new Set([...(note.checks || []),text]));
    note.checkLinks=Array.from(new Set([...(note.checkLinks || []),...urls]));
  }

  function checkedReading(row,note,status,value,lines) {
    note.resolution={kind:"cross-check",previous:row[note.column],priorStatus:note.status,value};
    note.status=status;
    note.presentation=lines || [value];
    row[note.column]=value;
  }

  function openDispute(notes,key) {
    var note=notes.get(key);
    return flagged(note) && !note.official && !note.alternatives && note.facts?.length ? note : null;
  }

  // A numbered energy label binds one test configuration. Never derive an
  // angle, height or installed equipment from consumption or mass alone.
  function labelIndex(feed) {
    var index=new Map(), numbers=new Set();
    for (var item of datedRecords(feed)) {
      if (!item || typeof item.power!=="string" || typeof item.issued!=="string" ||
          !/^[A-Z0-9_-]{3,40}$/.test(item.model) || !/^[A-Z]{1,5}\d{5,32}$/.test(item.number) ||
          numbers.has(item.number) || !/^[a-f0-9]{64}$/.test(item.sha256) ||
          typeof item.series!=="string" || typeof item.brand!=="string" || !item.brand.endsWith("牌") ||
          !/^20\d\d-\d\d-\d\d$/.test(item.issued) || !(Date.parse(item.issued)<=Date.parse(feed.observedOn)) ||
          !/^\d{3,4}$/.test(item.rangeKm) || !/^\d{1,4}(?:\.\d+)?(?:\/\d{1,4}(?:\.\d+)?)*$/.test(item.power) ||
          !officialScalar("整备质量(kg)",item.curb) || !officialScalar("满载质量(kg)",item.gross) ||
          Number(item.gross)<=Number(item.curb) || !/^\d{1,2}(?:\.\d+)?$/.test(item.consumption) ||
          Number(item.consumption)<=0) { return new Map(); }
      numbers.add(item.number);
      var brand=item.brand.slice(0,-1), name=item.series.split("、")[0];
      var key=cleanText(name.startsWith(brand)?name:brand+name)+"|"+item.rangeKm;
      // Some makes include a sub-brand in the sales name (吉利 / 银河).
      if (brand==="吉利" && name.startsWith("银河")) { key=cleanText(name)+"|"+item.rangeKm; }
      if (!index.has(key)) { index.set(key,[]); }
      index.get(key).push(item);
    }
    return index;
  }

  function matchingLabels(row,index) {
    var notes=row[AUDIT].notes;
    var range=/^CLTC:(\d{3,4})$/.exec(row["纯电续航(km)"]);
    if (!range || skuEnergy(row)!=="纯电动" ||
        ["纯电续航(km)","能源类型","电动机总功率(kW)","驱动方式","驱动电机数","前电动机最大功率(kW)",
         "后电动机最大功率(kW)"].some(col=>flagged(notes.get(col)))) { return []; }
    var pool=index.get(cleanText(row["车系"])+"|"+range[1]) || [];
    return pool.filter(function (item) {
      var brand=item.brand.slice(0,-1);
      if (![brand,brand+"汽车",brand==="吉利"?"吉利银河":brand].includes(row["品牌"]) ||
          !(Math.abs(Number(modelYear(row))-Number(item.issued.slice(0,4)))<=1)) { return false; }
      var powers=item.power.split("/").map(Number);
      if (powers.reduce((s,v)=>s+v,0)!==Number(row["电动机总功率(kW)"])) { return false; }
      if (powers.length===2) {
        return row["驱动电机数"]==="双电机" && /四驱/.test(row["驱动方式"]) &&
          powers[0]===Number(row["前电动机最大功率(kW)"]) && powers[1]===Number(row["后电动机最大功率(kW)"]);
      }
      var front=/前驱/.test(row["驱动方式"]);
      return powers.length===1 && row["驱动电机数"]==="单电机" && front!==/后驱/.test(row["驱动方式"]) &&
        !/四驱/.test(row["驱动方式"]) && !/[1-9]/.test(row[front?"后电动机最大功率(kW)":"前电动机最大功率(kW)"] || "") &&
        powers[0]===Number(row[front?"前电动机最大功率(kW)":"后电动机最大功率(kW)"]);
    });
  }

  function salesMass(row) {
    var refs=state.energyLabels?.sales;
    if (!Array.isArray(refs) || refs.length>1000) { return null; }
    var edition=cleanText(row["车型名称"]).replace(/^20\d\d款/,"").replace(/^\d{3,4}km/,"");
    var capacity=row["电池能量(kWh)"], series=cleanText(row["车系"]);
    if (!edition || !/^\d{2,3}(?:\.\d+)?$/.test(capacity)) { return null; }
    var suffix=/(\d+(?:\.\d+)?)kwh$/.exec(edition);
    if (suffix && Number(suffix[1])!==Number(capacity)) { return null; }
    if (suffix) { edition=edition.slice(0,-suffix[0].length); }
    var names=[series,series.replace(/^极氪/,"zeekr")].map(n=>n+modelYear(row)+"款");
    var matches=refs.filter(function (ref) {
      if (!ref || typeof ref.name!=="string" || /[\uD800-\uDFFF]/.test(ref.name) ||
          !/^[0-9a-f]{64}$/.test(ref.sha256) ||
          !/^\d{3,4}$/.test(ref.curb) || !/^88\.186\.1\/CPP\.V\.[A-Z0-9]+\.[A-Z0-9]+$/.test(ref.number) ||
          ref.url!=="https://www.auto-cpp.com/Publicity/Index?search="+encodeURIComponent(ref.name).replace(/%20/g,"+")) { return false; }
      return names.some(prefix=>[prefix+capacity+"kwh"+edition,prefix+edition+capacity+"kwh"].includes(cleanText(ref.name)));
    });
    return matches.length===1 ? matches[0] : null;
  }

  function reconcileLabelMeasurements(row, labels, manualModel) {
    if (!labels.length) { return; }
    var notes=row[AUDIT].notes, curb="整备质量(kg)", gross="满载质量(kg)";
    var identifiers=labels.map(e=>e.model+" / "+e.number).join("、");
    var pairs=Array.from(new Set(labels.map(x=>x.curb+"/"+x.gross)));
    var special=/限量|定制|纪念|特别版|特别款|奇境版|联名/.test(row["车型名称"]);
    var links=[MIIT_LABELS];
    if (manualModel) {
      if (!labels.every(e=>e.model===manualModel.code) ||
          !pairs.every(p=>manualModel.massPairs.some(v=>v.join("/")===p))) { return; }
      pairs=Array.from(new Set(manualModel.massPairs.map(v=>v.join("/"))));
      links.push(IM_MANUAL,DECLARATION_LINK);
    }
    var massText="整备/满载质量（kg）"+pairs.join(" 或 ")+"。工信部能耗标识 "+identifiers;
    var sales=salesMass(row);
    if (sales) {
      links.push(sales.url);
      massText+="。中汽碳同销售款公示 "+sales.number+" 为 "+sales.curb+" kg，未绑定公告型号";
    }
    if (pairs.every(pair=>pair!==row[curb]+"/"+row[gross])) {
      for (var dimension of ["高(mm)","长x宽x高(mm)"]) {
        var sizeNote=openDispute(notes,dimension);
        if (sizeNote && ![curb,gross].some(k=>flagged(notes.get(k))) && row[curb] && row[gross]) {
          evidenceReference(sizeNote,massText+"。当前质量组合不符，需复查版本和悬架，不能据此推断车高。",links);
        }
      }
    }
    var massDispute=[curb,gross].some(k=>flagged(notes.get(k)));
    if (massDispute) {
      for (var field of [curb,gross]) {
        var entry=openDispute(notes,field);
        if (entry) { evidenceReference(entry,massText+(special?"。特别版与备案未唯一对应，保留各读数。":"。"),links); }
      }
      // Require an observed pair, never splice two providers' conflicting halves.
      if (special || (row[TRIM_PROOF]?.manual && !manualModel) ||
          (sales && !pairs.some(p=>p.split("/")[0]===sales.curb)) ||
          [curb,gross].some(k=>flagged(notes.get(k)) && !openDispute(notes,k))) { return; }
      var matches=pairs.filter(function (pair) {
        var values=pair.split("/");
        return ["汽车之家","懂车帝","易车"].some(source=>[curb,gross].every(function (col,i) {
          var note=openDispute(notes,col);
          if (!note) { return String(row[col])===values[i]; }
          var readings=note.facts.filter(f=>f.source===source);
          return readings.length && readings.every(f=>String(f.text)===values[i]);
        }));
      });
      if (matches.length!==1 || (sales && matches[0].split("/")[0]!==sales.curb) ||
          [curb,gross].some(col=>openDispute(notes,col)?.facts.some(f=>!/^\d{3,4}$/.test(f.text)))) { return; }
      [curb,gross].forEach(function (col,i) {
        var note=openDispute(notes,col);
        if (!note) { return; }
        var allowed=new Set(pairs.map(pair=>pair.split("/")[i]));
        note.differingSources=Array.from(new Set(note.facts.filter(f=>/^(懂车帝|易车|汽车之家)$/.test(f.source) &&
          !allowed.has(String(f.text))).map(f=>f.source)));
        checkedReading(row,note,manualModel?"手册与公告型号已核对":"能耗标识质量组合已核对",matches[0].split("/")[i]);
      });
      return;
    }
    var usage=openDispute(notes,ENERGY_USE);
    if (usage && !special && pairs.length===1 && pairs[0]===row[curb]+"/"+row[gross] &&
        usage.facts.every(f=>/^\d+(?:\.\d+)?$/.test(f.text)) &&
        labels.every(x=>x.consumption===labels[0].consumption)) {
      var value=labels[0].consumption;
      if (!usage.facts.some(f=>Number(f.text)===Number(value))) { return; }
      usage.differingSources=Array.from(new Set(usage.facts.filter(f=>/^(懂车帝|易车|汽车之家)$/.test(f.source) &&
        Number(f.text)!==Number(value)).map(f=>f.source)));
      evidenceReference(usage,"工信部能耗标识 "+identifiers+"，同续航、功率及质量的标识电耗为 "+value+" kWh/100km。",links);
      checkedReading(row,usage,"采用标识电耗",value);
    }
  }

  function manualForTrim(row,proof,labels) {
    var doc=proof?.manual;
    if (!doc || doc.url!==IM_MANUAL || !/^[0-9a-f]{64}$/.test(doc.sha256) ||
        doc.year!==modelYear(row) || doc.series!==row["车系"] ||
        !Array.isArray(doc.models) || !labels.length || doc.models.length>30) { return null; }
    var capacity=Number(row["电池能量(kWh)"]);
    if (!capacity || (row["电池容量(kWh)"] && Number(row["电池容量(kWh)"])!==capacity) ||
        ["电池能量(kWh)","电池容量(kWh)"].some(k=>flagged(row[AUDIT].notes.get(k)))) { return null; }
    var found=doc.models.filter(m=>m && m.rangeKm===labels[0].rangeKm && Number(m.batteryKWh)===capacity);
    var m=found[0];
    if (found.length!==1 || m.bindingUrl!==DECLARATION_LINK || !Number.isInteger(m.bindingRow) ||
        !labels.every(e=>e.model===m.code) || !Array.isArray(m.massPairs) || !m.massPairs.length ||
        !m.massPairs.every(v=>Array.isArray(v) && v.length===2 && v.every(x=>/^\d{3,4}$/.test(x)) &&
          Number(v[0])<Number(v[1]))) { return null; }
    var voice=openDispute(row[AUDIT].notes,"语音助手唤醒词");
    if (voice && doc.customizable===true && /^[a-zA-Z\u4e00-\u9fff，, ]{2,30}$/.test(doc.wakeWord)) {
      var canonical=v=>cleanText(v).replace(/[，,]/g,"").replace(/^(?:哈喽|哈啰)/,"hello");
      var hits=voice.facts.filter(f=>canonical(f.text)===canonical(doc.wakeWord));
      if (hits.length) {
        evidenceReference(voice,"手册列出的唤醒词可自定义，其他记录不一定是出厂口令。",[doc.url]);
        checkedReading(row,voice,"采用手册唤醒词",doc.wakeWord,[doc.wakeWord+"（可自定义）"]);
      }
    }
    return m;
  }

  function catalogueDisputes(row,proof) {
    if (!proof) { return; }
    var notes=row[AUDIT].notes, audio=openDispute(notes,"扬声器数量");
    var units=proof.trim.values["声学单元数量"];
    if (audio && /^[1-9]\d?$/.test(units)) {
      evidenceReference(audio,"官网列出 "+units+" 个声学单元，未将声学单元数等同于扬声器数量。",[proof.url]);
    }
    var adas=notes.get("辅助驾驶系统"), gen=proof.generation;
    var level=proof.trim.values["辅助驾驶系统"];
    if (!flagged(adas) || adas.alternatives || !adas.official?.trimVerified ||
        adas.official.value!==level || adas.official.url!==proof.url ||
        !gen || !/^[a-f0-9]{64}$/.test(gen.sha256) ||
        !/^https:\/\/www\.avatr\.com\/\d{2}$/.test(gen.url) ||
        proof.url!=="https://www.avatr.com/configuration?car="+gen.url.slice(-2) ||
        !/^华为乾[崑坤]ADS(?:Max|SE|Pro|Ultra)$/.test(level) ||
        !/^华为乾[崑坤]ADS\d{1,2}(?:\.\d+)?$/.test(gen.value)) { return; }
    var key=v=>cleanText(v).replace("智驾","").replace("坤","崑");
    var items=new Set(adas.facts.map(f=>key(f.text)));
    if (items.size!==2 || !items.has(key(level)) || !items.has(key(gen.value))) { return; }
    adas.official.comparison="配置等级与产品页所述系统代际分开显示，未推定已安装的软件版本。";
    evidenceReference(adas,adas.official.comparison,[gen.url]);
    checkedReading(row,adas,"按等级和代际分列",level,["车款配置："+level,"车系代际："+gen.value]);
  }

  function sourceIndex(feed) {
    var index=new Map();
    for (var item of datedRecords(feed)) {
      if (!item || !["汽车之家","懂车帝"].includes(item.source) || !/^[1-9]\d{0,11}$/.test(item.id) ||
          !/^[1-9]\d{0,11}$/.test(item.seriesId) || !/^[0-9a-f]{64}$/.test(item.sha256) ||
          !item.readings || typeof item.name!=="string" || !item.name || !/^\d+(\.\d+)?$/.test(item.price)) { return new Map(); }
      var url=item.source==="懂车帝" ?
        "https://www.dongchedi.com/motor/car_page/v4/get_entity_json/?car_id_list="+item.id :
        "https://car-web-api.autohome.com.cn/car/param/getParamConf?mode=1&site=1&seriesid="+item.seriesId;
      if (item.url!==url) { return new Map(); }
      var id=item.source+"|"+item.id;
      index.set(id,index.has(id) ? null : item);
    }
    return index;
  }

  function reconcileProviderReadings(row,proof,source,stamp) {
    var notes=row[AUDIT].notes;
    if (flagged(notes.get("官方指导价"))) { return; }
    var links=row[SKU_SOURCE_LINKS] || [], pair=[];
    for (var link of links) {
      var input=source.get(link.source+"|"+link.id);
      if (!input || !atomicSources(row["数据来源"]).includes(input.source) ||
          input.series!==row["车系"] || input.year!==modelYear(row) ||
          priceSegment(row["官方指导价"])!==priceSegment(input.price)) { continue; }
      var identity=makerTrimKey(input.series,input.name,input.price);
      if (identity!==makerTrimKey(row["车系"],row["车型名称"],row["官方指导价"])) {
        // The same linked trim may be displayed as range + drive + grade.
        var pack=/^(.+版)(\d+(?:\.\d+)?)kwh$/.exec(cleanText(input.name));
        var distance=/^CLTC:(\d+)$/.exec(row["纯电续航(km)"]);
        if (!pack || !distance || Number(row["电池能量(kWh)"])!==Number(pack[2]) ||
            cleanText(row["车型名称"])!==input.year+"款"+distance[1]+"km"+pack[1]) { continue; }
      }
      pair.push(input);
    }
    var ah=pair.filter(x=>x.source==="汽车之家"), dcd=pair.filter(x=>x.source==="懂车帝");
    if (ah.length!==1) { return; }
    var primary=ah[0], entry=openDispute(notes,ENTRY_SCOPE), keyless=primary.readings["无钥匙进入功能"];
    if (entry && keyless?.graded===true && Array.isArray(keyless.optional) &&
        [keyless.standard,...keyless.optional].every(v=>ENTRY_NAMES.has(v))) {
      var marks=["● "+keyless.standard,...keyless.optional.map(s=>"○ "+s)];
      evidenceReference(entry,"汽车之家原表（"+stamp+"）："+marks.join("，")+"。与其他来源的门位或标选仍有差异。",[primary.url]);
    }
    if (!proof?.trim.driverFeatures || !/^https:\/\/www\.xiaopeng\.com\//.test(proof.url) ||
        dcd.length!==1 || pair.length!==2 || links.length!==2 || primary.name!==dcd[0].name ||
        cleanText(proof.trim.name)!==cleanText(primary.name)) { return; }
    var features=proof.trim.driverFeatures;
    for (var field of ["车内摄像头数量","毫米波雷达数量","辅助驾驶系统"]) {
      var column=field==="辅助驾驶系统"?field:field+"(个)";
      var note=openDispute(notes,column), report=primary.readings[field], peer=dcd[0].readings[field];
      if (!note || report?.graded!==true || typeof report.standard!=="string" || !Array.isArray(report.optional) ||
          !note.facts.every(f=>f.source==="来源未细分") || note.sensorGrades ||
          (note.trimReadings || []).some(r=>r.standard!==report.standard || r.optional.length)) { continue; }
      var choice=report.standard, values=new Set(note.facts.map(f=>String(f.text).replace(/个$/,"")));
      if (!values.has(choice) || values.size!==2) { continue; }
      if (field==="车内摄像头数量") {
        if (features.DSM!=="●" || features.OMS!=="○" || peer || !/^[1-9]\d?$/.test(choice) ||
            report.optional.length!==1 || !/^[1-9]\d?$/.test(report.optional[0]) ||
            Number(report.optional[0])!==Number(choice)+1 || !values.has(report.optional[0])) { continue; }
        note.namedOptions=true;
        evidenceReference(note,"官网 DSM 标配，OMS 随升级包选装；具体数量按汽车之家车款标选记录（"+stamp+"）。",[proof.url,primary.url]);
        checkedReading(row,note,"标配和选装分列",[choice,report.optional[0]].join("|"),["● "+choice,"○ "+report.optional[0]]);
      } else {
        if (!peer || peer.standard!==choice || report.optional.length || !Array.isArray(peer.optional) ||
            peer.optional.length || (!/^[1-9]\d?$/.test(report.standard) && field!=="辅助驾驶系统")) { continue; }
        var display=choice, lines=[choice];
        if (field==="辅助驾驶系统") {
          if (features.NGP!=="●" || choice!=="XNGP" || !values.has("XPILOT")) { continue; }
          display="小鹏图灵AI智驾（NGP）";
          lines=[display,"平台名称："+choice];
        } else if (![...values].every(v=>/^[1-9]\d?$/.test(v))) { continue; }
        evidenceReference(note,"两平台同一车款于 "+stamp+" 均列 "+choice+"；未署名的历史值不归责给任何一家。",[primary.url,dcd[0].url,proof.url]);
        checkedReading(row,note,"同款双源已复核",display,lines);
      }
    }
  }

  function reconcileVerifiedDisputes(rows) {
    var catalog=labelIndex(state.energyLabels), providers=sourceIndex(state.trimObservations);
    for (var row of rows) {
      var proof=row[TRIM_PROOF], notes=row[AUDIT].notes;
      if (![...notes.values()].some(flagged)) { continue; }
      var labels=matchingLabels(row,catalog);
      var manual=manualForTrim(row,proof,labels);
      reconcileLabelMeasurements(row,labels,manual);
      catalogueDisputes(row,proof);
      reconcileProviderReadings(row,proof,providers,state.trimObservations?.observedOn);
      var warranty=openDispute(notes,"整车质保"), owner=row[OWNER_TERMS["整车质保"]];
      if (warranty && owner && warranty.facts.some(f=>f.text===owner)) {
        evidenceReference(warranty,"首任车主单列 "+owner+"，与一方整车期限相同，不能推定所有车主同享。",[]);
      }
    }
  }

  function differenceReason(column,note) {
    if (note.alternatives?.length) { return "厂家资料存在不同读数，需先确定适用版本。"; }
    if (note.official && !note.official.trimVerified) { return "官网有同名配置，年款或版本尚未核实。"; }
    if (note.trimReadings?.some(t=>t.optional?.length) || note.sensorGrades ||
        (note.facts || []).some(f=>/[○◯]|选配|选装/.test(f.text))) {
      return "存在选装或不同配置等级，需核对具体选装包。";
    }
    if (column==="扬声器数量") { return "需核对标配音响、可选音响包和扬声器计数范围。"; }
    if (SENSOR_TOTAL.test(column)) { return "需核对传感器位置、数量和选装版本，配置符号不等于数量。"; }
    if (/质保|保修/.test(column)) { return "需核对整车或部件、首任车主权益和里程限制。"; }
    if (/车载智能|驾驶系统|驾驶芯片|算力/.test(column)) { return "需核对座舱与辅助驾驶的用途、硬件型号和软件版本。"; }
    if (/质量|轮距|接近角|离去角|高\(mm\)|长x宽x高/.test(column)) { return "需核对车身、轮胎、悬架及载荷条件。"; }
    if (/屏幕尺寸|摄像头/.test(column)) { return "需核对部件位置和计量范围。"; }
    if (/功率|扭矩|马力/.test(column)) { return "需区分发动机、单轴电机与整车系统输出。"; }
    if (column===ENERGY_USE || CYCLE_MEASUREMENT_COLUMNS.has(column)) { return "请对照工况和测试条件。"; }
    return "尚无同款同口径的厂家读数可定夺，保留各方原值。";
  }

  function skuReviews(row) {
    const audit=row[AUDIT], records=new Map();
    if (!audit) return [];
    audit.notes.forEach((note,column)=>{
      if (flagged(note)) records.set(column,{column,note,outcome:"conflict"});
    });
    // The same discrepancy can be known both as a raw field and as a
    // filter capability. Keep one field count and preserve its source links.
    for (const id of audit.capabilities?.keys() || []) {
      const check=capabilityVerdict(row,id);
      if (check?.status!=="冲突" || (id==="bev_heat_pump" && energyClassOf(row["能源类型"])!=="bev")) continue;
      const column=FILTER_FEATURES[id] || id;
      // A capability can add scoped reports from generic equipment fields
      // even when its own column already has a dispute.
      const record=records.get(column) || {column,outcome:"conflict"};
      record.check=check;
      records.set(column,record);
    }
    return records.values();
  }

  function sourceAnchor(url,text) {
    const anchor=document.createElement("a");
    anchor.href=url;
    anchor.target="_blank";
    anchor.rel="noopener noreferrer";
    anchor.textContent=text;
    return anchor;
  }

  function skuReferences(row,links) {
    const seen=new Set(links.map(link=>link.url));
    const items=[];
    function add(url,title) {
      if (!url || seen.has(url) || !/^https?:\/\//i.test(url)) return;
      seen.add(url);
      items.push(sourceAnchor(url,title));
    }
    const panel=row[OEM_PANEL], proof=row[TRIM_PROOF];
    if (panel) add(panel.url,(panel.doc.id.startsWith("lp:") ? "官网选择"+panel.doc.title : panel.doc.series)+
      " "+panel.trim.name+" · 查看车企原文");
    row[AUDIT]?.notes.forEach((note,column)=>{
      for (const url of note.checkLinks || []) {
        add(url,url===MIIT_LABELS?"工信部能耗标识":url===IM_MANUAL?"用户手册":url===DECLARATION_LINK?"车型目录":
          url.startsWith("https://price.pcauto.com.cn/")?"太平洋汽车原表":
          url.includes("autohome.com.cn")?"汽车之家原表":url.includes("dongchedi.com")?"懂车帝原表":
          url.startsWith("https://www.auto-cpp.com/")?"中汽碳公示":"厂家原文");
      }
      const reference=note.official || note.relatedScreen;
      if (!reference?.url) return;
      const sheet=column===RADIUS && note[RADIUS_SHEET];
      const radiusProof=sheet && reference.trimVerified && sheet.url===reference.url && sheet.digest===reference.digest;
      const fullProof=note.panelStatus && panel?.url===reference.url && panel?.doc.sha256===reference.digest;
      if (radiusProof || fullProof || (proof && (reference.url===proof.url ||
          proof.seriesFacts?.some(f=>f.field===column && f.url===reference.url && f.sha256===reference.digest)))) {
        add(reference.url,"查看厂家原文"+(reference.date ? " · "+reference.date : ""));
      }
    });
    for (const facts of row[AUDIT]?.capabilities?.values() || []) {
      for (const fact of facts) {
        if (fact.proof?.url) add(fact.proof.url,fact.source+" #"+fact.proof.id);
      }
    }
    return items;
  }

  function disputeBlock({column,note,check}) {
    if (check) {
      // Collapse synonyms and repeated aliases for this capability, not
      // the entire equipment text. Keep differing conditions separate.
      const facts=check.facts.filter(f=>f.positive || !(check.appOnly && f.proof?.switchOnly));
      const verdict=f=>f.positive ? f.negative ? "同一记录有分歧" : "支持" : "不支持";
      const groups=CarsCore.detailReadings(facts,{
        identity:verdict,
        scope:f=>f.proof?.scope || column,source:f=>f.source
      });
      const lines=groups.values.map(({first,reports})=>{
        const providers=Array.from(new Set(reports.map(f=>
          METRIC_PROVIDERS.includes(f.source)||f.source==="车企" ? f.source : "待补证")));
        return verdict(first)+"："+providers.join("、")+(first.proof?.scope ? "（"+first.proof.scope+"）" : "");
      });
      // Preserve readings that could not be classified by the capability
      // rules, including a different raw value from the same provider.
      if (note) {
        const raw=[...(note.facts || [])];
        if (note.official?.value!=null) raw.push({source:"官网",text:String(note.official.value)});
        for (const ref of note.alternatives || []) raw.push({source:"官网",text:String(ref.value)});
        const additional=new Set();
        for (const f of raw) {
          const text=f.text || f.raw;
          if (!text) continue;
          const provider=f.source==="官网" ? "车企" : f.source;
          if (check.facts.some(v=>v.source===provider && (v.text===text ||
              factKey(column,v.text)===factKey(column,text)))) continue;
          additional.add(f.source+"："+text);
        }
        lines.push(...additional);
      }
      return CarsCore.issueBlock(document,column+" · ⚠ 冲突",lines);
    }
    const content=[];
    if (note.facts?.length) {
      const labels=new Map();
      for (const f of note.facts) {
        if (!labels.has(f.source)) labels.set(f.source,new Set());
        labels.get(f.source).add(factKey(column,f.text));
      }
      const multiple=Array.from(labels).filter(([source,values])=>source!=="来源未细分" && source!=="分项" && values.size>1);
      const reason=multiple.length ? multiple.map(([source])=>source).join("、")+"同一来源记录了多个值，需核对版本和选配。" :
        labels.has("来源未细分") ? "部分历史值未保留逐项来源，暂不能判定哪一项准确。" : differenceReason(column,note);
      if (reason) content.push(reason);
    }
    const facts=[...(note.facts || [])];
    if (note.official?.value!=null) facts.push({source:"官网",text:String(note.official.value)});
    for (const ref of note.alternatives || []) facts.push({source:"官网",text:String(ref.value)});
    const readings=CarsCore.detailReadings(facts,{
      identity:f=>factKey(column,f.text || f.raw),scope:()=>column,source:f=>f.source
    });
    const lines=new Set();
    for (const {first,reports} of readings.values) {
      let text=first.text || first.raw;
      if (column==="备胎" && text==="●") text="仅有配置符号";
      else if (ONLY_MARK.test(text)) text=flagSymbol(text)==="○" ? "选配" : "标配";
      const names=Array.from(new Set(reports.map(f=>f.source)));
      lines.add(names.join("、")+"："+text);
    }
    for (const r of note.trimReadings || []) {
      const primary=r.standard==="无备胎" ? r.standard : "● "+r.standard;
      lines.add(r.source+"车款配置："+[primary,...r.optional.map(v=>"○ "+v)].join(" / "));
    }
    if (!lines.size) for (const text of note.presentation || []) lines.add(text);
    if (note.relatedScreen && note.comparison) lines.add(note.comparison);
    if (note.differingSources?.length) lines.add("该口径下读数不符："+note.differingSources.join("、"));
    return CarsCore.issueBlock(document,column+" · ⚠ "+note.status,[...content,...lines]);
  }

  // Pair adjacent short list members. Never split compounds or reorder an
  // option past a longer item. Width is planned with the same rule as layout.
  function compactList(column, text, options) {
    if (!text.includes("\n") || !(isEnumList(column) || STACKED_EQUIPMENT.has(column) || LIST_DISPLAY.has(column) || COLOR_LIST_COLUMNS.has(column)) ||
        /芯片|型号|算力|质保|来源|名称/.test(column) || /(?:汽车之家|懂车帝|易车)[:：]/.test(text)) { return null; }
    var items = text.split("\n");
    var opts = options || {};
    var allowPairTwo = Boolean(opts.allowPairTwo);
    if (items.length < 3 && column !== "导航辅助驾驶" && !(allowPairTwo && items.length === 2)) { return null; }
    var scale = typeof opts.scale === "number" ? opts.scale
      : (isDenseTableValueColumn(column) ? DENSE_TABLE_VALUE_FONT_SCALE : 1);
    return CarsCore.packLines(items,{
      scale,maxCols:opts.maxCols || 2,maxWidth:opts.maxWidth,
      short:value=>value && visualTextWidthPx(value.replace(/^[○●？×]\s*/, "").replace(/[／/]/g, "")) * scale <= 78 && !/[（）()]/.test(value)
    });
  }

  function renderCompactList(td, layout, column) {
    var list = document.createElement("div");
    list.className = "enum-cell-grid";
    var cols = layout.cols || 2;
    if (cols > 2) {
      list.dataset.gridCols = String(cols);
    }
    var prevPartial = false;
    layout.lines.forEach(function (line) {
      line.forEach(function (text, idx) {
        var span = document.createElement("span");
        span.className = "equipment-line" + (line.length === 1 ? " enum-cell-wide" : "") +
          (text.startsWith("○") ? " equipment-optional" : text.startsWith("？") ? " equipment-unknown" : "");
        if (idx === 0 && prevPartial && line.length > 1 && span.style) {
          span.style.gridColumnStart = "1";
        }
        span.textContent = text;
        list.appendChild(span);
      });
      prevPartial = cols > 2 && line.length > 1 && line.length < cols;
    });
    td.appendChild(list);
  }

  // Preserve corroboration for table attribution. Expanded reviews only
  // list unresolved conflicts; the original document stays accessible.
  function officialAgreementSources(column,note) {
    if (!note?.official?.trimVerified || flagged(note) ||
        (note.status!=="车企核实" && !["official","official-backfill"].includes(note.resolution?.kind))) return [];
    var numeric=METRIC_FIELDS.has(column) && measurementPatterns.has(column);
    return Array.from(new Set((note.facts || []).filter(f=>METRIC_PROVIDERS.includes(f.source) &&
      (numeric ? measurementValue(column,f.text)===Number(note.official.value) : note.panelStatus==="一致"))
      .map(f=>f.source)));
  }

  function measurementSource(note) {
    var names=new Set(note.facts.map(f=>f.source).filter(s=>METRIC_PROVIDERS.includes(s)));
    if (!names.size) { return "待补证"; }
    return names.size>1 ? "多源一致" : "单源提供";
  }

  function showFieldSource(td, note, row, column) {
    var role={"NOA城市领航":"city_navigation","前排座椅放平":"front_seat_flat",
      "远程启动":"remote_start","蓝牙/数字钥匙":"bluetooth_key","大灯功能":"auto_headlight",
      "胎压监测系统":"tire_pressure_display","热泵空调":"bev_heat_pump","感应雨刷方式":"rain_sensor_wiper"}[column];
    var signal=role && capabilityVerdict(row,role);
    if (signal?.positive && signal.sources.size) {
      var title=(state.config.conditions||[]).find(c=>c.id===role)?.label || column;
      td.title=[td.title,title+"支持情况 · "+signal.status+" · "+Array.from(signal.sources).join("、")].filter(Boolean).join("\n");
      if (role==="city_navigation") {
        for (const f of signal.facts) {
          td.title+="\n"+[f.source,f.proof?.day,f.label+" "+f.text].filter(Boolean).join(" · ");
        }
      }
      if (!flagged(note) && ["远程启动","热泵空调","感应雨刷方式","NOA城市领航"].includes(column)) {
        td.dataset.fieldSource=signal.negative ? "冲突" : signal.sources.size>1 ? "支持情况一致" : Array.from(signal.sources)[0];
        if (!note?.official && !note?.panelStatus) return;
      }
    }
    if (note?.cabin) {
      const names=note.cabin.sources;
      const summary=flagged(note) ? "冲突" : !names.length ? "待补证" :
        names.length===1 ? names[0] : "多源一致 · "+names.join("、");
      td.title=[td.title,summary,...note.facts.map(f=>f.source+" · "+f.text)].filter(Boolean).join("\n");
      if (!flagged(note)) td.dataset.fieldSource=names.length>1 ? "多源一致" : summary;
      return;
    }
    if (note?.filterAgreement) td.title=[td.title,note.filterAgreement.explanation].filter(Boolean).join("\n");
    if (note?.driveScope) {
      td.title=[td.title,note.comparison,...note.facts.map(f=>f.source+" · "+f.text)].filter(Boolean).join("\n");
      td.dataset.fieldSource="四驱一致";
      return;
    }
    var names=FIELD_PROVIDERS.filter((source,i)=>row[AUDIT]?.origins?.[i].includes(column));
    var confirmed=row[AUDIT]?.profileMatches?.get(column);
    if (confirmed && !flagged(note)) {
      if (note?.previousReadings?.length) {
        td.title=[td.title,"保留来源未细分的旧值 · "+note.previousReadings.join("、")].filter(Boolean).join("\n");
      }
      var verified=new Set(note?.facts?.length ? note.facts.map(f=>f.source).filter(s=>METRIC_PROVIDERS.includes(s)) : names);
      for (var [source,report] of confirmed) {
        verified.add(source);
        td.title=[td.title,source+" #"+report.id+" · "+report.day+" · "+column+" "+report.value].filter(Boolean).join("\n");
      }
      if (note?.official?.trimVerified && note.status==="车企核实") verified.add("车企");
      names=Array.from(verified);
      if (names.length>1) {
        td.dataset.fieldSource="多源一致";
        td.title=[td.title,"多源一致 · "+names.join("、")].filter(Boolean).join("\n");
        return;
      }
    }
    var measure=METRIC_FIELDS.has(column);
    if (measure && note?.facts?.length) {
      names=Array.from(new Set(note.facts.map(f=>f.source).filter(s=>METRIC_PROVIDERS.includes(s))));
    }
    var status="";
    if (flagged(note)) { status=note.status; }
    else if (note?.status==="车企核实" || (note?.official?.trimVerified &&
        ["official","official-backfill"].includes(note.resolution?.kind))) {
      var corroborated=officialAgreementSources(column,note);
      status=corroborated.length ? "多源一致" : "车企核实";
      names=corroborated.length ? corroborated.concat("车企") : [];
    }
    else if (note?.resolution) { return; }
    else if (measure && note?.facts?.length) { status=measurementSource(note); }
    else if (names.length>1) { status="多源一致"; }
    else if (names.length) { status="单源提供"; }
    if (!status) { return; }
    var summary=status+(names.length ? " · "+names.join("、") : "");
    if (status==="待补证") { summary+=" · 历史合并记录没有逐项出处，等待同款参数核对"; }
    td.title=[td.title,summary,...(note?.checks || [])].filter(Boolean).join("\n");
    // Generated text stays outside clipboard, numeric sorting and CSV values.
    if ((measure || note?.panelStatus) && !flagged(note)) {
      td.dataset.fieldSource=status==="单源提供" ? names[0] : status;
    }
    if (signal?.positive && signal.status==="多源一致" && !flagged(note) &&
        ["远程启动","热泵空调","感应雨刷方式"].includes(column)) {
      td.dataset.fieldSource="支持情况一致";
    }
  }

  function renderFactCell(td, text, note, row, column, width, cellMeta) {
    if (text==="-" && TIRE_SPEC_COLUMNS.has(column) && !flagged(note)) {
      var missingSize=document.createElement("span");
      missingSize.className="equipment-status";
      missingSize.textContent="规格待补证";
      missingSize.title="尚未核实这一车款的"+column+"，不借用另一车轴或同系其他配置的规格";
      td.appendChild(missingSize);
      return;
    }
    if (columnType(column)==="equipment" || column===ENTRY) {
      var observation=String(row[column] || "");
      if (/支持|未配备|不支持|[\d.]+元|标配|选[装配]/.test(observation)) { td.title="来源记录 "+observation; }
    } else if (text==="-" && !flagged(note) && gradedEquipment(column) &&
        !INSIDE_RELEASE.includes(column) && column!==ENTRY_SCOPE) {
      // Only show availability as metadata. Do not create a selectable enum member.
      var parts=splitDisplaySegments(row[column]).map(stripSourceSegmentPrefix);
      var marks=new Set(parts.map(flagSymbol));
      if (parts.length && marks.size===1 && (marks.has("●") || marks.has("○"))) {
        var badge=document.createElement("span");
        badge.className="equipment-status"+(marks.has("○") ? " optional" : "");
        badge.textContent=(marks.has("○") ? "选配" : "标配")+(column==="手机互联映射" ? "（协议未注明）" : "");
        badge.title="来源只给出配置状态，未列出具体项目";
        td.appendChild(badge);
        return;
      }
    }
    if (note?.rechecked?.length) {
      td.title=[td.title,...note.rechecked].filter(Boolean).join("\n");
    }
    if (note?.evidence?.length || note?.official || note?.comparison) {
      td.title=[td.title,note.comparison,note.official?.comparison,note.official?.url,...(note.evidence || [])]
        .filter(Boolean).join("\n");
    }
    if (text && text!=="-") { showFieldSource(td,note,row,column); }
    if (column==="导航辅助驾驶" && row[ROAD_FACTS]) {
      var evidence=row[ROAD_FACTS];
      td.title="● 标配　○ 选配　？ 未注明标配或选配　× 不支持"+(evidence.source ? "\n分项依据 "+evidence.source : "");
      if (evidence.conflict) {
        var badge=document.createElement("strong");
        badge.className="fact-warning"; badge.textContent="⚠ 差异待核";
        td.appendChild(badge);
      }
    }
    var isDense = Boolean(cellMeta ? cellMeta.dense : (td.classList && td.classList.contains("col-dense-value")));
    var fontScale = isDense ? DENSE_TABLE_VALUE_FONT_SCALE : 1;
    var gridCols = (cellMeta && cellMeta.gridCols) || 2;
    var allowPairTwo = Boolean(cellMeta && cellMeta.hasGrid);
    var usableW = Math.max(48, (width || 160) - (isDense ? 16 : 14));

    function estimateWrappedLines(str, boxW) {
      var parts = String(str == null ? "" : str).split("\n");
      var total = 0;
      for (var p = 0; p < parts.length; p += 1) {
        total += Math.max(1, Math.ceil((visualTextWidthPx(parts[p]) * fontScale) / boxW));
      }
      return total;
    }

    function denseCellScrollTarget(layout, isConflict, conflictLines) {
      var estLines = 0;
      if (isConflict) {
        estLines = 1;
        for (var ci = 0; ci < conflictLines.length; ci += 1) {
          estLines += estimateWrappedLines(conflictLines[ci], usableW);
        }
      } else if (layout && width >= layout.width) {
        var cols = layout.cols || 2;
        var colW = Math.max(36, (usableW - (cols - 1) * 6) / cols);
        for (var li = 0; li < layout.lines.length; li += 1) {
          var grp = layout.lines[li];
          if (grp.length === 1) {
            estLines += estimateWrappedLines(grp[0], usableW);
          } else {
            var maxH = 1;
            for (var gi = 0; gi < grp.length; gi += 1) {
              var h = estimateWrappedLines(grp[gi], colW);
              if (h > maxH) { maxH = h; }
            }
            estLines += maxH;
          }
        }
      } else {
        estLines = estimateWrappedLines(text, usableW);
      }
      var needsScroll = Boolean(
        estLines >= 4 ||
        (isConflict && estLines >= 3) ||
        (isDense && estLines >= 3 && (String(text || "").indexOf("\n") !== -1 || visualTextWidthPx(String(text || "")) * fontScale > usableW * 2.1))
      );
      if (!needsScroll) { return td; }
      var box = document.createElement("div");
      box.className = "dense-cell-scroll";
      td.appendChild(box);
      return box;
    }
    if (flagged(note) && !(column==="导航辅助驾驶" && row[ROAD_FACTS])) {
      var conflictEntries = [];
      if ((TIRE_SPEC_COLUMNS.has(column) || note.atomicList) && text && text !== "-") {
        conflictEntries = [{ raw: text, rendered: text }];
      } else if (note.presentation) {
        conflictEntries = note.presentation.map(function (line) {
          return { raw: line, rendered: presentEquipment(column, describeAvailability(column, line)) };
        });
      } else {
        var uniqueConflictLines = Array.from(new Set(note.facts.map(function (f) {
          return f.source + "：" + (note.column === "官方指导价" ? normalizePriceText(f.text)
            : note.column === "上市时间" ? displayListingMonths(f.text) : markedEquipment(note.column, f.text, row, f.source));
        })));
        conflictEntries = uniqueConflictLines.map(function (line) {
          return {
            raw: line,
            rendered: presentEquipment(column, describeAvailability(column, layoutCell(note.column, equipmentDisplayText(note.column, line))))
          };
        });
      }
      var target = denseCellScrollTarget(null, true, conflictEntries.map(function (entry) { return entry.rendered; }));
      var label = document.createElement("strong");
      label.className = "fact-warning";
      label.textContent = "⚠ " + note.status;
      target.appendChild(label);
      if ((TIRE_SPEC_COLUMNS.has(column) || note.atomicList) && text && text !== "-") {
        var options = document.createElement("div");
        options.className = "fact-value";
        renderEquipmentText(options, text, column);
        target.appendChild(options);
        return;
      }
      if (note.presentation) {
        conflictEntries.forEach(function (entry) {
          var reading = document.createElement("div");
          reading.className = "fact-value";
          renderEquipmentText(reading, entry.rendered, column);
          target.appendChild(reading);
        });
        return;
      }
      conflictEntries.forEach(function (entry) {
        var div = document.createElement("div");
        div.className = "fact-value";
        if (note.corroborated?.some(f => entry.raw === f.source + "：" + f.text)) {
          div.className += " fact-corroborated";
          div.title = "同版本配置表与该来源一致，保留其他来源差异";
        }
        renderEquipmentText(div, entry.rendered, column);
        target.appendChild(div);
      });
    } else {
      var layout = compactList(column, text, {
        scale: fontScale,
        maxWidth: width || (gridCols === 2 ? 232 : 360),
        maxCols: gridCols,
        allowPairTwo: allowPairTwo
      });
      var container = denseCellScrollTarget(layout, false, []);
      if (layout && width >= layout.width) { renderCompactList(container, layout, column); }
      else { renderEquipmentText(container, text, column); }
    }
  }

  // A combined battery listing has no unique counterpart. Link to the
  // separately identified variants without adding either to SKU_SOURCE_LINKS.
  function batteryVariantReferences(details, row, links) {
    if (links.length !== 1 || links[0].source !== "汽车之家") { return; }
    var rule = reviewedRules("batteryVariantReferences").find(item =>
      item.autohomeId === links[0].id && matchesTrimScope(row, item) && row["车型名称"] === item.name);
    if (!rule || row["电池类型"] !== "三元锂电池 / 三元锂+磷酸铁锂电池") { return; }
    function sameSpec(item) {
      return item["车系"] === rule.series && modelYear(item) === rule.year && skuEnergy(item) === "纯电动" &&
        item["官方指导价"] === rule.price && item["上市时间"] === rule.month &&
        String(item["电动机总功率(kW)"]) === "215" && ["705","CLTC:705"].includes(String(item["纯电续航(km)"]));
    }
    if (!sameSpec(row)) { return; }
    var list = document.createElement("ul");
    list.className = "sku-variant-links";
    for (var variant of rule.variants) {
      var peers = state.rows.filter(item => variant.names.includes(item["车型名称"]) && sameSpec(item) &&
        (item["品牌"] === rule.brand || item["品牌"] === "鸿蒙智行") &&
        String(item["电池类型"]).replace(/电池/g, "").split("+").sort().join("+") ===
          variant.battery.split("+").sort().join("+"));
      var choices = peers.flatMap(item => item[SKU_SOURCE_LINKS] || []);
      for (var source of ["懂车帝", "易车"]) {
        var found = choices.filter(link => link.source === source);
        if (found.length !== 1 || found[0].id !== variant[source]) { continue; }
        var li = document.createElement("li"), link = document.createElement("a");
        link.href = found[0].url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = variant.battery + " · " + source;
        li.appendChild(link);
        list.appendChild(li);
      }
    }
    if (list.children.length) {
      var note = document.createElement("small");
      note.textContent = "汽车之家合列两种电池。以下按版本列出，仅供对照。";
      details.appendChild(note);
      details.appendChild(list);
    }
  }

  function skuDetails(row, title) {
    const summary=document.createElement("summary");
    renderEquipmentText(summary,title);
    let links;
    return CarsCore.variantDetails(document,{
      summary, records:skuReviews(row), describeCount:n=>"⚠ "+n+" 项待核", renderIssue:disputeBlock,
      sources:()=>{
        links=row[SKU_SOURCE_LINKS] || skuSourceLinks(row);
        const available=new Set(links.map(link=>link.source));
        const nodes=links.map(link=>sourceAnchor(link.url,link.source+" · 车款参数"));
        for (const name of atomicSources(row["数据来源"])) {
          if (available.has(name)) continue;
          const missing=document.createElement("span");
          missing.textContent=name+" · 暂无可确认的车款链接";
          nodes.push(missing);
        }
        if (!nodes.length) {
          const empty=document.createElement("span");
          empty.textContent="暂无可确认的来源车款链接";
          nodes.push(empty);
        }
        return nodes;
      },
      extra:details=>{
        batteryVariantReferences(details,row,links);
        const references=skuReferences(row,links);
        if (references.length) {
          const list=document.createElement("ul");
          list.className="sku-variant-links sku-reference-links";
          for (const ref of references) {
            const item=document.createElement("li");
            item.appendChild(ref);
            list.appendChild(item);
          }
          details.appendChild(list);
        }
        manufacturerTable(details,row);
      }
    });
  }

  var clearCellSelection=null;
  var gridBounds = CarsCore.gridBounds;

  function gridText(cell) {
    // Exclude audit badges and expanded source links. Keep one TSV field
    // per displayed cell, including multiline equipment and optional values.
    var summary=cell.querySelector("summary");
    var lines=summary ? Array.from(summary.childNodes).filter(n=>n.nodeName!=="SMALL").map(n=>n.textContent) : [cell.innerText];
    return lines.join(" ").replace(/\t/g," ").split(/\r?\n/).map(t=>t.trim())
      .filter(Boolean).join(" | ");
  }

  function bindCellSelection() {
    clearCellSelection = CarsCore.bindGrid(document, window, els.tableBody, {
      status: els.tableRenderStatus, read: gridText, ignore: "",
      describe: (rows,columns) => "已选 "+rows+" 行 × "+columns+" 列 · Ctrl/Cmd+C 复制 · Esc 取消"
    });
  }

  var syncRowScrollCaps=CarsCore.fitScrollBoxes;

  function tableLayoutPlansEqual(a, b, columns) {
    if (!a || !b) { return false; }
    if (a.spacious !== b.spacious || a.fitContent !== b.fitContent || a.scrollCapPx !== b.scrollCapPx) { return false; }
    for (var i = 0; i < columns.length; i += 1) {
      var col = columns[i];
      if ((a.widths[col] || 0) !== (b.widths[col] || 0) ||
          (a.gridCols[col] || 2) !== (b.gridCols[col] || 2) ||
          a.denseColumns.has(col) !== b.denseColumns.has(col)) {
        return false;
      }
    }
    return true;
  }

  function refreshTableLayoutForViewport() {
    if (state.mode !== "table") { return; }
    var vp = currentTableViewportWidth();
    var prevPlan = state.tableLayoutPlan;
    var prevVp = prevPlan ? prevPlan.viewportWidth : 0;
    if (vp > 0 && Math.abs(vp - prevVp) >= 24 && state.lastRenderedTableRows && state.renderedTableColumns) {
      var nextPlan = planTableLayout(state.renderedTableColumns, state.lastRenderedTableRows, vp);
      if (!tableLayoutPlansEqual(prevPlan, nextPlan, state.renderedTableColumns)) {
        renderTableBody(state.lastFilteredTableRows || state.lastRenderedTableRows, state.renderedTableColumns, false);
        return;
      }
      state.tableLayoutPlan = nextPlan;
    }
    syncTableHeaderOffsets();
    syncRowScrollCaps(els.tableBody, 0, true);
  }

  function renderTableBody(rows, visibleColumns, refreshHeader) {
    if (clearCellSelection) { clearCellSelection(); }
    var epoch = ++state.tableRenderEpoch;
    visibleColumns = visibleColumns || visibleResultColumns(rows);
    var all = state.tableDisplayMode === "all";
    var previous=state.renderedTableColumns;
    var reuse=!refreshHeader && previous && previous.length===visibleColumns.length &&
      visibleColumns.every((column,i)=>previous[i]===column);
    var detailsColumn=visibleColumns.includes("车型名称") ? "车型名称" : visibleColumns[0];
    const pager=CarsCore.renderGrid(document,els,rows,visibleColumns,{
      page:state.page,size:state.pageSize,all,active:()=>epoch===state.tableRenderEpoch,
      plan:planTableLayout,keepHeader:!!reuse,
      remember(pager,pageRows,plan){
        state.lastFilteredTableRows=rows;
        state.lastRenderedTableRows=pageRows;
        state.tableLayoutPlan=plan;
      },
      header:(columns,plan)=>renderTableHead(columns,plan.widths),
      pause(){
        if (!visibleColumns.length && rows.length) return "所选列在当前结果中均无数据，请调整显示列或筛选条件";
        if (all && state.mode!=="table") return "进入数据表后显示全部匹配 SKU";
      },
      progress(count,total){
        if (els.tableRenderStatus) els.tableRenderStatus.textContent="已显示 "+count+" / "+total+" 条 SKU";
      },
      schedule:fn=>typeof window.requestAnimationFrame==="function" ? window.requestAnimationFrame(fn) : setTimeout(fn,0),
      // Fact cells already group dense entries and preserve their evidence badges.
      shouldScroll:()=>false,
      cell(row,column,plan) {
        var td = document.createElement("td");
        var classes = [];
        var widthClass = tableColumnWidthClass(column);
        if (widthClass) { classes.push(widthClass); }
        var dense = column !== detailsColumn && plan.denseColumns.has(column);
        if (dense) {
          classes.push("col-dense-value");
        }
        var text = column === "车型名称"
          ? formatTableModelDisplayName(row, visibleColumns)
          : formatTableCellDisplayText(column, row[column], row);
        if (String(text).indexOf("\n") !== -1) {
          classes.push("col-multiline-cell");
        }
        if (classes.length) { td.className = classes.join(" "); }
        if (column === detailsColumn) {
          td.appendChild(skuDetails(row, String(text)));
        } else {
          var note = row[AUDIT] && row[AUDIT].notes.get(column);
          if (column === DEALER && flagged(note) && row[MARKET] && row[MARKET].some(function (e) {
            return e.field === DEALER;
          })) {
            var dated = document.createElement("div");
            dated.textContent = text;
            td.appendChild(dated);
          }
          if (/(?:○|选装|选配)\s*暂无价格/.test(String(row[column]))) { td.title = "选配，来源未提供选装费用"; }
          renderFactCell(td, text, note, row, column, plan.widths[column], {
            dense: dense,
            gridCols: plan.gridCols[column] || 2,
            hasGrid: Boolean(plan.hasGrid[column])
          });
        }
        return td;
      }
    });
    if (pager) syncTableHeaderOffsets();
  }

  function classifySkuColumns(columns, rows) {
    var core = new Set(state.config.defaultVisibleColumns || []);
    var sample = (rows || []).slice(0, 2000);
    var result = { attribute: [], option: [] };
    (columns || []).forEach(function (column) {
      if (core.has(column)) { result.attribute.push(column); return; }
      var filled = 0;
      for (var i = 0; i < sample.length; i += 1) {
        var value = String(sample[i][column] == null ? "" : sample[i][column]).trim();
        if (value && value !== "-") { filled += 1; }
      }
      var dense = sample.length > 0 && filled / sample.length >= 0.05;
      (dense ? result.attribute : result.option).push(column);
    });
    return result;
  }

  function columnHierarchyIndex() {
    var raw = (state.config && state.config.columnHierarchy) || {};
    var parentOf = new Map();
    var childrenOf = new Map();
    Object.keys(raw).forEach(function (parent) {
      var children = Array.isArray(raw[parent]) ? raw[parent] : [];
      if (!childrenOf.has(parent)) { childrenOf.set(parent, []); }
      children.forEach(function (child) {
        if (!child || child === parent) { return; }
        if (!parentOf.has(child)) { parentOf.set(child, parent); }
        childrenOf.get(parent).push(child);
      });
    });
    return { parentOf: parentOf, childrenOf: childrenOf };
  }

  function columnLineage(name, index) {
    var chain = [name];
    while (index.parentOf.has(name)) {
      name = index.parentOf.get(name);
      if (chain.includes(name)) { break; }
      chain.unshift(name);
    }
    return chain;
  }

  function hierarchyGroupEntries(columns) {
    // Never derive sibling order from checkbox clicks, filter promotion or the
    // visible page. Traverse the configured tree through missing ancestors.
    var index = columnHierarchyIndex();
    var included = new Set(columns), ordered = [], seen = new Set();
    function visit(name, depth) {
      if (seen.has(name)) { return; }
      seen.add(name);
      if (included.has(name)) { ordered.push({name:name, depth:depth}); }
      var virtual = !depth && (name === CHARGE_LABEL ||
        (index.childrenOf.get(name) || []).filter(child => included.has(child)).length > 1);
      var nextDepth = depth + (included.has(name) || virtual ? 1 : 0);
      (index.childrenOf.get(name) || []).forEach(child => visit(child, nextDepth));
    }
    columns.forEach(column => visit(columnLineage(column,index)[0],0));
    return ordered;
  }

  function columnToggle(column, depth, index) {
    var label = document.createElement("label");
    if (depth && depth > 0) {
      label.className = depth >= 2 ? "column-sub-item column-sub-item-deep" : "column-sub-item";
      label.dataset.hierarchyDepth = String(depth);
    }
    var checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = state.visibleColumns.has(column);
    checkbox.dataset.column = column;
    var text = document.createElement("span");
    text.textContent = column === KEY_TYPES ? "钥匙类型" : column;
    var type=columnType(column);
    if (type) {
      var names={number:"数值",interval:"数值区间",enum:"枚举",multiEnum:"多值枚举",
        equipment:"配置状态",date:"日期",text:"文本",model:"车型"};
      label.dataset.fieldType=type;
      label.title=columnLineage(column,index).join(" / ")+" · "+names[type];
    } else if (depth > 0) { label.title = columnLineage(column,index).join(" / "); }
    label.appendChild(checkbox);
    label.appendChild(text);
    return label;
  }

  function renderColumnList() {
    var query = normalizeText(state.columnSearch);
    var index = columnHierarchyIndex(), hits = new Set();
    if (query) {
      state.columns.forEach(function (column) {
        var chain = columnLineage(column,index);
        if (chain.some(n => normalizeText(n).includes(query)) ||
            (column === KEY_TYPES && "遥控钥匙类型".includes(query))) {
          chain.forEach(name => hits.add(name));
        }
      });
    }
    var columns = state.columns.filter(column => !query || hits.has(column));
    var groups = columnGroups(columns).map(group => ({...group, major:group.path.major, minor:group.path.minor}));
    CarsCore.columnTree(document, els.columnList, groups, {
      title: (node,group) => { node.textContent=group.major; },
      subtitle: (node,group,n) => { node.textContent=group.minor+"（"+n+"）"; },
      populate: function (minor,group) {
        var virtualGroups = new Map();
        var section = new Set(group.columns);
        hierarchyGroupEntries(group.columns).forEach(function (entry) {
          var root = columnLineage(entry.name,index)[0];
          var virtual = !section.has(root) && (root === CHARGE_LABEL ||
            (index.childrenOf.get(root) || []).filter(child => section.has(child)).length > 1);
          if (virtual && !virtualGroups.has(root)) {
            var family = document.createElement("details");
            family.className = root === CHARGE_LABEL ? "charging-group" : "column-family";
            family.open = true;
            var label = document.createElement("summary");
            label.textContent = root + "（" + group.columns.filter(c => columnLineage(c,index)[0] === root).length + "）";
            family.appendChild(label);
            minor.appendChild(family);
            virtualGroups.set(root,family);
          }
          (virtualGroups.get(root) || minor).appendChild(columnToggle(entry.name, entry.depth, index));
        });
      }
    });
  }

  function filterLabel(column, filter) {
    if (!filter) {
      return "";
    }
    if (filter.operator === "range") {
      var minText = rangeBoundText(filter.min), maxText = rangeBoundText(filter.max);
      if (minText && maxText) { return minText + " ≤ " + column + " ≤ " + maxText; }
      return column + (minText ? " ≥" + minText : "") + (maxText ? " ≤" + maxText : "");
    }
    if (filter.operator === "oneOf") { return column + ": " + filter.values.join("、"); }
    if (filter.operator === "present") { return column + " · 有有效值"; }
    if (filter.operator === "contains") {
      return column + ": " + filter.value;
    }
    if (filter.operator === "not_contains") {
      return column + " 不包含 " + filter.value;
    }
    var symbol = filter.operator === "gte" ? "≥" : (filter.operator === "lte" ? "≤" : "=");
    return column + " " + symbol + " " + filter.value;
  }

  function renderActiveFilters() {
    els.activeFilters.textContent = "";
    var activeCount = 0;
    Object.keys(state.columnFilters).forEach(function (column) {
      var filter = state.columnFilters[column];
      if (!isActiveColumnFilter(filter)) {
        return;
      }
      activeCount += 1;
      var chip = document.createElement("span");
      chip.className = "filter-chip";
      chip.textContent = filterLabel(column, filter);
      var close = document.createElement("button");
      close.type = "button";
      close.dataset.column = column;
      close.textContent = "×";
      chip.appendChild(close);
      els.activeFilters.appendChild(chip);
    });
    if (els.clearFieldFilters) {
      els.clearFieldFilters.hidden = activeCount === 0;
    }
  }

  function renderDownloads() {
    var files = state.manifest && state.manifest.files ? state.manifest.files : {};
    var links = [];
    var assets = Array.isArray(files.additionalDataAssets) ? files.additionalDataAssets : [];
    [
      ["显示列覆盖统计", "data/display-column-coverage.json"],
      ["逐列命中车系", "data/display-column-series.json"]
    ].forEach(function (entry) {
      if (assets.some(function (asset) { return asset && asset.path === entry[1]; })) { links.push(entry); }
    });
    els.downloadList.textContent = "";
    links.forEach(function (item) {
      if (!item[1]) {
        return;
      }
      var anchor = document.createElement("a");
      anchor.href = item[1];
      anchor.textContent = item[0] + (/\.gz$/.test(item[1]) ? "（GZIP）" : "");
      anchor.download = "";
      els.downloadList.appendChild(anchor);
    });
    // Never link the unscoped transport files directly. Keep original fields
    // in the downloads, applying the same eligibility rules as the UI.
    function addDownload(label, filtered, csv) {
      var link = document.createElement("a");
      link.href = "#";
      link.textContent = label;
      link.addEventListener("click", function (event) {
        event.preventDefault();
        function save(raw) {
          var month = beijingMonth();
          var rows = raw.filter(function (row) { return keepListingMonth(row, month) && !shortRangeBev(row); });
          var name = filtered ? "car-config-default-filtered" : "car-config-full";
          if (!csv) {
            downloadBlob(name + ".json", "application/json;charset=utf-8", JSON.stringify(rows));
            return;
          }
          var keys = new Set();
          rows.forEach(function (row) { Object.keys(row).forEach(function (key) { keys.add(key); }); });
          var fields = Array.from(keys);
          var chunks = ["\ufeff" + fields.map(csvEscape).join(",") + "\r\n"];
          rows.forEach(function (row) {
            chunks.push(fields.map(function (key) {
              var value = row[key];
              return csvEscape(value && typeof value === "object" ? JSON.stringify(value) : value);
            }).join(",") + "\r\n");
          });
          downloadBlob(name + ".csv", "text/csv;charset=utf-8", new Blob(chunks));
        }
        if (!filtered) { save(state.publishedRawRows); return; }
        var chunks = files.filteredJsonChunks;
        var pending = chunks ? loadPublishedChunks(chunks, state.manifest.filteredRowCount) : fetchJson(files.filteredJson);
        pending.then(save).catch(function (error) { els.dataMeta.textContent = "下载校验失败：" + error.message; });
      });
      els.downloadList.appendChild(link);
    }
    if (state.publishedRawRows) {
      addDownload("完整 JSON", false, false);
      addDownload("完整 CSV", false, true);
    }
    if (files.filteredJson || files.filteredJsonChunks) {
      addDownload("默认筛选 JSON", true, false);
      addDownload("默认筛选 CSV", true, true);
    }
    if (!els.downloadList.children.length) {
      els.downloadList.textContent = "发布后会显示 Release 同款下载文件。";
    }
  }

  function renderHistory() {
    els.historySyncId.value = state.syncId;
    CarsCore.renderHistory(document, els.historyList, state.histories.slice().reverse(), {
      empty: list => { list.textContent = "暂无筛选历史。"; },
      name: item => item.name || "未命名筛选",
      decorate: function (row,button,item) {
        button.dataset.historyId = item.id;
        var meta = document.createElement("span");
        meta.textContent = (item.resultCount || 0) + " 辆 · " + new Date(item.createdAt || Date.now()).toLocaleString("zh-CN");
        row.appendChild(meta);
      }
    });
  }

  function renderMode() {
    CarsCore.renderView(els,state.mode === "table");
    applySidePanelState();
  }

  function applySidePanelState() {
    var collapsed = state.sidePanelCollapsed[state.mode === "table" ? "table" : "center"];
    CarsCore.renderSidebar(els,collapsed,(button,hidden) => {
      button.textContent = hidden ? "展开侧栏" : "隐藏侧栏";
    });
  }

  function bindPanelToggle(toggleEl, bodyEl) {
    CarsCore.bindPanel(toggleEl,bodyEl,(button,hidden) => {
      button.textContent = hidden ? "展开" : "收起";
    });
  }

  function applySaleScopeButtons() {
    if (!els.saleScopeOnSale || !els.saleScopeAll) { return; }
    var onSale = state.saleScope === "onSale";
    els.saleScopeOnSale.className = onSale ? "segment active" : "segment";
    els.saleScopeAll.className = onSale ? "segment" : "segment active";
  }

  function getFilterTaxonomy() {
    return Array.isArray(state.config.filterTaxonomy) ? state.config.filterTaxonomy : [];
  }

  function taxonomyConditionGroups() {
    var conditionGroup = {};
    getFilterTaxonomy().forEach(function (category) {
      (category.sections || []).forEach(function (section) {
        (section.conditionIds || []).forEach(function (id) {
          conditionGroup[id] = section.desktopGroupId;
        });
      });
    });
    return conditionGroup;
  }

  function desktopConditionGroups() {
    var definitions = state.config.desktopConditionGroups || [];
    var conditionGroup = taxonomyConditionGroups();
    if (!definitions.length || !Object.keys(conditionGroup).length) {
      return state.config.centerConditionGroups || [];
    }
    return definitions.map(function (definition) {
      return {
        id: definition.id,
        label: definition.label,
        conditionIds: (state.config.conditions || []).filter(function (condition) {
          return conditionGroup[condition.id] === definition.id;
        }).map(function (condition) { return condition.id; })
      };
    }).filter(function (group) { return group.conditionIds.length; });
  }

  function centerConditionIds() {
    var ids = new Set();
    getFilterTaxonomy().forEach(function (category) {
      (category.sections || []).forEach(function (section) {
        (section.conditionIds || []).forEach(function (id) { ids.add(id); });
      });
    });
    if (!ids.size) {
      (state.config.centerConditionGroups || []).forEach(function (group) {
        (group.conditionIds || []).forEach(function (id) { ids.add(id); });
      });
    }
    return ids;
  }

  function mobileFilterLayoutMatches() {
    return typeof window.matchMedia === "function" && window.matchMedia("(max-width: 720px)").matches;
  }

  var centerLayout = CarsCore.filterLayout("exclude_hima", undefined, {
    extraPinned: ["exclude_non_plug"]
  });

  function getCommonFilterTaxonomy(conditions) {
    var list = Array.isArray(conditions) ? conditions : (state.config.conditions || []);
    return centerLayout.commonGroups(getFilterTaxonomy(), list.map(function (item) { return item.id; }));
  }

  function selectedCountForCategory(category) {
    var count = 0;
    (category.sections || []).forEach(function (section) {
      (section.conditionIds || []).forEach(function (id) {
        if (state.rangeFilters[id] || hasActiveFeatureFilter(id)) { count += 1; }
      });
    });
    return count;
  }

  function renderMobileCategoryBadges() {
    CarsCore.updateFilterBadges(els.centerConditionList, function (id) {
      return state.rangeFilters[id] || hasActiveFeatureFilter(id);
    });
  }

  function activateMobileCategory(categoryId, focusPane) {
    if (!getFilterTaxonomy().some(function (category) { return category.id === categoryId; })) { return; }
    state.mobileCategoryId = categoryId;
    CarsCore.activateFilterTab(els.centerConditionList, categoryId, focusPane);
  }

  function renderCenterFilters() {
    if (els.centerBrandFilter && els.centerSeriesFilter) {
      var centerBrand = state.brand ? normBrand(state.brand) : "";
      renderOptions(els.centerBrandFilter, uniqueValues(state.rows, "品牌"), "品牌");
      renderOptions(els.centerSeriesFilter, uniqueValues(centerBrand ? state.rows.filter(function (row) { return normBrand(row["品牌"], row["车系"]) === centerBrand; }) : state.rows, "车系"), "车系");
      els.centerBrandFilter.value = centerBrand;
      els.centerSeriesFilter.value = state.series;
    }
    els.centerConditionList.textContent = "";
    var allConditions = state.config.conditions || [];
    var byId = new Map(allConditions.map(function (item) { return [item.id, item]; }));
    var conditions = allConditions;
    if (els.coreConditionList) {
      els.coreConditionList.textContent = "";
      centerLayout.order.forEach(function (id) {
        var coreCond = byId.get(id);
        if (coreCond) { els.coreConditionList.appendChild(buildCenterConditionItem(coreCond)); }
      });
      conditions = allConditions.filter(function (item) { return !centerLayout.isCore(item.id); });
    }
    var taxonomy = getCommonFilterTaxonomy(conditions);
    if (!taxonomy.length) {
      conditions.forEach(function (condition) { els.centerConditionList.appendChild(buildCenterConditionItem(condition)); });
      return;
    }
    var mobile = mobileFilterLayoutMatches();
    var active = CarsCore.renderFilterGroups(document, els.centerConditionList, taxonomy, {
      makeItem: function (id) { return buildCenterConditionItem(byId.get(id)); },
      mobile: mobile, active: state.mobileCategoryId, count: selectedCountForCategory,
      railLabel: "筛选大类", paneLabel: "筛选具体条件"
    });
    if (mobile) { state.mobileCategoryId = active; }
  }

  function buildCenterConditionItem(condition) {
    var wrapper = document.createElement("div");
    wrapper.className = "center-condition-item";
    wrapper.dataset.conditionId = condition.id;
    wrapper.dataset.conditionType = condition.type;
    if (condition.type === "range") {
      var label = document.createElement("label");
      label.className = "center-range-label";
      var checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.dataset.conditionId = condition.id;
      checkbox.dataset.conditionType = "range";
      checkbox.checked = Boolean(state.rangeFilters[condition.id]);
      label.appendChild(checkbox);
      label.appendChild(document.createTextNode(condition.label + (condition.unit ? "(" + condition.unit + ")" : "")));
      wrapper.appendChild(label);
      var rangeInputs = document.createElement("div");
      rangeInputs.className = "center-range-inputs";
      var active = state.rangeFilters[condition.id] || {};
      var hardMax = conditionHardMax(condition);
      var minIn = null, maxIn = null;
      ["min", "max"].forEach(function (side) {
        var input = document.createElement("input");
        ranges.configure(input, condition.field, side);
        input.dataset.conditionId = condition.id;
        input.dataset.side = side;
        input.value = active[side] != null && active[side] !== "" ? active[side] : "";
        if (side === "min") { minIn = input; } else { maxIn = input; }
        rangeInputs.appendChild(input);
      });
      syncRangeInputAttrs(minIn, maxIn, hardMax, { min: minIn.value, max: maxIn.value });
      wrapper.appendChild(rangeInputs);
    } else if (condition.type === "pagesChoice") {
      var title = document.createElement("span");
      title.textContent = condition.label;
      wrapper.appendChild(title);
      var options = document.createElement("div");
      options.className = "center-choice-options";
      var controls = choicesFor(condition);
      (condition.choices || []).forEach(function (choice) {
        var label = document.createElement("label");
        var input = document.createElement("input");
        controls.sync(input, label, choice.value);
        input.dataset.conditionId = condition.id;
        input.dataset.conditionChoice = choice.value;
        label.appendChild(input);
        label.appendChild(document.createTextNode(choice.label));
        options.appendChild(label);
      });
      wrapper.appendChild(options);
    } else {
      var label2 = document.createElement("label");
      var input2 = document.createElement("input");
      input2.type = "checkbox";
      input2.dataset.conditionId = condition.id;
      input2.dataset.conditionType = "feature";
      input2.checked = hasActiveFeatureFilter(condition.id);
      input2.disabled = lockedInCenter(condition.id);
      if (condition.description) label2.title=condition.description;
      if (input2.disabled) { label2.title = "默认要求有远程启动证据。点击“清空全部条件”后可自由选择。"; }
      label2.appendChild(input2);
      label2.appendChild(document.createTextNode(condition.label));
      wrapper.appendChild(label2);
    }
    return wrapper;
  }

  function conditionHardMax(target) {
    var isAccel = target && typeof target === "object"
      ? (target.id === "zero_to_hundred" || target.field === "百公里加速(s)")
      : String(target || "") === "百公里加速(s)";
    var cap = null;
    if (target && typeof target === "object") {
      if (target.hardMax != null && Number.isFinite(Number(target.hardMax))) {
        cap = Number(target.hardMax);
      }
    } else {
      var col = String(target || "");
      var cond = (state.config.conditions || []).find(function (item) {
        if (item.type !== "range" || item.field !== col) { return false; }
        if (item.id === "zero_to_hundred") { isAccel = true; }
        return item.hardMax != null && Number.isFinite(Number(item.hardMax));
      });
      if (cond) { cap = Number(cond.hardMax); }
    }
    if (isAccel) { return cap != null ? Math.min(10, cap) : 10; }
    return cap;
  }

  function isZeroBound(value) {
    var text = rangeBoundText(value);
    return text !== "" && Number(text) === 0;
  }

  function conditionTagLabel(condition) {
    if (condition.type === "pagesChoice") {
      var selected = state.featureFilters[condition.id] || [];
      return condition.label + " " + (condition.choices || []).filter(function (choice) {
        return selected.indexOf(choice.value) !== -1;
      }).map(function (choice) { return choice.label; }).join(" / ");
    }
    if (condition.type !== "range") {
      return condition.label;
    }
    var filter = state.rangeFilters[condition.id] || {};
    var min = rangeBoundText(filter.min);
    var max = rangeBoundText(filter.max);
    // 既有契约：下限 0 等价于“未设有效正/负下限”不写入标签（仍按“百公里加速 ≤7”显示）；
    // 仅当存在非零下限且同时有上限时，按“4 ≤ 百公里加速 ≤ 7”双边格式展示。
    if (isZeroBound(min)) { min = ""; }
    var suffix = condition.allowMissing ? "(含空值)" : "";
    if (min && max) {
      return min + " ≤ " + condition.label + " ≤ " + max + suffix;
    }
    if (max) {
      return condition.label + " ≤" + max + suffix;
    }
    if (min) {
      return condition.label + " ≥" + min + suffix;
    }
    return condition.label;
  }

  function renderSelectedTags() {
    els.selectedTags.textContent = "";
    [["品牌", state.brand], ["车系", state.series]].forEach(function (item) {
      if (!item[1]) { return; }
      var tag = document.createElement("span");
      tag.textContent = item[0] + ": " + item[1];
      els.selectedTags.appendChild(tag);
    });
    (state.config.conditions || []).forEach(function (condition) {
      if (hasActiveFeatureFilter(condition.id) || state.rangeFilters[condition.id]) {
        var tag = document.createElement("span");
        tag.textContent = conditionTagLabel(condition);
        els.selectedTags.appendChild(tag);
      }
    });
  }

  function appendCardMeta(container, row, fields) {
    fields.forEach(function (field) {
      if (row[field] && row[field] !== "-") {
        var value = row[field];
        if (field === "能源类型") {
          value = normEnumValue(String(value), field);
        }
        var chip = document.createElement("span");
        var formatted = formatTableCellDisplayText(field, value, row);
        if (/^(?:●|○)|\n[●○]/.test(formatted)) {
          chip.textContent = field + ": ";
          var lines = document.createElement("bdi");
          renderEquipmentText(lines, formatted, field);
          chip.appendChild(lines);
        } else { chip.textContent = field + ": " + formatted; }
        container.appendChild(chip);
      }
    });
    var verifiedSources = (row[SKU_SOURCE_LINKS] || []).length;
    if (verifiedSources >= 2) {
      var badge = document.createElement("span");
      badge.className = "verified-badge";
      badge.textContent = row["交叉核验"].replace("核验", "链接");
      badge.title = "有 " + verifiedSources + " 个来源的车款参数链接。";
      container.appendChild(badge);
    }
  }

  function listingYearMonth(value) {
    // `2025.09` / `2025-9` / `2025年9月` / `2025/09` → 202509；拿不到就返回 null。
    // 不复用 firstNumber：浮点比会把 `2026.11`（11 月）判到 `2026.9`（9 月）之前。
    var m = String(value || "").match(/(\d{4})\s*[.\-\/年]\s*(\d{1,2})/);
    if (m) { return Number(m[1]) * 100 + Number(m[2]); }
    var y = String(value || "").match(/(\d{4})/);
    return y ? Number(y[1]) * 100 + 1 : null;
  }

  function currentYearMonthKey(now) {
    var month = beijingMonth(now);
    return Math.floor(month / 12) * 100 + month % 12 + 1;
  }

  function rowIsOnSale(row, cutoffKey) {
    // A positive summary cannot override explicit contrary source evidence.
    var canonical = String(row["上市状态"] || "").trim();
    if (canonical && canonical !== "在售") { return false; }
    var approved = canonical === "在售";
    var rejected = false;
    SOURCE_SALE_STATUS_COLUMNS.forEach(function (column) {
      splitDisplaySegments(row[column]).forEach(function (part) {
        var status = stripSourceSegmentPrefix(part).replace(/\s+/g, "");
        if (!status || status === "-") { return; }
        if (/^(approved|在售|销售中|在售中)$/i.test(status)) {
          approved = true;
        } else {
          rejected = true;
        }
      });
    });
    var key = listingYearMonth(row["上市时间"]);
    return approved && !rejected && (key === null || key <= cutoffKey);
  }

  function cardSortValue(row, level) {
    if (!level) { return null; }
    if (level.field === "数据来源") { return sourceCount(row); }
    if (level.field === "车系") { return seriesIdentity(row).name; }
    if (level.field === DEFAULT_SORT_FIELD) { return validPrice(row, level.field); }
    if (level.field === "上市时间") {
      var rawDate = row[level.field];
      if (!rawDate) { return null; }
      var dateNumber = listingYearMonth(rawDate);
      if (dateNumber != null) { return dateNumber; }
      return String(rawDate);
    }
    if (level.field===AUDIO_BRAND) {
      var names=audioEntries(AUDIO_BRAND,row[level.field]).map(entry=>entry.name);
      return names.length ? names.join("|") : null;
    }
    if (level.field==="报价采集日期") { return row[level.field] || null; }
    if (numericKinds.has(columnType(level.field))) {
      var readings=numericObservations(level.field,row[level.field]);
      if (!readings || !readings.length) { return null; }
      if (level.field===AMPLIFIER) {
        var standard=row[AUDIT]?.notes.get(AMPLIFIER)?.audio?.entries.find(e=>e.mark==="●");
        if (standard) { return standard.name; }
      }
      return level.dir==="desc" ? Math.max(...readings) : Math.min(...readings);
    }
    var number = firstNumber(row[level.field]);
    return number == null ? null : number;
  }

  function sortSeriesGroups(groups) {
    var level = state.cardSort;
    if (!level || !level.field) { return groups; }
    function dirCompare(left, right) {
      return compareCardRows(left, right, level);
    }
    groups.forEach(function (group) {
      group.rows.sort(dirCompare);
      group.representative = group.rows[0];
    });
    return groups.slice().sort(function (left, right) {
      var result = dirCompare(left.representative, right.representative);
      if (result !== 0) { return result; }
      return left.order - right.order;
    });
  }

  // Only energy fields use energy aliases; unrelated fields keep their actual values.
  function normEnumValue(s, field) {
    if (field == null || field === "能源类型") { return normalizeEnergyText(s); }
    // A provider prefix is metadata; CLTC/WLTC and unknown labels carry real meaning.
    return stripSourceSegmentPrefix(String(s == null ? "" : s));
  }
  // Summaries and individual cards use the same semantic values.

  function appendCardSummary(container, rows, fields) {
    fields.forEach(function (field) {
      var values = [];
      rows.forEach(function (row) {
        var v = field === "品牌" ? normBrand(row[field], row["车系"]) : row[field];
        if (v == null) { return; }
        var s = String(v).trim();
        if (s === "" || s === "-") { return; }
        values.push(s);
      });
      if (!values.length) { return; }
      var uniq = [];
      values.forEach(function (v) { if (uniq.indexOf(v) === -1) { uniq.push(v); } });
      var allNumeric = values.every(function (v) { return /^-?[\d.]+/.test(v); });
      var text;
      if (field === "能源类型") {
        text = normalizeEnergyText(values.join("|"));
      } else if (field === "纯电续航(km)" || field === "百公里加速(s)") {
        text = normalizeMeasurementText(values, field === "纯电续航(km)", uniq.length > 1);
        if (!text) { return; }
      } else if (allNumeric && uniq.length > 1) {
        // 管道/斜杠多值拆分（230|163|230|163、420|315|315/202|165/汽车之家:420|315）：取数字集，
        // 去重、排除 999 占位，再求 min-max；后缀取首个非空（如 万）。
        var nums = [];
        var suffix = "";
        values.forEach(function (v) {
          String(v).split(/[|/]/).forEach(function (part) {
            part = part.replace(/^[^:：]*[:：]/, "");
            var m = part.match(/-?[\d.]+/);
            if (!m) { return; }
            var n = parseFloat(m[0]);
            if (n === 999) { return; }
            if (nums.indexOf(n) === -1) { nums.push(n); }
            if (!suffix) {
              var tail = part.replace(/^-?[\d.]+/, "");
              if (tail) { suffix = tail; }
            }
          });
        });
        if (!nums.length) { return; }
        var min = Math.min.apply(null, nums);
        var max = Math.max.apply(null, nums);
        text = min === max ? String(min) + suffix : min + "-" + max + suffix;
      } else if (uniq.length === 1) {
        text = normEnumValue(uniq[0], field);
      } else {
        // 枚举多值：逐值归一 + 去重
        var normalized = [];
        uniq.forEach(function (v) {
          String(v).split(/[|/]/).forEach(function (part) {
            var nv = normEnumValue(part, field);
            if (nv && normalized.indexOf(nv) === -1) { normalized.push(nv); }
          });
        });
        text = normalized.join("/");
      }
      var chip = document.createElement("span");
      chip.textContent = field + ": " + text;
      container.appendChild(chip);
    });
  }

  var CARD_SERIES_POWERTRAIN_SUFFIX = /[\s\-·・]*(?:插电式混(?:合动力|动)|插电混动|插混|增程(?:版)?|纯电(?:版)?|混动(?:版)?|新能源|燃油(?:版)?|DM-?[ip]|DM|C-DM|EM-P|PHEV|EV|REEV|HEV|Hi4)$/i;

  function spuDeclaredSingleEnergy(group) {
    if (!group || String(group.key || "").indexOf("series|") !== 0) { return ""; }
    var name = String(group.name || "").trim();
    var declared = "";
    if (/(?:^|[\s\u4e00-\u9fa50-9\-])(?:EV|纯电)$/i.test(name)) { declared = "纯电动"; }
    else if (/(?:^|[\s\u4e00-\u9fa50-9\-])(?:PHEV|插电式?混动|插混)$/i.test(name)) { declared = "插电式混合动力"; }
    else if (/(?:^|[\s\u4e00-\u9fa50-9\-])(?:增程|REEV)$/i.test(name)) { declared = "增程式"; }
    if (!declared) { return ""; }
    var rows = group.rows || [];
    if (!rows.length || !rows.every(function (r) { return skuEnergy(r) === declared; })) { return ""; }
    return declared;
  }

  function cardSeriesLeadCandidates(row, group, losslessOnly) {
    var raw = [];
    var seen = new Map();
    function push(value, requireYear) {
      var text = String(value || "").replace(/\s+/g, " ").trim();
      var key = cleanText(text);
      if (!key) { return; }
      var existing = seen.get(key);
      if (!existing) {
        var item = { text: text, requireYear: Boolean(requireYear) };
        seen.set(key, item);
        raw.push(item);
      } else if (!requireYear && existing.requireYear) {
        existing.requireYear = false;
      }
    }
    var brand = String(row && row["品牌"] || "").trim();
    var canonicalBrand = brand ? normBrand(brand, row && row["车系"]) : "";
    var brands = [brand, canonicalBrand].filter(function (v, i, arr) { return Boolean(v) && arr.indexOf(v) === i; });
    var groupName = String(group && group.name || "").replace(/\s+/g, " ").trim();
    var rowSeries = String(row && row["车系"] || "").replace(/\s+/g, " ").trim();
    var groupRows = (group && group.rows) || (row ? [row] : []);
    var singleEnergy = group ? spuDeclaredSingleEnergy(group) : "";
    var allPhev = groupRows.length > 0 && groupRows.every(function (r) { return skuEnergy(r) === "插电式混合动力"; });
    var allNev = groupRows.length > 0 && groupRows.every(function (r) {
      var e = skuEnergy(r);
      return e === "纯电动" || e === "插电式混合动力" || e === "增程式";
    });
    var hasDmI = groupRows.some(function (item) { return /DM-?i/i.test(String(item && item["车型名称"] || "")); });
    var hasDmP = groupRows.some(function (item) { return /DM-?p/i.test(String(item && item["车型名称"] || "")); });
    var mixedDmSubvariants = hasDmI && hasDmP;
    var anchorPool = [];
    if (groupName) { anchorPool.push({ text: groupName, isHeader: true }); }
    if (rowSeries && (!groupName || cleanText(rowSeries) !== cleanText(groupName))) {
      // Only allow row["车系"] to strip directly when there is no SPU header,
      // rowSeries carries no powertrain suffix, or the SPU header proves a single energy.
      var rowHasSuffix = CARD_SERIES_POWERTRAIN_SUFFIX.test(rowSeries);
      if (!groupName || !rowHasSuffix || Boolean(singleEnergy)) {
        anchorPool.push({ text: rowSeries, isHeader: !groupName });
      }
    }
    anchorPool.forEach(function (entry) {
      var series = entry.text;
      push(series);
      if (!losslessOnly && entry.isHeader && allNev) {
        push(series + "新能源", true);
        push(series + " 新能源", true);
      }
      brands.forEach(function (b) {
        push(b + series);
        push(b + " " + series);
        if (!losslessOnly && entry.isHeader) {
          var bClean = cleanText(b).replace(/汽车$/, "");
          var sClean = cleanText(series);
          if (bClean && sClean.indexOf(bClean) === 0 && sClean.length - bClean.length >= 2) {
            var noBrand = stripCardSeriesLead(series, b);
            if (noBrand !== series && cleanText(noBrand).length >= 2) { push(noBrand, true); }
            else if (series.indexOf(b) === 0 && cleanText(series.slice(b.length)).length >= 2) {
              push(series.slice(b.length).trim(), true);
            }
          }
        }
      });
      var stem = series;
      var matchedSuffixes = [];
      while (CARD_SERIES_POWERTRAIN_SUFFIX.test(stem)) {
        var matched = CARD_SERIES_POWERTRAIN_SUFFIX.exec(stem);
        var next = stem.replace(CARD_SERIES_POWERTRAIN_SUFFIX, "").trim();
        if (cleanText(next).length < 2) { break; }
        matchedSuffixes.push(matched[0]);
        stem = next;
      }
      if (stem !== series) {
        push(stem);
        brands.forEach(function (b) { push(b + stem); push(b + " " + stem); });
        if (!losslessOnly && entry.isHeader) {
          var suffixText = matchedSuffixes.join(" ");
          var variants = [];
          if (/(?:DM-?[ip]|DM)/i.test(suffixText) && allPhev) {
            variants = ["DM", "新能源"];
            if (!mixedDmSubvariants) {
              if (hasDmI) { variants.push("DM-i"); }
              if (hasDmP) { variants.push("DM-p"); }
            }
          } else if (singleEnergy === "插电式混合动力" && /(?:PHEV|C-DM|EM-P|插|混动|Hi4)/i.test(suffixText)) {
            variants = ["PHEV", "C-DM", "插电式混动", "插电混动", "插混", "新能源"];
          } else if (singleEnergy === "纯电动" && /(?:EV|纯电)/i.test(suffixText)) {
            variants = ["EV", "纯电", "新能源"];
          } else if (singleEnergy === "增程式" && /(?:增程|REEV)/i.test(suffixText)) {
            variants = ["增程", "增程版", "REEV", "新能源"];
          }
          variants.forEach(function (v) {
            push(stem + v);
            push(stem + " " + v);
            brands.forEach(function (b) { push(b + stem + v); push(b + " " + stem + " " + v); });
          });
        }
      }
    });
    return raw.sort(function (a, b) { return cleanText(b.text).length - cleanText(a.text).length; });
  }

  function stripCardSeriesLead(text, token, requireYear) {
    var target = cleanText(token);
    if (!target) { return text; }
    var acc = "";
    var index = 0;
    while (index < text.length && acc.length < target.length) {
      var ch = text.charAt(index);
      if (!/\s/.test(ch)) { acc += ch.toLowerCase(); }
      index += 1;
    }
    if (acc !== target) { return text; }
    var rest = text.slice(index);
    if (!rest.trim()) { return text; }
    // Never split an ASCII hyphenated compound such as DM-i / DM-p / C-DM.
    if (/^-[a-z0-9]/i.test(rest)) { return text; }
    if (!/^[\s·・\-/（(]/.test(rest) && !/^(?:19|20)?\d{2}\s*款/.test(rest)) {
      return text;
    }
    var stripped = rest.replace(/^[\s·・\-/]+/, "").trim();
    if (requireYear && !/^(?:19|20)?\d{2}\s*款/.test(stripped)) { return text; }
    if (/^(?:(?:19|20)?\d{2}\s*款)?$/.test(stripped)) { return text; }
    return stripped;
  }

  function stripCardSeriesLeadCandidates(text, candidates) {
    var current = text;
    var changed = true;
    while (changed) {
      changed = false;
      candidates.forEach(function (cand) {
        var token = typeof cand === "string" ? cand : cand.text;
        var requireYear = typeof cand === "string" ? false : Boolean(cand.requireYear);
        var next = stripCardSeriesLead(current, token, requireYear);
        if (next !== current) { current = next; changed = true; }
      });
    }
    return current;
  }

  function formatCardSkuBaseTitle(row, group) {
    var text = String(row["车型名称"] || "").replace(SKU_SOURCE_PREFIX, "").replace(/\s+/g, " ").trim();
    if (!text) { return "未命名车型"; }
    if (group && String(group.key || "").indexOf("series|") === 0) {
      text = stripCardSeriesLeadCandidates(text, cardSeriesLeadCandidates(row, group));
    }
    var year = modelYear(row);
    text = text.replace(/(^|[\s（(])\s*(\d{2})\s*款/g, function (_match, prefix, yy) {
      return prefix + (year || ("20" + yy)) + "款";
    });
    if (year && !/(?:19|20)\d{2}\s*款/.test(text)) {
      text = year + "款 " + text;
    }
    return text.replace(/\s+/g, " ").trim();
  }

  function stripRedundantSpuEnergyTag(title, declaredEnergy) {
    if (!declaredEnergy) { return title; }
    var re = declaredEnergy === "纯电动"
      ? /^((?:19|20)\d{2}款)\s+(?:纯电版?|EV)\s+(.+)$/i
      : declaredEnergy === "插电式混合动力"
        ? /^((?:19|20)\d{2}款)\s+(?:插电式?混动版?|插混版?|PHEV|混动版?)\s+(.+)$/i
        : declaredEnergy === "增程式"
          ? /^((?:19|20)\d{2}款)\s+(?:增程版?|REEV)\s+(.+)$/i
          : null;
    if (!re) { return title; }
    var match = re.exec(title);
    if (!match) { return title; }
    var tail = match[2].trim();
    if (!tail || /^[版型款]$/.test(tail)) { return title; }
    return (match[1] + " " + tail).replace(/\s+/g, " ").trim();
  }

  function formatCardGroupSkuTitles(group) {
    var titles = group.rows.map(function (row) { return formatCardSkuBaseTitle(row, group); });
    var declaredEnergy = spuDeclaredSingleEnergy(group);
    if (declaredEnergy) {
      titles = titles.map(function (t) { return stripRedundantSpuEnergyTag(t, declaredEnergy); });
    }
    var spuUsesKm = titles.some(function (t) { return /\d{3,4}(?:\.\d+)?\s*km(?![a-zA-Z0-9])/i.test(t); });
    if (!spuUsesKm) { return titles; }
    return titles.map(function (title, idx) {
      if (/\d+(?:\.\d+)?\s*km/i.test(title)) { return title; }
      var ranges = skuRangeSet(group.rows[idx])
        .map(function (v) { return Math.round(Number(v)); })
        .filter(function (v) { return Number.isFinite(v) && v >= 100; })
        .filter(function (v, i, arr) { return arr.indexOf(v) === i; })
        .sort(function (a, b) { return b - a; });
      for (var r = 0; r < ranges.length; r += 1) {
        var n = String(ranges[r]);
        var re = new RegExp("(^|[\\s（(])(" + n + ")(?=$|[\\s）)版型款])(?!\\s*(?:km|kWh|kW|PS|马力|座|款|T|L|V|线))");
        if (re.test(title)) {
          return title.replace(re, "$1" + n + "km");
        }
      }
      return title;
    });
  }

  function renderCards(groups) {
    els.cardList.textContent = "";
    var cardSnapshots = [];
    groups.slice(0, state.cardLimit).forEach(function (group, index) {
      const title=document.createElement("h3"), count=document.createElement("small");
      title.textContent=group.name;
      count.textContent=group.rows.length+" 款车型符合条件";
      const meta=document.createElement("div");
      meta.className="card-meta";
      appendCardSummary(meta,group.rows,["品牌","级别","能源类型","官方指导价","百公里加速(s)","纯电续航(km)"]);
      function collectText(el) {
        if (!el) return "";
        if (el._textContent) return el._textContent;
        return Array.from(el.children||[]).map(collectText).join("");
      }
      const cardSnapshot={meta:collectText(meta),rows:[]};
      const card=CarsCore.seriesCard(document,{
        id:"series-models-"+index, key:group.key, title, count, meta,
        expanded:state.expandedSeries.has(group.key),
        describe:open=>open?"收起":"查看型号",
        onChange:open=>open ? state.expandedSeries.add(group.key) : state.expandedSeries.delete(group.key),
        rows:()=>{
          const titles=formatCardGroupSkuTitles(group);
          return group.rows.map((row,i)=>{
            const heading=document.createElement("h4"), summary=document.createElement("div");
            const details=skuDetails(row,"来源链接");
            const open=document.createElement("button");
            open.type="button";
            open.className="sku-toggle";
            open.textContent=titles[i];
            open.setAttribute("aria-expanded","false");
            open.addEventListener("click",()=>{
              details.open=!details.open;
              open.setAttribute("aria-expanded",String(details.open));
            });
            details.ontoggle=()=>open.setAttribute("aria-expanded",String(details.open));
            heading.appendChild(open);
            summary.className="card-meta";
            appendCardMeta(summary,row,["能源类型","官方指导价","百公里加速(s)","驱动方式","纯电续航(km)"]);
            cardSnapshot.rows.push(collectText(heading)+" "+collectText(summary));
            return CarsCore.variantRow(document,heading,[summary,details]);
          });
        }
      });
      cardSnapshots.push(cardSnapshot);
      els.cardList.appendChild(card);
    });
    els.loadMoreCards.hidden = groups.length <= state.cardLimit;
    if (els.cardSortSelect) {
      var inherited = activeSortLevels();
      var cardLevel = state.cardSort ||
        (inherited.length === 1 && inherited[0].field === DEFAULT_SORT_FIELD && !inherited[0].customOrder
          ? inherited[0] : null);
      els.cardSortSelect.value = cardLevel && cardLevel.field
        ? cardLevel.field + (cardLevel.dir === "desc" ? ":desc" : ":asc") : "default";
    }
    return cardSnapshots;
  }

  function renderCustomSortPanel() {
    CarsCore.renderSortEditor(document,els,state.sortLevels,{
      labels:{field:"字段",dir:"方向",customOrder:"自定义关键字顺序",placeholder:"插混, 纯电, 增程",
        asc:"升序",desc:"降序",up:"上移",down:"下移",remove:"删除"},
      next: () => state.columns.length ? {field:state.columns[0],dir:"asc",customOrder:""} : null,
      fields: select => appendColumnOptions(select,state.columns),
      read: level => level.customOrder || "",
      write: (level,value) => { level.customOrder = value; },
      changed: (redraw,clear) => {
        state.sortField = "";
        if (clear) state.sortDir = "asc";
        if (redraw) renderCustomSortPanel();
        renderResultsOnly(true);
      }
    });
  }

  const marketEvidenceFields={
      length_mm:"长(mm)",width_mm:"宽(mm)",height_mm:"高(mm)",wheelbase_mm:"轴距(mm)",
      seats:"座位数(个)",doors:"车门数(个)",kerb_kg:"整备质量(kg)",accel_s:"百公里加速(s)",
      top_kmh:"最高车速(km/h)",drag_cd:"风阻系数(Cd)",turn_radius_m:"最小转弯半径(m)",boot_l:"行李舱容积(L)",
      city_noa:"NOA城市领航",phone_key:"蓝牙/数字钥匙",sentry:"哨兵模式/千里眼"
  };
  const marketEvidence=CarsCore.evidenceCatalogue({
    market:"CN",fields:marketEvidenceFields,localFields:()=>state.columns,
    unit(field){
      const suffix=field.match(/[(（]([^()（）]+)[)）]$/);
      return suffix && /^(?:mm|cm|m|km|kg|kW|kWh|N·m|L|s|km\/h|L\/100km|%|V)$/i.test(suffix[1]) ? suffix[1] : null;
    },
    identify(row){
      return {make:row["品牌"],model:row["车系"],year:row["年款"],trim:row["车型名称"],
        sources:(row[SKU_SOURCE_LINKS]||[]).map(link=>({source:link.source,id:link.id}))};
    },
    read(row,field,key){
      const note=row[AUDIT]?.notes.get(field);
      const numeric=Object.hasOwn(CarsCore.vehicleFields,key) ?
        CarsCore.vehicleFields[key]!==null : isNumericColumn(field);
      const values=!numeric ?
        splitDisplaySegments(row[field]).map(value=>stripSourceSegmentPrefix(value).trim())
          .filter(value=>value && (value==="×" || !isMissingColumnObservation(value))) :
        (numericObservations(field,row[field])||[]).filter(Number.isFinite);
      return {values,conflict:note?.status==="冲突",pending:!!note && flagged(note)};
    },
    reports(row,field){
      const note=row[AUDIT]?.notes.get(field);
      const reports=(note?.facts||[]).map(fact=>{
        const links=(row[SKU_SOURCE_LINKS]||[]).filter(link=>link.source===fact.source);
        const link=links.length===1 ? links[0] : null;
        return {source:fact.source,sourceId:link?.id,value:fact.text||fact.raw,scope:field,
          date:fact.date,reference:fact.reference||link?.url,status:note.status};
      });
      for (const official of [note?.official,...(note?.alternatives||[])]) {
        if (official?.value!=null) reports.push({source:"官网",value:official.value,scope:field,
          date:official.date,reference:official.url,status:note.status});
      }
      return reports;
    }
  });
  const updateEvidence=CarsCore.evidencePanel(document,marketEvidence,{
    labels:()=>({title:"在售参数覆盖 · 15 项对照与按字段核查",group:"15 个共用字段",
      search:"查找字段",select:"选择核对字段",none:"未找到字段",download:"下载逐款依据（JSON）",
      headings:["参数","已知","缺失","冲突","待核","覆盖率"]}),
    caption:(_,field)=>field,fileName:"cn-evidence.json"
  });

  function renderOverview(filtered,seriesGroups,displayed) {
    var signature = currentSeriesViewSignature();
    if (state.lastResultSignature !== signature) { state.page = 1; state.lastResultSignature = signature; }
    var allRows = state.tableDisplayMode === "all";
    var pager = CarsCore.pageWindow(filtered.length,state.page,state.pageSize,allRows);
    state.page = pager.page;
    els.visibleCount.textContent = String(filtered.length);
    els.totalCount.textContent = String(state.rows.length);
    const breakdown = document.getElementById("scopeBreakdown");
    if (breakdown) {
      const names = {onSale:"确认在售", manual:"排除燃油手动挡", types:"默认车型范围", start:"支持远程启动"};
      const parts = ["全部 "+state.rows.length];
      let count = state.rows.length;
      for (const step of state.scopeSteps || []) {
        parts.push(names[step.key]+" "+step.count+"（减 "+step.removed+"）");
        count = step.count;
      }
      if (count !== filtered.length) parts.push("其他筛选 "+filtered.length+"（减 "+(count-filtered.length)+"）");
      breakdown.textContent = parts.join(" → ");
    }
    var stats = document.getElementById("factStats");
    if (stats) { stats.textContent = state.auditStats || ""; }
    els.columnCount.textContent = String(displayed.length);
    var hiddenCount = state.visibleColumns.size - displayed.length;
    els.columnCount.title = hiddenCount > 0 ? "当前结果中有 " + hiddenCount + " 个已勾选列全为空，已暂时隐藏" : "";
    const sources=["懂车帝","汽车之家","易车"];
    const counts=CarsCore.sourceCoverage(state.rows,sources,
      row=>sources.filter(source=>rowHasSource(row,source)),
      row=>row["交叉核验"]==="双源核验" ? 2 : row["交叉核验"]==="三源核验" ? 3 : 0);
    els.verifiedCount.textContent=String(counts.twoSource);
    if (els.tripleVerifiedCount) els.tripleVerifiedCount.textContent=String(counts.threeSource);
    els.dongchediCount.textContent=String(counts.perSource["懂车帝"]);
    els.autohomeCount.textContent=String(counts.perSource["汽车之家"]);
    els.yicheCount.textContent=String(counts.perSource["易车"]);
    CarsCore.renderPager(els,pager,allRows,allRows ? "单页全部 · " + filtered.length + " 条 SKU" :
      "第 " + pager.page + " / " + pager.count + " 页");
    if (state.pageSizeDraft == null) { els.pageSize.value = String(state.pageSize); }
    els.centerVisibleCount.textContent = String(seriesGroups.length);
    if (els.mobileResultCount) { els.mobileResultCount.textContent = String(seriesGroups.length); }
  }

  const catalogueApp=CarsCore.catalogueApp({
    configure(){
      if (lockedInCenter("remote_start") && (state.config.conditions || []).some(item => item.id === "remote_start")) {
        state.featureFilters.remote_start=true;
      }
    },
    layout(){applySaleScopeButtons();renderMode();},
    filters(){renderFilters();renderCenterFilters();renderConditions();renderDownloads();},
    columnsPanel:renderColumnList,history:renderHistory,sort:renderCustomSortPanel,
    prepare:syncSeriesViewState,query:()=>({exact:getFilteredRows()}),
    group:filtered=>sortSeriesGroups(groupRowsBySeries(filtered)),
    columns:(filtered,keepHeader)=>({columns:visibleResultColumns(filtered),keepHeader}),
    overview:renderOverview,bothViews:true,tableMode:()=>state.mode==="table",
    cards(groups){renderCards(groups);renderSelectedTags();},
    table:(filtered,displayed,keepHeader)=>renderTableBody(filtered,displayed,!keepHeader),
    finish:renderActiveFilters
  });
  function renderResultsOnly(refreshHeader) { catalogueApp.render(!refreshHeader); }
  function renderEverything() { catalogueApp.redraw(); }

  function csvEscape(value) {
    return CarsCore.delimitedCell(value,{protect:false});
  }

  function downloadBlob(name, type, content) {
    CarsCore.download(document,name,type,content);
  }

  function exportCurrentCsv() {
    var rows = getFilteredRows();
    var columns = visibleResultColumns(rows);
    var csv = CarsCore.csvText(rows,columns,function (row,column) {
      if (column===AMPLIFIER || column===AUDIO_BRAND) {
        var note=row[AUDIT]?.notes.get(column), audio=note?.audio;
        if (audio) {
          if (column===AMPLIFIER && audio.values.length===1 && !flagged(note)) return audio.values[0];
          return audio.lines.join("|");
        }
      }
      if (numericKinds.has(columnType(column)) && typeof row[column]==="string") {
        return quantityParts(row[column]).join("|");
      }
      if (TIRE_SPEC_COLUMNS.has(column) || row[AUDIT]?.notes.get(column)?.atomicList ||
          (column==="风阻系数(Cd)" && row[AUDIT]?.notes.get(column)?.resolution?.kind==="series-reference")) {
        return formatTableCellDisplayText(column,row[column],row).split("\n").join("|");
      }
      return column === "车型名称" ? formatTableModelDisplayName(row, columns) : row[column];
    },{newline:"\n",protect:false});
    downloadBlob("car-config-current.csv", "text/csv;charset=utf-8", csv);
  }

  function exportCurrentJson() {
    downloadBlob("car-config-current.json", "application/json;charset=utf-8", JSON.stringify(getFilteredRows(), null, 2));
  }

  function snapshotFilters() {
    return {
      search: state.search,
      brand: state.brand,
      series: state.series,
      columnFilters: state.columnFilters,
      rangeFilters: state.rangeFilters,
      featureFilters: {...state.featureFilters},
      sortField: state.sortField,
      sortDir: state.sortDir,
      sortLevels: state.sortLevels,
      mode: state.mode,
      usePresetLimits: state.usePresetLimits !== false,
      saleScope: state.saleScope,
      tableDisplayMode: state.tableDisplayMode,
      pageSize: state.pageSize,
      visibleColumns: Array.from(state.visibleColumns)
    };
  }

  function snapshotColumnName(column) {
    if (column===ELECTRIC_HANDLE) { return HIDDEN_HANDLE; }
    if (column==="无钥匙进入功能" || column==="无钥匙进入系统") { return ENTRY; }
    if (column==="远程控制功能") { return "远程控制"; }
    if (column === "遥控钥匙类型" || column === "钥匙类型") { return KEY_TYPES; }
    if (column === "感应雨刷功能" || column === "雨量感应式雨刷") { return "感应雨刷方式"; }
    if (Object.prototype.hasOwnProperty.call(VERIFIED_SPELLING_ALIASES, column)) {
      return VERIFIED_SPELLING_ALIASES[column];
    }
    var aliases = columnAliasMap();
    return Object.prototype.hasOwnProperty.call(aliases, column) ? aliases[column] : column;
  }

  function displayColumnForSnapshot(raw) {
    var key = snapshotColumnName(raw);
    if (MODEL_FACETS.includes(key)) { return "车型名称"; }
    return FACET_PARENT.get(key) || key;
  }

  function restoreColumnFilters(filters) {
    var restored = Object.assign({}, filters || {});
    if (restored[ELECTRIC_HANDLE] && (!restored[HIDDEN_HANDLE] || restored[HIDDEN_HANDLE].operator==="present")) {
      var electric=restored[ELECTRIC_HANDLE];
      if (electric.operator==="present" || ["支持","●","有","是","○","选配","选装"].includes(electric.value)) {
        var optional=["○","选配","选装"].includes(electric.value);
        restored[HIDDEN_HANDLE]={operator:"oneOf",values:[HANDLE_POWER+(optional ? "（选配）" : "")]};
        delete restored[ELECTRIC_HANDLE];
      }
    }
    // Migrate single-domain legacy selections without losing the compound
    // token: it still restricts the original door and seat combination.
    for (var old of [BODY_STYLE,BODY_FRAME]) {
      var saved=restored[old];
      if (!saved) { continue; }
      var choices=saved.operator==="oneOf" ? saved.values : [saved.value];
      var other=old===BODY_STYLE ? BODY_FRAME : BODY_STYLE;
      if (!restored[other] && Array.isArray(choices) && choices.length &&
          choices.every(v=>parseBodyClaim(String(v))?.field===other)) {
        restored[other]=saved;
        delete restored[old];
      }
    }
    for (var old of ENTRY_FIELDS) {
      var rule=restored[old];
      if (!rule || old===ENTRY_SCOPE || restored[ENTRY_SCOPE]) { continue; }
      var values=rule.operator==="oneOf" ? rule.values : [rule.value];
      if (Array.isArray(values) && values.length && values.every(v=>ENTRY_NAMES.has(String(v).replace(/（选配）$/,"")))) {
        restored[ENTRY_SCOPE]=rule;
        delete restored[old];
      }
    }
    // Reuse exact selections from older identity columns. Preserve free-text
    // restrictions as removable chips when they cannot be expressed as a list.
    var model = restored["车型名称"];
    if (!model || model.operator === "oneOf") {
      var values = new Set(model && Array.isArray(model.values) ? model.values : []);
      MODEL_FACETS.forEach(function (name) {
        var rule = restored[name];
        if (!rule) { return; }
        var terms = rule.operator === "oneOf" ? rule.values : rule.operator === "equals" ? [rule.value] : [];
        if (!Array.isArray(terms) || !terms.length) { return; }
        terms.forEach(term => values.add(name + "：" + modelFacetText({[name]:term},name)));
        delete restored[name];
      });
      if (values.size) { restored["车型名称"] = {operator:"oneOf",values:Array.from(values)}; }
    }
    Object.keys(restored).forEach(function (column) {
      var standard = snapshotColumnName(column);
      if (MODEL_FACETS.includes(standard)) { return; }
      if (FACET_PARENT.has(standard) && restored[column] && restored[column].operator === "present") {
        var dest = FACET_PARENT.get(standard);
        if (state.columns.includes(dest)) {
          if (restored[dest]) { return; } // Still conjunctive with any existing parent or sibling filter.
          restored[dest] = {operator:"oneOf",values:[FEATURE_LISTS[dest][standard]]};
        }
      }
      if (state.columns.indexOf(standard) === -1) {
        delete restored[column];
        return;
      }
      var filter = restored[column];
      if (SCOPED_SPECS.has(standard) && filter?.operator==="oneOf" && Array.isArray(filter.values)) {
        restored[column]={...filter,values:Array.from(new Set(filter.values.map(v=>{
          var key=String(v).replace(/（选配）$/,"");
          return specName(standard,key)+(key!==v ? "（选配）" : "");
        })))};
      }
      if (standard===AUDIO_BRAND && filter?.operator==="oneOf" && Array.isArray(filter.values)) {
        restored[column]={...filter,values:Array.from(new Set(filter.values.map(audioChoice)))};
      }
      if (standard===AMPLIFIER && filter?.value!=null && ["equals","contains","gte","lte"].includes(filter.operator)) {
        var converted=watts(String(filter.value).trim());
        if (converted!=null) {
          restored[column]={operator:"range",min:filter.operator==="lte"?"":String(converted),
            max:filter.operator==="gte"?"":String(converted)};
        }
      }
      if (standard==="手机互联映射" && filter?.operator==="oneOf" && Array.isArray(filter.values)) {
        restored[column]={...filter,values:Array.from(new Set(filter.values.map(function (name) {
          var key=name.replace(/（选配）$/,"");
          return (key==="原厂互联" || key==="映射" ? "原厂互联/映射" : phoneLinkLabel(key))+
            (key!==name ? "（选配）" : "");
        })))};
      }
      if (filter && measurementPatterns.has(standard) && filter.value != null) {
        var number = measurementValue(standard, filter.value);
        if (typeof number === "number") {
          restored[column] = Object.assign({}, filter, {value: String(number)});
        }
      }
      if (standard === column) { return; }
      if (column==="远程控制功能" && restored[standard]) { return; } // Preserve both saved predicates.
      if (!Object.prototype.hasOwnProperty.call(restored, standard)) {
        restored[standard] = restored[column];
      }
      delete restored[column];
    });
    return restored;
  }

  function restoreSortLevels(levels) {
    var fields = new Set();
    return (Array.isArray(levels) ? levels : []).filter(function (level) {
      return level && level.field;
    }).map(function (level) {
      return Object.assign({}, level, { field: snapshotColumnName(level.field) });
    }).filter(function (level) {
      if (state.columns.indexOf(level.field) === -1 || fields.has(level.field)) { return false; }
      fields.add(level.field);
      return true;
    });
  }

  function applySnapshot(snapshot) {
    state.search = snapshot.search || "";
    state.brand = snapshot.brand || "";
    state.series = snapshot.series || "";
    state.columnFilters = restoreColumnFilters(snapshot.columnFilters);
    Object.keys(state.columnFilters).forEach(function (column) {
      var f = state.columnFilters[column];
      if (!f || f.operator !== "range") { return; }
      var norm = normalizeRangeBounds(f.min, f.max, "", conditionHardMax(column), true);
      if (norm.min || norm.max) {
        state.columnFilters[column] = { operator: "range", min: norm.min, max: norm.max };
      } else {
        delete state.columnFilters[column];
      }
    });
    var nextRanges = {};
    Object.keys(snapshot.rangeFilters || {}).forEach(function (id) {
      var raw = snapshot.rangeFilters[id];
      if (!raw || typeof raw !== "object") { return; }
      var cond = (state.config.conditions || []).find(function (item) { return item.id === id; });
      var norm = normalizeRangeBounds(raw.min, raw.max, "", conditionHardMax(cond || { id: id }), true);
      nextRanges[id] = { min: norm.min, max: norm.max };
    });
    state.rangeFilters = nextRanges;
    state.savedRangeFilters = {};
    state.usePresetLimits = snapshot.usePresetLimits !== false;
    replaceFeatureFilters(Object.assign({}, snapshot.featureFilters || {}));
    if (Object.prototype.hasOwnProperty.call(state.featureFilters, "app_remote_control")) {
      state.featureFilters.remote_control = Boolean(state.featureFilters.remote_control || state.featureFilters.app_remote_control);
      delete state.featureFilters.app_remote_control;
    }
    state.sortLevels = restoreSortLevels(snapshot.sortLevels);
    var sortField = snapshotColumnName(snapshot.sortField || "");
    var unavailableSort = sortField && state.columns.indexOf(sortField) === -1;
    var removedSort = unavailableSort || (!state.sortLevels.length && Boolean((snapshot.sortLevels || []).length));
    state.sortField = unavailableSort ? "" : sortField;
    state.sortDir = snapshot.sortDir || "asc";
    if (removedSort && !state.sortField && !state.sortLevels.length) {
      state.sortField = DEFAULT_SORT_FIELD;
      state.sortDir = "asc";
    }
    state.mode = snapshot.mode || state.mode || "center";
    state.saleScope = snapshot.saleScope === "all" ? "all" : "onSale";
    state.tableDisplayMode = snapshot.tableDisplayMode === "all" ? "all" : "paged";
    state.pageSize = Number.isSafeInteger(snapshot.pageSize) && snapshot.pageSize > 0 ? snapshot.pageSize : 100;
    state.pageSizeDraft = null;
    if (Array.isArray(snapshot.visibleColumns)) {
      var restoredColumns = snapshot.visibleColumns.map(displayColumnForSnapshot).filter(function (column) {
        return state.columns.indexOf(column) !== -1;
      });
      for (var bodyColumn of [BODY_FRAME,BODY_STYLE]) {
        if (state.columnFilters[bodyColumn] && state.columns.includes(bodyColumn)) { restoredColumns.push(bodyColumn); }
      }
      if (restoredColumns.includes(ENTRY) && state.columnFilters[ENTRY_SCOPE] && state.columns.includes(ENTRY_SCOPE)) {
        restoredColumns.push(ENTRY_SCOPE);
      }
      if (snapshot.visibleColumns.length && !restoredColumns.length) {
        restoredColumns = (state.config.defaultVisibleColumns || []).filter(function (column) {
          return state.columns.indexOf(column) !== -1;
        });
        if (!restoredColumns.length) { restoredColumns = state.columns.slice(0, 18); }
      }
      state.visibleColumns = new Set(restoredColumns);
    }
    els.globalSearch.value = state.search;
    state.page = 1;
    renderEverything();
  }

  function generateSyncId() {
    if (window.crypto && crypto.getRandomValues) {
      var bytes = new Uint8Array(8);
      crypto.getRandomValues(bytes);
      return Array.from(bytes).map(function (byte) {
        return byte.toString(16).padStart(2, "0");
      }).join("");
    }
    return String(Date.now()) + Math.random().toString(16).slice(2);
  }

  function cacheHistories() {
    localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(state.histories));
  }

  function loadCachedHistories() {
    try {
      state.histories = JSON.parse(localStorage.getItem(STORAGE_HISTORY_KEY) || "[]");
    } catch (error) {
      state.histories = [];
    }
  }

  function githubHistoryConfigured() {
    return HISTORY_PROVIDER === "github" &&
      GITHUB_HISTORY &&
      GITHUB_HISTORY.owner &&
      GITHUB_HISTORY.repo &&
      GITHUB_HISTORY.path;
  }

  function githubHistoryApiUrl() {
    return "https://api.github.com/repos/" +
      encodeURIComponent(GITHUB_HISTORY.owner) + "/" +
      encodeURIComponent(GITHUB_HISTORY.repo) + "/contents/" +
      GITHUB_HISTORY.path.split("/").map(encodeURIComponent).join("/");
  }

  function githubHeaders() {
    return {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + state.githubToken,
      "X-GitHub-Api-Version": "2022-11-28"
    };
  }

  function decodeBase64Json(content) {
    var clean = String(content || "").replace(/\s/g, "");
    var binary = atob(clean);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return JSON.parse(new TextDecoder("utf-8").decode(bytes));
  }

  function encodeBase64Json(data) {
    var json = JSON.stringify(data, null, 2);
    var bytes = new TextEncoder().encode(json);
    var chunk = "";
    var parts = [];
    bytes.forEach(function (byte, index) {
      chunk += String.fromCharCode(byte);
      if (chunk.length >= 8192 || index === bytes.length - 1) {
        parts.push(chunk);
        chunk = "";
      }
    });
    return btoa(parts.join(""));
  }

  function normalizeHistoryStore(store) {
    var next = store && typeof store === "object" ? store : {};
    if (!next.version) {
      next.version = 1;
    }
    if (!next.profiles || typeof next.profiles !== "object") {
      next.profiles = {};
    }
    return next;
  }

  function readGithubHistoryStore() {
    var url = githubHistoryApiUrl() + "?ref=" + encodeURIComponent(GITHUB_HISTORY.branch || "main");
    return fetch(url, {
      cache: "no-store",
      headers: githubHeaders()
    }).then(function (response) {
      if (response.status === 404) {
        return { sha: null, store: normalizeHistoryStore(null) };
      }
      if (!response.ok) {
        throw new Error("GitHub HTTP " + response.status);
      }
      return response.json();
    }).then(function (data) {
      if (data.store) {
        return data;
      }
      return {
        sha: data.sha,
        store: normalizeHistoryStore(decodeBase64Json(data.content))
      };
    });
  }

  function loadGithubHistory() {
    if (!state.githubToken) {
      els.historyStatus.textContent = "GitHub 私有历史仓库已配置，保存 Token 后可跨设备同步";
      renderHistory();
      return Promise.resolve();
    }
    els.historyStatus.textContent = "正在从 GitHub 私有仓库同步...";
    return readGithubHistoryStore().then(function (result) {
      state.histories = Array.isArray(result.store.profiles[state.syncId]) ?
        result.store.profiles[state.syncId] : [];
      cacheHistories();
      els.historyStatus.textContent = "已从 GitHub 同步 " + state.histories.length + " 条历史";
    }).catch(function () {
      els.historyStatus.textContent = "GitHub 同步失败，已使用本机缓存";
    }).then(renderHistory);
  }

  function saveGithubHistory(histories, retries) {
    return readGithubHistoryStore().then(function (result) {
      var store = normalizeHistoryStore(result.store);
      store.profiles[state.syncId] = histories.slice(-50);
      store.updatedAt = new Date().toISOString();
      var body = {
        message: "Update car filter history",
        content: encodeBase64Json(store),
        branch: GITHUB_HISTORY.branch || "main"
      };
      if (result.sha) {
        body.sha = result.sha;
      }
      return fetch(githubHistoryApiUrl(), {
        method: "PUT",
        headers: Object.assign({ "Content-Type": "application/json" }, githubHeaders()),
        body: JSON.stringify(body)
      }).then(function (response) {
        if (response.status === 409 && retries > 0) {
          return saveGithubHistory(histories, retries - 1);
        }
        if (!response.ok) {
          throw new Error("GitHub HTTP " + response.status);
        }
      });
    });
  }

  function loadWorkerHistory() {
    if (!state.syncId) {
      return Promise.resolve();
    }
    els.historyStatus.textContent = "正在同步历史...";
    return fetchJson(HISTORY_API + "?syncId=" + encodeURIComponent(state.syncId))
      .then(function (data) {
        state.histories = Array.isArray(data.histories) ? data.histories : [];
        cacheHistories();
        els.historyStatus.textContent = "已同步 " + state.histories.length + " 条历史";
      })
      .catch(function () {
        els.historyStatus.textContent = "服务端历史暂不可用，已使用本机缓存";
      })
      .then(renderHistory);
  }

  function loadRemoteHistory() {
    if (!state.syncId) {
      return Promise.resolve();
    }
    if (githubHistoryConfigured()) {
      return loadGithubHistory();
    }
    return loadWorkerHistory();
  }

  function saveRemoteHistory() {
    var rows = getFilteredRows();
    var snapshot = snapshotFilters();
    var activeNames = [];
    (state.config.conditions || []).forEach(function (condition) {
      if (hasActiveFeatureFilter(condition.id) || state.rangeFilters[condition.id]) {
        activeNames.push(condition.label);
      }
    });
    var name = activeNames.length ? activeNames.join(" + ") : (state.search || state.brand || state.series || "自定义筛选");
    var item = {
      id: String(Date.now()),
      name: name,
      state: snapshot,
      resultCount: rows.length,
      createdAt: new Date().toISOString()
    };

    state.histories.push(item);
    state.histories = state.histories.slice(-50);
    cacheHistories();
    renderHistory();
    els.historyStatus.textContent = "正在保存...";

    if (githubHistoryConfigured()) {
      if (!state.githubToken) {
        els.historyStatus.textContent = "已保存在本机；保存 GitHub Token 后可跨设备同步";
        return Promise.resolve();
      }
      return saveGithubHistory(state.histories, 1).then(function () {
        els.historyStatus.textContent = "已保存到 GitHub 私有仓库";
      }).catch(function () {
        els.historyStatus.textContent = "GitHub 保存失败，已保存在本机";
      });
    }

    return fetch(HISTORY_API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ syncId: state.syncId, history: item })
    }).then(function (response) {
      if (!response.ok) {
        throw new Error("HTTP " + response.status);
      }
      els.historyStatus.textContent = "已保存到服务端";
    }).catch(function () {
      els.historyStatus.textContent = "服务端保存失败，已保存在本机";
    });
  }

  function restoreDefaultFilters() {
    state.usePresetLimits = true;
    state.columnFilters = {};
    state.rangeFilters = cloneDefaultRangeFilters();
    state.savedRangeFilters = {};
    replaceFeatureFilters(cloneDefaultFeatureFilters());
    state.search = "";
    state.brand = "";
    state.series = "";
    state.sortField = DEFAULT_SORT_FIELD;
    state.sortDir = "asc";
    state.sortLevels = [];
    state.cardSort = null;
    state.cardLimit = 24;
    state.page = 1;
    state.saleScope = "onSale";
    els.globalSearch.value = "";
    renderEverything();
  }

  function clearAllFilters() {
    CarsCore.clearCatalogueFilters(state, {
      columnFilters:{}, rangeFilters:{}, savedRangeFilters:{},
      search:"", source:"", brand:"", series:""
    });
    replaceFeatureFilters({});
    state.cardLimit = 24;
    state.page = 1;
    if (els.globalSearch) { els.globalSearch.value = ""; }
    if (els.brandFilter) { els.brandFilter.value = ""; }
    if (els.seriesFilter) { els.seriesFilter.value = ""; }
    if (els.centerBrandFilter) { els.centerBrandFilter.value = ""; }
    if (els.centerSeriesFilter) { els.centerSeriesFilter.value = ""; }
    renderEverything();
  }

  function clearCommonFilters() {
    state.columnFilters = {};
    state.rangeFilters = centerLayout.resetCommon(state.rangeFilters);
    state.savedRangeFilters = {};
    replaceFeatureFilters(centerLayout.resetCommon(state.featureFilters));
    state.search = "";
    state.brand = "";
    state.series = "";
    state.cardLimit = 24;
    state.page = 1;
    if (els.globalSearch) { els.globalSearch.value = ""; }
    if (els.brandFilter) { els.brandFilter.value = ""; }
    if (els.seriesFilter) { els.seriesFilter.value = ""; }
    if (els.centerBrandFilter) { els.centerBrandFilter.value = ""; }
    if (els.centerSeriesFilter) { els.centerSeriesFilter.value = ""; }
    renderEverything();
  }

  function restoreCommonDefaults() {
    state.columnFilters = {};
    state.rangeFilters = centerLayout.resetCommon(state.rangeFilters, cloneDefaultRangeFilters());
    state.savedRangeFilters = {};
    replaceFeatureFilters(centerLayout.resetCommon(state.featureFilters, cloneDefaultFeatureFilters()));
    state.search = "";
    state.brand = "";
    state.series = "";
    state.sortField = DEFAULT_SORT_FIELD;
    state.sortDir = "asc";
    state.sortLevels = [];
    state.cardSort = null;
    state.cardLimit = 24;
    state.page = 1;
    if (els.globalSearch) { els.globalSearch.value = ""; }
    renderEverything();
  }

  function bindEvents() {

    CarsCore.bindCatalogue(document,{
      mode(value){state.mode=value;renderEverything();},
      scope(value){state.saleScope=value;renderEverything();},
      search(value){state.search=value;state.page=1;renderResultsOnly();},
      reset:restoreDefaultFilters,save:saveRemoteHistory,refresh:syncFiltersFromDomAndRefresh,
      clearAll:clearAllFilters,clearCommon:clearCommonFilters,resetCommon:restoreCommonDefaults,
      more(){state.cardLimit+=24;renderResultsOnly();},
      order(raw){
        const separator=raw.lastIndexOf(":");
        state.cardSort=!raw || raw==="default" ? null :
          {field:raw.slice(0,separator),dir:raw.slice(separator+1)==="desc" ? "desc" : "asc"};
        renderResultsOnly();
      },
      csv:exportCurrentCsv,json:exportCurrentJson
    });
    bindPanelToggle(els.toggleFieldFilterPanel, els.fieldFilterBody);
    bindPanelToggle(els.toggleHistoryPanel, els.historyBody);
    bindPanelToggle(els.toggleColumnPanel, els.columnPanelBody);
    if (els.toggleSidePanel) {
      els.toggleSidePanel.addEventListener("click", function () {
        var panelMode = state.mode === "table" ? "table" : "center";
        state.sidePanelCollapsed[panelMode] = !state.sidePanelCollapsed[panelMode];
        applySidePanelState();
        if (state.mode === "table") { refreshTableLayoutForViewport(); }
      });
    }
    if (els.centerBrandFilter && els.centerSeriesFilter) {
      els.centerBrandFilter.addEventListener("change", function (event) { state.brand = event.target.value; state.series = ""; state.page = 1; state.cardLimit = 24; renderEverything(); });
      els.centerSeriesFilter.addEventListener("change", function (event) { state.series = event.target.value; state.page = 1; state.cardLimit = 24; renderResultsOnly(); renderCenterFilters(); });
    }
    CarsCore.bindFilterTabs(els.centerConditionList, activateMobileCategory);
    function findConditionControls(conditionId) {
      var target = String(conditionId || "");
      var out = { checkbox: null, minInput: null, maxInput: null, choiceCheckboxes: [] };
      [els.coreConditionList, els.centerConditionList].forEach(function (root) {
        (function walk(node) {
          if (!node) { return; }
          if (node.dataset && node.dataset.conditionId === target) {
            if (node.type === "checkbox") {
              if (node.dataset.conditionChoice != null) { out.choiceCheckboxes.push(node); }
              else { out.checkbox = node; }
            } else if (node.dataset.side === "min") { out.minInput = node; }
            else if (node.dataset.side === "max") { out.maxInput = node; }
          }
          Array.from(node.children || []).forEach(walk);
        }(root));
      });
      return out;
    }

    function toggleRangeConditionState(condition, checked, dom) {
      var hardMax = conditionHardMax(condition);
      var domMin = dom.minInput ? rangeBoundText(dom.minInput.value) : "";
      var domMax = dom.maxInput ? rangeBoundText(dom.maxInput.value) : "";
      if (checked) {
        var saved = state.savedRangeFilters[condition.id];
        var bounds = (domMin !== "" || domMax !== "") ? { min: domMin, max: domMax }
          : (saved && (rangeBoundText(saved.min) !== "" || rangeBoundText(saved.max) !== ""))
            ? { min: rangeBoundText(saved.min), max: rangeBoundText(saved.max) }
            : { min: condition.defaultMin != null ? String(condition.defaultMin) : "", max: condition.defaultMax != null ? String(condition.defaultMax) : "" };
        var norm = normalizeRangeBounds(bounds.min, bounds.max, "", hardMax, true);
        bounds = { min: norm.min, max: norm.max };
        state.rangeFilters[condition.id] = bounds;
        state.savedRangeFilters[condition.id] = { min: bounds.min, max: bounds.max };
        if (dom.minInput && (!dom.minInput.value || dom.minInput.value !== bounds.min)) { dom.minInput.value = bounds.min; }
        if (dom.maxInput && (!dom.maxInput.value || dom.maxInput.value !== bounds.max)) { dom.maxInput.value = bounds.max; }
        syncRangeInputAttrs(dom.minInput, dom.maxInput, hardMax, norm);
        return;
      }
      var cur = (domMin !== "" || domMax !== "") ? { min: domMin, max: domMax } : state.rangeFilters[condition.id];
      if (cur && (rangeBoundText(cur.min) !== "" || rangeBoundText(cur.max) !== "")) {
        state.savedRangeFilters[condition.id] = { min: rangeBoundText(cur.min), max: rangeBoundText(cur.max) };
      }
      delete state.rangeFilters[condition.id];
    }

    function applyRangeInputChange(conditionId, editedTarget, commit) {
      var condition = (state.config.conditions || []).find(function (item) { return item.id === conditionId; });
      if (!condition) { return; }
      var dom = findConditionControls(conditionId);
      var active = state.rangeFilters[conditionId] || {};
      var side = editedTarget && editedTarget.dataset ? editedTarget.dataset.side : "";
      var minEl = side === "min" ? editedTarget : dom.minInput;
      var maxEl = side === "max" ? editedTarget : dom.maxInput;
      var next = applyNormalizedRangeInputs(minEl, maxEl, active.min || "", active.max || "", side, conditionHardMax(condition), Boolean(commit));
      state.rangeFilters[conditionId] = { min: next.min, max: next.max };
      state.savedRangeFilters[conditionId] = { min: next.min, max: next.max };
      if (dom.checkbox) { dom.checkbox.checked = true; }
      state.page = 1; state.cardLimit = 24; renderMobileCategoryBadges(); renderResultsOnly(true);
    }

    function syncFiltersFromDomAndRefresh() {
      var centerIds = centerConditionIds();
      if (els.centerConditionList && els.centerConditionList.children && els.centerConditionList.children.length) {
        (state.config.conditions || []).forEach(function (condition) {
          if (!centerIds.has(condition.id)) { return; }
          var dom = findConditionControls(condition.id);
          if (condition.type === "range" && dom.checkbox) {
            toggleRangeConditionState(condition, Boolean(dom.checkbox.checked), dom);
          } else if (condition.type === "pagesChoice" && dom.choiceCheckboxes.length) {
            var controls = choicesFor(condition);
            dom.choiceCheckboxes.forEach(function (cb) {
              if (!cb.disabled) { controls.change(cb.dataset.conditionChoice, cb.checked); }
            });
            saveChoices(condition.id, controls.selected());
          } else if (dom.checkbox) {
            applyFeatureCheckbox(dom.checkbox, condition.id);
          }
        });
      }
      state.page = 1; state.cardLimit = 24; renderConditions(); renderMobileCategoryBadges(); renderResultsOnly(true);
    }


    function handleConditionChange(event) {
      if (event.target && event.target.dataset && event.target.dataset.side) {
        applyRangeInputChange(event.target.dataset.conditionId, event.target, true);
        return;
      }
      if (event.target.type !== "checkbox") { return; }
      var condition = (state.config.conditions || []).find(function (item) { return item.id === event.target.dataset.conditionId; });
      if (!condition) { return; }
      if (condition.type === "range") {
        toggleRangeConditionState(condition, event.target.checked, findConditionControls(condition.id));
      } else if (condition.type === "pagesChoice") {
        var controls = choicesFor(condition);
        var choice = event.target.dataset.conditionChoice;
        if (!controls.enabled(choice)) { event.target.checked=false; return; }
        saveChoices(condition.id, controls.change(choice, event.target.checked));
      } else {
        applyFeatureCheckbox(event.target, condition.id);
        if (condition.id==="exclude_non_plug") { renderCenterFilters(); }
      }
      state.page = 1; state.cardLimit = 24; renderConditions(); renderMobileCategoryBadges(); renderResultsOnly(true);
    }
    function handleConditionInput(event) {
      if (!event.target.dataset.side) { return; }
      applyRangeInputChange(event.target.dataset.conditionId, event.target, false);
    }
    function handleConditionKeydown(event) {
      if (event.key === "Enter" && event.target && event.target.dataset && event.target.dataset.side) {
        applyRangeInputChange(event.target.dataset.conditionId, event.target, true);
      }
    }
    [els.coreConditionList, els.centerConditionList].forEach(function (container) {
      if (!container) { return; }
      container.addEventListener("change", handleConditionChange);
      container.addEventListener("input", handleConditionInput);
      container.addEventListener("keydown", handleConditionKeydown);
    });
    if (els.brandFilter && els.seriesFilter) {
      els.brandFilter.addEventListener("change", function (event) {
        state.brand = event.target.value;
        state.series = "";
        state.page = 1;
        renderEverything();
      });

      els.seriesFilter.addEventListener("change", function (event) {
        state.series = event.target.value;
        state.page = 1;
        renderResultsOnly();
      });
    }

    CarsCore.bindPager(els, {
      current: () => ({page:state.page,size:state.pageSize}),
      draft: value => { state.pageSizeDraft = value; },
      go: value => { state.page = value; renderResultsOnly(); },
      resize: size => { state.pageSize=size; state.page=1; renderResultsOnly(); },
      display: all => { state.tableDisplayMode=all ? "all" : "paged"; state.page=1; renderResultsOnly(); }
    });

    bindCellSelection();
    els.tableHead.addEventListener("click", function (event) {
      var selection=window.getSelection?.();
      if (event.detail && selection && !selection.isCollapsed && els.tableHead.contains(selection.anchorNode)) { return; }
      var button = event.target.closest(".sort-button");
      if (!button) {
        return;
      }
      var column = button.dataset.column;
      state.sortLevels = [];
      if (state.sortField === column) {
        state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
      } else {
        state.sortField = column;
        state.sortDir = "asc";
      }
      renderResultsOnly(true);
    });

    function updateHeaderFilter(input, commit) {
      var column = input.dataset.column;
      var side = input.dataset.columnBound;
      if (side) {
        var siblings = Array.from((input.parentNode && input.parentNode.children) || []);
        var minEl = side === "min" ? input : siblings.find(function (el) { return el.dataset && el.dataset.columnBound === "min"; });
        var maxEl = side === "max" ? input : siblings.find(function (el) { return el.dataset && el.dataset.columnBound === "max"; });
        var prev = columnRange(state.columnFilters[column]);
        var next = applyNormalizedRangeInputs(minEl, maxEl, prev.min || "", prev.max || "", side, conditionHardMax(column), Boolean(commit));
        var range = { operator: "range", min: next.min, max: next.max };
        if (hasRangeBounds(range)) { state.columnFilters[column] = range; }
        else { delete state.columnFilters[column]; }
      } else {
        state.columnFilters[column] = { operator: "contains", value: input.value };
      }
      if (els.fieldSelect.value === column) { renderFieldFilterInputs(); }
      state.page = 1;
      renderResultsOnly();
    }
    els.tableHead.addEventListener("compositionstart", function () { state.composing = true; });
    els.tableHead.addEventListener("compositionend", function (event) {
      if (!event.target.classList.contains("filter-input")) {
        return;
      }
      state.composing = false;
      updateHeaderFilter(event.target, false);
    });
    els.tableHead.addEventListener("input", function (event) {
      if (!event.target.classList.contains("filter-input") || state.composing) {
        return;
      }
      updateHeaderFilter(event.target, false);
    });
    els.tableHead.addEventListener("change", function (event) {
      if (event.target.classList.contains("filter-input") && event.target.dataset.columnBound) {
        updateHeaderFilter(event.target, true);
      }
    });
    els.tableHead.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && event.target.classList.contains("filter-input") && event.target.dataset.columnBound) {
        updateHeaderFilter(event.target, true);
      }
    });

    els.conditionList.addEventListener("change", function (event) {
      if (event.target.type !== "checkbox") {
        return;
      }
      applyFeatureCheckbox(event.target, event.target.dataset.conditionId);
      state.page = 1;
      renderCenterFilters();
      renderSelectedTags();
      renderResultsOnly();
    });

    els.conditionList.addEventListener("click", function (event) {
      if (event.target.tagName !== "BUTTON") {
        return;
      }
      var id = event.target.dataset.conditionId;
      var condition = (state.config.conditions || []).find(function (item) { return item.id === id; });
      var inputs = els.conditionList.querySelectorAll('input[data-condition-id="' + id + '"][data-side]');
      var minEl = null, maxEl = null;
      inputs.forEach(function (input) {
        if (input.dataset.side === "min") { minEl = input; } else if (input.dataset.side === "max") { maxEl = input; }
      });
      var next = applyNormalizedRangeInputs(minEl, maxEl, "", "", "", conditionHardMax(condition), true);
      state.rangeFilters[id] = { min: next.min, max: next.max };
      state.page = 1;
      renderCenterFilters();
      renderSelectedTags();
      renderResultsOnly();
    });

    function ensureActiveFilterColumnVisible(column) {
      if (!column || state.columns.indexOf(column) === -1) { return; }
      if ((!booleanConditionColumnSet().has(column) || listEnums.has(column)) && isActiveColumnFilter(state.columnFilters[column])) {
        state.visibleColumns.add(column);
      }
    }

    function finishFieldFilter(column) {
      ensureActiveFilterColumnVisible(column);
      renderFieldSelectOptions();
      renderColumnList();
      state.page = 1;
      renderResultsOnly(true);
    }

    bindEnumInput(els.fieldValue, function () { return els.fieldSelect.value; }, finishFieldFilter);
    els.fieldSelect.addEventListener("change", function () { closeEnumPopup(); renderFieldFilterInputs(); });
    if (typeof document.addEventListener === "function") {
      function dismissOutside(event) {
        if (enumPopup && event.target !== enumPopup.input && !enumPopup.panel.contains(event.target)) {
          closeEnumPopup();
        }
      }
      document.addEventListener("pointerdown", dismissOutside, true);
      document.addEventListener("focusin", dismissOutside);
      document.addEventListener("keydown", function (event) {
        if (enumPopup && event.key === "Escape") { closeEnumPopup(); }
      });
      document.addEventListener("scroll", function (event) {
        if (enumPopup && !enumPopup.panel.contains(event.target)) { positionEnumPopup(); }
      }, true);
      if (typeof window.addEventListener === "function") { window.addEventListener("resize", positionEnumPopup); }
    }
    if (els.fieldOperator) {
      els.fieldOperator.addEventListener("change", updateFieldValuePlaceholder);
    }
    if (els.applyObservedFieldFilter) {
      els.applyObservedFieldFilter.addEventListener("click", function () {
        var column = els.fieldSelect.value;
        if (!column) { return; }
        state.columnFilters[column] = { operator: "present" };
        finishFieldFilter(column);
      });
    }
    function syncFieldRangeInputs(side, commit) {
      return applyNormalizedRangeInputs(els.fieldMin, els.fieldMax, els.fieldMin.value, els.fieldMax.value, side, conditionHardMax(els.fieldSelect.value), commit);
    }
    [["fieldMin", "min"], ["fieldMax", "max"]].forEach(function (pair) {
      var input = els[pair[0]];
      if (!input) { return; }
      input.addEventListener("input", function () { syncFieldRangeInputs(pair[1], false); });
      input.addEventListener("change", function () { syncFieldRangeInputs(pair[1], true); });
      input.addEventListener("keydown", function (event) { if (event.key === "Enter") { syncFieldRangeInputs(pair[1], true); } });
    });

    els.applyFieldFilter.addEventListener("click", function () {
      var column = els.fieldSelect.value;
      if (!column) { return; }
      if (isNumericColumn(column)) {
        var next = syncFieldRangeInputs("", true);
        var range = { operator: "range", min: next.min, max: next.max };
        if (hasRangeBounds(range)) { state.columnFilters[column] = range; }
        else { delete state.columnFilters[column]; }
      } else {
        if (!els.fieldValue.value) { return; }
        state.columnFilters[column] = { operator: els.fieldOperator.value, value: els.fieldValue.value };
      }
      finishFieldFilter(column);
    });

    if (els.clearFieldFilters) {
      els.clearFieldFilters.addEventListener("click", function () {
        state.columnFilters = {};
        state.page = 1;
        renderFieldSelectOptions();
        renderResultsOnly(true);
      });
    }

    els.activeFilters.addEventListener("click", function (event) {
      if (event.target.tagName !== "BUTTON") {
        return;
      }
      delete state.columnFilters[event.target.dataset.column];
      state.page = 1;
      renderFieldSelectOptions();
      renderResultsOnly(true);
    });

    els.columnList.addEventListener("change", function (event) {
      if (event.target.tagName !== "INPUT") {
        return;
      }
      if (event.target.checked) {
        state.visibleColumns.add(event.target.dataset.column);
      } else {
        state.visibleColumns.delete(event.target.dataset.column);
      }
      renderResultsOnly(true);
    });

    els.columnSearch.addEventListener("input", function (event) {
      state.columnSearch = event.target.value;
      renderColumnList();
    });

    els.showCoreColumns.addEventListener("click", function () {
      state.visibleColumns = new Set();
      (state.config.defaultVisibleColumns || []).forEach(function (column) {
        if (state.columns.indexOf(column) !== -1) {
          state.visibleColumns.add(column);
        }
      });
      renderColumnList();
      renderResultsOnly(true);
    });

    els.showAllColumns.addEventListener("click", function () {
      state.visibleColumns = new Set(state.columns);
      renderColumnList();
      renderResultsOnly(true);
    });

    if (els.mobileViewResults) {
      els.mobileViewResults.addEventListener("click", function () {
        if (els.cardList && typeof els.cardList.scrollIntoView === "function") {
          els.cardList.scrollIntoView({ behavior: "smooth", block: "start" });
        }
        if (els.cardList && typeof els.cardList.focus === "function") {
          els.cardList.focus({ preventScroll: true });
        }
      });
    }

    els.copySyncId.addEventListener("click", function () {
      navigator.clipboard.writeText(state.syncId).catch(function () {});
      els.historyStatus.textContent = "同步码已复制";
    });
    els.loadHistory.addEventListener("click", function () {
      state.syncId = els.historySyncId.value.trim();
      localStorage.setItem(STORAGE_SYNC_KEY, state.syncId);
      loadRemoteHistory();
    });
    els.saveGithubToken.addEventListener("click", function () {
      var token = els.githubToken.value.trim();
      if (!token) {
        els.historyStatus.textContent = "Token 留空，继续使用本机已有设置";
        return;
      }
      state.githubToken = token;
      localStorage.setItem(STORAGE_GITHUB_TOKEN_KEY, token);
      els.githubToken.value = "";
      els.githubToken.placeholder = "已保存，留空保持不变";
      loadRemoteHistory();
    });
    els.clearGithubToken.addEventListener("click", function () {
      state.githubToken = "";
      localStorage.removeItem(STORAGE_GITHUB_TOKEN_KEY);
      els.githubToken.value = "";
      els.githubToken.placeholder = "仅保存在本机";
      els.historyStatus.textContent = "GitHub Token 已清除，当前使用本机缓存";
    });
    els.historyList.addEventListener("click", function (event) {
      var button = event.target.closest("button[data-history-id]");
      if (!button) {
        return;
      }
      var item = state.histories.find(function (history) { return history.id === button.dataset.historyId; });
      if (item) {
        applySnapshot(item.state || {});
      }
    });

  }

  function removeIncorrectSkuAssociation(row) {
    var sources = atomicSources(row["数据来源"]);
    if (!sources.includes("汽车之家")) { return row; }
    var id = skuSourceId(row["车款ID_汽车之家"]) || skuSourceId(row["车款ID"]);
    var rejected = reviewedRules("incompatibleLinks").filter(rule =>
      matchesTrimScope(row,rule) && id && id === rule.autohome && rule.trimSuffix &&
      cleanText(row["车型名称"]).endsWith(cleanText(rule.trimSuffix)));
    if (rejected.length !== 1) { return row; }
    var invalidCurrent = skuSourceId(row["车款ID_懂车帝"]) === rejected[0].dongchedi;
    var invalidLegacy = skuSourceId(row["懂车帝车型ID"]) === rejected[0].dongchedi;
    if (!invalidCurrent && !invalidLegacy) { return row; }
    var next = Object.assign({}, row);
    if (invalidCurrent) { delete next["车款ID_懂车帝"]; }
    if (invalidLegacy) { delete next["懂车帝车型ID"]; }
    delete next["上市状态_懂车帝"];
    return next;
  }

  // Observations live outside the immutable baseline. A batch never re-dates
  // an unrelated field or changes a trim's hardware or identity.
  var MARKET = Symbol("market");
  var DEALER = "经销商参考价";
  var SOFTWARE = new Set(["哨兵模式/千里眼", "辅助驾驶系统", "辅助驾驶操作系统", "辅助驾驶路段",
    "导航辅助驾驶", "NOA城市领航", "高速辅助驾驶", "OTA升级", "远程启动", "车载智能系统", "手机App远程控制", "远程控制"]);

  async function loadMarket(manifest, path = "data/market-observations.json") {
    var assets = (manifest.files || {}).additionalDataAssets || [];
    var found = assets.filter(function (item) {
      return item.path === path || item.path === path + ".gz" || item.originalPath === path;
    });
    var compressed = (manifest.compressedDownloads || []).some(function (item) {
      return item.originalPath === path || item.path === path + ".gz";
    });
    if (!found.length && !compressed) { return null; }
    if (found.length !== 1) { throw new Error("动态证据清单缺失或重复"); }
    var item = found[0];
    var rows;
    if (item.path === path && !compressed && !item.compression) {
      rows = await loadPublishedChunks([Object.assign({}, item, {rowCount:1})], 1);
    } else {
      if (item.path !== path + ".gz" || item.originalPath !== path || item.compression !== "gzip"
          || !Number.isSafeInteger(item.size) || item.size <= 0 || !/^[a-f0-9]{64}$/.test(item.sha256)
          || !Number.isSafeInteger(item.originalSize) || item.originalSize <= 0
          || !/^[a-f0-9]{64}$/.test(item.originalSha256)) {
        throw new Error("动态证据压缩清单无效");
      }
      var response = await fetch(item.path, {cache:"no-store"});
      if (!response.ok) { throw new Error("HTTP " + response.status + " " + item.path); }
      var bytes = await response.arrayBuffer();
      // A host serving Content-Encoding: gzip may already have decoded the response.
      var prefix = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
      if (prefix[0] === 0x1f && prefix[1] === 0x8b) {
        await verifyPublishedBytes(bytes, item.size, item.sha256, item.path);
        var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
        bytes = await new Response(stream).arrayBuffer();
      }
      await verifyPublishedBytes(bytes, item.originalSize, item.originalSha256, path);
      rows = JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(bytes));
    }
    if (!Array.isArray(rows) || rows.length !== 1 || !rows[0]
        || typeof rows[0] !== "object" || Array.isArray(rows[0])) {
      throw new Error("动态证据格式无效");
    }
    return rows[0];
  }

  function marketKey(row, source, id) {
    return [source, id, row["品牌"], row["车系"], modelYear(row)].join("|");
  }

  function indexMarketLinks(rows, linksFor, hasEvidence) {
    function* candidates() {
      for (const [index, row] of rows.entries()) {
        for (const link of linksFor(row)) {
          const key = marketKey(row, link.source, link.id);
          if (hasEvidence(key)) { yield {key, index, source:link.source, url:link.url}; }
        }
      }
    }
    return CarsCore.uniqueIndex(candidates(), hit => hit.key);
  }

  function datedInputs(rows) {
    var facts = state.marketFeed;
    if (facts) {
      var matches = indexMarketLinks(rows, function (row) {
        var sources = atomicSources(row["数据来源"]);
        return skuSourceLinks(row).filter(link => sources.includes(link.source));
      }, key => facts[key]);
      matches.forEach(function (hit, key) {
        if (!hit) { return; }
        var row = Object.assign({}, rows[hit.index]);
        var evidence = (row[MARKET] || []).slice();
        var single = atomicSources(row["数据来源"]).length === 1;
        Object.keys(facts[key]).forEach(function (field) {
          if (field !== DEALER && !SOFTWARE.has(field)) { return; }
          var fact = facts[key][field];
          if (!Array.isArray(fact) || !/^\d{4}-\d\d-\d\d$/.test(fact[0]) ||
              typeof fact[2] !== "string" || !fact[2] || isMissingColumnObservation(fact[2])) { return; }
          if (field === DEALER) {
            if (!/^\d+(?:\.\d+)?万元?起?$/.test(fact[2]) || !/[1-9]/.test(fact[2])) { return; }
          } else {
            // A composite historical row cannot be attributed to just one provider.
            if (!single && row[field] && !isMissingColumnObservation(row[field]) && row[field] !== fact[2]) {
              row[field] = mergeDistinctColumnValues(row[field], fact[2]);
            } else { row[field] = fact[2]; }
          }
          var link = {field:field, value:fact[2], date:fact[0], source:hit.source, url:hit.url, batch:fact[1]};
          if (field === DEALER && hit.source === "易车") { link.condition = "城市参考价"; }
          evidence.push(link);
        });
        row[MARKET] = evidence;
        rows[hit.index] = row;
      });
    }
    return rows.map(function (row) {
      if (!row[DEALER]) { return row; }
      var yiche = row["数据来源"] === "仅易车" || row["数据来源"] === "易车";
      if (!yiche && !/^0+(?:\.0+)?万起?$/.test(row[DEALER])) { return row; }
      // Old exports echoed 易车's list price into the quote field.
      if (row["报价采集日期"] && row["报价采集日期"] !== "-") { return row; }
      var msrp = yiche && priceSegment(row["官方指导价"]);
      var kept = splitDisplaySegments(row[DEALER]).filter(function (part) {
        return !/^0+(?:\.0+)?万起?$/.test(part) && !(msrp && priceSegment(part) === msrp);
      });
      return Object.assign({}, row, { [DEALER]: kept.join("|") || "-" });
    });
  }

  function trimKey(series, name, year, price) {
    var msrp = priceSegment(price);
    var model = cleanText(name), prefix = cleanText(series);
    if (model.startsWith(prefix)) { model = model.slice(prefix.length); }
    if (model.startsWith(year + "款")) { model = model.slice(5); }
    // Range suffix written as either "750" or "750km" in dealer bulletins.
    model = model.replace(/^(\d{3})km(?=[^\da-z])/, "$1");
    return msrp && prefix && model && year ? [prefix, year, model, msrp].join("|") : "";
  }

  function* trimCandidates(rows) {
    for (const row of rows) {
      const key = trimKey(row["车系"], row["车型名称"], modelYear(row), row["官方指导价"]);
      if (!key) { continue; }
      yield {key, row};
      for (const link of row[SKU_SOURCE_LINKS] || []) {
        if (link.source === "汽车之家") { yield {key:key + "|" + link.id, row}; }
      }
    }
  }

  function attachMarket(rows, references) {
    var index = CarsCore.uniqueIndex(trimCandidates(rows), hit => hit.key);
    rows.forEach(function (row) {
      var observed = (row[SKU_INPUTS] || []).flatMap(function (item) { return item[MARKET] || []; });
      if (observed.length) { row[MARKET] = observed; }
    });
    (references.dealers || []).forEach(function (group) {
      if (!/^https:\/\/dealer\.autohome\.com\.cn\/\d+\/news_\d+\.html$/.test(group.url)) { return; }
      group.offers.forEach(function (offer) {
        var key = trimKey(group.series, offer[0], offer[0].slice(0, 4), offer[1]);
        var trim = index.get(key)?.row;
        var row = offer[3] ? index.get(key + "|" + offer[3])?.row : trim;
        // One independently named provider may be the only record for this trim.
        if (!row && trim && !(trim[SKU_SOURCE_LINKS] || []).some(function (link) {
          return link.source === "汽车之家";
        })) { row = trim; }
        if (!row || !/^\d+\.\d+万$/.test(offer[2]) || !/[1-9]/.test(offer[2])) { return; }
        (row[MARKET] ||= []).push({field:DEALER, value:offer[2], source:group.city + "经销商",
          date:group.date, url:group.url, condition:group.condition});
      });
    });
    (references.software || []).forEach(function (entry) {
      if (!/^https:\/\/www\.autohome\.com\.cn\/config\/spec\/\d+\.html$/.test(entry.url)) { return; }
      var row = index.get(trimKey(entry.series, entry.trim, entry.trim.slice(0, 4), entry.price))?.row;
      if (!row) { return; }
      Object.keys(entry.fields).forEach(function (field) {
        if (!SOFTWARE.has(field) || (row[MARKET] || []).some(function (e) {
          return e.field === field && e.source === "汽车之家" && e.date >= entry.date;
        })) { return; }
        var value = entry.fields[field];
        if (!row[field] || isMissingColumnObservation(row[field])) { row[field] = value; }
        else if (row[field] !== value) { row[field] = mergeDistinctColumnValues(row[field], value); }
        (row[MARKET] ||= []).push({field:field, value:value, date:entry.date, url:entry.url, source:"汽车之家"});
      });
    });
  }

  function quoteLine(item) {
    var historical = Date.now() - Date.parse(item.date + "T00:00:00+08:00") > 30 * 86400000;
    return item.value + " · " + item.source + "\n" + (historical ? "历史 " : "") +
      (item.batch ? "采集 " : "行情 ") + item.date + (item.condition ? "\n" + item.condition : "");
  }

  function finalizeQuotes(row) {
    var quotes = (row[MARKET] || []).filter(function (e) { return e.field === DEALER; });
    if (!quotes.length) { return; }
    quotes.sort(function (a, b) { return b.date.localeCompare(a.date); });
    row[DEALER] = Array.from(new Set(quotes.map(function (e) { return e.value; }))).join("|");
    // Regional offers differ in date and scope. Keep the underlying sources in SKU details.
    row[MARKET] = row[MARKET].filter(function (e) { return e.field !== DEALER; }).concat(quotes);
  }

  function initializeRows(rows) {
    state.scopeMonth = beijingMonth();
    var supplement=CarsCore.uniqueIndex(reviewedRules("historicalUnselected").filter(x=>x?.key),x=>x.key);
    var inputRows = Array.isArray(rows) ? recoverAutohomeIds(rows.map(removeIncorrectSkuAssociation))
      .map(row=>removeUnselectedCounts(row,supplement)) : [];
    var aliases = Object.assign(Object.create(null), columnAliasMap());
    var reversed = Object.create(null);
    Object.keys(aliases).forEach(function (name) { reversed[aliases[name]] = true; });
    let metrics;
    state.rows=CarsCore.buildInventory(mergeVerifiedRows(datedInputs(inputRows)),state.scopeMonth,{
      listed:keepListingMonth,exclude:shortRangeBev,
      normalize(displayRows){
        attachMarket(displayRows,state.marketReferences||{});
        state.rows=withDerivedDimensions(displayRows);
        state.rows=normalizeRowColumns(state.rows);
        return normalizeDisplayValues(state.rows);
      },
      corroborate(candidates){
        state.rows=candidates;
        var pages=comparisonPagesFor(state.rows,state.trimObservations?.comparisonPages);
        metrics=metricOwners(state.rows,state.metricFeed);
        var excluded=new Map();
        var conditions=conditionProofs(state.rows,state.conditionFeed,excluded);
        for (var [row,ids] of excluded) {
          if (metrics.has(row)) metrics.set(row,metrics.get(row).filter(r=>r.source!=="太平洋汽车" || !ids.has(r.id)));
        }
        catalogueProofs(state.rows,state.catalogueFeed,excluded);
        state.rows.forEach(function (row) {
          profileMeasurements(metrics,row,conditions.get(row));
          fieldAudit(row, aliases, reversed, pages.get(row));
          attachConditionProofs(row,conditions.get(row));
          finalizeQuotes(row);
        });
      }
    });
    restoreRangeCycles(state.rows,inputRows);
    applyManufacturerEvidence(state.rows, state.makerFeed);
    applyTrimTables(state.rows, selectTables(state.trimFeeds));
    state.rows.forEach(batteryAndKeys);
    state.rows = state.rows.map(applyVerifiedDrivingAssistPairs);
    applyComputeOptions(state.rows, state.computeFeed);
    attachEquipmentFacts(state.rows, aliases);
    state.rows.forEach(attachCapturedEquipment);
    state.rows.forEach(restoreEnumDetails);
    state.rows.forEach(projectScopedSpecs);
    state.rows.forEach(projectDoorEquipment);
    projectEntry(state.rows);
    state.rows.forEach(projectKnownValues);
    reconcileEquipment(state.rows);
    state.rows.forEach(projectRemoteActions);
    attachAudioSnapshots(state.rows);
    state.rows.forEach(projectAudio);
    state.rows.forEach(projectFeatureLists);
    state.rows.forEach(recoverNamedOptions);
    state.rows.forEach(reconcileSingleSpecs);
    state.rows.forEach(auditChoiceGrades);
    navigationEvidence(state.rows);
    state.rows.forEach(reconcileDifferences);
    applyTrimReadings(state.rows);
    reconcileSensorPackets(state.rows);
    state.rows.forEach(reconcileOptionEchoes);
    applyHistoricalTables(state.rows);
    reconcileVerifiedDisputes(state.rows);
    state.rows.forEach(projectNamedLists);
    state.rows.forEach(row=>fillMissingMetrics(row,metrics.get(row)));
    verifyPlatformRadii(state.rows,[...(state.trimFeeds || []),state.radiusFeed]);
    attachManufacturerPanels(state.rows,state.trimFeeds || []);
    if (Object.keys(cabinFields).some(cabinConfigured)) state.rows.forEach(projectCabin);
    state.rows.forEach(confirmProfileFields);
    state.rows.forEach(checkExclusions);
    state.rows.forEach(projectConditionSupport);
    var cityCondition = (state.config.conditions || []).find(function (condition) {
      return condition.id === "city_navigation";
    });
    if (cityCondition) {
      state.rows.forEach(function (row) {
        const official=row[AUDIT].notes.get("NOA城市领航")?.official;
        if (official?.trimVerified && typeof official.value==="string") {
          captureCapability(row[AUDIT].capabilities,"NOA城市领航",official.value,"车企",
            {day:official.date,url:official.url});
        }
        var displayed = String(row["NOA城市领航"] || "").trim();
        if (!displayed || isMissingColumnObservation(displayed)) {
          var marker = cityNavigationMarker(row, cityCondition);
          if (marker) { row["NOA城市领航"] = marker; }
        }
      });
    }
    var totals = {agrees:0, pending:0, conflicts:0};
    state.rows.forEach(function (row) {
      totals.agrees += row[AUDIT].agrees;
      var turn=row[AUDIT].notes.get(RADIUS);
      if (turn?.official?.trimVerified && !flagged(turn) && measurementSource(turn)==="单源提供" &&
          turn.facts.some(f=>METRIC_PROVIDERS.includes(f.source) &&
            measurementValue(RADIUS,f.text)===Number(turn.official.value))) { totals.agrees++; }
      row[AUDIT].notes.forEach(function (note,column) {
        if (column!==RADIUS && note.panelStatus==="一致" && measurementSource(note)==="单源提供") {
          totals.agrees++;
        }
        if (note.status === "冲突") { totals.conflicts++; }
        else if (flagged(note)) { totals.pending++; }
      });
    });
    state.auditStats = "属性核对 · 多源一致 " + totals.agrees + " 项  ·  ⚠ 冲突 " + totals.conflicts +
      " 项  ·  差异待核 " + totals.pending + " 项";
    if (state.trimFeeds?.some(feed=>feed?.sheetProblem)) {
      state.auditStats += "  ·  车企配置明细校验失败，已保留原有车型参数";
    }
    enumCache.clear();
    state.numericColumns.clear();
    ranges.clear();
    state.expandedSeries.clear();
    state.seriesViewSignature = "";
    state.cardLimit = 24;
    state.usePresetLimits = true;
    state.rangeFilters = cloneDefaultRangeFilters();
    state.savedRangeFilters = {};
    replaceFeatureFilters(cloneDefaultFeatureFilters());
    columnPaths.clear();
    state.columns = orderedColumns(buildColumns(state.rows));
    state.visibleColumns = new Set();
    (state.config.defaultVisibleColumns || []).forEach(function (column) {
      if (state.columns.indexOf(column) !== -1) {
        state.visibleColumns.add(column);
      }
    });
    if (!state.visibleColumns.size) {
      state.visibleColumns = new Set(state.columns.slice(0, Math.min(18, state.columns.length)));
    }
    const cutoff=currentYearMonthKey();
    updateEvidence(state.rows.filter(row=>rowIsOnSale(row,cutoff)));
    if (els.saleScopeSection) { els.saleScopeSection.hidden = false; }
    applySaleScopeButtons();
  }

  function formatDataTimestamp(iso) {
    if (!iso) { return ""; }
    var d = new Date(iso);
    if (isNaN(d.getTime())) { return ""; }
    function pad(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
      " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
  }

  function parseAwsRawReleaseTimestamp(tag) {
    var m = /^aws-raw-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/i.exec(String(tag || "").trim());
    if (!m) { return ""; }
    return m[1] + "-" + m[2] + "-" + m[3] + "T" + m[4] + ":" + m[5] + ":" + m[6] + "Z";
  }

  function frontendUpdatedTimestamp() {
    if (state.manifest && state.manifest.publication && state.manifest.publication.frontendUpdatedAt) {
      return state.manifest.publication.frontendUpdatedAt;
    }
    if (typeof document.querySelector === "function") {
      var meta = document.querySelector('meta[name="frontend-updated"]');
      var content = meta && typeof meta.getAttribute === "function" ? meta.getAttribute("content") : (meta && meta.content);
      if (content && String(content).trim()) { return String(content).trim(); }
    }
    return "";
  }

  function renderDataMeta(manifest, rowCount) {
    var prov = (manifest && manifest.provenance) || {};
    var crawledIso = (manifest && manifest.crawledAt) || prov.crawledAt || parseAwsRawReleaseTimestamp(prov.awsRawRelease);
    var processedIso = (manifest && manifest.updatedAt) || "";
    var frontendIso = frontendUpdatedTimestamp();
    var items = [
      ["数据爬取时间", formatDataTimestamp(crawledIso) || (manifest && manifest.date) || "待更新"],
      ["数据处理时间", formatDataTimestamp(processedIso) || (manifest && manifest.date) || "待更新"],
      ["前端格式变化时间", formatDataTimestamp(frontendIso) || "待更新"]
    ];
    els.dataMeta.textContent = "";
    var grid = document.createElement("div");
    grid.className = "data-meta-grid";
    items.forEach(function (pair) {
      var cell = document.createElement("div");
      cell.className = "data-meta-item";
      var label = document.createElement("span");
      label.className = "data-meta-label";
      label.textContent = pair[0];
      var value = document.createElement("span");
      value.className = "data-meta-value";
      value.textContent = pair[1];
      cell.appendChild(label);
      cell.appendChild(value);
      grid.appendChild(cell);
    });
    var summary = document.createElement("span");
    summary.className = "data-meta-count";
    summary.textContent = "综合核验 " + String(rowCount) + " 款车型";
    grid.appendChild(summary);
    els.dataMeta.appendChild(grid);
  }

  function loadFilterConfig() {
    // An immutable data archive may still pin the original filter_conditions.json.
    // The frontend overlay publishes its current defaults alongside that file.
    return fetchJson("frontend-filter-conditions.json").catch(function () {
      return fetchJson("filter_conditions.json").catch(function () { return fallbackConfig; });
    });
  }

  async function openFieldBook(feed) {
    if (!feed || feed.version!==1) { return null; }
    delete feed.sheets;
    var packed=feed.fieldBook;
    if (!packed || !window.crypto?.subtle || typeof DecompressionStream==="undefined") { return feed; }
    try {
      feed.sheets=await CarsCore.decodeSheets(packed,async(raw,size,digest)=>{
        await verifyPublishedBytes(raw,size,digest,"车企配置表");
        return true;
      });
    } catch (error) {
      feed.sheetProblem=true;
    }
    return feed;
  }

  function loadConditionBook(file) {
    return fetchJson(file).then(packed=>CarsCore.decodeSheets(packed,async(raw,size,digest)=>{
      await verifyPublishedBytes(raw,size,digest,"筛选条件证据");
      return true;
    })).catch(function () { return null; });
  }

  function loadData() {
    var maker = loadMakerFeed().catch(function () { return null; });
    return Promise.all([
      loadFilterConfig(),
      fetchJson("data/manifest.json").catch(function () { return null; }),
      fetchJson("yiche-sku-series.json").catch(function () { return {}; }),
      fetchJson("yiche-sku-series-additions.json").catch(function () { return {}; }),
      fetchJson("dealer-references.json").catch(function () { return {}; }),
      fetchJson("equipment-snapshot.json").catch(function () { return {}; }),
      fetchJson("oem-trims.json").catch(function () { return null; }),
      fetchJson("oem-trims-live.json").then(openFieldBook).catch(function () { return null; }),
      fetchJson("assist-options.json").catch(function () { return null; }),
      fetchJson("energy-labels.json").catch(function () { return null; }),
      fetchJson("trim-observations.json").catch(function () { return null; }),
      fetchJson("catalogue-observations.json").catch(function () { return null; }),
      fetchJson("oem-radius.json").catch(function () { return null; }),
      fetchJson("oem-brands.json").catch(function () { return null; }),
      loadConditionBook("condition-observations.json"),
      loadConditionBook("condition-profiles.json")
    ]).then(function (results) {
      state.config = Object.assign({}, fallbackConfig, results[0] || {});
      // Legacy hosts and the local fallback may not carry the mandatory rule.
      if (!state.config.conditions.some(item => item.id === "remote_start")) {
        state.config.conditions = state.config.conditions.concat({
          id:"remote_start", label:"远程启动", type:"feature",
          fields:["远程启动", "远程启动功能", "发动机远程启动"],
          genericFields:["手机App远程控制", "手机APP远程功能", "远程控制", "远程操控", "远程控制功能", "手机远程控制"]
        });
      }
      state.manifest = results[1];
      state.yicheSkuSlugs = mergeYicheSkuSlugs(results[2], results[3]);
      if (!state.manifest) {
        initializeRows(SAMPLE_ROWS);
        els.dataMeta.textContent = "本地预览示例 · GitHub Pages 部署后自动加载最新 Release 数据";
        return;
      }
      els.dataMeta.textContent = "正在加载并校验完整车型数据…";
      state.marketReferences = results[4];
      state.equipmentSnapshot = results[5];
      state.trimFeeds = results.slice(6,8);
      state.computeFeed = results[8];
      state.energyLabels = results[9];
      state.trimObservations = results[10];
      state.catalogueFeed = results[11];
      state.radiusFeed = results[12];
      state.officialBrands = results[13];
      state.conditionFeed = results[14];
      state.conditionProfiles = results[15];
      return Promise.all([loadPublishedRows(state.manifest), maker, loadMarket(state.manifest),
        loadMarket(state.manifest,"data/metric-observations.json")]).then(function (loaded) {
        state.marketFeed = loaded[2];
        state.metricFeed = loaded[3];
        var latest = loaded[0];
        state.makerFeed = loaded[1];
        state.publishedRawRows = latest;
        initializeRows(latest);
        renderDataMeta(state.manifest, state.rows.length);
      });
    });
  }

  function initSync() {
    state.syncId = localStorage.getItem(STORAGE_SYNC_KEY) || DEFAULT_SYNC_ID || generateSyncId();
    localStorage.setItem(STORAGE_SYNC_KEY, state.syncId);
    state.githubToken = localStorage.getItem(STORAGE_GITHUB_TOKEN_KEY) || "";
    if (state.githubToken) {
      els.githubToken.placeholder = "已保存，留空保持不变";
    }
    loadCachedHistories();
    renderHistory();
    return loadRemoteHistory();
  }

  function refreshListingMonth() {
    if (!state.publishedRawRows || state.scopeMonth === beijingMonth()) { return; }
    var saved = snapshotFilters();
    initializeRows(state.publishedRawRows);
    renderDataMeta(state.manifest, state.rows.length);
    applySnapshot(saved);
  }

  if (typeof window.setInterval === "function") {
    window.setInterval(refreshListingMonth, 60000);
    window.addEventListener("focus", refreshListingMonth);
    window.addEventListener("pageshow", refreshListingMonth);
  }
  CarsCore.mountCatalogue(document);
  bindEvents();
  var tableResizeTimer = null;
  function handleWindowResize() {
    syncTableHeaderOffsets();
    if (state.mode !== "table") { return; }
    if (typeof window.clearTimeout === "function" && tableResizeTimer) { window.clearTimeout(tableResizeTimer); }
    if (typeof window.setTimeout === "function") {
      tableResizeTimer = window.setTimeout(refreshTableLayoutForViewport, 120);
    } else {
      refreshTableLayoutForViewport();
    }
  }
  if (typeof window.addEventListener === "function") { window.addEventListener("resize", handleWindowResize); }
  if (typeof window.ResizeObserver === "function") {
    var tableHeaderObserver = new window.ResizeObserver(syncTableHeaderOffsets);
    tableHeaderObserver.observe(els.tableHead);
  }
  if (typeof window.matchMedia === "function") {
    var mobileFilterMedia = window.matchMedia("(max-width: 720px)");
    if (typeof mobileFilterMedia.addEventListener === "function") {
      mobileFilterMedia.addEventListener("change", renderCenterFilters);
    }
  }
  loadData().then(function () {
    renderEverything();
    initSync();
  }).catch(function (error) {
    els.dataMeta.textContent = "数据加载失败，未展示不完整数据：" + error.message;
  });
}());
