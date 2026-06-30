import fs from 'fs';
import path from 'path';
import { CONFIG } from './config.js';

const MEMORY_DIR = path.resolve('./bots/AIBot');
const MEMORY_FILE = path.join(MEMORY_DIR, 'memory.json');

// In-process cache — avoids reading from disk on every graph node execution.
let _cache = null;

function defaultState() {
  return {
    messages: [],
    botContext: {},
    currentGoal: "",
    interrupted: false,
    semantic: [],
    lastActionStatus: "",
    nextIntent: "",
    playerName: "",
    actionCount: 0,
    failureCount: 0,
    lastFailedTool: ""
  };
}

/**
 * Loads bot memory. Returns the cached copy if available; reads from disk
 * only on the very first call (or after invalidateCache()).
 */
export function loadMemory() {
  if (_cache) return _cache;

  try {
    if (!fs.existsSync(MEMORY_DIR)) {
      fs.mkdirSync(MEMORY_DIR, { recursive: true });
    }
    if (fs.existsSync(MEMORY_FILE)) {
      console.log(`[Memory] Loading persistent memory bank from ${MEMORY_FILE}...`);
      const data = fs.readFileSync(MEMORY_FILE, 'utf8');
      _cache = JSON.parse(data);
      return _cache;
    }
  } catch (e) {
    console.error('[Memory] Failed to load memory bank:', e);
  }
  _cache = defaultState();
  return _cache;
}

/**
 * Saves bot messages and state history to the local JSON file.
 * Updates the in-process cache at the same time.
 */
export function saveMemory(state) {
  try {
    if (!fs.existsSync(MEMORY_DIR)) {
      fs.mkdirSync(MEMORY_DIR, { recursive: true });
    }
    const messagesToSave = state.messages
      ? state.messages.slice(-(CONFIG?.maxMessagesPersist ?? 50))
      : [];
    const dataToSave = {
      messages: messagesToSave,
      currentGoal: state.currentGoal || "",
      interrupted: state.interrupted || false,
      semantic: state.semantic || [],
      lastActionStatus: state.lastActionStatus || "",
      nextIntent: state.nextIntent || "",
      playerName: state.playerName || "",
      actionCount: 0,
      failureCount: 0,
      lastFailedTool: ""
    };
    _cache = dataToSave;
    fs.writeFileSync(MEMORY_FILE, JSON.stringify(dataToSave, null, 2), 'utf8');
  } catch (e) {
    console.error('[Memory] Failed to save memory bank:', e);
  }
}

/** Force next loadMemory() to re-read from disk (e.g. after reconnect). */
export function invalidateCache() {
  _cache = null;
}
