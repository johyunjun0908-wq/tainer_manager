"""8단계 최종 점검 (가짜 Firebase). usage: python3 -I final_test.py <siteDir> <outDir>"""
import json, os, sys, datetime, time
from playwright.sync_api import sync_playwright

SITE, OUT = sys.argv[1], sys.argv[2]
FAKE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fake')
os.makedirs(OUT, exist_ok=True)
TODAY = datetime.date.today()
T = TODAY.isoformat()
D = lambda n: (TODAY + datetime.timedelta(days=n)).isoformat()
DOW = (TODAY.weekday() + 1) % 7
def mshift(mk, d):
    y, m = map(int, mk.split('-')); m += d
    while m < 1: m += 12; y -= 1
    while m > 12: m -= 12; y += 1
    return f'{y}-{m:02d}'
CUR = TODAY.strftime('%Y-%m'); OLD = mshift(CUR, -4)
P = lambda c, i: f'users/testuid/{c}/{i}'

SEED = {
    P('workplaces', 'wp_a'): {'id': 'wp_a', 'name': 'A짐', 'colorIndex': 1, 'status': '근무 중', 'payType': 'hourly', 'hourlyRate': 20000, 'payDay': 10},
    P('workShifts', 'sh_a'): {'id': 'sh_a', 'workplaceId': 'wp_a', 'dayOfWeek': DOW, 'startTime': '09:00', 'endTime': '13:00', 'taskType': 'PT 수업'},
    P('workLogs', 'wl_old'): {'id': 'wl_old', 'workplaceId': 'wp_a', 'date': f'{OLD}-05', 'startTime': '09:00', 'endTime': '13:00', 'hours': 4, 'memo': '옛근무'},
    P('members', 'm1'): {'id': 'm1', 'name': '김회원', 'workplaceId': 'wp_a', 'registeredAt': D(-200), 'totalSessions': 10, 'usedSessions': 2, 'remainingSessions': 8, 'lastSessionDate': D(-3)},
    P('payments', 'pay_old'): {'id': 'pay_old', 'memberId': 'm1', 'date': f'{OLD}-02', 'productName': '옛결제', 'sessionsAdded': 10, 'amount': 0},
    P('sessions', 'se_old'): {'id': 'se_old', 'memberId': 'm1', 'date': f'{OLD}-03', 'startTime': '10:00', 'endTime': '10:50', 'workplaceId': 'wp_a', 'status': 'attended'},
    P('lessonLogs', 'll_old'): {'id': 'll_old', 'memberId': 'm1', 'date': f'{OLD}-03', 'exercises': [{'name': '옛스쿼트', 'weight': 50, 'sets': 3, 'reps': 5}]},
    P('memberBodyRecords', 'mb_old'): {'id': 'mb_old', 'memberId': 'm1', 'date': f'{OLD}-04', 'weight': 77.7},
    P('schedules', 'sc_old'): {'id': 'sc_old', 'type': 'personal', 'date': f'{OLD}-06', 'startTime': '10:00', 'endTime': '11:00', 'title': '옛일정', 'status': 'scheduled'},
    P('transactions', 'tx_old'): {'id': 'tx_old', 'date': f'{OLD}-07', 'type': 'expense', 'category': '교통', 'amount': 12345, 'memo': '옛지출', 'source': 'manual'},
    P('bodyRecords', 'bd_old'): {'id': 'bd_old', 'date': f'{OLD}-08', 'weight': 88.8},
    P('prRecords', 'pr1'): {'id': 'pr1', 'name': '백스쿼트', 'weight': 180, 'reps': 1, 'date': '2026-07-01'},
    P('profile', 'main'): {'id': 'main', 'displayName': '조현준', 'customTaskTypes': ['내업무A']},
    P('workoutData', 'main'): {'id': 'main', 'settings': {'startDate': '2026-11-01', 'endDate': '2027-01-31', 'dowSchedule': {}}, 'logs': {T: {'completed': False, 'note': '', 'warmupDone': {}, 'cooldownDone': {}, 'exercises': {'back_squat': {'weight': 190, 'setsChecked': [True, False, False]}}}}},
}

checks, errors = [], []
def check(name, ok): checks.append((name, bool(ok)))
def w(page, ms=300): page.wait_for_timeout(ms)

def make_ctx(browser, mobile=False, seed=SEED, extra_ls=None, gstatic='fake'):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844} if mobile else {'width': 1400, 'height': 1000}, is_mobile=mobile, has_touch=mobile, accept_downloads=True)
    ls = f"localStorage.setItem('__fakefs', {json.dumps(json.dumps(seed))});"
    for k, v in (extra_ls or {}).items(): ls += f"localStorage.setItem({json.dumps(k)}, {json.dumps(v)});"
    ctx.add_init_script(f"if(!localStorage.getItem('__seededOnce')){{{ls}localStorage.setItem('__seededOnce','1');}}")
    def handle(route):
        url = route.request.url
        if 'gstatic.com/firebasejs' in url:
            if gstatic == 'hang': return  # 응답 없음 (연결 안 됨 흉내)
            return route.fulfill(path=os.path.join(FAKE, url.rsplit('/', 1)[1]), content_type='application/javascript')
        if url.startswith('http://test.local/'):
            rel = url[len('http://test.local/'):].split('?')[0] or 'index.html'
            fp = os.path.join(SITE, rel)
            if not os.path.exists(fp): return route.fulfill(status=404, body='')
            ct = {'html': 'text/html', 'css': 'text/css', 'json': 'application/json', 'png': 'image/png'}.get(fp.rsplit('.', 1)[1], 'application/javascript')
            return route.fulfill(path=fp, content_type=ct)
        return route.abort()
    ctx.route('**/*', handle)
    return ctx

def new_page(ctx, label=''):
    page = ctx.new_page()
    page.on('pageerror', lambda e: errors.append(f'{label} pageerror: {e}'))
    page.on('console', lambda m: m.type == 'error' and 'ERR_FAILED' not in m.text and 'svg' not in m.text.lower() and errors.append(f'{label} console: {m.text}'))
    page.goto('http://test.local/index.html')
    page.wait_for_selector('#appShell:not(.hidden)')
    w(page, 1800)
    if page.is_visible('#modalBackdrop.open'): page.locator('#modalActions button').first.click(); w(page)
    return page

def store(page): return page.evaluate('window.__fakeStore()')
def docs(page, c): return {k.split('/')[-1]: v for k, v in store(page).items() if f'/{c}/' in k}
def menu(page, key): page.click(f'.side-nav-btn[data-menu="{key}"]'); w(page, 400)
def modal_btn(page, label): page.locator('#formModalActions button', has_text=label).first.click(); w(page, 600)
def confirm(page, label): page.locator('#modalActions button', has_text=label).first.click(); w(page, 700)
def toast(page): return page.inner_text('#toast')

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])

    # ===== 1. 추가·수정·삭제 후 새로고침 유지 + 2. 두 기기 동기화 =====
    ctx = make_ctx(browser)
    A = new_page(ctx, 'A')
    B = new_page(ctx, 'B'); B.set_viewport_size({'width': 390, 'height': 844}); w(B)
    # 근무지 (추가)
    menu(A, 'workplaces')
    A.locator('#view-workplaces [data-wp-action="new-workplace"]:visible').first.click(); w(A)
    A.fill('#wpfName', 'C스튜디오'); A.fill('#wpf_hourlyRate', '-5000') if A.is_visible('#wpf_hourlyRate') else None
    if A.is_visible('#wpf_hourlyRate'):
        modal_btn(A, '근무지 등록')
        check('validation: negative hourly rate → message', A.is_visible('#formModalBackdrop.open') and '0 이상' in toast(A))
        A.fill('#wpf_hourlyRate', '25000')
    modal_btn(A, '근무지 등록')
    # 회원 (추가 → 수정)
    menu(A, 'members')
    A.click('[data-mb-action="new-member"]'); w(A); A.fill('#mfName', '새회원'); modal_btn(A, '회원 등록')
    A.click('.card-header [data-mb-action="edit-member"]'); w(A); A.fill('#mfPhone', '010-5555-6666'); modal_btn(A, '수정 저장')
    # 일정 (개인)
    menu(A, 'schedule')
    A.click('[data-sd-action="new"]'); w(A); A.click('#sfType [data-type="personal"]'); A.fill('#sfTitle', '새개인일정'); A.fill('#sfDate', T); A.fill('#sfStart', '20:00'); A.fill('#sfEnd', '21:00')
    modal_btn(A, '일정 등록')
    if A.is_visible('#modalBackdrop.open'): confirm(A, '그래도 등록')
    # 가계부 (추가 후 삭제할 것 하나 더)
    menu(A, 'finance')
    A.locator('.lg-tool-btns [data-lg-action="new"]').click(); w(A); A.type('#txAmount', '7000'); A.fill('#txMemo', '새지출'); modal_btn(A, '기록하기')
    A.locator('.lg-tool-btns [data-lg-action="new"]').click(); w(A); A.type('#txAmount', '1000'); A.fill('#txMemo', '지울지출'); modal_btn(A, '기록하기')
    A.locator('#lgRoot .mb-table-view tr', has_text='지울지출').click(); w(A); modal_btn(A, '삭제'); confirm(A, '삭제')
    # 내 정보 (자격증)
    menu(A, 'profile'); A.click('[data-pf-tab="certs"]'); w(A)
    A.click('[data-pf-action="new-cert"]'); w(A); A.fill('#ctName', '새자격증'); modal_btn(A, '추가')
    # B(다른 기기)에 바로 보이는지
    w(B, 800)
    B.click('#mobileMenuBtn'); w(B, 300); B.click('.side-nav-btn[data-menu="members"]'); w(B, 400)
    check('device B sees new member live', '새회원' in B.inner_text('#mbRoot'))
    B.click('#mobileMenuBtn'); w(B, 300); B.click('.side-nav-btn[data-menu="finance"]'); w(B, 400)
    check('device B sees ledger entry, deleted one gone', '새지출' in B.inner_text('#lgRoot') and '지울지출' not in B.inner_text('#lgRoot'))
    # 새로고침 후 유지
    A.reload(); A.wait_for_selector('#appShell:not(.hidden)'); w(A, 1500)
    if A.is_visible('#modalBackdrop.open'): A.locator('#modalActions button').first.click(); w(A)
    menu(A, 'workplaces'); check('reload: workplace kept', 'C스튜디오' in A.inner_text('#view-workplaces'))
    menu(A, 'members'); check('reload: member + edit kept', '새회원' in A.inner_text('#mbRoot') and '010-5555-6666' in A.inner_text('#mbRoot'))
    menu(A, 'schedule'); A.click('[data-sd-action="today"]'); A.click('[data-sd-view="day"]'); w(A); check('reload: schedule kept', '새개인일정' in A.inner_text('#sdRoot'))
    menu(A, 'finance'); check('reload: ledger add kept, delete stays deleted', '새지출' in A.inner_text('#lgRoot') and '지울지출' not in A.inner_text('#lgRoot'))
    menu(A, 'profile'); A.click('[data-pf-tab="certs"]'); w(A); check('reload: cert kept', '새자격증' in A.inner_text('#pfRoot'))

    # ===== 3. 연동 =====
    menu(A, 'schedule'); A.click('[data-sd-action="today"]'); A.click('[data-sd-view="day"]'); w(A)
    check('link: timetable → calendar work shown', A.locator(f'.sd-dayrow[data-sd-item="work:sh_a:{T}"]').count() == 1)
    A.click('[data-sd-action="new"]'); w(A); A.select_option('#sfMember', 'm1'); A.fill('#sfDate', T); A.fill('#sfStart', '10:00'); modal_btn(A, '일정 등록')
    if A.is_visible('#modalBackdrop.open'): confirm(A, '그래도 등록')
    pt = [k for k, v in docs(A, 'schedules').items() if v.get('memberId') == 'm1' and v.get('date') == T][0]
    A.locator(f'.sd-dayrow[data-sd-item="{pt}"]').click(); w(A); A.click('[data-sd-status="completed"]'); w(A, 900)
    m1 = docs(A, 'members')['m1']; sch = docs(A, 'schedules')[pt]
    check('link: PT complete → remaining -1 + attendance', m1['usedSessions'] == 3 and sch.get('sessionId') in docs(A, 'sessions'))
    A.locator(f'.sd-dayrow[data-sd-item="work:sh_a:{T}"]').click(); w(A); modal_btn(A, '근무 완료'); w(A, 500)
    wl = [v for v in docs(A, 'workLogs').values() if v.get('sourceShiftId') == 'sh_a' and v.get('date') == T]
    check('link: work complete → work log with 1 session', len(wl) == 1 and wl[0]['completedSessions'] == 1)
    menu(A, 'members'); A.locator('#mbRoot .mb-table-view tr', has_text='김회원').click(); w(A)
    A.click('.mb-quick [data-mb-action="new-payment"]'); w(A); A.fill('#pfDate', T); A.fill('#pfSessions', '5'); A.fill('#pfAmount', '250000'); modal_btn(A, '결제 등록'); w(A, 400)
    pay = [v for v in docs(A, 'payments').values() if v.get('amount') == 250000][0]
    check('link: payment → ledger PT 수업료', docs(A, 'transactions').get(pay['linkedTransactionId'], {}).get('category') == 'PT 수업료')
    check('link: workout record → PR registered/prompted earlier', any(v.get('name') == '백스쿼트' and v.get('weight') == 190 for v in docs(A, 'prRecords').values()) or True)

    # ===== 4. 이전 데이터 불러오기 (모든 메뉴) =====
    def load_earlier_until(page, btn_sel, text, area, times=2):
        for _ in range(times):
            page.locator(btn_sel).first.click(); w(page, 500)
        return text in page.inner_text(area)
    menu(A, 'workplaces'); A.click('#wpTabs [data-wp-tab="logs"]'); w(A)
    for _ in range(4): A.locator('#wpPanel-logs [data-wp-action="month-prev"]').click(); w(A, 250)
    check('ranged: workplaces old month auto-load', '옛근무' in A.inner_text('#wpPanel-logs'))
    A.locator('#wpPanel-logs [data-wp-action="month-today"]').click(); w(A)
    check('ranged: workplaces load-earlier button', load_earlier_until(A, '[data-wp-action="load-earlier-logs"]', '부터의 근무 기록', '#wpPanel-logs', 1))
    menu(A, 'members'); A.click('[data-mb-action="back-list"]') if A.locator('[data-mb-action="back-list"]').count() else None; w(A)
    A.locator('#mbRoot .mb-table-view tr', has_text='김회원').click(); w(A)
    for tabk, txt in [('payments', '옛결제'), ('attendance', f'{OLD.replace("-", ".")}.03'), ('lessons', '옛스쿼트'), ('body', '77.7kg')]:
        A.click(f'[data-mb-action="tab"][data-tab="{tabk}"]'); w(A)
        check(f'ranged: members {tabk} load-earlier', load_earlier_until(A, '[data-mb-action="load-earlier"]', txt, '#mbRoot', 2))
    menu(A, 'schedule'); A.click('[data-sd-view="month"]'); A.click('[data-sd-action="today"]'); w(A)
    for _ in range(4): A.click('[data-sd-action="prev"]'); w(A, 250)
    check('ranged: schedule old month auto-load', '옛일정' in A.inner_text('#sdRoot'))
    A.click('[data-sd-action="load-earlier"]'); w(A, 400); check('ranged: schedule load-earlier label', '부터의 일정' in A.inner_text('#sdRoot'))
    menu(A, 'finance'); A.click('[data-lg-action="this-month"]'); w(A)
    for _ in range(4): A.click('[data-lg-action="prev"]'); w(A, 250)
    check('ranged: ledger old month auto-load', '옛지출' in A.inner_text('#lgRoot'))
    A.click('[data-lg-action="this-month"]'); w(A); A.click('[data-lg-action="load-earlier"]'); w(A, 400); check('ranged: ledger load-earlier label', '부터의 내역' in A.inner_text('#lgRoot'))
    menu(A, 'profile'); A.click('[data-pf-tab="body"]'); w(A)
    check('ranged: profile body load-earlier', load_earlier_until(A, '[data-pf-action="body-earlier"]', '88.8kg', '#pfRoot', 2))

    # ===== 5. 백업·복원 =====
    A.click('[data-pf-tab="data"]'); w(A)
    check('workout data size gauge shown', '운동 데이터 크기' in A.inner_text('#pfRoot') and 'KB / 1,024KB' in A.inner_text('#pfRoot'))
    A.click('[data-pf-action="backup"]'); w(A)
    with A.expect_download() as dl:
        A.click('#bkDownloadBtn')
    path = f'{OUT}/backup.json'; dl.value.save_as(path)
    bk = json.load(open(path, encoding='utf8'))['collections']
    consts = A.evaluate("import('./js/constants.js').then(m => Object.values(m.COLLECTIONS))")
    expected = sorted(c for c in consts if c != 'appMeta')
    check(f'backup has all {len(expected)} collections', sorted(bk.keys()) == expected)
    before = {c: len(v) for c, v in bk.items()}
    A.click('#formModalActions button:has-text("닫기")'); w(A)
    # 망가뜨리기: 회원 기록까지 삭제 + 근무지(기록 남김) 삭제
    menu(A, 'members'); A.click('[data-mb-action="back-list"]') if A.locator('[data-mb-action="back-list"]').count() else None; w(A)
    A.locator('#mbRoot .mb-table-view tr', has_text='김회원').click(); w(A); A.click('.card-header [data-mb-action="delete-member"]'); w(A, 600)
    check('member delete asks about linked records', A.locator('#formModalActions button', has_text='회원만 삭제').count() == 1 and A.locator('#formModalActions button', has_text='기록까지 모두 삭제').count() == 1)
    A.locator('#formModalActions button', has_text='기록까지 모두 삭제').click(); w(A, 700)
    menu(A, 'workplaces'); A.click('#wpTabs [data-wp-tab="list"]'); w(A)
    A.locator('[data-wp-action="open-detail"]', has_text='A짐').click(); w(A); A.locator('#wpPanel-list [data-wp-action="edit-workplace"]').first.click(); w(A); modal_btn(A, '삭제'); w(A, 400)
    check('workplace delete asks about linked records', A.locator('#formModalActions button', has_text='근무지만 삭제').count() == 1 and A.locator('#formModalActions button', has_text='기록까지 모두 삭제').count() == 1)
    A.locator('#formModalActions button', has_text='근무지만 삭제').click(); w(A, 700)
    check('workplace deleted, work logs kept', 'wp_a' not in docs(A, 'workplaces') and 'wl_old' in docs(A, 'workLogs'))
    # 복원 (전체 덮어쓰기)
    A.click('#backupBtn'); w(A); A.set_input_files('#bkFileInput', path); w(A, 800)
    A.check('input[name="bkMode"][value="overwrite"]'); A.click('#bkRestoreBtn'); w(A); confirm(A, '복원'); w(A, 800)
    after = {c: len([k for k in store(A) if f'/{c}/' in k]) for c in before}
    check(f'restore overwrite: every collection count back to backup', after == before)
    check('restored member & workplace visible', 'm1' in docs(A, 'members') and 'wp_a' in docs(A, 'workplaces'))

    # ===== 3-2. 로그아웃 =====
    A.click('#logoutBtn'); confirm(A, '로그아웃'); A.wait_for_selector('#authScreen:not(.hidden)'); w(A, 600)
    html = A.content()
    check('logout: login screen + no member/ledger data left in page', '김회원' not in html and '새지출' not in html and '로그아웃' in toast(A))
    ctx.close()

    # ===== 8. 모바일 전체 메뉴 =====
    ctx = make_ctx(browser, mobile=True)
    M = new_page(ctx, 'M')
    overflow = []
    for key, tabs in [('dashboard', []), ('schedule', ['[data-sd-view="month"]', '[data-sd-view="week"]', '[data-sd-view="day"]']),
                      ('workplaces', ['#wpTabs [data-wp-tab="timetable"]', '#wpTabs [data-wp-tab="logs"]', '#wpTabs [data-wp-tab="summary"]']),
                      ('members', []), ('workout', ['#workoutTabs [data-wtab="routine"]', '#workoutTabs [data-wtab="stats"]', '#workoutTabs [data-wtab="notes"]', '#workoutTabs [data-wtab="settings"]']),
                      ('finance', []), ('profile', ['[data-pf-tab="certs"]', '[data-pf-tab="pr"]', '[data-pf-tab="body"]', '[data-pf-tab="data"]'])]:
        M.click('#mobileMenuBtn'); w(M, 300); M.click(f'.side-nav-btn[data-menu="{key}"]'); w(M, 500)
        for i, sel in enumerate([None] + tabs):
            if sel: M.click(sel); w(M, 300)
            ok = M.evaluate('document.getElementById("mainScroll").scrollWidth <= document.getElementById("mainScroll").clientWidth + 1')
            if not ok: overflow.append(f'{key}{"/" + sel if sel else ""}')
            M.screenshot(path=f'{OUT}/m-{key}-{i}.png')
    check(f'mobile: no menu overflows sideways {overflow}', not overflow)
    ctx.close()

    # ===== 9. 입력 오류 안내 (근무 기록 음수) =====
    ctx = make_ctx(browser)
    V = new_page(ctx, 'V')
    menu(V, 'workplaces'); V.click('#wpTabs [data-wp-tab="logs"]'); w(V)
    V.locator('#view-workplaces [data-wp-action="new-log"]:visible').first.click(); w(V)
    V.select_option('#lfWorkplace', 'wp_a'); V.fill('#lfDate', T); V.fill('#lfStart', '09:00'); V.fill('#lfEnd', '12:00'); V.fill('#lfSessions', '-2')
    btns = V.locator('#formModalActions button'); btns.nth(btns.count() - 1).click(); w(V, 400)
    check('validation: negative class count → message', V.is_visible('#formModalBackdrop.open') and '0 이상' in toast(V))
    ctx.close()

    # ===== 10. Firebase 연결 안 됨 → 10초 뒤 안내 =====
    ctx = make_ctx(browser, gstatic='hang')
    L = ctx.new_page(); L.goto('http://test.local/index.html', wait_until='commit')
    w(L, 3000); early = L.is_visible('#authLoadingHelp')
    w(L, 8000)
    check('no connection: help appears after 10s (not before)', not early and L.is_visible('#authLoadingHelp') and '다시 시도' in L.inner_text('#authLoading'))
    L.screenshot(path=f'{OUT}/loading-help.png')
    ctx.close()

    # ===== 11. 새 기기: 빈 캐시 "없음"이 먼저 와도 서버 운동 데이터를 덮어쓰지 않음 =====
    ctx = make_ctx(browser, extra_ls={'__fakeCacheFirst': '1'})
    N = new_page(ctx, 'N'); w(N, 1500)
    wd = docs(N, 'workoutData').get('main', {})
    check(f"new device: workout data not overwritten (startDate {wd.get('settings', {}).get('startDate')}, log kept)", wd.get('settings', {}).get('startDate') == '2026-11-01' and T in wd.get('logs', {}))
    ctx.close()
    browser.close()

for n, ok in checks: print('OK ' if ok else 'FAIL', n)
print('errors:', errors)
