# 🎮 Battle Royale 2D

Juego multijugador 2D estilo Battle Royale con vista top-down, desarrollado con Phaser.js y Socket.io.

## 🏗️ Estructura del Proyecto

```
battle-royale-2d/
├── server.js              # Servidor Node.js con Socket.io
├── package.json           # Dependencias del proyecto
├── data/
│   └── players.json       # Base de datos local de jugadores
├── public/
│   ├── index.html         # Cliente HTML5
│   ├── game.js            # Lógica del cliente con Phaser.js
│   ├── css/
│   │   └── style.css      # Estilos del lobby y UI
│   └── assets/
│       ├── sprites/       # Sprites del juego
│       └── audio/         # Efectos de sonido
└── README.md              # Este archivo
```

## 🚀 Instalación

```bash
npm install
npm start
```

El servidor se ejecuta en `http://localhost:3000`

## 🎯 Mecánicas

### Matchmaking
- Sistema ELO para emparejamiento justo
- Salas de exactamente 16 jugadores
- Llenado automático con bots IA si no hay suficientes jugadores

### Fases de Juego
1. **Lobby** - Esperando jugadores (15s máximo)
2. **Helicóptero** - Vista del mapa, botón para saltar
3. **Paracaídas** - Caída hacia el punto elegido
4. **Batalla** - Loot, combate, zona que se encoge
5. **Resultados** - Puntuación y ranking

### Sistema de Puntuación
| Posición | Puntos Base |
|----------|-------------|
| 1ro      | 100 pts     |
| 2do      | 90 pts      |
| 3ro      | 80 pts      |
| ...      | ...         |
| 16vo     | 5 pts       |

- **Por eliminación**: +25 pts por kill
- **Multiplicador por nivel**: Nivel bajo = x2.0, Nivel alto = x0.5
- **Niveles**: 1-10 basados en ELO acumulado

### Bots IA
- Comportamientos: looting, fighting, fleeing, roaming
- Precisión y agresividad variable
- Reacción con delay realista

## 📡 API Endpoints

- `GET /api/stats/:username` - Estadísticas de un jugador
- `GET /api/leaderboard` - Top 50 jugadores
- `GET /api/rooms` - Estado de las salas activas

## 🔧 Tecnologías

- **Frontend**: HTML5 Canvas + Phaser.js
- **Backend**: Node.js + Express + Socket.io
- **Base de datos**: JSON local (players.json)
