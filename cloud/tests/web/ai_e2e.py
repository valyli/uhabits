"""Browser test of「AI 记录」on the deployed portal, as `loop-test` (never `valyli`). Calls the real model (a few cents).

  set up a numeric habit (via /sync) -> list page FAB -> ask flow ("跑步了" -> question) -> answer -> confirm card
  -> 记录 -> verify the entry on the server -> one-shot yes/no with notes -> cancel path -> cleanup (tombstones).

Usage (from cloud/):  <python with playwright> -I tests/web/ai_e2e.py [screenshot dir]
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ui_e2e as u  # noqa: E402  (reuses login / server / shot helpers and config)
from playwright.sync_api import sync_playwright  # noqa: E402

TAG = time.strftime('%m%d%H%M%S')
RUN = f'AI跑步{TAG}'
READ = f'AI读书{TAG}'
K_RUN = 'a1' * 8 + TAG.ljust(16, '0')
K_READ = 'b2' * 8 + TAG.ljust(16, '0')


def habit(key, name, **d):
    base = dict(name=name, question='', description='', category='AI测试', color=4, freqNum=1, freqDen=1, type=0,
                targetType=0, targetValue=0, unit='', archived=False, position=900, reminder=None)
    base.update(d)
    return {'kind': 'habit', 'key': key, 'updatedAt': int(time.time() * 1000), 'deleted': False, 'data': base}


def entry_on_server(key):
    srv = u.server()
    return {c['key']: c for c in srv.values() if c['kind'] == 'entry' and c['key'].startswith(key + '/') and not c['deleted']}


def send(page, text):
    page.fill('.ai-input', text)
    n = page.locator('.ai-msg.assistant').count()
    page.click('.ai-send')
    page.wait_for_function(f'() => document.querySelectorAll(".ai-msg.assistant").length > {n}', timeout=60000)
    return page.locator('.ai-msg.assistant').last


def cleanup_ai_leftovers():
    """Tombstone habits (and their entries) left by earlier AI test runs: names starting with AI跑步 / AI读书 / AI测试."""
    srv = u.server()
    keys = {c['key'] for c in srv.values() if c['kind'] == 'habit' and not c['deleted'] and c['data']
            and c['data'].get('name', '').startswith(('AI跑步', 'AI读书', 'AI测试'))}
    now = int(time.time() * 1000)
    dead = [{'kind': c['kind'], 'key': c['key'], 'updatedAt': now, 'deleted': True} for c in srv.values()
            if not c['deleted'] and (c['key'] in keys or c['key'].split('/')[0] in keys)]
    for i in range(0, len(dead), 400):
        u.server(dead[i:i + 400])


def main():
    cleanup_ai_leftovers()
    u.server([habit(K_RUN, RUN, type=1, unit='公里', targetValue=15, freqDen=7),
              habit(K_READ, READ, question='今天读书了吗？')])
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=u.CHROME)
        ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True,
                                  has_touch=True, locale='zh-CN', timezone_id='Asia/Shanghai')
        page = ctx.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        u.step('login')
        u.login(page)
        u.wait_synced(page)
        page.wait_for_selector(f'.habit-row:has-text("{RUN}")', timeout=30000)

        u.step('FAB -> AI page')
        page.click('.ai-fab')
        page.wait_for_selector('.ai-page .ai-input')

        u.step('ask flow: amount missing')
        last = send(page, f'今天{RUN[:-len(TAG)]}了')   # "今天AI跑步了" (no amount)
        txt = last.inner_text()
        print('  AI:', txt.replace('\n', ' ')[:120])
        if last.locator('.ai-card').count() == 0:     # expected: a question
            last = send(page, '6 公里，有点累')
        card = last.locator('.ai-card')
        card.wait_for(timeout=10000)
        assert RUN in card.inner_text() and '6' in card.inner_text(), card.inner_text()
        u.shot(page, 'ai-1-card.png')
        card.locator('button:has-text("记录")').click()
        page.wait_for_selector('.ai-card.done')
        u.wait_synced(page)
        got = entry_on_server(K_RUN)
        assert any(c['data']['value'] == 6000 for c in got.values()), got
        print('  server entry OK:', [(k[-10:], c['data']) for k, c in got.items()])

        u.step('one-shot yes/no with notes, then cancel path')
        last = send(page, f'刚才{READ[:-len(TAG)]}了半小时，看的是三体')
        card = last.locator('.ai-card')
        card.wait_for(timeout=10000)
        assert READ in card.inner_text(), card.inner_text()
        card.locator('button:has-text("记录")').click()
        page.wait_for_selector('.ai-msg.assistant:last-child .ai-card.done')
        u.wait_synced(page)
        got = entry_on_server(K_READ)
        assert any(c['data']['value'] == 2 and '三体' in c['data']['notes'] for c in got.values()), got
        last = send(page, f'昨天也{READ[:-len(TAG)]}了')
        card = last.locator('.ai-card')
        card.wait_for(timeout=10000)
        card.locator('button:has-text("不对")').click()
        page.wait_for_selector('.ai-msg.assistant:last-child .ai-card.done:has-text("没有记录")')
        assert len(entry_on_server(K_READ)) == 1
        u.shot(page, 'ai-2-chat.png')

        u.step('cleanup')
        srv = u.server()
        now = int(time.time() * 1000)
        dead = [{'kind': c['kind'], 'key': c['key'], 'updatedAt': now, 'deleted': True}
                for c in srv.values() if not c['deleted'] and (c['key'] in (K_RUN, K_READ) or c['key'].split('/')[0] in (K_RUN, K_READ))]
        u.server(dead)
        browser.close()
    assert not errors, errors
    print('ALL OK')


if __name__ == '__main__':
    main()
