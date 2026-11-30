# File-based UI source audit

The audit reads CCS files without starting CCS, importing its implementation modules, or creating IDE profiles and workspaces. Keep JSON reports in the ignored `.local` directory because they contain installed source text.

```sh
python3 tools/audit_sources.py --ccs /path/to/ccs --ast --extension-runtime --output .local/source-audit.json
CCS_TYPESCRIPT=/path/to/ccs/theia/resources/app/plugins/vscode.html-language-features/extension/server/node_modules/typescript/lib/typescript.js node tests/source-ast.test.cjs
python3 -m unittest discover -s tests -p test_audit_sources.py
```

The CCS directory contains `theia`, `eclipse`, and `ccs_base`. `--ast` uses the installed TypeScript parser to inspect conditional strings, joined literals, local constants, JSX, Markdown calls, identifiers and shadow-host declarations. `--extension-runtime` adds bundled extension JavaScript/MJS and HTML outside node_modules and requires `--ast`. Without these flags, only lexical, XML and manifest analysis runs. Parser tests skip when `CCS_TYPESCRIPT` is absent; normal CI does not prove installed-source analysis.

## Baseline and evidence

The 2026-12-01 audit of CCS 21.1.0.12__1.12.1 inspected 2,497 files: 465 tool/debugger XML files, 495 ASAR frontend/GUI Composer sources, 44 extension manifests/English NLS files, 1,488 extension JavaScript/MJS files and 5 HTML files. The pinned application hash and all 465 metadata hashes matched. TypeScript 5.6.3 reported no syntax errors and two depth-limit locations in C2000 MCP tool descriptions.

The syntax inventory contains 505 ID assignments, 24 preference-ID references, 124 shadow-host declarations and 12 `.html` assignments. These are not counts of visible widgets or webviews: service IDs and an HTML language-server mode assignment are included.

Each candidate retains file, line, kind, text, status and source area. `areaCounts` separates frontend, GUI Composer, metadata, manifests, extension implementation, language-server, register-data and HTML candidates. `syntax.limits` records cyclic/deep expressions and expansions above 32 string combinations.

A catalog match is not a display-path match. `catalogued-trimmed` records matches after removing outer whitespace; `catalogued-template` records explicitly reviewed templates. All still require selector and rendering verification. The Korean reference scan has 282,326 unreviewed occurrences, but 260,972 are register-data descriptions, 15,307 are HTML manifest/release-document text and 4,516 are language-server candidates. Do not call these missing UI translations or derive a translation percentage from them.

## Omission mechanisms

- **Numbered widgets:** `@ccs/ccstudio-debug/lib/browser/register-view/register-view.js:63` appends an instance number to the widget ID and sometimes its title. The overlay matches only registered base IDs and preserves numeric title suffixes and unrelated captions.
- **Composed graph titles:** `graph-view/graph-view.js:84` prepends `Graph - ` to the graph type. Source entries use the actual composed title.
- **Joined/conditional messages:** graph display properties, memory allocation and stack usage construct text outside simple property literals. AST analysis resolves bounded local expressions without executing them.
- **Shadow boundaries:** `@guicomposer/library/src/gc-widget-xds-register-view/gc-widget-xds-register-view.tsx:758` uses its own shadow root for Register/Value/Location/Description headings. Generic register-view selectors do not cover it.
- **Generated setting labels:** `@theia/preferences/lib/browser/util/preference-tree-label-provider.js:31` derives names from IDs. `views/components/preference-node-renderer.js:245` writes the headline. Derived candidates are marked inferred; source overrides and actual setting rows require review. Translate the scoped headline, never the setting ID or value.
- **Values used as headers:** `source-lookup/source-lookup-dialog.js:80` renders three disabled input defaults as column names. They remain value-bound candidates, not ordinary text substitutions.

ASAR paths above have the `node_modules/` prefix. Exact installation hashes are in `sources.lock.json`; do not update the compatibility baseline automatically.

## Unresolved application routes

C2000 IDEA creates register hover Markdown in `plugins/c2000-idea/extension/out/src/register.js:1020`. The same file uses register descriptions in generated source comments at lines 413–424 and in reports. Bulk replacement of register data would affect user code. Its migration webview assigns generated HTML in `out/src/migration.js:264`; CCStudio AI and Project also create webviews from bundled JavaScript. Top-document selectors do not prove access to these frames.

Keep input defaults, enum values, register identifiers, addresses, paths and user expressions unchanged. An HTML option without an explicit value uses its label as data and is skipped. Translate only separately proven display paths. The source catalogs include the confirmed debugger titles, empty-state text, generated setting headings and XDS columns; this does not establish coverage of all runtime states.

## Limits

Imported constants, arbitrary function returns, backend responses and remote content are not fully resolved. The scan excludes extension node_modules, source maps and script/style/pre/code bodies in HTML. It does not inspect every CCS backend or device database. JSX/HTML candidates and `.html` assignments can include data, examples and documentation.

The detailed Korean findings and validation boundary are maintained in the [reference audit](https://github.com/uoohyo/ccstudio-loc-ko/blob/main/docs/ui-source-audit.md). File evidence and unit tests are separate from installed-VSIX UI/lifecycle tests; neither catalog counts nor a zero syntax-error count establish complete translation or runtime safety.

## 실제 화면 적용 경로

늦게 생성되는 대화상자 본문은 제목 선택자의 `:has()` 일치 시점을 바꾼다. 메모리 속성 제목은 본문 내부가 아니라 대화상자 루트 아래에 있다. 컨테이너 제목은 표시 객체뿐 아니라 각 보기의 `originalContainerTitle`에도 저장된다. 프로젝트 명령 중 일부는 `label_default`·`label_override` getter를 사용하고, 선택 프로젝트 명령에는 프로젝트명이 붙는다. 카탈로그에 원문이 있어도 이 경로를 검사해야 실제 제목과 호버 적용을 확인할 수 있다.

이 경로의 번역·복원·실행 함수 보존은 `tests/overlay.test.mjs`와 `tests/static-ui.browser.mjs`가 검사한다. 실제 화면 검사 범위는 [검증 보고서](validation.md)를 따른다.
