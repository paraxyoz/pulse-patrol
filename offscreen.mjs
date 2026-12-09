import { playSound } from './audio.mjs';

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.target !== 'audio' || sender.tab || sender.id !== chrome.runtime.id) return;
  playSound(message.tone, message.volume, message.outputDeviceId).then(
    result => reply({ ok: true, ...result }),
    error => {
      console.warn('[Pulse Patrol] Не удалось воспроизвести звук.', error.name);
      reply({ ok: false });
    },
  );
  return true;
});
