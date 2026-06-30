import mineflayer from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
const { pathfinder, Movements, goals } = pathfinderPkg;

const bot = mineflayer.createBot({
  host: 'localhost',
  port: 25565,
  username: 'TestBot'
});

bot.loadPlugin(pathfinder);

bot.on('spawn', async () => {
  console.log('Spawned');
  const m = new Movements(bot);
  m.canDig = true;
  m.allowFreeClearance = true;
  bot.pathfinder.setMovements(m);
  
  try {
    const x = bot.entity.position.x + 20;
    const z = bot.entity.position.z;
    console.log(`Going to ${x}, ${z}`);
    await bot.pathfinder.goto(new goals.GoalNearXZ(x, z, 3));
    console.log('Done!');
  } catch (e) {
    console.error('Error:', e);
  }
  process.exit();
});
