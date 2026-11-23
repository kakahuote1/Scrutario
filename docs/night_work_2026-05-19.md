# Night Work Log 2026-05-19

## User Instructions

Mode constraints:
- Work in long-running night mode
- Reduce user-facing output
- Avoid subagents, high concurrency, and heavy CPU experiments
- Create this document to record the full instruction set and major work only
- Do not stop before the requested work is genuinely complete

Required fixes:
1. Critical OCR progress/data bug: after choosing an OCR model, many pages appear to be recognized while the top progress bar is still at page 0. Later, when the progress advances by one page, the corresponding page result disappears and confidence becomes 0%.
2. Critical OCR empty-output bug: some test PDFs cannot be recognized at all. The required sample is `D:\cursor\workplace\search\test\千页_竖排_不清晰_带图.pdf`, where the observed result was every page empty with 0 confidence.
3. Continue learning from `UB-Mannheim/escriptorium`; borrow useful product and engineering ideas, then adapt them to Scrutario instead of copying directly.

Release-prep requirements:
- Every functional change must be tested
- Tests must cover backend logic and frontend GUI behavior
- Personally exercise the graphical interface, not only scripts
- The app must not depend on this development machine, local environment variables, or preinstalled components
- A clean new machine must be able to use the app, import ability packages, and train models without manual environment setup
- After completion, update README screenshots
- Rebuild the installer and portable build
- Provide all offline ability packages
- Finish all GitHub-release preparation, then wait for the user's next instruction

## Work Log

- Created this log and recorded the instruction set without omitting requirements
- Inspected OCR orchestration, chunk callbacks, database page writes, renderer progress refresh, and scan-rule prepared-PDF mapping
- Reproduced the vertical unclear sample with limited page scans to avoid running the full thousand-page file
- Identified a progress-mapping mismatch: prepared scan-rule PDFs reported selected-page progress mixed with original-page totals
- Identified a data-loss risk: empty OCR checkpoints could overwrite existing OCR/imported/corrected page text and blocks
- Added empty-result preservation for OCR checkpoints so blank page output cannot erase existing page text or block coordinates
- Normalized scan-rule applied progress to selected-page totals while retaining original total as metadata
- Added selected-page progress metadata for prepared-PDF chunk callbacks
- Made OCR checkpoint progress use selected-page progress when scan rules are active
- Made final OCR completion progress use selected-page totals when scan rules prepared a subset PDF
- Reduced the default OCR chunk fallback from 10 pages to 2 pages when no model profile supplies a chunk size
- Added an empty-output fallback pass in the Python OCR runner: when a page returns no blocks, retry with alternate preprocessing modes before marking it empty
- Borrowed the eScriptorium principle of separating document preparation, recognition, checkpoints, and recovery: failed preprocessing should not be treated as final recognition failure
- Added smoke coverage for selected-page progress metadata and empty-checkpoint preservation
- Verified `npm run build:ts`, `npm run typecheck`, `npm run smoke:documents`, `npm run smoke:ocr-packages`, and `npm run smoke:chunks`
- Ran a limited real OCR sample on `test\千页_竖排_不清晰_带图.pdf` page 1 with `paddle-ppocrv5`; output was non-empty and progress used selected totals `1/1` after scan-rule preparation
- Removed duplicate scan-rule-applied progress emission so the UI receives one stable transition from rule preparation into OCR
- Verified Electron GUI screenshots and interaction smoke tests, including OCR profile dialog and scan-rule context menu behavior
- Replaced README GUI screenshots with the fresh smoke-test screenshots
- Rebuilt the installer, portable `win-unpacked` build, update manifest, source zip, and all offline ability packages
- Verified release artifacts with `npm run verify:release-readiness`
- Verified offline package import/self-test with `npm run smoke:default-packages`
- Added page-level streaming checkpoints for local Python OCR engines so a multi-page chunk can keep model-load efficiency while still writing each finished page immediately
- Added smoke coverage proving streamed Python page callbacks and progress events fire once per page
- Made streamed page writes sequential inside the OCR process wrapper to avoid database write races and reduce UI jitter
- Re-ran the low-clarity vertical sample after streaming changes; `paddle-ppocrv5` still produced non-empty output on the limited sample and scan-rule progress no longer duplicated the applied event
- Re-ran the same limited sample with `tesseract5`; it also produced non-empty output, confirming the empty-all-pages failure is not reproduced after the fallback/progress changes
- Ran broader regression checks: scan rules, document importer, search DB, training, GUI screenshots, and GUI interactions
- Rebuilt installer and portable output again after the streaming checkpoint change
- Verified the packaged `win-unpacked\Scrutario.exe` directly with a smoke run after clearing `ELECTRON_RUN_AS_NODE`, confirming release-mode startup and logging work
