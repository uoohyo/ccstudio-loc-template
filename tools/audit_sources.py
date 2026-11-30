"""Find UI source candidates before opening CCS; catalog presence is not runtime coverage."""
import argparse
from collections import Counter
import hashlib
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import tempfile
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
TOKENS = re.compile(r'''//[^\n]*|/\*[\s\S]*?\*/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`''')
UI_CONTEXT = re.compile(r'(?:label|title|caption|heading|tooltip|placeholder|description|textContent|innerText|message|text)\s*[:=]\s*$|(?:\.info|\.warn|\.error|\.localizeByDefault|appendAcceptButton|appendCloseButton|showInformationMessage|showWarningMessage|showErrorMessage)\s*\(\s*$|\.localize\([^,]+,\s*$|createElement\([^,]+,\s*(?:null|\{.*\}),\s*$')
ESCAPES = re.compile(r'\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r\n|[\s\S])')


def decode_literal(value):
    def replace(match):
        escaped = match[1]
        if escaped.startswith(('u', 'x')) and len(escaped) > 1:
            codepoint = int(escaped[1:].strip('{}'), 16)
            return chr(codepoint) if codepoint <= 0x10FFFF else match[0]
        return {'n': '\n', 't': '\t', 'r': '\r', 'b': '\b', 'f': '\f', 'v': '\v',
                '0': '\0', '\n': '', '\r': '', '\r\n': ''}.get(escaped, escaped)
    decoded = ESCAPES.sub(replace, value)
    return re.sub(r'[\ud800-\udbff][\udc00-\udfff]',
                  lambda match: chr(0x10000 + ((ord(match[0][0]) - 0xd800) << 10) + ord(match[0][1]) - 0xdc00), decoded)


def js_candidates(source):
    for token in TOKENS.finditer(source):
        value = token.group()
        if value.startswith('//') or value.startswith('/*'):
            continue
        start = source.rfind('\n', 0, token.start()) + 1
        context = source[start:token.start()]
        if not UI_CONTEXT.search(context) or re.search(r'console\.(?:info|warn|error)\s*\($', context):
            continue
        value = value[1:-1]
        value = decode_literal(value)
        if not re.search('[A-Za-z]', value):
            continue
        yield {'line': source.count('\n', 0, token.start()) + 1, 'text': value,
               'dynamic': '${' in value or source[token.end():].lstrip().startswith('+')}


def metadata_candidates(path):
    root = ET.parse(path).getroot()
    for prop in root.iter('property'):
        if prop.findtext('valueType') in {'ChoiceList', 'RadioButton'}:
            for value in prop.findall('values/value'):
                if value.text:
                    yield {'id': prop.get('id'), 'kind': 'choice', 'text': value.text.strip(), 'valueBound': True}
    for element in root.iter():
        if element.tag in {'tool', 'option', 'optionCategory', 'enumeratedOptionValue'} and element.get('name'):
            yield {'id': element.get('id'), 'kind': element.tag, 'text': element.get('name')}
        if element.tag in {'name', 'category'} and element.text and element.text.strip():
            yield {'kind': element.tag, 'text': element.text.strip()}


def metadata_files(ccs, baseline):
    files = {ccs / source['path'] for source in baseline}
    for folder in ('resources', 'templates'):
        files.update((ccs / 'eclipse/plugins').glob(f'com.ti.ccs.tooldefs.*/{folder}/toolDefinitions/**/*.xml'))
    files.update((ccs / 'ccs_base/DebugServer/propertyDB').glob('*.xml'))
    return sorted(files)


def manifest_candidates(path):
    package = json.loads(path.read_text(encoding='utf-8-sig'))
    nls_path = path.with_name('package.nls.json')
    nls = json.loads(nls_path.read_text(encoding='utf-8-sig')) if nls_path.exists() else {}
    fields = {'title', 'description', 'markdownDescription', 'label', 'category',
              'enumDescriptions', 'markdownEnumDescriptions', 'enum'}
    def walk(value, location, field=None):
        if isinstance(value, dict):
            for key, child in value.items(): yield from walk(child, location + [key], key)
        elif isinstance(value, list):
            for index, child in enumerate(value): yield from walk(child, location + [str(index)], field)
        elif isinstance(value, str) and field in fields:
            text = nls.get(value[1:-1], value) if value.startswith('%') and value.endswith('%') else value
            if isinstance(text, dict): text = text.get('message', value)
            if not isinstance(text, str) or not text.strip(): return
            entry = {'kind': 'extension-manifest', 'field': '/'.join(location), 'text': text}
            if field == 'enum': entry['valueBound'] = True
            yield entry
    yield from walk(package.get('contributes', {}), ['contributes'])


def html_candidates(source):
    class Texts(HTMLParser):
        def __init__(self):
            super().__init__(convert_charrefs=True)
            self.hidden = []
            self.rows = []

        def handle_starttag(self, tag, attrs):
            if tag in {'script', 'style', 'pre', 'code'}:
                self.hidden.append(tag)
            if not self.hidden:
                for name, value in attrs:
                    if name in {'title', 'placeholder', 'aria-label', 'label', 'caption', 'heading', 'tooltip'} and value and re.search('[A-Za-z]', value):
                        self.rows.append({'line': self.getpos()[0], 'kind': 'extension-html-attribute',
                                          'attribute': name, 'text': value, 'dynamic': '${' in value})

        def handle_endtag(self, tag):
            if tag in self.hidden:
                self.hidden = self.hidden[:self.hidden.index(tag)]

        def handle_data(self, data):
            if not self.hidden and re.search('[A-Za-z]', data):
                self.rows.append({'line': self.getpos()[0], 'kind': 'extension-html-text',
                                  'text': data.strip(), 'dynamic': '${' in data})
    parser = Texts()
    parser.feed(source)
    return parser.rows


def asar_sources(archive):
    with archive.open('rb') as stream:
        header = stream.read(16)
        base = 8 + struct.unpack('<I', header[4:8])[0]
        tree = json.loads(stream.read(struct.unpack('<I', header[12:16])[0]))
        def walk(node, prefix=''):
            for name, entry in node.get('files', {}).items():
                relative = prefix + name
                if 'files' in entry:
                    yield from walk(entry, relative + '/')
                elif re.fullmatch(r'node_modules/@ccs/[^/]+/lib/(?:browser|electron-browser)/.*\.js', relative) or re.fullmatch(r'node_modules/@guicomposer/library/src/.*\.tsx', relative):
                    if entry.get('unpacked') or 'link' in entry:
                        raise ValueError(f'Cannot inspect a packed source: {relative}')
                    stream.seek(base + int(entry['offset']))
                    data = stream.read(entry['size'])
                    if len(data) != entry['size']:
                        raise ValueError(f'Truncated source: {relative}')
                    yield relative, data.decode('utf-8')
        yield from walk(tree)


def catalog_strings(root):
    known = set()
    def strings(value):
        if isinstance(value, dict):
            for key, child in value.items():
                if key not in {'selector', 'shadowRoots', 'commandId'}: yield from strings(child)
        elif isinstance(value, list):
            for child in value: yield from strings(child)
        elif isinstance(value, str): yield value
    for file in (root / 'catalogs/en').rglob('*.json'):
        known.update(strings(json.loads(file.read_text(encoding='utf-8'))))
    return known


def source_area(name):
    if name.endswith('.xml'):
        return 'device-and-tool-metadata'
    if name.startswith('node_modules/@ccs/'):
        return 'ccs-frontend'
    if name.startswith('node_modules/@guicomposer/'):
        return 'gui-composer'
    if name.endswith(('/package.json', '/package.nls.json')):
        return 'extension-manifest'
    if '/c2000-idea/extension/register_data/' in name:
        return 'register-data'
    if name.endswith('.html'):
        return 'extension-html'
    if '/server/' in name:
        return 'language-server'
    return 'extension-runtime'


def preference_label(identifier):
    leaf = identifier.rsplit('.', 1)[-1]
    if leaf == 'SysConfig':
        return leaf
    return re.sub(r'(?<=[a-z0-9_])(?=[A-Z])', ' ', leaf[0].upper() + leaf[1:])


def audit(ccs, output, root=ROOT, ast=False, extension_runtime=False):
    lock = json.loads((root / 'sources.lock.json').read_text())
    known = catalog_strings(root)
    review = json.loads((root / 'catalogs/source-review.json').read_text())
    records, files = [], []
    def record(location, entry):
        text = entry['text']
        reviewed = review.get(text, 'review-required')
        if isinstance(reviewed, dict):
            if reviewed.get('template') not in known:
                raise ValueError(f'Reviewed template is missing: {text}')
            status = 'catalogued-template'
        else:
            status = 'catalogued' if text in known else reviewed
            if status == 'review-required' and text.strip() in known:
                status = 'catalogued-trimmed'
            if entry.get('dynamic'): status = 'dynamic-review-required'
        if entry.get('valueBound'): status = 'value-bound-review-required'
        records.append({'file': location, 'area': source_area(location), **entry, 'status': status})
    baseline = {source['path']: source['sha256'] for source in lock.get('metadataSources', [])}
    for path in metadata_files(ccs, lock.get('metadataSources', [])):
        name = path.relative_to(ccs).as_posix()
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        files.append({'file': name, 'sha256': digest, 'baselineMatches': digest == baseline[name] if name in baseline else None})
        for entry in metadata_candidates(path): record(name, entry)
    for path in sorted((ccs / 'theia/resources/app/plugins').glob('*/extension/package.json')):
        name = path.relative_to(ccs).as_posix()
        for source in [path, path.with_name('package.nls.json')]:
            if source.exists():
                files.append({'file': source.relative_to(ccs).as_posix(),
                              'sha256': hashlib.sha256(source.read_bytes()).hexdigest()})
        for entry in manifest_candidates(path): record(name, entry)
    archive = ccs / 'theia/resources/app.asar'
    digest = hashlib.sha256()
    with archive.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''): digest.update(block)
    archive_sources = list(asar_sources(archive))
    for name, source in archive_sources:
        files.append({'file': name, 'sha256': hashlib.sha256(source.encode()).hexdigest()})
        for entry in js_candidates(source): record(name, entry)
    runtime_sources = []
    if extension_runtime:
        if not ast:
            raise ValueError('--extension-runtime requires --ast')
        for extension in sorted((ccs / 'theia/resources/app/plugins').glob('*/extension')):
            for directory, subdirectories, filenames in os.walk(extension):
                subdirectories[:] = sorted(name for name in subdirectories if name != 'node_modules')
                for filename in sorted(filenames):
                    source_path = Path(directory) / filename
                    if source_path.suffix not in {'.js', '.mjs', '.html'}:
                        continue
                    name = source_path.relative_to(ccs).as_posix()
                    content = source_path.read_text(encoding='utf-8-sig')
                    files.append({'file': name, 'sha256': hashlib.sha256(source_path.read_bytes()).hexdigest(),
                                  'kind': 'extension-runtime' if source_path.suffix != '.html' else 'extension-html'})
                    if source_path.suffix == '.html':
                        for entry in html_candidates(content): record(name, entry)
                    else:
                        runtime_sources.append((name, content))
    syntax = None
    if ast:
        parser = ccs / 'theia/resources/app/plugins/vscode.html-language-features/extension/server/node_modules/typescript/lib/typescript.js'
        if not parser.is_file():
            raise ValueError('The installed CCS TypeScript parser is unavailable')
        with tempfile.TemporaryDirectory(prefix='ccs-source-audit-') as directory:
            source_file, parsed_file = Path(directory) / 'sources.json', Path(directory) / 'parsed.json'
            source_file.write_text(json.dumps([{'file': name, 'source': source} for name, source in archive_sources + runtime_sources]), encoding='utf-8')
            subprocess.run(['node', str(root / 'tools/audit_ui_ast.cjs'), str(parser.resolve()), str(source_file), str(parsed_file)], check=True)
            syntax = json.loads(parsed_file.read_text(encoding='utf-8'))
        seen = {(row['file'], row.get('line'), row['text']) for row in records}
        for entry in syntax.pop('candidates'):
            location = entry.pop('file')
            if (location, entry.get('line'), entry['text']) not in seen:
                record(location, entry)
                seen.add((location, entry.get('line'), entry['text']))
        for entry in syntax['preferenceIds']:
            record(entry['file'], {'line': entry['line'], 'kind': 'derived-preference-label',
                                   'settingId': entry['id'], 'text': preference_label(entry['id']),
                                   'inferred': True})
    result = {'ccstudio': lock['ccstudio'],
              'archive': {'sha256': digest.hexdigest(), 'baselineMatches': digest.hexdigest() == lock['appAsarSha256']},
              'limits': ['Lexical scan plus optional bounded syntax analysis; imported constants, data flow and backend responses require source review.',
                         'Catalogued strings still require selector, lifecycle and displayed-value verification.',
                         'Metadata discovery covers toolDefinitions resources/templates and DebugServer/propertyDB; other device data needs separate review.',
                         'Extension runtime analysis is opt-in and excludes node_modules, source maps and remotely loaded webview content.',
                         'Source area describes file location, not proof of visible UI; register data can also be inserted into user source code.',
                         'HTML script, style, pre and code bodies are excluded; embedded script and dynamically generated HTML require separate review.',
                         'Value-bound choices require preserving stored values; catalog presence does not make them safe to replace.'],
              'syntax': syntax, 'files': files, 'counts': dict(Counter(row['status'] for row in records)),
              'areaCounts': {area: dict(Counter(row['status'] for row in records if row['area'] == area))
                             for area in sorted({row['area'] for row in records})},
              'uniqueTextCounts': dict(Counter(status for status, text in {(row['status'], row['text']) for row in records})),
              'candidates': records}
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'files': len(files), 'counts': result['counts'], 'output': str(output)}, ensure_ascii=False))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ccs', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--ast', action='store_true', help='Also inspect syntax trees, joined literals, conditional titles and JSX using the installed CCS parser')
    parser.add_argument('--extension-runtime', action='store_true', help='Inventory bundled extension HTML and inspect runtime JavaScript outside node_modules')
    args = parser.parse_args()
    audit(args.ccs, args.output, ast=args.ast, extension_runtime=args.extension_runtime)
