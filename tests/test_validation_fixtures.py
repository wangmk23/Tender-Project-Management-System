import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from tests import validation_fixtures


class ValidationFixtureTests(unittest.TestCase):
    def setUp(self):
        clean = patch.dict(os.environ)
        clean.start()
        self.addCleanup(clean.stop)
        os.environ.pop('PM_TEST_LEGACY_BASELINE_EXE', None)
        os.environ.pop('PM_TEST_LICENSE_DIR', None)
        os.environ.pop('PM_TEST_VALIDATION_DATA_DIR', None)

    def test_environment_overrides_checkout_local_settings(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            subprocess.run(['git', 'init', '--quiet', str(root)], check=True)
            subprocess.run(['git', '-C', str(root), 'config', '--local',
                            'pmtest.legacyBaselineExe', str(root / '旧 基座.exe')], check=True)
            with patch.object(validation_fixtures, 'ROOT', root):
                self.assertEqual(validation_fixtures.legacy_baseline(), root / '旧 基座.exe')
                os.environ['PM_TEST_LEGACY_BASELINE_EXE'] = str(root / '覆盖.exe')
                self.assertEqual(validation_fixtures.legacy_baseline(), root / '覆盖.exe')
                self.assertIsNone(validation_fixtures.validation_data())

    def test_license_only_override_does_not_mask_the_database_fixture(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            subprocess.run(['git', 'init', '--quiet', str(root)], check=True)
            subprocess.run(['git', '-C', str(root), 'config', '--local',
                            'pmtest.validationData', str(root / '数据夹具')], check=True)
            os.environ['PM_TEST_LICENSE_DIR'] = str(root / '授权夹具')
            with patch.object(validation_fixtures, 'ROOT', root):
                self.assertEqual(validation_fixtures.validation_data(), root / '数据夹具')
                os.environ['PM_TEST_VALIDATION_DATA_DIR'] = str(root / '专用数据')
                self.assertEqual(validation_fixtures.validation_data(), root / '专用数据')

    def test_exported_sources_can_use_optional_explicit_fixtures(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            with patch.object(validation_fixtures, 'ROOT', root):
                self.assertIsNone(validation_fixtures.legacy_baseline())
                self.assertIsNone(validation_fixtures.validation_data())
                os.environ['PM_TEST_LICENSE_DIR'] = str(root)
                self.assertIsNone(validation_fixtures.validation_data())
                (root / 'bidding.db').touch()
                (root / 'data_key.dpapi').touch()
                self.assertEqual(validation_fixtures.validation_data(), root)
