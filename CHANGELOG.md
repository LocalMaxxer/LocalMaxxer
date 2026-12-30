# Changelog

All notable changes to LocalMaxxer are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Load Qwen 4 GGUF files you already have on disk ([#57](https://github.com/LocalMaxxer/LocalMaxxer/pull/57)).
- An OpenAI-compatible API in the engine, `lmx-engine api`, for clients on the same computer ([#58](https://github.com/LocalMaxxer/LocalMaxxer/pull/58)).
- Import local Qwen 4 models in the app and manage them under Settings > Models ([#59](https://github.com/LocalMaxxer/LocalMaxxer/pull/59)).
- Downloads for uncensored Qwen 4 builds ([#60](https://github.com/LocalMaxxer/LocalMaxxer/pull/60)).
- Tool calls in the local API, so coding agents can use their own tools ([#61](https://github.com/LocalMaxxer/LocalMaxxer/pull/61)).
- An "Allow local API" switch in Settings, token usage in streamed answers and API documentation ([#62](https://github.com/LocalMaxxer/LocalMaxxer/pull/62)).
- An "Add to opencode" button. A busy API port moves to a free one ([#63](https://github.com/LocalMaxxer/LocalMaxxer/pull/63)).
- `lmx`, a terminal command for settings, models and the local API ([#64](https://github.com/LocalMaxxer/LocalMaxxer/pull/64)).

## [0.3.0] - 2026-12-26

### Added

- DeepSeek V4.1 Flash on an 8 GB graphics card.
- Mac support on Apple Silicon, including PC Maxxer.

### Changed

- Qwen 4 is faster, with up to 100 tokens per second on an 8 GB graphics card.

## [0.2.0] - 2026-12-20

### Added

- PC Maxxer: Qwen 4 can use your computer.
- An Image tab that runs Qwen-Image-2.1 Turbo on your GPU.
- A Video tab: Qwen 4 writes an animation and LocalMaxxer renders an MP4.

## [0.1.0] - 2026-12-15

### Added

- First public release for Windows and Linux.

[Unreleased]: https://github.com/LocalMaxxer/LocalMaxxer/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/LocalMaxxer/LocalMaxxer/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/LocalMaxxer/LocalMaxxer/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/LocalMaxxer/LocalMaxxer/releases/tag/v0.1.0
