// Isolated world. Send only hashed identifiers, the unread bit and connection status.
(() => {
  const path = '/chatbots/chats';
  const bus = 'pulse-patrol:wire';
  const probeEvent = 'pulse-patrol:probe';
  let enabled = false;
  let wireStatus = 'connecting';
  let observedRoot;
  let lastSnapshot;
  let scanning = false;
  let dirty = false;
  let forceSnapshot = false;
  let revision = 0;
  let hashes = new WeakMap();

  function send(message) {
    chrome.runtime.sendMessage({ target: 'worker', ...message }).catch(() => {
      // Reloading or replacing the extension invalidates the old page script.
    });
  }

  function probe() {
    document.dispatchEvent(new CustomEvent(probeEvent, { detail: enabled }));
  }

  function digest(link, contact) {
    if (!hashes.has(link)) {
      hashes.set(link, crypto.subtle.digest('SHA-256', new TextEncoder().encode(contact))
        .then(bytes => Array.from(new Uint8Array(bytes, 0, 16), n => n.toString(16).padStart(2, '0')).join('')));
    }
    return hashes.get(link);
  }

  function getRows(root) {
    return Array.from(root?.querySelectorAll('.media-dialogs-list .media-chat-item') ?? [], row => {
      const link = row.querySelector('a[href]');
      if (!link || link.origin !== location.origin || link.pathname !== path) return null;
      const contact = new URLSearchParams(link.search).get('contact_id');
      const marker = row.querySelector('app-chat-item-unread-badge');
      if (!contact || !marker || !/^[\w-]{1,128}$/.test(contact)) return null;

      const badge = marker.querySelector('.badge');
      return { contact, unread: Number(badge?.textContent.trim()) > 0, link };
    }).filter(Boolean);
  }

  function currentRoot() {
    return location.pathname === path ? document.querySelector('app-chat app-dialogs') : null;
  }

  const listObserver = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes') hashes.delete(record.target);
    }
    const changed = records.some(record => {
      const node = record.target.nodeType === Node.ELEMENT_NODE ? record.target : record.target.parentElement;
      return node?.closest('app-chat-item-unread-badge') ||
        (record.type === 'attributes' && node?.closest('.media-chat-item')) ||
        [...record.addedNodes, ...record.removedNodes].some(child => child.nodeType === Node.ELEMENT_NODE &&
          (child.matches('.media-chat-item, .media-dialogs-list') ||
           child.querySelector('.media-chat-item, .media-dialogs-list')));
    });
    if (changed) schedule();
  });

  function updateRoot() {
    const root = enabled ? currentRoot() : null;
    if (root === observedRoot) return;
    listObserver.disconnect();
    observedRoot = root;
    revision++;
    if (root) listObserver.observe(root, {
      subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['href'],
    });
    probe();
    schedule(true);
  }

  const pageObserver = new MutationObserver(updateRoot);

  function schedule(force = false) {
    forceSnapshot ||= force;
    dirty = true;
    if (scanning) return;
    scanning = true;
    queueMicrotask(scan);
  }

  async function scan() {
    try {
      while (dirty) {
        dirty = false;
        const force = forceSnapshot;
        forceSnapshot = false;
        if (!enabled) continue;
        const generation = revision;
        const status = observedRoot ? wireStatus :
          location.pathname === path ? 'connecting' : 'outside';
        const rows = await Promise.all(getRows(observedRoot)
          .map(async ({ contact, unread, link }) => [await digest(link, contact), unread]));
        if (generation !== revision) continue;
        const snapshot = JSON.stringify({ status, rows });
        if (force || snapshot !== lastSnapshot) {
          lastSnapshot = snapshot;
          send({ type: 'snapshot', status, rows });
        }
      }
    } catch (error) {
      console.debug('[Pulse Patrol] Не удалось проверить список диалогов.', error.name);
    } finally {
      scanning = false;
    }
  }

  document.addEventListener(bus, ({ detail }) => {
    if (!enabled || !detail) return;
    if (['live', 'connecting', 'reconnecting', 'offline', 'stale'].includes(detail.status)) {
      if (wireStatus !== detail.status) {
        wireStatus = detail.status;
        schedule();
      }
      return;
    }
    if (observedRoot && /^[a-f0-9]{32}$/.test(detail.chat) && /^[a-f0-9]{32}$/.test(detail.key)) {
      send({ type: 'incoming', chat: detail.chat, key: detail.key });
    }
  });

  async function openDialog(chat) {
    for (const { contact, link } of getRows(currentRoot())) {
      if (await digest(link, contact) === chat && link.isConnected) {
        // Use the site's existing link and click handler so it updates its read state.
        link.click();
        return true;
      }
    }
    return false;
  }

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message?.target !== 'page') return;
    if (message.type === 'probe') {
      updateRoot();
      probe();
      schedule(true);
      reply(true);
    } else if (message.type === 'open') {
      openDialog(message.chat).then(reply, () => reply(false));
      return true;
    }
  });

  function configure(settings) {
    const next = settings?.enabled !== false;
    if (enabled === next) return;
    enabled = next;
    if (enabled) pageObserver.observe(document, { childList: true, subtree: true });
    else {
      pageObserver.disconnect();
      hashes = new WeakMap();
      lastSnapshot = undefined;
    }
    updateRoot();
    probe();
    schedule(true);
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) configure(changes.settings.newValue);
  });
  chrome.storage.local.get('settings').then(({ settings }) => configure(settings)).catch(() => {});
})();
