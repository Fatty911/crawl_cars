import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "crawl_dongchedi.py"


def load_module():
    old_argv = sys.argv[:]
    sys.argv = [str(SCRIPT)]
    try:
        spec = importlib.util.spec_from_file_location("crawl_dongchedi_test", SCRIPT)
        if spec is None or spec.loader is None:
            raise RuntimeError(f"cannot load {SCRIPT}")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    finally:
        sys.argv = old_argv


class DongchediApiPayloadTest(unittest.TestCase):
    def setUp(self):
        self.module: Any = load_module()
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.module.dcd_dir = str(root / "dongchedi")
        self.module.dcd_json_dir = str(root / "dongchedi" / "json")
        self.module.dcd_exception_dir = str(root / "dongchedi" / "exception")
        Path(self.module.dcd_json_dir).mkdir(parents=True)
        Path(self.module.dcd_exception_dir).mkdir(parents=True)
        self.module.progress_file = str(root / "dongchedi" / "progress.json")
        self.module.progress = {}
        self.module.MIN_YEAR = 2022

    def tearDown(self):
        self.tmp.cleanup()

    def test_brand_heat_sort_keeps_ranked_round_robin_before_unranked(self):
        rows = [
            {"id": "u1", "brand": "冷门乙", "name": "冷门乙一"},
            {"id": "b1", "brand": "比亚迪", "name": "比亚迪一"},
            {"id": "g1", "brand": "吉利汽车", "name": "吉利一"},
            {"id": "b2", "brand": "比亚迪", "name": "比亚迪二"},
            {"id": "u2", "brand": "冷门甲", "name": "冷门甲一"},
            {"id": "g2", "brand": "吉利汽车", "name": "吉利二"},
        ]
        original = [dict(row) for row in rows]

        ordered = self.module.sort_series_by_brand_heat(rows)

        self.assertEqual(rows, original)
        self.assertEqual(["b1", "g1", "b2", "g2", "u1", "u2"], [row["id"] for row in ordered])

    def test_brand_heat_sort_handles_empty_and_all_unranked_without_mutation(self):
        rows = [
            {"id": "z1", "brand": "冷门乙", "name": "一"},
            {"id": "a1", "brand": "冷门甲", "name": "二"},
            {"id": "z2", "brand": "冷门乙", "name": "三"},
        ]
        original = [dict(row) for row in rows]

        self.assertEqual([], self.module.sort_series_by_brand_heat([]))
        self.assertEqual(["z1", "a1", "z2"], [row["id"] for row in self.module.sort_series_by_brand_heat(rows)])
        self.assertEqual(rows, original)

    def test_fetch_series_entity_payload_batches_car_ids(self):
        calls = []

        def fake_request(url, params=None):
            calls.append((url, params))
            if "garage" in url:
                return {
                    "status": 0,
                    "message": "success",
                    "data": {
                        "list": [
                            {
                                "name": "2026",
                                "data": [
                                    {
                                        "data": [
                                            {"info": {"id": 256890}},
                                            {"info": {"car_id": "256891"}},
                                        ]
                                    }
                                ],
                            }
                        ]
                    },
                }
            return {
                "status": "success",
                "message": "data is load",
                "data": {
                    "car_info": [
                        {"car_name": "A", "car_year": "2026款", "official_price": "10万", "brand_name": "测试", "info": {"fuel": {"value": "汽油"}}},
                    ],
                    "properties": [{"key": "fuel", "text": "燃油类型"}],
                },
            }

        self.module._request_dongchedi_json = fake_request
        payload = self.module.fetch_series_entity_payload({"id": "3504", "name": "测试车系", "brand": "测试"})
        self.assertEqual(payload["car_ids"], ["256890", "256891"])
        self.assertEqual(payload["data"]["car_info"][0]["car_name"], "A")
        self.assertEqual(calls[0][1], {"no_sales": 1})
        self.assertEqual(calls[1][1], {"car_id_list": "256890,256891"})

    def test_comparison_joins_reordered_ids_and_only_fills_named_missing_scalars(self):
        series = dict(id="3504", name="银河E5", brand="吉利银河")
        cars = [dict(car_id=n, series_id=3504, series_name="银河E5", car_name=f"版本{n}",
                     car_year="2026", official_price="12万", info={"energy": {"value": "纯电动"}})
                for n in (31, 32)]
        cars[1]["info"]["r"] = {"value": "5.9m"}
        props = [dict(key="r", text="最小转弯半径"), dict(key="cost", text="6万公里保养总成本预估"),
                 dict(key="trunk", text="前部行李舱容积(L)"), dict(key="other", text="最小转弯直径")]
        table = dict(properties=props, car_info=[
            dict(car, info=dict(r=dict(value=f"5.{n}m"), cost=dict(value="1234元"),
                                trunk=dict(value="50"), other=dict(value="10m")))
            for n, car in reversed(list(enumerate(cars, 1)))])

        def html():
            data = json.dumps(dict(props=dict(pageProps=dict(rawData=table))))
            return f'<script type="application/json" id="__NEXT_DATA__">{data}</script>'

        api = [dict(status=0, data=dict(list=[dict(info=dict(id=n)) for n in (31, 32)])),
               dict(status="success", data=dict(car_info=cars, properties=props[:1]))]
        with mock.patch.object(self.module, "_request_dongchedi_json", side_effect=api), \
                mock.patch("requests.get") as get:
            response = get.return_value.__enter__.return_value
            response.status_code = 200
            response.iter_content.return_value = [html().encode()]
            payload = self.module.fetch_series_entity_payload(series)
            self.assertTrue(get.call_args.args[0].endswith("/params-carIds-31-32"))
            self.assertFalse(get.call_args.kwargs["allow_redirects"])
        Path(self.module.dcd_json_dir, "3504.json").write_text(json.dumps(payload), encoding="utf8")
        rows, headers = self.module.parse_config_pages([series])
        self.assertEqual([r["最小转弯半径"] for r in rows], ["5.1m", "5.9m"])
        self.assertEqual(rows[0]["6万公里保养总成本预估"], "1234元")
        self.assertEqual(rows[1]["前部行李舱容积(L)"], "50")
        self.assertNotIn("最小转弯直径", headers)
        by_id = {str(c["car_id"]): c for c in cars}
        bad = table["car_info"][0]
        bad["info"]["r"]["value"] = "4.5m（特定模式）"
        self.assertNotIn("最小转弯半径", self.module._comparison_readings(html(), by_id)["32"])
        for change in [dict(car_year="2025"), dict(car_id=31), dict(series_id=1), dict(official_price="10万")]:
            with mock.patch.dict(bad, change), self.assertRaises(ValueError):
                self.module._comparison_readings(html(), by_id)
        for invalid in ["", '<script id="__NEXT_DATA__">{"page":"/login-required"}</script>']:
            with self.assertRaises(ValueError):
                self.module._comparison_readings(invalid, by_id)

    def test_trim_budget_rejects_before_fetching_entity_config(self):
        calls = []

        def garage_only(url, params=None):
            calls.append(url)
            self.assertIn("garage", url)
            return {"status": 0, "data": {"list": [
                {"info": {"id": 256890}},
                {"info": {"id": 256891}},
            ]}}

        self.module._request_dongchedi_json = garage_only
        with self.assertRaisesRegex(ValueError, "trim request budget"):
            self.module.fetch_series_entity_payload({"id": "3504"}, max_cars=1)
        self.assertEqual(len(calls), 1)

    def test_trim_budget_narrows_to_on_sale_trims_before_failing(self):
        requests_seen = []

        def fake_get(url, params=None):
            requests_seen.append((url, params))
            if "garage" in url:
                return {"status": 0, "data": {"list": [
                    {"info": {"id": 1001, "sale_status": 2}},
                    {"info": {"id": 1002, "sale_status": 2}},
                    {"info": {"id": 1003, "sale_status": 0}},
                    {"info": {"id": 1004, "sale_status": 0}},
                ]}}
            return {
                "status": "success",
                "message": "success",
                "data": {"car_info": [{"car_id": 1003, "info": {}}, {"car_id": 1004, "info": {}}], "properties": []},
            }

        self.module._request_dongchedi_json = fake_get
        payload = self.module.fetch_series_entity_payload({"id": "214", "name": "奔驰E级", "brand": "奔驰"}, max_cars=2)
        self.assertEqual(payload["car_ids"], ["1003", "1004"])
        self.assertEqual(len(requests_seen), 2)

        with self.assertRaisesRegex(ValueError, "trim request budget"):
            self.module.fetch_series_entity_payload({"id": "214", "name": "奔驰E级", "brand": "奔驰"}, max_cars=1)

    def test_extract_car_sale_status_maps_garage_info(self):
        payload = {
            "data": {
                "list": [
                    {"data": [{"data": [
                        {"info": {"id": 262806, "sale_status": 0}},
                        {"info": {"id": 253394, "sale_status": 2}},
                        {"info": {"id": 253395, "sale_status": 1}},
                        {"info": {"id": 1, "sale_status": 9}},
                    ]}]}
                ]
            }
        }
        self.assertEqual(
            self.module._extract_car_sale_status(payload),
            {"262806": "在售", "253394": "停售", "253395": "停售"},
        )

    def test_garage_dealer_quote_requires_one_real_price_per_id(self):
        entries = [{"info": {"id": i, "price": "99万", "dealer_price": v}}
                   for i, v in [(1, "12万"), (2, "0.0万"), (3, "10万"), (3, "11万"), (4, "暂无报价")]]
        data = {"data": {"list": [{"data": [{"data": entries}]}]}}
        self.assertEqual(self.module._garage_quotes(data), {"1": "12万"})

    def test_fetch_series_entity_payload_keeps_garage_sale_status(self):
        responses = iter(
            [
                {
                    "status": 0,
                    "message": "success",
                    "data": {"list": [{"data": [{"data": [{"info": {"id": 256890, "sale_status": 0}},
                                                       {"info": {"id": 256891, "sale_status": 2}}]}]}]},
                },
                {
                    "status": "success",
                    "message": "data is load",
                    "data": {
                        "car_info": [
                            {"car_id": 256890, "car_name": "A", "car_year": "2026款", "official_price": "10万", "brand_name": "测试", "info": {}},
                            {"car_id": 256891, "car_name": "B", "car_year": "2026款", "official_price": "11万", "brand_name": "测试", "info": {}},
                        ],
                        "properties": [],
                    },
                },
            ]
        )
        self.module._request_dongchedi_json = lambda url, params=None: next(responses)
        payload = self.module.fetch_series_entity_payload({"id": "3504", "name": "测试车系", "brand": "测试"})
        self.assertEqual(payload["car_sale_status"], {"256890": "在售", "256891": "停售"})

    def test_parse_config_pages_emits_per_car_sale_status(self):
        cache = {
            "source": "dongchedi_entity_api",
            "series_info": {"id": "3504", "name": "测试车系", "brand": "测试"},
            "car_ids": ["256890", "256891"],
            "car_sale_status": {"256890": "在售", "256891": "停售"},
            "dealer_quotes": {"256891": "9.8万"},
            "dealer_observed": "2026-12-12",
            "data": {
                "car_info": [
                    {"car_id": 256890, "car_name": "A", "car_year": "2026款", "official_price": "10万", "brand_name": "测试",
                     "info": {"level": {"value": "中型车"}, "fuel": {"value": "纯电动"}}},
                    {"car_id": 256891, "car_name": "B", "car_year": "2026款", "official_price": "11万", "brand_name": "测试",
                     "info": {"level": {"value": "中型车"}, "fuel": {"value": "纯电动"}}},
                ],
                "properties": [{"key": "level", "text": "级别"}, {"key": "fuel", "text": "能源类型"}],
            },
        }
        cache_path = Path(self.module.dcd_json_dir) / "3504.json"
        cache_path.write_text(json.dumps(cache, ensure_ascii=False), encoding="utf-8")
        rows, headers = self.module.parse_config_pages([{"id": "3504", "name": "测试车系", "brand": "测试"}])
        self.assertIn("上市状态_懂车帝", headers)
        by_name = {row["车型名称"]: row for row in rows}
        self.assertEqual(by_name["A"]["上市状态_懂车帝"], "在售")
        self.assertEqual(by_name["B"]["上市状态_懂车帝"], "停售")
        self.assertEqual(by_name["B"]["经销商参考价"], "9.8万")
        self.assertEqual(by_name["B"]["报价采集日期"], "2026-12-12")
        self.assertNotEqual(by_name["A"].get("经销商参考价"), "9.8万")

    def test_fetch_series_entity_payload_accepts_successful_empty_entity_data(self):
        responses = iter(
            [
                {
                    "status": 0,
                    "message": "success",
                    "data": {"list": [{"car_id": 256890}]},
                },
                {
                    "status": "success",
                    "message": "data is load",
                    "data": {"car_info": [], "properties": []},
                },
            ]
        )
        self.module._request_dongchedi_json = lambda url, params=None: next(responses)

        payload = self.module.fetch_series_entity_payload(
            {"id": "3504", "name": "测试车系", "brand": "测试"}
        )

        self.assertTrue(payload["terminal_empty"])
        self.assertEqual(payload["empty_reason"], "entity_no_car_info")
        self.assertEqual(payload["empty_car_ids"], ["256890"])

    def test_fetch_series_entity_payload_accepts_successful_empty_garage(self):
        self.module._request_dongchedi_json = lambda url, params=None: {
            "status": 0,
            "message": "success",
            "data": {"list": []},
        }

        payload = self.module.fetch_series_entity_payload(
            {"id": "24972", "name": "测试空车系", "brand": "测试"}
        )

        self.assertTrue(payload["terminal_empty"])
        self.assertEqual(payload["empty_reason"], "garage_no_car_ids")
        self.assertEqual(payload["data"], {"car_info": [], "properties": []})

    def test_fetch_series_entity_payload_keeps_valid_batches_and_empty_properties(self):
        self.module.DCD_ENTITY_BATCH_SIZE = 1
        responses = iter(
            [
                {
                    "status": 0,
                    "message": "success",
                    "data": {"list": [{"car_id": 256890}, {"car_id": 256891}]},
                },
                {
                    "status": "success",
                    "data": {"car_info": [], "properties": []},
                },
                {
                    "status": "success",
                    "data": {"car_info": [{"car_name": "A"}], "properties": []},
                },
            ]
        )
        self.module._request_dongchedi_json = lambda url, params=None: next(responses)

        payload = self.module.fetch_series_entity_payload(
            {"id": "3504", "name": "测试车系", "brand": "测试"}
        )

        self.assertNotIn("terminal_empty", payload)
        self.assertEqual(payload["empty_car_ids"], ["256890"])
        self.assertEqual(payload["data"]["car_info"], [{"car_name": "A"}])
        self.assertEqual(payload["data"]["properties"], [])

    def test_fetch_series_entity_payload_rejects_malformed_entity_data(self):
        responses = iter(
            [
                {"status": 0, "data": {"list": [{"car_id": 256890}]}},
                {"status": "success", "data": {"car_info": {}, "properties": []}},
            ]
        )
        self.module._request_dongchedi_json = lambda url, params=None: next(responses)

        with self.assertRaisesRegex(RuntimeError, "car_info 类型异常"):
            self.module.fetch_series_entity_payload(
                {"id": "3504", "name": "测试车系", "brand": "测试"}
            )

    def test_request_retries_transient_network_errors(self):
        import requests

        response = mock.Mock()
        response.json.return_value = {"status": "success"}
        transient_errors = [
            requests.exceptions.SSLError("unexpected EOF"),
            requests.exceptions.ReadTimeout("read timed out"),
            response,
        ]

        with mock.patch("requests.get", side_effect=transient_errors) as get, mock.patch.object(
            self.module.time, "sleep"
        ) as sleep:
            payload = self.module._request_dongchedi_json("https://example.test/api")

        self.assertEqual({"status": "success"}, payload)
        self.assertEqual(3, get.call_count)
        self.assertEqual([mock.call(1), mock.call(2)], sleep.call_args_list)

    def test_request_reraises_after_three_transient_failures(self):
        import requests

        error = requests.exceptions.ConnectionError("proxy unavailable")
        with mock.patch("requests.get", side_effect=error) as get, mock.patch.object(
            self.module.time, "sleep"
        ) as sleep:
            with self.assertRaises(requests.exceptions.ConnectionError):
                self.module._request_dongchedi_json("https://example.test/api")

        self.assertEqual(3, get.call_count)
        self.assertEqual([mock.call(1), mock.call(2)], sleep.call_args_list)

    def test_parse_entity_api_payload_and_reject_login_shell(self):
        api_payload = {
            "source": "dongchedi_entity_api",
            "series_info": {"id": "3504", "name": "银河E5", "brand": "吉利银河"},
            "car_ids": ["256890"],
            "data": {
                "car_info": [
                    {
                        "car_name": "银河E5 2026款 探索版",
                        "car_year": "2026款",
                        "official_price": "10.98万",
                        "brand_name": "吉利银河",
                        "info": {"energy": {"value": "纯电动"}, "range": {"value": "530"}},
                    }
                ],
                "properties": [
                    {"key": "energy", "text": "能源类型"},
                    {"key": "range", "text": " CLTC纯电续航 "},
                ],
            },
        }
        Path(self.module.dcd_json_dir, "3504.json").write_text(json.dumps(api_payload, ensure_ascii=False), encoding="utf-8")
        login_shell = {"page": "/login-required", "props": {"pageProps": {"redirect": "/auto/params-carIds-x-3505"}}}
        Path(self.module.dcd_json_dir, "3505.html").write_text(
            f'<script id="__NEXT_DATA__">{json.dumps(login_shell)}</script>', encoding="utf-8"
        )

        rows, headers = self.module.parse_config_pages([
            {"id": "3504", "name": "银河E5", "brand": "吉利银河"},
            {"id": "3505", "name": "登录壳", "brand": "测试"},
        ])

        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["品牌"], "吉利银河")
        self.assertEqual(rows[0]["车系ID"], "3504")
        self.assertEqual(rows[0]["车型名称"], "银河E5 2026款 探索版")
        self.assertEqual(rows[0]["年款"], "2026款")
        self.assertIn("CLTC纯电续航", headers)

    def test_parse_entity_api_payload_fills_missing_year_from_model_name(self):
        api_payload = {
            "source": "dongchedi_entity_api",
            "series_info": {"id": "3506", "name": "银河E5", "brand": "吉利银河"},
            "car_ids": ["256891"],
            "data": {
                "car_info": [
                    {
                        "car_name": "银河E5 2026款 探索版",
                        "car_year": "",
                        "official_price": "10.98万",
                        "brand_name": "吉利银河",
                        "info": {"energy": {"value": "纯电动"}},
                    }
                ],
                "properties": [{"key": "energy", "text": "能源类型"}],
            },
        }
        Path(self.module.dcd_json_dir, "3506.json").write_text(json.dumps(api_payload, ensure_ascii=False), encoding="utf-8")

        rows, _ = self.module.parse_config_pages([{"id": "3506", "name": "银河E5", "brand": "吉利银河"}])

        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["车型名称"], "银河E5 2026款 探索版")
        self.assertEqual(rows[0]["年款"], "2026")


    def test_two_numbered_choices_are_never_package_descriptions(self):
        from scripts.market_updates import trim_readings

        pair = {"key": "speaker", "text": "扬声器数量(个)", "type": 3, "sub_list": [
            {"key": "speaker_speaker_count_1", "text": 1},
            {"key": "speaker_speaker_count_2", "text": 2}]}
        sensors = {"key": "camera_count_v4", "text": "摄像头数量", "type": 3, "sub_list": [
            {"key": "camera_count_v4_1", "text": 1},
            {"key": "camera_count_v4_2", "text": 2}]}
        native = {"id": "1234", "name": "样本", "brand": "示例"}
        cars = []
        for i, grades in enumerate([("●", "○ 12,000元"), ("-", "●"), ("待查", "待查")], 1):
            info = {"冬季包_1": {"value": "方向盘加热"}, "冬季包_2": {"value": "选装"}}
            for prop in [pair, sensors]:
                for child, grade in zip(prop["sub_list"], grades):
                    info[child["key"]] = {"value": grade}
            cars.append({"car_name": f"2026款 第{i}版", "car_year": "2026款", "car_id": 73000+i, "info": info})
        saved = {"source": "dongchedi_entity_api", "series_info": native,
                 "data": {"properties": [pair, sensors], "car_info": cars}}
        Path(self.module.dcd_json_dir, "1234.json").write_text(json.dumps(saved), encoding="utf8")
        rows, _ = self.module.parse_config_pages([native])
        self.assertEqual(len(rows), 3)
        for row, expected in zip(rows, [["1", ["2"]], ["2", []], None]):
            self.assertEqual(list(json.loads(row["选装包列表"])), ["冬季包"])
            for field in ("扬声器数量", "摄像头数量"):
                self.assertEqual(trim_readings(row).get(field), expected)
        self.assertNotIn("12000", json.dumps(trim_readings(rows[0])))

    def test_v4_slot_number_without_a_declared_name_is_not_a_quantity(self):
        from scripts.market_updates import trim_readings

        entity = {"id": "1235", "name": "样本", "brand": "示例"}
        data = {"properties": [], "car_info": [{
            "car_name": "2026款 A", "car_year": "2026款", "car_id": 78901,
            "info": {"camera_count_v4_1": {"value": "前视"}, "camera_count_v4_2": {"value": "后视"}}}]}
        Path(self.module.dcd_json_dir, "1235.json").write_text(json.dumps(
            {"source": "dongchedi_entity_api", "series_info": entity, "data": data}), encoding="utf8")
        rows, _ = self.module.parse_config_pages([entity])
        self.assertEqual(rows[0]["摄像头数量"], "前视|后视")
        self.assertNotIn("选装包列表", rows[0])
        self.assertNotIn("摄像头数量", trim_readings(rows[0]))

    def test_option_package_pair_is_published_only_as_structured_data(self):
        api_payload = {
            "source": "dongchedi_entity_api",
            "series_info": {"id": "3507", "name": "银河E5", "brand": "吉利银河"},
            "data": {
                "car_info": [{
                    "car_name": "银河E5 2026款 探索版",
                    "car_year": "2026款",
                    "brand_name": "吉利银河",
                    "info": {
                        " 冬季包_1": {"value": "方向盘加热"},
                        " 冬季包_2": {"value": "选装"},
                        "安全轮胎_1": {"value": "支持"},
                        "camera_count_v4_1": {"value": "前视"},
                        "camera_count_v4_2": {"value": "后视"},
                        "camera_count_v4_3": {"value": "环视"},
                    },
                }],
                "properties": [],
            },
        }
        Path(self.module.dcd_json_dir, "3507.json").write_text(json.dumps(api_payload, ensure_ascii=False), encoding="utf-8")

        rows, headers = self.module.parse_config_pages([{"id": "3507", "name": "银河E5", "brand": "吉利银河"}])

        packages = json.loads(rows[0]["选装包列表"])
        self.assertEqual(packages["冬季包"], {"描述": "方向盘加热", "状态": "选装"})
        self.assertNotIn("冬季包", rows[0])
        self.assertNotIn("冬季包", headers)
        self.assertEqual(rows[0]["安全轮胎_1"], "支持")
        self.assertEqual(rows[0]["摄像头数量"], "前视|后视|环视")


if __name__ == "__main__":
    unittest.main()
