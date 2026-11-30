import importlib.util
import hashlib
import json
import re
import shutil
import tempfile
import unittest
from pathlib import Path
from collections import Counter

spec = importlib.util.spec_from_file_location('catalog', Path(__file__).resolve().parents[1] / 'tools/catalog.py')
catalog = importlib.util.module_from_spec(spec)
spec.loader.exec_module(catalog)


class CatalogTests(unittest.TestCase):
    def test_metadata_translations_preserve_machine_tokens(self):
        overlay_file = catalog.ROOT / 'translations/ccs-overlay.json'
        if not overlay_file.exists():
            self.skipTest('translation tokens are checked in each generated language pack')
        scopes = catalog.read(overlay_file)['ui']
        for scope in ('compiler-option-labels', 'compiler-option-choices', 'debug-properties-options'):
            pattern = r'0x[0-9A-Fa-f]+'
            if scope.startswith('compiler'):
                pattern += r'|(?<!\w)--?[A-Za-z][A-Za-z0-9_]*(?:=[A-Za-z0-9_]+)?|<[A-Za-z][^<>\n]*>'
            for source, target in scopes[scope]['messages'].items():
                self.assertEqual(Counter(re.findall(pattern, source)), Counter(re.findall(pattern, target)),
                                 f'{scope}: {source}')

    def test_static_ui_attributes_reject_unsafe_names_and_missing_placeholders(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'pack'
            if (catalog.ROOT / 'package.template.json').exists():
                from argparse import Namespace
                catalog.initialize(Namespace(output=output, language='fr', name='French',
                                             localized_name='Français', publisher='example'))
            else:
                for name in ['catalogs', 'translations']:
                    shutil.copytree(catalog.ROOT / name, output / name)
                for name in ['sources.lock.json', 'package.json']:
                    shutil.copy2(catalog.ROOT / name, output / name)
            source_file = output / 'catalogs/en/ccs-ui.json'
            overlay_file = output / 'translations/ccs-overlay.json'
            source = catalog.read(source_file)
            overlay = catalog.read(overlay_file)
            source['attribute-test'] = {'selector': '#test', 'messages': {},
                                        'attributes': {'placeholder': {'Choose {0}': 'Choose {0}'}}}
            overlay['ui']['attribute-test'] = {'selector': '#test', 'messages': {},
                                               'attributes': {'placeholder': {'Choose {0}': '{0} 선택'}}}
            catalog.write(source_file, source)
            lock = catalog.read(output / 'sources.lock.json')
            lock['sources']['catalogs/en/ccs-ui.json'] = hashlib.sha256(source_file.read_bytes()).hexdigest()
            catalog.write(output / 'sources.lock.json', lock)
            catalog.write(overlay_file, overlay)
            catalog.validate(output)
            overlay['ui']['attribute-test']['attributes']['placeholder']['Choose {0}'] = '선택'
            catalog.write(overlay_file, overlay)
            with self.assertRaisesRegex(ValueError, 'changed placeholders'):
                catalog.validate(output)
            source['attribute-test']['attributes'] = {'value': {'User data': 'User data'}}
            catalog.write(source_file, source)
            lock['sources']['catalogs/en/ccs-ui.json'] = hashlib.sha256(source_file.read_bytes()).hexdigest()
            catalog.write(output / 'sources.lock.json', lock)
            with self.assertRaisesRegex(ValueError, 'Unsafe UI attributes'):
                catalog.validate(output)

    def test_ui_templates_and_shadow_boundaries_are_validated(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'pack'
            if (catalog.ROOT / 'package.template.json').exists():
                from argparse import Namespace
                catalog.initialize(Namespace(output=output, language='fr', name='French',
                                             localized_name='Français', publisher='example'))
            else:
                for name in ['catalogs', 'translations']:
                    shutil.copytree(catalog.ROOT / name, output / name)
                for name in ['sources.lock.json', 'package.json']:
                    shutil.copy2(catalog.ROOT / name, output / name)
            source_file = output / 'catalogs/en/ccs-ui.json'
            overlay_file = output / 'translations/ccs-overlay.json'
            source = catalog.read(source_file)
            overlay = catalog.read(overlay_file)
            def save():
                catalog.write(source_file, source)
                catalog.write(overlay_file, overlay)
                lock = catalog.read(output / 'sources.lock.json')
                lock['sources']['catalogs/en/ccs-ui.json'] = hashlib.sha256(source_file.read_bytes()).hexdigest()
                catalog.write(output / 'sources.lock.json', lock)
            source['boundary-test'] = {'selector': '#title', 'shadowRoots': ['gc-safe'],
                                       'messages': {}, 'templates': {'Title: {0}': 'Title: {0}'}}
            overlay['ui']['boundary-test'] = {**source['boundary-test'], 'templates': {'Title: {0}': '제목: {0}'}}
            save()
            catalog.validate(output)
            overlay['ui']['boundary-test']['shadowRoots'] = ['gc-outside']
            save()
            with self.assertRaisesRegex(ValueError, 'Changed UI scope'):
                catalog.validate(output)
            overlay['ui']['boundary-test']['shadowRoots'] = ['gc-safe']
            for pattern in ['{0}', 'Title: {0} {1}', 'Title: {0} {0}']:
                source['boundary-test']['templates'] = {pattern: pattern}
                overlay['ui']['boundary-test']['templates'] = {pattern: pattern}
                save()
                with self.assertRaisesRegex(ValueError, 'UI templates require'):
                    catalog.validate(output)

    def test_duplicate_keys_rejected(self):
        with self.assertRaises(ValueError):
            json.loads('{"a":1,"a":2}', object_pairs_hook=catalog.unique)

    def test_flattened_collision_rejected(self):
        for data in [{'a/b':'one', 'a':{'b':'two'}}, {'a':{'b':'two'}, 'a/b':'one'}]:
            with self.assertRaises(ValueError):
                catalog.flatten(data)

    def test_theia_namespace_is_preserved(self):
        actual = catalog.theia_pack({'theia': {'menu': {'nested/key': 'Hello'}}, 'plain': 'Unrepresentable'})
        self.assertEqual(actual['contents'], {'menu': {'nested/key': 'Hello'}})

    def test_placeholder_order_may_change(self):
        self.assertEqual(catalog.validate_translation({'x':'{0} to {1}'}, {'x':'{1}에서 {0}'}, 'test'), (1,1))

    def test_placeholder_loss_rejected(self):
        with self.assertRaises(ValueError):
            catalog.validate_translation({'x':'{0} to {1}'}, {'x':'{0}'}, 'test')

    def test_overlay_variant_rejects_unknown_source(self):
        original = {'label':'Check {0}', 'variants':['Checking {0}']}
        translated = {'source':'Check {0}', 'target':'{0} 확인',
                      'variants':{'Checking {0}':'{0} 확인 중', 'Unknown':'알 수 없음'}}
        with self.assertRaisesRegex(ValueError, 'changed variants'):
            catalog.validate_overlay_entry(translated, original, 'test')

    def test_overlay_variant_preserves_placeholders(self):
        original = {'label':'Check', 'variants':['Checking {0}']}
        translated = {'source':'Check', 'target':'확인', 'variants':{'Checking {0}':'확인 중'}}
        with self.assertRaisesRegex(ValueError, 'changed variant placeholders'):
            catalog.validate_overlay_entry(translated, original, 'test')

    def test_unknown_key_rejected(self):
        with self.assertRaises(ValueError):
            catalog.validate_translation({'x':'hello'}, {'y':'안녕'}, 'test')

    def test_partial_translation_falls_back(self):
        self.assertEqual(catalog.validate_translation({'x':'Hello','y':'World'}, {'x':'안녕'}, 'test'), (1,2))

    def test_complete_translation_rejects_missing_keys(self):
        with self.assertRaisesRegex(ValueError, 'incomplete translation'):
            catalog.validate_translation({'x':'Hello','y':'World'}, {'x':'안녕'}, 'test', complete=True)

    def test_translation_review_reports_missing_and_exact_values(self):
        self.assertEqual(catalog.translation_review(
            {'translated':'Hello','missing':'World','technical':'HTTP'},
            {'translated':'안녕','technical':'HTTP'}),
            {'missing':['missing'], 'exact':['technical']})

    def test_ccs_ui_catalog_covers_fixed_getting_started_text(self):
        ui = catalog.read(catalog.ROOT/'catalogs/en/ccs-ui.json')
        self.assertEqual(ui['getting-started-cookie-consent']['selector'], '#ccs-gs-analytic-message')
        self.assertIn('uses cookies to optimize your development experience. To find out more see our',
                      ui['getting-started-cookie-consent']['messages'])
        self.assertEqual(ui['getting-started-status']['selector'], '#ccs-gs-splash-progress, #install-CSP')
        self.assertIn('Loading...', ui['getting-started-status']['messages'])
        self.assertEqual(ui['create-project-dialog']['selector'], '#ccs-create-new-project-dialog label')
        self.assertIn('Project name', ui['create-project-dialog']['messages'])
        self.assertIn('#ccs-import-projects-dialog label', ui['import-projects-dialog']['selector'])
        self.assertIn('Discovered projects', ui['import-projects-dialog']['messages'])
        self.assertEqual(ui['ccs-settings-navigation']['selector'], '#ccs-preferences-dialog-tree')
        self.assertIn('Compiler discovery-path', ui['ccs-settings-labels']['messages'])
        self.assertEqual(ui['memory-view']['selector'], '.ccs-mem-container .ccs-mem-label')

    def test_initialized_commands_use_extension_identity(self):
        from argparse import Namespace
        if not (catalog.ROOT/'package.template.json').exists():
            self.skipTest('init is only available in the template repository')
        with tempfile.TemporaryDirectory() as directory:
            output=Path(directory)/'pack'
            catalog.initialize(Namespace(output=output, language='fr', name='French',
                                         localized_name='Français', publisher='example'))
            package=catalog.read(output/'package.json')
            self.assertEqual([entry['command'] for entry in package['contributes']['commands']], [
                'example.ccstudio-loc-fr.enable',
                'example.ccstudio-loc-fr.disable',
                'example.ccstudio-loc-fr.status',
            ])
            self.assertEqual({entry['category'] for entry in package['contributes']['commands']},
                             {'CCStudio Language Pack (French)'})
            overlay=catalog.read(output/'translations/ccs-overlay.json')
            self.assertEqual(overlay['commands']['ccs.update']['variants'], {
                'Checking for available updates...':'Checking for available updates...'
            })
            contributions=package['contributes']['localizations'][0]['translations']
            git=next(entry for entry in contributions if entry['id']=='vscode.git')
            self.assertEqual(catalog.read(output/git['path']),
                             catalog.read(catalog.ROOT/'catalogs/en/extensions/vscode.git.json'))
            catalog.validate(output)
            contributions.remove(git)
            catalog.write(output/'package.json',package)
            with self.assertRaisesRegex(ValueError,'Every source catalog'):
                catalog.validate(output)

    def test_legacy_command_ids_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            output=Path(directory)/'pack'
            if (catalog.ROOT/'package.template.json').exists():
                from argparse import Namespace
                catalog.initialize(Namespace(output=output, language='fr', name='French',
                                             localized_name='Français', publisher='example'))
            else:
                for name in ['catalogs', 'translations']:
                    shutil.copytree(catalog.ROOT/name, output/name)
                for name in ['sources.lock.json', 'package.json']:
                    shutil.copy2(catalog.ROOT/name, output/name)
            package=catalog.read(output/'package.json')
            prefix=f'{package["publisher"]}.{package["name"]}'
            for entry, action in zip(package['contributes']['commands'], ['enable', 'disable', 'status']):
                entry['command']=f'{prefix}.{action}'
            catalog.write(output/'package.json', package)
            catalog.validate(output)
            package['contributes']['commands'][0]['command']='ccstudioLoc.enable'
            catalog.write(output/'package.json', package)
            with self.assertRaisesRegex(ValueError, 'Command IDs'):
                catalog.validate(output)

    def test_nonempty_output_preserved(self):
        from argparse import Namespace
        with tempfile.TemporaryDirectory() as directory:
            output=Path(directory)
            original=output/'existing.txt'
            original.write_text('keep')
            with self.assertRaises(ValueError):
                catalog.initialize(Namespace(output=output))
            self.assertEqual(original.read_text(), 'keep')


if __name__ == '__main__':
    unittest.main()
