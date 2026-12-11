/**
 * ============================================
 * BATTLE ROYALE 2D - SERVIDOR PRINCIPAL
 * ============================================
 * Lógica de:
 * - Matchmaking por ELO
 * - Llenado con bots IA
 * - Sistema de puntuación dinámico
 * - Guardado de progreso en JSON
 * - Gestión de salas de 16 jugadores
 * ============================================
 */

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');

// ============================================
// CONFIGURACIÓN
// ============================================
const PORT = process.env.PORT || 3000;
const MAX_PLAYERS_PER_ROOM = 16;
const LOBBY_WAIT_TIME = 15000; // 15 segundos para esperar jugadores
const MAP_WIDTH = 4000;
const MAP_HEIGHT = 4000;
const TICK_RATE = 60; // Actualizaciones por segundo
const BOT_FILL_DELAY = 5000; // 5 segundos antes de llenar con bots

// ============================================
// SERVIDOR EXPRESS + SOCKET.IO
// ============================================
const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingTimeout: 60000,
  pingInterval: 25000
});

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

// ============================================
// BASE DE DATOS LOCAL (JSON)
// ============================================
const DATA_FILE = path.join(__dirname, 'data', 'players.json');

function loadPlayers() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const data = fs.readFileSync(DATA_FILE, 'utf-8');
      return JSON.parse(data);
    }
  } catch (err) {
    console.error('Error cargando datos:', err);
  }
  return { players: {} };
}

function savePlayers(data) {
  try {
    const dir = path.dirname(DATA_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.error('Error guardando datos:', err);
  }
}

let playerDatabase = loadPlayers();

// ============================================
// SISTEMA ELO Y PUNTUACIÓN
// ============================================
class EloSystem {
  constructor() {
    this.K_FACTOR = 32;
    this.INITIAL_ELO = 1000;
    this.INITIAL_LEVEL = 1;
  }

  // Calcular nivel basado en ELO
  calculateLevel(elo) {
    if (elo < 1200) return 1;
    if (elo < 1400) return 2;
    if (elo < 1600) return 3;
    if (elo < 1800) return 4;
    if (elo < 2000) return 5;
    if (elo < 2200) return 6;
    if (elo < 2400) return 7;
    if (elo < 2600) return 8;
    if (elo < 2800) return 9;
    return 10;
  }

  // Multiplicador dinámico: jugadores de nivel bajo suben más rápido
  getLevelMultiplier(level) {
    // Nivel 1 = x2.0, Nivel 10 = x0.5
    const multiplier = 2.0 - ((level - 1) * 0.167);
    return Math.max(0.5, Math.min(2.0, multiplier));
  }

  // Puntos base por posición final
  getPositionPoints(position, totalPlayers) {
    // Posición 1 = 100pts, Posición 16 = 5pts
    const maxPoints = 100;
    const minPoints = 5;
    const points = maxPoints - ((position - 1) * ((maxPoints - minPoints) / (totalPlayers - 1)));
    return Math.round(Math.max(minPoints, points));
  }

  // Puntos por eliminación
  getKillPoints() {
    return 25;
  }

  // Calcular ganancia total de ELO
  calculateEloGain(playerLevel, position, kills, totalPlayers) {
    const positionPts = this.getPositionPoints(position, totalPlayers);
    const killPts = kills * this.getKillPoints();
    const rawPoints = positionPts + killPts;
    const multiplier = this.getLevelMultiplier(playerLevel);
    return Math.round(rawPoints * multiplier);
  }
}

const eloSystem = new EloSystem();

// ============================================
// GESTIÓN DE JUGADORES
// ============================================
function getOrCreatePlayer(socketId, username) {
  if (!playerDatabase.players[username]) {
    playerDatabase.players[username] = {
      username: username,
      elo: eloSystem.INITIAL_ELO,
      level: eloSystem.INITIAL_LEVEL,
      totalPoints: 0,
      gamesPlayed: 0,
      gamesWon: 0,
      totalKills: 0,
      lastPlayed: null
    };
    savePlayers(playerDatabase);
  }
  return playerDatabase.players[username];
}

function updatePlayerStats(username, position, kills) {
  const player = playerDatabase.players[username];
  if (!player) return;

  const eloGain = eloSystem.calculateEloGain(player.level, position, kills, MAX_PLAYERS_PER_ROOM);
  player.elo += eloGain;
  player.totalPoints += eloGain;
  player.level = eloSystem.calculateLevel(player.elo);
  player.gamesPlayed += 1;
  player.totalKills += kills;
  player.lastPlayed = Date.now();

  if (position === 1) {
    player.gamesWon += 1;
  }

  savePlayers(playerDatabase);
  return { eloGain, newElo: player.elo, newLevel: player.level };
}

// ============================================
// SISTEMA DE SALAS (ROOMS)
// ============================================
class GameRoom {
  constructor(roomId) {
    this.roomId = roomId;
    this.players = new Map(); // socketId -> playerData
    this.bots = new Map();    // botId -> botData
    this.state = 'lobby';     // lobby, countdown, dropping, playing, ended
    this.countdownTimer = null;
    this.gameLoop = null;
    this.alivePlayers = new Set();
    this.killFeed = [];
    this.shrinkZone = { x: MAP_WIDTH / 2, y: MAP_HEIGHT / 2, radius: MAP_WIDTH / 2, shrinkRate: 0.98 };
    this.gameStartTime = null;
    this.positions = []; // Orden de eliminación para puntuación
  }

  addPlayer(socketId, playerData) {
    this.players.set(socketId, {
      ...playerData,
      socketId,
      x: MAP_WIDTH / 2,
      y: MAP_HEIGHT / 2,
      z: 0, // Altura (para paracaídas)
      health: 100,
      armor: 0,
      alive: true,
      weapon: null,
      ammo: 0,
      kills: 0,
      angle: 0,
      speed: 0,
      dropping: false,
      dropTarget: null,
      parachute: false
    });
    this.alivePlayers.add(socketId);
  }

  addBot() {
    const botId = 'bot_' + uuidv4().substring(0, 8);
    const botNames = ['Shadow', 'Ghost', 'Viper', 'Phoenix', 'Storm', 'Blaze', 'Frost', 'Thunder',
      'Raven', 'Wolf', 'Hawk', 'Cobra', 'Titan', 'Ninja', 'Reaper', 'Sniper'];
    const botName = botNames[Math.floor(Math.random() * botNames.length)] + '_' + Math.floor(Math.random() * 99);

    const botData = {
      socketId: botId,
      username: botName,
      elo: 800 + Math.floor(Math.random() * 600),
      level: Math.floor(Math.random() * 5) + 1,
      isBot: true,
      x: MAP_WIDTH / 2,
      y: MAP_HEIGHT / 2,
      z: 0,
      health: 100,
      armor: 0,
      alive: true,
      weapon: null,
      ammo: 0,
      kills: 0,
      angle: 0,
      speed: 0,
      dropping: false,
      dropTarget: null,
      parachute: false,
      // IA específica
      aiState: 'idle',
      aiTarget: null,
      aiMoveTarget: null,
      aiReactionTime: 200 + Math.random() * 800,
      aiAccuracy: 0.3 + Math.random() * 0.5,
      aiAggression: 0.3 + Math.random() * 0.7,
      lastActionTime: 0
    };

    this.bots.set(botId, botData);
    this.alivePlayers.add(botId);
    return botId;
  }

  getTotalPlayers() {
    return this.players.size + this.bots.size;
  }

  isFull() {
    return this.getTotalPlayers() >= MAX_PLAYERS_PER_ROOM;
  }

  getAllEntities() {
    const entities = [];
    this.players.forEach((p, id) => entities.push({ id, ...p }));
    this.bots.forEach((b, id) => entities.push({ id, ...b }));
    return entities;
  }

  getAliveEntities() {
    return this.getAllEntities().filter(e => e.alive);
  }
}

// ============================================
// GESTOR DE MATCHMAKING
// ============================================
class MatchmakingManager {
  constructor() {
    this.rooms = new Map();
    this.waitingPlayers = []; // Cola de jugadores esperando
    this.roomCounter = 0;
  }

  // Buscar sala adecuada por ELO
  findSuitableRoom(playerElo) {
    for (const [roomId, room] of this.rooms) {
      if (room.state === 'lobby' && !room.isFull()) {
        // Verificar si el ELO promedio de la sala es compatible
        const avgElo = this.getRoomAverageElo(room);
        const eloDiff = Math.abs(avgElo - playerElo);
        if (eloDiff < 500) { // Diferencia máxima de 500 ELO
          return room;
        }
      }
    }
    return null;
  }

  getRoomAverageElo(room) {
    let totalElo = 0;
    let count = 0;

    room.players.forEach(p => {
      totalElo += p.elo;
      count++;
    });

    room.bots.forEach(b => {
      totalElo += b.elo;
      count++;
    });

    return count > 0 ? totalElo / count : 1000;
  }

  createRoom() {
    this.roomCounter++;
    const roomId = 'room_' + this.roomCounter;
    const room = new GameRoom(roomId);
    this.rooms.set(roomId, room);
    console.log(`🏠 Nueva sala creada: ${roomId}`);
    return room;
  }

  assignPlayer(socketId, playerData) {
    // Buscar sala compatible
    let room = this.findSuitableRoom(playerData.elo);

    // Si no hay sala compatible o todas están llenas, crear nueva
    if (!room) {
      room = this.createRoom();
    }

    room.addPlayer(socketId, playerData);
    console.log(`👤 Jugador ${playerData.username} (ELO: ${playerData.elo}) asignado a ${room.roomId} (${room.getTotalPlayers()}/${MAX_PLAYERS_PER_ROOM})`);

    // Si la sala está llena, iniciar countdown
    if (room.isFull()) {
      this.startCountdown(room);
    } else if (room.players.size === 1) {
      // Primer jugador en la sala, iniciar timer para llenar con bots
      this.scheduleBotFill(room);
    }

    return room;
  }

  scheduleBotFill(room) {
    setTimeout(() => {
      if (room.state === 'lobby' && !room.isFull()) {
        this.fillWithBots(room);
        this.startCountdown(room);
      }
    }, BOT_FILL_DELAY);
  }

  fillWithBots(room) {
    const needed = MAX_PLAYERS_PER_ROOM - room.getTotalPlayers();
    console.log(`🤖 Llenando sala ${room.roomId} con ${needed} bots`);
    for (let i = 0; i < needed; i++) {
      room.addBot();
    }
  }

  startCountdown(room) {
    if (room.state !== 'lobby') return;
    room.state = 'countdown';

    let countdown = 5;
    console.log(`⏱️ Countdown iniciado en ${room.roomId}`);

    // Notificar a todos los jugadores
    this.broadcastToRoom(room, 'countdown', { seconds: countdown });

    room.countdownTimer = setInterval(() => {
      countdown--;
      this.broadcastToRoom(room, 'countdown', { seconds: countdown });

      if (countdown <= 0) {
        clearInterval(room.countdownTimer);
        this.startGame(room);
      }
    }, 1000);
  }

  startGame(room) {
    room.state = 'dropping';
    room.gameStartTime = Date.now();
    console.log(`🚁 Partida iniciada en ${room.roomId} - Fase de helicóptero`);

    // Posicionar a todos en el helicóptero
    const helicopterPath = this.generateHelicopterPath();
    room.helicopterPath = helicopterPath;
    room.helicopterProgress = 0;

    // Notificar inicio de juego
    this.broadcastToRoom(room, 'gameStart', {
      mapWidth: MAP_WIDTH,
      mapHeight: MAP_HEIGHT,
      helicopterPath: helicopterPath
    });

    // Iniciar loop del helicóptero
    this.startHelicopterPhase(room);
  }

  generateHelicopterPath() {
    // Generar una ruta diagonal/random para el helicóptero
    const startX = Math.random() * MAP_WIDTH * 0.3;
    const startY = Math.random() * MAP_HEIGHT * 0.3;
    const endX = MAP_WIDTH * 0.7 + Math.random() * MAP_WIDTH * 0.3;
    const endY = MAP_HEIGHT * 0.7 + Math.random() * MAP_HEIGHT * 0.3;

    return { startX, startY, endX, endY };
  }

  startHelicopterPhase(room) {
    const HELICOPTER_DURATION = 10000; // 10 segundos sobrevolando
    const startTime = Date.now();

    const helicopterInterval = setInterval(() => {
      const elapsed = Date.now() - startTime;
      const progress = Math.min(elapsed / HELICOPTER_DURATION, 1);
      room.helicopterProgress = progress;

      const path = room.helicopterPath;
      const heliX = path.startX + (path.endX - path.startX) * progress;
      const heliY = path.startY + (path.endY - path.startY) * progress;

      // Actualizar posición de todos en el helicóptero
      room.getAllEntities().forEach(entity => {
        if (!entity.dropping) {
          entity.x = heliX + (Math.random() - 0.5) * 20;
          entity.y = heliY + (Math.random() - 0.5) * 20;
          entity.z = 500; // Altura del helicóptero
        }
      });

      // Enviar actualización
      this.broadcastToRoom(room, 'helicopterUpdate', {
        progress,
        heliX,
        heliY,
        entities: this.getEntityPositions(room)
      });

      // Bots saltan automáticamente en momentos aleatorios
      room.bots.forEach((bot) => {
        if (bot.alive && !bot.dropping && Math.random() < 0.02) {
          this.botJumpFromHelicopter(room, bot);
        }
      });

      if (progress >= 1) {
        clearInterval(helicopterInterval);
        // Forzar salto de todos los que quedan
        this.forceAllJump(room);
        // Iniciar fase de juego
        setTimeout(() => this.startBattlePhase(room), 3000);
      }
    }, 1000 / TICK_RATE);

    room.helicopterInterval = helicopterInterval;
  }

  botJumpFromHelicopter(room, bot) {
    bot.dropping = true;
    bot.parachute = true;
    bot.dropTarget = {
      x: Math.random() * MAP_WIDTH,
      y: Math.random() * MAP_HEIGHT
    };
    bot.z = 500;

    this.broadcastToRoom(room, 'botDrop', {
      botId: bot.socketId,
      target: bot.dropTarget
    });
  }

  forceAllJump(room) {
    room.getAllEntities().forEach(entity => {
      if (!entity.dropping && entity.alive) {
        entity.dropping = true;
        entity.parachute = true;
        entity.dropTarget = { x: entity.x, y: entity.y };
        entity.z = 500;
      }
    });
  }

  startBattlePhase(room) {
    room.state = 'playing';
    console.log(`⚔️ Fase de batalla iniciada en ${room.roomId}`);

    // Generar loot en el mapa
    room.loot = this.generateLoot();

    // Notificar inicio de batalla
    this.broadcastToRoom(room, 'battleStart', {
      loot: room.loot,
      zone: room.shrinkZone
    });

    // Iniciar loop principal del juego
    this.startGameLoop(room);
  }

  generateLoot() {
    const loot = [];
    const weapons = [
      { type: 'pistol', damage: 15, fireRate: 400, range: 300, ammoType: 'light' },
      { type: 'shotgun', damage: 40, fireRate: 1000, range: 150, ammoType: 'shells' },
      { type: 'rifle', damage: 25, fireRate: 200, range: 500, ammoType: 'medium' },
      { type: 'sniper', damage: 70, fireRate: 1500, range: 800, ammoType: 'heavy' },
      { type: 'smg', damage: 12, fireRate: 100, range: 250, ammoType: 'light' }
    ];

    // Generar 80 items de loot aleatorios
    for (let i = 0; i < 80; i++) {
      const rand = Math.random();
      let item;

      if (rand < 0.35) {
        // Arma
        const weapon = weapons[Math.floor(Math.random() * weapons.length)];
        item = { id: 'loot_' + i, type: 'weapon', ...weapon, x: Math.random() * MAP_WIDTH, y: Math.random() * MAP_HEIGHT };
      } else if (rand < 0.55) {
        // Munición
        const ammoTypes = ['light', 'medium', 'heavy', 'shells'];
        item = { id: 'loot_' + i, type: 'ammo', ammoType: ammoTypes[Math.floor(Math.random() * ammoTypes.length)], amount: 30, x: Math.random() * MAP_WIDTH, y: Math.random() * MAP_HEIGHT };
      } else if (rand < 0.75) {
        // Salud
        item = { id: 'loot_' + i, type: 'health', amount: 25, x: Math.random() * MAP_WIDTH, y: Math.random() * MAP_HEIGHT };
      } else {
        // Armadura
        item = { id: 'loot_' + i, type: 'armor', amount: 30, x: Math.random() * MAP_WIDTH, y: Math.random() * MAP_HEIGHT };
      }

      loot.push(item);
    }

    return loot;
  }

  startGameLoop(room) {
    let lastTick = Date.now();
    let zoneShrinkTimer = 0;

    room.gameLoop = setInterval(() => {
      const now = Date.now();
      const deltaTime = now - lastTick;
      lastTick = now;
      zoneShrinkTimer += deltaTime;

      // Actualizar bots (IA)
      this.updateBots(room, deltaTime);

      // Encoger zona cada 30 segundos
      if (zoneShrinkTimer > 30000) {
        zoneShrinkTimer = 0;
        room.shrinkZone.radius *= room.shrinkZone.shrinkRate;

        // Dañar jugadores fuera de la zona
        room.getAliveEntities().forEach(entity => {
          const dist = Math.sqrt(
            Math.pow(entity.x - room.shrinkZone.x, 2) +
            Math.pow(entity.y - room.shrinkZone.y, 2)
          );
          if (dist > room.shrinkZone.radius) {
            entity.health -= 5;
            if (entity.health <= 0) {
              this.eliminatePlayer(room, entity, null, 'zone');
            }
          }
        });

        this.broadcastToRoom(room, 'zoneShrink', { zone: room.shrinkZone });
      }

      // Verificar fin del juego
      const alive = room.getAliveEntities();
      if (alive.length <= 1) {
        this.endGame(room, alive[0] || null);
        return;
      }

      // Enviar estado del juego a todos
      this.broadcastToRoom(room, 'gameState', {
        entities: this.getEntityPositions(room),
        zone: room.shrinkZone,
        alive: room.alivePlayers.size,
        killFeed: room.killFeed.slice(-5)
      });

    }, 1000 / TICK_RATE);
  }

  updateBots(room, deltaTime) {
    room.bots.forEach((bot) => {
      if (!bot.alive) return;

      const now = Date.now();
      if (now - bot.lastActionTime < bot.aiReactionTime) return;
      bot.lastActionTime = now;

      // Estado de caída
      if (bot.dropping && bot.z > 0) {
        bot.z -= 5;
        if (bot.z <= 0) {
          bot.z = 0;
          bot.dropping = false;
          bot.parachute = false;
          bot.x = bot.dropTarget.x;
          bot.y = bot.dropTarget.y;
          bot.aiState = 'looting';
        }
        return;
      }

      // IA de comportamiento
      switch (bot.aiState) {
        case 'looting':
          this.botSeekLoot(room, bot);
          break;
        case 'fighting':
          this.botFight(room, bot);
          break;
        case 'fleeing':
          this.botFlee(room, bot);
          break;
        case 'roaming':
          this.botRoam(room, bot);
          break;
        default:
          bot.aiState = 'looting';
      }
    });
  }

  botSeekLoot(room, bot) {
    // Buscar loot cercano
    const nearLoot = room.loot.filter(l => {
      const dist = Math.sqrt(Math.pow(l.x - bot.x, 2) + Math.pow(l.y - bot.y, 2));
      return dist < 200;
    });

    if (nearLoot.length > 0) {
      // Recoger loot
      const item = nearLoot[0];
      this.applyLoot(bot, item);
      room.loot = room.loot.filter(l => l.id !== item.id);
    } else if (bot.weapon) {
      // Ya tiene arma, buscar enemigos
      bot.aiState = 'roaming';
    } else {
      // Mover hacia loot más cercano
      const allLoot = room.loot;
      if (allLoot.length > 0) {
        const target = allLoot[Math.floor(Math.random() * allLoot.length)];
        this.moveBotToward(bot, target.x, target.y, 3);
      }
    }

    // Verificar si hay enemigos cerca
    const enemies = this.getNearbyEnemies(room, bot, 300);
    if (enemies.length > 0 && bot.weapon) {
      bot.aiState = 'fighting';
      bot.aiTarget = enemies[0].id;
    }
  }

  botFight(room, bot) {
    const target = room.bots.get(bot.aiTarget) || 
                   Array.from(room.players.values()).find(p => p.socketId === bot.aiTarget);

    if (!target || !target.alive) {
      bot.aiState = 'looting';
      bot.aiTarget = null;
      return;
    }

    const dist = Math.sqrt(Math.pow(target.x - bot.x, 2) + Math.pow(target.y - bot.y, 2));

    if (dist > (bot.weapon?.range || 200)) {
      // Acercarse
      this.moveBotToward(bot, target.x, target.y, 4);
    } else {
      // Disparar
      if (Math.random() < bot.aiAccuracy) {
        const damage = bot.weapon?.damage || 10;
        target.health -= damage;

        if (target.health <= 0) {
          this.eliminatePlayer(room, target, bot, 'kill');
          bot.kills++;
          bot.aiState = 'looting';
        } else if (target.health < 30 && Math.random() > bot.aiAggression) {
          bot.aiState = 'fleeing';
        }
      }

      // Movimiento evasivo
      const evadeAngle = Math.atan2(target.y - bot.y, target.x - bot.x) + (Math.random() - 0.5) * Math.PI;
      bot.x += Math.cos(evadeAngle) * 2;
      bot.y += Math.sin(evadeAngle) * 2;
    }
  }

  botFlee(room, bot) {
    // Huir del enemigo más cercano
    const enemies = this.getNearbyEnemies(room, bot, 400);
    if (enemies.length === 0) {
      bot.aiState = 'looting';
      return;
    }

    const enemy = enemies[0];
    const awayAngle = Math.atan2(bot.y - enemy.y, bot.x - enemy.x);
    bot.x += Math.cos(awayAngle) * 5;
    bot.y += Math.sin(awayAngle) * 5;
    bot.angle = awayAngle;

    // Mantener dentro del mapa
    bot.x = Math.max(0, Math.min(MAP_WIDTH, bot.x));
    bot.y = Math.max(0, Math.min(MAP_HEIGHT, bot.y));

    // Si ya no hay enemigos cerca, volver a lootear
    if (enemies.length === 0 || Math.random() < 0.05) {
      bot.aiState = 'looting';
    }
  }

  botRoam(room, bot) {
    if (!bot.aiMoveTarget || Math.random() < 0.02) {
      // Nuevo punto de destino
      bot.aiMoveTarget = {
        x: Math.random() * MAP_WIDTH,
        y: Math.random() * MAP_HEIGHT
      };
    }

    this.moveBotToward(bot, bot.aiMoveTarget.x, bot.aiMoveTarget.y, 3);

    // Verificar enemigos cercanos
    const enemies = this.getNearbyEnemies(room, bot, 250);
    if (enemies.length > 0 && bot.weapon) {
      bot.aiState = 'fighting';
      bot.aiTarget = enemies[0].id;
    }
  }

  moveBotToward(bot, targetX, targetY, speed) {
    const angle = Math.atan2(targetY - bot.y, targetX - bot.x);
    bot.x += Math.cos(angle) * speed;
    bot.y += Math.sin(angle) * speed;
    bot.angle = angle;

    // Limitar al mapa
    bot.x = Math.max(0, Math.min(MAP_WIDTH, bot.x));
    bot.y = Math.max(0, Math.min(MAP_HEIGHT, bot.y));
  }

  getNearbyEnemies(room, bot, range) {
    const enemies = [];
    room.getAllEntities().forEach(entity => {
      if (entity.id !== bot.socketId && entity.alive && !entity.isBot === bot.isBot || entity.isBot !== bot.isBot || (entity.isBot && entity.id !== bot.socketId)) {
        const dist = Math.sqrt(Math.pow(entity.x - bot.x, 2) + Math.pow(entity.y - bot.y, 2));
        if (dist < range) {
          enemies.push({ ...entity, distance: dist });
        }
      }
    });
    return enemies.sort((a, b) => a.distance - b.distance);
  }

  applyLoot(entity, item) {
    switch (item.type) {
      case 'weapon':
        entity.weapon = { type: item.type, damage: item.damage, fireRate: item.fireRate, range: item.range, ammoType: item.ammoType };
        entity.ammo = 30;
        break;
      case 'ammo':
        if (entity.weapon && entity.weapon.ammoType === item.ammoType) {
          entity.ammo += item.amount;
        }
        break;
      case 'health':
        entity.health = Math.min(100, entity.health + item.amount);
        break;
      case 'armor':
        entity.armor = Math.min(100, entity.armor + item.amount);
        break;
    }
  }

  eliminatePlayer(room, entity, killer, cause) {
    entity.alive = false;
    entity.health = 0;
    room.alivePlayers.delete(entity.socketId);

    // Registrar posición
    room.positions.unshift(entity.socketId);

    // Kill feed
    const killEntry = {
      killer: killer ? killer.username : null,
      victim: entity.username,
      cause: cause,
      timestamp: Date.now()
    };
    room.killFeed.push(killEntry);

    this.broadcastToRoom(room, 'playerEliminated', {
      playerId: entity.socketId,
      username: entity.username,
      killer: killer?.username || null,
      cause,
      position: room.positions.length,
      alive: room.alivePlayers.size
    });
  }

  endGame(room, winner) {
    room.state = 'ended';
    clearInterval(room.gameLoop);
    if (room.helicopterInterval) clearInterval(room.helicopterInterval);

    console.log(`🏆 Partida terminada en ${room.roomId}`);
    if (winner) {
      console.log(`👑 Ganador: ${winner.username}`);
    }

    // Calcular puntuaciones para todos los jugadores reales
    const results = [];

    room.players.forEach((player, socketId) => {
      const position = room.positions.indexOf(socketId) + 1 || room.positions.length + 1;
      const stats = updatePlayerStats(player.username, position, player.kills);

      results.push({
        username: player.username,
        position: position,
        kills: player.kills,
        eloGain: stats.eloGain,
        newElo: stats.newElo,
        newLevel: stats.newLevel
      });

      // Notificar al jugador
      const socket = io.sockets.sockets.get(socketId);
      if (socket) {
        socket.emit('gameEnd', {
          winner: winner?.username || null,
          yourPosition: position,
          yourKills: player.kills,
          eloGain: stats.eloGain,
          newElo: stats.newElo,
          newLevel: stats.newLevel,
          results: results
        });
      }
    });

    // Notificar fin del juego a todos
    this.broadcastToRoom(room, 'gameOver', {
      winner: winner?.username || null,
      results
    });

    // Limpiar sala después de 10 segundos
    setTimeout(() => {
      this.rooms.delete(room.roomId);
      console.log(`🗑️ Sala ${room.roomId} eliminada`);
    }, 10000);
  }

  getEntityPositions(room) {
    const entities = [];

    room.players.forEach((p, id) => {
      entities.push({
        id,
        username: p.username,
        x: p.x,
        y: p.y,
        z: p.z,
        health: p.health,
        armor: p.armor,
        alive: p.alive,
        angle: p.angle,
        weapon: p.weapon?.type || null,
        parachute: p.parachute,
        isBot: false
      });
    });

    room.bots.forEach((b, id) => {
      entities.push({
        id,
        username: b.username,
        x: b.x,
        y: b.y,
        z: b.z,
        health: b.health,
        armor: b.armor,
        alive: b.alive,
        angle: b.angle,
        weapon: b.weapon?.type || null,
        parachute: b.parachute,
        isBot: true
      });
    });

    return entities;
  }

  broadcastToRoom(room, event, data) {
    room.players.forEach((player, socketId) => {
      const socket = io.sockets.sockets.get(socketId);
      if (socket) {
        socket.emit(event, data);
      }
    });
  }

  handlePlayerAction(room, socketId, action, data) {
    const player = room.players.get(socketId);
    if (!player || !player.alive) return;

    switch (action) {
      case 'jump':
        if (room.state === 'dropping' && !player.dropping) {
          player.dropping = true;
          player.parachute = true;
          player.dropTarget = { x: data.x, y: data.y };
          player.z = 500;
          this.broadcastToRoom(room, 'playerDrop', {
            playerId: socketId,
            target: player.dropTarget
          });
        }
        break;

      case 'move':
        if (room.state === 'playing' && !player.dropping) {
          player.x = Math.max(0, Math.min(MAP_WIDTH, data.x));
          player.y = Math.max(0, Math.min(MAP_HEIGHT, data.y));
          player.angle = data.angle || player.angle;
        }
        break;

      case 'shoot':
        if (room.state === 'playing' && player.weapon && player.ammo > 0) {
          player.ammo--;
          this.handleShoot(room, player, data);
        }
        break;

      case 'pickup':
        if (room.state === 'playing') {
          this.handlePickup(room, player, data);
        }
        break;

      case 'updatePosition':
        if (player.dropping && player.z > 0) {
          player.z -= 8;
          // Mover hacia el objetivo
          if (player.dropTarget) {
            const dx = player.dropTarget.x - player.x;
            const dy = player.dropTarget.y - player.y;
            const dist = Math.sqrt(dx * dx + dy * dy);
            if (dist > 5) {
              player.x += (dx / dist) * 6;
              player.y += (dy / dist) * 6;
            }
          }
          if (player.z <= 0) {
            player.z = 0;
            player.dropping = false;
            player.parachute = false;
          }
        }
        break;
    }
  }

  handleShoot(room, shooter, data) {
    const targetX = data.targetX;
    const targetY = data.targetY;

    // Verificar impactos contra otros jugadores
    room.getAliveEntities().forEach(entity => {
      if (entity.id === shooter.socketId) return;

      const dist = Math.sqrt(
        Math.pow(entity.x - targetX, 2) + Math.pow(entity.y - targetY, 2)
      );

      if (dist < 30) { // Radio de impacto
        let damage = shooter.weapon.damage;

        // Reducir daño por armadura
        if (entity.armor > 0) {
          const armorAbsorb = Math.min(entity.armor, damage * 0.6);
          entity.armor -= armorAbsorb;
          damage -= armorAbsorb;
        }

        entity.health -= damage;

        if (entity.health <= 0) {
          this.eliminatePlayer(room, entity, shooter, 'kill');
          shooter.kills++;
        } else {
          // Notificar daño
          const targetSocket = io.sockets.sockets.get(entity.socketId);
          if (targetSocket) {
            targetSocket.emit('damaged', {
              from: shooter.username,
              damage: damage,
              health: entity.health
            });
          }
        }
      }
    });

    // Notificar disparo a la sala
    this.broadcastToRoom(room, 'playerShot', {
      shooterId: shooter.socketId,
      targetX,
      targetY,
      weaponType: shooter.weapon.type
    });
  }

  handlePickup(room, player, data) {
    const lootIndex = room.loot.findIndex(l => l.id === data.lootId);
    if (lootIndex === -1) return;

    const item = room.loot[lootIndex];
    const dist = Math.sqrt(
      Math.pow(item.x - player.x, 2) + Math.pow(item.y - player.y, 2)
    );

    if (dist < 50) {
      this.applyLoot(player, item);
      room.loot.splice(lootIndex, 1);

      // Notificar al jugador
      const socket = io.sockets.sockets.get(player.socketId);
      if (socket) {
        socket.emit('lootPicked', { item });
      }

      this.broadcastToRoom(room, 'lootRemoved', { lootId: data.lootId });
    }
  }

  removePlayer(socketId) {
    for (const [roomId, room] of this.rooms) {
      if (room.players.has(socketId)) {
        const player = room.players.get(socketId);
        if (player.alive && room.state === 'playing') {
          this.eliminatePlayer(room, player, null, 'disconnect');
        }
        room.players.delete(socketId);
        room.alivePlayers.delete(socketId);

        // Si la sala queda vacía, eliminarla
        if (room.getTotalPlayers() === 0 && room.state !== 'playing') {
          this.rooms.delete(roomId);
        }
        return room;
      }
    }
    return null;
  }
}

// ============================================
// INICIALIZACIÓN
// ============================================
const matchmaking = new MatchmakingManager();

// ============================================
// CONEXIONES SOCKET.IO
// ============================================
io.on('connection', (socket) => {
  console.log(`🔌 Nueva conexión: ${socket.id}`);

  // El jugador se registra
  socket.on('register', (data) => {
    const { username } = data;
    const playerData = getOrCreatePlayer(socket.id, username);
    socket.username = username;
    socket.playerData = playerData;

    // Asignar a sala
    const room = matchmaking.assignPlayer(socket.id, playerData);

    // Enviar datos del jugador
    socket.emit('registered', {
      player: playerData,
      roomId: room.roomId,
      playersInRoom: room.getTotalPlayers(),
      maxPlayers: MAX_PLAYERS_PER_ROOM
    });

    // Notificar a otros en la sala
    room.players.forEach((p, id) => {
      if (id !== socket.id) {
        const s = io.sockets.sockets.get(id);
        if (s) {
          s.emit('playerJoined', {
            username: playerData.username,
            elo: playerData.elo,
            level: playerData.level,
            totalInRoom: room.getTotalPlayers()
          });
        }
      }
    });
  });

  // Acciones del jugador
  socket.on('playerAction', (data) => {
    const room = findPlayerRoom(socket.id);
    if (room) {
      matchmaking.handlePlayerAction(room, socket.id, data.action, data.data || {});
    }
  });

  // Desconexión
  socket.on('disconnect', () => {
    console.log(`❌ Desconexión: ${socket.id}`);
    matchmaking.removePlayer(socket.id);
  });
});

function findPlayerRoom(socketId) {
  for (const [roomId, room] of matchmaking.rooms) {
    if (room.players.has(socketId)) {
      return room;
    }
  }
  return null;
}

// ============================================
// API REST (para consultar stats)
// ============================================
app.get('/api/stats/:username', (req, res) => {
  const player = playerDatabase.players[req.params.username];
  if (player) {
    res.json(player);
  } else {
    res.status(404).json({ error: 'Jugador no encontrado' });
  }
});

app.get('/api/leaderboard', (req, res) => {
  const players = Object.values(playerDatabase.players)
    .sort((a, b) => b.elo - a.elo)
    .slice(0, 50);
  res.json(players);
});

app.get('/api/rooms', (req, res) => {
  const rooms = [];
  matchmaking.rooms.forEach((room, id) => {
    rooms.push({
      id,
      state: room.state,
      players: room.getTotalPlayers(),
      maxPlayers: MAX_PLAYERS_PER_ROOM,
      avgElo: matchmaking.getRoomAverageElo(room)
    });
  });
  res.json(rooms);
});

// ============================================
// INICIAR SERVIDOR
// ============================================
server.listen(PORT, () => {
  console.log(`
  ╔══════════════════════════════════════════╗
  ║   🎮 BATTLE ROYALE 2D - SERVIDOR       ║
  ║   Puerto: ${PORT}                          ║
  ║   Salas máx: ${MAX_PLAYERS_PER_ROOM} jugadores           ║
  ║   Map size: ${MAP_WIDTH}x${MAP_HEIGHT}              ║
  ╚══════════════════════════════════════════╝
  `);
});
