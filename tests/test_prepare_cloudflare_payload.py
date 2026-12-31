import hashlib
import gzip
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import yaml


SCRIPT = Path(__file__).resolve().parents[1] / "scripts/prepare_cloudflare_payload.py"
spec = importlib.util.spec_from_file_location("cloudflare_payload_test", SCRIPT)
payload = importlib.util.module_from_spec(spec)
spec.loader.exec_module(payload)


class CloudflarePayloadTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.source = self.root / "site"
        self.output = self.root / "cf-site"
        (self.source / "data").mkdir(parents=True)
        (self.source / "index.html").write_text("verified frontend", encoding="utf-8")

    def test_retired_assets_are_rejected_before_cache_lookup(self):
        import subprocess
        self.setup_site([{"name":"kept"}])
        (self.source/"app.js").write_bytes(b"/* current */")
        result = payload.prepare_payload(self.source, self.output)
        payload.install_inventory_worker(self.output, result)
        routes = json.loads((self.output / "_routes.json").read_bytes())
        self.assertEqual(routes["include"], ["/*"])
        self.assertEqual(routes["exclude"], ["/"+result["files"]["latestJsonChunks"][0]["path"]])
        module = self.root / "inventory.mjs"
        module.write_bytes((self.output / "_worker.js").read_bytes())
        subprocess.run(["node","--input-type=module","-e", """
import worker from './inventory.mjs';
import assert from 'node:assert/strict';
const seen=[];
const env={ASSETS:{fetch(req){seen.push(new URL(req.url));return new Response('ok');}}};
const get=path=>worker.fetch(new Request('https://example.invalid'+path),env);
for (const path of ['/data/old_part00.json?cache=a','/data/market-observations.json.gz',
                    '/equipment-snapshot.json','/oem-snapshot.json','/config.js','/styles.css','/processing-baseline.zip']) {
  assert.equal((await get(path)).status,410);
}
assert.equal(seen.length,0);
for (const path of ['/','/app.js?v=4','/data/manifest.json','/data/latest.json?cache=b']) {
  assert.equal((await get(path)).status,200);
  assert.match(seen.at(-1).searchParams.get('inventory'),/^[a-f0-9]{64}$/);
}
assert.equal(seen.at(-1).searchParams.get('cache'),'b');
assert.equal(seen.at(-1).searchParams.get('inventory').length,64);
"""], cwd=self.root, check=True)

    def setup_site(self, rows, filtered=None):
        filtered = [] if filtered is None else filtered
        for name, data in (("latest.json", rows), ("latest_stamp.json", rows),
                           ("filtered.json", filtered), ("filtered_stamp.json", filtered)):
            (self.source / "data" / name).write_text(
                json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        (self.source / "data/full.csv").write_bytes(b"x" * 400)
        (self.source / "data/filtered.csv").write_text("id\n1\n", encoding="utf-8")
        manifest = {"rowCount": len(rows), "filteredRowCount": len(filtered), "date": "20261010",
                    "updatedAt": "2026-10-10T01:00:00Z", "files": {
                        "latestJson": "data/latest_stamp.json", "filteredJson": "data/filtered_stamp.json",
                        "latestCsv": "data/full.csv", "filteredCsv": "data/filtered.csv"}}
        (self.source / "data/manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

    def test_small_filtered_rejects_self_consistent_stale_chunks(self):
        self.setup_site([{"id": 1}], [{"id": 1}])
        manifest_path = self.source / "data/manifest.json"
        for wrong in ([{"id": 999}], [{"id": True}]):
            with self.subTest(wrong=wrong):
                raw = json.dumps(wrong).encode("utf-8")
                (self.source / "data/retained-filtered.json").write_bytes(raw)
                manifest = json.loads(manifest_path.read_bytes())
                manifest["files"]["filteredJsonChunks"] = [{
                    "path": "data/retained-filtered.json", "sha256": hashlib.sha256(raw).hexdigest(),
                    "size": len(raw), "rowCount": 1}]
                manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
                before = {p.relative_to(self.source): p.read_bytes()
                          for p in self.source.rglob("*") if p.is_file()}
                with self.assertRaisesRegex(ValueError, "reconstructed dataset differs"):
                    payload.prepare_payload(self.source, self.output, 1024)
                self.assertFalse(self.output.exists())
                self.assertEqual(before, {p.relative_to(self.source): p.read_bytes()
                                         for p in self.source.rglob("*") if p.is_file()})

    def test_small_filtered_valid_chunks_remain_verified_and_reused(self):
        self.setup_site([{"id": 1}], [{"id": 1}])
        path = self.source / "data/retained-filtered.json"
        path.write_bytes(b'[{"id":1}]')
        descriptor = {"path": "data/retained-filtered.json",
                      "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                      "size": path.stat().st_size, "rowCount": 1}
        manifest_path = self.source / "data/manifest.json"
        manifest = json.loads(manifest_path.read_bytes())
        manifest["files"]["filteredJsonChunks"] = [descriptor]
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
        result = payload.prepare_payload(self.source, self.output, 1024)
        self.assertEqual(result["files"]["filteredJsonChunks"], [descriptor])
        self.assertEqual((self.output / descriptor["path"]).read_bytes(), path.read_bytes())

    def test_filtered_chunks_without_complete_filtered_source_are_rejected(self):
        self.setup_site([{"id": 1}], [{"id": 1}])
        manifest_path = self.source / "data/manifest.json"
        manifest = json.loads(manifest_path.read_bytes())
        del manifest["files"]["filteredJson"]
        raw = b'[{"id":1}]'
        (self.source / "data/retained-filtered.json").write_bytes(raw)
        manifest["files"]["filteredJsonChunks"] = [{
            "path": "data/retained-filtered.json", "sha256": hashlib.sha256(raw).hexdigest(),
            "size": len(raw), "rowCount": 1}]
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "require a complete filtered dataset"):
            payload.prepare_payload(self.source, self.output, 1024)
        self.assertFalse(self.output.exists())

    def rows(self):
        return [{"id": i, "车型": "易车汉字🚗" * 5, "来源": "易车"} for i in range(5)]

    def test_full_raw_rows_order_and_facts_survive_non_ascii_shards(self):
        rows = self.rows()
        self.setup_site(rows, [{"id": 999, "默认筛选": True}])
        before = {p.relative_to(self.source): p.read_bytes() for p in self.source.rglob("*") if p.is_file()}
        manifest = payload.prepare_payload(self.source, self.output, 140)
        chunks = manifest["files"]["latestJsonChunks"]
        rebuilt = []
        for chunk in chunks:
            raw = (self.output / chunk["path"]).read_bytes()
            self.assertLessEqual(len(raw), 140)
            self.assertEqual(chunk["size"], len(raw))
            self.assertEqual(chunk["sha256"], hashlib.sha256(raw).hexdigest())
            decoded = json.loads(raw)
            self.assertEqual(chunk["rowCount"], len(decoded))
            rebuilt.extend(decoded)
        self.assertEqual(rebuilt, rows)
        self.assertEqual([row["id"] for row in rebuilt], list(range(5)))
        self.assertEqual(manifest["rowCount"], len(rows))
        self.assertEqual(manifest["files"]["filteredJson"], "data/filtered_stamp.json")
        self.assertTrue(manifest["files"]["latestJson"].endswith(".json.gz"))
        self.assertTrue(manifest["files"]["latestCsv"].endswith(".csv.gz"))
        with gzip.open(self.output / manifest["files"]["latestJson"], "rb") as stream:
            self.assertEqual(stream.read(), before[Path("data/latest_stamp.json")])
        with gzip.open(self.output / manifest["files"]["latestCsv"], "rb") as stream:
            self.assertEqual(stream.read(), before[Path("data/full.csv")])
        self.assertFalse((self.output / "data/latest.json").exists())
        self.assertFalse((self.output / "data/latest_stamp.json").exists())
        self.assertEqual(manifest["omittedDownloads"], [])
        self.assertEqual(before, {p.relative_to(self.source): p.read_bytes()
                                 for p in self.source.rglob("*") if p.is_file()})
        for value in manifest["files"].values():
            if isinstance(value, str):
                self.assertTrue((self.output / value).is_file())
            else:
                for chunk in value:
                    self.assertTrue((self.output / chunk["path"]).is_file())

    def test_exact_utf8_boundary_and_next_byte_make_another_shard(self):
        rows = [{"id": 1, "名": "汉🚗"}, {"id": 2, "名": "字🚗"}]
        complete = json.dumps(rows, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        chunks = payload.write_chunks(rows, self.source, "boundary", len(complete))
        self.assertEqual(len(chunks), 1)
        self.assertEqual(chunks[0]["size"], len(complete))
        chunks = payload.write_chunks(rows, self.source, "split", len(complete) - 1)
        self.assertEqual(len(chunks), 2)

    def test_oversized_single_row_fails_without_output_or_source_mutation(self):
        self.setup_site([{"id": 1, "名": "汉" * 100}])
        before = (self.source / "data/latest_stamp.json").read_bytes()
        with self.assertRaisesRegex(ValueError, "single latest row"):
            payload.prepare_payload(self.source, self.output, 100)
        self.assertFalse(self.output.exists())
        self.assertEqual((self.source / "data/latest_stamp.json").read_bytes(), before)

    def test_empty_full_dataset_rejected(self):
        self.setup_site([])
        with self.assertRaisesRegex(ValueError, "must not be empty"):
            payload.prepare_payload(self.source, self.output)
        self.assertFalse(self.output.exists())

    def test_large_filtered_dataset_also_sharded_without_data_loss(self):
        rows = self.rows()
        self.setup_site(rows, rows[:3])
        manifest = payload.prepare_payload(self.source, self.output, 140)
        self.assertTrue(manifest["files"]["filteredJson"].endswith(".json.gz"))
        payload.verify_chunks(self.output, manifest["files"]["filteredJsonChunks"], rows[:3], 140)
        self.assertEqual(manifest["filteredRowCount"], 3)

    def test_manifest_count_mismatch_and_missing_reference_fail_closed(self):
        self.setup_site(self.rows())
        path = self.source / "data/manifest.json"
        manifest = json.loads(path.read_text())
        manifest["rowCount"] = 1
        path.write_text(json.dumps(manifest))
        with self.assertRaisesRegex(ValueError, "rowCount"):
            payload.prepare_payload(self.source, self.output)
        manifest["rowCount"] = 5
        manifest["files"]["otherJson"] = "data/missing.json"
        path.write_text(json.dumps(manifest))
        with self.assertRaisesRegex(ValueError, "missing file"):
            payload.prepare_payload(self.source, self.output)
        self.assertFalse(self.output.exists())

    def test_corrupted_shard_fails_hash_verification(self):
        rows = [{"id": 1}]
        chunks = payload.write_chunks(rows, self.source, "latest", 100)
        (self.source / chunks[0]["path"]).write_bytes(b'[{"id":2}]')
        with self.assertRaisesRegex(ValueError, "hash mismatch"):
            payload.verify_chunks(self.source, chunks, rows, 100)

    def test_path_boundaries_and_existing_output_are_not_overwritten(self):
        self.setup_site(self.rows())
        for output in (self.source, self.source / "nested", self.root):
            with self.subTest(output=output), self.assertRaises(ValueError):
                payload.prepare_payload(self.source, output)
        self.output.mkdir()
        sentinel = self.output / "keep.txt"
        sentinel.write_text("keep")
        with self.assertRaisesRegex(ValueError, "already exists"):
            payload.prepare_payload(self.source, self.output)
        self.assertEqual(sentinel.read_text(), "keep")

    def test_duplicate_input_rows_remain_exactly_as_published(self):
        rows = [{"id": "same", "fact": "original"}, {"id": "same", "fact": "original"}]
        chunks = payload.write_chunks(rows, self.source, "latest", 40)
        payload.verify_chunks(self.source, chunks, rows, 40)
        self.assertEqual(sum(chunk["rowCount"] for chunk in chunks), 2)

    def test_market_observations_preserve_exact_bytes_and_original_binding(self):
        self.setup_site([{"id": 1}])
        relative = "data/market-observations.json"
        raw = json.dumps([{"易车|1": {"配置": ["日期", "汉🚗" * 2000]}}],
                         ensure_ascii=False, indent=2).encode()
        (self.source / relative).write_bytes(raw)
        path = self.source / "data/manifest.json"
        manifest = json.loads(path.read_bytes())
        original = {"path": relative, "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw)}
        manifest["files"]["additionalDataAssets"] = [original]
        path.write_text(json.dumps(manifest), encoding="utf-8")
        for cap in (len(raw), 8192):
            with self.subTest(cap=cap), mock.patch.object(payload, "CLOUDFLARE_MAX_BYTES", cap):
                output = self.root / str(cap)
                result = payload.prepare_payload(self.source, output, cap)
                assets = payload.checked_assets(output, result)
                if cap == len(raw):
                    self.assertIn(relative, assets)
                    self.assertEqual((output / relative).read_bytes(), raw)
                    self.assertEqual(result["compressedDownloads"], [])
                    continue
                [item] = result["compressedDownloads"]
                self.assertIn(item, result["files"]["additionalDataAssets"])
                self.assertNotIn(relative, assets)
                self.assertFalse((output / relative).exists())
                self.assertEqual(item["path"], relative + ".gz")
                self.assertEqual(item["originalPath"], relative)
                self.assertEqual(item["originalSha256"], original["sha256"])
                self.assertEqual(item["originalSize"], len(raw))
                self.assertEqual(item["compression"], "gzip")
                self.assertLessEqual(item["size"], cap)
                self.assertEqual(gzip.decompress((output / item["path"]).read_bytes()), raw)
        self.assertEqual((self.source / relative).read_bytes(), raw)
        self.assertEqual(json.loads(path.read_bytes()), manifest)

    def test_market_observations_reject_unbound_duplicate_and_tampered_input(self):
        self.setup_site([{"id": 1}])
        relative = "data/market-observations.json"
        raw = b'[{"key":{}}]'
        (self.source / relative).write_bytes(raw)
        path = self.source / "data/manifest.json"
        manifest = json.loads(path.read_bytes())
        descriptor = {"path": relative, "size": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}
        for entries in ([], [descriptor, descriptor], [{"path": relative}],
                        [dict(descriptor, sha256="0" * 64)]):
            manifest["files"]["additionalDataAssets"] = entries
            path.write_text(json.dumps(manifest), encoding="utf-8")
            with self.assertRaises(ValueError):
                payload.prepare_payload(self.source, self.output)
            self.assertFalse(self.output.exists())

    def test_unknown_oversized_asset_is_rejected_not_silently_dropped(self):
        self.setup_site(self.rows())
        (self.source / "opaque.bin").write_bytes(b"x" * 513)
        with mock.patch.object(payload, "CLOUDFLARE_MAX_BYTES", 512):
            with self.assertRaisesRegex(ValueError, "unsupported oversized asset"):
                payload.prepare_payload(self.source, self.output, 140)
        self.assertFalse(self.output.exists())
        self.assertEqual((self.source / "opaque.bin").stat().st_size, 513)

    def test_manifest_paths_cannot_escape_input_site(self):
        self.setup_site(self.rows())
        outside = self.root / "outside.json"
        outside.write_text('[{"id":1}]')
        manifest_path = self.source / "data/manifest.json"
        manifest = json.loads(manifest_path.read_text())
        manifest["files"]["latestJson"] = "../outside.json"
        manifest_path.write_text(json.dumps(manifest))
        with self.assertRaisesRegex(ValueError, "escapes site|path traversal"):
            payload.prepare_payload(self.source, self.output)
        self.assertFalse(self.output.exists())


    def test_complete_inventory_references_compressed_assets_not_deleted_csv(self):
        self.setup_site(self.rows())
        path = self.source / "data/manifest.json"
        manifest = json.loads(path.read_bytes())
        old = self.source / "data/full.csv"
        original = old.read_bytes()
        manifest["files"]["additionalDataAssets"] = [{"path": "data/full.csv",
            "sha256": hashlib.sha256(original).hexdigest(), "size": len(original), "role": "full-original-csv"}]
        path.write_text(json.dumps(manifest), encoding="utf-8")
        actual = payload.prepare_payload(self.source, self.output, 140)
        item = next(item for item in actual["files"]["additionalDataAssets"] if item["path"] == "data/full.csv.gz")
        self.assertEqual(item["role"], "full-original-csv")
        self.assertEqual(item["originalSha256"], hashlib.sha256(original).hexdigest())
        self.assertEqual(item["originalSize"], len(original))
        self.assertEqual(item["sha256"], hashlib.sha256((self.output / item["path"]).read_bytes()).hexdigest())
        self.assertEqual(old.read_bytes(), original)
        from prepare_cnb_pages import checked_assets
        self.assertIn("data/full.csv.gz", checked_assets(self.output, actual))

    def test_original_inventory_digest_must_pass_before_transform(self):
        self.setup_site(self.rows())
        path = self.source / "data/manifest.json"
        manifest = json.loads(path.read_bytes())
        manifest["files"]["additionalDataAssets"] = [{"path": "data/full.csv", "sha256": "0" * 64}]
        path.write_text(json.dumps(manifest), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "checksum mismatch"):
            payload.prepare_payload(self.source, self.output, 140)
        self.assertFalse(self.output.exists())
        self.assertEqual((self.source / "data/full.csv").read_bytes(), b"x" * 400)

    def test_large_download_retries_compression_without_losing_original_bytes(self):
        original = b"1234567890abcdef" * 16384
        source = self.source / "data/latest.json"
        source.write_bytes(original)
        cap = len(gzip.compress(original, compresslevel=1, mtime=0)) - 1
        with mock.patch.object(payload, "CLOUDFLARE_MAX_BYTES", cap):
            item = payload.compress_exact_download(source, self.source)
        packed = (self.source / item["path"]).read_bytes()
        self.assertLessEqual(len(packed), cap)
        self.assertEqual(gzip.decompress(packed), original)
        self.assertEqual(item["originalSha256"], hashlib.sha256(original).hexdigest())

    def test_over_limit_after_every_attempt_retains_original(self):
        source = self.source / "data/latest.json"
        source.write_bytes(b"[]")
        with mock.patch.object(payload, "CLOUDFLARE_MAX_BYTES", 10):
            with self.assertRaisesRegex(ValueError, "exceeds Cloudflare asset limit: latest.json"):
                payload.compress_exact_download(source, self.source)
        self.assertEqual(source.read_bytes(), b"[]")
        self.assertFalse(source.with_name("latest.json.gz").exists())

    def test_gzip_name_collision_preserves_both_original_input_files(self):
        self.setup_site(self.rows())
        collision = self.source / "data/full.csv.gz"
        collision.write_bytes(b"existing unique artifact")
        with self.assertRaises(FileExistsError):
            payload.prepare_payload(self.source, self.output, 140)
        self.assertEqual(collision.read_bytes(), b"existing unique artifact")
        self.assertEqual((self.source / "data/full.csv").read_bytes(), b"x" * 400)
        self.assertFalse(self.output.exists())

    def test_same_value_different_json_type_cannot_pass_existing_chunk_verification(self):
        chunks = payload.write_chunks([{"id": 1, "flag": True}], self.source, "typed", 200)
        with self.assertRaisesRegex(ValueError, "differs in rows"):
            payload.verify_chunks(self.source, chunks, [{"id": 1, "flag": 1}], 200)

    def test_valid_existing_complete_chunks_are_reused_without_duplicate_row_files(self):
        rows = self.rows()
        self.setup_site(rows)
        path = self.source / "data/manifest.json"
        manifest = json.loads(path.read_bytes())
        original_chunks = payload.write_chunks(rows, self.source, "original", 140)
        manifest["files"]["latestJsonChunks"] = original_chunks
        path.write_text(json.dumps(manifest), encoding="utf-8")
        actual = payload.prepare_payload(self.source, self.output, 140)
        self.assertEqual(actual["files"]["latestJsonChunks"], original_chunks)
        self.assertFalse((self.output / "data/latest_chunks").exists())

    def test_valid_larger_input_chunks_are_verified_then_repacked_without_losing_originals(self):
        rows = self.rows()
        self.setup_site(rows)
        path = self.source / "data/manifest.json"
        manifest = json.loads(path.read_bytes())
        original_chunks = payload.write_chunks(rows, self.source, "oldlarger", 500)
        self.assertTrue(any(item["size"] > 140 for item in original_chunks))
        manifest["files"]["latestJsonChunks"] = original_chunks
        path.write_text(json.dumps(manifest), encoding="utf-8")
        actual = payload.prepare_payload(self.source, self.output, 140)
        payload.verify_chunks(self.output, actual["files"]["latestJsonChunks"], rows, 140)
        for item in original_chunks:
            self.assertEqual((self.output / item["path"]).read_bytes(), (self.source / item["path"]).read_bytes())


class CloudflareWorkflowTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        workflow = yaml.safe_load((SCRIPT.parents[1] / ".cnb.yml").read_text(encoding="utf-8"))

        def jobs(value):
            if isinstance(value, dict):
                if isinstance(value.get("stages"), list):
                    yield value
                for child in value.values():
                    yield from jobs(child)
            elif isinstance(value, list):
                for child in value:
                    yield from jobs(child)

        cls.publish_jobs = [job for job in jobs(workflow)
                            if any(stage.get("name") == "组装Cloudflare完整分片"
                                   for stage in job["stages"])]
        cls.gh_workflow = yaml.safe_load((SCRIPT.parents[1] / ".github/workflows/cnb-pages.yml").read_text(encoding="utf-8"))

    def test_both_workflows_publish_full_primary_site_before_cloudflare_sharding(self):
        if not self.publish_jobs:
            # Post-AWS-cutover: Cloudflare publication runs in GitHub Actions deploy_cloudflare job
            cf_job = self.gh_workflow["jobs"]["deploy_cloudflare"]
            steps = cf_job["steps"]
            scripts = "\n".join(str(s.get("run", "")) for s in steps)
            self.assertIn("prepare_cnb_pages.py --archive release/verified-site.zip", scripts)
            self.assertIn("prepare_cloudflare_payload.py --input cnb-site --output cf-site", scripts)
            self.assertIn("pages deploy", scripts)
            self.assertIn("cf-site", scripts)
            return
        self.assertEqual(len(self.publish_jobs), 2)
        for job in self.publish_jobs:
            stages = job["stages"]
            names = [stage.get("name") for stage in stages]
            release_index = names.index("推送数据到GitHub Release")
            prepare_index = names.index("组装Cloudflare完整分片")
            cloudflare_index = names.index("发布到Cloudflare Pages")
            with self.subTest(job=names):
                self.assertLess(names.index("验证渲染数据"), release_index)
                self.assertLess(release_index, prepare_index)
                self.assertLess(prepare_index, cloudflare_index)
                self.assertIn("publish_github_release.py --site-dir site", stages[release_index]["script"])
                self.assertIn("prepare_cloudflare_payload.py --input site --output cf-site",
                              stages[prepare_index]["script"])
                self.assertIn("pages deploy cf-site", stages[cloudflare_index]["script"])

    def test_python_sharding_and_node_upload_use_their_own_runtime_stages(self):
        if not self.publish_jobs:
            cf_steps = self.gh_workflow["jobs"]["deploy_cloudflare"]["steps"]
            uses = [str(s.get("uses", "")) for s in cf_steps]
            self.assertTrue(any("setup-python" in u for u in uses))
            self.assertTrue(any("setup-node" in u for u in uses))
            return
        self.assertEqual(len(self.publish_jobs), 2)
        for job in self.publish_jobs:
            named = {stage.get("name"): stage for stage in job["stages"]}
            prepare = named["组装Cloudflare完整分片"]
            deploy = named["发布到Cloudflare Pages"]
            inherited_image = job.get("docker", {}).get("image", "")
            self.assertTrue(prepare.get("image", inherited_image).startswith("python:"))
            self.assertTrue(deploy.get("image", inherited_image).startswith("node:"))
            self.assertNotIn("python ", deploy["script"])
            self.assertNotIn("prepare_cloudflare_payload", deploy["script"])

    def test_no_size_based_deletion_or_filtered_to_latest_alias_in_either_pipeline(self):
        if not self.publish_jobs:
            cf_steps = self.gh_workflow["jobs"]["deploy_cloudflare"]["steps"]
            scripts = "\n".join(str(s.get("run", "")) for s in cf_steps)
            self.assertNotRegex(scripts, r"(?m)\b(?:cp|ln|mv)\s+[^\n;]*filtered[^\n;]*latest")
            self.assertNotRegex(scripts, r"(?m)\bfind\s+(?:site|cnb-site|cf-site)[^\n]*-size[^\n]*(?:-delete|\brm\b)")
            return
        self.assertEqual(len(self.publish_jobs), 2)
        for job in self.publish_jobs:
            scripts = "\n".join(str(stage.get("script", "")) for stage in job["stages"])
            self.assertNotRegex(scripts, r"(?m)\b(?:cp|ln|mv)\s+[^\n;]*filtered[^\n;]*latest")
            self.assertNotRegex(scripts, r"(?m)\bfind\s+(?:site|cf-site)[^\n]*-size[^\n]*(?:-delete|\brm\b)")


if __name__ == "__main__":
    unittest.main()
