# Architecture Overview

This project is a fully autonomous Minecraft bot powered by a LangGraph State Graph architecture and Mineflayer. The bot makes choices dynamically via an LLM provider and executes Minecraft-specific tools synchronously without blocking the server or crashing pathfinding handlers.

---

## System Component Diagram

```mermaid
graph TD
    A[Minecraft Server] <-->|Mineflayer API| B[bot.js]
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

## 1. Core Files

* **[bot.js](file:///home/appuzlota/unnamed/src/bot.js)**: Initializes the Mineflayer bot instance, loads plugins (pathfinder, collectblock, pvp), runs the background autonomy loop (every 3 seconds), and registers physical event listeners. Contains the pathfinding watchdog, armor auto-equip, high-saturation food selection, creeper evasion, edge-triggered sprint, proactive event chat, and typing-simulated chat output.
* **[graph.js](file:///home/appuzlota/unnamed/src/graph.js)**: Configures the LangGraph architecture. Defines the system prompts, processes sensory data (including time-of-day, biome, weather, and survival-progress tier), calls LLM cognition with a 20s timeout, evaluates outcomes, chains multiple actions sequentially, and implements a consecutive-failure kill switch.
* **[tools.js](file:///home/appuzlota/unnamed/src/tools.js)**: Defines the schemas and execution logic for 18 bot actions (e.g., resource gathering, hunting, crafting, smelting, building structures, cave tower-ups, and underground mining). Every hangable Mineflayer call is wrapped in a per-action timeout to prevent the bot from freezing.
* **[config.js](file:///home/appuzlota/unnamed/src/config.js)**: Centralized tunable configuration — every magic number (timers, radii, thresholds, per-action timeout durations) lives here and can be overridden via environment variables.
* **[util.js](file:///home/appuzlota/unnamed/src/util.js)**: Shared utilities — `withTimeout`/`withTimeoutKey` (promise race wrappers), `sleep`, `jitter` (humanized random delays), `chunkMessage` (splits long text for multi-line chat).
* **[memory.js](file:///home/appuzlota/unnamed/src/memory.js)**: Persists state to `bots/AIBot/memory.json`. Loads/saves messages, goals, semantic facts, action/failure counters.
* **[memory.json](file:///home/appuzlota/unnamed/bots/AIBot/memory.json)**: Persistent JSON memory file containing chat history, semantic roadmaps, and the status of the last executed actions.
* **[providers/](file:///home/appuzlota/unnamed/src/providers/)**: Pluggable LLM adapters (OpenAI, Anthropic, Gemini, Ollama, Codex) sharing a `handleChat({ systemPrompt, chatMessage })` interface.

---

## 2. State Graph Workflow (LangGraph)

The bot operates on a **Sensor-Cognition-Action loop** using LangGraph annotations:

### State Fields (`BotStateAnnotation`)
| Field | Type | Purpose |
|-------|------|---------|
| `messages` | array | Chat history (appended by reducer) |
| `botContext` | object | Live sensor data injected each cycle |
| `currentGoal` | string | The active player goal or autonomous directive |
| `semantic` | array | Persistent learned facts |
| `lastActionStatus` | string | Outcome of the most recent action cycle |
| `nextIntent` | string | Bot's self-set roadmap for the next step |
| `playerName` | string | Currently interacting player |
| `actionCount` | number | Real actions executed this cycle (cap: 3) |
| `failureCount` | number | Consecutive failures of the same tool (kill switch: 2) |
| `lastFailedTool` | string | Name of the tool that keeps failing |
| `interrupted` | boolean | Graph interrupt flag |

### Nodes

1. **Sensor Node**: Instantly pulls real-time data from the bot instance:
   - Health, food, coordinates
   - **Time of day** (day/night) and **weather** (rain/thunder)
   - **Biome** at current position
   - Inventory items
   - Nearby hostile presence (count + nearest type)
   - **Survival-progress tier** (`BRAND_NEW` → `HAS_STONE_TOOLS` → `CAN_SMELT` → `HAS_IRON` → `IRON_AGE` → `DIAMOND_AGE`)

2. **Cognition Node**: Feeds sensory context + persistent memory into the LLM. The prompt is **tier-aware** — it tells the LLM the exact next step to take based on current progress. Includes ore-mining strategy hints at relevant tiers. The LLM call is **raced against a 20s timeout**; on timeout a safe fallback message is returned so the graph doesn't stall.

3. **Action Node**: Executes tool calls sequentially.
   - Non-action metadata calls (`set_next_intent` and `remember_fact`) are completed inline.
   - Real actions run physically in the world.
   - **Consecutive-failure kill switch**: if the same tool fails 2+ times in a row, subsequent calls to that tool are **skipped** (not retried) for the rest of the cycle, and the loop terminates early.

4. **Conditional Loopback**: Loops back from `action` to `sensor` up to **3 times per cycle** if real actions are successfully taken, allowing chained steps (e.g., *chop wood* → *craft planks* → *craft table*) in a single autonomy turn.

5. **Cycle Budget**: The entire `graph.invoke()` is raced against a **45s wall-clock cap**. If exceeded, pathfinding is force-stopped and the cycle ends gracefully.

---

## 3. Tool System (tools.js — 18 tools)

### Tool List

| Tool | Description | Metadata-Only? |
|------|-------------|----------------|
| `follow_player` | Pathfind to and track a player | No |
| `gather_resources` | Harvest exposed blocks via collectBlock; strip-mine fallback for ores | No |
| `defend_player` | PVP against hostiles near a player | No |
| `deposit_into_nearest_chest` | Open and store items in a nearby chest | No |
| `trade_with_villager` | Interact with villager merchant GUI | No |
| `give_item_to_player` | Toss items to a player | No |
| `explore_world` | Move to a random point 15-25 blocks away (8s timeout) | No |
| `gather_and_craft_tools` | Full pipeline: logs → planks → sticks → table → wooden pickaxe → stone pickaxe | No |
| `hunt_for_food` | Chase and kill edible animals, collect drops | No |
| `remember_fact` | Save a fact to semantic memory | **Yes** |
| `set_next_intent` | Update the bot's self-planned roadmap | **Yes** |
| `attack_target` | Fight a named player or mob | No |
| `stop_actions` | Cancel all pathfinding and PVP | No |
| `smelt_items` | Place/use furnace to smelt inputs (auto-places furnace from inventory if needed) | No |
| `craft_item` | Craft a recipe (auto-places crafting table from inventory if needed) | No |
| `tower_up` | Scaffold upward to escape caves/ravines | No |
| `build_structure` | Build a 5×5 starter house from most-abundant inventory block | No |
| `mine_down` | **(NEW)** Dig a vertical shaft to reach underground ores. Stops on bedrock/cavern air. Reports adjacent ores spotted. | No |

### Per-Action Timeout Safety Net

Every hangable Mineflayer call is wrapped in a timeout so no single action can freeze the bot:

| Call | Timeout | Key |
|------|---------|-----|
| `collectBlock.collect()` | 15s | `collectBlock` |
| `pathfinder.goto()` | 12s | `pathfinder` |
| `bot.craft()` | 10s | `craft` |
| `bot.dig()` | 6s | `dig` |
| `bot.placeBlock()` | 3s | `placeBlock` |
| Smelt wait-loop | 25s hard cap | `smelt` |
| Hunt chase loop | 20s hard cap | `hunt` |
| Explore path | 8s | `explore` |
| LLM `handleChat()` | 20s | `llm` |
| Graph cycle | 45s | `cycleBudget` |

On timeout, pathfinding is force-stopped and a clean error propagates to the action node's failure handling.

### Ore Mining Strategy

Ores (coal, iron, diamond, etc.) are underground. The `gather_resources` tool handles this in three stages:

1. **Exposed block search**: Uses `findExposedBlocks()` to filter results to only blocks with at least one adjacent air face — these are reachable by collectBlock.
2. **Strip-mine fallback**: If no exposed ore is found, digs forward through stone blocks, checking after each for newly-exposed ore veins.
3. **Pickaxe check**: If the bot has no pickaxe, it fails fast with a clear message directing the LLM to `gather_and_craft_tools` first.

The **`mine_down`** tool gives the LLM direct control: dig a shaft to Y~15 for iron/coal or Y<16 for diamonds, then use `gather_resources` on the now-exposed ore.

### Smart Tool Selection

`equipBestToolForBlock()` picks the **highest material tier** tool available (netherite > diamond > iron > stone > wooden > golden) that has usable durability remaining (>4 uses), instead of just grabbing the first match.

---

## 4. Real-Time Physical Behaviors (bot.js Event Loop)

Low-level behaviors run outside the LLM cognition loop during the `physicsTick` event:

* **Edge-Triggered Sprinting**: Sprint state is only toggled on transition (not every tick), preventing stutter and fighting with the pathfinder.
* **Liquid Swimming**: If the bot's head is submerged in water or lava, it jumps continuously to swim up.
* **Shield Defense**: Auto-equips shield to slot 45 (off-hand). Blocks when hostiles are within 5 blocks.
* **Creeper Evasion**: **(NEW)** Creepers within 6 blocks trigger backward flee instead of a charge. Charging a creeper is fatal.
* **Low-Health Fleeing**: If health drops below 8 half-hearts, cancels pathfinding and sprints away from the nearest hostile.
* **Armor Auto-Equip**: **(NEW)** Scans inventory for the best-tier helmet, chestplate, leggings, and boots; auto-equips them.
* **High-Saturation Food**: **(NEW)** When auto-eating, picks the food with the highest saturation value (cooked beef > bread > apple) instead of just `foodItems[0]`.
* **Best Weapon Selection**: Picks highest-tier sword/axe (diamond > iron > stone > wooden).

### Pathfinding Watchdog

If a pathfinder movement has been active for >12s without completing, it is **force-stopped** via a `physicsTick` watchdog. This is the primary defense against the bot getting permanently stuck.

### Proactive Event Chat

The bot comments on events with a cooldown (20s minimum between messages):

* **Player joined**: Greets by name.
* **Took damage**: Randomized reaction ("Ouch!", "That hurt!", etc.).

### Typing Simulation

Player-facing replies are delayed proportional to message length (~55ms/word, capped at 3.5s) before being sent in chat. Long messages are chunked into multiple lines for readability.

---

## 5. Configuration (config.js)

All tunables are centralized in `src/config.js` and can be overridden via environment variables:

| Variable | Default | Description |
|----------|---------|-------------|
| `MC_HOST` | `localhost` | Minecraft server host |
| `MC_PORT` | `25565` | Minecraft server port |
| `MC_USERNAME` | `AIBot` | Bot username |
| `AI_PROVIDER` | `openai` | LLM provider (openai/anthropic/gemini/ollama/codex) |
| `MODEL` | *(per provider)* | Model name override |

Timeouts and thresholds (see `src/config.js` for the full list):
- `autonomyInterval`: 3000ms
- `heartbeatInterval`: 5000ms
- `cycleBudget`: 45000ms (graph hard cap)
- `stuckMoveTimeout`: 12000ms (pathfinder watchdog)
- `timeouts.llm`: 20000ms
- `timeouts.collectBlock`: 15000ms
- `timeouts.pathfinder`: 12000ms
- `timeouts.craft`: 10000ms
- `maxConsecutiveFailures`: 2 (kill switch threshold)
- `eatBelow`: 15 (hunger threshold)
- `fleeBelowHealth`: 8 (half-hearts)
- `creeperEvadeRadius`: 6 (blocks)
