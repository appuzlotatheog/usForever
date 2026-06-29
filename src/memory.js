import fs from 'fs';
import path from 'path';

const MEMORY_DIR = path.resolve('./bots/AIBot');
const MEMORY_FILE = path.join(MEMORY_DIR, 'memory.json');

/**
 * Loads bot memory from a local JSON file.
 * Returns a clean state template if the file doesn't exist.
 */
export function loadMemory() {
  try {
    if (!fs.existsSync(MEMORY_DIR)) {
      fs.mkdirSync(MEMORY_DIR, { recursive: true });
    }
    if (fs.existsSync(MEMORY_FILE)) {
      console.log(`[Memory] Loading persistent memory bank from ${MEMORY_FILE}...`);
      const data = fs.readFileSync(MEMORY_FILE, 'utf8');
      return JSON.parse(data);
    }
  } catch (e) {
    console.error('[Memory] Failed to load memory bank:', e);
  }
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
 * Saves bot messages and state history to the local JSON file.
 * Slices context length to prevent token overflow.
 */
export function saveMemory(state) {
  try {
    if (!fs.existsSync(MEMORY_DIR)) {
      fs.mkdirSync(MEMORY_DIR, { recursive: true });
    }
    // Keep last 50 entries to keep LLM context clean
    const messagesToSave = state.messages ? state.messages.slice(-50) : [];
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
    fs.writeFileSync(MEMORY_FILE, JSON.stringify(dataToSave, null, 2), 'utf8');
  } catch (e) {
    console.error('[Memory] Failed to save memory bank:', e);
  }
}
