"""Local Chromium integration check. The SendPulse page and socket are replaced with a fixture."""
import json
import hashlib
import os
import re
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
CHAT_URL = "https://login.sendpulse.com/chatbots/chats"
FIXTURE = """
<app-chat><app-dialogs><div class="media-dialogs-list"></div></app-dialogs></app-chat>
<script>
  window.spChatWs = new WebSocket('wss://login.sendpulse.com/wss/');
  window.unread = (id, count) => {
    let row = document.getElementById(id);
    if (!row) {
      row = document.createElement('div');
      row.id = id;
      row.className = 'media-chat-item';
      row.innerHTML = '<a href="/chatbots/chats?contact_id=' + id + '&channel=telegram">Test dialog</a>'
        + '<app-chat-item-unread-badge><span class="badge"></span></app-chat-item-unread-badge>';
      document.querySelector('.media-dialogs-list').append(row);
      row.querySelector('a').onclick = event => {
        event.preventDefault();
        window.opened = id;
        window.unread(id, 0);
      };
    }
    row.querySelector('.badge').textContent = count || '';
  };
  window.unread('existing', 0);
  window.unread('historic', 1);
  window.spChatWs.addEventListener('message', ({data}) => {
    const {event, data: payload} = JSON.parse(data);
    const message = payload?.message;
    if (event === 'telegram:message:new' && message?.direction === 1) {
      const current = document.getElementById(message.contact_id)?.querySelector('.badge').textContent;
      window.unread(message.contact_id, Number(current ?? 0) + 1);
    }
  });
</script>
"""


def launch(playwright, profile):
    return playwright.chromium.launch_persistent_context(
        profile,
        channel="chromium",
        headless=True,
        args=[
            f"--disable-extensions-except={ROOT}",
            f"--load-extension={ROOT}",
            "--use-fake-device-for-media-stream",
            "--use-fake-ui-for-media-stream",
        ],
    )


def extension(context):
    worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
    return worker, worker.url.rsplit("/", 1)[0] + "/settings.html"


def socket_frame(socket, chat, identity, direction=1):
    socket.send(json.dumps({
        "event": "telegram:message:new",
        "data": {"message": {"_id": identity, "contact_id": chat, "direction": direction}},
    }))


def worker_state(worker):
    return worker.evaluate("async () => (await chrome.storage.session.get('inbox')).inbox")


def check(playwright, profile):
    with launch(playwright, profile) as context:
        worker, settings_url = extension(context)
        settings = context.new_page()
        settings.goto(settings_url)
        expect(settings.locator("#connection-label")).to_have_text("Ожидает вкладку")
        settings.locator("#test").click()
        expect(settings.locator("#feedback")).to_contain_text("Звук запущен.")
        settings.locator("#file").set_input_files({
            "name": "bad.wav", "mimeType": "audio/wav", "buffer": b"not an audio file",
        })
        expect(settings.locator("#feedback")).to_contain_text("Chrome не смог")
        settings.locator("#file").set_input_files(ROOT / "sounds" / "beacon.wav")
        expect(settings.locator("#feedback")).to_have_text("Свой звук сохранён.")
        expect(settings.locator("#tone")).to_have_value("custom")
        output = settings.locator("#output-device")
        expect(output.locator("option").nth(1)).to_be_attached()
        speaker_id = output.locator("option").nth(1).get_attribute("value")
        output.select_option(speaker_id)
        expect(settings.locator("#feedback")).to_have_text("Устройство вывода сохранено.")
        settings.locator("#preview").click()
        expect(settings.locator("#feedback")).to_contain_text("Воспроизводится")
        settings.locator("#test").click()
        expect(settings.locator("#feedback")).to_contain_text("Звук запущен.")

        worker.evaluate("""async () => {
          const {settings} = await chrome.storage.local.get('settings');
          await chrome.storage.local.set({settings: {...settings, outputDeviceId: 'unplugged-device'}});
        }""")
        expect(output).to_have_value("unplugged-device")
        settings.locator("#preview").click()
        expect(settings.locator("#feedback")).to_contain_text("через системный выход")
        settings.locator("#test").click()
        expect(settings.locator("#feedback")).to_contain_text(
            re.compile("через системный выход.*уведомление", re.IGNORECASE)
        )
        output.select_option(speaker_id)
        expect(settings.locator("#feedback")).to_have_text("Устройство вывода сохранено.")

        assert "pulse-test" in worker.evaluate("chrome.notifications.getAll()")
        banners = settings.get_by_role("switch", name=re.compile("Баннеры Windows"))
        banners.uncheck()
        expect(settings.locator("#sound")).to_be_checked()
        settings.wait_for_function("async () => !Object.keys(await chrome.notifications.getAll()).length")
        settings.locator("#test").click()
        expect(settings.locator("#feedback")).to_have_text("Звук запущен.")
        assert not worker.evaluate("chrome.notifications.getAll()")

        sockets = []
        context.route(CHAT_URL, lambda route: route.fulfill(content_type="text/html", body=FIXTURE))
        context.route_web_socket("wss://login.sendpulse.com/wss/", lambda socket: sockets.append(socket))
        first = context.new_page()
        first.goto(CHAT_URL)
        second = context.new_page()
        second.goto(CHAT_URL)
        expect(settings.locator("#connection-label")).to_have_text("На связи")
        expect(settings.locator("#unread")).to_have_text("1")
        settings.wait_for_function("""async () =>
          Object.values((await chrome.storage.session.get('inbox')).inbox.tabs)
            .filter(tab => tab.status === 'live').length === 2""")
        assert not worker_state(worker)["seen"]

        settings.bring_to_front()
        socket_frame(sockets[0], "existing", "from_agent", direction=2)
        assert not worker_state(worker)["seen"]
        socket_frame(sockets[0], "existing", "one")
        socket_frame(sockets[1], "existing", "one")
        expect(settings.locator("#unread")).to_have_text("2")
        socket_frame(sockets[0], "new", "two")
        socket_frame(sockets[1], "new", "two")
        expect(settings.locator("#unread")).to_have_text("3")
        socket_frame(sockets[0], "new", "three")
        settings.wait_for_function(
            """async () => Object.keys((await chrome.storage.session.get('inbox')).inbox.seen).length === 3"""
        )
        assert worker.evaluate("chrome.alarms.get('pulse-repeat')") is None

        settings.locator("#repeat").check()
        settings.wait_for_function(
            """async () => (await chrome.storage.session.get('inbox')).inbox.due > Date.now()"""
        )
        assert worker.evaluate("chrome.alarms.get('pulse-repeat')")["name"] == "pulse-repeat"
        with context.expect_console_message(lambda message: "Повторный сигнал" in message.text, timeout=50000):
            pass
        assert not worker.evaluate("chrome.notifications.getAll()")
        chat = hashlib.sha256(b"new").hexdigest()[:32]
        assert worker.evaluate("""async chat => {
          const {inbox} = await chrome.storage.session.get('inbox');
          const tabId = Number(Object.keys(inbox.tabs)[0]);
          return chrome.tabs.sendMessage(tabId, {target: 'page', type: 'open', chat});
        }""", chat)
        assert first.evaluate("window.opened") == "new"
        first.evaluate("unread('existing', 0)")
        expect(settings.locator("#unread")).to_have_text("1")
        assert worker.evaluate("chrome.alarms.get('pulse-repeat')") is None

        second.close()
        first.reload()
        expect(settings.locator("#connection-label")).to_have_text("На связи")
        expect(settings.locator("#unread")).to_have_text("1")
        context.set_offline(True)
        expect(settings.locator("#connection-label")).to_have_text("Нет сети")
        context.set_offline(False)
        first.evaluate("spChatWs.close()")
        expect(settings.locator("#connection-label")).to_have_text("Переподключение")
        first.evaluate("window.spChatWs = new WebSocket('wss://login.sendpulse.com/wss/')")
        expect(settings.locator("#connection-label")).to_have_text("На связи")
        socket_frame(sockets[-1], "existing", "after_reload")
        settings.wait_for_function(
            """async () => Object.keys((await chrome.storage.session.get('inbox')).inbox.seen).length === 4"""
        )

        preview = os.getenv("PULSE_PATROL_SCREENSHOT")
        if preview:
            settings.set_viewport_size({"width": 380, "height": 600})
            settings.screenshot(path=preview, full_page=True)

    with launch(playwright, profile) as context:
        _, settings_url = extension(context)
        settings = context.new_page()
        settings.goto(settings_url)
        expect(settings.locator("#tone")).to_have_value("custom")
        expect(settings.locator("#output-device")).to_have_value(speaker_id)
        expect(settings.locator("#repeat")).to_be_checked()
        expect(settings.locator("#desktop")).not_to_be_checked()
        settings.locator("#remove").click()
        expect(settings.locator("#tone")).to_have_value("pulse")
        settings.locator("#reset").click()
        settings.locator("#reset-dialog button[value=confirm]").click()
        expect(settings.locator("#repeat")).not_to_be_checked()
        expect(settings.locator("#desktop")).to_be_checked()
        expect(settings.locator("#volume")).to_have_value("75")
        expect(settings.locator("#output-device")).to_have_value("")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="pulse-patrol-") as profile, sync_playwright() as playwright:
        check(playwright, profile)
    print("Pulse Patrol: Chromium integration checks passed.")
