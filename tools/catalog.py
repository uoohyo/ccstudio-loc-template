"""Create and validate CCStudio language packs with the Python standard library."""
import argparse
import hashlib
import json
import re
import shutil
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f'Duplicate JSON key: {key}')
        result[key] = value
    return result


def read(path):
    return json.loads(Path(path).read_text(encoding='utf-8'), object_pairs_hook=unique)


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def flatten(value, prefix=''):
    result = {}
    for key, child in value.items():
        name = prefix + key
        if isinstance(child, dict):
            nested = flatten(child, name + '/')
            if result.keys() & nested.keys():
                raise ValueError(f'Duplicate flattened key: {name}')
            result.update(nested)
        elif isinstance(child, str):
            if name in result:
                raise ValueError(f'Duplicate flattened key: {name}')
            result[name] = child
        else:
            raise ValueError(f'Expected string at {name}')
    return result


def theia_pack(source):
    # VSIX keys become id/scope/key. Unnamespaced native keys cannot be represented.
    contents = {}
    for key, value in flatten(source).items():
        parts = key.split('/', 2)
        if len(parts) == 3 and parts[0] == 'theia':
            contents.setdefault(parts[1], {})[parts[2]] = value
    return {'version': '1.0.0', 'contents': contents}


def placeholders(value):
    return sorted(re.findall(r'\{\d+\}', value))


def validate_translation(source, target, name):
    original = flatten(source)
    translated = flatten(target)
    for key, value in translated.items():
        if key not in original:
            raise ValueError(f'{name}: unknown key {key}')
        if not value.strip():
            raise ValueError(f'{name}: empty value {key}')
        if placeholders(value) != placeholders(original[key]):
            raise ValueError(f'{name}: changed placeholders {key}')
    return len(translated), len(original)


def validate(root):
    lock = read(root / 'sources.lock.json')
    for relative, expected in lock['sources'].items():
        if hashlib.sha256((root / relative).read_bytes()).hexdigest() != expected:
            raise ValueError(f'Source snapshot changed: {relative}')
    package = read(root / 'package.json')
    if package['engines']['vscode'] != '^1.110.1':
        raise ValueError('Update the compatibility baseline before changing engines.vscode')
    sources = {'vscode': read(root / 'catalogs/en/vscode.json'),
               'theia': theia_pack(read(root / 'catalogs/en/theia.json'))}
    counts = {}
    locales = package['contributes']['localizations']
    if len(locales) != 1:
        raise ValueError('One language per repository is required')
    ids = set()
    for entry in locales[0]['translations']:
        if entry['id'] in ids or entry['id'] not in sources:
            raise ValueError(f'Unsupported or duplicate translation ID: {entry["id"]}')
        ids.add(entry['id'])
        path = (root / entry['path']).resolve()
        if not path.is_relative_to(root.resolve()):
            raise ValueError('Translation path escapes the extension')
        target = read(path)
        if target.get('version') != '1.0.0':
            raise ValueError('Unsupported language pack data format')
        counts[entry['id']] = validate_translation(sources[entry['id']]['contents'], target['contents'], entry['id'])
    if ids != set(sources):
        raise ValueError('Both vscode and theia translation files are required')
    overlay = read(root / 'translations/ccs-overlay.json')
    for kind, file in [('commands', 'ccs-commands.json'), ('menus', 'ccs-menus.json'), ('submenus', 'ccs-submenus.json')]:
        original = read(root / 'catalogs/en' / file)
        for key, entry in overlay[kind].items():
            if key not in original or entry['source'] != original[key]['label']:
                raise ValueError(f'{kind}: stale source {key}')
            if entry.get('format') != original[key].get('format'):
                raise ValueError(f'{kind}: changed source format {key}')
            if not isinstance(entry['target'], str) or not entry['target'].strip():
                raise ValueError(f'{kind}: empty translation {key}')
            if placeholders(entry['source']) != placeholders(entry['target']):
                raise ValueError(f'{kind}: changed placeholders {key}')
        counts[kind] = (len(overlay[kind]), len(original))
    if overlay['locale'] != locales[0]['languageId']:
        raise ValueError('Overlay and language pack locales differ')
    original_ui = read(root / 'catalogs/en/ccs-ui.json')
    ui_count = 0
    for key, scope in overlay['ui'].items():
        if key not in original_ui or scope['selector'] != original_ui[key]['selector']:
            raise ValueError(f'Changed UI scope: {key}')
        ui_count += validate_translation(original_ui[key]['messages'], scope['messages'], key)[0]
    counts['static-ui'] = ui_count
    counts['extension-ui'] = validate_translation(read(root / 'catalogs/en/extension-ui.json'),
                                                read(root / 'translations/extension-ui.json'), 'extension-ui')
    return counts


def initialize(args):
    output = args.output.resolve()
    if output.exists() and any(p.name != '.git' for p in output.iterdir()):
        raise ValueError('Output must be empty (an existing .git directory is allowed)')
    if not re.fullmatch(r'[a-z][a-z0-9]*(?:-[a-z0-9]+)*', args.language):
        raise ValueError('Use a lowercase language ID such as ko or pt-br')
    for name in ['catalogs', 'licenses', 'tools', 'tests']:
        shutil.copytree(ROOT / name, output / name, dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns('__pycache__'))
    for name in ['sources.lock.json', 'LICENSE', '.gitignore', '.vscodeignore', 'extension.cjs']:
        shutil.copy2(ROOT / name, output / name)
    (output / 'imgs').mkdir()
    shutil.copy2(ROOT / 'imgs/icon.png', output / 'imgs/icon.png')
    package = read(ROOT / 'package.template.json')
    package.update(name=f'ccstudio-loc-{args.language}', publisher=args.publisher,
                   displayName=f'{args.name} Language Pack for CCStudio IDE')
    package['repository']['url'] = f'https://github.com/{args.publisher}/ccstudio-loc-{args.language}'
    package['homepage'] = package['repository']['url']
    package['bugs'] = {'url': package['homepage'] + '/issues'}
    package['keywords'] = list(dict.fromkeys(package['keywords'] +
                                             [args.language, args.name, args.localized_name]))
    locale = package['contributes']['localizations'][0]
    locale.update(languageId=args.language, languageName=args.name, localizedLanguageName=args.localized_name)
    write(output / 'package.json', package)
    (output / 'CHANGELOG.md').write_text(
        '# Changelog\n\n## Unreleased\n\n- Initialize the language pack with English source values.\n',
        encoding='utf-8')
    write(output / 'translations/main.i18n.json', read(ROOT / 'catalogs/en/vscode.json'))
    write(output / 'translations/theia.i18n.json', theia_pack(read(ROOT / 'catalogs/en/theia.json')))
    ui = read(ROOT / 'catalogs/en/extension-ui.json')
    write(output / 'translations/extension-ui.json', ui)
    titles = {key: ui[key] for key in ['enableCommand', 'disableCommand', 'statusCommand']}
    write(output / 'package.nls.json', titles)
    write(output / f'package.nls.{args.language}.json', titles)
    overlay = {'locale': args.language, 'commands': {}, 'menus': {}, 'submenus': {}}
    for kind in ['commands', 'menus', 'submenus']:
        for key, value in read(ROOT / f'catalogs/en/ccs-{kind}.json').items():
            overlay[kind][key] = {'source': value['label'], 'target': value['label']}
            if 'format' in value:
                overlay[kind][key]['format'] = value['format']
    overlay['ui'] = read(ROOT / 'catalogs/en/ccs-ui.json')
    write(output / 'translations/ccs-overlay.json', overlay)
    print(f'Created {output}; replace the English values before publishing.')


def extract(archive, output):
    if output.exists():
        raise ValueError('Extraction output must not exist')
    with archive.open('rb') as stream:
        header = stream.read(16)
        base = 8 + struct.unpack('<I', header[4:8])[0]
        tree = json.loads(stream.read(struct.unpack('<I', header[12:16])[0]))

        def item(path):
            node = tree
            for part in path.split('/'):
                node = node['files'][part]
            if node.get('unpacked') or 'link' in node:
                raise ValueError(f'Expected a packed regular file: {path}')
            stream.seek(base + int(node['offset']))
            return json.loads(stream.read(node['size']))

        version = item('node_modules/@theia/core/package.json')['version']
        if version != '1.70.2':
            raise ValueError(f'Unsupported Theia baseline: {version}')
        metadata = item('node_modules/@theia/core/src/common/i18n/nls.metadata.json')
        contents = {}
        for scope, keys in metadata['keys'].items():
            messages = metadata['messages'][scope]
            if len(keys) != len(messages):
                raise ValueError(f'Key/message count differs: {scope}')
            contents[scope] = {key if isinstance(key, str) else key['key']: message
                               for key, message in zip(keys, messages)}
        write(output / 'vscode.json', {'version': '1.0.0', 'contents': contents})
        write(output / 'theia.json', item('node_modules/@theia/core/i18n/nls.json'))
    print(f'Extracted English source catalogs to {output}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('validate')
    init = commands.add_parser('init')
    for name in ['language', 'name', 'localized-name', 'publisher']:
        init.add_argument('--' + name, required=True)
    init.add_argument('--output', type=Path, required=True)
    source = commands.add_parser('extract')
    source.add_argument('--asar', type=Path, required=True)
    source.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    if args.command == 'init':
        initialize(args)
    elif args.command == 'extract':
        extract(args.asar, args.output)
    else:
        print(json.dumps(validate(ROOT), ensure_ascii=False))
