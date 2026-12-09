// MAIN world. Listen to the chat socket SendPulse already owns.
// Never read its URL, subprotocol, outgoing data, or authentication state.
(() => {
  const bus = 'pulse-patrol:wire';
  const probeEvent = 'pulse-patrol:probe';
  let socket;
  let listeners;
  let state;
  let lastFrame = 0;
  let active = false;

  function emit(payload) {
    document.dispatchEvent(new CustomEvent(bus, { detail: payload }));
  }

  async function digest(value) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return Array.from(new Uint8Array(bytes, 0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
  }

  function report(force = false) {
    let status = 'connecting';
    if (!navigator.onLine) status = 'offline';
    else if (socket?.readyState === 1 && lastFrame && Date.now() - lastFrame < 120000) status = 'live';
    else if (socket?.readyState === 1 && lastFrame) status = 'stale';
    else if (socket?.readyState >= 2) status = 'reconnecting';

    if (force || status !== state) {
      state = status;
      emit({ status });
    }
  }

  async function onFrame({ data }) {
    lastFrame = Date.now();
    report();
    if (!active || typeof data !== 'string') return;

    try {
      const { event, data: payload } = JSON.parse(data);
      if (typeof event !== 'string' || (event !== 'message' &&
          !(event.endsWith(':message:new') && event !== 'notices:message:new'))) return;
      const message = payload?.message;
      if (message?.direction !== 1 || message.type === 'operator' ||
          message.channel_data?.source === 'conversation_routing') return;

      const contact = message.contact_id;
      const id = message._id ?? message.id;
      if (!/^[\w-]{1,128}$/.test(String(contact ?? '')) ||
          !/^[\w.-]{1,160}$/.test(String(id ?? ''))) return;
      const [chat, key] = await Promise.all([digest(String(contact)), digest(contact + ':' + id)]);
      if (active) emit({ chat, key });
    } catch (error) {
      console.debug('[Pulse Patrol] Не удалось обработать событие SendPulse.', error.name);
    }
  }

  function probe(force = false) {
    const next = active && location.pathname === '/chatbots/chats' && window.spChatWs instanceof WebSocket
      ? window.spChatWs : null;
    if (next !== socket) {
      listeners?.abort();
      socket = next;
      lastFrame = socket?.readyState === 1 ? Date.now() : 0;
      if (socket) {
        listeners = new AbortController();
        const options = { signal: listeners.signal };
        socket.addEventListener('open', () => {
          lastFrame = Date.now();
          report();
        }, options);
        socket.addEventListener('message', onFrame, options);
        socket.addEventListener('close', () => report(), options);
        socket.addEventListener('error', () => report(), options);
      }
    }
    report(force);
  }

  document.addEventListener(probeEvent, event => {
    if (typeof event.detail === 'boolean') active = event.detail;
    probe(true);
  });
  addEventListener('online', () => probe(true));
  addEventListener('offline', () => probe(true));
  addEventListener('pageshow', () => probe(true));
  document.addEventListener('visibilitychange', () => probe(true));
  setInterval(probe, 3000);
})();
