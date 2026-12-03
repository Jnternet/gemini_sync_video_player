const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');
const { loadConfig } = require('./config');

function sanitizeRoomId(raw) {
  if (typeof raw !== 'string') return 'default';
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
  return cleaned || 'default';
}

function sanitizeName(raw, fallback) {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.trim().slice(0, 24);
  return cleaned || fallback;
}

function computeHashStatus(room, client) {
  if (!client.fileHash) return 'none';
  if (!room.expectedHash) return 'matched';
  return client.fileHash === room.expectedHash ? 'matched' : 'mismatch';
}

function serializeRoom(room) {
  const clients = Array.from(room.clients.values()).map((c) => ({
    id: c.id,
    name: c.name,
    fileName: c.fileName,
    fileSize: c.fileSize,
    fileHash: c.fileHash,
    hashStatus: computeHashStatus(room, c),
    joinedAt: c.joinedAt,
  }));

  return {
    roomId: room.id,
    expectedHash: room.expectedHash,
    expectedFileName: room.expectedFileName,
    expectedFileSize: room.expectedFileSize,
    hashSetBy: room.hashSetBy,
    playback: { ...room.playback },
    clients,
  };
}

function getSeaStaticHandler() {
  let sea = null;
  try {
    sea = require('node:sea');
  } catch {
    return null;
  }
  if (!sea || typeof sea.isSea !== 'function' || !sea.isSea()) {
    return null;
  }

  const assetMap = {
    '/': ['public/index.html', 'text/html; charset=utf-8'],
    '/index.html': ['public/index.html', 'text/html; charset=utf-8'],
    '/css/style.css': ['public/css/style.css', 'text/css; charset=utf-8'],
    '/js/app.js': ['public/js/app.js', 'application/javascript; charset=utf-8'],
    '/js/hasher.js': ['public/js/hasher.js', 'application/javascript; charset=utf-8'],
    '/js/sync-client.js': ['public/js/sync-client.js', 'application/javascript; charset=utf-8'],
  };

  return (req, res, next) => {
    const entry = assetMap[req.path];
    if (!entry) return next();
    const [assetKey, contentType] = entry;
    const content = sea.getAsset(assetKey, 'utf8');
    res.setHeader('Content-Type', contentType);
    res.send(content);
  };
}

function createAppServer(options = {}) {
  const app = express();
  const seaHandler = getSeaStaticHandler();
  if (seaHandler) {
    app.use(seaHandler);
  } else {
    app.use(express.static(path.join(__dirname, 'public')));
  }

  const maxClientsPerRoom = Math.max(0, Number(options.maxClientsPerRoom || 0));
  const rooms = new Map();

  function getOrCreateRoom(roomId) {
    if (!rooms.has(roomId)) {
      rooms.set(roomId, {
        id: roomId,
        expectedHash: null,
        expectedFileName: null,
        expectedFileSize: null,
        hashSetBy: null,
        playback: {
          isPlaying: false,
          currentTime: 0,
          playbackRate: 1,
          updatedAt: Date.now(),
          lastUpdatedBy: null,
        },
        clients: new Map(),
      });
    }
    return rooms.get(roomId);
  }

  function broadcastToRoom(room, payload, excludeClientId = null) {
    const raw = JSON.stringify(payload);
    for (const [id, client] of room.clients.entries()) {
      if (id === excludeClientId) continue;
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(raw);
      }
    }
  }

  function broadcastRoomState(room) {
    broadcastToRoom(room, {
      type: 'room_state',
      serverTime: Date.now(),
      room: serializeRoom(room),
    });
  }

  function broadcastActivity(room, text, level = 'info') {
    broadcastToRoom(room, {
      type: 'activity',
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      text,
      level,
    });
  }

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, rooms: rooms.size });
  });

  app.get('/api/rooms/:roomId', (req, res) => {
    const roomId = sanitizeRoomId(req.params.roomId);
    const room = rooms.get(roomId);
    if (!room) {
      return res.json({ exists: false, roomId, clientCount: 0 });
    }
    return res.json({
      exists: true,
      roomId,
      clientCount: room.clients.size,
      expectedHash: room.expectedHash,
    });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server });

  wss.on('connection', (ws) => {
    const clientId = crypto.randomUUID().slice(0, 8);
    let currentRoom = null;
    let clientRecord = null;

    function leaveCurrentRoom() {
      if (!currentRoom || !clientRecord) return;
      const room = currentRoom;
      const name = clientRecord.name;
      room.clients.delete(clientId);
      currentRoom = null;
      clientRecord = null;

      if (room.clients.size === 0) {
        rooms.delete(room.id);
      } else {
        broadcastRoomState(room);
        broadcastActivity(room, `${name} 离开了房间`, 'muted');
      }
    }

    ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }

      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'ping') {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'pong',
              clientTime: msg.clientTime,
              serverTime: Date.now(),
            })
          );
        }
        return;
      }

      if (msg.type === 'join') {
        leaveCurrentRoom();
        const roomId = sanitizeRoomId(msg.roomId);
        const room = getOrCreateRoom(roomId);
        if (maxClientsPerRoom > 0 && room.clients.size >= maxClientsPerRoom) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'error', message: '房间人数已达上限' }));
          }
          return;
        }
        const name = sanitizeName(msg.name, `用户-${clientId.slice(0, 4)}`);

        clientRecord = {
          id: clientId,
          ws,
          name,
          fileHash: null,
          fileName: null,
          fileSize: null,
          joinedAt: Date.now(),
        };

        currentRoom = room;
        room.clients.set(clientId, clientRecord);

        ws.send(
          JSON.stringify({
            type: 'joined',
            clientId,
            serverTime: Date.now(),
            room: serializeRoom(room),
          })
        );

        broadcastRoomState(room);
        broadcastActivity(room, `${name} 加入了房间`, 'info');
        return;
      }

      if (!currentRoom || !clientRecord) return;

      if (msg.type === 'set_name') {
        const oldName = clientRecord.name;
        const newName = sanitizeName(msg.name, oldName);
        if (newName !== oldName) {
          clientRecord.name = newName;
          broadcastRoomState(currentRoom);
          broadcastActivity(currentRoom, `${oldName} 更名为 ${newName}`, 'info');
        }
        return;
      }

      if (msg.type === 'file_loaded') {
        const fileHash = typeof msg.fileHash === 'string' ? msg.fileHash.trim().toLowerCase() : null;
        if (!fileHash) return;

        clientRecord.fileHash = fileHash;
        clientRecord.fileName = typeof msg.fileName === 'string' ? msg.fileName.slice(0, 160) : '未知文件';
        clientRecord.fileSize = typeof msg.fileSize === 'number' ? msg.fileSize : 0;

        if (!currentRoom.expectedHash) {
          currentRoom.expectedHash = fileHash;
          currentRoom.expectedFileName = clientRecord.fileName;
          currentRoom.expectedFileSize = clientRecord.fileSize;
          currentRoom.hashSetBy = clientRecord.name;
          broadcastActivity(
            currentRoom,
            `${clientRecord.name} 加载并设为房间参考视频：${clientRecord.fileName}`,
            'success'
          );
        } else if (fileHash === currentRoom.expectedHash) {
          broadcastActivity(
            currentRoom,
            `${clientRecord.name} 加载了视频，Hash 校验一致`,
            'success'
          );
        } else {
          broadcastActivity(
            currentRoom,
            `${clientRecord.name} 加载了视频，但 Hash 与房间不一致！`,
            'warn'
          );
        }

        broadcastRoomState(currentRoom);
        return;
      }

      if (msg.type === 'set_room_hash') {
        if (!clientRecord.fileHash) return;
        currentRoom.expectedHash = clientRecord.fileHash;
        currentRoom.expectedFileName = clientRecord.fileName;
        currentRoom.expectedFileSize = clientRecord.fileSize;
        currentRoom.hashSetBy = clientRecord.name;

        broadcastRoomState(currentRoom);
        broadcastActivity(
          currentRoom,
          `${clientRecord.name} 将房间参考视频更新为：${clientRecord.fileName}`,
          'success'
        );
        return;
      }

      if (msg.type === 'sync_event') {
        const action = typeof msg.action === 'string' ? msg.action : 'update';
        const currentTime =
          typeof msg.currentTime === 'number' && Number.isFinite(msg.currentTime)
            ? Math.max(0, msg.currentTime)
            : currentRoom.playback.currentTime;
        const playbackRate =
          typeof msg.playbackRate === 'number' && Number.isFinite(msg.playbackRate)
            ? Math.min(4, Math.max(0.25, msg.playbackRate))
            : currentRoom.playback.playbackRate;
        const isPlaying =
          typeof msg.isPlaying === 'boolean' ? msg.isPlaying : currentRoom.playback.isPlaying;

        currentRoom.playback = {
          isPlaying,
          currentTime,
          playbackRate,
          updatedAt: Date.now(),
          lastUpdatedBy: clientRecord.name,
        };

        broadcastToRoom(
          currentRoom,
          {
            type: 'sync_update',
            senderId: clientId,
            senderName: clientRecord.name,
            action,
            serverTime: Date.now(),
            playback: { ...currentRoom.playback },
          },
          clientId
        );

        const timeLabel = formatSeconds(currentTime);
        let activityText = `${clientRecord.name} 同步了状态 (${timeLabel})`;
        if (action === 'play') {
          activityText = `${clientRecord.name} 在 ${timeLabel} 开始播放`;
        } else if (action === 'pause') {
          activityText = `${clientRecord.name} 在 ${timeLabel} 暂停播放`;
        } else if (action === 'seek') {
          activityText = `${clientRecord.name} 将进度跳转至 ${timeLabel}`;
        } else if (action === 'ratechange') {
          activityText = `${clientRecord.name} 将倍速调整为 ${playbackRate}x`;
        }
        broadcastActivity(currentRoom, activityText, 'sync');
      }
    });

    ws.on('close', leaveCurrentRoom);
    ws.on('error', leaveCurrentRoom);
  });

  return { app, server, wss, rooms };
}

function formatSeconds(sec) {
  const total = Math.floor(sec || 0);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function isRunningInSea() {
  try {
    const sea = require('node:sea');
    return typeof sea.isSea === 'function' && sea.isSea();
  } catch {
    return false;
  }
}

function relaunchInTerminalIfGui() {
  if (!isRunningInSea()) return false;
  if (process.stdout.isTTY || process.env.SYNCPLAY_IN_TERMINAL || process.env.SYNCPLAY_NO_TTY) {
    return false;
  }
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    return false;
  }

  const candidates = [
    { cmd: 'ptyxis', args: ['--', process.execPath] },
    { cmd: 'gnome-terminal', args: ['--', process.execPath] },
    { cmd: 'kgx', args: ['--', process.execPath] },
    { cmd: 'konsole', args: ['-e', process.execPath] },
    { cmd: 'xfce4-terminal', args: ['-e', process.execPath] },
    { cmd: 'alacritty', args: ['-e', process.execPath] },
    { cmd: 'kitty', args: [process.execPath] },
    { cmd: 'xterm', args: ['-e', process.execPath] },
    { cmd: 'x-terminal-emulator', args: ['-e', process.execPath] },
  ];

  for (const c of candidates) {
    const found = spawnSync('which', [c.cmd], { stdio: 'ignore' });
    if (found.status === 0) {
      const child = spawn(c.cmd, c.args, {
        detached: true,
        stdio: 'ignore',
        env: { ...process.env, SYNCPLAY_IN_TERMINAL: '1' },
      });
      child.unref();
      return true;
    }
  }
  return false;
}

if (require.main === module) {
  if (relaunchInTerminalIfGui()) {
    process.exit(0);
  }

  const cfg = loadConfig();
  const { server, wss } = createAppServer({ maxClientsPerRoom: cfg.maxClientsPerRoom });

  let shuttingDown = false;
  function shutdown(reason = 'exit') {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n正在停止 SyncPlay 服务 (${reason})...`);
    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch {
        // ignore
      }
    }
    wss.close(() => {});
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 1000).unref();
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGHUP', () => shutdown('窗口关闭'));

  if (process.stdin.isTTY) {
    try {
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (key) => {
        if (key === '\u0003' || key === 'q' || key === 'Q') {
          shutdown(key === '\u0003' ? 'Ctrl+C' : '按键 Q');
        }
      });
    } catch {
      // ignore if raw mode is unavailable
    }
  }

  server.listen(cfg.port, cfg.host, () => {
    console.log('==============================================');
    console.log('  SyncPlay 本地视频同步播放器已启动');
    console.log('==============================================');
    console.log(`配置文件: ${cfg.configPath}`);
    console.log(`本机访问: http://localhost:${cfg.port}`);
    if (cfg.host === '0.0.0.0') {
      const nets = os.networkInterfaces();
      for (const iface of Object.values(nets)) {
        for (const addr of iface || []) {
          if (addr.family === 'IPv4' && !addr.internal) {
            console.log(`局域网访问: http://${addr.address}:${cfg.port}`);
          }
        }
      }
    } else {
      console.log(`绑定地址: http://${cfg.host}:${cfg.port}`);
    }
    console.log('----------------------------------------------');
    console.log('提示: 按 Q、Ctrl+C 或直接关闭此窗口即可停止服务');
    console.log('==============================================');
  });
}

module.exports = { createAppServer, sanitizeRoomId, formatSeconds };
