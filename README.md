# NeoLabs App Store for umbrelOS

Official Community App Store for installing all [NeoLabs](https://github.com/NeoLabs-Systems) self-hosted apps on **umbrelOS** with one click.

## How to Install on umbrelOS

1. Open your **umbrelOS** dashboard and launch the **App Store**.
2. Click the **`...`** menu in the top-right corner and select **Community App Stores**.
3. Paste the following repository URL and click **Add**:
   ```text
   https://github.com/NeoLabs-Systems/umbrel-app-store
   ```
4. Open **NeoLabs App Store** and install any NeoLabs app with one click.

## Included Apps

| App | Package ID | Port | Description | Repository |
| :--- | :--- | :---: | :--- | :--- |
| **NeoAgent** | `neolabs-neoagent` | `3333` | Self-hosted AI agent for automation, messaging, tools, integrations, and device control | [NeoLabs-Systems/NeoAgent](https://github.com/NeoLabs-Systems/NeoAgent) |
| **NeoCloud** | `neolabs-neocloud` | `3344` | Self-hosted, encrypted multi-user file cloud | [NeoLabs-Systems/NeoCloud](https://github.com/NeoLabs-Systems/NeoCloud) |
| **NeoRecall** | `neolabs-neorecall` | `4500` | Self-hosted smart recording and meeting memory system | [NeoLabs-Systems/NeoRecall](https://github.com/NeoLabs-Systems/NeoRecall) |
| **NeoRouter** | `neolabs-neorouter` | `4600` | Self-hosted AI inference router with one endpoint for every model | [NeoLabs-Systems/NeoRouter](https://github.com/NeoLabs-Systems/NeoRouter) |

## Automatic Updates

This repository automatically checks upstream GitHub Releases and GHCR multi-arch (`linux/amd64` + `linux/arm64`) image digests via GitHub Actions ([`.github/workflows/sync-releases.yml`](.github/workflows/sync-releases.yml)). Every update is validated before being committed to `main`, and umbrelOS notifies you when new versions are ready.

To switch an app's release channel between `stable` and `beta`, update `channel` in [`scripts/apps.json`](scripts/apps.json) or run the **Sync Releases** workflow manually with a channel override.
