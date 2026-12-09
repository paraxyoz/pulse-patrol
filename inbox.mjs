export const MAX_SNAPSHOT_AGE = 150000;
const RETENTION = 24 * 60 * 60 * 1000;

export function newInbox() {
  return { tabs: {}, seen: {}, pending: {}, reads: {}, due: 0 };
}

export function recordSnapshot(inbox, tabId, documentId, status, rows, at) {
  const previous = inbox.tabs[tabId];
  if (!rows.length && previous && status !== 'live' && status !== 'outside') {
    inbox.tabs[tabId] = { documentId, status, rows: previous.rows, at };
    return;
  }
  const next = {};

  for (const [chat, unread] of rows) {
    const old = previous?.rows[chat];
    next[chat] = old?.unread === unread ? old : { unread, at };
    const pending = inbox.pending[chat];
    if (status !== 'live' && status !== 'connecting') continue;
    if (status === 'live' && unread && pending && !pending.confirmed) pending.confirmed = true;
    if (!unread && old?.unread && (!pending || at >= pending.at)) {
      inbox.reads[chat] = at;
      delete inbox.pending[chat];
    }
  }

  inbox.tabs[tabId] = { documentId, status, rows: next, at };
}

export function recordIncoming(inbox, chat, key, at) {
  if (Object.hasOwn(inbox.seen, key)) return false;
  inbox.seen[key] = at;
  inbox.pending[chat] = { at, confirmed: false };
  return true;
}

export function liveTabs(inbox, now) {
  return Object.entries(inbox.tabs)
    .filter(([, tab]) => tab.status === 'live' && now - tab.at < MAX_SNAPSHOT_AGE);
}

export function unreadCount(inbox, now) {
  const unread = new Set(Object.keys(inbox.pending));
  for (const [, tab] of liveTabs(inbox, now)) {
    for (const [chat, row] of Object.entries(tab.rows)) {
      if (row.unread && row.at > (inbox.reads[chat] ?? 0)) unread.add(chat);
    }
  }
  return unread.size;
}

export function pruneInbox(inbox, now) {
  for (const table of [inbox.reads, inbox.seen]) {
    for (const [key, at] of Object.entries(table)) {
      if (now - at > RETENTION) delete table[key];
    }
  }
  for (const [chat, pending] of Object.entries(inbox.pending)) {
    if (!pending.confirmed && now - pending.at > MAX_SNAPSHOT_AGE) delete inbox.pending[chat];
  }
}
