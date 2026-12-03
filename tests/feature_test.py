"""New-feature test: load-earlier button + full backup/restore. usage: python3 -I feature_test.py <siteDir> <outDir>"""
import json, os, sys, re
from playwright.sync_api import sync_playwright

SITE, OUT = sys.argv[1], sys.argv[2]
FAKE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fake')  # tests/fake
os.makedirs(OUT, exist_ok=True)
P = lambda c, i: f'users/testuid/{c}/{i}'
SEED = {
    P('workplaces', 'wp_a'): {'id': 'wp_a', 'name': 'A짐', 'colorIndex': 1, 'payType': 'hourly', 'hourlyRate': 20000},
    P('workShifts', 'sh_1'): {'id': 'sh_1', 'workplaceId': 'wp_a', 'dayOfWeek': 4, 'startTime': '09:00', 'endTime': '13:00', 'taskType': 'PT 수업'},
    P('profile', 'main'): {'id': 'main', 'customTaskTypes': ['내업무']},
}
for i, d in enumerate(['2026-12-01', '2026-11-15', '2026-10-05', '2026-09-20', '2026-08-10', '2026-07-01', '2026-05-03', '2026-03-03']):
    SEED[P('workLogs', f'lg{i}')] = {'id': f'lg{i}', 'workplaceId': 'wp_a', 'date': d, 'startTime': '09:00', 'endTime': '11:00', 'hours': 2, 'tasks': [], 'completedSessions': 1, 'memo': f'm{i}'}

checks, errors = [], []
def check(name, ok): checks.append((name, bool(ok)))

def open_page(browser, seed, mobile=False, extra_meta=None):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844} if mobile else {'width': 1400, 'height': 900}, is_mobile=mobile, has_touch=mobile, accept_downloads=True)
    data = dict(seed)
    if extra_meta: data.update(extra_meta)
    ctx.add_init_script(f"if(!sessionStorage.__seeded){{localStorage.setItem('__fakefs', {json.dumps(json.dumps(data))});sessionStorage.__seeded='1';}}")
    def handle(route):
        url = route.request.url
        if 'gstatic.com/firebasejs' in url:
            return route.fulfill(path=os.path.join(FAKE, url.rsplit('/', 1)[1]), content_type='application/javascript')
        if url.startswith('http://test.local/'):
            rel = url[len('http://test.local/'):].split('?')[0] or 'index.html'
            fp = os.path.join(SITE, rel)
            if not os.path.exists(fp): return route.fulfill(status=404, body='')
            ct = 'text/html' if fp.endswith('.html') else 'text/css' if fp.endswith('.css') else 'application/javascript'
            return route.fulfill(path=fp, content_type=ct + '; charset=utf-8')
        return route.abort()
    ctx.route('**/*', handle)
    page = ctx.new_page()
    page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
    page.on('console', lambda m: m.type == 'error' and 'ERR_FAILED' not in m.text and 'svg' not in m.text and errors.append('console: ' + m.text))
    page.goto('http://test.local/index.html')
    page.wait_for_selector('#appShell:not(.hidden)')
    page.wait_for_timeout(500)
    return ctx, page

def store(page): return page.evaluate('window.__fakeStore()')
def reads(page): return page.evaluate('window.__fakeReads.byCol.workLogs || 0')
def toast(page): return page.inner_text('#toast')

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])

    # ---------- 1. 이전 데이터 불러오기 ----------
    ctx, page = open_page(browser, SEED)
    page.wait_for_timeout(1200)
    check('backup never-done warning toast at login', '백업' in toast(page) and page.locator('#backupBtn.stale').count() == 1)
    check('sidebar shows never backed up', '아직 백업한 적' in page.inner_text('#backupMetaText'))
    page.click('.side-nav-btn[data-menu="workplaces"]'); page.wait_for_timeout(200)
    page.click('#wpTabs [data-wp-tab="logs"]'); page.wait_for_timeout(200)
    bar = page.inner_text('.range-bar')
    check(f'range bar shows from 2026년 10월: "{bar[:40]}"', '2026년 10월' in bar)
    check('initial reads 3 logs', reads(page) == 3)
    page.click('[data-wp-action="load-earlier-logs"]'); page.wait_for_timeout(300)
    check('after 1 click: from 2026년 7월, reads 6', '2026년 7월' in page.inner_text('.range-bar') and reads(page) == 6)
    page.screenshot(path=f'{OUT}/range-bar.png')
    # month nav to July (already loaded -> no new reads), then May (auto load)
    for _ in range(5):
        page.locator('#wpPanel-logs [data-wp-action="month-prev"]').click(); page.wait_for_timeout(150)
    check('July visible w/o extra reads', 'm5' in page.inner_text('#wpPanel-logs') and reads(page) == 6)
    for _ in range(2):
        page.locator('#wpPanel-logs [data-wp-action="month-prev"]').click(); page.wait_for_timeout(200)

    check('May auto-loaded (June empty +1, May +1 read)', 'm6' in page.inner_text('#wpPanel-logs') and reads(page) == 8)
    check('range label unchanged by auto month load', '2026년 7월' in page.inner_text('.range-bar'))
    page.click('[data-wp-action="load-earlier-logs"]'); page.wait_for_timeout(300)
    check('2nd click: from 2026년 4월; May not double counted in list', '2026년 4월' in page.inner_text('.range-bar') and page.inner_text('#wpPanel-logs').count('m6') == 1)

    # ---------- 2. 백업 내려받기 ----------
    page.click('#backupBtn'); page.wait_for_timeout(200)
    check('backup modal opened', page.is_visible('#formModalBackdrop') and '전체 데이터 백업' in page.inner_text('#formModalTitle'))
    page.screenshot(path=f'{OUT}/backup-modal.png')
    with page.expect_download() as dl:
        page.click('#bkDownloadBtn')
    d = dl.value
    path = f'{OUT}/' + d.suggested_filename
    d.save_as(path)
    check(f'filename has date: {d.suggested_filename}', re.search(r'\d{4}-\d{2}-\d{2}\.json$', d.suggested_filename))
    bk = json.load(open(path, encoding='utf8'))
    cols = bk['collections']
    check('backup has all 8 logs (not just loaded)', len(cols['workLogs']) == 8)
    check('backup has workoutData, workplaces, workShifts, profile, empty members', len(cols['workoutData']) == 1 and len(cols['workplaces']) == 1 and len(cols['workShifts']) == 1 and cols['profile'][0]['customTaskTypes'] == ['내업무'] and cols['members'] == [])
    check('appMeta excluded from backup', 'appMeta' not in cols)
    page.wait_for_timeout(300)
    check('last backup saved & shown as 오늘', '오늘' in page.inner_text('#backupMetaText') and P('appMeta', 'backup') in store(page) and page.locator('#backupBtn.stale').count() == 0)
    # copy text
    page.click('#bkCopyBtn'); page.wait_for_timeout(400)
    check('copy text toast', '복사' in toast(page))

    # ---------- 3. 복원: 합치기 ----------
    # change data: delete wp_a's log lg0 & add a new workplace, then merge-restore -> lg0 back, new wp kept
    page.evaluate("""() => { const s = window.__fakeStore(); }""")
    page.click('#formModalActions button:has-text("닫기")'); page.wait_for_timeout(150)
    page.click('.side-nav-btn[data-menu="workplaces"]'); page.wait_for_timeout(150)
    page.click('#wpTabs [data-wp-tab="list"]'); page.wait_for_timeout(150)
    page.locator('#view-workplaces [data-wp-action="new-workplace"]:visible').first.click(); page.wait_for_timeout(200)
    page.fill('#wpfName', '새근무지'); page.locator('#formModalActions button', has_text='근무지 등록').click(); page.wait_for_timeout(300)
    check('new workplace created', any(v.get('name') == '새근무지' for k, v in store(page).items() if '/workplaces/' in k))
    page.click('#backupBtn'); page.wait_for_timeout(200)
    page.set_input_files('#bkFileInput', path); page.wait_for_timeout(600)
    pv = page.inner_text('#bkPreview')
    check('preview shows counts table', '근무지' in pv and '근무 기록' in pv and '8개' in pv)
    page.screenshot(path=f'{OUT}/restore-preview.png')
    page.click('#bkRestoreBtn'); page.wait_for_timeout(200)
    check('merge confirm modal', '합치기' in page.inner_text('#modalTitle'))
    page.locator('#modalActions button', has_text='복원').click(); page.wait_for_timeout(500)
    st = store(page)
    names = sorted(v['name'] for k, v in st.items() if '/workplaces/' in k)
    check(f'merge keeps new workplace: {names}', names == ['A짐', '새근무지'])

    # ---------- 4. 복원: 전체 덮어쓰기 (텍스트) ----------
    page.click('#backupBtn'); page.wait_for_timeout(200)
    page.fill('#bkTextArea', open(path, encoding='utf8').read())
    page.click('#bkPreviewBtn'); page.wait_for_timeout(600)
    page.check('input[name="bkMode"][value="overwrite"]')
    page.click('#bkRestoreBtn'); page.wait_for_timeout(200)
    check('overwrite confirm mentions deletion', '삭제' in page.inner_text('#modalDesc') and '덮어쓰기' in page.inner_text('#modalTitle'))
    page.locator('#modalActions button', has_text='복원').click(); page.wait_for_timeout(500)
    st = store(page)
    names = sorted(v['name'] for k, v in st.items() if '/workplaces/' in k)
    check(f'overwrite removes new workplace: {names}', names == ['A짐'])
    check('logs still 8 + appMeta kept', len([k for k in st if '/workLogs/' in k]) == 8 and P('appMeta', 'backup') in st)
    check('profile customTaskTypes intact', st[P('profile', 'main')]['customTaskTypes'] == ['내업무'])

    # ---------- 5. 잘못된 입력 ----------
    page.click('#backupBtn'); page.wait_for_timeout(200)
    page.fill('#bkTextArea', '{"templates":{}, "logs":{}}'); page.click('#bkPreviewBtn'); page.wait_for_timeout(300)
    check('workout-only backup rejected with guidance', '운동 메뉴' in page.inner_text('#bkPreview'))
    page.fill('#bkTextArea', 'not json'); page.click('#bkPreviewBtn'); page.wait_for_timeout(300)
    check('invalid json message', 'JSON 형식' in page.inner_text('#bkPreview'))
    page.click('#formModalActions button:has-text("닫기")')
    # workout menu own backup still there
    page.click('.side-nav-btn[data-menu="workout"]'); page.click('#workoutTabs [data-wtab="settings"]'); page.wait_for_timeout(200)
    check('workout-only backup buttons still exist', page.is_visible('#exportJsonBtn') and page.is_visible('#importTextBtn'))
    ctx.close()

    # ---------- 6. 7일 경과 알림 ----------
    import time
    old = int((time.time() - 9 * 86400) * 1000)
    ctx, page = open_page(browser, SEED, extra_meta={P('appMeta', 'backup'): {'id': 'backup', 'lastBackupAt': old}})
    page.wait_for_timeout(1200)
    check('9 days -> stale toast + warning', '9일' in toast(page) and page.locator('#backupMetaText.stale').count() == 1)
    ctx.close()
    recent = int((time.time() - 2 * 86400) * 1000)
    ctx, page = open_page(browser, SEED, extra_meta={P('appMeta', 'backup'): {'id': 'backup', 'lastBackupAt': recent}})
    page.wait_for_timeout(1500)
    check('2 days -> no warning', '2일 전' in page.inner_text('#backupMetaText') and page.locator('#backupBtn.stale').count() == 0 and '백업' not in toast(page))
    ctx.close()

    # ---------- 7. mobile ----------
    ctx, page = open_page(browser, SEED, mobile=True, extra_meta={P('appMeta', 'backup'): {'id': 'backup', 'lastBackupAt': recent}})
    page.click('#mobileMenuBtn'); page.wait_for_timeout(300)
    page.screenshot(path=f'{OUT}/m-sidebar.png')
    page.click('#backupBtn'); page.wait_for_timeout(300)
    check('mobile: drawer closed, modal open', page.is_visible('#formModalBackdrop'))
    page.screenshot(path=f'{OUT}/m-backup.png')
    page.click('#formModalActions button:has-text("닫기")')
    page.click('#mobileMenuBtn'); page.wait_for_timeout(300)
    page.click('.side-nav-btn[data-menu="workplaces"]'); page.wait_for_timeout(300)
    page.click('#wpTabs [data-wp-tab="logs"]'); page.wait_for_timeout(300)
    page.locator('.range-bar').scroll_into_view_if_needed()
    page.screenshot(path=f'{OUT}/m-range.png')
    ctx.close()
    # desktop collapsed sidebar
    ctx, page = open_page(browser, SEED)
    page.click('#sidebarCollapseBtn'); page.wait_for_timeout(300)
    page.screenshot(path=f'{OUT}/collapsed.png')
    ctx.close()
    browser.close()

for n, ok in checks: print('OK ' if ok else 'FAIL', n)
print('errors:', errors)
