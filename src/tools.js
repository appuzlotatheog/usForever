import pathfinderPkg from 'mineflayer-pathfinder';
import pkgVec from 'vec3';
const { goals } = pathfinderPkg;
const { Vec3 } = pkgVec;
import { withTimeoutKey, withTimeout, sleep } from './util.js';
import { CONFIG } from './config.js';

// Tool tier ordering — higher index = better. Used to pick the best tool, not just the first.
const MATERIAL_TIER = { wooden: 0, golden: 1, stone: 2, iron: 3, diamond: 4, netherite: 5 };
function toolMaterial(itemName) {
  return Object.keys(MATERIAL_TIER).find(m => itemName.startsWith(m + '_'));
}

/**
 * Wraps an awaited pathfinder.goto so a hanging path rejects cleanly instead
 * of stalling the whole autonomy cycle. On timeout the pathfinder is stopped.
 */
async function safeGoto(bot, goal, key = 'pathfinder') {
  try {
    await withTimeoutKey(bot.pathfinder.goto(goal), key, `goto:${goal.constructor.name}`);
  } catch (e) {
    try { bot.pathfinder.stop(); } catch (_) {}
    if (e.message && e.message.startsWith('Timeout')) {
      throw new Error(`Pathfinding timed out: ${e.message}`);
    }
    throw e; // non-timeout errors propagate normally
  }
}

// Tool schema definitions for the AI Providers
export const toolDefinitions = [

  {
    name: 'follow_player',
    description: 'Uses pathfinder to navigate to and track a player.',
    parameters: {
      type: 'object',
      properties: {
        playerName: { type: 'string', description: 'The name of the player to follow.' }
      },
      required: ['playerName']
    }
  },
  {
    name: 'gather_resources',
    description: 'Uses collectblock to harvest items in the world.',
    parameters: {
      type: 'object',
      properties: {
        blockType: { type: 'string', description: 'The type of block to gather (e.g., "oak_log").' },
        quantity: { type: 'number', description: 'Number of items to gather.' }
      },
      required: ['blockType', 'quantity']
    }
  },
  {
    name: 'defend_player',
    description: 'Employs pvp to combat hostile mobs attacking the player.',
    parameters: {
      type: 'object',
      properties: {},
      required: []
    }
  },
  {
    name: 'deposit_into_nearest_chest',
    description: 'Locates, pathfinds to, opens, and stores items in a chest.',
    parameters: {
      type: 'object',
      properties: {
        itemName: { type: 'string', description: 'The item to deposit.' },
        quantity: { type: 'number', description: 'Amount to deposit.' }
      },
      required: ['itemName', 'quantity']
    }
  },
  {
    name: 'trade_with_villager',
    description: 'Interacts with the nearest villager and parses the merchant GUI grid.',
    parameters: {
      type: 'object',
      properties: {
        itemToBuy: { type: 'string', description: 'The item name to buy from the villager.' }
      },
      required: ['itemToBuy']
    }
  },
  {
    name: 'give_item_to_player',
    description: 'Walks to the requesting player and drops/tosses the specified quantity of an item to them.',
    parameters: {
      type: 'object',
      properties: {
        itemName: { type: 'string', description: 'The item name to give (e.g., "apple", "oak_log").' },
        quantity: { type: 'number', description: 'The quantity to give.' }
      },
      required: ['itemName', 'quantity']
    }
  },
  {
    name: 'explore_world',
    description: 'Moves to a coordinate in a given direction and distance. Use this to travel in a straight line to find new biomes or trees if your current location has none.',
    parameters: {
      type: 'object',
      properties: {
        direction: { type: 'string', description: 'Compass direction to explore (north, south, east, west, random). Default is random.' },
        distance: { type: 'number', description: 'Distance in blocks to travel (10 to 50). Default is random 15-25 blocks.' }
      },
      required: []
    }
  },
  {
    name: 'gather_and_craft_tools',
    description: 'Harvests logs, crafts planks/sticks/table, places table, and crafts stone tools.',
    parameters: {
      type: 'object',
      properties: {},
      required: []
    }
  },
  {
    name: 'hunt_for_food',
    description: 'Scans for nearby cows/pigs/chickens/sheep, hunts them, and collects the dropped meat.',
    parameters: {
      type: 'object',
      properties: {},
      required: []
    }
  },
  {
    name: 'remember_fact',
    description: 'Saves a semantic fact about the player or world (e.g. player preferences, coordinates) to the memory bank.',
    parameters: {
      type: 'object',
      properties: {
        fact: { type: 'string', description: 'The fact to remember.' }
      },
      required: ['fact']
    }
  },
  {
    name: 'set_next_intent',
    description: 'Updates your roadmap of next steps or intentions to keep track of plans.',
    parameters: {
      type: 'object',
      properties: {
        intent: { type: 'string', description: 'The description of what you plan to do next.' }
      },
      required: ['intent']
    }
  },
  {
    name: 'attack_target',
    description: 'Attacks and fights a specified target player or mob name.',
    parameters: {
      type: 'object',
      properties: {
        targetName: { type: 'string', description: 'The name of the player or mob type to attack (e.g. appuz_lota, zombie).' }
      },
      required: ['targetName']
    }
  },
  {
    name: 'stop_actions',
    description: 'Stops all ongoing actions, pathfinding movements, PvP combat, and follows immediately.',
    parameters: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'smelt_items',
    description: 'Places a furnace (crafts one if needed using 8 cobblestone), equips fuel, and smelts or cooks inputs (e.g. iron_ore, raw_beef) into outputs.',
    parameters: {
      type: 'object',
      properties: {
        inputItem: { type: 'string', description: 'The name of the item to smelt/cook (e.g. iron_ore, raw_beef).' },
        fuelItem: { type: 'string', description: 'The fuel to use (e.g. coal, charcoal, oak_planks).' },
        quantity: { type: 'integer', description: 'The count of items to smelt.' }
      },
      required: ['inputItem', 'fuelItem', 'quantity']
    }
  },
  {
    name: 'craft_item',
    description: 'Crafts a specified recipe using items in inventory. Uses crafting table if required.',
    parameters: {
      type: 'object',
      properties: {
        itemName: { type: 'string', description: 'The name of the item to craft (e.g. iron_pickaxe, furnace, torch, iron_chestplate).' },
        quantity: { type: 'integer', description: 'The amount to craft.' }
      },
      required: ['itemName', 'quantity']
    }
  },
  {
    name: 'tower_up',
    description: 'Towers or scaffolds up using blocks (dirt, cobblestone, stone) in your inventory to escape caves, ravines, or holes.',
    parameters: {
      type: 'object',
      properties: {
        height: { type: 'integer', description: 'The number of blocks to tower up.' }
      },
      required: ['height']
    }
  },
  {
    name: 'build_structure',
    description: 'Builds a pre-defined layout structure (e.g. starter_house) automatically around your position if you have the required blocks.',
    parameters: {
      type: 'object',
      properties: {
        structureType: { type: 'string', description: 'The type of structure to build (e.g. starter_house).' }
      },
      required: ['structureType']
    }
  },
  {
    name: 'mine_down',
    description: 'Digs a vertical shaft straight down or forward to go underground and expose ores/stone. Use this to reach iron/coal/diamonds when none are exposed on the surface. Requires a pickaxe.',
    parameters: {
      type: 'object',
      properties: {
        depth: { type: 'integer', description: 'How many blocks to dig (1-12).' }
      },
      required: ['depth']
    }
  },
  {
    name: 'store_excess_items',
    description: 'Places a chest (crafts one if you do not have it) and stores non-essential junk items (like dirt, extra cobblestone, rotten flesh, seeds) into it to free up inventory space.',
    parameters: {
      type: 'object',
      properties: {}
    }
  }
];

async function equipBestToolForBlock(bot, block) {
  if (!block) return;
  const tools = bot.inventory.items();
  const name = block.name.toLowerCase();

  let suffix = null;
  if (name.includes('wood') || name.includes('log') || name.includes('planks') || name.includes('chest') || name.includes('crafting_table')) {
    suffix = '_axe';
  } else if (name.includes('stone') || name.includes('cobblestone') || name.includes('ore') || name.includes('andesite') || name.includes('diorite') || name.includes('granite') || name.includes('furnace')) {
    suffix = '_pickaxe';
  } else if (name.includes('dirt') || name.includes('grass') || name.includes('sand') || name.includes('gravel') || name.includes('clay')) {
    suffix = '_shovel';
  }

  if (!suffix) {
    console.log(`[Tools] No specific tool for ${block.name}. Mining with bare hands/current item.`);
    return;
  }

  // Pick the highest-tier candidate with meaningful durability left.
  const candidates = tools
    .filter(t => t.name.endsWith(suffix) && (t.metadata === undefined || t.metadata === 0 || t.maxDurability === undefined || (t.maxDurability - t.metadata) > 4))
    .sort((a, b) => (MATERIAL_TIER[toolMaterial(b.name)] ?? -1) - (MATERIAL_TIER[toolMaterial(a.name)] ?? -1));

  const bestTool = candidates[0];
  if (bestTool) {
    console.log(`[Tools] Equipping best tool for ${block.name}: ${bestTool.name}`);
    await bot.equip(bestTool, 'hand');
  } else {
    console.log(`[Tools] No ${suffix.slice(1)} with usable durability for ${block.name}.`);
  }
}

/** Finds a safe solid block nearby with air above it to place a utility block (chest, furnace, table). */
function findSafePlacementBlock(bot) {
  const p = bot.entity.position.floored();
  // Check 8 adjacent spots
  const offsets = [
    [1, -1, 0], [-1, -1, 0], [0, -1, 1], [0, -1, -1],
    [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]
  ];
  for (const [dx, dy, dz] of offsets) {
    const base = bot.blockAt(p.offset(dx, dy, dz));
    const space = bot.blockAt(p.offset(dx, dy + 1, dz));
    // Base must be solid, space above must be air
    if (base && base.boundingBox === 'block' && space && space.name === 'air') {
      // Basic bounding box intersection check (bot width 0.6)
      const botPos = bot.entity.position;
      const spacePos = space.position;
      if (Math.abs(botPos.x - (spacePos.x + 0.5)) > 0.8 || Math.abs(botPos.z - (spacePos.z + 0.5)) > 0.8 || (botPos.y >= spacePos.y + 1 || botPos.y + 1.8 <= spacePos.y)) {
        return base;
      }
    }
  }
  return null;
}



function findTargetPlayer(bot, name) {
  if (!name) return null;
  const lowerName = name.toLowerCase();
  let target = bot.players[name];
  if (target && target.entity) return target.entity;

  const matchingKey = Object.keys(bot.players).find(k => k.toLowerCase().includes(lowerName));
  if (matchingKey) {
    target = bot.players[matchingKey];
    if (target && target.entity) return target.entity;
  }
  return null;
}

/**
 * Ores and many blocks are buried underground where collectBlock can't path to
 * them. This filters findBlocks results to only blocks that have at least one
 * adjacent air/cave_air face — i.e. actually reachable/exposed.
 */
function findExposedBlocks(bot, blockId, { maxDistance = 64, count = 4 } = {}) {
  const candidates = bot.findBlocks({ matching: blockId, maxDistance, count: count * 8 });
  const exposed = [];
  const faces = [new Vec3(1,0,0), new Vec3(-1,0,0), new Vec3(0,1,0), new Vec3(0,-1,0), new Vec3(0,0,1), new Vec3(0,0,-1)];
  for (const pos of candidates) {
    const targetBlock = bot.blockAt(pos);
    if (!targetBlock) continue;
    
    // Quick Math: Calculate exact break time
    const digTime = bot.digTime(targetBlock);
    // If it takes more than 5s (and isn't obsidian/wood which naturally take long), skip it!
    if (digTime > 5000 && !targetBlock.name.includes('log') && !targetBlock.name.includes('obsidian')) {
      continue; 
    }

    const isExposed = faces.some(f => {
      const n = bot.blockAt(pos.plus(f));
      return n && (n.name === 'air' || n.name === 'cave_air' || n.name === 'water');
    });
    
    if (isExposed) {
      exposed.push(pos);
      if (exposed.length >= count) break;
    }
  }
  return exposed;
}

/**
 * Strip-mine a short tunnel forward+down to expose underground ore veins. Used
 * as a fallback when no exposed ore is found. Returns the count actually dug.
 */
async function stripMineForOre(bot, oreId, oreName, maxDepth = 8) {
  const start = bot.entity.position.floored();
  let dug = 0;
  const faces = [new Vec3(0,-1,0), new Vec3(1,0,0), new Vec3(0,0,1), new Vec3(-1,0,0), new Vec3(0,0,-1)];

  for (let step = 0; step < maxDepth; step++) {
    // Dig the block in front at feet level to advance the tunnel
    const fwd = bot.entity.position.offset(0, 0, 0).floored();
    let advanced = false;
    for (const f of [new Vec3(1,0,0), new Vec3(0,0,1), new Vec3(-1,0,0), new Vec3(0,0,-1)]) {
      const target = bot.blockAt(fwd.plus(f));
      if (target && target.name !== 'air' && target.name !== 'cave_air') {
        await equipBestToolForBlock(bot, target);
        try { await withTimeoutKey(bot.dig(target), 'dig', `stripmine:${target.name}`); dug++; advanced = true; }
        catch (e) { /* give up on this face */ }
        break;
      }
    }

    // After digging, re-scan for exposed ore of the wanted type
    const found = findExposedBlocks(bot, oreId, { maxDistance: 8, count: 4 });
    if (found.length > 0) {
      console.log(`[Tools] Strip-mine exposed ${found.length} ${oreName} after ${dug} blocks dug.`);
      return { dug, exposed: found };
    }

    if (!advanced) {
      // Wall hit — also try digging down
      const below = bot.blockAt(bot.entity.position.offset(0, -1, 0).floored());
      if (below && below.name !== 'air' && below.name !== 'cave_air' && below.name !== 'bedrock') {
        await equipBestToolForBlock(bot, below);
        try { await withTimeoutKey(bot.dig(below), 'dig', `stripmine:down`); dug++; }
        catch (e) { break; }
      } else {
        break;
      }
    }
  }
  return { dug, exposed: [] };
}

export async function executeTool(bot, toolName, args, requestingPlayer) {
  // Stop any active pathfinding before starting a new action to prevent GoalChanged conflicts
  try { bot.pathfinder.stop(); } catch(e) {}
  bot.pathStartedAt = 0; // Reset watchdog timer
  await new Promise(r => setTimeout(r, 350));

  switch (toolName) {


    case 'follow_player': {
      const target = findTargetPlayer(bot, args.playerName);
      if (!target) throw new Error(`Player ${args.playerName} not found.`);
      bot.pathfinder.setGoal(new goals.GoalFollow(target, 2), true);
      return `Following player ${target.username || args.playerName}`;
    }

    // NOTE: deposit_into_nearest_chest, trade_with_villager, give_item_to_player
    // use safeGoto() below instead of raw bot.pathfinder.goto so a hanging path
    // rejects cleanly instead of stalling the whole autonomy cycle.

    case 'gather_resources': {
      const blockType = bot.registry.blocksByName[args.blockType];
      if (!blockType) throw new Error(`Unknown block type: ${args.blockType}`);

      const oreNames = ['coal_ore','iron_ore','copper_ore','gold_ore','redstone_ore','lapis_ore','diamond_ore','emerald_ore','deepslate_coal_ore','deepslate_iron_ore','deepslate_copper_ore','deepslate_gold_ore','deepslate_redstone_ore','deepslate_lapis_ore','deepslate_diamond_ore','deepslate_emerald_ore','nether_gold_ore','nether_quartz_ore','ancient_debris'];
      const isOre = oreNames.includes(args.blockType);
      const want = Math.max(1, Math.min(args.quantity || 1, 8));

      const beforeCount = bot.inventory.count(blockType.id);

      // 1) Prefer EXPOSED blocks (collectBlock can actually path to these).
      let blocks = findExposedBlocks(bot, blockType.id, { maxDistance: 32, count: want });

      // 2) Cobblestone/stone dig-down fallback (surface plains)
      if (blocks.length === 0 && (args.blockType === 'cobblestone' || args.blockType === 'stone')) {
        console.log('[Tools] No exposed stone found. Digging down to find stone...');
        const frontPos = bot.entity.position.offset(1, 0, 0).floored();
        for (let y = 0; y >= -4; y--) {
          const target = bot.blockAt(frontPos.offset(0, y, 0));
          if (target && target.name !== 'air' && target.name !== 'cave_air') {
            await equipBestToolForBlock(bot, target);
            try { await withTimeoutKey(bot.dig(target), 'dig', `dig:${target.name}`); }
            catch (e) { console.log(`[Tools] dig fallback failed: ${e.message}`); }
          }
        }
        blocks = findExposedBlocks(bot, blockType.id, { maxDistance: 8, count: want });
      }

      // 3) Ore strip-mine fallback: if no exposed ore, dig a tunnel to expose a vein.
      if (blocks.length === 0 && isOre) {
        // Pickaxes are required to actually harvest ore — bail early if missing.
        const hasPick = bot.inventory.items().some(i => i.name.endsWith('_pickaxe'));
        if (!hasPick) {
          throw new Error(`Need a pickaxe to mine ${args.blockType}. Craft one first (gather_and_craft_tools).`);
        }
        console.log(`[Tools] No exposed ${args.blockType}. Strip-mining to find a vein...`);
        const mine = await stripMineForOre(bot, blockType.id, args.blockType, 6);
        blocks = mine.exposed || [];
        if (blocks.length === 0) {
          // Still no vein found after mining — but we DID dig, so that's progress.
          // Don't hard-fail; tell the LLM to keep mining or try elsewhere.
          return `No exposed ${args.blockType} found yet, but dug ${mine.dug} blocks into stone. Keep mining or explore deeper (Y < 16 for diamond/gold/lapis, Y ~15 for iron).`;
        }
      }

      if (blocks.length === 0) return `No ${args.blockType} found nearby. Try exploring or mining down.`;

      const targets = blocks.map(pos => bot.blockAt(pos)).filter(b => b && b.name !== 'air');
      if (targets.length === 0) return `No ${args.blockType} found nearby.`;

      await equipBestToolForBlock(bot, targets[0]);
      const prevCanDig = bot.pathfinder.movements.canDig;
      try {
        bot.pathfinder.movements.canDig = true;
        await withTimeoutKey(bot.collectBlock.collect(targets), 'collectBlock', `collect:${args.blockType}`);
      } catch (e) {
        console.log(`[Tools] collectBlock interrupted: ${e.message}`);
        try { await withTimeout(bot.collectBlock.cancelTask(), 1000, 'cancelTask'); } catch (_) {}
      } finally {
        bot.pathfinder.movements.canDig = prevCanDig;
      }
      const afterCount = bot.inventory.count(blockType.id);
      const gained = Math.max(0, afterCount - beforeCount);
      if (gained === 0) {
        throw new Error(`Could not gather any ${args.blockType} (pathing/dig failed even when exposed). Try exploring to a new area.`);
      }
      const msg = gained < want
        ? `Gathered ${gained} of ${args.blockType} (wanted ${want}, ran out of nearby exposed blocks).`
        : `Gathered ${gained} of ${args.blockType}.`;
      return msg;
    }

    case 'defend_player': {
      let player = findTargetPlayer(bot, requestingPlayer);
      if (!player || player.username === bot.username) {
        player = bot.entity;
      }
      const filter = e => {
        if (!isHostileMob(e.name)) return false;
        return e.position.distanceTo(player.position) < 16;
      };
      const target = bot.nearestEntity(filter);
      if (target) {
        const weapon = bot.inventory.items().find(i => i.name.endsWith('_sword') || i.name.endsWith('_axe'));
        if (weapon) {
          await bot.equip(weapon, 'hand');
        }
        bot.pvp.attack(target);
        return 'Engaging hostile mob.';
      }
      return 'No hostile mobs nearby.';
    }

    case 'deposit_into_nearest_chest': {
      let chestBlock = bot.findBlock({ matching: bot.registry.blocksByName['chest'].id, maxDistance: 32 });
      if (!chestBlock) {
        const chestItem = bot.inventory.items().find(i => i.name === 'chest');
        if (chestItem) {
          const ref = findSafePlacementBlock(bot);
          if (ref) {
            await bot.equip(chestItem, 'hand');
            await bot.lookAt(ref.position.offset(0.5, 1, 0.5));
            await bot.placeBlock(ref, new Vec3(0, 1, 0));
            await sleep(500);
            chestBlock = bot.findBlock({ matching: bot.registry.blocksByName['chest'].id, maxDistance: 16 });
          }
        }
      }
      if (!chestBlock) throw new Error('No chest found nearby.');
      await safeGoto(bot, new goals.GoalGetToBlock(chestBlock.position.x, chestBlock.position.y, chestBlock.position.z));
      const chest = await bot.openContainer(chestBlock);
      const inventoryItem = bot.inventory.items().find(item => item.name === args.itemName);
      if (!inventoryItem) {
        chest.close();
        throw new Error(`Bot does not have any ${args.itemName} in inventory.`);
      }
      const quantityToDeposit = Math.min(inventoryItem.count, args.quantity);
      await chest.deposit(inventoryItem.type, null, quantityToDeposit);
      await chest.close();
      return `Deposited ${quantityToDeposit} ${args.itemName} into the chest.`;
    }

    case 'trade_with_villager': {
      const villager = bot.nearestEntity(e => e.name === 'villager' || e.name === 'Villager');
      if (!villager) throw new Error('No villager found nearby.');
      await safeGoto(bot, new goals.GoalFollow(villager, 1.5), 'pathfinder');
      const villagerWindow = await bot.openVillager(villager);
      if (!villagerWindow.trades || villagerWindow.trades.length === 0) {
        villagerWindow.close();
        return 'The villager has no active trades.';
      }
      const tradeIndex = villagerWindow.trades.findIndex(
        t => t.output.name === args.itemToBuy && !t.disabled
      );
      if (tradeIndex === -1) {
        const available = villagerWindow.trades.map(t => t.output.name).join(', ');
        villagerWindow.close();
        return `Villager does not offer ${args.itemToBuy}. Available trades: ${available}`;
      }
      await bot.trade(villagerWindow, tradeIndex, 1);
      villagerWindow.close();
      return `Successfully traded with villager for 1 ${args.itemToBuy}.`;
    }

    case 'give_item_to_player': {
      const target = findTargetPlayer(bot, args.playerName || requestingPlayer);
      if (!target) throw new Error(`Cannot find player "${args.playerName || requestingPlayer}" to give item to.`);

      const item = bot.inventory.items().find(i => i.name === args.itemName);
      if (!item) throw new Error(`I do not have any ${args.itemName} in my inventory.`);

      console.log(`[Tools] Pathfinding to player ${target.username} to give ${args.itemName}...`);
      await safeGoto(bot, new goals.GoalFollow(target, 2), 'pathfinder');

      bot.lookAt(target.position.offset(0, 1.6, 0));

      const countToToss = Math.min(item.count, args.quantity);

      await new Promise((resolve, reject) => {
        bot.toss(item.type, null, countToToss, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });

      return `Tossed ${countToToss} ${args.itemName} to player ${target.username}.`;
    }

    case 'attack_target': {
      let targetName = args.targetName.toLowerCase();
      if (targetName === 'me' || targetName === 'myself') {
        targetName = requestingPlayer.toLowerCase();
      }
      
      const entity = bot.nearestEntity(e => {
        if (!e) return false;
        if (e.username && e.username.toLowerCase().includes(targetName)) return true;
        if (e.name && e.name.toLowerCase().includes(targetName)) return true;
        return false;
      });
      if (!entity) {
        throw new Error(`Target "${args.targetName}" not found nearby.`);
      }
      
      const isHostile = isHostileMob(entity.name);
      const weapon = bot.inventory.items().find(i => i.name.endsWith('_sword') || i.name.endsWith('_axe'));
      if (weapon) {
        await bot.equip(weapon, 'hand');
      }
      
      bot.pvp.attack(entity);
      return `Initiated attack against target: ${entity.username || entity.name}`;
    }

    case 'stop_actions': {
      bot.pathfinder.setGoal(null);
      bot.pvp.stop();
      return "Stopped all ongoing actions, pathfinding, and combat.";
    }

    case 'smelt_items': {
      const registry = bot.registry;
      const input = bot.inventory.items().find(i => i.name === args.inputItem);
      const fuel = bot.inventory.items().find(i => i.name === args.fuelItem);
      if (!input) throw new Error(`You do not have any ${args.inputItem} in your inventory.`);
      if (!fuel) throw new Error(`You do not have any ${args.fuelItem} in your inventory.`);
      
      let furnaceBlock = bot.findBlock({ matching: registry.blocksByName['furnace'].id, maxDistance: 8 });
      if (!furnaceBlock) {
        let furnaceItem = bot.inventory.items().find(i => i.name === 'furnace');
        if (!furnaceItem) {
          console.log('[Tools] No furnace. Crafting one...');
          const tableBlock = bot.findBlock({ matching: registry.blocksByName['crafting_table'].id, maxDistance: 16 });
          const recipe = bot.recipesFor(registry.itemsByName['furnace'].id, null, 1, tableBlock)[0];
          if (!recipe) throw new Error('Cannot craft a furnace. You need 8 cobblestone. Call gather_resources for cobblestone first.');
          await bot.craft(recipe, 1, tableBlock);
          furnaceItem = bot.inventory.items().find(i => i.name === 'furnace');
        }
        
        if (furnaceItem) {
          const referenceBlock = findSafePlacementBlock(bot);
          if (!referenceBlock) {
            throw new Error('Could not find a solid, open block nearby to place the furnace.');
          }
          await bot.equip(furnaceItem, 'hand');
          await bot.lookAt(referenceBlock.position.offset(0.5, 1, 0.5));
          await bot.placeBlock(referenceBlock, new Vec3(0, 1, 0));
        }
        furnaceBlock = bot.findBlock({ matching: registry.blocksByName['furnace'].id, maxDistance: 8 });
      }
      
      if (!furnaceBlock) throw new Error('Could not find or place a furnace.');

      await safeGoto(bot, new goals.GoalFollow(furnaceBlock, 1.5), 'pathfinder');
      const furnace = await bot.openFurnace(furnaceBlock);

      const countToSmelt = Math.min(input.count, args.quantity);
      console.log(`[Tools] Smelting ${countToSmelt} ${args.inputItem} using ${args.fuelItem}...`);
      await furnace.putFuel(fuel.type, null, Math.min(fuel.count, Math.ceil(countToSmelt / 8)));
      await furnace.putInput(input.type, null, countToSmelt);

      let waitTime = 0;
      const smeltCap = Math.ceil(CONFIG.timeouts.smelt / 1000);
      while (furnace.inputItem() && waitTime < smeltCap) {
        await sleep(1000);
        waitTime++;
      }

      const output = furnace.outputItem();
      if (output) {
        await furnace.takeOutput();
      }
      furnace.close();
      return `Smelting done for ${countToSmelt} ${args.inputItem} (waited ${waitTime}s${furnace.inputItem() ? ', some left cooking' : ''}).`;
    }

    case 'store_excess_items': {
      const registry = bot.registry;
      
      // 1. Ensure we have a chest
      let chestItem = bot.inventory.items().find(i => i.name === 'chest');
      if (!chestItem) {
        // craft chest
        const tableBlock = bot.findBlock({ matching: registry.blocksByName['crafting_table'].id, maxDistance: 16 });
        const recipe = bot.recipesFor(registry.itemsByName['chest'].id, null, 1, tableBlock)[0];
        if (!recipe) {
          throw new Error('Cannot craft a chest. You need 8 planks. Gather wood first.');
        }
        await bot.craft(recipe, 1, tableBlock);
        chestItem = bot.inventory.items().find(i => i.name === 'chest');
      }
      
      if (!chestItem) throw new Error('Failed to craft or find chest in inventory.');

      // 2. Find a place to put it
      let chestBlock = bot.findBlock({ matching: registry.blocksByName['chest'].id, maxDistance: 16 });
      if (!chestBlock) {
        const ref = findSafePlacementBlock(bot);
        if (ref) {
          await bot.equip(chestItem, 'hand');
          await bot.lookAt(ref.position.offset(0.5, 1, 0.5));
          await bot.placeBlock(ref, new Vec3(0, 1, 0));
        }
        await sleep(500);
        chestBlock = bot.findBlock({ matching: registry.blocksByName['chest'].id, maxDistance: 16 });
      }

      if (!chestBlock) throw new Error('Could not find a place to put the chest.');

      // 3. Deposit junk
      await safeGoto(bot, new goals.GoalFollow(chestBlock, 1.5), 'pathfinder');
      const chestWindow = await bot.openContainer(chestBlock);
      
      const junkItems = bot.inventory.items().filter(i => 
        ['dirt', 'cobblestone', 'rotten_flesh', 'spider_eye', 'bone', 'wheat_seeds', 'gravel', 'andesite', 'diorite', 'granite', 'tuff', 'calcite', 'dandelion', 'poppy', 'seagrass', 'kelp'].includes(i.name)
      );
      
      let deposited = 0;
      for (const item of junkItems) {
        // leave some cobble if we want, but storing it all is fine
        try {
          await chestWindow.deposit(item.type, null, item.count);
          deposited++;
          await sleep(300);
        } catch (e) {}
      }
      
      await chestWindow.close();
      return deposited > 0 ? `Placed chest and deposited ${deposited} stacks of junk items.` : `Placed chest, but had no specific junk items to deposit.`;
    }

    case 'craft_item': {
      const registry = bot.registry;
      const itemDef = registry.itemsByName[args.itemName];
      if (!itemDef) throw new Error(`Unknown item name: ${args.itemName}`);
      
      let tableBlock = bot.findBlock({ matching: registry.blocksByName['crafting_table'].id, maxDistance: 16 });
      
      // Try without table first (2x2 recipes like planks, sticks)
      let recipes = bot.recipesFor(itemDef.id, null, 1, tableBlock);
      
      // If no recipes found and no table placed, try placing one from inventory
      if (recipes.length === 0 && !tableBlock) {
        const tableItem = bot.inventory.items().find(i => i.name === 'crafting_table');
        if (tableItem) {
          console.log('[Tools] No crafting table nearby. Placing one from inventory...');
          bot.setControlState('back', true);
          await new Promise(r => setTimeout(r, 250));
          bot.setControlState('back', false);
          
          const refBlock = bot.blockAt(bot.entity.position.offset(1, -1, 0).floored());
          if (refBlock) {
            const above = bot.blockAt(refBlock.position.plus(new Vec3(0, 1, 0)));
            if (above && above.name !== 'air' && above.name !== 'cave_air') {
              await bot.lookAt(above.position.offset(0.5, 0.5, 0.5));
              await bot.dig(above);
            }
            await bot.equip(tableItem, 'hand');
            await bot.lookAt(refBlock.position.offset(0.5, 1, 0.5));
            try {
              await bot.placeBlock(refBlock, new Vec3(0, 1, 0));
            } catch (e) {
              console.log('[Tools] Table placement failed, trying under bot...');
              const under = bot.blockAt(bot.entity.position.offset(0, -1, 0).floored());
              if (under) {
                const tableItem2 = bot.inventory.items().find(i => i.name === 'crafting_table');
                if (tableItem2) {
                  await bot.equip(tableItem2, 'hand');
                  await bot.lookAt(under.position.offset(0.5, 1, 0.5));
                  await bot.placeBlock(under, new Vec3(0, 1, 0));
                }
              }
            }
          }
          tableBlock = bot.findBlock({ matching: registry.blocksByName['crafting_table'].id, maxDistance: 8 });
          recipes = bot.recipesFor(itemDef.id, null, 1, tableBlock);
        }
      }
      
      if (recipes.length === 0) {
        throw new Error(`Cannot craft ${args.itemName}. Check if you have the required materials in your inventory.`);
      }
      
      console.log(`[Tools] Crafting ${args.quantity}x ${args.itemName}...`);
      const beforeCount = bot.inventory.count(itemDef.id);

      try {
        await withTimeoutKey(bot.craft(recipes[0], args.quantity, tableBlock), 'craft', `craft:${args.itemName}`);
        return `Successfully crafted ${args.quantity} ${args.itemName}.`;
      } catch (err) {
        if (err.message && err.message.startsWith('Timeout')) {
          throw err; // let the cycle's failure handling see the timeout
        }
        const afterCount = bot.inventory.count(itemDef.id);
        const diff = afterCount - beforeCount;
        if (diff > 0) {
          return `Successfully crafted ${diff} ${args.itemName} (wanted ${args.quantity}, but ran out of ingredients).`;
        }
        throw new Error(`Failed to craft ${args.itemName}: ${err.message}`);
      }
    }

    case 'tower_up': {
      const height = args.height || 3;
      
      const scaffoldNames = ['dirt', 'cobblestone', 'stone', 'andesite', 'diorite', 'granite', 'netherrack', 'sand', 'gravel'];
      const scaffold = bot.inventory.items().find(i => scaffoldNames.includes(i.name) || i.name.endsWith('_planks'));
      if (!scaffold) {
        throw new Error('You do not have any blocks (dirt, cobblestone, etc.) to use as scaffolding.');
      }
      
      console.log(`[Tools] Towering up by ${height} blocks using ${scaffold.name}...`);
      let towersSucceeded = 0;
      
      for (let i = 0; i < height; i++) {
        const currentScaffold = bot.inventory.items().find(item => item.name === scaffold.name);
        if (!currentScaffold) break;
        
        await bot.equip(currentScaffold, 'hand');
        
        const underPos = bot.entity.position.offset(0, -1, 0).floored();
        const referenceBlock = bot.blockAt(underPos);
        if (!referenceBlock) break;
        
        await bot.lookAt(referenceBlock.position.offset(0.5, 1, 0.5));
        
        bot.setControlState('jump', true);
        await new Promise(r => setTimeout(r, 120));
        
        try {
          await bot.placeBlock(referenceBlock, new Vec3(0, 1, 0));
          towersSucceeded++;
        } catch (err) {
          console.log('[Tools] Towering block placement failed: ' + err.message);
        }
        
        bot.setControlState('jump', false);
        await new Promise(r => setTimeout(r, 200));
      }
      
      return `Successfully towered up by ${towersSucceeded} blocks.`;
    }

    case 'mine_down': {
      // Dig a vertical shaft straight down to reach underground ores/stone.
      // A staircase-ish dig: also clears the block above so the bot can descend.
      const depth = Math.max(1, Math.min(args.depth || 3, 12));

      const hasPick = bot.inventory.items().some(i => i.name.endsWith('_pickaxe'));
      if (!hasPick) {
        throw new Error('Need a pickaxe to mine down. Craft one first (gather_and_craft_tools).');
      }

      console.log(`[Tools] Mining down ${depth} blocks...`);
      const oresFound = [];
      const oreSet = new Set(['coal_ore','iron_ore','copper_ore','gold_ore','redstone_ore','lapis_ore','diamond_ore','emerald_ore','nether_gold_ore','nether_quartz_ore','ancient_debris']);

      let dug = 0;
      for (let i = 0; i < depth; i++) {
        const belowPos = bot.entity.position.offset(0, -1, 0).floored();
        const below = bot.blockAt(belowPos);
        if (!below || below.name === 'air' || below.name === 'cave_air') {
          // Nothing below — probably a cavern. Stop to avoid falling.
          console.log('[Tools] Hit air below (cavern). Stopping descent.');
          break;
        }
        if (below.name === 'bedrock') {
          console.log('[Tools] Hit bedrock. Cannot dig deeper.');
          break;
        }

        // Scan this level for any adjacent ore before digging (for the report).
        const faces = [new Vec3(1,0,0), new Vec3(-1,0,0), new Vec3(0,0,1), new Vec3(0,0,-1), new Vec3(0,0,0)];
        for (const f of faces) {
          const nb = bot.blockAt(belowPos.plus(f));
          if (nb && oreSet.has(nb.name)) oresFound.push(nb.name);
        }

        await equipBestToolForBlock(bot, below);
        try {
          await withTimeoutKey(bot.dig(below), 'dig', `minedown:${below.name}`);
          dug++;
        } catch (e) {
          console.log(`[Tools] mine_down dig failed: ${e.message}`);
          break;
        }

        // Descend into the cleared hole (the bot falls in naturally once the
        // floor is gone; a short wait lets physics settle).
        await sleep(300);
      }

      const unique = [...new Set(oresFound)];
      const oreNote = unique.length > 0
        ? ` Spotted ore nearby: ${unique.join(', ')}.`
        : '';
      if (dug === 0) {
        return `Could not dig down (hit bedrock or cavern). Current Y: ${Math.round(bot.entity.position.y)}.`;
      }
      return `Mined down ${dug} blocks (now at Y:${Math.round(bot.entity.position.y)}).${oreNote}`;
    }

    case 'build_structure': {
      if (args.structureType !== 'starter_house') {
        throw new Error(`Unknown structure type: ${args.structureType}`);
      }

      // Find the best building block we have the most of
      const buildableBlocks = bot.inventory.items().filter(i => {
        const n = i.name;
        return n.endsWith('_planks') || n === 'cobblestone' || n === 'dirt' || 
               n === 'stone' || n.endsWith('_log') || n.endsWith('_stem') || n === 'oak_wood' || n === 'sandstone';
      }).sort((a, b) => b.count - a.count);
      
      if (buildableBlocks.length === 0 || buildableBlocks[0].count < 10) {
        throw new Error(`Need at least 10 building blocks. Best block: ${buildableBlocks[0]?.name || 'none'} (${buildableBlocks[0]?.count || 0}).`);
      }
      
      const mainBlock = buildableBlocks[0];
      console.log(`[Tools] Building starter house with ${mainBlock.name} (${mainBlock.count} available)...`);
      
      const startPos = bot.entity.position.offset(2, 0, 0).floored();
      const placements = [];
      
      // Walls (5x5 outline, 3 blocks high)
      for (let y = 0; y < 3; y++) {
        for (let x = 0; x < 5; x++) {
          for (let z = 0; z < 5; z++) {
            const isWall = x === 0 || x === 4 || z === 0 || z === 4;
            const isDoorSpace = (x === 2 && z === 4 && y <= 1);
            
            if (isWall && !isDoorSpace) {
              placements.push({ relX: x, relY: y, relZ: z });
            }
          }
        }
      }
      
      // Roof (5x5 flat)
      for (let x = 0; x < 5; x++) {
        for (let z = 0; z < 5; z++) {
          placements.push({ relX: x, relY: 3, relZ: z });
        }
      }
      
      let blocksPlaced = 0;
      for (const p of placements) {
        const targetPos = startPos.offset(p.relX, p.relY, p.relZ);
        const currentBlock = bot.blockAt(targetPos);
        
        // Skip if block is already solid
        if (currentBlock && currentBlock.name !== 'air' && currentBlock.name !== 'cave_air' && 
            currentBlock.name !== 'water' && currentBlock.name !== 'tall_grass' && 
            currentBlock.name !== 'short_grass' && !currentBlock.name.includes('flower')) {
          continue;
        }
        
        // Clear grass/flowers
        if (currentBlock && (currentBlock.name === 'tall_grass' || currentBlock.name === 'short_grass' || currentBlock.name.includes('flower'))) {
          try {
            await bot.dig(currentBlock);
          } catch (e) {}
        }
        
        // Find a solid adjacent block to place against
        let refBlock = null;
        let faceVector = null;
        
        const directions = [
          { dir: new Vec3(0, -1, 0), face: new Vec3(0, 1, 0) },
          { dir: new Vec3(1, 0, 0), face: new Vec3(-1, 0, 0) },
          { dir: new Vec3(-1, 0, 0), face: new Vec3(1, 0, 0) },
          { dir: new Vec3(0, 0, 1), face: new Vec3(0, 0, -1) },
          { dir: new Vec3(0, 0, -1), face: new Vec3(0, 0, 1) },
          { dir: new Vec3(0, 1, 0), face: new Vec3(0, -1, 0) }
        ];
        
        for (const d of directions) {
          const checkBlock = bot.blockAt(targetPos.plus(d.dir));
          if (checkBlock && checkBlock.name !== 'air' && checkBlock.name !== 'cave_air' && 
              checkBlock.name !== 'water' && checkBlock.name !== 'lava') {
            refBlock = checkBlock;
            faceVector = d.face;
            break;
          }
        }
        
        if (!refBlock) continue;
        
        // Re-find the building block from inventory each time (count changes)
        const item = bot.inventory.items().find(i => i.name === mainBlock.name);
        if (!item) {
          console.log(`[Tools] Ran out of ${mainBlock.name} after ${blocksPlaced} blocks.`);
          break;
        }
        
        // Walk close enough to place
        const dist = bot.entity.position.distanceTo(targetPos);
        if (dist > 4) {
          try {
            await safeGoto(bot, new goals.GoalNear(targetPos.x, targetPos.y, targetPos.z, 3));
          } catch (e) {}
        }

        await bot.equip(item, 'hand');
        await bot.lookAt(refBlock.position.offset(0.5, 0.5, 0.5));

        try {
          await withTimeoutKey(bot.placeBlock(refBlock, faceVector), 'placeBlock', `place:${targetPos.x},${targetPos.y},${targetPos.z}`);
          blocksPlaced++;
          await sleep(100);
        } catch (err) {
          console.log(`[Tools] Placement failed at ${targetPos}: ${err.message}`);
        }
      }
      
      return `Built ${args.structureType}! Placed ${blocksPlaced} blocks using ${mainBlock.name}.`;
    }

    case 'explore_world': {
      const dist = Number(args.distance) || (15 + Math.random() * 10);
      
      let angle;
      const dir = (args.direction || 'random').toLowerCase();
      if (dir === 'north') {
        angle = -Math.PI / 2; // -Z
      } else if (dir === 'south') {
        angle = Math.PI / 2;  // +Z
      } else if (dir === 'east') {
        angle = 0;            // +X
      } else if (dir === 'west') {
        angle = Math.PI;      // -X
      } else {
        angle = Math.random() * Math.PI * 2;
      }

      const x = bot.entity.position.x + Math.cos(angle) * dist;
      const z = bot.entity.position.z + Math.sin(angle) * dist;
      
      console.log(`[Tools] Exploring to nearby location (dir: ${dir}, dist: ${Math.round(dist)}): X: ${Math.round(x)}, Z: ${Math.round(z)}`);

      const startPos = bot.entity.position.clone();
      let pathError = null;

      // Dynamically scale timeout to prevent false timeout triggers on longer travels
      const timeoutMs = Math.max(15000, dist * 500); // 500ms per block, min 15s
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('Explore timeout')), timeoutMs));
      try {
        await Promise.race([
          bot.pathfinder.goto(new goals.GoalNearXZ(x, z, 3)),
          timeout
        ]);
      } catch (e) {
        pathError = e;
        try { bot.pathfinder.stop(); } catch (_) {}

        if (bot.isFleeing) {
          return "Exploration interrupted by fleeing.";
        }

        console.log(`[Tools] Pathfinder failed for explore. A* could not find a path. Falling back to directional scout...`);
        await bot.look(angle, 0, true);
        bot.setControlState('forward', true);
        bot.setControlState('sprint', true);
        bot.setControlState('jump', true);
        await sleep(Math.min(timeoutMs, 5000)); // Scout forward for max 5 seconds
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        bot.setControlState('jump', false);
      }

      return `Explored towards X: ${Math.round(x)}, Z: ${Math.round(z)}. Current position: X: ${Math.round(bot.entity.position.x)}, Z: ${Math.round(bot.entity.position.z)}`;
    }

    case 'gather_and_craft_tools': {
      const registry = bot.registry;

      const isLog = (name) => name.endsWith('_log') || name.endsWith('_stem');
      let logs = bot.inventory.items().find(i => isLog(i.name));
      let planks = bot.inventory.items().find(i => i.name.endsWith('_planks'));
      let sticks = bot.inventory.items().find(i => i.name === 'stick');
      let craftingTable = bot.inventory.items().find(i => i.name === 'crafting_table');
      let pickaxe = bot.inventory.items().find(i => i.name === 'wooden_pickaxe' || i.name === 'stone_pickaxe');
      let tableBlock = bot.findBlock({ matching: registry.blocksByName['crafting_table'].id, maxDistance: 8 });

      // 1. Gather Wood Logs if we lack wood entirely or have insufficient planks
      const neededPlanks = (craftingTable || tableBlock) ? 3 : 7;
      const currentPlanks = (planks ? planks.count : 0) + (logs ? logs.count * 4 : 0);

      if (currentPlanks < neededPlanks && !pickaxe) {
        console.log(`[Tools] Wood supplies low (${currentPlanks}/${neededPlanks} planks equivalent). Harvesting logs...`);
        
        // Scan registry dynamically for all block types ending with _log or _stem
        const logBlockIds = Object.keys(registry.blocksByName)
          .filter(name => name.endsWith('_log') || name.endsWith('_stem'))
          .map(name => registry.blocksByName[name].id);

        if (logBlockIds.length === 0) throw new Error('No wood logs or stems registered in game registry.');

        let blocks = bot.findBlocks({ matching: logBlockIds, maxDistance: 64, count: 5 });
        if (blocks.length === 0) {
          console.log('[Tools] No trees in sight. Executing directional scout...');
          const angle = Math.random() * Math.PI * 2;
          await bot.look(angle, 0, true);
          bot.setControlState('forward', true);
          bot.setControlState('sprint', true);
          bot.setControlState('jump', true);

          for (let step = 0; step < 10; step++) {
            await sleep(1000);
            if (bot.isFleeing) break;

            // Re-scan while walking
            blocks = bot.findBlocks({ matching: logBlockIds, maxDistance: 64, count: 5 });
            if (blocks.length > 0) {
              console.log('[Tools] Found trees while scouting!');
              break;
            }
          }

          bot.setControlState('forward', false);
          bot.setControlState('sprint', false);
          bot.setControlState('jump', false);
        }

        if (blocks.length === 0) {
          await sleep(2000); // Prevent ultra-fast FSM spam
          throw new Error('No logs or stems found nearby, even after scouting in a random direction.');
        }

        let targets = blocks.map(pos => bot.blockAt(pos)).filter(Boolean);
        // Quick Math: calculate breaking times to avoid unbreakable blocks
        targets = targets.filter(block => {
          const time = bot.digTime(block);
          return time < 10000; // Skip if it takes more than 10 seconds to break
        });

        if (targets.length === 0) {
           throw new Error('Found trees, but calculating breaking time shows they take too long to mine.');
        }

        if (targets.length > 0) {
          await equipBestToolForBlock(bot, targets[0]);
        }
        const prevCanDig = bot.pathfinder.movements.canDig;
        try {
          bot.pathfinder.movements.canDig = true;
          await withTimeoutKey(bot.collectBlock.collect(targets), 'collectBlock', 'collect:logs');
        } catch (e) {
          console.log(`[Tools] log harvest interrupted: ${e.message}`);
          try { await withTimeout(bot.collectBlock.cancelTask(), 1000, 'cancelTask'); } catch (_) {}
        } finally {
          bot.pathfinder.movements.canDig = prevCanDig;
        }
        logs = bot.inventory.items().find(i => isLog(i.name));
      }

      // 2. Craft Planks (Need logs)
      if (logs && (!planks || planks.count < 8) && !pickaxe) {
        console.log('[Tools] Crafting logs into planks...');
        const plankName = logs.name.endsWith('_log')
          ? logs.name.replace('_log', '_planks')
          : logs.name.replace('_stem', '_planks');
        const recipe = bot.recipesFor(registry.itemsByName[plankName].id, null, 1, null)[0];
        if (recipe) {
          await withTimeoutKey(bot.craft(recipe, Math.max(1, logs.count), null), 'craft', 'craft:planks');
        }
        planks = bot.inventory.items().find(i => i.name.endsWith('_planks'));
      }

      // 3. Craft Sticks (Need planks)
      if (planks && (!sticks || sticks.count < 4) && !pickaxe) {
        console.log('[Tools] Crafting sticks...');
        const recipe = bot.recipesFor(registry.itemsByName['stick'].id, null, 1, null)[0];
        if (recipe) {
          await withTimeoutKey(bot.craft(recipe, 2, null), 'craft', 'craft:sticks'); // Craft 2 batches (8 sticks)
        }
        sticks = bot.inventory.items().find(i => i.name === 'stick');
      }

      // 4. Craft Crafting Table (Need planks)
      if (planks && planks.count >= 4 && !craftingTable && !pickaxe) {
        tableBlock = bot.findBlock({ matching: registry.blocksByName['crafting_table'].id, maxDistance: 16 });
        if (!tableBlock) {
          console.log('[Tools] Crafting a crafting table...');
          const recipe = bot.recipesFor(registry.itemsByName['crafting_table'].id, null, 1, null)[0];
          if (recipe) {
            await withTimeoutKey(bot.craft(recipe, 1, null), 'craft', 'craft:table');
          }
          craftingTable = bot.inventory.items().find(i => i.name === 'crafting_table');
        }
      }

      // 5. Place Crafting Table
      tableBlock = bot.findBlock({ matching: registry.blocksByName['crafting_table'].id, maxDistance: 8 });
      if (!tableBlock && craftingTable && !pickaxe) {
        console.log('[Tools] Moving back and placing crafting table...');
        bot.setControlState('back', true);
        await sleep(250);
        bot.setControlState('back', false);

        const referenceBlock = bot.blockAt(bot.entity.position.offset(1, -1, 0).floored());
        if (referenceBlock) {
          const targetPos = referenceBlock.position.plus(new Vec3(0, 1, 0));
          const targetBlock = bot.blockAt(targetPos);

          // Clear grass/flowers occupying the block space
          if (targetBlock && targetBlock.name !== 'air' && targetBlock.name !== 'cave_air' && targetBlock.name !== 'water' && targetBlock.name !== 'lava') {
            console.log(`[Tools] Target block space is occupied by ${targetBlock.name}. Digging to clear...`);
            await bot.lookAt(targetBlock.position.offset(0.5, 0.5, 0.5));
            try { await withTimeoutKey(bot.dig(targetBlock), 'dig', 'dig:clear'); }
            catch (e) { console.log(`[Tools] clear failed: ${e.message}`); }
          }

          console.log(`[Tools] Looking at placement reference block: ${referenceBlock.position}`);
          await bot.equip(craftingTable, 'hand');
          await bot.lookAt(referenceBlock.position.offset(0.5, 1, 0.5));

          try {
            await withTimeoutKey(bot.placeBlock(referenceBlock, new Vec3(0, 1, 0)), 'placeBlock', 'place:table');
          } catch (err) {
            console.log('[Tools] Failed placing adjacent. Trying ground block under us...');
            const underBlock = bot.blockAt(bot.entity.position.offset(0, -1, 0).floored());
            if (underBlock) {
              const underTargetBlock = bot.blockAt(underBlock.position.plus(new Vec3(0, 1, 0)));
              if (underTargetBlock && underTargetBlock.name !== 'air' && underTargetBlock.name !== 'cave_air' && underTargetBlock.name !== 'water' && underTargetBlock.name !== 'lava') {
                await bot.lookAt(underTargetBlock.position.offset(0.5, 0.5, 0.5));
                try { await withTimeoutKey(bot.dig(underTargetBlock), 'dig', 'dig:clear2'); } catch (e) {}
              }
              await bot.equip(craftingTable, 'hand');
              await bot.lookAt(underBlock.position.offset(0.5, 1, 0.5));
              try { await withTimeoutKey(bot.placeBlock(underBlock, new Vec3(0, 1, 0)), 'placeBlock', 'place:table2'); } catch (e) {}
            }
          }
        }
      }
      // Refresh inventory items to avoid stale cache counts
      planks = bot.inventory.items().find(i => i.name.endsWith('_planks'));
      sticks = bot.inventory.items().find(i => i.name === 'stick');
      craftingTable = bot.inventory.items().find(i => i.name === 'crafting_table');
      if (!tableBlock) {
        tableBlock = bot.findBlock({ matching: registry.blocksByName['crafting_table'].id, maxDistance: 8 });
      }

      // 6. Craft Wooden Pickaxe
      if (!pickaxe && planks && sticks && tableBlock) {
        console.log('[Tools] Crafting wooden pickaxe...');
        const recipe = bot.recipesFor(registry.itemsByName['wooden_pickaxe'].id, null, 1, tableBlock)[0];
        if (recipe) {
          await withTimeoutKey(bot.craft(recipe, 1, tableBlock), 'craft', 'craft:woodpick');
          pickaxe = bot.inventory.items().find(i => i.name === 'wooden_pickaxe');
        }
      }

      // 7. Upgrade to Stone Pickaxe
      if (pickaxe && pickaxe.name === 'wooden_pickaxe') {
        console.log('[Tools] Wooden pickaxe equipped. Harvesting stone...');
        const stoneId = registry.blocksByName['stone'].id;
        const stoneBlocks = bot.findBlocks({ matching: stoneId, maxDistance: 32, count: 3 });
        if (stoneBlocks.length > 0) {
          await bot.equip(pickaxe, 'hand');
          const targets = stoneBlocks.map(pos => bot.blockAt(pos));
          const prevCanDig = bot.pathfinder.movements.canDig;
          try {
            bot.pathfinder.movements.canDig = true;
            await withTimeoutKey(bot.collectBlock.collect(targets), 'collectBlock', 'collect:stone');
          } catch (e) {
            console.log(`[Tools] stone harvest interrupted: ${e.message}`);
            try { await withTimeout(bot.collectBlock.cancelTask(), 1000, 'cancelTask'); } catch (_) {}
          } finally {
            bot.pathfinder.movements.canDig = prevCanDig;
          }

          if (!tableBlock) {
            tableBlock = bot.findBlock({ matching: registry.blocksByName['crafting_table'].id, maxDistance: 16 });
          }
          const cobble = bot.inventory.items().find(i => i.name === 'cobblestone');
          if (cobble && cobble.count >= 3 && sticks && tableBlock) {
            const recipe = bot.recipesFor(registry.itemsByName['stone_pickaxe'].id, null, 1, tableBlock)[0];
            if (recipe) {
              await withTimeoutKey(bot.craft(recipe, 1, tableBlock), 'craft', 'craft:stonepick');
              return "Successfully upgraded to Stone Pickaxe!";
            }
          }
        }
      }

      return "Completed tool crafting checks. Current tools: " + (pickaxe ? pickaxe.name : "None");
    }

    case 'hunt_for_food': {
      const edibleAnimals = ['cow', 'pig', 'chicken', 'sheep', 'rabbit'];
      const targetAnimal = bot.nearestEntity(e => {
        return e.type === 'mob' && edibleAnimals.includes(e.name?.toLowerCase());
      });

      if (!targetAnimal) {
        return "No edible animals found nearby to hunt.";
      }

      console.log(`[Tools] Hunting nearest animal: ${targetAnimal.name}`);
      const sword = bot.inventory.items().find(i => i.name.endsWith('_sword'));
      if (sword) {
        await bot.equip(sword, 'hand');
      }

      // Chase and attack the animal (with pathing timeout so we don't chase forever)
      try {
        await safeGoto(bot, new goals.GoalFollow(targetAnimal, 2), 'hunt');
      } catch (e) {
        console.log(`[Tools] hunt chase timed out: ${e.message}`);
      }
      bot.pvp.attack(targetAnimal);

      let checkCount = 0;
      const huntCap = Math.ceil(CONFIG.timeouts.hunt / 500);
      while (targetAnimal.isValid && checkCount < huntCap) {
        await sleep(500);
        checkCount++;
      }

      bot.pvp.stop();

      // Walk to where the animal died to pick up drops
      console.log(`[Tools] Collecting food drops...`);
      await sleep(500);

      const droppedItems = Object.values(bot.entities).filter(e => {
        return e.type === 'object' && bot.entity.position.distanceTo(e.position) < 16;
      });

      for (const drop of droppedItems) {
        try {
          await withTimeoutKey(bot.pathfinder.goto(new goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, 1)), 'hunt', 'goto:drop');
        } catch (err) {
          // ignore path errors
        }
      }

      return `Hunted ${targetAnimal.name}. Collected nearby drops.`;
    }

    case 'remember_fact': {
      const memory = loadMemory();
      if (!memory.semantic) memory.semantic = [];
      if (!memory.semantic.includes(args.fact)) {
        memory.semantic.push(args.fact);
        saveMemory(memory);
      }
      return `Saved to semantic memory: "${args.fact}"`;
    }

    case 'set_next_intent': {
      const memory = loadMemory();
      memory.nextIntent = args.intent;
      saveMemory(memory);
      return `Updated next intent roadmap to: "${args.intent}"`;
    }

    default:
      throw new Error(`Tool ${toolName} not implemented.`);
  }
}
