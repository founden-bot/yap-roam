# Yap: Offline Voice Dictation & Audio Transcription for Roam Research

Dictate notes and transcribe audio or video recordings directly into your Roam Research blocks, **100% locally on your device**. No OpenAI API key, no cloud recording upload, and no external transcription server.

Built by [Yap](https://yapapp.cc/download?utm_source=roam-depot&utm_medium=plugin&utm_campaign=yap-roam) (O-mega Enterprise, Inc.).

## What It Does

- **100% On-Device Voice Dictation:** Click the **Yap** button in the Roam topbar, press `Alt+Shift+Y`, or run **Yap: Start or Stop Offline Voice Dictation** from the Command Palette. Your speech is transcribed locally via in-browser Whisper (WebAssembly / WebGPU) and inserted directly into your focused Roam block.
- **Offline Audio & Video File Transcription:** Run **Yap: Transcribe Audio or Video File Offline** to drop any `.mp3`, `.m4a`, `.wav`, `.ogg`, `.webm`, `.flac`, or `.mp4` recording and generate timestamped child blocks (`**[00:00]** ...`) underneath the active block.
- **Roam Graph Page-Title Vocabulary + Auto-Wikilinks:** Optionally prime local recognition using your own Roam graph page titles (100% local via `roamAlphaAPI.q`) and wrap recognized page titles in `[[double brackets]]`.
- **Custom Words & Desktop Export:** Add domain terms, client names, medical terminology, legal citations, or codebase identifiers via **Yap: Add Selected Text to Custom Words**, and export a Yap Desktop compatible `custom-words.json` at any time.

## Privacy

- All speech recognition runs inside a local browser Web Worker on your own computer.
- Speech model weights (~77 MB default `whisper-base`, ~41 MB `whisper-tiny`, or ~564 MB WebGPU `whisper-large-v3-turbo`) download once from Hugging Face and stay cached locally in your browser.
- Your voice recordings, audio files, graph page titles, and transcripts are never sent to Yap servers or any third-party AI API.
- The only optional network request to `yapapp.cc` occurs if you explicitly choose **Yap: Connect Yap Pro Account** to verify your email sign-in code.

## Commands

- `Yap: Start or Stop Offline Voice Dictation` (`Alt+Shift+Y` or topbar button)
- `Yap: Transcribe Audio or Video File Offline`
- `Yap: Add Selected Text to Custom Words`
- `Yap: Export Custom Words (custom-words.json)`
- `Yap: Connect Yap Pro Account`

## Free & Yap Pro

- **Free inside Roam:** Unlimited live dictation, up to 60 minutes per local audio file, 5 Custom Words, 10 Roam page-title vocabulary terms, and 3 voice templates.
- **Yap Pro ($49 first year, $6.90/month, or $99 one-time Lifetime launch offer):** Unlocks up to 1,000 Custom Words, 1,000 graph page-title terms, 500 voice templates, 4-hour local audio transcription, plus the native **Yap Desktop & Mobile apps** (macOS Apple Silicon, Windows 10/11 x64 & ARM64, iPhone, Android, and browser extensions) to dictate into every app on your computer with one hold key.
  - [Start a 10-day free trial or get Yap Pro](https://yapapp.cc/pricing?utm_source=roam-depot&utm_medium=plugin&utm_campaign=yap-roam)
  - [Download Yap for Mac & Windows](https://yapapp.cc/download?utm_source=roam-depot&utm_medium=plugin&utm_campaign=yap-roam)
  - [Convert existing Custom Words from Wispr Flow, Superwhisper, MacWhisper, or Dragon](https://yapapp.cc/switch?utm_source=roam-depot&utm_medium=plugin&utm_campaign=yap-roam)

## License

MIT License (c) 2026 O-mega Enterprise, Inc. Support: `hello@yapapp.cc`.

## Official Storefronts & Browser Add-ons

- **Mac & Windows Desktop App + 2027 Custom Words Starter Kit (itch.io):** https://yapdictation.itch.io/yap-offline-dictation
- **Firefox Voice Typing Add-on (Free, 100% local):** https://addons.mozilla.org/en-US/firefox/addon/yap-voice-typing-dictation/
- **Firefox Audio to Text Add-on (Free, first 60 min/file local):** https://addons.mozilla.org/en-US/firefox/addon/audio-to-text-by-yap/
- **ONLYOFFICE Desktop & Docs Plugin (100% local):** https://founden-bot.github.io/yap-onlyoffice/
- **Yap Pro ($49 first year, $69/yr after, or $99 Lifetime):** https://yapapp.cc/pricing

## Back-to-Work 2027 & Offline Transcription

- **Back-to-Work 2027 Setup & Offers (Mac, Windows, iPhone, Android):** [yapapp.cc/back-to-work](https://yapapp.cc/back-to-work?utm_source=github&utm_medium=readme&utm_campaign=yap-roam) ($49 first year, $99 one-time Lifetime, or free 14-day trial with 2 minutes free before creating an account)
- **Free In-Browser Offline Audio Transcription (zero upload, speaker labels):** [yapapp.cc/offline-transcription](https://yapapp.cc/offline-transcription?utm_source=github&utm_medium=readme&utm_campaign=yap-roam)
