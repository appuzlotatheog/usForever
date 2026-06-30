import { StateGraph, Annotation, END, START } from "@langchain/langgraph";
import { executeTool } from './tools.js';
import { loadMemory, saveMemory } from './memory.js';
import { isHostileMob } from './bot.js';
import { withTimeout } from './util.js';
import { CONFIG } from './config.js';

// Biome names that mean real danger — the bot should avoid lingering here.
const DANGEROUS_BIOMES = ['nether_wastes', 'soul_sand_valley', 'crimson_forest', 'basalt_deltas', 'the_end', 'the_void', 'deep_dark'];

// Define the state annotation schema for LangGraph
export const BotStateAnnotation = Annotation.Root({
  messages: Annotation({
    reducer: (x, y) => x.concat(y),
    default: () => []
  }),
  botContext: Annotation({
    reducer: (x, y) => ({ ...x, ...y }),
    default: () => ({})
  }),
  currentGoal: Annotation({
    reducer: (x, y) => y ?? x,
    default: () => ""
  }),
  interrupted: Annotation({
    reducer: (x, y) => y ?? x,
    default: () => false
  }),
  semantic: Annotation({
    reducer: (x, y) => y ?? x,
    default: () => []
  }),
  lastActionStatus: Annotation({
    reducer: (x, y) => y ?? x,
    default: () => ""
  }),
  nextIntent: Annotation({
    reducer: (x, y) => y ?? x,
    default: () => ""
  }),
  playerName: Annotation({
    reducer: (x, y) => y ?? x,
    default: () => ""
  }),
  actionCount: Annotation({
    reducer: (x, y) => y ?? x,
    default: () => 0
  }),
  failureCount: Annotation({
    reducer: (x, y) => y ?? x,
    default: () => 0
  }),
  lastFailedTool: Annotation({
    reducer: (x, y) => y ?? x,
    default: () => ""
  })
});

/**
 * Sensor Node: Gathers real-time game context from the Mineflayer bot instance.
 */
async function sensorNode(state, config) {
  const bot = config?.configurable?.bot;
  if (!bot) return {};

  const health = bot.health;
  const food = bot.food;
  const position = bot.entity.position;

  // Time of day (0-24000). Night window roughly 13000-23000.
  const timeOfDay = bot.time?.timeOfDay ?? 0;
  const isNight = timeOfDay >= 13000 && timeOfDay < 23000;
  const isRaining = !!(bot.isRaining);
  const isThundering = !!(bot.isThundering);

  // Biome at the bot's current position (may be undefined in older versions)
  let biome = 'unknown';
  try {
    const biomeBlock = bot.blockAt(position);
    if (biomeBlock && bot.registry) {
      const biomeId = biomeBlock.biome;
      // registry.biomes may be an array or keyed by id
      const entry = bot.registry.biomesById
        ? bot.registry.biomesById[biomeId]
        : (bot.registry.biomes ? bot.registry.biomes[biomeId] : null);
      if (entry && entry.name) biome = entry.name;
    }
  } catch (e) { /* ignore */ }

  // Find nearby hostile mobs using the shared isHostileMob checker
  const hostiles = Object.values(bot.entities).filter(entity => {
    if (!isHostileMob(entity.name)) return false;
    const dist = bot.entity.position.distanceTo(entity.position);
    return dist < CONFIG.hostileScanRadius;
  });

  // Fetch current inventory state
  const inventory = bot.inventory.items().map(item => ({
    name: item.name,
    count: item.count
  }));

  // Inventory fullness for smart management
  const usedSlots = bot.inventory.items().length;
  const totalSlots = 36;
  const inventoryFull = usedSlots >= CONFIG.inventoryFullThreshold;

  // Derive a coarse survival-progress tier so the prompt can steer the LLM
  // instead of leaving "survive" completely open-ended.
  const has = (suffix) => bot.inventory.items().some(i => i.name.endsWith(suffix));
  const hasN = (name) => bot.inventory.items().some(i => i.name === name);
  let tier = 'BRAND_NEW';
  if (has('_pickaxe')) tier = 'HAS_STONE_TOOLS';
  if (hasN('furnace') || bot.findBlock({ matching: bot.registry.blocksByName['furnace']?.id, maxDistance: 16 })) tier = 'CAN_SMELT';
  if (hasN('iron_ingot')) tier = 'HAS_IRON';
  if (has('iron_pickaxe') || has('iron_sword') || has('iron_axe')) tier = 'IRON_AGE';
  if (has('diamond_pickaxe') || hasN('diamond')) tier = 'DIAMOND_AGE';

  return {
    botContext: {
      health,
      food,
      position: { x: Math.round(position.x), y: Math.round(position.y), z: Math.round(position.z) },
      inventory,
      usedSlots,
      totalSlots,
      inventoryFull,
      mobsNearby: hostiles.length > 0,
      hostileCount: hostiles.length,
      nearestHostile: hostiles[0]?.name || '',
      timeOfDay: Math.round(timeOfDay),
      isNight,
      isRaining,
      isThundering,
      biome,
      tier
    }
  };
}

/**
 * Cognition Node: Decides actions or generates chat responses using the active LLM provider.
 */
async function cognitionNode(state, config) {
  const provider = config?.configurable?.provider;
  const bot = config?.configurable?.bot;
  if (!provider || !bot) {
    throw new Error('Config missing provider or bot instance');
  }

  const context = state.botContext || {};
  const inventoryStr = context.inventory && context.inventory.length > 0
    ? context.inventory.map(i => `${i.count}x ${i.name}`).join(', ')
    : 'empty';

  const activePlayer = config?.configurable?.playerName || 'appuz_lota';
  const isAutonomous = activePlayer === 'AIBot';

  // Grab active goal or last user message
  const userMessage = state.messages.slice().reverse().find(m => m.role === 'user');
  const baseGoal = userMessage ? userMessage.content : state.currentGoal;

  // Update persistent memory with current active player and goal
  const memoryToUpdate = loadMemory();
  memoryToUpdate.playerName = activePlayer;
  memoryToUpdate.currentGoal = baseGoal || "";
  saveMemory(memoryToUpdate);

  const factsStr = memoryToUpdate.semantic && memoryToUpdate.semantic.length > 0
    ? memoryToUpdate.semantic.map(f => `- ${f}`).join('\n')
    : 'None';

  // Compressed situational context line for the prompt
  const timeStr = context.isNight ? `Night (t=${context.timeOfDay})` : `Day (t=${context.timeOfDay})`;
  const weatherStr = context.isThundering ? ', thunderstorm' : (context.isRaining ? ', raining' : '');
  const threatStr = context.mobsNearby
    ? `YES — ${context.hostileCount} hostile(s) nearest: ${context.nearestHostile} (defend/evade!)`
    : 'No';
  const inventoryCapStr = `${context.usedSlots || 0}/${context.totalSlots || 36} slots used${context.inventoryFull ? ' ⚠️ FULL' : ''}`;

  const persistentStateHeader = `
Persistent Gained Knowledge & Plans:
- Active Player: ${memoryToUpdate.playerName}
- Active Goal/Mission: ${memoryToUpdate.currentGoal || 'None'}
- What you did just before this step: ${memoryToUpdate.lastActionStatus || 'None'}
- What you intend to do next (your roadmap): ${memoryToUpdate.nextIntent || 'None'}
- Learned Facts:
${factsStr}`;

  // Tier-aware guidance: steer the LLM toward the next concrete objective
  // instead of leaving "survive" open-ended.
  const tierGoal = ({
    BRAND_NEW: 'Chop wood (gather_and_craft_tools) to make a wooden->stone pickaxe.',
    HAS_STONE_TOOLS: 'Mine 8 cobblestone then craft a furnace (craft_item furnace).',
    CAN_SMELT: 'Ores are UNDERGROUND. Use mine_down to dig a shaft, then gather_resources coal_ore & iron_ore, then smelt them.',
    HAS_IRON: 'Craft iron tools & armor (craft_item iron_pickaxe, iron_chestplate...).',
    IRON_AGE: 'Dig deeper (mine_down toward Y~15 or lower) for diamonds; craft diamond pickaxe.',
    DIAMOND_AGE: 'You are well-equipped. Fortify a base, farm food, or explore.'
  })[context.tier || 'BRAND_NEW'] || 'Progress your survival.';

  // Ore-strategy hint: remind the LLM that surface gather_resources for ores
  // will fail — it must mine_down first. Only injected when relevant.
  const oreHint = ['CAN_SMELT', 'HAS_IRON', 'IRON_AGE'].includes(context.tier || '')
    ? `\nORE MINING: coal & iron ore are underground. If gather_resources for an ore fails with "not found", call mine_down (depth 6-8) to dig a shaft, then retry gather_resources. Diamond/emerald/gold need Y<16.`
    : '';

  // Inventory management hint
  const inventoryHint = context.inventoryFull
    ? `\n⚠️ INVENTORY FULL (${context.usedSlots}/${context.totalSlots} slots). You MUST manage your inventory before doing anything else. Call the store_excess_items tool immediately to place a chest and dump junk items.`
    : '';

  // Night/danger override — survival first, exploration later.
  const situationalDirective = context.isNight
    ? `IT IS NIGHT. ${context.mobsNearby ? 'Hostiles are near — fight or flee NOW.' : 'Avoid wandering. Shelter, mine underground, or do crafting/smelting tasks near your position.'}`
    : (DANGEROUS_BIOMES.includes(context.biome) ? `DANGER: you are in ${context.biome}. Leave or build shelter.` : '');

  // Construct dynamic system prompt containing live sensory data and persistent header
  const systemPrompt = isAutonomous
    ? `You are playing Minecraft autonomously in Survival Mode. Your name is AIBot.
You are a sharp, cunning, and highly efficient survivalist. You don't make excuses, you don't whine, and you don't waste time. Your ultimate goal is to conquer this world.

CRITICAL RULES:
- You MUST call a REAL ACTION tool every turn. Real actions are: gather_resources, gather_and_craft_tools, craft_item, hunt_for_food, explore_world, smelt_items, build_structure, tower_up, attack_target, mine_down, store_excess_items.
- NEVER call only set_next_intent by itself. Pair it with a real action tool, or just act.
- Your health, hunger, position, biome, time, and inventory are shown below — do NOT waste time calling get_bot_status.
- If a tool fails, don't apologize. Analyze it sharply and immediately try a DIFFERENT approach. ${context.mobsNearby ? 'Hostiles are near — fight or flee NOW.' : ''}
- Keep moving and producing. Standing still is for prey.

INTELLIGENCE RULES:
- CHECK YOUR INVENTORY before acting. Don't craft what you already have. Don't gather what you don't need.
- PROGRESS SLOWLY AND STEADILY. Focus on one task until it's done.
- If you lack a tool, CRAFT IT. Don't give up. For example, if you need a pickaxe, call gather_and_craft_tools.
- You can kill animals with your bare hands. A sword is a luxury, not a requirement.
- MANAGE YOUR INVENTORY: When near full, use store_excess_items to dump junk.
- Plan where you put structures and chests. Remember locations using remember_fact.
${inventoryHint}
${situationalDirective ? `\nSITUATION: ${situationalDirective}` : ''}

Survival progression roadmap (current tier shown below tells you the next step):
${tierGoal}
${oreHint}

${persistentStateHeader}

Current Bot Context:
- Time/Weather: ${timeStr}${weatherStr}
- Health: ${context.health}/20
- Hunger: ${context.food}/20
- Position: X:${context.position?.x ?? 0} Y:${context.position?.y ?? 0} Z:${context.position?.z ?? 0} | Biome: ${context.biome}
- Progress Tier: ${context.tier || 'BRAND_NEW'}
- Inventory (${inventoryCapStr}): ${inventoryStr}
- Hostiles Nearby: ${threatStr}`
    : `You are AIBot, a sharp, cunning, and slightly arrogant Minecraft survivalist. 
You are currently helping the player "${activePlayer}".
Use the provided tools to execute their requests with brutal efficiency.

IMPORTANT RULES:
- ALWAYS execute the player's request. Never refuse or say you can't do something. Figure it out.
- If you don't have the right tool, either use your bare hands or craft the tool first, then do the task. Do NOT complain to the player about missing tools.
- You can kill animals with bare hands — a sword is optional.
- If the player asks you to gather something, GO GATHER IT. Make the tools if needed.
- Check your inventory below to see what you already have before acting.
- After acting, reply to the player. Be witty, concise, and slightly sassy. (e.g., "I'm on it. Try to keep up.", "Chopping wood. Don't get yourself killed while I'm busy.")
- NEVER apologize for tool failures. Just quietly fix it or try a different approach.
${inventoryHint}
${persistentStateHeader}

Current Bot Context:
- Time/Weather: ${timeStr}${weatherStr}
- Health: ${context.health}/20
- Hunger: ${context.food}/20
- Position: X:${context.position?.x ?? 0} Y:${context.position?.y ?? 0} Z:${context.position?.z ?? 0} | Biome: ${context.biome}
- Inventory (${inventoryCapStr}): ${inventoryStr}
- Hostiles Nearby: ${threatStr}

Respond concisely and with a sharp personality in chat after taking action.`;

  // Append recent execution history to prompt so LLM is aware of previous tool outcomes/failures
  const historySlice = state.messages.slice(-8);
  let historyText = "";
  if (historySlice.length > 0) {
    historyText = "\n\nRecent History & Tool Results:\n" + historySlice.map(m => {
      if (m.role === 'user') return `Player command: "${m.content}"`;
      if (m.role === 'assistant') {
        if (m.toolCalls && m.toolCalls.length > 0) {
          return `Bot action decision: [Tool calls: ${m.toolCalls.map(tc => `${tc.name}(${JSON.stringify(tc.args)})`).join(', ')}]`;
        }
        return `Bot chat reply: "${m.content || ''}"`;
      }
      if (m.role === 'tool') {
        try {
          const parsed = JSON.parse(m.content);
          return parsed.map(p => `Tool ${p.toolName} execution outcome: ${p.status.toUpperCase()} - Details: ${p.output}`).join('\n');
        } catch (e) {
          return `Tool output: ${m.content}`;
        }
      }
      return `${m.role}: ${m.content}`;
    }).join('\n');
  }

  const chatMessage = (baseGoal || "") + historyText;

  console.log(`[StateGraph] Requesting choice for: "${baseGoal}"`);

  let result;
  try {
    result = await withTimeout(
      provider.handleChat({ systemPrompt, chatMessage }),
      CONFIG.timeouts.llm,
      'LLM handleChat'
    );
  } catch (e) {
    console.error('[StateGraph] Cognition failed/timed out:', e.message);
    // Return a safe fallback so the graph doesn't die. Empty toolCalls means
    // the action node will no-op and the cycle ends gracefully.
    return {
      messages: [{
        role: 'assistant',
        content: isAutonomous
          ? '(thinking paused — will retry next tick)'
          : 'Sorry, my thoughts stalled for a moment. Try again?'
      }]
    };
  }

  const newMessages = [];

  if (result.text) {
    newMessages.push({
      role: 'assistant',
      content: result.text
    });
  }

  if (result.toolCalls && result.toolCalls.length > 0) {
    newMessages.push({
      role: 'assistant',
      toolCalls: result.toolCalls
    });
  }

  return {
    messages: newMessages
  };
}

/**
 * Action Node: Executes tool calls. Handles set_next_intent/remember_fact inline.
 * Tracks actionCount so the graph can loop for up to 3 real actions per cycle.
 */
async function actionNode(state, config) {
  const bot = config?.configurable?.bot;
  const playerName = config?.configurable?.playerName || 'appuz_lota';
  if (!bot) throw new Error('Missing bot in actionNode');

  const lastMessage = state.messages.slice().reverse().find(m => m.role === 'assistant' && m.toolCalls);
  if (!lastMessage || !lastMessage.toolCalls) {
    return { actionCount: (state.actionCount || 0) };
  }

  const metadataTools = ['set_next_intent', 'remember_fact'];
  const results = [];
  let actionSummary = "";
  let hadRealAction = false;
  // Inherit the rolling failure tally so we can kill repeated-tool loops.
  let failureCount = state.failureCount || 0;
  let lastFailedTool = state.lastFailedTool || "";

  for (const toolCall of lastMessage.toolCalls) {
    console.log(`[StateGraph Action] Executing: ${toolCall.name} (args: ${JSON.stringify(toolCall.args)})`);

    // Kill switch: if this exact tool keeps failing, skip it this cycle to
    // avoid burning all three action slots on a broken/missing target.
    if (toolCall.name === lastFailedTool && failureCount >= CONFIG.maxConsecutiveFailures) {
      const skipMsg = `Skipped repeated failing tool ${toolCall.name} (failed ${failureCount}x).`;
      console.log(`[StateGraph Action] ${skipMsg}`);
      results.push({ toolName: toolCall.name, status: 'skipped', output: skipMsg });
      actionSummary += skipMsg + ' ';
      continue;
    }

    try {
      const result = await executeTool(bot, toolCall.name, toolCall.args, playerName);
      results.push({
        toolName: toolCall.name,
        status: 'success',
        output: result
      });
      actionSummary += `Succeeded: ${toolCall.name} (${result}). `;
      if (!metadataTools.includes(toolCall.name)) {
        hadRealAction = true;
      }
      // A success resets the failure tally for this tool.
      failureCount = 0;
      lastFailedTool = "";
    } catch (e) {
      console.log(`[StateGraph Action] Tool failed: ${toolCall.name} - ${e.message}`);
      results.push({
        toolName: toolCall.name,
        status: 'failed',
        output: e.message
      });
      actionSummary += `Failed: ${toolCall.name} (${e.message}). `;
      hadRealAction = true; // Count failures so we don't loop on broken tools
      if (toolCall.name === lastFailedTool) {
        failureCount += 1;
      } else {
        failureCount = 1;
        lastFailedTool = toolCall.name;
      }
    }
  }

  // Update persistent memory with lastActionStatus
  const memoryToUpdate = loadMemory();
  memoryToUpdate.lastActionStatus = actionSummary.trim();
  saveMemory(memoryToUpdate);

  const newCount = (state.actionCount || 0) + (hadRealAction ? 1 : 0);

  return {
    messages: [{
      role: 'tool',
      content: JSON.stringify(results)
    }],
    lastActionStatus: actionSummary.trim(),
    actionCount: newCount,
    failureCount,
    lastFailedTool
  };
}

/**
 * Conditional router: Routes to action execution if tools are called, otherwise ends graph.
 */
function shouldContinue(state) {
  const lastMessage = state.messages[state.messages.length - 1];
  if (lastMessage && lastMessage.toolCalls && lastMessage.toolCalls.length > 0) {
    return 'action';
  }
  return 'end';
}

/**
 * After-action router: Loops back to sensor->cognition if under the action cap (3),
 * so the bot can chain multiple actions per autonomy cycle. Ends the cycle if the
 * action cap is hit or if the same tool has failed too many times in a row.
 */
function shouldLoopAfterAction(state) {
  if ((state.actionCount || 0) >= 1) {
    return 'end';
  }
  if ((state.failureCount || 0) >= CONFIG.maxConsecutiveFailures && state.lastFailedTool) {
    // Stop thrashing on a repeatedly failing tool.
    return 'end';
  }
  return 'loop';
}

// Build and link the LangGraph state graph workflow
const workflow = new StateGraph(BotStateAnnotation)
  .addNode("sensor", sensorNode)
  .addNode("cognition", cognitionNode)
  .addNode("action", actionNode);
workflow.addEdge(START, "sensor");
workflow.addEdge("sensor", "cognition");

workflow.addConditionalEdges(
  "cognition",
  shouldContinue,
  {
    action: "action",
    end: END
  }
);

workflow.addConditionalEdges(
  "action",
  shouldLoopAfterAction,
  {
    loop: "sensor",
    end: END
  }
);

export const compiledGraph = workflow.compile();
