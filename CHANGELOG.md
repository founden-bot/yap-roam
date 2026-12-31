# Changelog

## 1.0.1 (2026-12-31)

- Fixed non-empty block insertion duplicating dictated text (`mergeBlockText` now uses `smartSpace` without re-appending).
- Fixed microphone lifecycle so toggling, holding the shortcut, or unloading while the permission prompt is pending always cancels and releases the stream.
- Aborted block updates when a block cannot be read instead of overwriting existing text, and added Daily Note, clipboard, and modal transcript recovery (`Yap: Recover Last Transcript`).
- Guarded all in-flight dictation, file transcription, and account refresh work against extension unload.
- Removed promotional upgrade links from transcribed graph blocks (shown as a toast instead).
- Added a Sign out button in the account modal that clears the stored account token.
- Added multiline editors for Custom Words and Voice Templates, persisted default settings on load, fetched Roam page titles once per job, checked WebGPU `shader-f16` support before loading the `best` model, fixed 1-based progress counts, and clarified network disclosures in `README.md`.

## 1.0.0 (2026-12-30)

- Initial Roam Depot release of Yap Offline Voice Dictation & Audio Transcription.
- Added on-device microphone dictation into the active Roam block (`Alt+Shift+Y`, topbar button, and Command Palette).
- Added local audio/video file transcription into timestamped Roam child blocks.
- Added local Roam graph page-title vocabulary priming, optional `[[wikilink]]` wrapping, Custom Words, and `custom-words.json` export.
- Added optional Yap Pro account verification for extended Custom Words and 4-hour local transcription.
