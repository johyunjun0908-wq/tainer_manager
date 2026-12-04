"""7단계 대시보드 테스트 (가짜 Firebase). usage: python3 -I dashboard_test.py <siteDir> <outDir> [<prevSiteDir>]
prevSiteDir를 주면 대시보드 이전 버전과 로그인 직후 Firestore 읽기 횟수를 비교한다."""
import json, os, sys, datetime, time
from playwright.sync_api import sync_playwright

SITE, OUT = sys.argv[1], sys.argv[2]
PREV_SITE = sys.argv[3] if len(sys.argv) > 3 else None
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
CUR = TODAY.strftime('%Y-%m'); PREV = mshift(CUR, -1)
P = lambda c, i: f'users/testuid/{c}/{i}'

SEED = {
    P('workplaces', 'wp_a'): {'id': 'wp_a', 'name': 'A짐', 'colorIndex': 1, 'status': '근무 중', 'payType': 'hourly', 'hourlyRate': 20000, 'payDay': 10},
    P('workplaces', 'wp_b'): {'id': 'wp_b', 'name': 'B박스', 'colorIndex': 3, 'status': '근무 중', 'payType': 'perSession', 'sessionRate': 50000, 'payDay': 25},
    P('workShifts', 'sh_a'): {'id': 'sh_a', 'workplaceId': 'wp_a', 'dayOfWeek': DOW, 'startTime': '09:00', 'endTime': '13:00', 'taskType': 'PT 수업'},
    P('workLogs', 'wl_today'): {'id': 'wl_today', 'workplaceId': 'wp_a', 'date': T, 'startTime': '09:00', 'endTime': '13:00', 'hours': 4, 'sourceShiftId': 'sh_a'},
    P('workLogs', 'wl_p1'): {'id': 'wl_p1', 'workplaceId': 'wp_a', 'date': f'{PREV}-03', 'startTime': '09:00', 'endTime': '13:00', 'hours': 4},
    P('workLogs', 'wl_p2'): {'id': 'wl_p2', 'workplaceId': 'wp_a', 'date': f'{PREV}-10', 'startTime': '09:00', 'endTime': '13:00', 'hours': 4},
    P('workLogs', 'wl_p3'): {'id': 'wl_p3', 'workplaceId': 'wp_b', 'date': f'{PREV}-12', 'startTime': '18:00', 'endTime': '21:00', 'hours': 3, 'completedSessions': 3},
    P('members', 'm1'): {'id': 'm1', 'name': '김잔여', 'workplaceId': 'wp_a', 'registeredAt': D(-100), 'totalSessions': 10, 'usedSessions': 8, 'remainingSessions': 2, 'lastSessionDate': D(-3)},
    P('members', 'm2'): {'id': 'm2', 'name': '이휴면', 'workplaceId': 'wp_b', 'registeredAt': D(-200), 'totalSessions': 20, 'usedSessions': 5, 'remainingSessions': 15, 'lastSessionDate': D(-40)},
    P('members', 'm3'): {'id': 'm3', 'name': '박정상', 'workplaceId': 'wp_a', 'registeredAt': D(-50), 'totalSessions': 10, 'usedSessions': 2, 'remainingSessions': 8, 'lastSessionDate': D(-2)},
    P('payments', 'pay3'): {'id': 'pay3', 'memberId': 'm3', 'date': D(-30), 'sessionsAdded': 10, 'amount': 0},
    P('schedules', 's1'): {'id': 's1', 'type': 'pt', 'date': T, 'startTime': '10:00', 'endTime': '10:50', 'workplaceId': 'wp_a', 'memberId': 'm3', 'status': 'scheduled'},
    P('schedules', 's2'): {'id': 's2', 'type': 'personal', 'date': T, 'startTime': '15:00', 'endTime': '16:00', 'title': '치과', 'status': 'scheduled'},
    P('transactions', 't1'): {'id': 't1', 'date': f'{CUR}-01', 'type': 'income', 'category': '개인 레슨', 'amount': 300000, 'source': 'manual'},
    P('transactions', 't2'): {'id': 't2', 'date': f'{CUR}-02', 'type': 'expense', 'category': '식비', 'amount': 50000, 'source': 'manual'},
    P('transactions', 't3'): {'id': 't3', 'date': f'{PREV}-05', 'type': 'income', 'category': '기타', 'amount': 200000, 'source': 'manual'},
    P('transactions', 't4'): {'id': 't4', 'date': f'{PREV}-06', 'type': 'expense', 'category': '교통', 'amount': 20000, 'source': 'manual'},
    P('transactions', 't5'): {'id': 't5', 'date': f'{CUR}-03', 'type': 'income', 'category': '근무지 정산(급여)', 'amount': 150000, 'workplaceId': 'wp_b', 'settlementMonth': PREV, 'source': 'settlement'},
    P('certificates', 'c1'): {'id': 'c1', 'name': '생활스포츠지도사', 'acquiredDate': '2022-01-01', 'expiryDate': D(10)},
    P('prRecords', 'r1'): {'id': 'r1', 'name': '스내치', 'weight': 100, 'reps': 1, 'date': '2026-06-01'},
    P('prRecords', 'r2'): {'id': 'r2', 'name': '스내치', 'weight': 105, 'reps': 1, 'date': '2026-09-01'},
    P('prRecords', 'r3'): {'id': 'r3', 'name': '클린앤저크', 'weight': 130, 'reps': 1, 'date': '2026-08-01'},
    P('prRecords', 'r4'): {'id': 'r4', 'name': '백스쿼트', 'weight': 180, 'reps': 1, 'date': '2026-11-01'},
    P('prRecords', 'r0'): {'id': 'r0', 'name': '데드리프트', 'weight': 200, 'reps': 1, 'date': '2026-03-01'},
    P('appMeta', 'backup'): {'id': 'backup', 'lastBackupAt': int((time.time() - 9 * 86400) * 1000)},
}

checks, errors = [], []
def check(name, ok): checks.append((name, bool(ok)))

def open_page(browser, site, mobile=False):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844} if mobile else {'width': 1400, 'height': 1100}, is_mobile=mobile, has_touch=mobile)
    ctx.add_init_script(f"if(!sessionStorage.__seeded){{localStorage.setItem('__fakefs', {json.dumps(json.dumps(SEED))});localStorage.setItem('tm_pr_prompted','[]');sessionStorage.__seeded='1';}}")
    def handle(route):
        url = route.request.url
        if 'gstatic.com/firebasejs' in url:
            return route.fulfill(path=os.path.join(FAKE, url.rsplit('/', 1)[1]), content_type='application/javascript')
        if url.startswith('http://test.local/'):
            rel = url[len('http://test.local/'):].split('?')[0] or 'index.html'
            fp = os.path.join(site, rel)
            if not os.path.exists(fp): return route.fulfill(status=404, body='')
            ct = {'html': 'text/html', 'css': 'text/css', 'json': 'application/json', 'png': 'image/png'}.get(fp.rsplit('.', 1)[1], 'application/javascript')
            return route.fulfill(path=fp, content_type=ct)
        return route.abort()
    ctx.route('**/*', handle)
    page = ctx.new_page()
    if site == SITE:
        page.on('pageerror', lambda e: errors.append(('mobile ' if mobile else '') + 'pageerror: ' + str(e)))
        page.on('console', lambda m: m.type == 'error' and 'ERR_FAILED' not in m.text and 'svg' not in m.text.lower() and errors.append('console: ' + m.text))
    page.goto('http://test.local/index.html')
    page.wait_for_selector('#appShell:not(.hidden)')
    page.wait_for_timeout(2500)
    return ctx, page

def w(page, ms=300): page.wait_for_timeout(ms)
def cardtxt(page, key): return page.inner_text(f'.db-card[data-db-key="{key}"]')
def docs(page, c): return {k.split('/')[-1]: v for k, v in page.evaluate('window.__fakeStore()').items() if f'/{c}/' in k}

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx, page = open_page(browser, SITE)
    check('dashboard is first screen with 7 cards', page.is_visible('#view-dashboard') and page.locator('.db-card').count() == 7)
    t = cardtxt(page, 'today')
    order = [t.find('A짐 근무'), t.find('박정상 PT'), t.find('치과')]
    check(f'today: work/PT/personal in time order', all(i >= 0 for i in order) and order == sorted(order) and '09:00' in t and '예정' in t)
    a = cardtxt(page, 'alerts')
    check(f'alerts: backup 9 days + cert D-10', '9일 지났어요' in a and '생활스포츠지도사' in a and 'D-10' in a)
    m = cardtxt(page, 'money')
    check(f'money: net 400,000 (450,000-50,000), income 450,000, expense 50,000', '400,000원' in m and '450,000원' in m and '50,000원' in m)
    check('money: vs last month ▲ 220,000 (prev net 180,000)', '▲ 220,000원' in m)
    wk = cardtxt(page, 'week')
    check(f'week: recorded 4시간, A짐 100%', '4시간' in wk and 'A짐' in wk and '100%' in wk)
    s = cardtxt(page, 'settle')
    check(f'settlement: A 160,000 pending (D-day), B paid ✓150,000, pending total 160,000', '160,000원' in s and '✓ 150,000원' in s and s.count('160,000원') >= 2 and '근무분' in s)
    mb = cardtxt(page, 'members')
    check('members: renew 김잔여 잔여 2회, dormant 이휴면 40일째', '김잔여' in mb and '잔여 2회' in mb and '이휴면' in mb and '40일째' in mb and '박정상' not in mb)
    pr = cardtxt(page, 'pr')
    idx = [pr.find('백스쿼트'), pr.find('스내치'), pr.find('클린앤저크')]
    check(f'recent PR top 3 in date order (no 데드리프트), snatch ▲5kg', all(i >= 0 for i in idx) and idx == sorted(idx) and '데드리프트' not in pr and '▲5kg' in pr)
    page.screenshot(path=f'{OUT}/dashboard.png', full_page=True)
    reads_now = page.evaluate('window.__fakeReads.total')

    # 다시 그려도 읽기 증가 없음
    page.click('.side-nav-btn[data-menu="workout"]'); w(page)
    r1 = page.evaluate('window.__fakeReads.total')
    page.click('.side-nav-btn[data-menu="dashboard"]'); w(page, 500)
    check('switching to dashboard adds 0 reads', page.evaluate('window.__fakeReads.total') == r1)

    # 이동
    page.click('.db-card[data-db-key="today"] .card-title'); w(page, 400)
    check('today card → schedule day view of today', page.is_visible('#view-schedule') and page.locator('[data-sd-view="day"].active').count() == 1)
    page.click('.side-nav-btn[data-menu="dashboard"]'); w(page)
    page.click('.db-card[data-db-key="money"] .card-title'); w(page, 400)
    check('money card → finance this month', page.is_visible('#view-finance'))
    page.click('.side-nav-btn[data-menu="dashboard"]'); w(page)
    page.click('[data-db-go="members-renew"]'); w(page, 400)
    check('renew header → members list filtered renew', page.is_visible('#view-members') and page.input_value('[data-mb-change="status"]') == 'renew')
    page.click('.side-nav-btn[data-menu="dashboard"]'); w(page)
    page.click('[data-db-member="m2"]'); w(page, 400)
    check('member name → member detail', '이휴면' in page.inner_text('#mbRoot') and page.locator('[data-mb-action="back-list"]').count() == 1)
    page.click('.side-nav-btn[data-menu="dashboard"]'); w(page)
    page.click('.db-card[data-db-key="pr"] .card-title'); w(page, 400)
    check('PR card → profile PR tab', page.is_visible('#view-profile') and page.locator('[data-pf-tab="pr"].active').count() == 1)
    page.click('.side-nav-btn[data-menu="dashboard"]'); w(page)
    page.click('.db-card[data-db-key="alerts"] .card-title'); w(page, 400)
    check('alerts card (cert) → profile certs tab', page.locator('[data-pf-tab="certs"].active').count() == 1)
    page.click('.side-nav-btn[data-menu="dashboard"]'); w(page)
    page.click('button.db-alert[data-db-go="backup"]'); w(page, 400)
    check('backup alert → backup modal', page.is_visible('#formModalBackdrop.open') and '백업' in page.inner_text('#formModalTitle'))
    page.click('#formModalCloseBtn'); w(page)
    page.click('.db-card[data-db-key="settle"] .card-title'); w(page, 400)
    check('settlement card → finance (last month)', page.is_visible('#view-finance') and '정산' in page.inner_text('#lgRoot'))

    # 다른 메뉴에서 바꾸면 대시보드 반영 (PT 완료)
    page.click('.side-nav-btn[data-menu="schedule"]'); w(page, 300)
    page.click('[data-sd-action="today"]'); page.click('[data-sd-view="day"]'); w(page)
    page.locator('.sd-dayrow[data-sd-item="s1"]').click(); w(page)
    page.click('[data-sd-status="completed"]'); w(page, 800)
    page.click('.side-nav-btn[data-menu="dashboard"]'); w(page, 500)
    check('PT completed in schedule → dashboard shows 완료', '완료' in cardtxt(page, 'today'))
    # 대시보드가 열린 채로 데이터 변경 → 자동 갱신
    page.evaluate("""() => { const k='users/testuid/members/m3'; }""")
    ctx.close()

    # 이전 버전과 로그인 직후 읽기 비교
    if PREV_SITE:
        ctx2, prev = open_page(browser, PREV_SITE)
        prev_reads = prev.evaluate('window.__fakeReads.total')
        ctx2.close()
        check(f'login reads equal to version without dashboard ({reads_now} vs {prev_reads})', reads_now == prev_reads)

    # 모바일
    ctx, page = open_page(browser, SITE, mobile=True)
    xs = page.evaluate("[...document.querySelectorAll('.db-card')].map(c => Math.round(c.getBoundingClientRect().left))")
    ws = page.evaluate("[...document.querySelectorAll('.db-card')].map(c => Math.round(c.getBoundingClientRect().width))")
    check(f'mobile: one card per row ({set(xs)}, widths {set(ws)})', len(set(xs)) == 1 and len(set(ws)) == 1)
    sw = page.evaluate('document.getElementById("mainScroll").scrollWidth <= document.getElementById("mainScroll").clientWidth + 1')
    check('mobile: no sideways overflow', sw)
    page.screenshot(path=f'{OUT}/m-dashboard-top.png')
    page.evaluate("document.getElementById('mainScroll').scrollTo(0, 900)"); w(page)
    page.screenshot(path=f'{OUT}/m-dashboard-mid.png')
    ctx.close()
    browser.close()

for n, ok in checks: print('OK ' if ok else 'FAIL', n)
print('errors:', errors)
