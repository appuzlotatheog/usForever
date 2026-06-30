import { executeTool } from './tools.js';

/**
 * LocalSurvivalEngine FSM.
 * Runs on every physics tick (20 TPS) for smooth movement, combat, and logic.
 */
export class LocalSurvivalEngine {
  constructor(bot) {
    this.bot = bot;
    this.state = 'IDLE'; // IDLE, TASK, COMBAT, FLEE, OVERRIDE
    
    // Task state
    this.currentTask = null; // Promise for long-running tools
    this.taskName = null;
    this.taskActive = false; // Is a tool running?

    // Combat state
    this.targetEntity = null;
    
    // Throttles
    this.ticks = 0;
    
    // User override
    this.overrideGoal = null;
    this.overridePlayer = null;
  }

  async tick() {
    if (!this.bot.entity) return;
    this.ticks++;

    // --- High-Priority Interruption: User Override ---
    if (this.overrideGoal && this.state !== 'OVERRIDE') {
      this.cancelCurrentTask();
      this.state = 'OVERRIDE';
      this.executeOverride();
      return;
    }

    // --- State Machine ---
    switch (this.state) {
      case 'OVERRIDE':
        // Waiting for the override task to finish. It manages itself.
        if (!this.taskActive && !this.overrideGoal) {
          this.state = 'IDLE'; // Return to normal once done
        }
        break;

      case 'IDLE':
      case 'TASK':
        // Monitor for hostile threats continuously
        if (this.ticks % 10 === 0) {
           const threat = this.findThreat();
           if (threat) {
              const isCreeper = threat.name && threat.name.toLowerCase().includes('creeper');
              const dist = this.bot.entity.position.distanceTo(threat.position);
              
              console.log(`[Engine] Threat detected (${threat.name}).`);
              if (this.state === 'TASK') this.cancelCurrentTask();
              
              this.targetEntity = threat;
              // Instant flee if creeper is too close
              if (isCreeper && dist < 4.5) {
                console.log('[Engine] Anti-Creeper Protocol triggered!');
                this.state = 'FLEE';
              } else {
                this.state = (this.bot.health < 10) ? 'FLEE' : 'COMBAT';
              }
              break;
           }
        }
        
        if (this.state === 'IDLE' && this.ticks % 20 === 0) {
          this.evaluateTechTree();
        }
        break;

      case 'COMBAT':
        this.executeCombat();
        break;

      case 'FLEE':
        this.executeFlee();
        break;
    }
    
    // Run movement smoothers every tick
    this.smoothPacing();
  }

  // ---------------------------------------------------------
  // State: Tech Tree (Survival Progression)
  // ---------------------------------------------------------
  evaluateTechTree() {
    const items = this.bot.inventory.items();
    const has = name => items.some(i => i.name === name);
    const count = name => items.reduce((acc, i) => acc + (i.name === name ? i.count : 0), 0);
    const hasLog = items.some(i => i.name.endsWith('_log') || i.name.endsWith('_stem'));

    // Check basic survival needs first
    if (this.bot.food < 15 && count('cooked_beef') === 0 && count('cooked_porkchop') === 0 && count('bread') === 0) {
       this.startTask('hunt_for_food', {});
       return;
    }
    
    if (items.length >= 32) {
       this.startTask('store_excess_items', {});
       return;
    }

    // The Tech Tree
    // 1. Wood Age
    if (!has('crafting_table') && !hasLog && !has('wooden_pickaxe') && !has('stone_pickaxe') && !has('iron_pickaxe')) {
       this.startTask('gather_and_craft_tools', {});
       return;
    }

    // 2. Stone Age
    if (has('wooden_pickaxe') && (!has('stone_pickaxe') || !has('stone_sword') || !has('furnace'))) {
       if (count('cobblestone') < 15 && !has('furnace')) {
         this.startTask('gather_resources', { targetName: 'cobblestone', quantity: 15 });
         return;
       }
       
       if (!has('stone_pickaxe') && count('cobblestone') >= 3) {
           this.startTask('craft_item', { itemName: 'stone_pickaxe', quantity: 1 });
           return;
       }
       if (!has('stone_sword') && count('cobblestone') >= 2) {
           this.startTask('craft_item', { itemName: 'stone_sword', quantity: 1 });
           return;
       }
       if (!has('furnace') && count('cobblestone') >= 8) {
           this.startTask('craft_item', { itemName: 'furnace', quantity: 1 });
           return;
       }
    }

    // 3. Iron Age
    if ((count('raw_iron') > 0 || count('raw_copper') > 0) && (count('coal') > 0 || count('charcoal') > 0 || hasLog)) {
       const input = count('raw_iron') > 0 ? 'raw_iron' : 'raw_copper';
       let fuel = 'charcoal';
       if (count('coal') > 0) fuel = 'coal';
       else if (hasLog) fuel = items.find(i=>i.name.endsWith('_log'))?.name;
       this.startTask('smelt_items', { inputItem: input, fuelItem: fuel, quantity: 8 });
       return;
    }

    // 4. Mining / Exploration Fallback
    // If it has basic tools but nothing to do, just explore randomly to find resources.
    if (this.ticks % 200 === 0) { // Every 10 seconds print this so it's not spammy
        console.log('[Engine FSM] Tech tree met. Entering exploration mode.');
    }
    const dirs = ['north', 'south', 'east', 'west'];
    const dir = dirs[Math.floor(Math.random() * dirs.length)];
    this.startTask('explore_world', { direction: dir, distance: 40 });
    return;
  }

  // ---------------------------------------------------------
  // Task Management
  // ---------------------------------------------------------
  startTask(toolName, args) {
    console.log(`[Engine FSM] Transitioning IDLE -> TASK (${toolName})`);
    this.state = 'TASK';
    this.taskName = toolName;
    this.taskActive = true;
    
    // We don't await it here so the tick loop can keep running
    this.currentTask = executeTool(this.bot, toolName, args).then((res) => {
       console.log(`[Engine FSM] Task ${toolName} completed: ${res}`);
       if (this.state === 'TASK' && this.taskName === toolName) {
           this.state = 'IDLE';
       }
    }).catch(err => {
       console.log(`[Engine FSM] Task ${toolName} failed: ${err.message}`);
       if (this.state === 'TASK' && this.taskName === toolName) {
           this.state = 'IDLE';
       }
    }).finally(() => {
       this.taskActive = false;
    });
  }

  cancelCurrentTask() {
    if (this.taskActive) {
      console.log(`[Engine FSM] Cancelling task: ${this.taskName}`);
      try { this.bot.pathfinder.stop(); } catch(e) {}
      try { this.bot.collectBlock.cancelTask(); } catch(e) {}
      this.taskActive = false;
    }
  }

  // ---------------------------------------------------------
  // State: Override (LLM/User Chat)
  // ---------------------------------------------------------
  setGoal(toolName, args, playerName) {
    this.overrideGoal = { toolName, args };
    this.overridePlayer = playerName;
  }

  executeOverride() {
    const goal = this.overrideGoal;
    this.taskActive = true;
    console.log(`[Engine FSM] Executing Override: ${goal.toolName}`);
    executeTool(this.bot, goal.toolName, goal.args, this.overridePlayer).then(res => {
       if (this.overridePlayer) this.bot.chat(res.slice(0, 250));
    }).catch(err => {
       if (this.overridePlayer) this.bot.chat(`Failed: ${err.message}`);
    }).finally(() => {
       this.taskActive = false;
       this.overrideGoal = null;
       this.overridePlayer = null;
       this.state = 'IDLE';
    });
  }

  // ---------------------------------------------------------
  // State: Combat & Flee (20 TPS logic)
  // ---------------------------------------------------------
  findThreat() {
    const HOSTILE_KEYWORDS = ['zombie', 'skeleton', 'creeper', 'spider', 'witch', 'enderman', 'phantom'];
    const hostiles = Object.values(this.bot.entities).filter(e => {
        if (!e.name) return false;
        const n = e.name.toLowerCase();
        return HOSTILE_KEYWORDS.some(k => n.includes(k)) && this.bot.entity.position.distanceTo(e.position) < 5;
    });
    // Sort by distance
    hostiles.sort((a,b) => this.bot.entity.position.distanceTo(a.position) - this.bot.entity.position.distanceTo(b.position));
    return hostiles[0];
  }

  executeCombat() {
    if (!this.targetEntity || !this.bot.entities[this.targetEntity.id]) {
       this.state = 'IDLE';
       return;
    }
    const dist = this.bot.entity.position.distanceTo(this.targetEntity.position);
    
    // Anti-Creeper Protocol during combat
    const isCreeper = this.targetEntity.name && this.targetEntity.name.toLowerCase().includes('creeper');
    if (isCreeper && dist < 4.5) {
        console.log('[Engine] Anti-Creeper Protocol triggered during combat!');
        this.state = 'FLEE';
        return;
    }

    if (dist > 16) {
       this.state = 'IDLE'; // They ran away
       return;
    }
    
    // Equip sword if needed
    if (this.ticks % 20 === 0) {
      const sword = this.bot.inventory.items().find(i => i.name.includes('sword') || i.name.includes('axe'));
      if (sword && this.bot.heldItem?.name !== sword.name) {
          this.bot.equip(sword, 'hand').catch(()=>{});
      }
    }

    this.bot.lookAt(this.targetEntity.position.offset(0, 1.6, 0));
    
    // Kiting (Maintain ~3.2 block distance for reach advantage)
    if (dist > 3.4) {
      this.bot.setControlState('forward', true);
      this.bot.setControlState('back', false);
    } else if (dist < 2.8) {
      this.bot.setControlState('forward', false);
      this.bot.setControlState('back', true);
    } else {
      this.bot.setControlState('forward', false);
      this.bot.setControlState('back', false);
    }

    // Circle strafing to avoid arrows/linear attacks
    if (this.ticks % 40 < 20) {
      this.bot.setControlState('left', true);
      this.bot.setControlState('right', false);
    } else {
      this.bot.setControlState('left', false);
      this.bot.setControlState('right', true);
    }

    // Critical Hits & W-Tapping
    if (dist <= 3.8) { // Attack range is 3.0, but latency requires a buffer
       if (this.bot.entity.onGround) {
           this.bot.setControlState('jump', true);
           // Build up sprint if we aren't backing up
           if (!this.bot.controlState.back) this.bot.setControlState('sprint', true);
       } else {
           this.bot.setControlState('jump', false);
           
           // W-Tap Sprint Reset right before the hit
           if (this.ticks % 10 === 9) {
               this.bot.setControlState('sprint', false);
               this.bot.setControlState('forward', false);
           }

           // If falling (velocity y < 0), strike! (Critical Hit)
           if (this.bot.entity.velocity.y < -0.1 && this.ticks % 10 === 0) {
               // Re-engage sprint for knockback hit
               if (!this.bot.controlState.back) {
                   this.bot.setControlState('sprint', true);
                   this.bot.setControlState('forward', true);
               }
               this.bot.attack(this.targetEntity);
           }
       }
    } else {
       this.bot.setControlState('jump', false);
    }

    // If health drops too low, flee
    if (this.bot.health < 8) {
       this.bot.setControlState('left', false);
       this.bot.setControlState('right', false);
       this.bot.setControlState('jump', false);
       this.bot.setControlState('back', false);
       this.state = 'FLEE';
    }
  }

  executeFlee() {
    if (!this.targetEntity || !this.bot.entities[this.targetEntity.id]) {
       this.bot.setControlState('forward', false);
       this.bot.setControlState('sprint', false);
       this.bot.setControlState('jump', false);
       this.state = 'IDLE';
       return;
    }
    const dist = this.bot.entity.position.distanceTo(this.targetEntity.position);
    if (dist > 25 || this.bot.health >= 18) {
       this.bot.setControlState('forward', false);
       this.bot.setControlState('sprint', false);
       this.bot.setControlState('jump', false);
       this.state = 'IDLE';
       return;
    }

    // Run directly away
    const yaw = Math.atan2(this.bot.entity.position.x - this.targetEntity.position.x, this.bot.entity.position.z - this.targetEntity.position.z);
    this.bot.look(yaw, 0, true);
    this.bot.setControlState('forward', true);
    this.bot.setControlState('sprint', true);
    this.bot.setControlState('jump', true); // jump to clear obstacles

    // Eat while fleeing!
    if (this.ticks % 40 === 0 && this.bot.food < 20) {
      const food = this.bot.inventory.items().find(i => ['cooked_beef', 'cooked_porkchop', 'bread', 'apple'].includes(i.name));
      if (food) {
         this.bot.equip(food, 'hand').then(() => this.bot.consume()).catch(()=>{});
      }
    }
  }

  // ---------------------------------------------------------
  // Smoothing and Movement (Runs every tick)
  // ---------------------------------------------------------
  smoothPacing() {
    // Pace matching for follow
    if (this.bot.pathfinder && this.bot.pathfinder.goal && this.bot.pathfinder.goal.entity) {
      const target = this.bot.pathfinder.goal.entity;
      const dist = this.bot.entity.position.distanceTo(target.position);
      this.bot.pathfinder.movements.allowSprinting = (dist > 6);
      
      const blockAtLegs = this.bot.blockAt(this.bot.entity.position);
      if (blockAtLegs && (blockAtLegs.name === 'water' || blockAtLegs.name === 'flowing_water')) {
        if (target.position.y <= this.bot.entity.position.y) {
          this.bot.setControlState('jump', false);
        }
      }
    } else {
      if (this.bot.pathfinder && this.bot.pathfinder.movements) {
        this.bot.pathfinder.movements.allowSprinting = true;
      }
    }
  }

  // Used outside to know if engine is actively locking up the bot
  get isRunning() {
    return this.state === 'TASK' || this.state === 'OVERRIDE' || this.state === 'COMBAT' || this.state === 'FLEE';
  }
}
