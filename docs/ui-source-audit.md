# UI source audit

Run `python3 tools/audit_sources.py --ccs /path/to/ccs --output .local/source-audit.json`. The CCS directory contains `theia`, `eclipse`, and `ccs_base`. The scanner reads the installation without modifying it. Keep reports in the ignored `.local` directory because they include installation source text.

The scanner discovers TI browser/electron-browser JavaScript and GUI Composer TSX inside `app.asar`, installed compiler `resources/toolDefinitions` and `templates/toolDefinitions` XML, DebugServer `propertyDB` XML, and bundled extension manifests with English NLS. Discovery is not limited to C2000 or to files already pinned in the lock.

Check `archive.baselineMatches` and each metadata `baselineMatches`: false means changed, null means discovered but not pinned. Discovery never updates the lock automatically. Bundled manifest hashes are recorded for the audit but are not installation-baseline assertions.

The full CCS 21.1.0.12__1.12.1 baseline contains 1,004 inspected files: 465 metadata XML files, 495 archive sources, and 44 manifests/NLS files. All 465 pinned XML hashes and the application archive hash match. Current occurrence/unique-text counts are:

| Status | Occurrences | Unique text per status |
| --- | ---: | ---: |
| catalogued | 25,380 | 2,843 |
| review-required | 2,786 | 824 |
| dynamic-review-required | 115 | 104 |
| value-bound-review-required | 1,768 | 195 |
| technical-identifier | 2,712 | 170 |
| upstream-interface-test | 7 | 7 |

Counts are not product coverage. A catalog match can belong to another screen; verify the selector and rendering. A single text can appear in multiple statuses. Explicit review classifications are in `catalogs/source-review.json`.

Debugger choices and manifest enum values remain value-bound review candidates even when their text appears in a catalog. Translate only display labels with separate stored values. An HTML option without an explicit value uses its text as data and is skipped. Preserve input values, register identifiers, addresses, paths and user expressions. Multi-line debugger warnings may render as separate text nodes and require line-level review.

Generated packs include `tests/metadata-ui.mjs`. The Korean reference checked 2,008 compiler/debugger label fixtures in the real CCS browser, including stored-value preservation and restoration. This is a rendering fixture, not a connected-device or Flash-operation test.

This is a lexical scan, not a full JavaScript parser. Indirect assignments, JSX text, computed messages, backend responses, bundled extension runtime code, external webviews, other metadata directories, OS dialogs and device-dependent screens need separate investigation. Build console output is excluded. CI verifies extraction and catalog structure; licensed Windows CCS integration runs are separate release evidence.
