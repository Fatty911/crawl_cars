"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

const providers = new Map([["汽车之家", "autohome"], ["懂车帝", "dongchedi"], ["易车", "yiche"]]);

function baseline(site) {
  if (!site) return [];
  const manifest = JSON.parse(fs.readFileSync(path.join(site, "data/manifest.json")));
  const name = "data/sku-link-gaps.json";
  const entries = (manifest.files.additionalDataAssets || []).filter(item => item.path === name);
  if (!entries.length) return [];
  assert.equal(entries.length, 1);
  const bytes = fs.readFileSync(path.join(site, name));
  assert.equal(bytes.length, entries[0].size);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), entries[0].sha256);
  const report = JSON.parse(bytes);
  assert.equal(report.schema, 1);
  assert.ok(Array.isArray(report.gaps));
  return report.gaps;
}

// Count only the anchors in the expanded parameter list. "暂无可确认" and
// evidence notes are not links, even when a provider appears in 数据来源.
function expandedLinks(hooks, row) {
  const details = hooks.skuDetails(row, row["车型名称"]);
  details.open = true;
  details.listeners.toggle();
  const list = details.children.find(child => child.className === "sku-source-links");
  const anchors = list.children.flatMap(li => li.children).filter(el => el.tagName === "A");
  const sources = hooks.sources(row);
  assert.equal(anchors.length, sources.length);
  const result = {};
  for (const anchor of anchors) {
    const link = sources.find(item => item.url === anchor.href);
    assert.ok(link && providers.has(link.source) && /^https:\/\//.test(anchor.href));
    const provider = providers.get(link.source);
    assert.ok(!result[provider] && /^[1-9][0-9]{0,11}$/.test(link.id));
    result[provider] = link.id;
  }
  return result;
}

function measure(hooks, priorSite) {
  const selected = new Set(hooks.getFilteredRows());
  const month = hooks.currentYearMonthKey();
  const counts = [0, 0, 0, 0], selectedCounts = [0, 0, 0, 0];
  const gaps = [], owners = new Map();
  const key = (sku, anchor) => JSON.stringify([sku.brand, sku.series, sku.year, ...anchor]);
  for (const row of hooks.state.rows) {
    if (!hooks.rowIsOnSale(row, month)) continue;
    const links = expandedLinks(hooks, row);
    const sku = { brand: String(row["品牌"] || ""), series: String(row["车系"] || ""), year: hooks.modelYear(row),
      trim: String(row["车型名称"] || ""), energy: hooks.skuEnergy(row), selected: selected.has(row), links };
    const entries = Object.entries(links);
    counts[entries.length]++;
    if (sku.selected) selectedCounts[entries.length]++;
    if (entries.length < 2) gaps.push(sku);
    for (const anchor of entries) {
      const id = key(sku, anchor);
      owners.set(id, owners.has(id) ? null : sku);
    }
  }
  // Vanished rows, ambiguous IDs and rows without an anchor are not fixes.
  const previous = { recoveredAnchors: 0, recoveredSkus: 0, single: 0, unconfirmed: 0 };
  const prior = baseline(priorSite);
  const keys = prior.map(sku => {
    const [anchor] = Object.entries(sku.links);
    return sku.year && anchor ? key(sku, anchor) : null;
  });
  const seen = new Set(), ambiguous = new Set();
  for (const id of keys) {
    if (seen.has(id)) ambiguous.add(id);
    seen.add(id);
  }
  const recovered = new Set();
  for (const id of keys) {
    const sku = !ambiguous.has(id) && owners.get(id);
    if (!sku) previous.unconfirmed++;
    else if (Object.keys(sku.links).length === 1) previous.single++;
    else {
      previous.recoveredAnchors++;
      recovered.add(sku);
    }
  }
  previous.recoveredSkus = recovered.size;
  return { schema: 1, counts, selectedCounts, previous, gaps };
}

module.exports = { measure };
