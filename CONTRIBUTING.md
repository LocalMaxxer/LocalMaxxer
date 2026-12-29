# Contributing to LocalMaxxer

## Set up

The app (Electron and TypeScript) is in `app/`, the engine (Rust and Vulkan) is in `engine/`.

```sh
cd app
npm ci --ignore-scripts
npm run typecheck
npm run build
```

The engine compiles its shaders with glslang 16.6.0. Older versions, such as the 15.1 package in Ubuntu, fail to compile them. Point `LMX_GLSLANG` at the binary:

```sh
cd engine
LMX_GLSLANG=/path/to/glslang cargo build --release
```

To build a complete installer, see [Build From Source](README.md#build-from-source).

## Commits

Commit messages follow [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/):

```
<type>(<scope>): <description>

<body: what changed and why>
```

| Type | Use for |
|---|---|
| `feat` | a new feature |
| `fix` | a bug fix |
| `perf` | a change that makes something faster or smaller |
| `refactor` | a code change that neither adds a feature nor fixes a bug |
| `docs` | documentation only |
| `test` | tests only |
| `build` | packaging, installers, dependencies |
| `ci` | GitHub workflows |
| `chore` | anything else |

The scope is optional: `app`, `engine` or `installer`. Write the description in the imperative, start it in lower case and leave out the final period.

A breaking change gets a `!` after the type or scope and a `BREAKING CHANGE:` footer.

```
feat(engine): load Qwen 4 GGUF files from a path
fix(app): keep the API setting when the port is busy
```

## Pull requests

- One topic per pull request, based on `main`.
- The title follows the same format as a commit message, because it becomes the commit message when the pull request is squash merged.
- Say what changed, why, how you checked it and what you could not test. Name the hardware if you ran a model.
- Add a line to the changelog, see below.

## Changelog

[CHANGELOG.md](CHANGELOG.md) follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). A pull request that changes what a user sees adds a line under `Unreleased`, in the group `Added`, `Changed`, `Fixed`, `Removed` or `Security`. Write it for users, not for developers.

For a release, `Unreleased` becomes a section with the version and date, and a new empty `Unreleased` goes above it. Versions follow [Semantic Versioning](https://semver.org/) and match `app/package.json` and `engine/Cargo.toml`.
