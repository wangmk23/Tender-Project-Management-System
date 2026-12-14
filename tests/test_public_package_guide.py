import hashlib
import io
import json
from pathlib import Path, PureWindowsPath
import tempfile
import unittest
from unittest.mock import patch
import zipfile
from tools import package_public_release as builder


class PublicPackageGuideTests(unittest.TestCase):
    def test_media_source_package_requires_exact_archive_and_corresponding_sources(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'engine.zip'
            data = b'complete corresponding source'
            manifest = {'license': 'LGPL-2.1-or-later', 'sources': {'ffmpeg': {
                'filename': 'ffmpeg.tar.xz', 'sha256': hashlib.sha256(data).hexdigest()}}}
            with zipfile.ZipFile(path, 'w') as archive:
                archive.writestr('engine-manifest.json', json.dumps(manifest))
                archive.writestr('sources/ffmpeg.tar.xz', data)
                archive.writestr('recipe/build.sh', 'reviewed build recipe')
                archive.writestr('licenses/COPYING.txt', 'license')
                archive.writestr('ffmpeg.exe', b'not duplicated in source appendix')
            pin = hashlib.sha256(path.read_bytes()).hexdigest()
            entries = builder.media_source_entries(path, pin)
            self.assertEqual(builder.media_source_entries(path.read_bytes(), pin), entries)
            self.assertIn('sources/ffmpeg.tar.xz', entries)
            self.assertNotIn('ffmpeg.exe', entries)
            with self.assertRaises(ValueError): builder.media_source_entries(path, '0' * 64)
            with self.assertRaises(ValueError): builder.media_source_entries(None, pin)
            wrapped = Path(directory) / 'wrapped.zip'
            with zipfile.ZipFile(path) as source, zipfile.ZipFile(wrapped, 'w') as output:
                for name in source.namelist():
                    output.writestr('媒体引擎/' + name, source.read(name))
            self.assertEqual(builder.media_source_entries(wrapped, hashlib.sha256(wrapped.read_bytes()).hexdigest()), entries)

    def source(self, include_guide, *, version='1.0.0', extras=()):
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, 'w') as archive:
            archive.writestr('package.json', json.dumps({'version': version}))
            for name, content in extras:
                archive.writestr(name, content)
            archive.writestr('README.md', 'Example source')
            archive.writestr('source/frontend/02-projects.js', 'runtime source')
            archive.writestr('AGENTS.md', 'local machine instructions')
            archive.writestr('docs/模块协作/模块清单.json', 'private local paths')
            archive.writestr('docs/plans/local-plan.md', 'session context')
            archive.writestr('docs/superpowers/specs/local-design.md', 'session context')
            if include_guide:
                archive.writestr('使用说明.txt', '初始化密钥，密码至少 10 位，admin / 123456，license.dat'.encode('utf-8-sig'))
        return buffer.getvalue()

    def test_final_zip_checks_text_encodings_without_printing_private_paths(self):
        user_root = 'C:' + r'\Users\sample-user'
        project_root = 'E:' + '/系统/源码'
        examples = (
            ('notes.md', ('first\n' + user_root + r'\tools').encode('utf-8-sig')),
            ('settings.json', json.dumps({'file': user_root + r'\bin'}).encode()),
            ('project.json', json.dumps({'file': project_root + '/example'}).encode()),
            ('help.ps1', (project_root + '/evidence').encode('utf-16')),
            ('guide.txt', (project_root + '/evidence').encode('gb18030')),
            ('assets/bundle.js.map', json.dumps({'sources': [user_root + r'\src']}).encode()),
            ('assets/uri.js.map', json.dumps({'sourceRoot': PureWindowsPath(project_root, 'src').as_uri()}).encode()),
            ('assets/escaped-uri.map', json.dumps({'url': PureWindowsPath(project_root, 'src').as_uri()})
             .replace('/', r'\/').encode()),
            ('docs/example.md', ('使用 `' + project_root + '`。').encode()),
            ('docs/notice.txt', ('维护目录为' + project_root + '。').encode()),
            ('docs/operating-notes', (project_root + '/build').encode('utf-32')),
            ('tools/使用说明.txt', ('维护者指南\n' + project_root + '/data').encode('utf-16-le')),
            ('tools/说明.txt', ('运行资料\n' + user_root + r'\bin').encode('utf-16-be')),
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'package.zip'
            for name, content in examples:
                with self.subTest(name=name):
                    with zipfile.ZipFile(path, 'w') as archive:
                        archive.writestr(name, content)
                    with self.assertRaisesRegex(ValueError, name) as failure:
                        builder.verify_public_package(path)
                    self.assertNotIn('sample-user', str(failure.exception))

    def test_other_directories_with_a_similar_name_are_allowed(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'package.zip'
            with zipfile.ZipFile(path, 'w') as archive:
                archive.writestr('example.md', 'E:' + '/系统/源码-公开示例/README.md')
            self.assertEqual(builder.verify_public_package(path), 1)

    def test_checks_all_text_in_the_embedded_archive(self):
        nested = io.BytesIO()
        with zipfile.ZipFile(nested, 'w') as media:
            media.writestr('notes/README.md', '媒体构建\n' + 'D:' + '/Users/fixture/evidence')
            media.writestr('engine/recipe/build.sh', 'echo fixture')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'public.zip'
            with zipfile.ZipFile(path, 'w') as archive:
                archive.writestr('第三方组件/媒体引擎完整源码与构建.zip', nested.getvalue())
            with self.assertRaisesRegex(ValueError, r'媒体引擎完整源码与构建\.zip!notes/README\.md:2'):
                builder.verify_public_package(path)

    def test_rejection_leaves_destination_available_for_a_corrected_retry(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            releases = root / 'docs/releases'
            releases.mkdir(parents=True)
            hashes = {}
            for name in builder.ASSETS:
                (root / name).write_bytes(name.encode())
                hashes[name] = hashlib.sha256(name.encode()).hexdigest()
            (releases / 'v1.0.0-public.json').write_text(json.dumps({'assets': hashes}))
            local_path = 'D:' + '/Users/example/private/file'
            bad = self.source(True, extras=[('tools/example.md', local_path)])
            with patch.object(builder, 'ROOT', root), patch.object(
                    builder.subprocess, 'check_output', side_effect=[bad, self.source(True)]):
                with self.assertRaisesRegex(ValueError, 'tools/example.md'):
                    builder.package(root, 'v1.0.0-public', '示例')
                self.assertFalse(list(root.glob('*.zip')))
                built = builder.package(root, 'v1.0.0-public', '示例')
                self.assertTrue(built.is_file())
                with self.assertRaises(FileExistsError):
                    builder.package(root, 'v1.0.0-public', '示例')

    def test_a_source_ref_with_another_version_cannot_supply_the_release(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            releases = root / 'docs/releases'
            releases.mkdir(parents=True)
            hashes = {}
            for name in builder.ASSETS:
                (root / name).write_bytes(b'asset')
                hashes[name] = hashlib.sha256(b'asset').hexdigest()
            (releases / 'v1.0.0-public.json').write_text(json.dumps({'assets': hashes}))
            with patch.object(builder, 'ROOT', root), patch.object(
                    builder.subprocess, 'check_output', return_value=self.source(True, version='0.9.0')):
                with self.assertRaisesRegex(ValueError, 'version'):
                    builder.package(root, 'v1.0.0-public', '示例', source_ref='older')
            self.assertFalse(list(root.glob('*.zip')))

    def test_package_root_contains_readable_guide_and_chinese_binaries(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root/'docs/releases').mkdir(parents=True)
            hashes = {}
            for name in builder.ASSETS:
                (root/name).write_bytes(name.encode())
                hashes[name] = hashlib.sha256(name.encode()).hexdigest()
            (root/'docs/releases/v1.0.0-public.json').write_text(json.dumps({'assets': hashes, 'issuer_version': '1.11'}))
            with patch.object(builder, 'ROOT', root), patch.object(builder.subprocess, 'check_output', return_value=self.source(True)):
                result = builder.package(root, 'v1.0.0-public', '使用说明版')
                with zipfile.ZipFile(result) as archive:
                    self.assertIn('使用说明.txt', archive.namelist())
                    self.assertIn('初始化密钥', archive.read('使用说明.txt').decode('utf-8-sig'))
                    self.assertEqual(sum(name.endswith('.exe') for name in archive.namelist()), 3)
                    self.assertIn('项目管理系统-V5-公开版-使用说明版-v1.0.0.exe', archive.namelist())
                    self.assertIn('项目管理系统授权工具-自由运用版-公开版-使用说明版-v1.11.exe', archive.namelist())
                    self.assertIn('项目管理系统授权工具-绑定磁盘版-公开版-使用说明版-v1.11.exe', archive.namelist())
                    self.assertIn('source/frontend/02-projects.js', archive.namelist())
                    for name in ('AGENTS.md', 'docs/模块协作/模块清单.json',
                                 'docs/plans/local-plan.md', 'docs/superpowers/specs/local-design.md'):
                        self.assertNotIn(name, archive.namelist())
                with self.assertRaises(FileExistsError):
                    builder.package(root, 'v1.0.0-public', '使用说明版')

    def test_missing_guide_refuses_to_create_package(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root/'docs/releases').mkdir(parents=True)
            hashes = {}
            for name in builder.ASSETS:
                (root/name).write_bytes(b'public')
                hashes[name] = hashlib.sha256(b'public').hexdigest()
            (root/'docs/releases/v1.0.0-public.json').write_text(json.dumps({'assets': hashes}))
            with patch.object(builder, 'ROOT', root), patch.object(builder.subprocess, 'check_output', return_value=self.source(False)):
                with self.assertRaisesRegex(ValueError, '使用说明'):
                    builder.package(root, 'v1.0.0-public', '使用说明版')
            self.assertFalse(list(root.glob('*.zip')))
