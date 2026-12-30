# Foundry VTT MCP Bridge

> **Credits.** This is a fork of [foundry-vtt-mcp](https://github.com/adambdooley/foundry-vtt-mcp) by **Adam Dooley** and its contributors (MIT licence). The module, the server, the bridge between them and most of the tools are their work; this fork restructured the code and added to it. Features from community forks by **flownzu**, **Jeffrey Winters (KillgoreAlpha)**, **Erik Gieszelmann (ErikGenibo)** and **Khelben La'Forge** were ported with the original authors kept in the git history. Who did what: [docs/CREDITS.md](docs/CREDITS.md). If you want the original, it is [here](https://github.com/adambdooley/foundry-vtt-mcp).

Connect Foundry VTT to Claude Code, Claude Desktop or another MCP client for AI-powered campaign management through the Model Context Protocol (MCP). It currently supports Dungeons and Dragons Fifth Edition, Pathfinder Second Edition, Das Schwarze Augen Fifth Edition, Cosmere RPG System, Warhammer Fantasy Roleplay 4th Edition, & Mongoose Traveller 2nd Edition. The majority of MCP tools are system agnostic or have features that are aware of the system it is working with, excluding some DSA 5 specific tools.

## Overview

The Foundry MCP Bridge enables natural AI conversations with your Foundry VTT game data:

- **Quest Creation**: [Create quests from prompts that incorporate what exists in your world and journals](https://www.youtube.com/watch?v=NqyB_z2AKME)
- **Character Management**: Query character stats, abilities, and information
- **Compendium Search**: Find items, spells, and creatures using natural language
- **Content Creation**: Generate actors, NPCs, and quest journals from simple prompts
- **Scene Information**: Access current scene data and world details
- **Dice Coordination**: Interactive roll requests with player targeting
- **Campaign Management**: Multi-part quest and campaign tracking
- **Map Generation**: Create maps from prompts and automatically upload them into scenes in Foundry VTT using the optional ComfyUI component

## Installation

Install from source: this is the tested way. It takes a few minutes and is how the bridge runs for the maintainers. The steps are written so that an AI agent with a shell can follow them.

### How the pieces fit

```text
AI client ──stdio──> MCP server (this PC) ──ws://localhost:31415──> Foundry module (in the GM's browser tab) ──> Foundry server
```

- The **MCP server** runs on the PC where the GM's browser runs. Your AI client starts it.
- The **Foundry module** runs inside the GM's browser tab and connects to the MCP server. Foundry itself can run anywhere: on the same PC, in Docker, on a NAS, behind HTTPS. Browsers allow an HTTPS page to reach `ws://localhost`.
- No GM tab open, no connection. A background tab still works, but browsers slow its timers down.

### Requirements

- **Foundry VTT v13 or v14**, and a GM login. Verified on Pathfinder 2e 8.7.2 and D&D 5e 6.0.6.
- **Node.js 18 or newer** (tested with 24) and npm 9 or newer, plus git.
- **An MCP client** that starts servers over stdio: Claude Code, Claude Desktop or another one.
- Write access to Foundry's `Data/modules` folder (directly, over a network share, or by upload).

### 1. Build

```bash
git clone https://github.com/DerJJ/foundry-vtt-mcp.git
cd foundry-vtt-mcp
npm install
npm run build
```

This builds three packages: `shared`, the server in `packages/mcp-server/dist` and the module in `packages/foundry-module/dist`. `npm run build` does not empty `dist` first; delete it if you want a clean build.

### 2. Install the Foundry module

Copy these parts of `packages/foundry-module` into a folder called **`foundry-mcp-bridge`** in Foundry's `Data/modules`:

`module.json`, `dist/`, `lang/`, `styles/`, `templates/`, `scripts/`

The folder name and the id in `module.json` must stay `foundry-mcp-bridge`: the server and the module find each other by it.

Windows (PowerShell), with Foundry's data folder in `$data`:

```powershell
$src = "packages\foundry-module"; $dst = "$data\modules\foundry-mcp-bridge"
New-Item -ItemType Directory -Force $dst | Out-Null
foreach ($p in 'module.json','dist','lang','styles','templates','scripts') { Copy-Item -Recurse -Force "$src\$p" $dst }
```

macOS and Linux:

```bash
dst="$DATA/modules/foundry-mcp-bridge"; mkdir -p "$dst"
cp -r packages/foundry-module/{module.json,dist,lang,styles,templates,scripts} "$dst"/
```

Then:

1. **Restart the Foundry server** (or the container): Foundry reads the module list when it starts.
2. In your world, enable **Foundry MCP Bridge** under Manage Modules.
3. In **Module Settings → Foundry MCP Bridge**, choose the **Access level** (_Read only_, _Read & write_, or _Full access_ to also delete). Switch on **Allow script and macro execution** only if the AI may run JavaScript in your browser.
4. Do not use Foundry's "update" button for a module built from source: it replaces your build with the latest [release](https://github.com/DerJJ/foundry-vtt-mcp/releases).

### 3. Connect your AI client

Use the absolute path to `packages/mcp-server/dist/index.js`.

**Claude Code:**

```bash
claude mcp add --scope user foundry-mcp -- node /absolute/path/to/foundry-vtt-mcp/packages/mcp-server/dist/index.js
```

`--scope user` makes the tools available in every folder. Without it they only exist in the folder where you ran the command.

**Claude Desktop:** add a `foundry-mcp` entry to the `mcpServers` section of `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "foundry-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/foundry-vtt-mcp/packages/mcp-server/dist/index.js"]
    }
  }
}
```

If the file already has content, add the entry inside the existing `mcpServers` object instead of pasting the whole block; a second top-level `{ }` makes the file invalid JSON.

> **Windows Store / MSIX installs of Claude Desktop** read the config from `%LOCALAPPDATA%\Packages\<...Claude...>\LocalCache\Roaming\Claude\claude_desktop_config.json`, not `%APPDATA%\Claude\`. A major Claude Desktop update can reset that folder.

No environment variables are needed for the usual setup:

| Variable                        | Default        | Use                                                                                        |
| ------------------------------- | -------------- | ------------------------------------------------------------------------------------------ |
| `FOUNDRY_PORT`                  | `31415`        | Port the module connects to. Change it only together with the port in the module settings. |
| `FOUNDRY_BIND_ADDRESS`          | all interfaces | Set `127.0.0.1` so that only this PC can connect.                                          |
| `FOUNDRY_MCP_CONTROL_PORT`      | `31414`        | Channel between the server processes.                                                      |
| `FOUNDRY_WEBRTC_SIGNALING_PORT` | `31416`        | WebRTC signalling.                                                                         |

### Foundry behind HTTPS, or on The Forge

The browser makes the connection, so it does not matter where Foundry runs. What matters is the GM's PC: the browser with the GM tab and the MCP server have to be on the same machine.

1. **Connection type.** _Auto_ picks WebRTC on an HTTPS page. If that does not connect, set **Module Settings → Foundry MCP Bridge → Connection Type** to _WebSocket_, with host `localhost`. An HTTPS page may open `ws://localhost`.
2. **The browser asks.** Chrome and Edge from version 147 ask for permission before a public website may reach your own PC. Allow it for your Foundry address. If you clicked it away, the setting is in the site information next to the address.
3. **On The Forge**, the module folder cannot be copied by hand:
   - Install Foundry on your PC once, put the module into its `Data/modules/foundry-mcp-bridge` as in step 2, and upload it with The Forge's **Import Wizard**. Switch off the option to take packages from the Bazaar, because the Bazaar has the original project's version, if any.
   - Or use **Install From Manifest** in the Bazaar with `https://github.com/DerJJ/foundry-vtt-mcp/releases/latest/download/module.json`, which installs the latest release of this fork. Use a server of the same version.
   - Then enable the module in the world. Uploaded images go to your Forge Assets Library.

Only a **GM** can connect the bridge. To use it in someone else's game, that GM has to install the module and run the MCP server on their own PC; a player cannot.

> The Forge part is written from The Forge's documentation and this module's code. It has not been tried on The Forge yet. HTTPS with a self-hosted Foundry is how the bridge runs for the maintainers.

### 4. Check that it works

1. Start or restart your AI client. It starts the server.
2. Open the world as GM in a browser, and keep that tab open. The module connects within about 30 seconds; the browser console (F12) shows `[foundry-mcp-bridge] GM connection established`.
3. Ask the AI to call the `world` tool with action `capabilities`. It answers with the game system, the access level and which gated features are on.

If it does not connect: `netstat -ano | findstr 31415` (Windows) or `lsof -i :31415` shows which process holds the port. Only one server can hold it.

### Several sessions on one PC

Every AI session starts its own small server process, but they all share **one backend**, started by the first session. It holds ports 31414 and 31415, and all sessions see the same world through it. There is no locking between sessions: two sessions changing the same document overwrite each other.

### Updating

```bash
git pull
npm install
npm run build
```

- **Module changed** (anything under `packages/foundry-module`): copy it again as in step 2, then reload the GM tab. Restart the Foundry server if `module.json` changed.
- **Server changed:** the shared backend keeps running the old code until every session using it has ended. To switch at once, close all AI sessions, or end the process listening on port 31414, and start a new session.

### Checks for developers

```bash
npm test                    # unit tests of server and module
npm run typecheck
npm run test:mcp:schema     # the built tool list: loads, valid schemas, same as the snapshot
npm run test:live -- --world=<world id>   # every tool against the connected Foundry world
```

`test:live` creates test objects named `zz-mcp-check` in the connected world, runs a small fight in a scene of its own, and removes everything again. Use a test world; `--world` makes it stop in any other. It needs a GM tab with the bridge connected, _Full access_ and scripts allowed for the complete run. `--reload` also reloads the GM tab, `--upload` also uploads an image, which stays on the server.

`npm run test:backend:smoke` checks whichever backend is running on port 31414, which is not necessarily the one you just built.

### Windows and Mac installers

The installers (`FoundryMCPServer-Setup-*.exe`, `FoundryMCPServer-*.dmg`) and the manifest URL `https://github.com/DerJJ/foundry-vtt-mcp/releases/latest/download/module.json` come from this fork's [releases](https://github.com/DerJJ/foundry-vtt-mcp/releases). The installers are built automatically and have not been tried by hand; a release may lack the Mac one. [Video guide for the Windows installer](https://youtu.be/Se04A21wrbE) (original project).

### Getting Started

1. Start Foundry VTT and load your world as GM
2. Open your AI client
3. Talk to it about your currently loaded Foundry world

## Example Usage

Once connected, ask Claude Desktop:

- _"Show me my character Clark's stats"_
- _"Find all CR 12 humanoid creatures for an encounter"_
- _"Create a quest about investigating missing villagers"_
- _"Roll a stealth check for Tulkas"_
- _"What's in the current Foundry scene?"_
- _"Create me a small map of a Riverside Cottage in Foundry"_

## Features

- **17 domain tools** that let Claude read and change a Foundry world, each with several actions (see [docs/TOOLS.md](docs/TOOLS.md))
- **Diagnostics**: errors and warnings in the GM browser by the module they came from, and a measurement of what each module writes, sends and spends time on, to find out what makes a game lag
- **Windows**: open sheets, list dialogs and press their buttons or the buttons of chat cards, as the GM would
- **One `documents` tool for plain changes**: list, read, create, change and delete any Foundry document at any depth: actors and the items, spells and effects on them, scenes and their walls, journals and their pages, playlists, macros, roll tables, folders, and the entries of compendium packs. `schema` shows the fields of a type for the world's game system.
- **Game systems**: Pathfinder 2e and D&D 5e are verified; DSA5, WFRP4e, Cosmere RPG and Mongoose Traveller 2e are included and unverified. No action carries a system in its name: system differences are in `schema`.
- **Character Management**: stats, abilities, inventory, spells and features of any actor
- **Token Manipulation**: move tokens and manage status conditions
- **Combat**: run the combat tracker, roll initiative, apply damage
- **Enhanced Compendium Search**: instant filtering by CR, type, abilities, and more
- **Content Creation**: quest journals and campaign dashboards, and any document through `documents`, also from a JSON file on your PC (`file`), for documents too large to pass in a message such as an exported character
- **Modules and settings**: see which Foundry modules are installed and running and switch them on or off, reload the GM browser to apply it, and read or change Foundry settings (never the bridge's own)
- **Interactive Dice System**: send different dice roll requests to players from Claude
- **Actor Ownership**: manage player permissions for characters and tokens
- **GM-Only**: MCP Bridge only connects to Game Master users
- **Map Generation**: A portable ComfyUI backend that generates battlemaps from prompts
- **Remote Connections**: WebRTC connections initiated through browser (Tested with Google Chrome) to MCP server and ComfyUI
- **Windows and Mac Installers** Automated installation of Foundry MCP Server for Claude Dekstop, Foundry MCP Bridge Foundry VTT Module, and ComfyUI backend with dependencies

## MCP Tools

Seventeen tools, each taking `{ "action": "...", "params": { ... } }`. Ask a tool to `describe` itself to see its actions and, for one action, its parameters. Every action, and where each tool of v0.8.6 went, is in [docs/TOOLS.md](docs/TOOLS.md).

| Tool          | For                                                                                                                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `world`       | world information, `capabilities` (game system, access level, what is switched on), reloading the GM browser                                                                    |
| `documents`   | list, read, create, change and delete any document: actors and their items, scenes and their walls, journals, playlists, macros, folders, pack entries; `schema` for the fields |
| `actors`      | a compact actor view, using items and casting spells, placing on the scene, ownership, party and creature cards                                                                 |
| `compendium`  | search packs, read an entry of any type, find creatures by criteria, make and delete world packs                                                                                |
| `scenes`      | the current scene, switching, ping and pull players, weather and fog                                                                                                            |
| `tokens`      | read and move tokens, status conditions                                                                                                                                         |
| `combat`      | the combat tracker and applying damage                                                                                                                                          |
| `chat`        | speak as an actor or the GM, read the chat log, GM rolls, roll tables, ask players to roll                                                                                      |
| `journals`    | quests, campaign dashboards, searching journals                                                                                                                                 |
| `modules`     | the installed and running Foundry modules, switching them on or off (applied after a reload)                                                                                    |
| `settings`    | read and change Foundry settings (not the bridge's own, the module list, permissions or secrets)                                                                                |
| `time`        | the Simple Calendar Reborn clock                                                                                                                                                |
| `audio`       | playing playlists and sounds                                                                                                                                                    |
| `macros`      | run macros and scripts (off unless "Allow script and macro execution" is on)                                                                                                    |
| `images`      | upload local images; generate maps with ComfyUI (generation off unless switched on)                                                                                             |
| `diagnostics` | errors and warnings of the GM browser by module; measuring its writes, socket messages, hook time per module and redraws                                                        |
| `ui`          | the windows of the GM browser: list, open a sheet, close, press a button in a window or a chat card (click needs Full access)                                                   |

## Settings

<img width="964" height="803" alt="image" src="https://github.com/user-attachments/assets/bfd435d5-2df4-40a6-a79b-87e98121db3f" />

- **Enhanced Creature Index** Configure Enhanced Index button leads to Enhanced Creature Index sub-menu (Details below)
- **Map Generation Service Configuration** Configure Map Generation button leads to Map Generation Service sub-menu (Details below)
- **Enable MCP Bridge** This should be checked by default and the status should show as connected. It can be used to turn off the MCP Bridge connection within the game without the need to disable the add-on itself.
- **Connection Type** Can be set to Auto for automatic detection of connection type. Can also be set to force either WebRTC for Internet connections or Websocket for Local connections.
- **Websocket Server Host** IP Address of Claude Desktop MCP Server location. Only used for local network websocket connections. Remote Servers use WebRT. Defaults to localhost.
- **Access level** What Claude may do in this world. _Read only_: look but never change. _Read & write_ (default): create and change content. _Full access_: also delete.
- **Allow script and macro execution** Off by default; _Full access_ does not turn it on, because scripts run as code in your browser.
- **Enable image generation (ComfyUI)** Off by default. Map generation in the `images` tool refuses while this is off.
- **Max Actors Per Request** This is a failsafe to stop a massive amount of actors being created from one single request. It does not limit the amount of characters being created by multiple requests
- **Show Connection Messages** This can turn off the banner messages for connections for Foundry MCP Bridge
- **Auto-Reconnect on Disconnect** Will automatically attempt to reconnect if the connection is lost
- **Connection Check Frequency** How often it will check connection status

### Enhanced Creature Index Sub-menu

<img width="497" height="604" alt="image" src="https://github.com/user-attachments/assets/bf1a6fdb-9bd5-4256-b922-d28cf65b1e7d" />

- **Rebuild Creature Index** This button will rebuild the creature index if there is an issue or it is out of sync with changes in your compendiums
- **Enable Enhanced Creature Index** This should be left on as Claude builds additional metadata in the world files to give it better searches
- **Auto-Rebuild Index on Pack Changes** Experimental feature that hasn't been fully tested yet

### Map Generation Service Sub-menu

<img width="489" height="779" alt="image" src="https://github.com/user-attachments/assets/a43d3a3d-266f-41c9-b40a-236d14cfcba9" />

- **Service Status** There are three buttons for Check Status, Start Service, and Stop Service. These buttons help monitor and control the connection from the Foundry MCP Bridge to the ComfyUI backend which is started by the Claude Desktop application.
- **Auto-start Map Generation Service** Controls whether ComfyUI service connection is automatically connected at startup of the Foundry world.
- **Generation Quality** Controls the quality of the maps generated by the SDXL checkpoints wiht ComfyUI. Low uses 8 steps of generation, Medium uses 20 steps of generation, and High uses 35 steps. The D&D Battlemaps SDXL Upscale v1.0 Checkpoint used in this image generation recommends using 35 steps but on low end GPUs or GPUs with out CUDA, this generation will take several minutes. These options can give you a trade off to have maps generated faster at the expense of quality.

## Architecture

```
Claude Desktop ↔ MCP Protocol ↔ MCP Server ↔ WebSocket ↔ Foundry Module ↔ Foundry VTT
                                     ↓
                              ComfyUI Service
                              (AI Map Generation)
```

- **Foundry Module**: Provides secure data access within Foundry VTT
- **MCP Server**: External Node.js server handling Claude Desktop communication
- **Map Generation Service**: A headless ComfyUI backend that is spawned by Claude Desktop
- **No API Keys Required**: Uses your existing Claude Desktop subscription

## Security & Permissions

- **GM-Only Access**: All functionality restricted to Game Master users
- **Configurable Permissions**: Control what data Claude can access and modify
- **Session-Based Authentication**: Uses Foundry's built-in authentication system

## System Requirements

- **Foundry VTT**: Version 13 or 14
- **An MCP client**: Claude Code or Claude Desktop (a Claude Pro or Max plan), or another client that starts MCP servers over stdio
- **Node.js**: 18 or newer
- **Map generation only**: a GPU with at least 8 GB of VRAM

## Support & Development

- **Issues**: Report bugs on [GitHub Issues](https://github.com/DerJJ/foundry-vtt-mcp/issues)
- **YouTube Channel**: [Subscribe for updates and tutorials](https://www.youtube.com/channel/UCVrSC-FzuAk5AgvfboJj0WA)
- **Documentation**: Built with TypeScript, comprehensive documentation included
- **License**: MIT License (Additional Third Party licenses are included for bundled components for the installers)
