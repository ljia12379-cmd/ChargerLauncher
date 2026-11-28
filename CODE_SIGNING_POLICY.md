# Code Signing Policy

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## Purpose

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it. Specifically, Charger Launcher only communicates with:
- Mojang / Microsoft Authentication & Minecraft Services (when the user logs in or downloads game files)
- BMCLAPI / Modrinth APIs (when the user downloads game cores, mod loaders, or mods)
- User-configured AI API endpoints (only when the user explicitly provides an API key and sends a prompt)
- Optional local/LAN/tunnel endpoints initiated explicitly by the user inside the built-in MC One-Click Server Panel

## Team Roles

- **Committers & Reviewers**: [@ljia12379-cmd](https://github.com/ljia12379-cmd)
- **Approvers**: [@ljia12379-cmd](https://github.com/ljia12379-cmd)

## Build & Signing Process

- All signed binaries are built exclusively from this public GitHub repository on GitHub-hosted `windows-latest` runners via [.github/workflows/release-sign.yml](.github/workflows/release-sign.yml).
- Unsigned build artifacts are uploaded to GitHub Actions artifact storage and submitted to SignPath.io using the official `signpath/github-action-submit-signing-request` action.
- Only official releases tagged and published from the `main` branch are signed and distributed on GitHub Releases and the official portal (`https://launcher.ljcyun.com/`).
