const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { createAppServer } = require('../server');

function connectClient(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const queue = [];
    const waiters = [];

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (waiters.length > 0) {
        const idx = waiters.findIndex((w) => w.predicate(msg));
        if (idx !== -1) {
          const [waiter] = waiters.splice(idx, 1);
          waiter.resolve(msg);
          return;
        }
      }
      queue.push(msg);
    });

    ws.nextMessage = (predicate = () => true, timeoutMs = 2000) => {
      const qIdx = queue.findIndex(predicate);
      if (qIdx !== -1) {
        return Promise.resolve(queue.splice(qIdx, 1)[0]);
      }
      return new Promise((res, rej) => {
        const timer = setTimeout(() => {
          const wIdx = waiters.indexOf(entry);
          if (wIdx !== -1) waiters.splice(wIdx, 1);
          rej(new Error('Timed out waiting for WebSocket message'));
        }, timeoutMs);
        const entry = {
          predicate,
          resolve: (msg) => {
            clearTimeout(timer);
            res(msg);
          },
        };
        waiters.push(entry);
      });
    };

    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}

test('multi-user sync, hash verification, and room cleanup', async () => {
  const { server, rooms } = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const alice = await connectClient(port);
  const bob = await connectClient(port);
  const carol = await connectClient(port);

  try {
    alice.send(JSON.stringify({ type: 'join', roomId: 'movie-night', name: 'Alice' }));
    const aliceJoined = await alice.nextMessage((m) => m.type === 'joined');
    assert.equal(aliceJoined.room.roomId, 'movie-night');

    bob.send(JSON.stringify({ type: 'join', roomId: 'movie-night', name: 'Bob' }));
    await bob.nextMessage((m) => m.type === 'joined');

    carol.send(JSON.stringify({ type: 'join', roomId: 'movie-night', name: 'Carol' }));
    const carolJoined = await carol.nextMessage((m) => m.type === 'joined');
    assert.equal(carolJoined.room.clients.length, 3);

    // Alice loads video -> sets room expectedHash
    const hashA = 'a'.repeat(64);
    alice.send(
      JSON.stringify({
        type: 'file_loaded',
        fileHash: hashA,
        fileName: 'film.mp4',
        fileSize: 1024000,
      })
    );

    const stateAfterAlice = await bob.nextMessage(
      (m) => m.type === 'room_state' && m.room.expectedHash === hashA
    );
    assert.equal(stateAfterAlice.room.expectedFileName, 'film.mp4');

    // Bob loads matching hash
    bob.send(
      JSON.stringify({
        type: 'file_loaded',
        fileHash: hashA,
        fileName: 'film_copy.mp4',
        fileSize: 1024000,
      })
    );
    const stateAfterBob = await alice.nextMessage(
      (m) =>
        m.type === 'room_state' &&
        m.room.clients.some((c) => c.name === 'Bob' && c.hashStatus === 'matched')
    );
    assert.ok(stateAfterBob);

    // Carol loads mismatching hash
    const hashB = 'b'.repeat(64);
    carol.send(
      JSON.stringify({
        type: 'file_loaded',
        fileHash: hashB,
        fileName: 'wrong_cut.mp4',
        fileSize: 999000,
      })
    );
    const stateAfterCarol = await alice.nextMessage(
      (m) =>
        m.type === 'room_state' &&
        m.room.clients.some((c) => c.name === 'Carol' && c.hashStatus === 'mismatch')
    );
    assert.ok(stateAfterCarol);

    // Alice seeks and plays -> Bob and Carol receive sync_update
    alice.send(
      JSON.stringify({
        type: 'sync_event',
        action: 'play',
        currentTime: 42.5,
        playbackRate: 1.25,
        isPlaying: true,
      })
    );

    const bobSync = await bob.nextMessage((m) => m.type === 'sync_update');
    const carolSync = await carol.nextMessage((m) => m.type === 'sync_update');
    assert.equal(bobSync.action, 'play');
    assert.equal(bobSync.playback.currentTime, 42.5);
    assert.equal(bobSync.playback.playbackRate, 1.25);
    assert.equal(bobSync.playback.isPlaying, true);
    assert.equal(carolSync.playback.currentTime, 42.5);

    // Carol updates room reference hash to hashB
    carol.send(JSON.stringify({ type: 'set_room_hash' }));
    const stateAfterRehash = await bob.nextMessage(
      (m) => m.type === 'room_state' && m.room.expectedHash === hashB
    );
    const bobEntry = stateAfterRehash.room.clients.find((c) => c.name === 'Bob');
    const carolEntry = stateAfterRehash.room.clients.find((c) => c.name === 'Carol');
    assert.equal(bobEntry.hashStatus, 'mismatch');
    assert.equal(carolEntry.hashStatus, 'matched');

    // Close all clients and verify room cleanup
    alice.close();
    bob.close();
    carol.close();
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(rooms.size, 0);
  } finally {
    alice.terminate();
    bob.terminate();
    carol.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
});
