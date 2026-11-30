"""Find UI source candidates before opening CCS; catalog presence is not runtime coverage."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import struct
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
    for file in (root / 'catalogs/en').glob('*.json'):
        known.update(strings(json.loads(file.read_text(encoding='utf-8'))))
    return known


def audit(ccs, output, root=ROOT):
    lock = json.loads((root / 'sources.lock.json').read_text())
    known = catalog_strings(root)
    review = json.loads((root / 'catalogs/source-review.json').read_text())
    records, files = [], []
    def record(location, entry):
        text = entry['text']
        status = 'catalogued' if text in known else review.get(text, 'review-required')
        if entry.get('dynamic'): status = 'dynamic-review-required'
        if entry.get('valueBound'): status = 'value-bound-review-required'
        records.append({'file': location, **entry, 'status': status})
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
    for name, source in asar_sources(archive):
        files.append({'file': name, 'sha256': hashlib.sha256(source.encode()).hexdigest()})
        for entry in js_candidates(source): record(name, entry)
    result = {'ccstudio': lock['ccstudio'],
              'archive': {'sha256': digest.hexdigest(), 'baselineMatches': digest.hexdigest() == lock['appAsarSha256']},
              'limits': ['Lexical JavaScript scan; computed strings and indirect assignments require source review.',
                         'Catalogued strings still require selector, lifecycle and displayed-value verification.',
                         'Metadata discovery covers toolDefinitions resources/templates and DebugServer/propertyDB; other device data needs separate review.',
                         'Bundled extension manifests and English NLS are inspected; their runtime bundles and external webviews need separate review.',
                         'Value-bound choices require preserving stored values; catalog presence does not make them safe to replace.'],
              'files': files, 'counts': dict(Counter(row['status'] for row in records)),
              'uniqueTextCounts': dict(Counter(status for status, text in {(row['status'], row['text']) for row in records})),
              'candidates': records}
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'files': len(files), 'counts': result['counts'], 'output': str(output)}, ensure_ascii=False))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ccs', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    audit(args.ccs, args.output)
