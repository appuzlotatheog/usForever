# AI Mineplayer Bot 🤖🎮

A fully autonomous, survival-capable Minecraft bot powered by a **LangGraph State Graph (LangChain)** cognition architecture and **Mineplayer**. The bot makes high-level choices dynamically using a pluggable LLM backend (OpenAI, Anthropic, Gemini, Ollama, Codex) and executes physical actions in the world through a robust, timeout-safe toolset.

---

## 🗺️ System Component Architecture

```mermaid
graph TD
    A[Minecraft Server] <-->|Mineplayer API| B[bot.js]
    B -->|autonomyTick / 3s| C[compiledGraph]
    C -->|sensorNode| D[Gathers Health, Inventory, Position, Time, Biome, Tier]
    D -->|cognitionNode| E[LLM Provider + 20s timeout]
    E -->|actionNode| F[executeTool + per-action timeouts]
    F -->|Pathfinder/Inventory/PVP| A
    F -->|Action Loopback < 3| D
    F -->|Failure Kill Switch >= 2| END
    C -->|Cycle Budget 45s hard cap| END
```

---

## ✨ Key Features

### 🧠 1. LangGraph Cognition System
*   **Sensor-Cognition-Action Loop**: Cycles every 3 seconds to feed live game data into the LLM and receive action plans.
*   **Survival-Progress Tier System**: Analyzes inventory to determine the bot's current stage (`BRAND_NEW` → `HAS_STONE_TOOLS` → `CAN_SMELT` → `HAS_IRON` → `IRON_AGE` → `DIAMOND_AGE`) and adjusts prompts dynamically so the LLM doesn't repeat completed steps.
*   **Multi-Step Chaining**: Loops back from actions to cognition up to 3 times per cycle, allowing chained plans (e.g. *chop wood* → *craft planks* → *craft table*) in a single heartbeat.
*   **Pluggable LLM Providers**: Built-in support for **OpenAI** (GPT-4o), **Anthropic** (Claude 3.5 Sonnet), **Google Gemini**, local **Ollama** (Llama 3), and custom **Codex** models.

### 🛡️ 2. Physics-Tick Survival Instincts
*   **Tactical Shield Blocking**: Automatically equips shields to the off-hand and blocks incoming melee and ranged attacks from hostiles within 5 blocks.
*   **Creeper Evasion**: Detects creepers within 6 blocks and runs backward immediately rather than attacking.
*   **Low-Health Fleeing**: If health drops below 8 half-hearts, cancels active goals and sprints away from hostiles to a safe location.
*   **Armor Auto-Equip**: Constantly evaluates inventory armor pieces and auto-equips the highest-protection set.
*   **High-Saturation Feeding**: Automatically eats food when hungry, prioritizing high-saturation food items (cooked beef/porkchops) over low-value items.
*   **Dynamic Threat Scan**: Expands scan range to 20 blocks when unarmed or low on health to flee ranged snipers (skeletons) before they can hit.

### 🛠️ 3. Robust Action Toolset (18 Tools)
*   **`gather_and_craft_tools`**: A complete tool chain pipeline that gathers logs, drafts planks/sticks, crafts tables, and upgrades pickaxes.
*   **`gather_resources`**: Collects exposed ores using `findExposedBlocks()` to avoid pathfinding errors, with a built-in *strip-mine fallback* to dig through stone layers to find buried ores.
*   **`mine_down`**: Digs a vertical shaft straight down (stopping at bedrock or cavern air to prevent falls) to find deep coal, iron, or diamonds.
*   **`build_structure`**: Clears vegetation and builds a 5x5 survival shelter out of the most abundant block in the bot's inventory.
*   **Dynamic Biomes**: Automatically resolves logs/stems and planks dynamically across all vanilla biomes (including savanna, jungle, and Nether).
*   **Straight-Line Exploration**: Supports `explore_world` with specific cardinal directions (North, South, East, West) and distances up to 50 blocks.

### ⏱️ 4. Multi-Layer Anti-Stuck Safety Nets
*   **Per-Action Timeouts**: Renders all hangable Mineplayer actions timeout-safe (e.g., `collectBlock` capped at 15s, `pathfinder` at 12s, `craft` at 10s).
*   **Non-Blocking `cancelTask`**: Wraps the collectBlock cancel routine in a 1-second timeout to prevent the bot from locking up when collections fail.
*   **Stuck Watchdog**: Force-stops the pathfinder if the bot has been walking but remains in a 1-block area for more than 5 seconds.
*   **LLM Timeout (20s)**: Renders the graph immune to hung API providers by returning a fallback cognition step.
*   **Cycle Budget (45s)**: Places a hard wall-clock cap on the overall graph execution before force-clearing controls.
*   **Consecutive-Failure Kill Switch**: Skips tools that fail 2+ times consecutively to prevent burning tokens on unreachable targets.

### 💬 5. Humanized Chat Interaction
*   **Typing Simulation**: Delays chat responses based on word count (~55ms/word, max 3.5s) to look like a real player typing.
*   **Multi-Line Splitting**: Automatically splits long bot messages into separate readable lines.
*   **Proactive Chat Events**: Greets joining players by name and reacts to taking significant damage (with a 20s cooldown to prevent spam).
*   **Chat Queue Isolation**: Ignores chat inputs when the bot is busy running an action or running from mobs, preventing concurrency conflicts.

---

## 📂 Project Structure

```
├── bots/
│   └── AIBot/
│       └── memory.json       # Persistent bot memory (chat history, facts, goals)
├── docs/
│   ├── ARCHITECTURE.md       # Technical design and LangGraph node details
│   └── DEVELOPMENT.md        # Debugging log and optimization milestones
├── src/
│   ├── providers/            # Pluggable LLM provider drivers
│   ├── bot.js                # Core Mineplayer startup, watchdogs, and events
│   ├── config.js             # Centralized settings and timers
│   ├── graph.js              # LangGraph compilation and cognition prompts
│   ├── memory.js             # Memory read/write wrapper
│   ├── tools.js              # 18 custom Mineplayer tools
│   └── util.js               # Promise races and helper functions
├── .env.example              # Template for API keys and configuration
├── package.json              # Project scripts and dependencies
└── README.md                 # Project introduction (this file)
```

---

## 🚀 Setup & Execution

### Prerequisites
*   **Node.js**: v18.x or higher
*   **Minecraft Server**: Vanilla, Spigot, Paper, or Lan game (v1.16.5+ recommended)

### 1. Installation
Clone the repository and install npm packages:
```bash
git clone <your-repository-url>
cd ai-Mineplayer-bot
npm install
```

### 2. Configuration
Copy `.env.example` to `.env` and configure your API keys and server connection settings:
```bash
cp .env.example .env
```

Edit the `.env` file:
```env
AI_PROVIDER=openai
OPENAI_API_KEY=your-api-key-here

# Server connection
MC_HOST=localhost
MC_PORT=25565
MC_USERNAME=AIBot
```

### 3. Running the Bot
Make sure your Minecraft server is running, then start the bot:
```bash
npm start
```

---

## ⚙️ Configuration Reference

All settings are centralized in `src/config.js` and can be customized via environment variables:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `AI_PROVIDER` | `openai` | Pluggable LLM provider (`openai`, `anthropic`, `gemini`, `ollama`, `codex`) |
| `MODEL` | *(varies)* | Model override (e.g., `gpt-4o`, `claude-3-5-sonnet-20240620`) |
| `MC_HOST` | `localhost` | Minecraft server host address |
| `MC_PORT` | `25565` | Minecraft server port |
| `MC_USERNAME` | `AIBot` | The in-game username of the bot |
| `fleeBelowHealth` | `8` | Health threshold (in half-hearts) to trigger fleeing behavior |
| `creeperEvadeRadius` | `6` | Distance at which the bot will back away from creepers |
| `eatBelow` | `15` | Hunger level below which the bot eats food |
| `autonomyInterval` | `3000` | Delay between consecutive autonomy ticks (in ms) |
