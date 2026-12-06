"""Browser test with fake Firebase.
usage: python3 -I test.py <orig.html> <splitDir> <outDir>
Runs the same UI scenario on the original single file and on the split version,
compares visible text after every step, then runs extra checks on the split version only.
"""
import json, os, sys, re
from playwright.sync_api import sync_playwright

ORIG, SPLIT, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
FAKE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fake')
os.makedirs(OUT, exist_ok=True)

def P(col, id):
    return f'users/testuid/{col}/{id}'

SEED = {
    P('workplaces', 'wp_a'): {'id': 'wp_a', 'name': 'A짐', 'type': '헬스장', 'status': '근무 중', 'colorIndex': 1, 'payType': 'hourly', 'hourlyRate': 20000, 'payDay': 25, 'schemaVersion': 1},
    P('workplaces', 'wp_b'): {'id': 'wp_b', 'name': 'B박스', 'type': '크로스핏·역도 박스', 'status': '근무 중', 'colorIndex': 2, 'payType': 'perSession', 'sessionRate': 50000, 'payDay': 10, 'schemaVersion': 1},
    P('workShifts', 'sh_1'): {'id': 'sh_1', 'workplaceId': 'wp_a', 'dayOfWeek': (__import__('datetime').date.today().weekday() + 1) % 7, 'startTime': '09:00', 'endTime': '13:00', 'taskType': 'PT 수업'},
    P('workShifts', 'sh_2'): {'id': 'sh_2', 'workplaceId': 'wp_b', 'dayOfWeek': 1, 'startTime': '18:00', 'endTime': '21:00', 'taskType': '그룹 수업'},
}
logs = [('lg1', 'wp_a', '2026-12-01', 4, 2), ('lg2', 'wp_a', '2026-11-15', 5, 3), ('lg3', 'wp_b', '2026-10-05', 3, 4),
        ('lg4', 'wp_a', '2026-08-10', 6, 1), ('lg5', 'wp_b', '2026-05-03', 2, 2), ('lg6', 'wp_b', '2026-09-30', 3, 1)]
for i, w, d, h, s in logs:
    SEED[P('workLogs', i)] = {'id': i, 'workplaceId': w, 'date': d, 'startTime': '09:00', 'endTime': f'{9+h:02d}:00', 'hours': h, 'tasks': ['PT 수업'], 'completedSessions': s, 'ptRevenue': 0, 'memo': f'메모{i}', 'sourceShiftId': ''}

def setup_routes(ctx, site):
    def handle(route):
        url = route.request.url
        if 'gstatic.com/firebasejs' in url:
            name = url.rsplit('/', 1)[1]
            return route.fulfill(path=os.path.join(FAKE, name), content_type='application/javascript')
        if url.startswith('http://test.local/'):
            rel = url[len('http://test.local/'):].split('?')[0] or 'index.html'
            fp = ORIG if site == 'orig' and rel == 'index.html' else os.path.join(SPLIT, rel)
            if site == 'orig' and rel != 'index.html':
                return route.fulfill(status=404, body='')
            ct = 'text/html' if fp.endswith('.html') else 'text/css' if fp.endswith('.css') else 'application/javascript'
            if not os.path.exists(fp):
                return route.fulfill(status=404, body='')
            return route.fulfill(path=fp, content_type=ct + '; charset=utf-8')
        return route.abort()
    ctx.route('**/*', handle)

def new_page(browser, site, mobile=False, seed=True):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844} if mobile else {'width': 1400, 'height': 900},
                              is_mobile=mobile, has_touch=mobile)
    if seed:
        ctx.add_init_script(f"if(!sessionStorage.__seeded){{localStorage.setItem('__fakefs', {json.dumps(json.dumps(SEED))});sessionStorage.__seeded='1';}}")
    setup_routes(ctx, site)
    page = ctx.new_page()
    page.errors = []
    page.on('pageerror', lambda e: page.errors.append('pageerror: ' + str(e)))
    page.on('console', lambda m: m.type == 'error' and page.errors.append('console: ' + m.text))
    if site == 'split':
        ctx.add_init_script("document.addEventListener('DOMContentLoaded',()=>{const st=document.createElement('style');st.textContent='.range-bar,#backupBtn,#backupMetaText,.side-nav-btn[data-menu=todo]{display:none!important}';document.head.appendChild(st);});")
    page.goto('http://test.local/index.html')
    page.wait_for_selector('#appShell:not(.hidden)', timeout=10000)
    page.wait_for_timeout(300)
    return ctx, page

def text(page, sel='#appShell'):
    t = page.inner_text(sel)
    t = re.sub(r'\d{1,2}:\d{2}(:\d{2})?', 'T', t)  # timer
    return t

def click(page, sel, wait=150):
    page.click(sel)
    page.wait_for_timeout(wait)

def modal_btn(page, label):
    page.locator('#formModalActions button', has_text=label).first.click()
    page.wait_for_timeout(200)

def confirm_btn(page, label):
    page.locator('#modalActions button', has_text=label).first.click()
    page.wait_for_timeout(250)

def scenario(page):
    """Yields (stepName, snapshotText)."""
    yield 'dashboard', text(page)
    # ---- workout ----
    click(page, '.side-nav-btn[data-menu="workout"]')
    yield 'workout', text(page)
    days = page.locator('#calGrid [data-date]')
    if days.count() > 3:
        days.nth(3).click(); page.wait_for_timeout(150)
        yield 'workout-day', text(page)
    click(page, '#nextMonthBtn'); yield 'workout-nextmonth', text(page)
    click(page, '#prevMonthBtn'); click(page, '#jumpTodayBtn'); yield 'workout-today', text(page)
    for tab in ['routine', 'stats', 'notes', 'settings', 'workout']:
        click(page, f'#workoutTabs [data-wtab="{tab}"]')
        yield f'wtab-{tab}', text(page)
    click(page, '#workoutTabs [data-wtab="routine"]')
    subs = page.locator('#routineSubtabs button')
    for i in range(subs.count()):
        subs.nth(i).click(); page.wait_for_timeout(120)
        yield f'routine-sub{i}', text(page)
    click(page, '#workoutTabs [data-wtab="notes"]')
    page.fill('#noteTextInput', '테스트 노트입니다')
    click(page, '#addNoteBtn', 300)
    yield 'note-added', text(page, '#notesList')
    click(page, '#timerToggleBtn')
    click(page, '[data-preset="60"]')
    yield 'timer-open', text(page, '#timerDrawer')
    click(page, '#timerCloseBtn')
    # ---- workplaces ----
    click(page, '.side-nav-btn[data-menu="workplaces"]', 300)
    yield 'wp-list', text(page)
    for tab in ['timetable', 'logs', 'summary', 'list']:
        click(page, f'#wpTabs [data-wp-tab="{tab}"]', 250)
        yield f'wp-tab-{tab}', text(page)
    # month nav in logs back to September (outside recent window), then May
    click(page, '#wpTabs [data-wp-tab="logs"]', 250)
    for i in range(3):
        page.locator('#wpPanel-logs [data-wp-action="month-prev"]').click(); page.wait_for_timeout(250)
    yield 'wp-logs-2026-09', text(page)
    for i in range(4):
        page.locator('#wpPanel-logs [data-wp-action="month-prev"]').click(); page.wait_for_timeout(250)
    yield 'wp-logs-2026-05', text(page)
    page.locator('#wpPanel-logs [data-wp-action="month-today"]').click(); page.wait_for_timeout(250)
    yield 'wp-logs-today', text(page)
    # summary for August
    click(page, '#wpTabs [data-wp-tab="summary"]', 250)
    for i in range(4):
        page.locator('#wpPanel-summary [data-wp-action="month-prev"]').click(); page.wait_for_timeout(250)
    yield 'wp-summary-2026-08', text(page)
    # detail of A짐, go back to August
    click(page, '#wpTabs [data-wp-tab="list"]', 250)
    page.locator('[data-wp-action="open-detail"]', has_text='A짐').click(); page.wait_for_timeout(300)
    yield 'wp-detail-A', text(page)
    for i in range(4):
        page.locator('#wpPanel-list [data-wp-action="month-prev"]').click(); page.wait_for_timeout(250)
    yield 'wp-detail-A-08', text(page)
    page.locator('#wpPanel-list [data-wp-action="back-list"]').first.click(); page.wait_for_timeout(250)
    # new workplace
    page.locator('#view-workplaces [data-wp-action="new-workplace"]:visible').first.click(); page.wait_for_timeout(250)
    page.fill('#wpfName', 'C스튜디오')
    modal_btn(page, '근무지 등록')
    page.wait_for_timeout(300)
    yield 'wp-created', text(page)
    # new shift
    click(page, '#wpTabs [data-wp-tab="timetable"]', 250)
    page.locator('#view-workplaces [data-wp-action="new-shift"]:visible').first.click(); page.wait_for_timeout(250)
    yield 'shift-form', text(page, '#formModalBody')
    page.locator('#sfDays label, #sfDays button').nth(2).click(); page.wait_for_timeout(100)
    modal_btn(page, '시간표 추가'); page.wait_for_timeout(300)
    yield 'shift-created', text(page)
    # new log
    click(page, '#wpTabs [data-wp-tab="logs"]', 250)
    page.locator('#view-workplaces [data-wp-action="new-log"]:visible').first.click(); page.wait_for_timeout(250)
    yield 'log-form', text(page, '#formModalBody')
    page.select_option('#lfWorkplace', index=0)
    page.fill('#lfDate', '2026-12-02'); page.fill('#lfStart', '10:00'); page.fill('#lfEnd', '12:30')
    page.dispatch_event('#lfEnd', 'change'); page.wait_for_timeout(100)
    btns = page.locator('#formModalActions button')
    btns.nth(btns.count() - 1).click(); page.wait_for_timeout(350)
    yield 'log-created', text(page)
    # quick log for today (Thursday -> A짐 shift)
    page.locator('#wpPanel-logs [data-wp-action="quick-log"]').first.click(); page.wait_for_timeout(250)
    yield 'quick-confirm', page.inner_text('#modalDesc')
    acts = page.locator('#modalActions button'); acts.nth(acts.count() - 1).click(); page.wait_for_timeout(350)
    yield 'quick-done', text(page)
    # delete workplace B (has old log in May + Sept, outside the recent window)
    click(page, '#wpTabs [data-wp-tab="list"]', 250)
    page.locator('[data-wp-action="open-detail"]', has_text='B박스').click(); page.wait_for_timeout(300)
    page.locator('#wpPanel-list [data-wp-action="edit-workplace"]').first.click(); page.wait_for_timeout(250)
    modal_btn(page, '삭제'); page.wait_for_timeout(300)
    if page.locator('#formModalActions button', has_text='기록까지 모두 삭제').count():
        # 8단계: 근무지 삭제 시 기록 처리를 묻는 창으로 바뀜 (의도된 변경) → 같은 결과가 나오는 "기록까지 모두 삭제" 선택
        yield 'delete-confirm', 'SKIP'
        page.locator('#formModalActions button', has_text='기록까지 모두 삭제').click(); page.wait_for_timeout(400)
    else:
        yield 'delete-confirm', 'SKIP'
        confirm_btn(page, '모두 삭제'); page.wait_for_timeout(300)
    yield 'deleted', text(page)

def norm_ids(t):
    return re.sub(r'_\d{13}_[a-z0-9]{1,6}', '_ID', t)

results = {'diffs': [], 'errors': {}, 'checks': []}
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    snaps = {}
    for site in ['orig', 'split']:
        ctx, page = new_page(browser, site)
        snaps[site] = list(scenario(page))
        page.screenshot(path=f'{OUT}/{site}-final.png', full_page=False)
        results['errors'][site] = page.errors
        snaps[site + '_store'] = page.evaluate('window.__fakeStore()')
        snaps[site + '_reads'] = page.evaluate('window.__fakeReads')
        ctx.close()
    for (n1, t1), (n2, t2) in zip(snaps['orig'], snaps['split']):
        if n1 == 'dashboard':  # 7단계부터 대시보드는 원본의 '준비 중' 화면과 다름 (의도된 변경)
            continue
        if norm_ids(t1) != norm_ids(t2):
            results['diffs'].append({'step': n1, 'orig': t1[:3000], 'split': t2[:3000]})
    if len(snaps['orig']) != len(snaps['split']):
        results['diffs'].append({'step': 'count', 'orig': len(snaps['orig']), 'split': len(snaps['split'])})

    # final data comparison (ignore ids/timestamps)
    def shape(store):
        out = []
        for k, v in store.items():
            col = k.split('/')[2]
            v = {kk: vv for kk, vv in v.items() if kk not in ('id', 'createdAt', 'updatedAt', 'sourceShiftId', 'workplaceId', 'fromSchedule')} if isinstance(v, dict) else v
            if col == 'workoutData':
                v = {kk: vv for kk, vv in v.items() if kk in ('settings', 'templates', 'logs')}
                v['notes'] = [n.get('text') for n in store[k].get('notes', [])]
            out.append((col, json.dumps(v, sort_keys=True, ensure_ascii=False)))
        return sorted(out)
    results['checks'].append(('final data identical (orig vs split)', shape(snaps['orig_store']) == shape(snaps['split_store'])))
    remaining_logs = sorted(k.split('/')[-1] for k in snaps['split_store'] if '/workLogs/' in k)
    results['checks'].append(('B박스 old logs (May, Sept) deleted too: remaining ' + ','.join(remaining_logs), not any(x in remaining_logs for x in ['lg3', 'lg5', 'lg6'])))

    # ---- split-only: initial reads only recent work logs ----
    ctx, page = new_page(browser, 'split')
    page.wait_for_timeout(500)
    r = page.evaluate("window.__fakeReads"); pass
    results['checks'].append((f"initial workLogs reads = {r['byCol'].get('workLogs')} (recent 3 months only: expect 3 of 6)", r['byCol'].get('workLogs') == 3))
    results['checks'].append(('firebase config unchanged', page.evaluate('window.__fakeConfig.projectId') == 'jjuny-3acdf'))
    # reload keeps data
    click(page, '.side-nav-btn[data-menu="workplaces"]', 300)
    page.reload(); page.wait_for_selector('#appShell:not(.hidden)'); page.wait_for_timeout(400)
    click(page, '.side-nav-btn[data-menu="workplaces"]', 300)
    results['checks'].append(('reload keeps workplaces', 'A짐' in text(page)))
    # logout hides data
    click(page, '#logoutBtn'); confirm_btn(page, '로그아웃'); page.wait_for_timeout(300)
    results['checks'].append(('logout shows login screen', page.is_visible('#authScreen') and not page.is_visible('#appShell')))
    page.fill('#authEmailInput', 'trainer@test.com'); page.fill('#authPasswordInput', '123456')
    click(page, '#emailSubmitBtn', 600)
    click(page, '.side-nav-btn[data-menu="workplaces"]', 300)
    click(page, '#wpTabs [data-wp-tab="logs"]', 300)
    results['checks'].append(('login again shows logs', 'A짐' in text(page)))
    results['errors']['split-extra'] = page.errors
    ctx.close()

    # ---- mobile screenshots ----
    for site in ['orig', 'split']:
        ctx, page = new_page(browser, site, mobile=True)
        page.click('#mobileMenuBtn'); page.wait_for_timeout(300)
        page.screenshot(path=f'{OUT}/{site}-m-menu.png')
        page.click('.side-nav-btn[data-menu="workplaces"]'); page.wait_for_timeout(400)
        page.screenshot(path=f'{OUT}/{site}-m-wp.png')
        page.click('#mobileMenuBtn'); page.wait_for_timeout(300)
        page.click('.side-nav-btn[data-menu="workout"]'); page.wait_for_timeout(400)
        page.screenshot(path=f'{OUT}/{site}-m-workout.png')
        results['errors'][site + '-mobile'] = page.errors
        ctx.close()
    # desktop screenshots of split
    ctx, page = new_page(browser, 'split')
    click(page, '.side-nav-btn[data-menu="workout"]', 300); page.screenshot(path=f'{OUT}/split-workout.png')
    click(page, '.side-nav-btn[data-menu="workplaces"]', 300); page.screenshot(path=f'{OUT}/split-wp.png')
    click(page, '#wpTabs [data-wp-tab="logs"]', 300)
    for i in range(7):
        page.locator('#wpPanel-logs [data-wp-action="month-prev"]').click(); page.wait_for_timeout(200)
    page.screenshot(path=f'{OUT}/split-wp-logs-may.png')
    results['errors']['split-shots'] = page.errors
    ctx.close()
    browser.close()

json.dump(results, open(f'{OUT}/results.json', 'w'), ensure_ascii=False, indent=1)
print('steps compared:', len(snaps['orig']), '| diffs:', len(results['diffs']))
for d in results['diffs']:
    print('DIFF at', d['step'])
for k, v in results['errors'].items():
    print('errors', k, v)
for name, ok in results['checks']:
    print('OK ' if ok else 'FAIL', name)
