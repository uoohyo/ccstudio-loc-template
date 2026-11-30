# Baseline validation

The template targets CCStudio IDE 21.1.0.12__1.12.1, Theia 1.70.2 and VS Code API 1.110.1. The companion is restricted to Windows and the installation hash in `sources.lock.json`. Standard language-pack contributions are platform-independent in format; macOS/Linux CCS integration has not been validated.

The source catalogs contain 17,354 VS Code keys, 1,438 representable Theia keys, 505 declaration keys for 19 Microsoft extensions, 455 command labels, 193 explicit menu labels, 34 submenu labels, 28 widget captions, 14 toolbar tooltips, 2 progress messages, 3,091 scoped static messages, 216 display attributes and 50 templates. Counts represent catalog entries, not product-wide coverage.

The file audit covers 2,497 source/metadata/manifest/runtime files without launching CCS. All 465 pinned XML hashes and the ASAR hash match. The installed parser reported zero syntax errors and two bounded-analysis limits. See [UI source audit](ui-source-audit.md) for actual source areas, omission mechanisms and remaining routes.

Python tests in the template ran 31 tests with one expected translation-only skip. A generated English-valued French project passed catalog validation, 66 JavaScript tests, and VSIX packaging. The Korean project passed the same 66 JavaScript tests on Linux Node.js and CCS's Windows Node.js 22.7.0. Six additional AST regression tests passed with the installed TypeScript parser. These tests do not start CCS or prove that every display selector reaches its target.

Users launch CCS normally. The extension uses the existing configuration, cache and workspace, creates no CCS profile or desktop shortcut, and preserves empty windows. A process restart can be necessary to establish the private inspection pipe. Session guards prevent concurrent control and retain ownership when CCS survives a failed companion.

Actual installation and lifecycle evidence applies to the exact artifact tested. Earlier isolated-profile and shortcut checks are not evidence for all current startup paths. Current source-only changes, published-version upgrades, companion termination with a real running CCS, all multi-window combinations, hardware/Flash operations and external webviews have not all been execution-validated. The [Korean validation report](https://github.com/uoohyo/ccstudio-loc-ko/blob/main/docs/validation-report.md) distinguishes these limits from passing checks.

Run repository Python tests, generate a language-pack project, validate it, run its unit tests, and package it before release. Generated English-valued fixtures are not completed translations. The CI workflow validates and packages a generated project; it does not run licensed CCS, hardware, or installed-source AST analysis.
