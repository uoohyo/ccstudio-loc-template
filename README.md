<!-- markdownlint-disable MD033 MD041 -->
<p align="center">
  <img src="./imgs/ccstudio-loc-template_banner.png" alt="Language Pack for CCStudio IDE" width="800" />
</p>

<p align="center">
  <a href="https://github.com/uoohyo/ccstudio-loc-template/actions/workflows/validate.yml"><img src="https://img.shields.io/github/actions/workflow/status/uoohyo/ccstudio-loc-template/validate.yml?branch=main&amp;label=validate&amp;logo=github-actions&amp;style=flat-square" alt="Validate language pack" /></a>
  <a href="https://github.com/uoohyo/ccstudio-loc-template/blob/main/sources.lock.json"><img src="https://img.shields.io/badge/CCS-21.1-red?style=flat-square" alt="CCStudio IDE 21.1 baseline" /></a>
  <a href="https://github.com/uoohyo/ccstudio-loc-template/blob/main/package.template.json"><img src="https://img.shields.io/badge/VS_Code_API-1.110.1-blue?style=flat-square" alt="VS Code API 1.110.1 baseline" /></a>
  <a href="https://github.com/uoohyo/ccstudio-loc-template/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-see_notices-yellow?style=flat-square" alt="License notices" /></a>
</p>
<!-- markdownlint-enable MD033 MD041 -->

## Overview

Translation source and extension template for CCStudio IDE **21.1.0.12__1.12.1**, Theia **1.70.2**, and VS Code API **1.110.1**.

This repository has two translation layers:

- A standard VSIX language pack for VS Code-derived and Theia UI strings.
- An optional Windows companion for TI command/menu labels that have no language-pack keys. It uses a private Electron inspection pipe and does not modify the installed CCS application archive.

On a supported Windows CCS installation, first activation offers an Apply and Restart notification. Accepting it prepares the companion and reopens the same workspace. A normal IDE restart does not replace this initial setup. Disabled or previously deferred setups remain unchanged until the enable command is run.

The companion uses internal CCS objects and is restricted to the installation hash in `sources.lock.json`. It does not translate source files, build output, register values, or every TI dialog.

## Create a language pack

Use Python 3.10 or later and Node.js 22 or later. On Windows, `py -3` can replace `python3`.

```sh
python3 tools/catalog.py init --language fr --name French --localized-name Français --publisher YOUR_NAMESPACE --output ../ccstudio-loc-fr
```

The output must be empty; an existing `.git` directory is allowed. Edit the English values in `translations/`, `package.nls.fr.json`, and package metadata. Keep translation IDs, keys, placeholders, and the `source` fields unchanged. An untranslated template is not a release language pack.

```sh
cd ../ccstudio-loc-fr
python3 tools/catalog.py validate
python3 -m unittest discover -s tests
npm install
npm test
npm run package
```

Generated search keywords include the language ID, English name, and localized name. Repository, homepage, and issue links default to `https://github.com/<publisher>/ccstudio-loc-<language>`; update all three in `package.json` if your GitHub owner differs from your publishing namespace. Each generated project starts with its own `CHANGELOG.md`; record release changes there.

Generated projects include the 256×256 PNG icon at `imgs/icon.png`, referenced by `package.json`. Replace it with your own locale icon when needed; keep a minimum size of 128×128. SVG extension icons are not accepted by `vsce` publishing. See the [manifest reference](https://code.visualstudio.com/api/references/extension-manifest) and [publishing requirements](https://code.visualstudio.com/api/working-with-extensions/publishing-extension).

`package.template.json` is a development template, not a published extension. Each locale repository contains its own runtime files and catalogs; the installed extension does not depend on this repository.

## Source catalogs

| File | Purpose |
| --- | --- |
| `catalogs/en/vscode.json` | 17,354 unique source keys from 17,392 metadata entries; duplicate entries have identical English values |
| `catalogs/en/theia.json` | Native Theia source strings, including keys that cannot be represented by a standard VSIX contribution |
| `catalogs/en/ccs-commands.json` | TI command IDs and English titles observed in the reference installation |
| `catalogs/en/ccs-menus.json` | Explicit menu labels, addressed by menu path |
| `catalogs/en/ccs-submenus.json` | TI top-level menu labels |
| `catalogs/en/ccs-ui.json` | Scoped, fixed text on the start page; no editor or input contents |
| `catalogs/en/extension-ui.json` | Original messages for the language-pack extension itself |

The VS Code keys and English messages were compared against the official 1.110.1 distribution and match exactly. `sources.lock.json` records source revisions, hashes, and the validated CCS installation hash.

To reproduce the bundled English catalogs without modifying CCS:

```sh
python3 tools/catalog.py extract --asar /path/to/ccs/theia/resources/app.asar --output /new/output/directory
```

Do not relabel a new CCS version as supported by only changing the hash. Repeat startup, menu, restoration, and packaging checks against that installation.

## Contribution rules

Translate values rather than keys. Preserve `{0}`, `{1}`, and other positional placeholders. Prefer established IDE terminology and preserve product names, command identifiers, paths, and code examples. Missing standard translations fall back to English. Native unnamespaced Theia keys cannot be contributed through the current VSIX loader; supported built-in locales can also use Theia's bundled translations.

A menu translation is not a change to its command handler. The companion checks the expected source before changing a label, retains the same command IDs, and restores only labels that still match its own changes.

## Automated checks

The GitHub Actions workflow generates an English-valued French template, validates its keys and placeholders, runs the tests, and builds a VSIX. Windows CCS installation and restart tests require the exact licensed baseline locally; CI does not emulate CCS or hardware.

The companion requires the generated VSIX to be installed in the selected CCS profile. `Relaunch CCS` is routed through the companion in managed sessions because the native relaunch discards the private pipe handles. Do not force-terminate the companion while CCS is open.

## Documentation and related projects

- [Changelog](CHANGELOG.md)
- [Validation](docs/validation.md)
- [Korean Language Pack for CCStudio IDE](https://github.com/uoohyo/ccstudio-loc-ko): a translated extension built from this template

## Licenses and provenance

Original tools and documentation are MIT licensed. Microsoft source strings and translations retain the MIT notices in `licenses/`. Theia strings retain EPL-2.0 terms. TI-derived command/menu labels retain the TI Text File License and its TI-device use restriction. Do not redistribute the CCS application archive, compiler, or TI implementation source with a language pack.

Primary references: [VS Code 1.110.1](https://github.com/microsoft/vscode/tree/1.110.1), [vscode-loc](https://github.com/microsoft/vscode-loc), [Theia internationalization](https://theia-ide.org/docs/i18n/), [Theia extension mechanisms](https://theia-ide.org/docs/extensions/).
