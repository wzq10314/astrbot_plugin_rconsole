"""Offline upstream QQ music behavior checks; no account or remote API is used."""
import os
from pathlib import Path
import shutil
import subprocess
import unittest


class QqMusicUpstreamTests(unittest.TestCase):
    def test_offline_node_semantics(self):
        node = os.environ.get('RCONSOLE_TEST_NODE') or shutil.which('node')
        if not node:
            self.skipTest('Node.js is unavailable')
        script = Path(__file__).resolve().parents[1] / 'engine/test-qqmusic-upstream.mjs'
        result = subprocess.run([node, '--test', str(script)], capture_output=True,
                                text=True, encoding='utf-8', timeout=45)
        self.assertEqual(result.returncode, 0, (result.stdout + result.stderr)[-16000:])


if __name__ == '__main__':
    unittest.main()
