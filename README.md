# Yap: Offline Voice Dictation & Audio Transcription for Roam Research

> **2027 Offline Mac & Windows Dictation Resources:** [Download Yap (3 free days, no card)](https://yapapp.cc/download) · [Migrate Custom Words from Wispr Flow / Superwhisper / Dragon (/switch)](https://yapapp.cc/switch) · [2027 Switcher & 3-Year Cost Guide](https://founden-bot.github.io/dictation-switcher/) · [Writers & Journalists Offline Guide (Read the Docs)](https://offline-dictation-privacy-guide.readthedocs.io/en/latest/writers-journalists/) · [Team Lifetime Bundles](https://yapapp.cc/teams/lifetime)

Dictate notes and transcribe audio or video recordings directly into your Roam Research blocks with **100% on-device speech recognition** (after the initial one-time runtime and model downloads). No OpenAI API key, no cloud recording upload, and no external transcription server.

Built by [Yap](https://yapapp.cc/download?utm_source=roam-depot&utm_medium=plugin&utm_campaign=yap-roam) (O-mega Enterprise, Inc.).

**Now live in Roam Depot:** Open **Settings -> Roam Depot** inside Roam Research and search **Yap: Offline Voice Dictation** for 1-click install. For system-wide offline dictation into Word, Outlook, Slack, terminals, and every app on Mac, Windows, iPhone, and Android, see [Yap Desktop & Mobile](https://yapapp.cc/download?utm_source=roam-depot&utm_medium=plugin&utm_campaign=yap-roam) ([Privacy & Confidential Work](https://yapapp.cc/confidential-dictation?utm_source=roam-depot&utm_medium=plugin&utm_campaign=yap-roam)).

## What It Does

- **On-Device Voice Dictation:** Click the **Yap** button in the Roam topbar, press `Alt+Shift+Y`, or run **Yap: Start or Stop Offline Voice Dictation** from the Command Palette. After the first-use runtime and model cache locally, all speech recognition runs offline inside a local browser Web Worker via Whisper (WebAssembly / WebGPU) and inserts directly into your focused Roam block.
- **Local Audio & Video File Transcription:** Run **Yap: Transcribe Audio or Video File Offline** to drop any `.mp3`, `.m4a`, `.wav`, `.ogg`, `.webm`, `.flac`, or `.mp4` recording and generate timestamped child blocks (`**[00:00]** ...`) underneath the active block (or today's Daily Note).
- **Roam Graph Page-Title Vocabulary + Auto-Wikilinks:** Optionally prime local recognition using your own Roam graph page titles (100% local via `roamAlphaAPI.q`) and wrap recognized page titles in `[[double brackets]]`.
- **Custom Words, Voice Templates & Recovery:** Edit Custom Words and Voice Templates in a multiline editor from the settings panel, add highlighted text via **Yap: Add Selected Text to Custom Words**, recover your last transcript anytime via **Yap: Recover Last Transcript**, and export a Yap Desktop compatible `custom-words.json`.

## Privacy & Network Activity

**"100% offline" applies to transcription after the initial one-time downloads.** Specifically:

- **One-time runtime download (`yapapp.cc`, with GitHub Releases fallback):** On first use for all users, the extension downloads the ONNX Runtime WebAssembly binary (`ort-wasm-simd-threaded.wasm`, or `ort-wasm-simd-threaded.asyncify.wasm` for the WebGPU `best` model) from `yapapp.cc` (falling back to GitHub Releases), verifies its SHA-256 checksum before executing it, and caches it locally in IndexedDB.
- **One-time speech model download (`huggingface.co`):** On first use for a selected model tier, the Whisper weights (~77 MB default `whisper-base`, ~41 MB `whisper-tiny`, or ~564 MB WebGPU `whisper-large-v3-turbo` if WebGPU `shader-f16` is supported) download once from Hugging Face and stay cached locally in your browser.
- **Zero audio, transcript, or graph uploads:** Your voice recordings, audio files, Roam page titles, and transcripts are processed exclusively inside your local browser Web Worker and are never sent to Yap servers or any third-party AI API.
- **Optional Yap Pro account requests (`yapapp.cc`):** If you choose **Yap: Connect or Sign Out of Yap Pro Account**, the extension contacts `yapapp.cc` to send and verify your email sign-in code. While signed in, the extension periodically rechecks your Pro license lease with `yapapp.cc` on load once the local lease refresh interval elapses. You can sign out at any time from the account modal to remove the stored account token from `localStorage`.

## Commands

- `Yap: Start or Stop Offline Voice Dictation` (`Alt+Shift+Y` or topbar button)
- `Yap: Transcribe Audio or Video File Offline`
- `Yap: Recover Last Transcript`
- `Yap: Add Selected Text to Custom Words`
- `Yap: Export Custom Words (custom-words.json)`
- `Yap: Connect or Sign Out of Yap Pro Account`

## Free & Yap Pro

- **Free inside Roam:** Unlimited live dictation, up to 60 minutes per local audio file, 5 Custom Words, 10 Roam page-title vocabulary terms, and 3 voice templates.
- **Yap Pro ($49 first year, $6.90/month, or $99 one-time Lifetime launch offer):** Unlocks up to 1,000 Custom Words, 1,000 graph page-title terms, 500 voice templates, 4-hour local audio transcription, plus the native **Yap Desktop & Mobile apps** (macOS Apple Silicon, Windows 10/11 x64 & ARM64, iPhone, Android, and browser extensions) to dictate into every app on your computer with one hold key.
  - [Start a 10-day free trial or get Yap Pro](https://yapapp.cc/pricing?utm_source=roam-depot&utm_medium=plugin&utm_campaign=yap-roam)
  - [Download Yap for Mac & Windows](https://yapapp.cc/download?utm_source=roam-depot&utm_medium=plugin&utm_campaign=yap-roam)
  - [Convert existing Custom Words from Wispr Flow, Superwhisper, MacWhisper, or Dragon](https://yapapp.cc/switch?utm_source=roam-depot&utm_medium=plugin&utm_campaign=yap-roam)

## License

MIT License (c) 2026 O-mega Enterprise, Inc. Support: `hello@yapapp.cc`.
