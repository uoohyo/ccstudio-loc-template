# Baseline validation

The source catalogs target CCStudio IDE 21.1.0.12__1.12.1, Theia 1.70.2 and VS Code API 1.110.1. The installation hash and source revisions are recorded in `sources.lock.json`.

The bundled VS Code metadata matches the official 1.110.1 distribution: 17,392 entries, 17,354 unique scope/key pairs, and no conflicting duplicate values. Theia source JSON matches the upstream 1.70.2 source. The external language-pack format can represent 1,438 Theia keys.

The Korean reference pack was installed through the CCS VSIX installation command in a fresh Windows profile. Its runtime test changed 292 command titles, 115 menu labels, and 17 scoped start-page text nodes, with zero source mismatches. Command handlers were preserved, displayed menu labels were checked, and restoration was verified. Catalog totals are not whole-product localization coverage.

An English-valued French project was generated, validated, unit-tested and packaged as a VSIX. This checks the template workflow; it does not constitute a French translation or a French CCS UI acceptance test.

Run `python3 -m unittest discover -s tests` in this repository. Generate a locale project and run its validator, `npm test`, and package command. `tests/smoke.mjs` requires the exact Windows CCS baseline and a fresh profile. The Korean repository also contains the automatic-start integration test and a detailed validation report.

The Korean reference passed first-time setup, managed relaunch, automatic rerouting after ordinary startup, the shortcut script, disabling without closing CCS, and keeping CCS alive after an injected translation error. A dynamic update-status title was conservatively skipped in one run; this is recorded separately from launch success.

The companion uses a private inspection pipe, not a TCP debugging port. It relies on internal APIs and must be revalidated for another CCS release. Do not force-kill it while CCS is open. Hardware operations, all TI dialogs, other operating systems, concurrent CCS windows and independent VS Code GUI installation are outside the tested scope. A path containing Korean characters did not pass the bundled Node.js directory-creation test; do not claim it is supported.

See the [Korean reference report](https://github.com/uoohyo/ccstudio-loc-ko/blob/main/docs/validation-report.md) when the repository contents are published. The local counterpart is `../ccstudio-loc-ko/docs/validation-report.md`.
