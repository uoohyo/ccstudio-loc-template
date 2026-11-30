# Baseline validation

The template targets CCStudio IDE 21.1.0.12__1.12.1, Theia 1.70.2 and VS Code API 1.110.1. Installation hashes and source revisions are recorded in `sources.lock.json`. The full installation audit covers 1,004 source/metadata/manifest files; see [UI source audit](ui-source-audit.md).

The catalogs contain 17,354 VS Code keys, 1,438 representable Theia keys, 454 command labels, 193 explicit menu labels, 34 submenu labels, 14 widget captions, 14 toolbar tooltips, 2 progress messages, 2,613 scoped static messages, 163 display attributes and one title template.

Run Python tests in this repository, then generate a locale project and run its catalog validator, Python tests, `npm test`, and packaging command. Extension runtime tests require generated translations; do not run them directly in the source template. The generated French fixture passed 28 Python tests with one expected template-only skip, 59 JavaScript tests, validation and VSIX packaging. English-valued fixtures are not a completed French translation.

The Korean reference was installed into a fresh Windows CCS profile. The visible UI run reported 426 command labels, 271 menu instances, 11 widget captions, 85 tooltip instances, and zero source mismatches. Counts depend on active views and do not measure product-wide coverage. Command handlers and restoration were checked. Browser DOM fixtures checked 2,008 compiler/debugger labels while preserving inputs and selection values.

Installed-VSIX lifecycle checks cover setup consent, workspace trust reload, Display Language changes, explicit enable/disable, French/Korean handoff, unsaved-document cancellation, native relaunch, normal startup, shortcut startup and injected translation failure. The harness also checks MCP listener ownership, user settings and workspace extension recommendations. The current results and repeat-run status are maintained in the [Korean validation report](https://github.com/uoohyo/ccstudio-loc-ko/blob/main/docs/validation-report.md).

The companion uses a private inspection pipe. It waits for actual CCS process exit before releasing profile ownership and handing off to another locale. Test profiles allocate separate ports for the bundled TI MCP services; production code does not change these settings. Default-port checks require ports 55000 and 55001 to be free before launch.

Hardware/Flash operations, all device screens, external webviews, other operating systems and concurrent-window integration are not covered by these results. Abrupt termination during lock acquisition and non-ASCII Windows paths remain documented limitations. Do not describe unit tests or catalog presence as exhaustive runtime safety.
