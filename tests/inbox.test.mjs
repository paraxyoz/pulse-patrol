import assert from 'node:assert/strict';
import { newInbox, recordSnapshot, recordIncoming, unreadCount, liveTabs, pruneInbox } from '../inbox.mjs';
import { normalizeSettings } from '../config.mjs';

const state = newInbox();
const now = 1000000;
recordSnapshot(state, 1, 'a', 'live', [['old', true], ['open', false]], now);
recordSnapshot(state, 2, 'b', 'live', [['old', true], ['open', false]], now + 1);
assert.equal(unreadCount(state, now + 1), 1);
assert.equal(Object.keys(state.pending).length, 0, 'Initial unread messages must not restart notifications');

assert.equal(recordIncoming(state, 'open', 'message1', now + 2), true);
assert.equal(recordIncoming(state, 'open', 'message1', now + 3), false, 'Second tab must be silent');
assert.equal(recordIncoming(state, 'open', 'message2', now + 4), true, 'Second message in the same chat');
assert.equal(recordIncoming(state, 'new', 'message3', now + 5), true);
assert.equal(unreadCount(state, now + 5), 3);

recordSnapshot(state, 1, 'a', 'live', [['old', true], ['open', true], ['new', true]], now + 6);
recordSnapshot(state, 2, 'b', 'live', [['old', true], ['open', true], ['new', true]], now + 7);
recordSnapshot(state, 1, 'a2', 'connecting', [['old', true], ['open', false], ['new', true]], now + 8);
recordSnapshot(state, 1, 'a2', 'live', [['old', true], ['open', false], ['new', true]], now + 9);
assert.equal(state.pending.open, undefined);
assert.equal(unreadCount(state, now + 9), 2, 'A stale unread row in the other tab must not resurrect the count');

recordSnapshot(state, 2, 'b', 'offline', [], now + 10);
assert.equal(liveTabs(state, now + 10).length, 1);
assert.equal(liveTabs(state, now + 150011).length, 0);

recordIncoming(state, 'hidden', 'message4', now + 20);
pruneInbox(state, now + 151000);
assert.equal(state.pending.hidden, undefined);
assert.equal(state.pending.new.confirmed, true);
assert.deepEqual(normalizeSettings({ volume: 115, tone: 'invalid', interval: 5, repeat: true }), {
  enabled: true, sound: true, desktop: true, repeat: true, interval: 30, volume: 100, tone: 'pulse', outputDeviceId: '',
});
assert.equal(normalizeSettings({ outputDeviceId: 'test-speaker' }).outputDeviceId, 'test-speaker');
console.log('Pulse Patrol: inbox and settings checks passed.');
