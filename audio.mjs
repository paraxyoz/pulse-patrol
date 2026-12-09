import { DEFAULTS, MAX_AUDIO_BYTES, MAX_PLAYBACK_MS, TONES } from './config.mjs';

let playing;

function openLibrary() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('pulse-patrol-audio', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('sounds');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('Не удалось открыть хранилище звуков.'));
  });
}

async function library(mode, operation) {
  const db = await openLibrary();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('sounds', mode);
      const request = operation(tx.objectStore('sounds'));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(new Error('Не удалось сохранить или прочитать звук.'));
    });
  } finally {
    db.close();
  }
}

export function getCustomSound() {
  return library('readonly', store => store.get('custom'));
}

export function deleteCustomSound() {
  return library('readwrite', store => store.delete('custom'));
}

export async function saveCustomSound(file) {
  if (!file.size || file.size > MAX_AUDIO_BYTES) {
    throw new Error('Выберите непустой аудиофайл размером до 12 МБ.');
  }
  const url = URL.createObjectURL(file);
  const player = new Audio(url);
  player.muted = true;
  const hasAudio = () => player.currentTime > 0 &&
    (typeof player.webkitAudioDecodedByteCount !== 'number' || player.webkitAudioDecodedByteCount > 0);
  const decodable = new Promise((resolve, reject) => {
    player.addEventListener('timeupdate', () => {
      if (hasAudio()) resolve();
    });
    player.addEventListener('ended', () => {
      if (hasAudio()) resolve();
      else reject(new Error('В файле нет доступной звуковой дорожки.'));
    }, { once: true });
    player.addEventListener('error', () => reject(new Error('Файл не декодируется.')), { once: true });
    player.play().catch(reject);
  });
  let timeout;
  try {
    await Promise.race([decodable, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Время ожидания истекло.')), 5000);
    })]);
  } catch {
    throw new Error('Chrome не смог воспроизвести файл. Проверьте формат или выберите другой файл.');
  } finally {
    clearTimeout(timeout);
    player.pause();
    player.removeAttribute('src');
    player.load();
    URL.revokeObjectURL(url);
  }
  await library('readwrite', store => store.put({ blob: file, name: file.name }, 'custom'));
}

export async function playSound(tone, volume, outputDeviceId = '') {
  const custom = tone === 'custom' ? await getCustomSound() : null;
  const asset = Object.hasOwn(TONES, tone) ? tone : DEFAULTS.tone;
  const objectUrl = custom ? URL.createObjectURL(custom.blob) : null;
  playing?.stop();
  const player = new Audio(objectUrl ?? chrome.runtime.getURL('sounds/' + asset + '.wav'));
  player.volume = Math.min(1, Math.max(0, volume / 100));
  let stopped = false;

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    player.pause();
    player.removeAttribute('src');
    player.load();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    if (playing?.stop === stop) playing = undefined;
  }

  playing = { stop };
  const timer = setTimeout(stop, MAX_PLAYBACK_MS);
  player.addEventListener('ended', stop, { once: true });

  let outputFallback = false;
  if (outputDeviceId) {
    try {
      await player.setSinkId(outputDeviceId);
    } catch {
      // The requested output may be unplugged or no longer permitted.
      outputFallback = true;
    }
  }
  if (stopped) return { outputFallback };
  try {
    await player.play();
    player.addEventListener('error', stop, { once: true });
  } catch {
    if (!stopped) {
      stop();
      throw new Error('Не удалось воспроизвести выбранный звук.');
    }
  }
  return { outputFallback };
}
