export function computeEffectiveTime(playback, serverClockOffsetMs = 0) {
  if (!playback) return 0;
  if (!playback.isPlaying) return playback.currentTime || 0;
  const estimatedServerNow = Date.now() + serverClockOffsetMs;
  const elapsedSec = Math.max(0, (estimatedServerNow - playback.updatedAt) / 1000);
  return (playback.currentTime || 0) + elapsedSec * (playback.playbackRate || 1);
}

export class SyncClient {
  constructor({ onStatus, onJoined, onRoomState, onSyncUpdate, onActivity }) {
    this.onStatus = onStatus;
    this.onJoined = onJoined;
    this.onRoomState = onRoomState;
    this.onSyncUpdate = onSyncUpdate;
    this.onActivity = onActivity;

    this.ws = null;
    this.roomId = null;
    this.name = null;
    this.clientId = null;
    this.clockOffsetMs = 0;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.reconnectAttempts = 0;
    this.closedIntentionally = false;
  }

  connect(roomId, name) {
    this.roomId = roomId;
    this.name = name;
    this.closedIntentionally = false;

    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
    }
    clearTimeout(this.reconnectTimer);
    clearInterval(this.pingTimer);

    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${location.host}`;
    this.onStatus?.('connecting');

    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      this.reconnectAttempts = 0;
      this.onStatus?.('connected');
      this.send({ type: 'join', roomId: this.roomId, name: this.name });
      this.sendPing();
      this.pingTimer = setInterval(() => this.sendPing(), 15000);
    };

    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === 'pong') {
        const now = Date.now();
        const rtt = Math.max(0, now - msg.clientTime);
        this.clockOffsetMs = msg.serverTime - (msg.clientTime + rtt / 2);
        return;
      }

      if (msg.type === 'joined') {
        this.clientId = msg.clientId;
        this.onJoined?.(msg);
        return;
      }

      if (msg.type === 'room_state') {
        this.onRoomState?.(msg.room);
        return;
      }

      if (msg.type === 'sync_update') {
        this.onSyncUpdate?.(msg);
        return;
      }

      if (msg.type === 'activity') {
        this.onActivity?.(msg);
      }
    };

    ws.onclose = () => {
      clearInterval(this.pingTimer);
      this.onStatus?.('disconnected');
      if (!this.closedIntentionally) {
        const delay = Math.min(8000, 1000 * Math.pow(1.5, this.reconnectAttempts++));
        this.reconnectTimer = setTimeout(() => this.connect(this.roomId, this.name), delay);
      }
    };
  }

  sendPing() {
    this.send({ type: 'ping', clientTime: Date.now() });
  }

  send(payload) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  setName(name) {
    this.name = name;
    this.send({ type: 'set_name', name });
  }

  reportFileLoaded({ fileHash, fileName, fileSize }) {
    this.send({ type: 'file_loaded', fileHash, fileName, fileSize });
  }

  setAsRoomHash() {
    this.send({ type: 'set_room_hash' });
  }

  sendSyncEvent({ action, currentTime, playbackRate, isPlaying }) {
    this.send({
      type: 'sync_event',
      action,
      currentTime,
      playbackRate,
      isPlaying,
    });
  }

  disconnect() {
    this.closedIntentionally = true;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.pingTimer);
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
