"""Browser test of the deployed portal, logged in as the test user `loop-test` (never `valyli`).

  login (Cognito hosted UI) -> create a yes/no and a numeric habit -> toggle check marks, notes,
  enter a number -> edit -> archive -> habit screen charts -> calendar toggle -> create + revoke a
  device -> verify every record on the server with POST /sync (test token) -> mobile screenshots ->
  delete the test habits (tombstones) and tombstone their entries.

Usage (from cloud/):  <python with playwright> -I tests/web/ui_e2e.py [screenshot dir]
Needs cdk-outputs.json, .secrets/loop-test.txt and local AWS credentials (scripts/test-token.py).
Chromium: PW_CHROMIUM or ~/.cache/ms-playwright/chromium-1255/chrome-linux-arm64/chrome.
"""
import json
import os
import subprocess
import sys
import time
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, '.work', 'e2e')
os.makedirs(OUT, exist_ok=True)
O = json.load(open(os.path.join(ROOT, 'cdk-outputs.json')))['LoopHabits']
SITE, API = O['SiteUrl'], O['ApiUrl']
CRED = dict(l.strip().split('=', 1) for l in open(os.path.join(ROOT, '.secrets', 'loop-test.txt')) if '=' in l)
CHROME = os.environ.get('PW_CHROMIUM') or os.path.expanduser('~/.cache/ms-playwright/chromium-1255/chrome-linux-arm64/chrome')
TAG = time.strftime('%m%d%H%M%S')
YN = f'E2E 读书 {TAG}'
NUM = f'E2E 跑步 {TAG}'
CAT = 'E2E测试'

_token = None


def token():
    global _token
    if not _token:
        _token = subprocess.check_output(['python3', '-I', os.path.join(ROOT, 'scripts', 'test-token.py')], text=True).strip()
    return _token


def server(changes=None):
    """Full download of the test user's records (or upload `changes`)."""
    out, since, cont = {}, 0, False
    while True:
        body = {'since': since, 'changes': changes or [], 'client': 'e2e'}
        if cont:
            body['continue'] = True
        req = urllib.request.Request(f'{API}/sync', data=json.dumps(body).encode(), method='POST',
                                     headers={'authorization': f'Bearer {token()}', 'content-type': 'application/json'})
        r = json.load(urllib.request.urlopen(req))
        changes = None
        for c in r['changes']:
            out[(c['kind'], c['key'])] = c
        since = r['seq']
        if not r['more']:
            return out
        cont = True


def cleanup_leftovers():
    """Tombstones habits (and their entries) left behind by an interrupted earlier run."""
    srv = server()
    now = int(time.time() * 1000)
    dead = [k[1] for k, v in srv.items() if k[0] == 'habit' and not v['deleted'] and (v['data'] or {}).get('name', '').startswith('E2E ')]
    tomb = [{'kind': 'habit', 'key': u, 'updatedAt': now, 'deleted': True} for u in dead]
    tomb += [{'kind': 'entry', 'key': k[1], 'updatedAt': now, 'deleted': True} for k, v in srv.items()
             if k[0] == 'entry' and not v['deleted'] and k[1].split('/')[0] in dead]
    for i in range(0, len(tomb), 500):
        server(tomb[i:i + 500])
    if dead:
        print('  removed leftovers from an earlier run:', len(dead), 'habits')


def step(msg):
    print(f'[{time.strftime("%H:%M:%S")}] {msg}', flush=True)


def wait_synced(page):
    page.wait_for_function("() => document.getElementById('sync-status').textContent.startsWith('已同步')", timeout=30000)


def shot(page, name, full=True):
    page.screenshot(path=os.path.join(OUT, name), full_page=full)


def login(page):
    page.goto(SITE)
    page.wait_for_selector('#login-view:not([hidden]), #app-view:not([hidden])')
    if page.is_visible('#app-view'):
        return
    page.click('#login')
    page.wait_for_url('**amazoncognito.com/**')
    user = page.locator('input[name=username]:visible').first
    user.fill(CRED['username'])
    pw = page.locator('input[name=password]:visible').first
    if not pw.count():
        page.keyboard.press('Enter')
        pw = page.locator('input[name=password]:visible').first
        pw.wait_for()
    pw.fill(CRED['password'])
    pw.press('Enter')
    try:
        page.wait_for_url(f'{SITE}/**')
    except Exception:
        shot(page, 'login-failed.png')
        print('  login page text:', page.inner_text('body')[:500])
        raise
    page.wait_for_selector('#app-view:not([hidden])', timeout=30000)


def row(page, name):
    return page.locator('.habit-row', has=page.locator('.hname', has_text=name))


def create_habit(page, kind, name, fill):
    page.click('button[aria-label="添加新习惯"]')
    page.click(f'.type-opt:has-text("{kind}")')
    page.wait_for_selector('.edit-form')
    page.fill('input[name=name]', name)
    fill(page)
    page.click('.edit-form button[type=submit]')
    page.wait_for_function('() => location.hash === "#/"')
    row(page, name).wait_for()
    return row(page, name).get_attribute('data-uuid')


def cell(page, uuid, date):
    return page.locator(f'.habit-row[data-uuid="{uuid}"] .cell[data-date="{date}"]')


def cell_value(page, uuid, date):
    return int(cell(page, uuid, date).get_attribute('data-value'))


def wait_value(page, uuid, date, value, timeout=10):
    end = time.time() + timeout
    while True:
        try:
            got = cell_value(page, uuid, date)
        except Exception as e:  # re-render in progress
            got = repr(e)
        if got == value:
            return
        if time.time() > end:
            shot(page, 'wait-value-failed.png')
            raise AssertionError(f'{uuid}/{date}: expected {value}, got {got}')
        time.sleep(0.1)


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME)
        ctx = browser.new_context(viewport={'width': 1280, 'height': 900}, locale='zh-CN', timezone_id='Asia/Shanghai')
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        # (the Cognito hosted UI logs a 404 for its own favicon - only our site counts)
        page.on('console', lambda m: errors.append(f'{m.text} @ {page.url}') if m.type == 'error' and page.url.startswith(SITE) else None)

        cleanup_leftovers()
        step('login as loop-test')
        login(page)
        wait_synced(page)
        shot(page, 'desktop-1-list-before.png')

        step('create yes/no habit')
        def yn_fill(pg):
            pg.fill('input[name=question]', '今天读书了吗？')
            pg.check('input[name=freq][value=week]')
            pg.locator('.radio-line:has(input[value=week]) input[type=number]').fill('3')
            pg.click('.swatch[data-color="3"]')
            pg.fill('input[name=category]', CAT)
            pg.check('input[name=reminderOn]')
            pg.fill('input[name=reminderTime]', '07:30')
            for bit in ('3', '4', '5', '6', '0', '1'):  # leave only Monday (bit 2) checked -> then add Wed/Fri
                pg.uncheck(f'.wd-row input[data-bit="{bit}"]')
            pg.check('.wd-row input[data-bit="4"]')
            pg.check('.wd-row input[data-bit="6"]')
            pg.fill('textarea[name=description]', '每周三次')
        yn = create_habit(page, '完成与否', YN, yn_fill)

        step('create numeric habit')
        def num_fill(pg):
            pg.fill('input[name=question]', '今天跑了几公里？')
            pg.fill('input[name=unit]', '公里')
            pg.fill('input[name=targetValue]', '5')
            pg.select_option('select[name=targetType]', '0')
            pg.select_option('select[name=numFreq]', '1')
            pg.click('.swatch[data-color="1"]')
            pg.fill('input[name=category]', CAT)
        num = create_habit(page, '可量化的', NUM, num_fill)

        days = page.eval_on_selector_all(f'.habit-row[data-uuid="{yn}"] .cell', 'els => els.map(e => e.dataset.date)')
        today, d1, d2, d3 = days[0], days[1], days[2], days[3]
        step(f'toggle check marks (today={today})')
        assert cell_value(page, yn, today) == -1
        cell(page, yn, today).click()
        wait_value(page, yn, today, 2)
        cell(page, yn, today).click()
        wait_value(page, yn, today, 0)
        cell(page, yn, today).click()
        wait_value(page, yn, today, 2)
        cell(page, yn, d1).click()
        wait_value(page, yn, d1, 2)

        step('long press -> checkmark popup with notes')
        cell(page, yn, d2).click(button='right')
        page.wait_for_selector('dialog.dlg[open] .val-row')
        page.fill('dialog.dlg[open] textarea.notes', '备注测试')
        page.click('dialog.dlg[open] .val-btn:has-text("未完成")')
        page.wait_for_selector('dialog.dlg[open]', state='detached')
        assert cell_value(page, yn, d2) == 0
        assert cell(page, yn, d2).locator('.notes-mark').count() == 1

        step('numeric: enter 5.2 today, 3 yesterday')
        cell(page, num, today).click()
        page.wait_for_selector('dialog.dlg[open] .num-input')
        page.fill('dialog.dlg[open] .num-input', '5.2')
        page.click('dialog.dlg[open] button:has-text("保存")')
        page.wait_for_selector('dialog.dlg[open]', state='detached')
        assert cell_value(page, num, today) == 5200
        cell(page, num, d1).click()
        page.fill('dialog.dlg[open] .num-input', '3')
        page.fill('dialog.dlg[open] textarea.notes', '下雨')
        page.press('dialog.dlg[open] .num-input', 'Enter')
        page.wait_for_selector('dialog.dlg[open]', state='detached')
        assert cell_value(page, num, d1) == 3000
        assert '5.2' in cell(page, num, today).inner_text()
        wait_synced(page)
        shot(page, 'desktop-2-list-after-toggles.png')

        step('edit yes/no habit: rename + 2 times per 5 days')
        page.click(f'.habit-row[data-uuid="{yn}"] .name-col')
        page.wait_for_selector('.detail [data-card=score]')
        page.click('a[aria-label="编辑"]')
        page.wait_for_selector('.edit-form')
        page.fill('input[name=name]', YN + '（改）')
        page.check('input[name=freq][value=xy]')
        nums = page.locator('.radio-line:has(input[value=xy]) input[type=number]')
        nums.nth(0).fill('5')   # Y days
        nums.nth(1).fill('2')   # X times
        page.click('.edit-form button[type=submit]')
        page.wait_for_function(f'() => location.hash === "#/habit/{yn}"')
        page.wait_for_selector('.detail [data-card=history] .hday')
        assert page.inner_text('#title') == YN + '（改）'
        assert '每 5 天 2 次' in page.inner_text('.subtitle')

        step('habit screen: charts render, calendar toggle')
        for c in ('score', 'bar'):
            assert page.locator(f'[data-card={c}] svg.plot').count() == 1, c
        assert page.locator('[data-card=score] svg.plot circle').count() >= 1
        assert page.locator('[data-card=bar] svg.plot path.bar').count() >= 1
        assert page.locator('.overview .ring-label').text_content().endswith('%')
        assert page.locator('.streaks .srow').count() >= 1
        assert page.locator('[data-card=frequency] svg circle').count() >= 1
        assert page.locator('[data-card=history] .hday').count() > 100
        g = page.locator(f'[data-card=history] .hday[data-date="{d3}"]')
        g.scroll_into_view_if_needed()
        g.click()
        page.wait_for_function(f'() => document.querySelector(\'[data-card=history] .hday[data-date="{d3}"]\').dataset.kind === "ON"')
        page.select_option('[data-card=score] select.spinner', '0')
        page.wait_for_selector('[data-card=score] svg.plot')
        sc = page.locator('[data-card=score] .chart-scroll')
        sc.scroll_into_view_if_needed()
        box = sc.bounding_box()
        page.mouse.move(box['x'] + box['width'] - 10, box['y'] + 80)
        page.wait_for_selector('[data-card=score] .tooltip:not([hidden])')
        wait_synced(page)
        shot(page, 'desktop-3-detail-yesno.png')

        step('weekly summary page')
        page.goto(f'{SITE}/#/')
        page.click('button[aria-label="每周总览"]')
        page.wait_for_selector('.summary .sum-row')
        srow = lambda name: page.locator('.sum-row', has=page.locator('.sum-title', has_text=name))
        assert srow(YN).count() == 1 and srow(NUM).count() == 1, 'both test habits listed in the summary'
        assert '公里' in srow(NUM).inner_text() and '/ 目标' in srow(YN).inner_text()
        assert srow(YN).locator('.week-dots circle').count() >= 7 and srow(NUM).locator('.trend rect').count() >= 8
        page.click('button:has-text("前一周")')
        page.wait_for_selector('.sum-range strong:has-text("上周")')
        page.click('button:has-text("后一周")')
        page.wait_for_selector('.sum-range strong:has-text("本周")')
        shot(page, 'desktop-7-summary.png')
        srow(YN).click()
        page.wait_for_function(f'() => location.hash === "#/habit/{yn}"')

        step('numeric habit screen + archive')
        page.goto(f'{SITE}/#/habit/{num}')
        page.wait_for_selector('.detail .target .trow')
        assert page.locator('.target .trow').count() == 5
        shot(page, 'desktop-4-detail-numeric.png')
        page.click('button[aria-label="更多"]')
        page.click('dialog[open] .menu-item:has-text("存档")')
        page.wait_for_selector('.subtitle .meta.tag')
        page.click('#back')
        page.wait_for_function('() => location.hash === "#/"')
        assert row(page, NUM).count() == 0, 'archived habit should be hidden'
        page.click('button[aria-label="排序和筛选"]')
        page.locator('dialog[open] label.pref:has-text("隐藏已存档") input').uncheck()
        page.click('dialog[open] button:has-text("关闭")')
        row(page, NUM).wait_for()
        assert 'archived' in row(page, NUM).get_attribute('class')
        wait_synced(page)

        step('verify records on the server')
        srv = server()
        h1 = srv[('habit', yn)]
        assert not h1['deleted'] and h1['data']['name'] == YN + '（改）', h1
        assert (h1['data']['freqNum'], h1['data']['freqDen']) == (2, 5), h1['data']
        assert h1['data']['color'] == 3 and h1['data']['category'] == CAT and h1['data']['type'] == 0
        assert h1['data']['reminder'] == {'hour': 7, 'minute': 30, 'days': (1 << 2) | (1 << 4) | (1 << 6)}, h1['data']['reminder']
        assert h1['data']['description'] == '每周三次'
        h2 = srv[('habit', num)]
        assert h2['data']['type'] == 1 and h2['data']['unit'] == '公里' and h2['data']['targetValue'] == 5.0
        assert h2['data']['targetType'] == 0 and h2['data']['freqDen'] == 1 and h2['data']['archived'] is True
        ent = lambda u, d: srv[('entry', f'{u}/{d}')]
        assert ent(yn, today)['data'] == {'value': 2, 'notes': ''}
        assert ent(yn, d1)['data']['value'] == 2
        assert ent(yn, d2)['data'] == {'value': 0, 'notes': '备注测试'}
        assert ent(yn, d3)['data']['value'] == 2
        assert ent(num, today)['data'] == {'value': 5200, 'notes': ''}
        assert ent(num, d1)['data'] == {'value': 3000, 'notes': '下雨'}
        assert all(abs(ent(yn, d)['updatedAt'] / 1000 - time.time()) < 600 for d in (today, d1, d2, d3))
        print('  server records OK:', len([k for k in srv if yn in k[1] or num in k[1]]), 'records')

        step('YES -> NO, and clear a number (UNKNOWN without notes -> tombstone)')
        page.goto(f'{SITE}/#/')
        row(page, YN).wait_for()
        cell(page, yn, d1).click()  # YES -> NO; with "2 times per 5 days" Loop shows it as YES_AUTO (1)
        wait_value(page, yn, d1, 1)
        cell(page, num, d1).click()
        page.fill('dialog.dlg[open] textarea.notes', '')
        page.click('dialog.dlg[open] button:has-text("清除")')
        page.wait_for_selector('dialog.dlg[open]', state='detached')
        assert cell_value(page, num, d1) == -1
        wait_synced(page)
        srv = server()
        assert srv[('entry', f'{yn}/{d1}')]['data']['value'] == 0
        assert srv[('entry', f'{num}/{d1}')]['deleted'] is True, srv[('entry', f'{num}/{d1}')]

        step('devices: create + revoke')
        page.goto(f'{SITE}/#/devices')
        page.wait_for_selector('.devices')
        page.fill('.inline-form input', f'E2E 手机 {TAG}')
        page.click('.inline-form button')
        page.wait_for_selector('.pair a.btn')
        href = page.get_attribute('.pair a.btn', 'href')
        assert href.startswith('loophabits://pair?api=') and '&token=' in href, href
        assert page.locator('.pair svg.qr path').count() == 1
        dev = page.locator('.device', has_text=f'E2E 手机 {TAG}')
        dev.wait_for()
        dev_id = dev.get_attribute('data-id')
        shot(page, 'desktop-5-devices.png')
        # the new device token works for /device/sync
        tok = href.split('&token=')[1]
        req = urllib.request.Request(f'{API}/device/sync', data=json.dumps({'since': 0, 'changes': []}).encode(), method='POST',
                                     headers={'authorization': f'Bearer {tok}', 'content-type': 'application/json'})
        assert urllib.request.urlopen(req).status == 200

        mctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True,
                                   locale='zh-CN', timezone_id='Asia/Shanghai', storage_state=ctx.storage_state())
        m = mctx.new_page()
        m.on('pageerror', lambda e: errors.append(str(e)))
        step('mobile screenshots')
        m.goto(f'{SITE}/#/')
        m.wait_for_selector('#app-view:not([hidden])')
        wait_synced(m)
        shot(m, 'mobile-1-list.png')
        m.goto(f'{SITE}/#/summary')
        m.wait_for_selector('.summary .sum-row')
        shot(m, 'mobile-7-summary.png')
        m.goto(f'{SITE}/#/habit/{yn}')
        m.wait_for_selector('[data-card=history] .hday')
        time.sleep(0.5)
        shot(m, 'mobile-2-detail.png')
        m.goto(f'{SITE}/#/habit/{num}')
        m.wait_for_selector('.target .trow')
        time.sleep(0.5)
        shot(m, 'mobile-3-detail-numeric.png')
        m.goto(f'{SITE}/#/edit/{yn}')
        m.wait_for_selector('.edit-form')
        shot(m, 'mobile-4-edit.png')
        m.goto(f'{SITE}/#/')
        row(m, NUM).wait_for()
        cell(m, num, today).tap()
        m.wait_for_selector('dialog.dlg[open] .num-input')
        shot(m, 'mobile-5-number-dialog.png', full=False)
        m.click('dialog.dlg[open] button:has-text("取消")')
        m.goto(f'{SITE}/#/devices')
        m.wait_for_selector('.devices')
        m.fill('.inline-form input', f'E2E 手机2 {TAG}')
        m.click('.inline-form button')
        m.wait_for_selector('.pair a.btn')
        m2 = m.locator('.device', has_text=f'E2E 手机2 {TAG}')
        m2.wait_for()
        dev2 = m2.get_attribute('data-id')
        shot(m, 'mobile-6-devices.png')
        mctx.close()

        page.goto(f'{SITE}/#/devices')
        for d in (dev_id, dev2):
            page.locator(f'.device[data-id="{d}"] button').click()
            page.click('dialog.dlg[open] button.danger')
            page.wait_for_selector(f'.device[data-id="{d}"]', state='detached')
        req = urllib.request.Request(f'{API}/device/sync', data=json.dumps({'since': 0, 'changes': []}).encode(), method='POST',
                                     headers={'authorization': f'Bearer {tok}', 'content-type': 'application/json'})
        try:
            urllib.request.urlopen(req)
            raise AssertionError('revoked token still works')
        except urllib.error.HTTPError as e:
            assert e.code == 401
        print('  device create/revoke OK')

        step('delete the test habits (UI) and tombstone their entries')
        for u in (yn, num):
            page.goto(f'{SITE}/#/habit/{u}')
            page.wait_for_selector('.detail')
            page.click('button[aria-label="更多"]')
            page.click('dialog[open] .menu-item:has-text("删除")')
            page.click('dialog.dlg[open] button.danger')
            page.wait_for_function('() => location.hash === "#/"')
        wait_synced(page)
        srv = server()
        assert srv[('habit', yn)]['deleted'] and srv[('habit', num)]['deleted']
        assert srv[('entry', f'{yn}/{d1}')]['data']['value'] == 0
        now = int(time.time() * 1000)
        tomb = [{'kind': 'entry', 'key': k[1], 'updatedAt': now, 'deleted': True}
                for k, v in srv.items() if k[0] == 'entry' and (k[1].startswith(yn) or k[1].startswith(num)) and not v['deleted']]
        if tomb:
            server(tomb)
        shot(page, 'desktop-6-list-after-cleanup.png')
        assert not errors, errors
        browser.close()
        print('ALL OK')


if __name__ == '__main__':
    main()
