import { computeFileHash, shortHash, formatBytes } from './hasher.js';
import { SyncClient, computeEffectiveTime } from './sync-client.js';

const $ = (id) => document.getElementById(id);

const videoPlayer = $('videoPlayer');
const playerStage = $('playerStage');
const dropOverlay = $('dropOverlay');
const autoplayBanner = $('autoplayBanner');
const unlockPlayBtn = $('unlockPlayBtn');
const syncToast = $('syncToast');

const roomInput = $('roomInput');
const joinRoomBtn = $('joinRoomBtn');
const copyInviteBtn = $('copyInviteBtn');
const nameInput = $('nameInput');
const connBadge = $('connBadge');
const connText = $('connText');

const fileInput = $('fileInput');
const selectFileBtn = $('selectFileBtn');
const overlaySelectBtn = $('overlaySelectBtn');
const resyncBtn = $('resyncBtn');
const setRoomHashBtn = $('setRoomHashBtn');
const rateButtons = Array.from(document.querySelectorAll('.rate-btn'));

const hashProgressWrap = $('hashProgressWrap');
const hashProgressText = $('hashProgressText');
const hashProgressBar = $('hashProgressBar');
const localFileName = $('localFileName');
const localFileHash = $('localFileHash');
const copyHashBtn = $('copyHashBtn');
const hashMatchBadge = $('hashMatchBadge');

const roomFileName = $('roomFileName');
const roomFileSize = $('roomFileSize');
const roomFileHash = $('roomFileHash');
const roomHashSetter = $('roomHashSetter');
const memberCount = $('memberCount');
const memberList = $('memberList');
const activityList = $('activityList');

const params = new URLSearchParams(location.search);
let currentRoomId = params.get('room') || 'cinema-1';
let currentName = localStorage.getItem('syncplay_name') || `观众-${Math.random().toString(36).slice(2, 6)}`;

roomInput.value = currentRoomId;
nameInput.value = currentName;

let currentObjectUrl = null;
let localHash = null;
let localFileMeta = null;
let hashAbortController = null;
let latestRoomState = null;
let suppressEventsUntil = 0;
let toastTimer = null;

function showToast(text) {
  syncToast.textContent = text;
  syncToast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => syncToast.classList.add('hidden'), 2600);
}

function updateRateButtons(rate) {
  rateButtons.forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.rate) === rate);
  });
}

function addActivityItem({ timestamp, text, level }) {
  const li = document.createElement('li');
  li.className = `activity-item ${level || 'info'}`;
  const d = new Date(timestamp || Date.now());
  const hhmmss = d.toTimeString().slice(0, 8);
  li.innerHTML = `<span class="time">${hhmmss}</span><span></span>`;
  li.lastElementChild.textContent = text;
  activityList.prepend(li);
  while (activityList.children.length > 60) {
    activityList.removeChild(activityList.lastChild);
  }
}

function updateHashStatusUI() {
  const expected = latestRoomState?.expectedHash || null;
  if (!localHash) {
    hashMatchBadge.className = 'hash-badge none';
    hashMatchBadge.textContent = '等待加载本地视频';
    setRoomHashBtn.classList.add('hidden');
    return;
  }

  if (!expected || localHash === expected) {
    hashMatchBadge.className = 'hash-badge matched';
    hashMatchBadge.textContent = 'Hash 校验一致';
    setRoomHashBtn.classList.add('hidden');
  } else {
    hashMatchBadge.className = 'hash-badge mismatch';
    hashMatchBadge.textContent = 'Hash 不一致（非同一视频）';
    setRoomHashBtn.classList.remove('hidden');
  }
}

function renderRoomState(room) {
  latestRoomState = room;

  roomFileName.textContent = room.expectedFileName || '尚未设定';
  roomFileSize.textContent = room.expectedFileSize ? formatBytes(room.expectedFileSize) : '-';
  roomFileHash.textContent = room.expectedHash ? shortHash(room.expectedHash) : '-';
  roomFileHash.title = room.expectedHash || '';
  roomHashSetter.textContent = room.hashSetBy || '-';

  memberCount.textContent = String(room.clients.length);
  memberList.innerHTML = '';
  for (const c of room.clients) {
    const li = document.createElement('li');
    li.className = 'member-item';
    const isMe = c.id === syncClient.clientId;
    const statusMap = {
      matched: ['一致', 'matched'],
      mismatch: ['不一致', 'mismatch'],
      none: ['未加载', 'none'],
    };
    const [label, cls] = statusMap[c.hashStatus] || statusMap.none;

    li.innerHTML = `
      <div class="member-info">
        <div class="avatar">${(c.name || '?').slice(0, 1).toUpperCase()}</div>
        <span class="member-name"></span>
      </div>
      <span class="status-pill ${cls}">${label}</span>
    `;
    li.querySelector('.member-name').textContent = isMe ? `${c.name} (我)` : c.name;
    memberList.appendChild(li);
  }

  updateHashStatusUI();
}

function applyRemotePlayback(playback, actionLabel = null) {
  if (!playback || !videoPlayer.src) return;

  const targetTime = computeEffectiveTime(playback, syncClient.clockOffsetMs);
  suppressEventsUntil = performance.now() + 500;

  if (Math.abs(videoPlayer.currentTime - targetTime) > 0.35) {
    videoPlayer.currentTime = targetTime;
  }

  if (videoPlayer.playbackRate !== playback.playbackRate) {
    videoPlayer.playbackRate = playback.playbackRate;
    updateRateButtons(playback.playbackRate);
  }

  if (playback.isPlaying && videoPlayer.paused) {
    videoPlayer.play().then(() => {
      autoplayBanner.classList.add('hidden');
    }).catch(() => {
      autoplayBanner.classList.remove('hidden');
    });
  } else if (!playback.isPlaying && !videoPlayer.paused) {
    videoPlayer.pause();
    autoplayBanner.classList.add('hidden');
  }

  if (actionLabel) {
    showToast(actionLabel);
  }
}

const syncClient = new SyncClient({
  onStatus(status) {
    connBadge.className = `conn-badge ${status}`;
    connText.textContent =
      status === 'connected' ? '已连接' : status === 'connecting' ? '连接中...' : '已断开';
  },
  onJoined(msg) {
    renderRoomState(msg.room);
    addActivityItem({ timestamp: msg.serverTime, text: `已进入房间 ${msg.room.roomId}`, level: 'info' });
    if (videoPlayer.src) {
      applyRemotePlayback(msg.room.playback);
    }
  },
  onRoomState(room) {
    renderRoomState(room);
  },
  onSyncUpdate(msg) {
    if (latestRoomState) {
      latestRoomState.playback = msg.playback;
    }
    const labelMap = {
      play: `${msg.senderName} 开始播放`,
      pause: `${msg.senderName} 暂停播放`,
      seek: `${msg.senderName} 调整了进度`,
      ratechange: `${msg.senderName} 切换倍速至 ${msg.playback.playbackRate}x`,
    };
    applyRemotePlayback(msg.playback, labelMap[msg.action] || `${msg.senderName} 同步了播放状态`);
  },
  onActivity(item) {
    addActivityItem(item);
  },
});

async function handleSelectedFile(file) {
  if (!file) return;

  if (hashAbortController) {
    hashAbortController.abort();
  }
  hashAbortController = new AbortController();

  if (currentObjectUrl) {
    URL.revokeObjectURL(currentObjectUrl);
  }
  currentObjectUrl = URL.createObjectURL(file);
  videoPlayer.src = currentObjectUrl;
  dropOverlay.classList.add('hidden');

  localFileName.textContent = `${file.name} (${formatBytes(file.size)})`;
  localFileHash.textContent = '计算中...';
  copyHashBtn.classList.add('hidden');
  localHash = null;
  updateHashStatusUI();

  hashProgressWrap.classList.remove('hidden');
  hashProgressBar.style.width = '0%';
  hashProgressText.textContent = '0%';

  try {
    const hash = await computeFileHash(file, {
      signal: hashAbortController.signal,
      onProgress(pct) {
        hashProgressBar.style.width = `${pct}%`;
        hashProgressText.textContent = `${pct}%`;
      },
    });

    localHash = hash;
    localFileMeta = { name: file.name, size: file.size };
    localFileHash.textContent = shortHash(hash);
    localFileHash.title = hash;
    copyHashBtn.classList.remove('hidden');
    hashProgressWrap.classList.add('hidden');

    syncClient.reportFileLoaded({
      fileHash: hash,
      fileName: file.name,
      fileSize: file.size,
    });

    if (latestRoomState?.playback) {
      applyRemotePlayback(latestRoomState.playback);
    }
  } catch (err) {
    if (err.name !== 'AbortError') {
      localFileHash.textContent = 'Hash 计算失败';
      hashProgressWrap.classList.add('hidden');
    }
  }
}

// File selection & Drag-and-drop
selectFileBtn.addEventListener('click', () => fileInput.click());
overlaySelectBtn.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (file) handleSelectedFile(file);
});

playerStage.addEventListener('dragover', (e) => {
  e.preventDefault();
  playerStage.classList.add('drag-over');
});

playerStage.addEventListener('dragleave', () => {
  playerStage.classList.remove('drag-over');
});

playerStage.addEventListener('drop', (e) => {
  e.preventDefault();
  playerStage.classList.remove('drag-over');
  const file = e.dataTransfer?.files?.[0];
  if (file) handleSelectedFile(file);
});

// Video playback event listeners -> emit sync_event
function emitSync(action) {
  if (!videoPlayer.src || performance.now() < suppressEventsUntil) return;
  syncClient.sendSyncEvent({
    action,
    currentTime: videoPlayer.currentTime,
    playbackRate: videoPlayer.playbackRate,
    isPlaying: !videoPlayer.paused,
  });
}

videoPlayer.addEventListener('play', () => emitSync('play'));
videoPlayer.addEventListener('pause', () => emitSync('pause'));
videoPlayer.addEventListener('seeked', () => emitSync('seek'));
videoPlayer.addEventListener('ratechange', () => {
  updateRateButtons(videoPlayer.playbackRate);
  emitSync('ratechange');
});

// Rate quick buttons
rateButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const rate = Number(btn.dataset.rate);
    videoPlayer.playbackRate = rate;
    updateRateButtons(rate);
  });
});

// Manual resync & unlock autoplay
resyncBtn.addEventListener('click', () => {
  if (latestRoomState?.playback) {
    applyRemotePlayback(latestRoomState.playback, '已对齐房间当前进度');
  }
});

unlockPlayBtn.addEventListener('click', () => {
  if (latestRoomState?.playback) {
    applyRemotePlayback(latestRoomState.playback);
  }
});

setRoomHashBtn.addEventListener('click', () => {
  syncClient.setAsRoomHash();
});

async function copyToClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea copy
    }
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();

  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  } finally {
    document.body.removeChild(textarea);
  }

  if (!copied) {
    window.prompt('当前浏览器限制自动复制，请手动复制：', text);
  }
  return copied;
}

copyHashBtn.addEventListener('click', async () => {
  if (!localHash) return;
  if (await copyToClipboard(localHash)) {
    showToast('已复制完整 SHA-256 Hash');
  }
});

// Room & Name controls
function switchRoom() {
  const nextRoom = roomInput.value.trim() || 'cinema-1';
  currentRoomId = nextRoom;
  const nextUrl = new URL(location.href);
  nextUrl.searchParams.set('room', currentRoomId);
  history.replaceState(null, '', nextUrl.toString());
  activityList.innerHTML = '';
  syncClient.connect(currentRoomId, currentName);
  if (localHash && localFileMeta) {
    setTimeout(() => {
      syncClient.reportFileLoaded({ fileHash: localHash, fileName: localFileMeta.name, fileSize: localFileMeta.size });
    }, 250);
  }
}

joinRoomBtn.addEventListener('click', switchRoom);
roomInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') switchRoom();
});

copyInviteBtn.addEventListener('click', async () => {
  const url = new URL(location.href);
  url.searchParams.set('room', currentRoomId);
  if (await copyToClipboard(url.toString())) {
    showToast('已复制房间邀请链接');
  }
});

function commitName() {
  const next = nameInput.value.trim();
  if (next && next !== currentName) {
    currentName = next;
    localStorage.setItem('syncplay_name', currentName);
    syncClient.setName(currentName);
  }
}

nameInput.addEventListener('blur', commitName);
nameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    commitName();
    nameInput.blur();
  }
});

// Keyboard shortcuts when not typing in an input
document.addEventListener('keydown', (e) => {
  if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
  if (!videoPlayer.src) return;
  if (e.code === 'Space') {
    e.preventDefault();
    if (videoPlayer.paused) videoPlayer.play();
    else videoPlayer.pause();
  } else if (e.code === 'ArrowLeft') {
    e.preventDefault();
    videoPlayer.currentTime = Math.max(0, videoPlayer.currentTime - 5);
  } else if (e.code === 'ArrowRight') {
    e.preventDefault();
    videoPlayer.currentTime = Math.min(videoPlayer.duration || Infinity, videoPlayer.currentTime + 5);
  }
});

// Connect on load
syncClient.connect(currentRoomId, currentName);
