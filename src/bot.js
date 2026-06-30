import mineflayer from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import pkgVec from 'vec3';
import collectblockPkg from 'mineflayer-collectblock';
import pvpPkg from 'mineflayer-pvp';
import dotenv from 'dotenv';

const { pathfinder, Movements, goals } = pathfinderPkg;
const { Vec3 } = pkgVec;
const { plugin: collectblock } = collectblockPkg;
const { plugin: pvp } = pvpPkg;
import { getProvider } from './providers/index.js';
import { CONFIG } from './config.js';
import { sleep, chunkMessage } from './util.js';
import { LocalSurvivalEngine } from './engine.js';

dotenv.config();

let bot;
let engine;
let isReconnecting = false;
const aiProvider = getProvider(process.env.AI_PROVIDER || 'openai');

let heartbeatInterval;
let isFleeing = false;
let lastPositions = [];

// --- Humanization / chat state ---
let lastChatAt = 0;          // throttle proactive event chat

/**
 * Humanized chat: respects a cooldown so the bot doesn't spam, and simulates
 * typing by delaying proportional to message length.
 */
async function humanChat(message, { force = false } = {}) {
  if (!message) return;
  const now = Date.now();
  if (!force && now - lastChatAt < CONFIG.chatCooldown) return;
  lastChatAt = now;

  const words = message.trim().split(/\s+/).length;
  const delay = Math.min(CONFIG.typingDelayMax, words * CONFIG.typingDelayPerWord);
  await sleep(delay);

  for (const chunk of chunkMessage(message)) {
    bot.chat(chunk);
    await sleep(450);
  }
}

// ---------------------------------------------------------------------------
// Bot initialization
// ---------------------------------------------------------------------------

function initBot() {
  if (isReconnecting) return;

  console.log('[Bot] Connecting to server...');

  if (heartbeatInterval) clearInterval(heartbeatInterval);

  if (bot) {
    try {
      bot.removeAllListeners();
      bot.quit();
    } catch (e) {}
  }


  bot = mineflayer.createBot({
    host: CONFIG.host,
    port: CONFIG.port,
    username: CONFIG.username
  });
  bot.pathStartedAt = 0;

  // Load plugins
  bot.loadPlugin(pathfinder);
  bot.loadPlugin(collectblock);
  bot.loadPlugin(pvp);

  bindBotChat();
  bindBotLifecycle();

  // Fast 20 TPS FSM Loop
  bot.on('physicsTick', async () => {
    try {
       if (engine) await engine.tick();
    } catch (e) {}
  });

  bot.on('spawn', () => {
    console.log('[Bot] Spawned as Companion');
    engine = new LocalSurvivalEngine(bot);
    global.engine = engine;
    isReconnecting = false;
    bot.chat(`Hello! I'm powered by ${process.env.AI_PROVIDER || 'openai'} and ready to help!`);

    // Initialize and configure pathfinder movements with safety parameters
    const defaultMovements = new Movements(bot);
    defaultMovements.canDig = true; // Enable digging so it can clear terrain obstacles
    defaultMovements.allowFreeClearance = true;
    defaultMovements.allow1by1tunnels = false;
    defaultMovements.liquidCost = 25;
    defaultMovements.canWalkOnWater = true;
    bot.pathfinder.setMovements(defaultMovements);

    // Override bot.pathfinder.stop to clean up tracking variables
    const originalStop = bot.pathfinder.stop;
    bot.pathfinder.stop = () => {
      bot.pathStartedAt = 0;
      originalStop.call(bot.pathfinder);
    };

    // Look directly at the center of the block being broken
    bot.on('digging', (block) => {
      bot.lookAt(block.position.offset(0.5, 0.5, 0.5));
    });

    // Track when pathfinding starts/ends so a stuck path can be force-stopped.
    bot.on('path_update', () => { bot.pathStartedAt = bot.pathStartedAt || Date.now(); });
    bot.on('goal_reached', () => { bot.pathStartedAt = 0; });
    bot.on('goal_updated', (g) => { bot.pathStartedAt = g ? Date.now() : 0; });

    // Swim when in liquids (no random sprint toggle — pathfinder handles sprinting)
    let wasInLiquid = false;
    let lastWatchdogPos = null;
    let lastWatchdogTime = 0;

    bot.on('physicsTick', () => {
      const inLiquid = bot.entity.isInWater || bot.entity.isInLava;
      if (inLiquid) {
        bot.setControlState('jump', true);
        wasInLiquid = true;
      } else if (wasInLiquid) {
        bot.setControlState('jump', false);
        wasInLiquid = false;
      }

      // Watchdog: if pathfinding is active, check if the bot is making progress.
      // If the bot has been stuck in the exact same 1-block area for 5 seconds, force-stop it.
      if (bot.pathStartedAt && bot.pathfinder.isMoving()) {
        const now = Date.now();
        const pos = bot.entity.position;
        if (!lastWatchdogPos || pos.distanceTo(lastWatchdogPos) > 1.0) {
          lastWatchdogPos = pos.clone();
          lastWatchdogTime = now;
        } else if (now - lastWatchdogTime > 5000) {
          console.log('[Watchdog] Pathfinder stuck in same spot for 5s — force-stopping.');
          try { bot.pathfinder.stop(); } catch (e) {}
          bot.pathStartedAt = 0;
          lastWatchdogPos = null;
        }
      } else {
        lastWatchdogPos = null;
      }
    });

    // --- Proactive, event-driven chat (feels alive) ---
    bot.on('playerJoined', (player) => {
      if (player && player.username && player.username !== bot.username) {
        humanChat(`Hey ${player.username}! Good to see you.`, { force: true });
      }
    });

    bot.on('healthChange', (oldHealth, newHealth) => {
      if (newHealth < oldHealth && oldHealth - newHealth >= 3) {
        const lines = ['Ouch!', 'That hurt!', 'Watch out!', 'I took a hit!'];
        humanChat(lines[Math.floor(Math.random() * lines.length)]);
      }
    });

    // Maintenance Loop (Armor, Eating)
    heartbeatInterval = setInterval(async () => {
      try {
        autoEquipArmor();

        // 2. Auto-Eating — prefer high-saturation food
        if (bot.food < CONFIG.eatBelow) {
          const food = pickBestFood();
          if (food) {
            console.log(`[Maintenance] Hunger low (${bot.food}/20). Eating ${food.name}`);
            await bot.equip(food, 'hand');
            try { await bot.consume(); } catch (e) { /* already eating? */ }
          }
        }
      } catch (err) {
        console.error('[Maintenance Error]', err);
      }
    }, 2000);

  });
}

// ---------------------------------------------------------------------------
// Helper functions
// ---------------------------------------------------------------------------

/** Sprint directly away from a threat. soft = shorter back-off (for creepers). */
async function fleeFrom(target, { soft = false } = {}) {
  if (isFleeing) return;
  isFleeing = true;
  bot.isFleeing = true;

  try {
    const maxFleeTime = soft ? 1000 : 5000;
    const startTime = Date.now();
    
    console.log(`[Flee] Sprinting away from ${target.name} to safety...`);
    
    while (Date.now() - startTime < maxFleeTime) {
      if (!bot.entities[target.id]) break;
      const dist = bot.entity.position.distanceTo(target.position);
      if (dist > (soft ? 8 : 16)) break;

      try { bot.pathfinder.stop(); } catch (e) {}
      try { bot.pvp.stop(); } catch (e) {}
      bot.pathStartedAt = 0;

      const diff = bot.entity.position.minus(target.position).normalize().scale(10);
      const fleePos = bot.entity.position.plus(diff);
      await bot.lookAt(fleePos.offset(0, 1.6, 0), true);

      bot.setControlState('forward', true);
      bot.setControlState('sprint', true);
      
      // Only jump if actually blocked horizontally — no random jumping
      if (bot.entity.isCollidedHorizontally) {
        bot.setControlState('jump', true);
      } else {
        bot.setControlState('jump', false);
      }

      await sleep(100);
    }
  } catch (err) {
    console.error('[Flee Error]', err);
  } finally {
    bot.setControlState('forward', false);
    bot.setControlState('sprint', false);
    bot.setControlState('jump', false);
    isFleeing = false;
    bot.isFleeing = false;
  }
}

/** Pick the highest-saturation food available. */
function pickBestFood() {
  // Higher value = more filling. Approximate Minecraft saturation.
  const foodValue = {
    golden_apple: 9.6, cooked_beef: 12.8, cooked_porkchop: 12.8, cooked_mutton: 12.8,
    bread: 6, cooked_chicken: 7.2, cooked_salmon: 9.6, cooked_cod: 9, cooked_rabbit: 12,
    baked_potato: 6, apple: 6, carrot: 3.6, melon_slice: 1.2, beetroot_soup: 7.2
  };
  const foods = bot.inventory.items()
    .filter(i => foodValue[i.name] !== undefined)
    .sort((a, b) => (foodValue[b.name] || 0) - (foodValue[a.name] || 0));
  return foods[0] || null;
}

const WEAPON_TIER = { netherite: 5, diamond: 4, iron: 3, stone: 2, golden: 1, wooden: 0 };
function pickBestWeapon() {
  return bot.inventory.items()
    .filter(i => i.name.endsWith('_sword') || i.name.endsWith('_axe'))
    .sort((a, b) => (WEAPON_TIER[a.name.split('_')[0]] ?? -1) - (WEAPON_TIER[b.name.split('_')[0]] ?? -1))[0];
}

/** Auto-equip any armor pieces that aren't already equipped (better tier wins). */
function autoEquipArmor() {
  const slots = { helmet: 'head', chestplate: 'torso', leggings: 'legs', boots: 'feet' };
  for (const [piece, dest] of Object.entries(slots)) {
    const have = bot.inventory.items().filter(i => i.name.endsWith('_' + piece));
    if (have.length === 0) continue;
    have.sort((a, b) => (WEAPON_TIER[b.name.split('_')[0]] ?? -1) - (WEAPON_TIER[a.name.split('_')[0]] ?? -1));
    // Best available piece; equip only if better than currently worn.
    const best = have[0];
    try {
      bot.equip(best, dest);
    } catch (e) { /* silently ignore race conditions with other equips */ }
  }
}

/** Detects if the bot is trapped in a 1x1 hole and escapes. */
async function escapeHoleInstinct() {
  if ((engine && engine.isRunning) || isFleeing || bot.pathfinder?.isMoving() || bot.pvp?.target) return;
  const p = bot.entity.position.floored();
  
  // A hole is when all 4 horizontal neighbors at eye/leg level are solid
  const blocks = [
    bot.blockAt(p.offset(1, 0, 0)), bot.blockAt(p.offset(-1, 0, 0)),
    bot.blockAt(p.offset(0, 0, 1)), bot.blockAt(p.offset(0, 0, -1)),
    bot.blockAt(p.offset(1, 1, 0)), bot.blockAt(p.offset(-1, 1, 0)),
    bot.blockAt(p.offset(0, 1, 1)), bot.blockAt(p.offset(0, 1, -1))
  ];
  
  const isTrapped = blocks.every(b => b && b.boundingBox === 'block');
  if (isTrapped) {
    console.log('[Instinct] Stuck in a 1x1 hole! Executing local escape maneuver...');
    // Look straight up and jump-place a block (tower up)
    try {
      const junk = bot.inventory.items().find(i => ['dirt', 'cobblestone', 'diorite', 'granite', 'andesite', 'netherrack'].includes(i.name));
      if (junk) {
        await bot.equip(junk, 'hand');
        bot.setControlState('jump', true);
        await sleep(250);
        const refBlock = bot.blockAt(bot.entity.position.offset(0, -1, 0));
        await bot.placeBlock(refBlock, new Vec3(0, 1, 0));
        bot.setControlState('jump', false);
      } else {
        // No blocks? Dig a staircase out
        const target = bot.blockAt(p.offset(1, 1, 0));
        if (target && target.diggable) {
          await bot.collectBlock.collect([target]);
        }
      }
    } catch (e) {
      bot.setControlState('jump', false);
    }
  }
}

/** Local fast-crafting & foraging instincts to bypass LLM latency for basic tasks */
async function idleInstincts() {
  if (isAgentRunning || isFleeing || (bot.pathfinder && bot.pathfinder.isMoving())) return;
  if (bot.pvp.target) return; // don't craft while fighting

  const registry = bot.registry;
  const items = bot.inventory.items();
  const has = name => items.some(i => i.name === name);

  // 1. Craft Planks if we have logs but < 8 planks
  const logBlock = items.find(i => i.name.endsWith('_log') || i.name.endsWith('_stem'));
  const planks = items.find(i => i.name.endsWith('_planks'));
  if (logBlock && (!planks || planks.count < 8)) {
    const plankName = logBlock.name.endsWith('_log') ? logBlock.name.replace('_log', '_planks') : logBlock.name.replace('_stem', '_planks');
    const recipe = bot.recipesFor(registry.itemsByName[plankName].id, null, 1, null)[0];
    if (recipe) {
      console.log(`[AutoCraft] Crafting planks from ${logBlock.name}...`);
      try { await bot.craft(recipe, 1, null); } catch (e) {}
      return; 
    }
  }

  // 2. Craft Sticks if we have planks but < 4 sticks
  const sticks = items.find(i => i.name === 'stick');
  if (planks && planks.count >= 2 && (!sticks || sticks.count < 4)) {
    const recipe = bot.recipesFor(registry.itemsByName['stick'].id, null, 1, null)[0];
    if (recipe) {
      console.log(`[AutoCraft] Crafting sticks...`);
      try { await bot.craft(recipe, 1, null); } catch (e) {}
      return;
    }
  }

  // 3. Craft Crafting Table if we have planks and no table
  const tableItem = items.find(i => i.name === 'crafting_table');
  const tableBlock = bot.findBlock({ matching: registry.blocksByName['crafting_table'].id, maxDistance: 16 });
  if (planks && planks.count >= 4 && !tableItem && !tableBlock) {
    const recipe = bot.recipesFor(registry.itemsByName['crafting_table'].id, null, 1, null)[0];
    if (recipe) {
      console.log(`[AutoCraft] Crafting crafting table...`);
      try { await bot.craft(recipe, 1, null); } catch (e) {}
      return;
    }
  }

  // 4. Auto-craft basic tools if missing
  if (tableBlock) {
    if (!has('wooden_pickaxe') && !has('stone_pickaxe') && !has('iron_pickaxe')) {
      const r = bot.recipesFor(registry.itemsByName['wooden_pickaxe'].id, null, 1, tableBlock)[0];
      if (r) { console.log(`[AutoCraft] Wooden pickaxe...`); try { await bot.craft(r, 1, tableBlock); return; } catch(e){} }
    }
    const cobble = items.find(i => i.name === 'cobblestone');
    if (cobble && cobble.count >= 3 && !has('stone_pickaxe') && !has('iron_pickaxe')) {
      const r = bot.recipesFor(registry.itemsByName['stone_pickaxe'].id, null, 1, tableBlock)[0];
      if (r) { console.log(`[AutoCraft] Stone pickaxe...`); try { await bot.craft(r, 1, tableBlock); return; } catch(e){} }
    }
    if (cobble && cobble.count >= 2 && !has('stone_sword') && !has('iron_sword')) {
      const r = bot.recipesFor(registry.itemsByName['stone_sword'].id, null, 1, tableBlock)[0];
      if (r) { console.log(`[AutoCraft] Stone sword...`); try { await bot.craft(r, 1, tableBlock); return; } catch(e){} }
    }
  }

  // 5. Craft Chest if inventory is getting full
  const usedSlots = items.length;
  if (usedSlots >= CONFIG.inventoryFullThreshold) {
    const chest = items.find(i => i.name === 'chest');
    if (!chest && planks && planks.count >= 8 && tableBlock) {
      const recipe = bot.recipesFor(registry.itemsByName['chest'].id, null, 1, tableBlock)[0];
      if (recipe) {
        console.log(`[AutoCraft] Inventory almost full (${usedSlots} slots), crafting chest...`);
        try { await bot.craft(recipe, 1, tableBlock); } catch (e) {}
        return;
      }
    }
  }

  // 6. Local Foraging (if totally bored, grab nearby seeds/logs to be productive)
  const grass = bot.findBlock({ matching: b => b.name === 'short_grass' || b.name === 'tall_grass', maxDistance: 4 });
  if (grass) {
    bot.pathfinder.movements.canDig = true;
    try { await bot.collectBlock.collect(grass); return; } catch(e){}
  }
}

/** Wraps compiledGraph.invoke with a hard wall-clock budget so no single cycle can hang forever. */
async function runGraphWithBudget(state, playerName) {
  try {
    return await Promise.race([
      compiledGraph.invoke(state, {
        configurable: { bot, provider: aiProvider, playerName }
      }),
      new Promise((_, reject) => setTimeout(
        () => reject(new Error(`Graph cycle exceeded ${CONFIG.cycleBudget}ms budget`)),
        CONFIG.cycleBudget
      ))
    ]);
  } catch (e) {
    console.error('[Graph] cycle aborted:', e.message);
    // Reset pathfinding so the next cycle can start clean.
    try { bot.pathfinder.stop(); } catch (_) {}
    // Return the state as-is so the caller can persist it.
    return state;
  }
}

// ---------------------------------------------------------------------------
// Chat handling
// ---------------------------------------------------------------------------

function bindBotChat() {
  bot.on('chat', async (username, message) => {
    if (username === bot.username) return;
    
    console.log(`[Chat] ${username}: ${message}`);

    // While the LLM is processing the text, just look at the player
    const playerEntity = bot.players[username]?.entity;
    const apiIdleInterval = setInterval(() => {
      try {
        if (bot.targetDigBlock) return;
        if (playerEntity) {
          bot.lookAt(playerEntity.position.offset(0, 1.6, 0));
        }
      } catch (e) {}
    }, 1500);

    try {
      const systemPrompt = "You are AIBot, a sharp and efficient Minecraft survivalist. Translate the player's request into a high-level goal using your available tools. If the player is just chatting, just reply. If they give a command, use the appropriate tool and provide a short, witty confirmation reply.";
      
      const response = await aiProvider.handleChat({
        systemPrompt,
        chatMessage: `The player "${username}" said: "${message}"`
      });

      if (response.text) {
        await humanChat(response.text, { force: true });
      }
      
      if (response.toolCalls && response.toolCalls.length > 0) {
        const tool = response.toolCalls[0];
        console.log(`[Chat Parser] Assigned goal: ${tool.name}`);
        if (engine) engine.setGoal(tool.name, tool.args || {}, username);
      }
    } catch (err) {
      console.error('[Chat Parser Error]', err);
    } finally {
      clearInterval(apiIdleInterval);
    }
  });
}

function handleReconnect() {
  if (isReconnecting) return;
  isReconnecting = true;

  if (heartbeatInterval) clearInterval(heartbeatInterval);
  if (autonomyTimeout) clearTimeout(autonomyTimeout);

  console.log('[Bot] Reconnecting in 30 seconds...');
  setTimeout(() => {
    isReconnecting = false;
    initBot();
  }, 30000);
}

function bindBotLifecycle() {
  bot.on('end', () => {
    console.log('[Bot] Disconnected.');
    handleReconnect();
  });

  bot.on('error', (err) => console.log(`[Bot Error] ${err}`));
  bot.on('kicked', (reason) => {
    console.log('[Bot Kicked]', typeof reason === 'object' ? JSON.stringify(reason) : reason);
    handleReconnect();
  });
}

// Start the connection loop
initBot();
