import { CHAT_URL, getSettings } from './config.mjs';
import { newInbox, recordSnapshot, recordIncoming, liveTabs, unreadCount, pruneInbox } from './inbox.mjs';

const REPEAT = 'pulse-repeat';
const MAINTENANCE = 'pulse-maintenance';
const OFFSCREEN = 'offscreen.html';
const NOTIFICATION = 'pulse-chat:';
const HASH = /^[a-f0-9]{32}$/;
const STATUSES = ['live', 'offline', 'outside', 'connecting', 'reconnecting', 'stale'];
let queue = Promise.resolve();
let creatingOffscreen;

function serialized(work) {
  const result = queue.then(work);
  queue = result.catch(error => console.warn('[Pulse Patrol] Ошибка фонового процесса.', error.name));
  return result;
}

async function loadInbox() {
  return (await chrome.storage.session.get('inbox')).inbox ?? newInbox();
}

function statusOf(inbox, now) {
  if (liveTabs(inbox, now).length) return 'live';
  const statuses = Object.values(inbox.tabs).map(tab => tab.status);
  return ['offline', 'reconnecting', 'stale', 'connecting', 'unavailable']
    .find(status => statuses.includes(status)) ?? (statuses.includes('live') ? 'stale' : 'outside');
}

async function publish(inbox, settings) {
  const now = Date.now();
  const status = settings.enabled ? statusOf(inbox, now) : 'disabled';
  const count = status === 'live' ? unreadCount(inbox, now) : null;
  await Promise.all([
    chrome.storage.session.set({ inbox, dashboard: { status, count } }),
    chrome.action.setBadgeText({ text: count ? (count > 99 ? '99+' : String(count)) : '' }),
    chrome.action.setBadgeBackgroundColor({ color: '#117768' }),
  ]);
}

async function syncAlarms(inbox, settings) {
  if (settings.enabled && Object.keys(inbox.tabs).length) {
    if (!await chrome.alarms.get(MAINTENANCE)) await chrome.alarms.create(MAINTENANCE, { periodInMinutes: 1 });
  } else {
    await chrome.alarms.clear(MAINTENANCE);
  }

  const repeat = settings.enabled && settings.sound && settings.repeat && settings.volume > 0 &&
    liveTabs(inbox, Date.now()).some(([, tab]) =>
      Object.entries(tab.rows).some(([chat, row]) => row.unread && Object.hasOwn(inbox.pending, chat)));
  if (!repeat) {
    if (inbox.due) await chrome.alarms.clear(REPEAT);
    inbox.due = 0;
  } else if (!inbox.due || !await chrome.alarms.get(REPEAT)) {
    inbox.due ||= Date.now() + settings.interval * 1000;
    await chrome.alarms.create(REPEAT, { when: inbox.due });
  }
}

async function save(inbox, settings) {
  pruneInbox(inbox, Date.now());
  await syncAlarms(inbox, settings);
  await publish(inbox, settings);
}

async function ensureOffscreen() {
  if (!creatingOffscreen) {
    creatingOffscreen = (async () => {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [chrome.runtime.getURL(OFFSCREEN)],
      });
      if (!contexts.length) await chrome.offscreen.createDocument({
        url: OFFSCREEN,
        reasons: [chrome.offscreen.Reason.AUDIO_PLAYBACK],
        justification: 'Play local notification sounds while Chrome is in the background.',
      });
    })().finally(() => { creatingOffscreen = undefined; });
  }
  await creatingOffscreen;
}

async function play(settings) {
  if (!settings.volume) return false;
  for (let attempt = 0; attempt < 2; attempt++) {
    await ensureOffscreen();
    try {
      const result = await chrome.runtime.sendMessage({
        target: 'audio', tone: settings.tone, volume: settings.volume,
        outputDeviceId: settings.outputDeviceId,
      });
      if (!result?.ok) throw new Error('Воспроизведение не удалось.');
      return result;
    } catch (error) {
      const gone = String(error.message).includes('Receiving end does not exist');
      if (!gone || attempt) throw error;
    }
  }
}

async function notify(id, title, message) {
  if (await chrome.notifications.getPermissionLevel() !== 'granted') return false;
  if (!(await getSettings()).desktop) return false;
  await chrome.notifications.create(id, {
    type: 'basic', iconUrl: 'icons/128.png', title, message, silent: true, priority: 1,
  });
  return true;
}

async function alert(settings, chat) {
  const jobs = [];
  if (settings.sound) jobs.push(play(settings));
  if (settings.desktop) jobs.push(notify(NOTIFICATION + chat, 'Новое сообщение в SendPulse', 'Открыть диалог'));
  const results = await Promise.allSettled(jobs);
  for (const result of results) {
    if (result.status === 'rejected') console.warn('[Pulse Patrol] Ошибка оповещения.', result.reason.name);
  }
}

function sendToPage(tabId, message) {
  return chrome.tabs.sendMessage(Number(tabId), { target: 'page', ...message });
}

function fromChats(sender) {
  try {
    const url = new URL(sender.url);
    return sender.frameId === 0 && sender.tab?.id !== undefined &&
      url.origin === new URL(CHAT_URL).origin && url.pathname.startsWith('/chatbots/');
  } catch {
    return false;
  }
}

async function processPage(message, sender) {
  const settings = await getSettings();
  if (!settings.enabled) return;
  const inbox = await loadInbox();
  const tabId = sender.tab.id;
  const now = Date.now();

  if (message.type === 'snapshot' && STATUSES.includes(message.status) && Array.isArray(message.rows)) {
    const rows = message.rows.slice(0, 4000)
      .filter(row => Array.isArray(row) && HASH.test(row[0]) && typeof row[1] === 'boolean');
    recordSnapshot(inbox, tabId, sender.documentId, message.status, rows, now);
    await save(inbox, settings);
  } else if (message.type === 'incoming' && HASH.test(message.chat) && HASH.test(message.key)) {
    if (!recordIncoming(inbox, message.chat, message.key, now)) return;
    console.debug('[Pulse Patrol] Получено входящее сообщение.');
    await save(inbox, settings);
    await alert(settings, message.chat);
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.target !== 'worker') return;
  const fromSettings = sender.url === chrome.runtime.getURL('settings.html');
  let task;
  if (fromChats(sender)) {
    task = serialized(() => processPage(message, sender));
  } else if (fromSettings && message.type === 'test') {
    task = serialized(async () => {
      const settings = await getSettings();
      const [audio, desktop] = await Promise.allSettled([
        settings.sound && play(settings),
        settings.desktop && notify('pulse-test', 'Pulse Patrol', 'Тестовое оповещение'),
      ]);
      return {
        audio: audio.value?.ok === true,
        outputFallback: audio.value?.outputFallback === true,
        desktop: desktop.value === true,
      };
    });
  } else return;

  task.then(value => reply({ ok: true, ...value }), () => reply({ ok: false }));
  return true;
});

chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === MAINTENANCE) {
    serialized(async () => {
      const inbox = await loadInbox();
      const settings = await getSettings();
      const checks = await Promise.allSettled(Object.keys(inbox.tabs).map(async id => {
        const tab = await chrome.tabs.get(Number(id));
        if (tab.discarded || tab.frozen) return [id, 'unavailable'];
        const response = await sendToPage(id, { type: 'probe' });
        return [id, response ? null : 'unavailable'];
      }));
      const ids = Object.keys(inbox.tabs);
      checks.forEach((result, index) => {
        if (result.status === 'rejected') delete inbox.tabs[ids[index]];
        else if (result.value[1]) inbox.tabs[result.value[0]].status = result.value[1];
      });
      await save(inbox, settings);
    });
  } else if (name === REPEAT) {
    serialized(async () => {
      const inbox = await loadInbox();
      const settings = await getSettings();
      const previousDue = inbox.due;
      if (!previousDue || previousDue > Date.now() + 1000) return;
      inbox.due = 0;
      await save(inbox, settings);
      if (inbox.due && await play(settings)) console.debug('[Pulse Patrol] Повторный сигнал.');
    });
  }
});

function updateTab(tabId, unavailable) {
  serialized(async () => {
    const inbox = await loadInbox();
    if (!inbox.tabs[tabId]) return;
    if (unavailable) inbox.tabs[tabId].status = 'unavailable';
    else delete inbox.tabs[tabId];
    await save(inbox, await getSettings());
  });
}

chrome.tabs.onRemoved.addListener(id => updateTab(id, false));
chrome.tabs.onUpdated.addListener((id, change) => {
  if (change.discarded || change.frozen || change.status === 'loading') updateTab(id, true);
  else if (change.discarded === false || change.frozen === false) {
    sendToPage(id, { type: 'probe' }).catch(() => {});
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  serialized(async () => {
    const inbox = await loadInbox();
    const settings = await getSettings();
    if (!settings.enabled) {
      inbox.pending = {};
      inbox.tabs = {};
      inbox.reads = {};
    }
    if (inbox.due && changes.settings.oldValue?.interval !== settings.interval) {
      await chrome.alarms.clear(REPEAT);
      inbox.due = 0;
    }
    await save(inbox, settings);
    if (changes.settings.oldValue?.desktop !== false && !settings.desktop) {
      const active = await chrome.notifications.getAll();
      await Promise.all(Object.keys(active).map(id => chrome.notifications.clear(id)));
    }
  });
});

function initialize() {
  serialized(async () => save(await loadInbox(), await getSettings()));
}

chrome.runtime.onInstalled.addListener(initialize);
chrome.runtime.onStartup.addListener(initialize);

chrome.notifications.onClicked.addListener(id => {
  if (!id.startsWith(NOTIFICATION)) return;
  (async () => {
    const inbox = await loadInbox();
    const chat = id.slice(NOTIFICATION.length);
    const candidates = Object.entries(inbox.tabs)
      .filter(([, tab]) => tab.status !== 'outside')
      .sort(([, a], [, b]) => Number(Boolean(b.rows[chat])) - Number(Boolean(a.rows[chat])));
    let fallback;
    for (const [tabId, tab] of candidates) {
      try {
        const current = await chrome.tabs.get(Number(tabId));
        if (current.discarded || current.frozen) continue;
        fallback ??= current;
        if (!tab.rows[chat] || !await sendToPage(tabId, { type: 'open', chat })) continue;
        await chrome.tabs.update(current.id, { active: true });
        await chrome.windows.update(current.windowId, { focused: true });
        return;
      } catch {
        // The tab may be gone. Try the next candidate.
      }
    }
    if (fallback) {
      await chrome.tabs.update(fallback.id, { active: true });
      await chrome.windows.update(fallback.windowId, { focused: true });
    } else await chrome.tabs.create({ url: CHAT_URL });
  })().catch(error => console.warn('[Pulse Patrol] Не удалось открыть диалог.', error.name));
});
