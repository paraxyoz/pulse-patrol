export const CHAT_URL = 'https://login.sendpulse.com/chatbots/chats';
export const DEFAULTS = Object.freeze({
  enabled: true,
  sound: true,
  desktop: true,
  repeat: false,
  interval: 30,
  volume: 75,
  tone: 'pulse',
  outputDeviceId: '',
});

export const TONES = Object.freeze({
  pulse: 'Пульс',
  beacon: 'Маяк',
  knock: 'Стук',
});

export const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
export const MAX_PLAYBACK_MS = 8000;

export function normalizeSettings(settings = {}) {
  const result = { ...DEFAULTS };
  for (const key of ['enabled', 'sound', 'desktop', 'repeat']) {
    if (typeof settings[key] === 'boolean') result[key] = settings[key];
  }
  if (Number.isFinite(settings.volume)) result.volume = Math.min(100, Math.max(0, Math.round(settings.volume)));
  if (Number.isFinite(settings.interval)) result.interval = Math.min(3600, Math.max(30, Math.round(settings.interval)));
  if (settings.tone === 'custom' || Object.hasOwn(TONES, settings.tone)) result.tone = settings.tone;
  if (typeof settings.outputDeviceId === 'string') result.outputDeviceId = settings.outputDeviceId;
  return result;
}

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return normalizeSettings(settings);
}
