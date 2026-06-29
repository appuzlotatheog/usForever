import mineflayer from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import collectblockPkg from 'mineflayer-collectblock';
import pvpPkg from 'mineflayer-pvp';
import dotenv from 'dotenv';

const { pathfinder, Movements, goals } = pathfinderPkg;
const { plugin: collectblock } = collectblockPkg;
const { plugin: pvp } = pvpPkg;
import { getProvider } from './providers/index.js';
import { compiledGraph } from './graph.js';
import { loadMemory, saveMemory } from './memory.js';
import { CONFIG } from './config.js';
import { sleep, chunkMessage } from './util.js';

dotenv.config();

let bot;
let isReconnecting = false;

// Initialize AI Provider
const aiProvider = getProvider(process.env.AI_PROVIDER || 'openai');

// Persistent state for our LangGraph agent
let graphState = loadMemory();

let heartbeatInterval;
let autonomyTimeout;
let isAgentRunning = false;
let isFleeing = false;
let lastPositions = [];

function scheduleNextAutonomy(delayMs) {
  if (autonomyTimeout) clearTimeout(autonomyTimeout);
  if (!bot || isReconnecting) return;
  autonomyTimeout = setTimeout(runAutonomyCycle, delayMs);
}

// --- Humanization / chat state ---
let lastChatAt = 0;          // throttle proactive event chat
let wasSprinting = false;    // edge-triggered sprint toggle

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

function initBot() {
  if (isReconnecting) return;

  console.log('[Bot] Connecting to server...');

  if (heartbeatInterval) clearInterval(heartbeatInterval);
  if (autonomyTimeout) clearTimeout(autonomyTimeout);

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

  bot.once('spawn', () => {
    console.log(`[Bot] Spawned as ${bot.username}`);
    bot.chat(`Hello! I'm powered by ${process.env.AI_PROVIDER || 'openai'} and ready to help!`);

    // Initialize and configure pathfinder movements with safety parameters
    const defaultMovements = new Movements(bot);
    defaultMovements.canDig = false; // Disable digging by default on surface exploration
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

  // Swim when in liquids, and sprint when pathfinding forward on land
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

    // Edge-triggered sprint: only toggle the control state on a real transition,
    // so we don't fight the pathfinder every tick.
    const wantSprint = bot.controlState.forward && !bot.entity.isInWater;
    if (wantSprint !== wasSprinting) {
      bot.setControlState('sprint', wantSprint);
      wasSprinting = wantSprint;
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

    // Start the player behavior heartbeat loop
    heartbeatInterval = setInterval(async () => {
      try {
        // 1. Auto-equip armor (prepper behavior)
        autoEquipArmor();

        // 2. Auto-Eating — prefer high-saturation food
        if (bot.food < CONFIG.eatBelow) {
          const food = pickBestFood();
          if (food) {
            console.log(`[Heartbeat] Hunger low (${bot.food}/20). Eating ${food.name}`);
            await bot.equip(food, 'hand');
            try { await bot.consume(); } catch (e) { /* already eating? */ }
          }
        }

        // 3. Autonomous Threat Checks & Self-Defense (Shield & Fleeing instincts)
        const shield = bot.inventory.items().find(i => i.name === 'shield');
        if (shield && !bot.inventory.slots[45]) {
          console.log('[Heartbeat] Auto-equipping shield to off-hand...');
          await bot.equip(shield, 'off-hand');
        }

        const weapon = pickBestWeapon();
        const detectRadius = (bot.health < CONFIG.fleeBelowHealth || !weapon) ? 20 : CONFIG.hostileEngageRadius;
        const hostiles = findHostiles(detectRadius);
        if (hostiles.length > 0) {
          const target = hostiles[0];
          const dist = bot.entity.position.distanceTo(target.position);

          if (bot.health < CONFIG.fleeBelowHealth) {
            console.log(`[Heartbeat] Health low (${bot.health}/20)! Fleeing from: ${target.name}`);
            fleeFrom(target);
          } else if (!weapon) {
            console.log(`[Heartbeat] No weapons to fight! Fleeing from: ${target.name}`);
            fleeFrom(target);
          } else if (target.name?.toLowerCase() === 'creeper' && dist < CONFIG.creeperEvadeRadius) {
            // Creepers: don't charge — back off. Charging a creeper = death.
            console.log('[Heartbeat] Creeper close — evading instead of charging.');
            fleeFrom(target, { soft: true });
          } else if (dist <= CONFIG.hostileEngageRadius) {
            const shouldBlock = shield && ['skeleton', 'creeper', 'zombie', 'stray', 'drowned'].includes(target.name?.toLowerCase()) && dist < CONFIG.shieldBlockRadius;
            if (shouldBlock) {
              bot.activateItem(true); // Raise off-hand shield
            } else {
              bot.deactivateItem(); // Lower shield
            }

            console.log(`[Heartbeat] Threat detected! Engaging: ${target.name}`);
            await bot.equip(weapon, 'hand');
            bot.pvp.attack(target);
          }
        } else {
          bot.deactivateItem(); // Lower shield
          if (bot.pvp.target) bot.pvp.stop();
        }

        // 4. Realistic Idle Look Movements
        if (bot.targetDigBlock) return;
        if (Math.random() < 0.08 && (!bot.pathfinder || !bot.pathfinder.isMoving())) {
          const nearestPlayer = bot.nearestEntity(entity => entity.type === 'player');
          if (nearestPlayer && bot.entity.position.distanceTo(nearestPlayer.position) < 16) {
            bot.lookAt(nearestPlayer.position.offset(0, 1.6, 0));
          } else {
            const currentYaw = bot.entity.yaw;
            const targetYaw = currentYaw + (Math.random() - 0.5) * 1.5;
            const targetPitch = (Math.random() - 0.5) * 0.4;
            bot.look(targetYaw, targetPitch);
          }
        }
      } catch (err) {
        console.error('[Heartbeat Error]', err);
      }
    }, CONFIG.heartbeatInterval);

    // Start the background Autonomy Loop
    scheduleNextAutonomy(CONFIG.autonomyInterval);
  });
}

// ---------------------------------------------------------------------------
// Helper functions
// ---------------------------------------------------------------------------

const HOSTILE_KEYWORDS = [
  'zombie', 'skeleton', 'creeper', 'spider', 'witch', 'enderman', 'phantom',
  'drowned', 'husk', 'stray', 'piglin', 'hoglin', 'zoglin', 'pillager',
  'ravager', 'evoker', 'vex', 'blaze', 'ghast', 'slime', 'magma_cube',
  'silverfish', 'endermite', 'shulker', 'warden', 'guardian', 'wither', 'dragon'
];

function findHostiles(radius) {
  return Object.values(bot.entities).filter(entity => {
    const name = entity.name?.toLowerCase();
    if (!name) return false;
    const isHostile = HOSTILE_KEYWORDS.some(k => name.includes(k));
    return isHostile && bot.entity.position.distanceTo(entity.position) < radius;
  }).sort((a, b) => bot.entity.position.distanceTo(a.position) - bot.entity.position.distanceTo(b.position));
}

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

/** The autonomy loop: pulls sensory data, asks the LLM, executes tools. */
async function runAutonomyCycle() {
  if (isAgentRunning) return;
  if (isFleeing) {
    scheduleNextAutonomy(2000); // Check back in 2 seconds
    return;
  }
  if (bot.pathfinder?.goal) {
    scheduleNextAutonomy(3000); // Check back in 3 seconds while moving
    return;
  }

  console.log('[Autonomy] Bot is idle. Evaluating next survival step...');
  isAgentRunning = true;

  try {
    const currentPos = bot.entity.position.clone();
    lastPositions.push(currentPos);
    if (lastPositions.length > 5) lastPositions.shift();

    if (lastPositions.length >= 3) {
      const first = lastPositions[0];
      const allSame = lastPositions.every(pos => pos.distanceTo(first) < 1.5);
      if (allSame) {
        console.log('[Autonomy] Stuck at X:', Math.round(first.x), 'Z:', Math.round(first.z), '- Executing local escape walk...');
        const randomAngle = Math.random() * Math.PI * 2;
        await bot.look(randomAngle, 0, true);
        bot.setControlState('forward', true);
        bot.setControlState('sprint', true);
        bot.setControlState('jump', true);
        await sleep(2000);
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        bot.setControlState('jump', false);
        
        lastPositions = [];
        scheduleNextAutonomy(2000);
        isAgentRunning = false;
        return;
      }
    }
    // Trim old messages to prevent context bloat
    if (graphState.messages.length > CONFIG.maxMessagesRuntime) {
      graphState.messages = graphState.messages.slice(-CONFIG.maxMessagesRuntime);
    }

    // Reset per-cycle action/failure counters
    graphState.actionCount = 0;
    graphState.failureCount = 0;
    graphState.lastFailedTool = '';

    const lastMsg = graphState.messages[graphState.messages.length - 1];
    if (!lastMsg || lastMsg.role === 'assistant') {
      graphState.messages.push({
        role: 'user',
        content: 'Continue your autonomous survival. Take the next real action immediately.'
      });
    }

    const resultState = await runGraphWithBudget(graphState, 'AIBot');

    graphState = resultState;
    saveMemory(graphState);

    const assistantMessages = resultState.messages.filter(m => m.role === 'assistant');
    const lastReply = assistantMessages[assistantMessages.length - 1];
    if (lastReply && lastReply.content && !lastReply.toolCalls) {
      bot.chat(lastReply.content); // autonomy replies bypass the typing sim for snappiness
    }
    const hasFailures = graphState.failureCount > 0;
    const nextDelay = hasFailures ? 12000 : 6000;
    scheduleNextAutonomy(nextDelay);
  } catch (err) {
    console.error('[Autonomy Loop Error]', err);
    scheduleNextAutonomy(15000);
  } finally {
    isAgentRunning = false;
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
    if (isAgentRunning || isFleeing) {
      console.log(`[Chat] Ignored message from ${username} (agent busy/fleeing).`);
      return;
    }

    console.log(`[Chat] ${username}: ${message}`);

    // Start a humanized thinking movement loop while the LLM/API is processing
    const apiIdleInterval = setInterval(() => {
      try {
        if (bot.targetDigBlock) return;

        const playerEntity = bot.players[username]?.entity;
        if (playerEntity) {
          bot.lookAt(playerEntity.position.offset(0, 1.6, 0));
        }

        const rand = Math.random();
        if (rand < 0.25) {
          bot.setControlState('jump', true);
          setTimeout(() => bot.setControlState('jump', false), 100);
        } else if (rand < 0.5) {
          bot.setControlState('sneak', true);
          setTimeout(() => {
            bot.setControlState('sneak', false);
            setTimeout(() => {
              bot.setControlState('sneak', true);
              setTimeout(() => bot.setControlState('sneak', false), 100);
            }, 100);
          }, 150);
        } else if (rand < 0.75) {
          bot.swingArm('hand');
        }
      } catch (e) {}
    }, 1000);

    try {
      isAgentRunning = true;
      graphState.messages.push({ role: 'user', content: message });
      graphState.currentGoal = message;

      graphState.actionCount = 0;
      graphState.failureCount = 0;
      graphState.lastFailedTool = '';
      if (graphState.messages.length > CONFIG.maxMessagesRuntime) {
        graphState.messages = graphState.messages.slice(-CONFIG.maxMessagesRuntime);
      }

      const resultState = await runGraphWithBudget(graphState, username);

      graphState = resultState;
      saveMemory(graphState);

      const assistantMessages = resultState.messages.filter(m => m.role === 'assistant');
      const lastReply = assistantMessages[assistantMessages.length - 1];
      if (lastReply && lastReply.content) {
        // Use humanized (typing-simulated) chat for player-facing replies.
        await humanChat(lastReply.content, { force: true });
      }
    } catch (error) {
      console.error('[Agent Graph Error]', error);
      bot.chat('I experienced a failure running my cognitive state graph.');
    } finally {
      clearInterval(apiIdleInterval);
      isAgentRunning = false;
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
