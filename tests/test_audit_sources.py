import importlib.util
import hashlib
import json
from pathlib import Path
import tempfile
import struct
import unittest

spec = importlib.util.spec_from_file_location('audit_sources', Path(__file__).resolve().parents[1] / 'tools/audit_sources.py')
audit_sources = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit_sources)


class SourceAuditTests(unittest.TestCase):
    def test_preference_names_follow_the_installed_label_provider(self):
        self.assertEqual(audit_sources.preference_label('CCS.debug.autoPinToCore'), 'Auto Pin To Core')
        self.assertEqual(audit_sources.preference_label('CCS.general.SysConfig'), 'SysConfig')
        self.assertEqual(audit_sources.preference_label('CCS.ai.MCPServers'), 'MCPServers')

    def test_source_area_keeps_register_data_separate_from_ui(self):
        self.assertEqual(audit_sources.source_area('theia/resources/app/plugins/c2000-idea/extension/register_data/bitfield/device.js'), 'register-data')
        self.assertEqual(audit_sources.source_area('theia/resources/app/plugins/c2000-idea/extension/out/src/register.js'), 'extension-runtime')
        self.assertEqual(audit_sources.source_area('theia/resources/app/plugins/vscode.html-language-features/extension/server/htmlServerMain.js'), 'language-server')

    def test_html_candidates_preserve_code_and_script_content(self):
        source = '<h2>Register &amp; Fields</h2><input placeholder="Choose a target"><script>const title="Internal";</script><pre>Source code</pre><p>Ready</p>'
        rows = audit_sources.html_candidates(source)
        self.assertEqual([row['text'] for row in rows], ['Register & Fields', 'Choose a target', 'Ready'])
        self.assertEqual(rows[1]['attribute'], 'placeholder')

    def test_ui_candidates_exclude_comments_tags_and_css(self):
        source = '''// title: "Not UI"
const id = 'machine.identifier';
React.createElement("div", {className: "ccs-example"}, "Visible heading");
const action = {label: 'Build'};
button.title = 'Build project';
console.error("Developer log");
'''
        self.assertEqual([row['text'] for row in audit_sources.js_candidates(source)],
                         ['Visible heading', 'Build', 'Build project'])

    def test_dynamic_candidates_require_review(self):
        source = "label: `Build ${project}`;\nmessage: 'Failed: ' + error;"
        rows = list(audit_sources.js_candidates(source))
        self.assertTrue(all(row['dynamic'] for row in rows))
        self.assertEqual([row['line'] for row in rows], [1, 2])

    def test_javascript_escapes_are_decoded_once(self):
        source = r'''title: "CCStudio\u2122 IDE";
label: 'Path \\new';
placeholder: 'Enter\x20name';
caption: `CPU\u{1F600}`;
title: 'CPU\uD83D\uDE00';
'''
        self.assertEqual([row['text'] for row in audit_sources.js_candidates(source)],
                         ['CCStudio™ IDE', r'Path \new', 'Enter name', 'CPU😀', 'CPU😀'])

    def test_jsx_heading_is_a_candidate(self):
        rows = list(audit_sources.js_candidates('<gc-widget-dialog heading="Target Settings" />'))
        self.assertEqual([row['text'] for row in rows], ['Target Settings'])

    def test_catalog_does_not_count_selectors_or_command_ids_as_display_text(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            catalog = root / 'catalogs/en'
            catalog.mkdir(parents=True)
            (catalog / 'ccs-ui.json').write_text(
                '{"dialog":{"selector":"#private-selector","shadowRoots":["gc-widget-test"],'
                '"messages":{"Visible text":"Visible text"}}}')
            (catalog / 'ccs-menus.json').write_text(
                '{"action":{"commandId":"ccs.private.command","label":"Menu text"}}')
            self.assertEqual(audit_sources.catalog_strings(root), {'Visible text', 'Menu text'})

    def test_audit_reports_missing_dynamic_and_version_mismatch(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            catalog = root / 'catalogs/en'
            catalog.mkdir(parents=True)
            (catalog / 'ccs-ui.json').write_text('{"label":"Known"}')
            (root / 'catalogs/source-review.json').write_text('{"CPU":"technical-identifier"}')
            archive = root / 'theia/resources/app.asar'
            archive.parent.mkdir(parents=True)
            data = b"label: 'Known';\nlabel: ' Known ';\nlabel: 'Missing';\nlabel: 'Missing';\nlabel: `Build ${name}`;\nlabel: 'CPU';"
            tree = {'files': {'node_modules': {'files': {'@ccs': {'files': {'test': {'files': {
                'lib': {'files': {'browser': {'files': {'test.js': {'offset': '0', 'size': len(data)}}}}}
            }}}}}}}}
            header = json.dumps(tree).encode()
            archive.write_bytes(struct.pack('<IIII', 4, 8 + len(header), 4 + len(header), len(header)) + header + data)
            lock = {'ccstudio': 'test', 'appAsarSha256': hashlib.sha256(archive.read_bytes()).hexdigest()}
            (root / 'sources.lock.json').write_text(json.dumps(lock))
            output = root / 'report.json'
            audit_sources.audit(root, output, root)
            result = json.loads(output.read_text())
            self.assertTrue(result['archive']['baselineMatches'])
            self.assertEqual(result['counts'], {'catalogued': 1, 'catalogued-trimmed': 1, 'review-required': 2,
                                               'dynamic-review-required': 1, 'technical-identifier': 1})
            self.assertEqual(result['uniqueTextCounts']['review-required'], 1)
            lock['appAsarSha256'] = 'wrong'
            (root / 'sources.lock.json').write_text(json.dumps(lock))
            audit_sources.audit(root, output, root)
            self.assertFalse(json.loads(output.read_text())['archive']['baselineMatches'])
            (catalog / 'ccs-ui.json').write_text('{"templates":{"Build {0}":"Build {0}"}}')
            (root / 'catalogs/source-review.json').write_text(json.dumps({
                'Build ${name}': {'template': 'Build {0}'}, 'CPU': 'technical-identifier'
            }))
            audit_sources.audit(root, output, root)
            self.assertEqual(json.loads(output.read_text())['counts']['catalogued-template'], 1)
            (catalog / 'ccs-ui.json').write_text('{}')
            with self.assertRaisesRegex(ValueError, 'Reviewed template is missing'):
                audit_sources.audit(root, output, root)

    def test_metadata_reads_display_names_without_option_values(self):
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / 'options.xml'
            file.write_text('<plugin><option id="debug" name="Debug mode" value="do-not-translate"/>'
                            '<enumeratedOptionValue name="Enabled" id="1"/><node><name>Settings</name></node></plugin>')
            rows = list(audit_sources.metadata_candidates(file))
            self.assertEqual([row['text'] for row in rows], ['Debug mode', 'Enabled', 'Settings'])
            self.assertNotIn('do-not-translate', str(rows))

    def test_discovers_added_metadata_without_changing_baseline(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            expected = ['eclipse/plugins/com.ti.ccs.tooldefs.arm/resources/toolDefinitions/native/arm.xml',
                        'eclipse/plugins/com.ti.ccs.tooldefs.gnu/templates/toolDefinitions/gnu.xml',
                        'ccs_base/DebugServer/propertyDB/device.xml']
            for name in expected + ['unrelated/private.xml']:
                file = root / name
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_text('<properties/>')
            found = audit_sources.metadata_files(root, [{'path': expected[0], 'sha256': 'pinned'}])
            self.assertEqual({str(path.relative_to(root)) for path in found}, set(expected))
            self.assertEqual(len(found), 3)

    def test_debug_choices_are_marked_as_value_bound(self):
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / 'debug.xml'
            file.write_text('<PropertyList><categories><category>Flash Settings</category></categories>'
                            '<property id="mode"><name>Erase mode</name><valueType>ChoiceList</valueType>'
                            '<values><value>Erase selected sectors</value></values>'
                            '<defaultValue>Erase selected sectors</defaultValue></property>'
                            '<property id="path"><valueType>String</valueType><defaultValue>private/path</defaultValue>'
                            '</property></PropertyList>')
            rows = list(audit_sources.metadata_candidates(file))
            self.assertEqual([r['text'] for r in rows], ['Erase selected sectors', 'Flash Settings', 'Erase mode'])
            self.assertTrue(rows[0]['valueBound'])
            self.assertEqual(rows[0]['id'], 'mode')
            self.assertNotIn('private/path', str(rows))

    def test_builtin_manifest_resolves_labels_without_translating_command_ids(self):
        with tempfile.TemporaryDirectory() as directory:
            manifest = Path(directory) / 'package.json'
            manifest.write_text(json.dumps({'contributes': {
                'commands': [{'command': 'private.command', 'title': '%build.title%'}],
                'configuration': {'properties': {'private.mode': {
                    'description': 'Choose a mode', 'enum': ['machine-fast'],
                    'enumDescriptions': ['Fast mode'], 'default': 'machine-fast'}}}}}))
            manifest.with_name('package.nls.json').write_text('{"build.title":"Build target"}')
            rows = list(audit_sources.manifest_candidates(manifest))
            self.assertEqual([r['text'] for r in rows],
                             ['Build target', 'Choose a mode', 'machine-fast', 'Fast mode'])
            self.assertTrue(rows[2]['valueBound'])
            self.assertNotIn('private.command', [r['text'] for r in rows])
            self.assertTrue(rows[0]['field'].endswith('commands/0/title'))
