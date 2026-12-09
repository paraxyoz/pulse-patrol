import { DEFAULTS, getSettings, normalizeSettings, TONES } from './config.mjs';
import { deleteCustomSound, getCustomSound, playSound, saveCustomSound } from './audio.mjs';

const byId = id => document.getElementById(id);
const switches = ['enabled', 'sound', 'desktop', 'repeat'];
const statuses = {
  live: ['На связи', 'Учитываются загруженные в SendPulse диалоги.'],
  connecting: ['Подключение', 'Ожидаем список и соединение SendPulse.'],
  reconnecting: ['Переподключение', 'SendPulse восстанавливает соединение.'],
  stale: ['Связь не подтверждена', 'Проверьте, обновляется ли список чатов.'],
  offline: ['Нет сети', 'Отслеживание возобновится после подключения.'],
  unavailable: ['Вкладка приостановлена', 'Активируйте вкладку с диалогами SendPulse.'],
  outside: ['Ожидает вкладку', 'Откройте раздел Chats в SendPulse.'],
  disabled: ['Выключено', 'Включите отслеживание, чтобы получать сигналы.'],
};

let settings = { ...DEFAULTS };
let dashboard = { status: 'outside', count: null };
let custom;
let writes = Promise.resolve();

function feedback(message, error = false) {
  byId('feedback').hidden = !message;
  byId('feedback').dataset.error = String(error);
  byId('feedback').textContent = message;
}

function volumeLabel() {
  byId('volume-value').textContent = byId('volume').value + '%';
}

function renderStatus() {
  const status = settings.enabled ? dashboard.status : 'disabled';
  const [label, help] = statuses[status] ?? statuses.outside;
  byId('connection').dataset.state = status;
  byId('connection-label').textContent = label;
  byId('monitor-help').textContent = help;
  byId('unread').textContent = status === 'live' && dashboard.count !== null ? dashboard.count : '—';
}

function render() {
  for (const id of switches) byId(id).checked = settings[id];
  if (document.activeElement !== byId('interval')) byId('interval').value = settings.interval;
  byId('interval').disabled = !settings.repeat;
  if (document.activeElement !== byId('volume')) byId('volume').value = settings.volume;
  volumeLabel();
  byId('tone').value = settings.tone === 'custom' && !custom ? DEFAULTS.tone : settings.tone;
  renderStatus();
}

function renderTones() {
  const tones = Object.entries(TONES).map(([id, name]) => new Option(name, id));
  if (custom) tones.push(new Option('Свой звук · ' + custom.name, 'custom'));
  byId('tone').replaceChildren(...tones);
  byId('remove').hidden = !custom;
}

function persist(patch) {
  settings = normalizeSettings({ ...settings, ...patch });
  render();
  const value = settings;
  const result = writes.then(() => chrome.storage.local.set({ settings: value }));
  writes = result.catch(() => feedback('Не удалось сохранить настройки.', true));
  return result;
}

function whenClicked(id, action) {
  byId(id).addEventListener('click', async () => {
    try {
      await action();
    } catch (error) {
      feedback(error.message || 'Действие не удалось.', true);
    }
  });
}

for (const id of switches) {
  byId(id).addEventListener('change', event => { persist({ [id]: event.target.checked }).catch(() => {}); });
}

byId('interval').addEventListener('change', event => {
  const value = event.target.valueAsNumber;
  persist({ interval: value }).catch(() => {});
  event.target.value = settings.interval;
  if (!Number.isFinite(value) || value !== settings.interval) feedback('Укажите интервал от 30 до 3600 секунд.', true);
  else feedback('');
});

byId('volume').addEventListener('input', () => {
  volumeLabel();
  persist({ volume: byId('volume').valueAsNumber }).catch(() => {});
});

byId('tone').addEventListener('change', event => { persist({ tone: event.target.value }).catch(() => {}); });

byId('file').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  byId('choose').disabled = byId('remove').disabled = true;
  feedback('Проверяем воспроизведение…');
  try {
    await saveCustomSound(file);
    custom = await getCustomSound();
    renderTones();
    await persist({ tone: 'custom' });
    feedback('Свой звук сохранён.');
  } catch (error) {
    feedback(error.message, true);
  } finally {
    event.target.value = '';
    byId('choose').disabled = byId('remove').disabled = false;
  }
});

whenClicked('choose', () => byId('file').click());
whenClicked('expand', () => chrome.runtime.openOptionsPage());
whenClicked('all-settings', () => chrome.runtime.openOptionsPage());
whenClicked('preview', async () => {
  if (!settings.volume) return feedback('Увеличьте громкость для прослушивания.', true);
  await playSound(settings.tone, settings.volume);
  feedback('Воспроизводится выбранный звук.');
});
whenClicked('remove', async () => {
  await deleteCustomSound();
  custom = null;
  renderTones();
  await persist({ tone: DEFAULTS.tone });
  feedback('Файл удалён. Выбран стандартный звук.');
});
whenClicked('test', async () => {
  await writes;
  const result = await chrome.runtime.sendMessage({ target: 'worker', type: 'test' });
  const messages = [];
  if (settings.sound) messages.push(!settings.volume ? 'Громкость 0%.' :
    result?.audio ? 'Звук запущен.' : 'Звук не воспроизвёлся.');
  if (settings.desktop) messages.push(result?.desktop ? 'Уведомление передано Chrome.' : 'Chrome отклонил уведомление.');
  feedback(messages.join(' ') || 'Включите звук или системные уведомления.', !(result?.audio || result?.desktop));
});
whenClicked('reset', () => {
  const dialog = byId('reset-dialog');
  dialog.returnValue = 'cancel';
  dialog.showModal();
});
byId('reset-dialog').addEventListener('close', async event => {
  if (event.target.returnValue !== 'confirm') return;
  try {
    await deleteCustomSound();
    custom = null;
    renderTones();
    await persist(DEFAULTS);
    feedback('Стандартные настройки восстановлены.');
  } catch (error) {
    feedback(error.message, true);
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.dashboard) {
    dashboard = changes.dashboard.newValue ?? dashboard;
    renderStatus();
  }
});

try {
  const [saved, stored, sound, tab] = await Promise.all([
    getSettings(), chrome.storage.session.get('dashboard'), getCustomSound(), chrome.tabs.getCurrent(),
  ]);
  document.body.classList.toggle('popup', !tab);
  settings = saved;
  dashboard = stored.dashboard ?? dashboard;
  custom = sound;
} catch {
  feedback('Не удалось загрузить сохранённые настройки.', true);
}
renderTones();
render();
