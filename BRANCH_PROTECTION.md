# Please protect `main`

To the owner of this repository: `main` has no branch protection. Everyone with write access can push to it directly, force push it or delete it.

## Suggested rules

- Changes only through a pull request, merged by squash
- CI checks must pass
- Review conversations resolved, no approval required
- No force push, no deletion

## How to set them

1. Download [this ruleset file](https://github.com/jonathansigg/LocalMaxxer/blob/6003b14c4fea2709df2a945a39601472360b6aed/.github/rulesets/main.json).
2. Open **Settings → Rules → Rulesets → New ruleset → Import a ruleset** and pick it.

The file requires the checks of a CI workflow that builds the app and the engine on Linux, macOS and Windows. This repository does not have that workflow yet, so remove the required status checks before importing, or add the workflow first. It can be sent as a separate pull request.

This file can be deleted once the rules are set.
