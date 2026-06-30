// Centralized tunable configuration for the bot.
// Every magic number lives here so behavior can be tuned without editing logic.
import dotenv from 'dotenv';
dotenv.config();

const num = (key, fallback) => {
  const v = Number(process.env[key]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

export const CONFIG = {
  // --- Server ---
  host: process.env.MC_HOST || 'localhost',
  port: num('MC_PORT', 25565),
  username: process.env.MC_USERNAME || 'AIBot',

  // --- Timers (ms) ---
  heartbeatInterval: 5000,
  autonomyInterval: 3000,
  cycleBudget: 45000,        // hard cap on a single graph.invoke() cycle
  stuckMoveTimeout: 12000,   // force-stop pathfinding if moving longer than this
  agentStallReset: 60000,    // paranoia: reset isAgentRunning if a cycle runs this long

  // --- Per-action timeouts (ms) — the core "anti-stuck" safety net ---
  timeouts: {
    llm: 20000,
    collectBlock: 15000,
    pathfinder: 12000,
    craft: 10000,
    smelt: 25000,
    hunt: 20000,
    explore: 8000,
    placeBlock: 3000,
    dig: 6000,
    consume: 4000,
  },

  // --- Memory / context ---
  maxMessagesRuntime: 12,
  maxMessagesPersist: 50,

  // --- Survival thresholds ---
  eatBelow: 15,
  fleeBelowHealth: 8,
  criticalHealth: 8,         // flee even during active tool execution below this HP
  hostileScanRadius: 15,
  hostileEngageRadius: 12,
  shieldBlockRadius: 5,
  creeperEvadeRadius: 6,
  inventoryFullThreshold: 32, // consider inventory "full" when this many slots are used (of 36)

  // --- Loop safety ---
  maxConsecutiveFailures: 2, // end the cycle after this many failures of the same tool

  // --- Persona / chat ---
  chatCooldown: 20000,       // min ms between proactive event-driven chat lines
  typingDelayPerWord: 55,    // ms of "typing" pause per word before sending a reply
  typingDelayMax: 3500,
};
