/**
 * ============================================
 * BATTLE ROYALE 2D - CLIENTE (game.js)
 * ============================================
 * Escenas Phaser.js:
 * - BootScene: Carga assets
 * - HelicopterScene: Fase del helicóptero
 * - DropScene: Fase de paracaídas
 * - BattleScene: Juego principal
 * ============================================
 */

// ============================================
// VARIABLES GLOBALES
// ============================================
let socket = null;
let myUsername = '';
let myPlayerData = null;
let currentRoom = null;
let game = null;
let gameState = {
    entities: [],
    zone: null,
    loot: [],
    alive: 16,
    myHealth: 100,
    myArmor: 0,
    myWeapon: null,
    myAmmo: 0,
    myKills: 0,
    myX: 0,
    myY: 0,
    myAngle: 0,
    keys: {},
    mouse: { x: 0, y: 0, down: false },
    lastShootTime: 0,
    helicopterProgress: 0,
    helicopterPath: null,
    isDropping: false,
    dropTarget: null
};

// ============================================
// CONEXIÓN SOCKET.IO
// ============================================
function initSocket() {
    socket = io();

    socket.on('connect', () => {
        console.log('✅ Conectado al servidor');
        document.getElementById('server-status').textContent = 'Conectado ✓';
        document.getElementById('server-status').className = 'connected';
    });

    socket.on('disconnect', () => {
        console.log('❌ Desconectado del servidor');
        document.getElementById('server-status').textContent = 'Desconectado ✗';
        document.getElementById('server-status').className = 'disconnected';
    });

    // Registro exitoso
    socket.on('registered', (data) => {
        myPlayerData = data.player;
        currentRoom = data.roomId;
        showScreen('lobby');
        updateLobbyUI(data);
    });

    // Jugador se unió a la sala
    socket.on('playerJoined', (data) => {
        addPlayerToLobby(data);
        document.getElementById('lobby-player-count').textContent = `${data.totalInRoom}/16`;
    });

    // Countdown
    socket.on('countdown', (data) => {
        document.getElementById('lobby-countdown').style.display = 'block';
        document.getElementById('lobby-waiting').style.display = 'none';
        document.getElementById('countdown-number').textContent = data.seconds;
    });

    // Inicio del juego
    socket.on('gameStart', (data) => {
        gameState.helicopterPath = data.helicopterPath;
        gameState.mapWidth = data.mapWidth;
        gameState.mapHeight = data.mapHeight;
        showScreen('game');
        startHelicopterScene();
    });

    // Actualización del helicóptero
    socket.on('helicopterUpdate', (data) => {
        gameState.helicopterProgress = data.progress;
        gameState.heliX = data.heliX;
        gameState.heliY = data.heliY;
        gameState.entities = data.entities;
    });

    // Inicio de batalla
    socket.on('battleStart', (data) => {
        gameState.loot = data.loot;
        gameState.zone = data.zone;
        startBattleScene();
    });

    // Estado del juego (tick)
    socket.on('gameState', (data) => {
        gameState.entities = data.entities;
        gameState.zone = data.zone;
        gameState.alive = data.alive;
        updateHUD(data);
        updateMinimap();
        updateKillFeed(data.killFeed);
    });

    // Loot recogido
    socket.on('lootPicked', (data) => {
        const item = data.item;
        if (item.type === 'weapon') {
            gameState.myWeapon = item.type;
            gameState.myAmmo = 30;
            showNotification(`🔫 Recogiste: ${item.type}`, 'success');
        } else if (item.type === 'ammo') {
            gameState.myAmmo += item.amount;
            showNotification(`📦 Munición +${item.amount}`, 'info');
        } else if (item.type === 'health') {
            gameState.myHealth = Math.min(100, gameState.myHealth + item.amount);
            showNotification(`❤️ Salud +${item.amount}`, 'success');
        } else if (item.type === 'armor') {
            gameState.myArmor = Math.min(100, gameState.myArmor + item.amount);
            showNotification(`🛡️ Armadura +${item.amount}`, 'info');
        }
        updateWeaponHUD();
    });

    // Loot removido del mapa
    socket.on('lootRemoved', (data) => {
        gameState.loot = gameState.loot.filter(l => l.id !== data.lootId);
    });

    // Daño recibido
    socket.on('damaged', (data) => {
        gameState.myHealth = data.health;
        showNotification(`💥 ${data.from} te hizo ${Math.round(data.damage)} de daño!`, 'damage');
        updateHealthHUD();
    });

    // Disparo de otro jugador
    socket.on('playerShot', (data) => {
        // Efecto visual en el juego
        if (currentBattleScene) {
            currentBattleScene.addBulletEffect(data.shooterId, data.targetX, data.targetY);
        }
    });

    // Jugador eliminado
    socket.on('playerEliminated', (data) => {
        gameState.alive = data.alive;
        if (data.killer === myUsername) {
            gameState.myKills++;
            showNotification(`💀 Eliminaste a ${data.victim}!`, 'success');
        }
    });

    // Zona se encoge
    socket.on('zoneShrink', (data) => {
        gameState.zone = data.zone;
        showNotification('⚠️ ¡La zona se está encogiendo!', 'warning');
    });

    // Fin del juego
    socket.on('gameEnd', (data) => {
        showResults(data);
    });

    socket.on('gameOver', (data) => {
        // Esperar a que gameEnd llegue con datos personales
    });
}

// ============================================
// GESTIÓN DE PANTALLAS
// ============================================
function showScreen(screenName) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    const screen = document.getElementById(`${screenName}-screen`);
    if (screen) {
        screen.classList.add('active');
    }

    if (screenName === 'game') {
        document.getElementById('game-hud').style.display = 'block';
    } else {
        document.getElementById('game-hud').style.display = 'none';
    }
}

// ============================================
// LOGIN
// ============================================
document.getElementById('play-btn').addEventListener('click', () => {
    const username = document.getElementById('username-input').value.trim();
    if (username.length < 2) {
        showNotification('❌ El nombre debe tener al menos 2 caracteres', 'warning');
        return;
    }
    myUsername = username;
    socket.emit('register', { username });
    showNotification(`🎮 Conectando como ${username}...`, 'info');
});

document.getElementById('username-input').addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
        document.getElementById('play-btn').click();
    }
});

// ============================================
// LOBBY UI
// ============================================
function updateLobbyUI(data) {
    document.getElementById('lobby-room-id').textContent = data.roomId;
    document.getElementById('lobby-player-count').textContent = `${data.playersInRoom}/${data.maxPlayers}`;
    document.getElementById('lobby-elo').textContent = data.player.elo;
    document.getElementById('lobby-level').textContent = data.player.level;
}

function addPlayerToLobby(data) {
    const list = document.getElementById('lobby-player-list');
    const li = document.createElement('li');
    li.innerHTML = `
        <span>👤 ${data.username}</span>
        <span class="player-elo">ELO: ${data.elo} | Nv.${data.level}</span>
    `;
    list.appendChild(li);
}

// ============================================
// ESCENA DEL HELICÓPTERO (Phaser)
// ============================================
let helicopterScene = null;

function startHelicopterScene() {
    // Destruir juego previo si existe
    if (game) {
        game.destroy(true);
        game = null;
    }

    const config = {
        type: Phaser.AUTO,
        width: window.innerWidth,
        height: window.innerHeight,
        parent: 'game-container',
        scene: {
            preload: heliPreload,
            create: heliCreate,
            update: heliUpdate
        },
        scale: {
            mode: Phaser.Scale.RESIZE,
            autoCenter: Phaser.Scale.CENTER_BOTH
        }
    };

    game = new Phaser.Game(config);
    document.getElementById('jump-btn-container').style.display = 'block';
    document.getElementById('parachute-indicator').style.display = 'none';
}

function heliPreload() {
    // Generar texturas proceduralmente
    this.generateTexture('map-tile', 64, 64, (graphics) => {
        // Terreno verde con variaciones
        const shade = Math.random() * 30;
        graphics.fillStyle(0x2d5a1b + shade, 1);
        graphics.fillRect(0, 0, 64, 64);
        // Detalles
        graphics.fillStyle(0x1a3d0f, 0.3);
        for (let i = 0; i < 5; i++) {
            graphics.fillCircle(Math.random() * 64, Math.random() * 64, 3 + Math.random() * 5);
        }
    });

    this.generateTexture('player-dot', 16, 16, (graphics) => {
        graphics.fillStyle(0x00ff88, 1);
        graphics.fillCircle(8, 8, 7);
        graphics.fillStyle(0xffffff, 0.5);
        graphics.fillCircle(6, 6, 3);
    });

    this.generateTexture('enemy-dot', 16, 16, (graphics) => {
        graphics.fillStyle(0xff4444, 1);
        graphics.fillCircle(8, 8, 7);
    });

    this.generateTexture('helicopter', 40, 20, (graphics) => {
        graphics.fillStyle(0x555555, 1);
        graphics.fillRect(5, 5, 30, 10);
        graphics.fillStyle(0x333333, 1);
        graphics.fillRect(0, 8, 40, 4);
        graphics.fillStyle(0x888888, 1);
        graphics.fillRect(15, 0, 2, 20);
    });

    this.generateTexture('loot-item', 12, 12, (graphics) => {
        graphics.fillStyle(0xffc800, 1);
        graphics.fillCircle(6, 6, 5);
        graphics.lineStyle(1, 0xffffff, 0.5);
        graphics.strokeCircle(6, 6, 5);
    });
}

function heliCreate() {
    helicopterScene = this;
    const cam = this.cameras.main;

    // Fondo del mapa (vista top-down simplificada)
    this.mapGraphics = this.add.graphics();
    drawMapView(this, gameState.mapWidth || 4000, gameState.mapHeight || 4000);

    // Escala para que el mapa quepa en pantalla
    this.mapScale = Math.min(cam.width / (gameState.mapWidth || 4000), cam.height / (gameState.mapHeight || 4000)) * 0.8;

    // Helicóptero
    this.heliSprite = this.add.image(cam.width / 2, cam.height / 2, 'helicopter');
    this.heliSprite.setScale(2);

    // Jugadores en el helicóptero (puntos)
    this.heliPlayers = [];
    for (let i = 0; i < 16; i++) {
        const dot = this.add.circle(
            cam.width / 2 + (Math.random() - 0.5) * 30,
            cam.height / 2 + (Math.random() - 0.5) * 15,
            5, 0x00ff88
        );
        this.heliPlayers.push(dot);
    }

    // Texto informativo
    this.heliText = this.add.text(cam.width / 2, 50, '🚁 Sobrevolando el mapa - ¡Elige dónde saltar!', {
        fontSize: '20px',
        color: '#ffffff',
        backgroundColor: '#00000088',
        padding: { x: 15, y: 8 },
        align: 'center'
    }).setOrigin(0.5);

    // Click para marcar punto de salto
    this.input.on('pointerdown', (pointer) => {
        if (this.dropMarker) this.dropMarker.destroy();
        this.dropMarkerX = pointer.x;
        this.dropMarkerY = pointer.y;
        this.dropMarker = this.add.circle(pointer.x, pointer.y, 10, 0xff6b35, 0.7);
        this.dropMarker.setStrokeStyle(2, 0xffffff);

        // Cruz
        this.add.rectangle(pointer.x, pointer.y, 20, 2, 0xffffff).setOrigin(0.5);
        this.add.rectangle(pointer.x, pointer.y, 2, 20, 0xffffff).setOrigin(0.5);
    });

    // Botón de salto
    document.getElementById('jump-btn').onclick = () => {
        let targetX, targetY;
        if (this.dropMarkerX !== undefined) {
            // Convertir coords de pantalla a coords del mapa
            const offsetX = (this.cameras.main.width - (gameState.mapWidth || 4000) * this.mapScale) / 2;
            const offsetY = (this.cameras.main.height - (gameState.mapHeight || 4000) * this.mapScale) / 2;
            targetX = (this.dropMarkerX - offsetX) / this.mapScale;
            targetY = (this.dropMarkerY - offsetY) / this.mapScale;
        } else {
            // Saltar en posición actual del helicóptero
            targetX = gameState.heliX || 2000;
            targetY = gameState.heliY || 2000;
        }

        socket.emit('playerAction', {
            action: 'jump',
            data: { x: targetX, y: targetY }
        });

        gameState.isDropping = true;
        gameState.dropTarget = { x: targetX, y: targetY };
        document.getElementById('jump-btn-container').style.display = 'none';
        document.getElementById('parachute-indicator').style.display = 'block';

        // Iniciar transición de caída
        startDropPhase(this, targetX, targetY);
    };
}

function heliUpdate() {
    if (!helicopterScene) return;
    const cam = helicopterScene.cameras.main;

    // Mover helicóptero según progreso
    if (gameState.helicopterPath) {
        const path = gameState.helicopterPath;
        const progress = gameState.helicopterProgress || 0;
        const hx = path.startX + (path.endX - path.startX) * progress;
        const hy = path.startY + (path.endY - path.startY) * progress;

        const offsetX = (cam.width - (gameState.mapWidth || 4000) * helicopterScene.mapScale) / 2;
        const offsetY = (cam.height - (gameState.mapHeight || 4000) * helicopterScene.mapScale) / 2;

        const screenX = offsetX + hx * helicopterScene.mapScale;
        const screenY = offsetY + hy * helicopterScene.mapScale;

        helicopterScene.heliSprite.setPosition(screenX, screenY);

        // Actualizar ángulo del helicóptero
        const angle = Math.atan2(path.endY - path.startY, path.endX - path.startX);
        helicopterScene.heliSprite.setRotation(angle);

        // Mover puntos de jugadores con el helicóptero
        helicopterScene.heliPlayers.forEach((dot, i) => {
            dot.setPosition(
                screenX + Math.sin(Date.now() / 500 + i) * 12,
                screenY + Math.cos(Date.now() / 500 + i) * 8
            );
        });
    }
}

function startDropPhase(scene, targetX, targetY) {
    // Animación de caída
    const cam = scene.cameras.main;
    const mapScale = scene.mapScale;
    const offsetX = (cam.width - (gameState.mapWidth || 4000) * mapScale) / 2;
    const offsetY = (cam.height - (gameState.mapHeight || 4000) * mapScale) / 2;

    const targetScreenX = offsetX + targetX * mapScale;
    const targetScreenY = offsetY + targetY * mapScale;

    // Crear efecto de paracaídas
    const parachute = scene.add.circle(
        scene.heliSprite.x,
        scene.heliSprite.y,
        8, 0x00ff88
    );

    // Sombra que crece
    const shadow = scene.add.circle(targetScreenX, targetScreenY, 5, 0x000000, 0.3);

    // Animar caída
    scene.tweens.add({
        targets: parachute,
        x: targetScreenX,
        y: targetScreenY,
        duration: 3000,
        ease: 'Quad.easeIn',
        onUpdate: () => {
            const progress = 1 - (parachute.y / cam.height);
            shadow.setScale(1 + (1 - progress) * 3);
            shadow.setAlpha(0.3 + (1 - progress) * 0.4);
        },
        onComplete: () => {
            document.getElementById('parachute-indicator').style.display = 'none';
            shadow.destroy();
            parachute.destroy();
        }
    });

    // Destruir elementos del helicóptero
    scene.heliSprite.destroy();
    scene.heliPlayers.forEach(d => d.destroy());
    if (scene.heliText) scene.heliText.destroy();
}

// ============================================
// ESCENA DE BATALLA (Phaser)
// ============================================
let currentBattleScene = null;

function startBattleScene() {
    if (game) {
        game.destroy(true);
        game = null;
    }

    const config = {
        type: Phaser.AUTO,
        width: window.innerWidth,
        height: window.innerHeight,
        parent: 'game-container',
        physics: {
            default: 'arcade',
            arcade: { debug: false }
        },
        scene: {
            preload: battlePreload,
            create: battleCreate,
            update: battleUpdate
        },
        scale: {
            mode: Phaser.Scale.RESIZE,
            autoCenter: Phaser.Scale.CENTER_BOTH
        },
        input: {
            activePointers: 1
        }
    };

    game = new Phaser.Game(config);
}

function battlePreload() {
    this.generateTexture('player', 24, 24, (graphics) => {
        graphics.fillStyle(0x00ff88, 1);
        graphics.fillCircle(12, 12, 11);
        graphics.fillStyle(0x00cc66, 1);
        graphics.fillCircle(12, 12, 8);
        graphics.fillStyle(0xffffff, 0.3);
        graphics.fillCircle(9, 9, 4);
    });

    this.generateTexture('enemy', 24, 24, (graphics) => {
        graphics.fillStyle(0xff4444, 1);
        graphics.fillCircle(12, 12, 11);
        graphics.fillStyle(0xcc2222, 1);
        graphics.fillCircle(12, 12, 8);
        graphics.fillStyle(0xffffff, 0.3);
        graphics.fillCircle(9, 9, 4);
    });

    this.generateTexture('bot', 24, 24, (graphics) => {
        graphics.fillStyle(0xff8800, 1);
        graphics.fillCircle(12, 12, 11);
        graphics.fillStyle(0xcc6600, 1);
        graphics.fillCircle(12, 12, 8);
    });

    this.generateTexture('bullet', 6, 6, (graphics) => {
        graphics.fillStyle(0xffff00, 1);
        graphics.fillCircle(3, 3, 3);
    });

    this.generateTexture('loot-weapon', 20, 20, (graphics) => {
        graphics.fillStyle(0xff6600, 1);
        graphics.fillRect(2, 8, 16, 4);
        graphics.fillRect(14, 4, 4, 12);
        graphics.fillStyle(0xffaa00, 0.5);
        graphics.fillRect(4, 9, 10, 2);
    });

    this.generateTexture('loot-ammo', 16, 16, (graphics) => {
        graphics.fillStyle(0xffcc00, 1);
        graphics.fillRect(3, 3, 10, 10);
        graphics.fillStyle(0xaa8800, 1);
        graphics.fillRect(5, 5, 6, 6);
    });

    this.generateTexture('loot-health', 16, 16, (graphics) => {
        graphics.fillStyle(0xff0044, 1);
        graphics.fillRect(6, 2, 4, 12);
        graphics.fillRect(2, 6, 12, 4);
    });

    this.generateTexture('loot-armor', 16, 16, (graphics) => {
        graphics.fillStyle(0x0088ff, 1);
        graphics.fillRoundedRect(2, 2, 12, 12, 3);
        graphics.fillStyle(0x00aaff, 0.5);
        graphics.fillRoundedRect(4, 4, 8, 8, 2);
    });

    this.generateTexture('tree', 30, 40, (graphics) => {
        graphics.fillStyle(0x4a2800, 1);
        graphics.fillRect(12, 25, 6, 15);
        graphics.fillStyle(0x1a6b1a, 1);
        graphics.fillCircle(15, 15, 14);
        graphics.fillStyle(0x228b22, 0.7);
        graphics.fillCircle(12, 12, 10);
    });

    this.generateTexture('rock', 25, 20, (graphics) => {
        graphics.fillStyle(0x666666, 1);
        graphics.fillEllipse(12, 10, 22, 18);
        graphics.fillStyle(0x888888, 0.5);
        graphics.fillEllipse(10, 8, 12, 10);
    });

    this.generateTexture('building', 60, 60, (graphics) => {
        graphics.fillStyle(0x555555, 1);
        graphics.fillRect(0, 0, 60, 60);
        graphics.fillStyle(0x444444, 1);
        graphics.fillRect(5, 5, 50, 50);
        graphics.fillStyle(0x666666, 1);
        graphics.fillRect(20, 45, 20, 15);
        // Ventanas
        graphics.fillStyle(0x88ccff, 0.5);
        graphics.fillRect(10, 10, 12, 12);
        graphics.fillRect(38, 10, 12, 12);
        graphics.fillRect(10, 28, 12, 12);
        graphics.fillRect(38, 28, 12, 12);
    });
}

function battleCreate() {
    currentBattleScene = this;
    const MAP_W = gameState.mapWidth || 4000;
    const MAP_H = gameState.mapHeight || 4000;

    // Mundo del tamaño del mapa
    this.physics.world.setBounds(0, 0, MAP_W, MAP_H);

    // Fondo del mapa
    this.mapBg = this.add.graphics();
    drawDetailedMap(this, MAP_W, MAP_H);

    // Objetos decorativos (árboles, rocas, edificios)
    this.obstacles = this.add.group();
    generateObstacles(this, MAP_W, MAP_H);

    // Loot en el mapa
    this.lootSprites = {};
    if (gameState.loot) {
        gameState.loot.forEach(item => {
            let textureKey = 'loot-weapon';
            if (item.type === 'ammo') textureKey = 'loot-ammo';
            else if (item.type === 'health') textureKey = 'loot-health';
            else if (item.type === 'armor') textureKey = 'loot-armor';

            const sprite = this.add.image(item.x, item.y, textureKey);
            sprite.setAlpha(0.9);
            // Animación de flotación
            this.tweens.add({
                targets: sprite,
                y: item.y - 3,
                duration: 1000 + Math.random() * 500,
                yoyo: true,
                repeat: -1,
                ease: 'Sine.easeInOut'
            });
            this.lootSprites[item.id] = sprite;
        });
    }

    // Jugador (yo)
    this.player = this.physics.add.sprite(gameState.myX || MAP_W / 2, gameState.myY || MAP_H / 2, 'player');
    this.player.setCollideWorldBounds(true);
    this.player.setDepth(10);

    // Cámara sigue al jugador
    this.cameras.main.startFollow(this.player, true, 0.1, 0.1);
    this.cameras.main.setZoom(1.5);

    // Entidades (otros jugadores)
    this.entitySprites = {};

    // Balas/efectos visuales
    this.bullets = [];

    // Zona visual
    this.zoneGraphics = this.add.graphics();
    this.zoneGraphics.setDepth(5);

    // Indicador de pickup
    this.pickupText = this.add.text(0, 0, '', {
        fontSize: '14px',
        color: '#ffc800',
        backgroundColor: '#000000aa',
        padding: { x: 8, y: 4 }
    }).setDepth(20).setVisible(false);

    // Input
    this.cursors = this.input.keyboard.createCursorKeys();
    this.wasd = this.input.keyboard.addKeys('W,S,A,D');
    this.shiftKey = this.input.keyboard.addKey('SHIFT');

    // Mouse
    this.input.on('pointerdown', (pointer) => {
        gameState.mouse.down = true;
        handleShoot(this, pointer);
    });

    this.input.on('pointerup', () => {
        gameState.mouse.down = false;
    });

    this.input.on('pointermove', (pointer) => {
        gameState.mouse.x = pointer.worldX;
        gameState.mouse.y = pointer.worldY;
    });

    // Auto-pickup al acercarse al loot
    this.time.addEvent({
        delay: 200,
        loop: true,
        callback: () => checkLootPickup(this)
    });
}

function battleUpdate() {
    if (!currentBattleScene || !currentBattleScene.player) return;
    const scene = currentBattleScene;
    const player = scene.player;
    const speed = gameState.shiftKey?.isDown ? 250 : 160;

    // Movimiento
    let vx = 0, vy = 0;
    if (this.wasd.W?.isDown || this.cursors.up?.isDown) vy = -speed;
    if (this.wasd.S?.isDown || this.cursors.down?.isDown) vy = speed;
    if (this.wasd.A?.isDown || this.cursors.left?.isDown) vx = -speed;
    if (this.wasd.D?.isDown || this.cursors.right?.isDown) vx = speed;

    // Normalizar diagonal
    if (vx !== 0 && vy !== 0) {
        vx *= 0.707;
        vy *= 0.707;
    }

    player.setVelocity(vx, vy);

    // Ángulo hacia el mouse
    const pointer = this.input.activePointer;
    const angle = Phaser.Math.Angle.Between(
        player.x, player.y,
        pointer.worldX, pointer.worldY
    );
    player.setRotation(angle);
    gameState.myAngle = angle;

    // Actualizar posición en servidor
    gameState.myX = player.x;
    gameState.myY = player.y;
    socket.emit('playerAction', {
        action: 'move',
        data: { x: player.x, y: player.y, angle }
    });

    // Disparo automático si se mantiene click
    if (gameState.mouse.down && gameState.myWeapon) {
        const now = Date.now();
        const fireRate = getFireRate(gameState.myWeapon);
        if (now - gameState.lastShootTime > fireRate) {
            gameState.lastShootTime = now;
            handleShoot(scene, pointer);
        }
    }

    // Actualizar sprites de entidades
    updateEntitySprites(scene);

    // Dibujar zona
    drawZone(scene);

    // Verificar zona de daño
    if (gameState.zone) {
        const dist = Phaser.Math.Distance.Between(
            player.x, player.y,
            gameState.zone.x, gameState.zone.y
        );
        if (dist > gameState.zone.radius) {
            // Efecto visual de estar fuera de zona
            scene.cameras.main.setTint(0xff0000);
            scene.time.delayedCall(100, () => {
                if (scene.cameras.main) scene.cameras.main.clearTint();
            });
        }
    }
}

function handleShoot(scene, pointer) {
    if (!gameState.myWeapon || gameState.myAmmo <= 0) return;

    const player = scene.player;
    const angle = Phaser.Math.Angle.Between(player.x, player.y, pointer.worldX, pointer.worldY);
    const range = getWeaponRange(gameState.myWeapon);

    const targetX = player.x + Math.cos(angle) * range;
    const targetY = player.y + Math.sin(angle) * range;

    // Efecto visual de bala
    const bullet = scene.add.circle(player.x, player.y, 3, 0xffff00);
    scene.tweens.add({
        targets: bullet,
        x: targetX,
        y: targetY,
        duration: 150,
        onComplete: () => bullet.destroy()
    });

    // Efecto de flash en el arma
    const flash = scene.add.circle(player.x + Math.cos(angle) * 15, player.y + Math.sin(angle) * 15, 6, 0xffaa00, 0.8);
    scene.time.delayedCall(50, () => flash.destroy());

    // Enviar al servidor
    gameState.myAmmo--;
    updateWeaponHUD();
    socket.emit('playerAction', {
        action: 'shoot',
        data: { targetX, targetY }
    });
}

function checkLootPickup(scene) {
    if (!scene.player || !gameState.loot) return;

    const player = scene.player;
    let nearestLoot = null;
    let nearestDist = 50; // Radio de pickup

    gameState.loot.forEach(item => {
        const dist = Phaser.Math.Distance.Between(player.x, player.y, item.x, item.y);
        if (dist < nearestDist) {
            nearestDist = dist;
            nearestLoot = item;
        }
    });

    if (nearestLoot) {
        scene.pickupText.setPosition(nearestLoot.x, nearestLoot.y - 20);
        scene.pickupText.setText(`[E] ${nearestLoot.type}`);
        scene.pickupText.setVisible(true);

        // Auto-pickup
        socket.emit('playerAction', {
            action: 'pickup',
            data: { lootId: nearestLoot.id }
        });
    } else {
        scene.pickupText.setVisible(false);
    }
}

function updateEntitySprites(scene) {
    if (!gameState.entities) return;

    const myId = socket.id;
    const existingIds = new Set();

    gameState.entities.forEach(entity => {
        if (entity.id === myId) return;
        if (!entity.alive) return;

        existingIds.add(entity.id);

        if (!scene.entitySprites[entity.id]) {
            const textureKey = entity.isBot ? 'bot' : 'enemy';
            const sprite = scene.add.sprite(entity.x, entity.y, textureKey);
            sprite.setDepth(8);

            // Nombre encima
            const nameText = scene.add.text(entity.x, entity.y - 20, entity.username, {
                fontSize: '10px',
                color: entity.isBot ? '#ff8800' : '#ff4444',
                align: 'center'
            }).setOrigin(0.5).setDepth(9);

            scene.entitySprites[entity.id] = { sprite, nameText };
        }

        const sprites = scene.entitySprites[entity.id];
        sprites.sprite.setPosition(entity.x, entity.y);
        sprites.sprite.setRotation(entity.angle || 0);
        sprites.nameText.setPosition(entity.x, entity.y - 20);

        // Barra de vida encima del enemigo
        if (entity.health < 100) {
            if (!sprites.healthBar) {
                sprites.healthBar = scene.add.graphics().setDepth(9);
            }
            sprites.healthBar.clear();
            sprites.healthBar.fillStyle(0x333333, 0.8);
            sprites.healthBar.fillRect(entity.x - 15, entity.y - 30, 30, 4);
            sprites.healthBar.fillStyle(entity.health > 50 ? 0x00ff00 : 0xff0000, 1);
            sprites.healthBar.fillRect(entity.x - 15, entity.y - 30, 30 * (entity.health / 100), 4);
        }
    });

    // Eliminar sprites de jugadores que ya no existen o murieron
    Object.keys(scene.entitySprites).forEach(id => {
        if (!existingIds.has(id)) {
            scene.entitySprites[id].sprite.destroy();
            scene.entitySprites[id].nameText.destroy();
            if (scene.entitySprites[id].healthBar) scene.entitySprites[id].healthBar.destroy();
            delete scene.entitySprites[id];
        }
    });
}

function drawZone(scene) {
    if (!gameState.zone || !scene.zoneGraphics) return;
    const g = scene.zoneGraphics;
    g.clear();

    // Zona segura (círculo)
    g.lineStyle(3, 0x00aaff, 0.8);
    g.strokeCircle(gameState.zone.x, gameState.zone.y, gameState.zone.radius);

    // Área fuera de zona (oscurecida)
    g.fillStyle(0xff0000, 0.1);
    // Dibujar un rect grande con un círculo "recortado" visualmente
    const MAP_W = gameState.mapWidth || 4000;
    const MAP_H = gameState.mapHeight || 4000;
    g.fillRect(0, 0, MAP_W, MAP_H);

    // Limpiar el área de la zona segura
    g.fillStyle(0x000000, 0);
    g.fillCircle(gameState.zone.x, gameState.zone.y, gameState.zone.radius);
}

// ============================================
// FUNCIONES AUXILIARES DEL JUEGO
// ============================================
function drawMapView(scene, mapW, mapH) {
    const g = scene.mapGraphics;
    // Fondo verde
    g.fillStyle(0x2d5a1b, 1);
    g.fillRect(0, 0, mapW, mapH);

    // Variaciones de terreno
    for (let i = 0; i < 200; i++) {
        const shade = 0x1a4a10 + Math.floor(Math.random() * 0x102010);
        g.fillStyle(shade, 0.3);
        g.fillCircle(
            Math.random() * mapW,
            Math.random() * mapH,
            50 + Math.random() * 150
        );
    }

    // Ríos/caminos
    g.lineStyle(8, 0x2266aa, 0.4);
    g.beginPath();
    g.moveTo(0, mapH * 0.3);
    for (let x = 0; x < mapW; x += 100) {
        g.lineTo(x, mapH * 0.3 + Math.sin(x / 200) * 100);
    }
    g.strokePath();

    // Bordes del mapa
    g.lineStyle(4, 0xff0000, 0.5);
    g.strokeRect(0, 0, mapW, mapH);
}

function drawDetailedMap(scene, mapW, mapH) {
    const g = scene.mapBg;
    // Fondo base
    g.fillStyle(0x2a5216, 1);
    g.fillRect(0, 0, mapW, mapH);

    // Parches de terreno
    for (let i = 0; i < 300; i++) {
        const colors = [0x1e4a0e, 0x356b1f, 0x2d5a1b, 0x3d7a2b, 0x1a3d0f];
        g.fillStyle(colors[Math.floor(Math.random() * colors.length)], 0.4);
        const size = 80 + Math.random() * 200;
        g.fillCircle(Math.random() * mapW, Math.random() * mapH, size);
    }

    // Caminos
    g.lineStyle(15, 0x8B7355, 0.3);
    for (let i = 0; i < 5; i++) {
        g.beginPath();
        let x = Math.random() * mapW;
        let y = Math.random() * mapH;
        g.moveTo(x, y);
        for (let j = 0; j < 10; j++) {
            x += (Math.random() - 0.5) * 800;
            y += (Math.random() - 0.5) * 800;
            g.lineTo(x, y);
        }
        g.strokePath();
    }

    // Agua
    for (let i = 0; i < 3; i++) {
        g.fillStyle(0x1a5588, 0.4);
        const cx = Math.random() * mapW;
        const cy = Math.random() * mapH;
        g.fillEllipse(cx, cy, 200 + Math.random() * 300, 100 + Math.random() * 200);
    }

    // Grid sutil para orientación
    g.lineStyle(1, 0xffffff, 0.03);
    for (let x = 0; x < mapW; x += 200) {
        g.lineBetween(x, 0, x, mapH);
    }
    for (let y = 0; y < mapH; y += 200) {
        g.lineBetween(0, y, mapW, y);
    }

    // Borde del mapa
    g.lineStyle(5, 0xff3333, 0.6);
    g.strokeRect(0, 0, mapW, mapH);
}

function generateObstacles(scene, mapW, mapH) {
    // Árboles
    for (let i = 0; i < 150; i++) {
        const x = Math.random() * mapW;
        const y = Math.random() * mapH;
        const tree = scene.add.image(x, y, 'tree');
        tree.setDepth(3);
        tree.setScale(0.8 + Math.random() * 0.6);
        tree.setAlpha(0.8);
    }

    // Rocas
    for (let i = 0; i < 60; i++) {
        const x = Math.random() * mapW;
        const y = Math.random() * mapH;
        const rock = scene.add.image(x, y, 'rock');
        rock.setDepth(2);
        rock.setScale(0.8 + Math.random() * 1.2);
    }

    // Edificios
    for (let i = 0; i < 15; i++) {
        const x = 200 + Math.random() * (mapW - 400);
        const y = 200 + Math.random() * (mapH - 400);
        const building = scene.add.image(x, y, 'building');
        building.setDepth(4);
        building.setScale(1 + Math.random() * 0.5);
    }
}

function getFireRate(weaponType) {
    const rates = { pistol: 400, shotgun: 1000, rifle: 200, sniper: 1500, smg: 100 };
    return rates[weaponType] || 300;
}

function getWeaponRange(weaponType) {
    const ranges = { pistol: 300, shotgun: 150, rifle: 500, sniper: 800, smg: 250 };
    return ranges[weaponType] || 300;
}

// ============================================
// HUD UPDATES
// ============================================
function updateHUD(data) {
    document.getElementById('hud-alive-count').textContent = data.alive;
}

function updateHealthHUD() {
    const fill = document.getElementById('health-fill');
    const text = document.getElementById('health-text');
    fill.style.width = `${gameState.myHealth}%`;
    text.textContent = Math.round(gameState.myHealth);

    if (gameState.myHealth < 30) {
        fill.style.background = 'linear-gradient(90deg, #ff0000, #ff3333)';
    } else if (gameState.myHealth < 60) {
        fill.style.background = 'linear-gradient(90deg, #ff6600, #ff8844)';
    } else {
        fill.style.background = 'linear-gradient(90deg, #ff0040, #ff4444)';
    }
}

function updateWeaponHUD() {
    const nameEl = document.getElementById('hud-weapon-name');
    const ammoEl = document.getElementById('hud-ammo');
    const armorFill = document.getElementById('armor-fill');
    const armorText = document.getElementById('armor-text');

    nameEl.textContent = gameState.myWeapon ? `🔫 ${gameState.myWeapon}` : 'Sin arma';
    ammoEl.textContent = gameState.myWeapon ? `🔹 ${gameState.myAmmo}` : '';
    armorFill.style.width = `${gameState.myArmor}%`;
    armorText.textContent = Math.round(gameState.myArmor);
    document.getElementById('hud-kills').textContent = gameState.myKills;
}

function updateMinimap() {
    const canvas = document.getElementById('minimap-canvas');
    const ctx = canvas.getContext('2d');
    const size = 150;
    const mapW = gameState.mapWidth || 4000;
    const mapH = gameState.mapHeight || 4000;
    const scale = size / Math.max(mapW, mapH);

    // Limpiar
    ctx.fillStyle = '#1a3d0f';
    ctx.fillRect(0, 0, size, size);

    // Zona
    if (gameState.zone) {
        ctx.beginPath();
        ctx.arc(gameState.zone.x * scale, gameState.zone.y * scale, gameState.zone.radius * scale, 0, Math.PI * 2);
        ctx.strokeStyle = '#00aaff';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Área fuera de zona
        ctx.fillStyle = 'rgba(255, 0, 0, 0.15)';
        ctx.fillRect(0, 0, size, size);
        ctx.clearRect(0, 0, size, size);
        ctx.fillStyle = '#1a3d0f';
        ctx.fillRect(0, 0, size, size);
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, size, size);
        ctx.arc(gameState.zone.x * scale, gameState.zone.y * scale, gameState.zone.radius * scale, 0, Math.PI * 2, true);
        ctx.fillStyle = 'rgba(255, 50, 50, 0.3)';
        ctx.fill();
        ctx.restore();
    }

    // Entidades
    if (gameState.entities) {
        gameState.entities.forEach(entity => {
            if (!entity.alive) return;
            const ex = entity.x * scale;
            const ey = entity.y * scale;

            if (entity.id === socket.id) {
                // Yo
                ctx.fillStyle = '#00ff88';
                ctx.beginPath();
                ctx.arc(ex, ey, 4, 0, Math.PI * 2);
                ctx.fill();
            } else {
                // Otros
                ctx.fillStyle = entity.isBot ? '#ff8800' : '#ff4444';
                ctx.beginPath();
                ctx.arc(ex, ey, 2, 0, Math.PI * 2);
                ctx.fill();
            }
        });
    }

    // Borde
    ctx.strokeStyle = '#ffffff44';
    ctx.lineWidth = 1;
    ctx.strokeRect(0, 0, size, size);
}

function updateKillFeed(killFeed) {
    const feedEl = document.getElementById('kill-feed');
    feedEl.innerHTML = '';

    if (!killFeed) return;

    killFeed.slice(-5).forEach(kill => {
        const entry = document.createElement('div');
        entry.className = 'kill-entry';
        if (kill.killer) {
            entry.innerHTML = `<strong>${kill.killer}</strong> ☠️ ${kill.victim}`;
        } else {
            entry.innerHTML = `${kill.victim} ☠️ <em>${kill.cause}</em>`;
        }
        feedEl.appendChild(entry);
    });
}

// ============================================
// RESULTADOS
// ============================================
function showResults(data) {
    showScreen('results');

    if (data.yourPosition === 1) {
        document.getElementById('results-title').textContent = '👑 ¡VICTORIA ROYALE! 👑';
        document.getElementById('results-title').style.color = '#ffc800';
    } else if (data.yourPosition <= 3) {
        document.getElementById('results-title').textContent = '🏆 ¡Excelente partida!';
        document.getElementById('results-title').style.color = '#00ff88';
    } else {
        document.getElementById('results-title').textContent = '💀 Partida Terminada';
        document.getElementById('results-title').style.color = '#ff4444';
    }

    document.getElementById('result-position').textContent = `#${data.yourPosition}`;
    document.getElementById('result-kills').textContent = data.yourKills;
    document.getElementById('result-elo-gain').textContent = `+${data.eloGain}`;
    document.getElementById('result-new-elo').textContent = data.newElo;
    document.getElementById('result-level').textContent = data.newLevel;

    // Tabla de resultados
    const tbody = document.getElementById('results-tbody');
    tbody.innerHTML = '';

    if (data.results) {
        data.results.sort((a, b) => a.position - b.position);
        data.results.forEach((r, i) => {
            const tr = document.createElement('tr');
            if (r.username === myUsername) tr.className = 'highlight';
            tr.innerHTML = `
                <td>${r.position}°</td>
                <td>${r.username} ${r.username === myUsername ? '(Tú)' : ''}</td>
                <td>${r.kills}</td>
                <td>${r.newElo} (+${r.eloGain})</td>
            `;
            tbody.appendChild(tr);
        });
    }
}

// Botón jugar de nuevo
document.getElementById('play-again-btn').addEventListener('click', () => {
    showScreen('login');
    document.getElementById('lobby-player-list').innerHTML = '';
    document.getElementById('lobby-countdown').style.display = 'none';
    document.getElementById('lobby-waiting').style.display = 'flex';
    gameState = {
        entities: [],
        zone: null,
        loot: [],
        alive: 16,
        myHealth: 100,
        myArmor: 0,
        myWeapon: null,
        myAmmo: 0,
        myKills: 0,
        myX: 0,
        myY: 0,
        myAngle: 0,
        keys: {},
        mouse: { x: 0, y: 0, down: false },
        lastShootTime: 0,
        helicopterProgress: 0,
        helicopterPath: null,
        isDropping: false,
        dropTarget: null
    };
    socket.emit('register', { username: myUsername });
});

// ============================================
// NOTIFICACIONES
// ============================================
function showNotification(message, type = 'info') {
    const container = document.getElementById('notifications');
    const notif = document.createElement('div');
    notif.className = `notification ${type}`;
    notif.textContent = message;
    container.appendChild(notif);

    setTimeout(() => {
        notif.remove();
    }, 3000);
}

// ============================================
// GENERADOR DE TEXTURAS PROCEDURAL
// ============================================
Phaser.Scene.prototype.generateTexture = function(key, width, height, drawFn) {
    const graphics = this.add.graphics();
    drawFn(graphics);
    graphics.generateTexture(key, width, height);
    graphics.destroy();
};

// ============================================
// INICIALIZACIÓN
// ============================================
window.addEventListener('load', () => {
    initSocket();

    // Resize handler
    window.addEventListener('resize', () => {
        if (game) {
            game.scale.resize(window.innerWidth, window.innerHeight);
        }
    });
});
