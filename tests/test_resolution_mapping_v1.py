"""Standalone source regression; imports no AstrBot engine or account config."""
import copy
import importlib.util
from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("bili_config_under_test", ROOT / "services/bili_config.py")
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)
apply_bilibili_quality = MODULE.apply_bilibili_quality


class BilibiliResolutionMappingTests(unittest.TestCase):
    def test_public_qn_360_maps_to_enum_10(self):
        self.assertEqual(apply_bilibili_quality({}, {"bilibili_quality": 16})["biliResolution"], 10)

    def test_public_qn_480_maps_to_enum_9(self):
        self.assertEqual(apply_bilibili_quality({}, {"bilibili_quality": 32})["biliResolution"], 9)

    def test_public_qn_720_maps_to_enum_8_not_index_64(self):
        self.assertEqual(apply_bilibili_quality({}, {"bilibili_quality": 64})["biliResolution"], 8)

    def test_public_qn_1080_maps_to_enum_6(self):
        self.assertEqual(apply_bilibili_quality({}, {"bilibili_quality": 80})["biliResolution"], 6)

    def test_explicit_public_720_overrides_legacy_1080_plus(self):
        source = {"bilibili_quality": 64, "upstream": {"biliResolution": 5}}
        result = apply_bilibili_quality({"biliResolution": 5}, source, source_config=source)
        self.assertEqual(result["biliResolution"], 8)

    def test_raw_source_wins_over_unrelated_merged_default(self):
        result = apply_bilibili_quality({"biliResolution": 5}, {"bilibili_quality": 32},
                                       source_config={"bilibili_quality": 64})
        self.assertEqual(result["biliResolution"], 8)

    def test_legacy_nested_enum_kept_despite_injected_public_default(self):
        result = apply_bilibili_quality({"biliResolution": 5}, {"bilibili_quality": 32},
                                       source_config={"upstream": {"biliResolution": 5}})
        self.assertEqual(result["biliResolution"], 5)

    def test_all_legacy_enums_are_preserved(self):
        for index in range(11):
            with self.subTest(index=index):
                result = apply_bilibili_quality({}, {"bilibili_quality": 32},
                                               source_config={"upstream": {"biliResolution": index}})
                self.assertEqual(result["biliResolution"], index)

    def test_absent_both_uses_public_default_480(self):
        result = apply_bilibili_quality({"biliResolution": 5}, {"bilibili_quality": 32}, source_config={})
        self.assertEqual(result["biliResolution"], 9)

    def test_no_settings_uses_480_not_old_mislabelled_1080_plus(self):
        self.assertEqual(apply_bilibili_quality({"biliResolution": 5}, {})["biliResolution"], 9)

    def test_other_upstream_and_credential_fields_untouched(self):
        config = {"biliResolution": 5, "biliSessData": "private-test-sentinel", "videoSizeLimit": 200,
                  "biliFileSizeLimit": 100, "biliSmartResolution": False,
                  "metadata_cookie": "metadata-test-sentinel", "nested": {"keep": "value"}}
        settings = {"bilibili_quality": 64, "bilibili_cookie": "native-test-sentinel"}
        baseline = copy.deepcopy(config)
        result = apply_bilibili_quality(config, settings)
        self.assertEqual(config, baseline)
        self.assertEqual({k: v for k, v in result.items() if k != "biliResolution"},
                         {k: v for k, v in baseline.items() if k != "biliResolution"})
        self.assertIsNot(result, config)

    def test_source_mapping_is_not_modified(self):
        source = {"bilibili_quality": 64, "upstream": {"biliResolution": 5}}
        baseline = copy.deepcopy(source)
        apply_bilibili_quality({}, source, source_config=source)
        self.assertEqual(source, baseline)

    def test_invalid_qn_rejected_not_silently_using_legacy(self):
        for value in (None, True, False, 5, 8, 65, "64", 64.0, [], {}):
            with self.subTest(value=repr(value)):
                with self.assertRaises(ValueError):
                    apply_bilibili_quality({"biliResolution": 5}, {"bilibili_quality": value})

    def test_invalid_legacy_qn_in_enum_field_is_explicit_error(self):
        for value in (True, -1, 11, 64, "5", 5.0):
            with self.subTest(value=repr(value)):
                with self.assertRaises(ValueError):
                    apply_bilibili_quality({}, {"bilibili_quality": 32},
                                           source_config={"upstream": {"biliResolution": value}})

    def test_non_mapping_inputs_fail_closed(self):
        for args, kwargs in (((None, {}), {}), (({}, None), {}), (({}, {}), {"source_config": []})):
            with self.subTest(args=args, kwargs=kwargs):
                with self.assertRaises(TypeError):
                    apply_bilibili_quality(*args, **kwargs)

    def test_only_explicit_public_setting_overrides_even_invalid_legacy(self):
        source = {"bilibili_quality": 64, "upstream": {"biliResolution": 64}}
        self.assertEqual(apply_bilibili_quality({}, source, source_config=source)["biliResolution"], 8)

    def test_bangumi_quality_and_smart_feature_not_silently_overwritten(self):
        engine = {"biliResolution": 5, "biliBangumiResolution": 5, "biliSmartResolution": True}
        result = apply_bilibili_quality(engine, {"bilibili_quality": 64})
        self.assertEqual(result, {"biliResolution": 8, "biliBangumiResolution": 5, "biliSmartResolution": True})


if __name__ == "__main__":
    unittest.main(verbosity=2)
