"""Source integration tests; no production account or real message delivery."""
import json
from pathlib import Path
import re
import tempfile
import types
import unittest
from unittest.mock import AsyncMock, patch
from urllib.parse import parse_qs, urlsplit

from test_plugin import RConsolePlugin  # Installs offline AstrBot API doubles.
from astrbot_plugin_rconsole.services.engine import EngineHost
from astrbot_plugin_rconsole.services.bilibili import BilibiliService
from astrbot_plugin_rconsole.services.models import MediaError
from astrbot_plugin_rconsole.utils.config import load_config


class SizeQualityIntegration(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        p = self.root / 'plugins/rconsole-plugin/config/tools.yaml'
        p.parent.mkdir(parents=True)
        p.write_text('biliResolution: 5\nbiliFileSizeLimit: 100\nbiliSmartResolution: false\n', encoding='utf-8')

    def host(self, raw):
        host = EngineHost.__new__(EngineHost)
        host.plugin = types.SimpleNamespace(settings=load_config(raw, self.root))
        host.data = self.root / 'private-test-cache'
        host.data.mkdir(exist_ok=True)
        host.bytes_sent = 0
        return host

    def config(self, raw):
        with patch('astrbot_plugin_rconsole.services.engine.ENGINE', self.root):
            return self.host(raw).configuration()

    def test_web_720_overrides_old_1080_plus(self):
        self.assertEqual(self.config({'bilibili_quality': 64, 'upstream': {'biliResolution': 5}})['biliResolution'], 8)

    def test_legacy_only_not_overwritten_by_injected_480_default(self):
        self.assertEqual(self.config({'upstream': {'biliResolution': 5}})['biliResolution'], 5)

    def test_implicit_default_is_actual_480(self):
        self.assertEqual(self.config({})['biliResolution'], 9)

    def test_yaml_source_not_web_wrapper_controls_quality(self):
        (self.root / 'config.yaml').write_text('bilibili_quality: 64\nupstream:\n  biliResolution: 5\n', encoding='utf-8')
        self.assertEqual(self.config({'use_file_config': True, 'bilibili_quality': 80})['biliResolution'], 8)

    def test_yaml_legacy_is_preserved(self):
        (self.root / 'config.yaml').write_text('upstream:\n  biliResolution: 5\n', encoding='utf-8')
        self.assertEqual(self.config({'use_file_config': True, 'bilibili_quality': 64})['biliResolution'], 5)

    def test_quality_source_contains_no_credentials(self):
        raw = {'bilibili_quality': 64, 'bilibili_cookie': 'fixture-secret',
               'upstream': {'biliResolution': 5, 'biliSessData': 'fixture-other-secret'}}
        source = load_config(raw, self.root)['_rconsole_bili_quality_source']
        self.assertEqual(source, {'bilibili_quality': 64, 'upstream': {'biliResolution': 5}})

    def test_two_hundred_mib_config_accepted(self):
        self.assertEqual(load_config({'media_max_size_mb': 200}, self.root)['media_max_size_mb'], 200)

    def test_invalid_size_values_rejected(self):
        for size in (201, 0, -1, True, 200.0, '200'):
            with self.subTest(size=size), self.assertRaises(ValueError):
                load_config({'media_max_size_mb': size}, self.root)

    def test_effective_engine_limits_are_unified(self):
        cfg = self.config({'media_max_size_mb': 200, 'upstream': {'biliFileSizeLimit': 200}})
        self.assertEqual(cfg['videoSizeLimit'], 200)
        self.assertEqual(cfg['mediaMaxSizeMb'], 200)
        self.assertEqual(cfg['biliFileSizeLimit'], 200)

    def test_smart_target_cannot_exceed_media_cap(self):
        cfg = self.config({'media_max_size_mb': 32, 'upstream': {'biliFileSizeLimit': 200}})
        self.assertEqual(cfg['biliFileSizeLimit'], 32)

    async def test_native_parser_also_requests_qn64(self):
        raw = {'bilibili_quality': 64, 'upstream': {'biliResolution': 5}}
        settings = load_config(raw, self.root)
        http = types.SimpleNamespace(json=AsyncMock(side_effect=[
            {'code': 0, 'data': {'bvid': 'BV1mM41187oV', 'cid': 1, 'duration': 10, 'title': 'fixture'}},
            {'code': 0, 'data': {'durl': [{'url': 'https://media.example/video'}]}},
        ]))
        await BilibiliService().resolve('https://www.bilibili.com/video/BV1mM41187oV/', http, settings)
        query = parse_qs(urlsplit(http.json.call_args_list[-1].args[0]).query)
        self.assertEqual(query['qn'], ['64'])
        self.assertEqual(self.config(raw)['biliResolution'], 8)

    async def test_file_at_200mib_passes_host_size_guard(self):
        host = self.host({'media_max_size_mb': 200})
        target = host.data / 'boundary.mp4'
        with target.open('wb') as stream:
            stream.truncate(200 * 1024 * 1024)
        with patch.object(Path, 'read_bytes', return_value=b'fixture'):
            self.assertTrue((await host.local_file(target)).startswith('base64://'))

    async def test_file_over_200mib_rejected_before_content_read(self):
        host = self.host({'media_max_size_mb': 200})
        target = host.data / 'oversize.mp4'
        with target.open('wb') as stream:
            stream.truncate(200 * 1024 * 1024 + 1)
        with patch.object(Path, 'read_bytes', side_effect=AssertionError('must not read over-limit file')):
            with self.assertRaises(MediaError):
                await host.local_file(target)


if __name__ == '__main__':
    unittest.main()
