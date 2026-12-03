const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseToml, loadConfig } = require('../config');

test('parseToml parses sections, strings, numbers, and comments', () => {
  const sample = `
# comment
[server]
host = "127.0.0.1" # inline comment
port = 8080

[room]
max_clients_per_room = 12
`;
  const parsed = parseToml(sample);
  assert.equal(parsed.server.host, '127.0.0.1');
  assert.equal(parsed.server.port, 8080);
  assert.equal(parsed.room.max_clients_per_room, 12);
});

test('loadConfig creates default config.toml if missing and reads custom values', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncplay-cfg-'));
  const cfgPath = path.join(tmpDir, 'config.toml');

  try {
    const initial = loadConfig(cfgPath);
    assert.equal(fs.existsSync(cfgPath), true);
    assert.equal(initial.host, '0.0.0.0');
    assert.equal(initial.port, 33000);
    assert.equal(initial.maxClientsPerRoom, 0);

    fs.writeFileSync(
      cfgPath,
      '[server]\nhost = "192.168.1.10"\nport = 4321\n[room]\nmax_clients_per_room = 8\n',
      'utf8'
    );
    const updated = loadConfig(cfgPath);
    assert.equal(updated.host, '192.168.1.10');
    assert.equal(updated.port, 4321);
    assert.equal(updated.maxClientsPerRoom, 8);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
