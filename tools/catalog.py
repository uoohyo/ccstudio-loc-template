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


def translation_review(source, target):
    original = flatten(source)
    translated = flatten(target)
    return {
        'missing': sorted(original.keys() - translated.keys()),
        'exact': sorted(key for key in original.keys() & translated.keys()
                        if original[key] == translated[key]),
    }


def validate_translation(source, target, name, complete=False):
    original = flatten(source)
    translated = flatten(target)
    if complete and original.keys() != translated.keys():
        missing = sorted(original.keys() - translated.keys())
        extra = sorted(translated.keys() - original.keys())
        raise ValueError(f'{name}: incomplete translation; missing={missing}, extra={extra}')
    for key, value in translated.items():
        if key not in original:
            raise ValueError(f'{name}: unknown key {key}')
        if not value.strip():
            raise ValueError(f'{name}: empty value {key}')
        if placeholders(value) != placeholders(original[key]):
            raise ValueError(f'{name}: changed placeholders {key}')
    return len(translated), len(original)


def validate_overlay_entry(entry, original, name):
    if entry['source'] != original['label']:
        raise ValueError(f'{name}: stale source')
    if entry.get('format') != original.get('format'):
        raise ValueError(f'{name}: changed source format')
    if not isinstance(entry['target'], str) or not entry['target'].strip():
        raise ValueError(f'{name}: empty translation')
    if placeholders(entry['source']) != placeholders(entry['target']):
        raise ValueError(f'{name}: changed placeholders')
    source_variants = original.get('variants', [])
    target_variants = entry.get('variants', {})
    if (not isinstance(source_variants, list) or
            any(not isinstance(value, str) or not value.strip() for value in source_variants) or
            len(source_variants) != len(set(source_variants))):
        raise ValueError(f'{name}: invalid source variants')
    if not isinstance(target_variants, dict):
        raise ValueError(f'{name}: invalid translated variants')
    if target_variants.keys() != set(source_variants):
        missing = sorted(set(source_variants) - target_variants.keys())
        extra = sorted(target_variants.keys() - set(source_variants))
        raise ValueError(f'{name}: changed variants; missing={missing}, extra={extra}')
    for source, target in target_variants.items():
        if not isinstance(target, str) or not target.strip():
            raise ValueError(f'{name}: empty variant translation {source}')
        if placeholders(source) != placeholders(target):
            raise ValueError(f'{name}: changed variant placeholders {source}')


def validate(root):
    lock = read(root / 'sources.lock.json')
    for relative, expected in lock['sources'].items():
        if hashlib.sha256((root / relative).read_bytes()).hexdigest() != expected:
            raise ValueError(f'Source snapshot changed: {relative}')
    package = read(root / 'package.json')
    if package['engines']['vscode'] != '^1.110.1':
        raise ValueError('Update the compatibility baseline before changing engines.vscode')
    prefix = f'{package["publisher"]}.{package["name"]}'
    command_ids = [entry.get('command') for entry in package['contributes']['commands']]
    expected_command_ids = [f'{prefix}.{action}' for action in ['enable', 'disable', 'status']]
    if command_ids != expected_command_ids:
        raise ValueError('Command IDs must use the publisher.name namespace')
    sources = {'vscode': read(root / 'catalogs/en/vscode.json'),
               'theia': theia_pack(read(root / 'catalogs/en/theia.json'))}
    sources.update({file.stem: read(file) for file in sorted((root / 'catalogs/en/extensions').glob('*.json'))})
    counts = {}
    locales = package['contributes']['localizations']
    if len(locales) != 1:
        raise ValueError('One language per repository is required')
    ids = set()
    translations = {}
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
        translations[entry['id']] = target['contents']
    if ids != set(sources):
        raise ValueError('Every source catalog requires one translation contribution')
    overlay = read(root / 'translations/ccs-overlay.json')
    for kind, file in [('commands', 'ccs-commands.json'), ('menus', 'ccs-menus.json'), ('submenus', 'ccs-submenus.json'), ('widgets', 'ccs-widgets.json'), ('tooltips', 'ccs-tooltips.json'), ('progress', 'ccs-progress.json')]:
        original = read(root / 'catalogs/en' / file)
        if overlay[kind].keys() != original.keys():
            missing = sorted(original.keys() - overlay[kind].keys())
            extra = sorted(overlay[kind].keys() - original.keys())
            raise ValueError(f'{kind}: incomplete overlay; missing={missing}, extra={extra}')
        for key, entry in overlay[kind].items():
            validate_overlay_entry(entry, original[key], f'{kind}: {key}')
        counts[kind] = (len(overlay[kind]), len(original))
    if overlay['locale'] != locales[0]['languageId']:
        raise ValueError('Overlay and language pack locales differ')
    original_ui = read(root / 'catalogs/en/ccs-ui.json')
    if overlay['ui'].keys() != original_ui.keys():
        raise ValueError('Static UI scopes differ from the source catalog')
    ui_count = 0
    attribute_count = 0
    template_count = 0
    for key, scope in overlay['ui'].items():
        if (key not in original_ui or scope['selector'] != original_ui[key]['selector'] or
                scope.get('shadowRoots') != original_ui[key].get('shadowRoots')):
            raise ValueError(f'Changed UI scope: {key}')
        roots = scope.get('shadowRoots')
        if roots is not None and (not isinstance(roots, list) or not roots or
                                  any(not isinstance(value, str) or not value.strip() for value in roots)):
            raise ValueError(f'Invalid shadow roots: {key}')
        ui_count += validate_translation(original_ui[key]['messages'], scope['messages'], key, complete=True)[0]
        source_templates = original_ui[key].get('templates', {})
        target_templates = scope.get('templates', {})
        template_count += validate_translation(source_templates, target_templates, f'{key}: templates', complete=True)[0]
        for source, target in target_templates.items():
            if placeholders(source) != ['{0}'] or placeholders(target) != ['{0}'] or source == '{0}':
                raise ValueError(f'UI templates require one placeholder and a literal: {key}')
        source_attributes = original_ui[key].get('attributes', {})
        target_attributes = scope.get('attributes', {})
        if set(source_attributes) - {'title', 'placeholder', 'aria-label', 'label', 'caption', 'heading', 'tooltip'}:
            raise ValueError(f'Unsafe UI attributes: {key}')
        attribute_count += validate_translation(source_attributes, target_attributes, f'{key}: attributes', complete=True)[0]
    counts['static-ui'] = ui_count
    counts['ui-attributes'] = attribute_count
    counts['ui-templates'] = template_count
    counts['extension-ui'] = validate_translation(read(root / 'catalogs/en/extension-ui.json'),
                                                read(root / 'translations/extension-ui.json'), 'extension-ui')
    status_file = root / 'translation-status.json'
    if status_file.exists():
        status = read(status_file)
        if status.get('baseline') != 'sources.lock.json' or status.get('vscodeLocCommit') != lock['vscodeLocCommit']:
            raise ValueError('Translation review provenance differs from sources.lock.json')
        actual = {name: translation_review(sources[name]['contents'], translations[name])
                  for name in sources}
        for kind, file in [('commands', 'ccs-commands.json'), ('menus', 'ccs-menus.json'),
                           ('submenus', 'ccs-submenus.json'), ('widgets', 'ccs-widgets.json'), ('tooltips', 'ccs-tooltips.json'), ('progress', 'ccs-progress.json')]:
            original = read(root / 'catalogs/en' / file)
            actual[kind] = {
                'missing': [],
                'exact': sorted(key for key, entry in overlay[kind].items()
                                if entry['target'] == original[key]['label']),
            }
        actual['static-ui'] = {
            'missing': [],
            'exact': sorted(
                f'{scope}/{key}'
                for scope, entry in overlay['ui'].items()
                for key, value in flatten(entry['messages']).items()
                if value == flatten(original_ui[scope]['messages'])[key]
            ),
        }
        actual['ui-attributes'] = {
            'missing': [],
            'exact': sorted(f'{scope}/{key}'
                            for scope, entry in overlay['ui'].items()
                            for key, value in flatten(entry.get('attributes', {})).items()
                            if value == flatten(original_ui[scope].get('attributes', {}))[key]),
        }
        expected = {
            name: {
                'missing': status.get('missingTranslations', {}).get(name, []),
                'exact': status.get('exactEnglishReuse', {}).get(name, []),
            }
            for name in actual
        }
        if actual != expected:
            raise ValueError('Translation review status is stale')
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
    prefix = f'{package["publisher"]}.{package["name"]}'
    for command, action in zip(package['contributes']['commands'], ['enable', 'disable', 'status']):
        command.update(command=f'{prefix}.{action}', category=f'CCStudio Language Pack ({args.name})')
    package['repository']['url'] = f'https://github.com/{args.publisher}/ccstudio-loc-{args.language}'
    package['homepage'] = package['repository']['url']
    package['bugs'] = {'url': package['homepage'] + '/issues'}
    package['keywords'] = list(dict.fromkeys(package['keywords'] +
                                             [args.language, args.name, args.localized_name]))
    locale = package['contributes']['localizations'][0]
    locale.update(languageId=args.language, languageName=args.name, localizedLanguageName=args.localized_name)
    for file in sorted((ROOT / 'catalogs/en/extensions').glob('*.json')):
        relative = f'translations/extensions/{file.stem}.i18n.json'
        locale['translations'].append({'id': file.stem, 'path': './' + relative})
        write(output / relative, read(file))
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
    overlay = {'locale': args.language, 'commands': {}, 'menus': {}, 'submenus': {}, 'widgets': {}, 'tooltips': {}, 'progress': {}}
    for kind in ['commands', 'menus', 'submenus', 'widgets', 'tooltips', 'progress']:
        for key, value in read(ROOT / f'catalogs/en/ccs-{kind}.json').items():
            overlay[kind][key] = {'source': value['label'], 'target': value['label']}
            if 'format' in value:
                overlay[kind][key]['format'] = value['format']
            if 'variants' in value:
                overlay[kind][key]['variants'] = {variant: variant for variant in value['variants']}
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
