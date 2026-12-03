const fs = require('fs');
const path = require('path');

const DEFAULT_CONFIG_TOML = `# SyncPlay 配置文件（每次启动时自动读取）

[server]
# 监听地址：0.0.0.0 允许局域网访问，127.0.0.1 仅限本机
host = "0.0.0.0"
# 服务端口
port = 33000

[room]
# 单个房间最大成员数（0 表示不限制）
max_clients_per_room = 0
`;

function stripInlineComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && line[i - 1] !== '\\') inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble) return line.slice(0, i);
  }
  return line;
}

function parseTomlValue(raw) {
  const val = raw.trim();
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    return val.slice(1, -1);
  }
  if (val === 'true') return true;
  if (val === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(val)) return Number(val);
  return val;
}

function parseToml(text) {
  const result = {};
  let currentSection = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripInlineComment(rawLine).trim();
    if (!line) continue;

    if (line.startsWith('[') && line.endsWith(']')) {
      const section = line.slice(1, -1).trim();
      if (section) {
        result[section] = result[section] || {};
        currentSection = result[section];
      }
      continue;
    }

    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    const value = parseTomlValue(line.slice(eqIdx + 1));
    if (currentSection) {
      currentSection[key] = value;
    } else {
      result[key] = value;
    }
  }

  return result;
}

function resolveConfigPath() {
  if (process.env.SYNCPLAY_CONFIG) {
    return path.resolve(process.env.SYNCPLAY_CONFIG);
  }
  let isSea = false;
  try {
    const sea = require('node:sea');
    isSea = typeof sea.isSea === 'function' && sea.isSea();
  } catch {
    isSea = false;
  }
  const baseDir = isSea ? path.dirname(process.execPath) : process.cwd();
  return path.join(baseDir, 'config.toml');
}

function loadConfig(customPath = null) {
  const configPath = customPath ? path.resolve(customPath) : resolveConfigPath();

  if (!fs.existsSync(configPath)) {
    fs.writeFileSync(configPath, DEFAULT_CONFIG_TOML, 'utf8');
  }

  const raw = fs.readFileSync(configPath, 'utf8');
  const parsed = parseToml(raw);
  const serverSec = parsed.server || {};
  const roomSec = parsed.room || {};

  const host = String(process.env.HOST || serverSec.host || parsed.host || '0.0.0.0');
  const rawPort = Number(process.env.PORT ?? serverSec.port ?? parsed.port ?? 33000);
  const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : 33000;
  const maxClientsPerRoom = Math.max(0, Number(roomSec.max_clients_per_room ?? 0) || 0);

  return {
    configPath,
    host,
    port,
    maxClientsPerRoom,
  };
}

module.exports = {
  DEFAULT_CONFIG_TOML,
  parseToml,
  loadConfig,
  resolveConfigPath,
};
