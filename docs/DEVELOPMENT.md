# Development Log & Optimization History

This document details the major milestones, debugging efforts, and structural improvements implemented to make the bot faster, more survivable, and capable of autonomous building.

---

## 1. Concurrency & Performance Upgrades

### Fix: Asynchronous `collectBlock` Callback Overlaps
* **Problem**: The bot was running action cycles overlapping with each other. It would start mining cobblestone, but immediately report "success" and move on to wood cutting, causing pathfinder crashes.
* **Analysis**: `collectBlock.collect` is internally asynchronous. If called without awaiting its native promise, it returns immediately. A previous attempt to wrap it in custom callback-based `new Promise()` templates crashed with a `TypeError: Cannot read properties of undefined (reading 'chestLocations')` because it broke the internal `this` context binding of the `mineflayer-collectblock` module.
* **Solution**: Reverted to direct `await bot.collectBlock.collect(targets)` which handles the native promise clean-up cleanly and blocks execution until all target blocks are physically harvested.

### Speedup: Action Chaining (Up to 3 Actions/Turn)
* **Problem**: The bot felt sluggish, taking one step, pausing for 5+ seconds, then taking another.
* **Solution**: Modified `graph.js` to loop back from the `action` node to `sensor → cognition` up to 3 times per cycle. The bot can now perform multiple actions sequentially (e.g., harvest logs, craft planks, and place a crafting table) in a single autonomy heartbeat.
* **Optimization**: Separated metadata-only actions (like `set_next_intent` and `remember_fact`) from the real action count so that planning steps do not waste action cycles.

### Speedup: Context Trimming
* **Solution**: Capped active message memory inside `bot.js` to the last 12 messages. This prevents LLM context bloat, reduces token latencies, and stops the bot from becoming slow and unresponsive over long runs.

### 🔥 Per-Action Timeout Safety Net (Anti-Stuck Fix)
* **Problem**: The bot was stuck ~90% of the time. Root cause: several `await`ed Mineflayer calls (`collectBlock.collect`, `pathfinder.goto`, `bot.craft`, `bot.dig`) had **no timeout**. When one hung on unreachable terrain or buried blocks, the entire `graph.invoke()` never returned, so `isAgentRunning` stayed `true` forever and the autonomy loop never fired again.
* **Solution**: Added `src/util.js` with `withTimeout()` / `withTimeoutKey()` — promise race wrappers that reject cleanly after a configurable duration. Every hangable call in `tools.js` is now wrapped:
  - `collectBlock.collect()` → 15s
  - `pathfinder.goto()` → 12s (via `safeGoto()` helper that also force-stops pathfinding on timeout)
  - `bot.craft()` → 10s
  - `bot.dig()` → 6s
  - `bot.placeBlock()` → 3s
  - Smelt wait-loop → 25s hard cap
  - Hunt chase loop → 20s hard cap
* On timeout, pathfinding is force-stopped and a clean error propagates to the action node's failure handling instead of hanging forever.

### 🔥 Cycle Budget (45s Hard Cap)
* **Problem**: Even with per-action timeouts, a chain of 3 slow actions could stall the bot for 30-40s.
* **Solution**: Every `graph.invoke()` call in `bot.js` is raced against a 45s wall-clock timer. On budget exceeded, pathfinding is force-stopped, `isAgentRunning` is reset, and the cycle ends gracefully so the next autonomy tick can fire.

### 🔥 LLM Timeout (20s)
* **Problem**: A hung or slow LLM API call would block the entire cognition node indefinitely.
* **Solution**: The `provider.handleChat()` call in `graph.js` is wrapped in a 20s timeout. On timeout, a safe fallback assistant message is returned so the graph completes without an error (the bot simply retries next tick).

### 🔥 Consecutive-Failure Kill Switch
* **Problem**: When a tool kept failing (e.g., `gather_resources iron_ore` when no iron was exposed), the bot would burn all 3 action slots on the same failing call, wasting LLM tokens and time.
* **Solution**: Added `failureCount` and `lastFailedTool` to the graph state. After 2 consecutive failures of the same tool name, the action node **skips** further calls to that tool for the rest of the cycle, and `shouldLoopAfterAction` terminates the loop early.

### 🔥 Pathfinding Watchdog (bot.js physicsTick)
* **Problem**: `pathfinder.goto()` could complete its promise but leave the bot in a "moving" state internally, preventing the autonomy loop from starting a new cycle.
* **Solution**: A `physicsTick` watchdog tracks when pathfinding started (via `goal_updated` events). If `bot.pathfinder.isMoving` has been true for >12s, it force-stops the pathfinder. This is the primary defense against permanent stuck-ness.

---

## 2. Survival & Navigation Enhancements

### Swimming and Water Trailing
* **Upgrades**: Hooked into `physicsTick` in `bot.js` to check if the bot is submerged in a liquid (water/lava). If so, it holds `jump` to swim up. Pathfinder was configured with `canWalkOnWater = true` to allow bridging or swimming routes instead of timing out at shorelines.

### Speed Boost (Sprinting)
* **Upgrades**: Automatically detects when the pathfinder is moving the bot forward and enables sprinting (`bot.setControlState('sprint', true)`), significantly increasing resource gathering speeds.
* **Fix**: Changed from per-tick toggle to **edge-triggered** logic — sprint state is only changed on real transitions, preventing stutter and control-state fighting with the pathfinder.

### Tactical Auto-Shielding
* **Upgrades**: Automatically scans the inventory for a shield and equips it in slot 45 (off-hand). If hostile monsters approach within 5 blocks, the bot raises the shield to block arrows and melee attacks.

### 🔥 Creeper Evasion (NEW)
* **Problem**: The bot would charge directly at creepers, causing it to take massive explosion damage or die.
* **Solution**: Creepers within 6 blocks now trigger a backward flee (short-range: 5 blocks) instead of a charge. The bot keeps its distance and lets the creeper's fuse expire.

### Fleeing Instinct
* **Upgrades**: If the bot's health drops below 8/20 half-hearts, it immediately stops whatever it is doing, cancels pathfinding, and sprints away in the opposite direction of the threat to preserve its inventory.

### 🔥 Armor Auto-Equip (NEW)
* **Upgrades**: Every heartbeat cycle scans inventory for helmet, chestplate, leggings, and boots. The highest-tier piece available is auto-equipped. This is a significant survivability improvement.

### 🔥 High-Saturation Food Selection (NEW)
* **Problem**: Auto-eat picked `foodItems[0]` — often a low-value apple when better food was available.
* **Solution**: Food items are now sorted by Minecraft saturation value (cooked_beef > cooked_porkchop > bread > apple > melon_slice) and the best is selected.

### 🔥 Best Weapon Selection (NEW)
* **Upgrades**: When engaging hostiles, the bot now picks the highest-tier sword/axe available (diamond > iron > stone > wooden) instead of the first match.

---

## 3. Tool Reliability Upgrades

### Plains Dig-Down Fallback
* **Problem**: In plains biomes, stone blocks are hidden underground. Pathfinder would time out trying to calculate a route to deep underground caverns.
* **Solution**: Added a digging fallback to `gather_resources`. If cobblestone/stone is requested and none is exposed nearby, the bot digs a 4-block deep shaft directly in front of itself to expose the stone layer.

### 🔥 Exposed-Block Filtering (NEW — Anti-Stuck)
* **Problem**: `bot.findBlocks({ maxDistance: 64 })` returns blocks anywhere in range, including those buried inside solid stone with no air adjacent. `collectBlock` cannot path to buried blocks, so it always timed out.
* **Solution**: New `findExposedBlocks()` helper filters results to only blocks with at least one adjacent air/cave_air face. These are the blocks `collectBlock` can actually reach and harvest.

### 🔥 Strip-Mine Fallback for Ores (NEW)
* **Problem**: Iron, coal, and other ores are underground. On the surface, `findBlocks` finds them but `collectBlock` can't reach them.
* **Solution**: New `stripMineForOre()` function digs forward through stone blocks (up to 6 blocks), checking after each for newly-exposed ore veins. Used as a fallback when no exposed ore is found via `findExposedBlocks`.

### 🔥 `mine_down` Tool (NEW)
* **Problem**: The LLM had no way to intentionally go underground to find ores. It would keep calling `gather_resources coal_ore` on the surface and failing.
* **Solution**: New tool that digs a vertical shaft straight down (configurable depth 1-12). Stops on bedrock or cavern air to prevent falls. Scans each level for adjacent ores and reports them. Requires a pickaxe (errors fast if missing).

### Dynamic Block Placement & House Building (`build_structure`)
* **Problem**: The original building tool was limited to wood planks and frequently errored when block placement references failed.
* **Solution**: Upgraded `build_structure` to:
  - Dynamically find the most abundant buildable block in the bot's inventory (dirt, cobblestone, stone, planks, logs).
  - Walk directly to placement points if they are too far away (preventing placement errors).
  - Clear grass, flowers, and leaves in the way before placing.
  - Automatically place blocks vertically (using a y-axis face vector) to construct roofs.

### Short-Range Pathfinding for Exploration (`explore_world`)
* **Problem**: `explore_world` previously sent the bot up to 40 blocks away, which frequently caused pathfinding timeouts in complex terrain.
* **Solution**: Reduced exploration radius to 15-25 blocks and added an 8-second hard timeout. If pathfinding hangs, it cancels cleanly and saves the current progress.

### 🔥 Smart Tool Selection (NEW)
* **Problem**: `equipBestToolForBlock` grabbed the first matching tool, not the best one.
* **Solution**: Now sorts candidates by material tier (netherite > diamond > iron > stone > golden > wooden) and picks the highest-tier tool with usable durability (>4 remaining uses).

### 🔥 Partial-Gather Success (NEW)
* **Problem**: If the bot gathered some ore but less than requested, it reported 0 gained and hard-failed.
* **Solution**: `gather_resources` now compares inventory before/after. A partial gather is reported as a success with a note ("Gathered 2 iron_ore, wanted 4, ran out of nearby blocks").

---

## 4. Cognition & Prompt Improvements

### 🔥 Survival-Progress Tier System (NEW)
* **Problem**: The autonomous prompt gave the LLM a 6-step roadmap but no awareness of where it currently was. It would re-do early steps it had already completed.
* **Solution**: The sensor node derives a `tier` from inventory contents: `BRAND_NEW → HAS_STONE_TOOLS → CAN_SMELT → HAS_IRON → IRON_AGE → DIAMOND_AGE`. The prompt injects the **exact next step** for the current tier, steering the LLM toward the correct objective without re-doing completed work.

### 🔥 Day/Night + Biome + Weather Awareness (NEW)
* **Problem**: The bot wandered at night into creepers and had no concept of shelter.
* **Solution**: Sensor node now reports time of day, isNight, isRaining, isThundering, and current biome. The prompt injects situational directives: night → shelter or mine underground; dangerous biomes → leave; storms → avoid open areas.

### 🔥 Ore-Mining Strategy Hints (NEW)
* **Problem**: The LLM didn't understand why `gather_resources iron_ore` failed and would keep retrying on the surface.
* **Solution**: At relevant tiers (`CAN_SMELT` and above), the prompt includes explicit instructions: "Ores are underground. If gather_resources fails, call mine_down to dig a shaft, then retry. Diamond needs Y<16."

### 🔥 Action Mandate Reinforcement
* **Problem**: The bot sometimes output conversational messages or plan-only tools by themselves instead of taking real actions.
* **Solution**: The autonomous system prompt explicitly lists all 18 real-action tools, mandates "MUST call a REAL ACTION tool every turn", and instructs "NEVER call only set_next_intent by itself."

---

## 5. Humanization & Chat Improvements

### 🔥 Proactive Event Chat (NEW)
* **Upgrades**: The bot now comments on game events:
  - `playerJoined`: Greets by name.
  - `healthChange`: Reacts to taking 3+ damage ("Ouch!", "That hurt!").
* **Cooldown**: Minimum 20 seconds between proactive messages to prevent spam.

### 🔥 Typing Simulation (NEW)
* **Upgrades**: Player-facing replies are delayed proportional to message length (~55ms/word, capped at 3.5s) before being sent. Long messages are split into multiple chat lines (100 chars each) with 450ms pauses between lines. This makes the bot feel like a real player typing.

### 🔥 Centralized Configuration (NEW)
* **Upgrades**: All magic numbers (timers, radii, thresholds, timeout durations) moved from scattered constants across files to `src/config.js`. Values are env-overridable so tuning doesn't require code edits.

---

## 6. Bug Fixes

### 🔥 Fix: Missing `goals` Import in bot.js
* **Problem**: The low-health flee branch used `new goals.GoalNear(...)` but `goals` was never imported from `mineflayer-pathfinder`. Only `pathfinder` and `Movements` were destructured. This caused a `ReferenceError` at runtime whenever the bot tried to flee.
* **Solution**: Added `goals` to the destructuring: `const { pathfinder, Movements, goals } = pathfinderPkg;`

### 🔥 Fix: Latent Typos in gather_and_craft_tools
* **Problem**: Several typos had crept into the code that would cause runtime errors: `registry.blocksName` (missing 's'), `bot.bot.blockAt` (double 'bot'), `i.name === '/chat'` (wrong string), `editableAnimals` (typo in hunt_for_food), `repo` (should be `recipe`), `i's.name` (apostrophe), `maxDuration` (should be `maxDistance`).
* **Solution**: All typos corrected during the tools.js rewrite for timeout wrapping.

---

## 7. Dynamic Biome & Straight-Line Exploration Improvements (NEW)

### Dynamic Log/Stem Biome Compatibility
* **Problem**: Wood harvesting in `gather_and_craft_tools` only searched for hardcoded logs (`oak_log`, `birch_log`, `spruce_log`, `dark_oak_log`). If the bot spawned in a savanna, jungle, mangrove forest, cherry grove, or nether biome, it would throw `"No logs found nearby"` and get stuck, even if standing directly next to acacia trees, jungle logs, or stems.
* **Solution**:
  - Rewrote the wood block lookup to query the active game registry dynamically for any blocks ending with `_log` or `_stem`.
  - Updated the inventory check to search for both `_log` and `_stem` items.
  - Planks recipes dynamically replace `_log` or `_stem` with `_planks` to align with vanilla Minecraft crafting rules across all wood types.

### Parameterized Straight-Line Exploration
* **Problem**: When spawned in a barren area (like a flat plains or desert), `explore_world` was doing a simple random walk with a short radius (15-25 blocks) and a random angle. This resulted in the bot pacing back and forth in circles around spawn, never traveling far enough to find trees.
* **Solution**:
  - Expanded `explore_world` with optional `direction` (`north`, `south`, `east`, `west`, `random`) and `distance` (10 to 50 blocks) parameters. This allows the LLM to choose to travel in a straight line or cross barren deserts/plains.
  - Dynamically scaled pathfinding timeouts based on target travel distance (`Math.max(8000, dist * 350)`) to prevent false-positive watchdog aborts during long travels.

