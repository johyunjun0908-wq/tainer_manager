"""회원관리 PT 횟수 직접 차감 테스트 (가짜 Firebase). usage: python3 -I deduct_test.py <siteDir> <outDir>"""
import json, os, sys, datetime
from playwright.sync_api import sync_playwright

SITE, OUT = sys.argv[1], sys.argv[2]
FAKE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fake')
os.makedirs(OUT, exist_ok=True)
TODAY = datetime.date.today()
D = lambda n: (TODAY - datetime.timedelta(days=n)).isoformat()
P = lambda c, i: f'users/testuid/{c}/{i}'

SEED = {
    P('workplaces', 'wp_a'): {'id': 'wp_a', 'name': 'A짐', 'colorIndex': 1, 'status': '근무 중'},
    P('members', 'm1'): {'id': 'm1', 'name': '김활성', 'workplaceId': 'wp_a', 'registeredAt': D(100), 'totalSessions': 10, 'usedSessions': 2, 'remainingSessions': 8, 'lastSessionDate': D(5)},
    P('members', 'm2'): {'id': 'm2', 'name': '박만료', 'workplaceId': 'wp_a', 'registeredAt': D(100), 'totalSessions': 10, 'usedSessions': 10, 'remainingSessions': 0, 'lastSessionDate': D(3)},
    P('members', 'm3'): {'id': 'm3', 'name': '결제없음', 'workplaceId': 'wp_a', 'registeredAt': D(10), 'totalSessions': 0, 'usedSessions': 0, 'remainingSessions': 0},
    P('payments', 'p1'): {'id': 'p1', 'memberId': 'm1', 'date': D(90), 'productName': 'PT 10회', 'sessionsAdded': 10, 'amount': 600000, 'method': '카드'},
    P('payments', 'p2'): {'id': 'p2', 'memberId': 'm2', 'date': D(90), 'productName': 'PT 10회', 'sessionsAdded': 10, 'amount': 600000, 'method': '카드'},
    P('sessions', 's1'): {'id': 's1', 'memberId': 'm1', 'date': D(5), 'startTime': '10:00', 'endTime': '10:50', 'workplaceId': 'wp_a', 'status': 'attended', 'scheduleId': 'sch1'},
}

checks, errors = [], []
def check(name, ok): checks.append((name, bool(ok)))

def open_page(browser, mobile=False):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844} if mobile else {'width': 1400, 'height': 900}, is_mobile=mobile, has_touch=mobile)
    ctx.add_init_script(f"if(!sessionStorage.__seeded){{localStorage.setItem('__fakefs', {json.dumps(json.dumps(SEED))});localStorage.setItem('__fakefs_meta','1');sessionStorage.__seeded='1';}}")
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
    page.on('pageerror', lambda e: errors.append(('mobile ' if mobile else '') + 'pageerror: ' + str(e)))
    page.on('console', lambda m: m.type == 'error' and 'ERR_FAILED' not in m.text and 'svg' not in m.text.lower() and errors.append('console: ' + m.text))
    page.goto('http://test.local/index.html')
    page.wait_for_selector('#appShell:not(.hidden)')
    page.wait_for_timeout(500)
    return ctx, page

def st(page): return page.evaluate('window.__fakeStore()')
def mem(page, mid): return st(page).get(P('members', mid))
def w(page, ms=250): page.wait_for_timeout(ms)
def modal_btn(page, label): page.locator('#formModalActions button', has_text=label).first.click(); w(page, 500)
def confirm(page, label): page.locator('#modalActions button', has_text=label).first.click(); w(page, 500)
def toast(page): return page.inner_text('#toast')
def manual_sessions(page): return [v for k, v in st(page).items() if '/sessions/' in k and v.get('manual')]

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx, page = open_page(browser)
    page.click('.side-nav-btn[data-menu="members"]'); w(page, 400)

    # --- 김활성: 8회 남음 ---
    page.locator('.mb-table-view tr', has_text='김활성').click(); w(page, 400)
    check('detail has "− 횟수 차감" button', page.locator('[data-mb-action="deduct-session"]').count() == 1)
    check('summary shows 8 / 10회', '8 / 10회' in page.inner_text('.mb-summary'))

    page.click('[data-mb-action="deduct-session"]'); w(page, 300)
    check('deduct modal opens with 현재 잔여 8', '횟수 차감' in page.inner_text('#formModalTitle') and page.inner_text('#dfNow') == '8')
    page.screenshot(path=f'{OUT}/deduct-form.png')
    check('default count 1, date today', page.input_value('#dfCount') == '1' and page.input_value('#dfDate') == TODAY.isoformat())
    check('preview "차감 후 잔여 7회"', '7회' in page.inner_text('#dfAfter'))

    # 잘못된 입력은 막는다
    page.fill('#dfCount', '9'); modal_btn(page, '차감하기')
    check('count > remaining rejected', page.is_visible('#formModalBackdrop') and '잔여' in toast(page) and len(manual_sessions(page)) == 0)
    page.fill('#dfCount', '0'); modal_btn(page, '차감하기')
    check('count 0 rejected', page.is_visible('#formModalBackdrop') and len(manual_sessions(page)) == 0)
    page.fill('#dfCount', '1')
    page.fill('#dfDate', (TODAY + datetime.timedelta(days=1)).isoformat()); modal_btn(page, '차감하기')
    check('future date rejected', page.is_visible('#formModalBackdrop') and len(manual_sessions(page)) == 0)

    # 정상 차감 (2회, 메모)
    page.fill('#dfDate', TODAY.isoformat()); page.fill('#dfCount', '2'); page.fill('#dfMemo', '일정 없이 진행')
    modal_btn(page, '차감하기'); w(page, 400)
    m = mem(page, 'm1')
    check(f"used 2->4, remaining 6 (got {m['usedSessions']}/{m['remainingSessions']})", m['usedSessions'] == 4 and m['remainingSessions'] == 6)
    check('total unchanged (10)', m['totalSessions'] == 10)
    check('lastSessionDate = today', m['lastSessionDate'] == TODAY.isoformat())
    ms = manual_sessions(page)
    check('one manual attended session saved (count 2, memo, no schedule)', len(ms) == 1 and ms[0]['count'] == 2 and ms[0]['status'] == 'attended' and ms[0]['scheduleId'] == '' and ms[0]['memo'] == '일정 없이 진행')
    check('UI shows 6 / 10회', '6 / 10회' in page.inner_text('.mb-summary'))
    check('toast mentions 잔여 6회', '6회' in toast(page))

    # 출석 기록 탭
    page.click('[data-mb-action="tab"][data-tab="attendance"]'); w(page)
    t = page.inner_text('#mbRoot')
    check('attendance shows 직접 차감 2회 + memo', '직접 차감 2회' in t and '일정 없이 진행' in t)
    check('only manual row has 차감 취소 (1 button, seeded schedule row has none)', page.locator('[data-mb-action="undo-deduct"]').count() == 1)
    page.screenshot(path=f'{OUT}/attendance.png')

    # 취소
    page.click('[data-mb-action="undo-deduct"]'); w(page, 300)
    check('undo asks confirm', '차감을 취소할까요' in page.inner_text('#modalTitle'))
    confirm(page, '차감 취소'); w(page, 400)
    m = mem(page, 'm1')
    check(f"undo -> used 2, remaining 8 (got {m['usedSessions']}/{m['remainingSessions']})", m['usedSessions'] == 2 and m['remainingSessions'] == 8)
    check('manual session removed, seeded session kept', len(manual_sessions(page)) == 0 and P('sessions', 's1') in st(page))
    check('lastSessionDate back to seeded date', m['lastSessionDate'] == D(5))

    # 마지막 1회까지 차감 가능, 그 이상은 불가
    page.click('[data-mb-action="back-list"]'); w(page)

    # --- 박만료: 0회 → 열리지 않음 ---
    page.locator('.mb-table-view tr', has_text='박만료').click(); w(page, 400)
    page.click('[data-mb-action="deduct-session"]'); w(page, 300)
    check('0 remaining: modal not opened + message', not page.is_visible('#formModalBackdrop') and '잔여 횟수가 없어요' in toast(page))
    check('0 remaining: nothing written', mem(page, 'm2')['usedSessions'] == 10)
    page.click('[data-mb-action="back-list"]'); w(page)

    # --- 결제 없음 ---
    page.locator('.mb-table-view tr', has_text='결제없음').click(); w(page, 400)
    page.click('[data-mb-action="deduct-session"]'); w(page, 300)
    check('no payment: guided to 결제 등록', not page.is_visible('#formModalBackdrop') and '결제 등록' in toast(page))
    ctx.close()

    # --- 모바일 ---
    ctx, page = open_page(browser, mobile=True)
    page.click('#mobileMenuBtn'); w(page, 300)
    page.click('.side-nav-btn[data-menu="members"]'); w(page, 400)
    page.locator('.mb-card', has_text='김활성').click(); w(page, 400)
    check('mobile: button visible', page.locator('[data-mb-action="deduct-session"]').is_visible())
    page.screenshot(path=f'{OUT}/m-detail.png')
    page.click('[data-mb-action="deduct-session"]'); w(page, 300)
    page.screenshot(path=f'{OUT}/m-deduct-form.png')
    fits = page.evaluate('(()=>{const b=document.querySelector("#formModalBackdrop .modal, #formModalBackdrop > *"); if(!b) return false; const r=b.getBoundingClientRect(); return r.left>=0 && r.right<=window.innerWidth+1;})()')
    check('mobile: modal inside screen width', fits)
    page.fill('#dfCount', '1'); modal_btn(page, '차감하기'); w(page, 400)
    check('mobile: deduct saved', mem(page, 'm1')['usedSessions'] == 3)
    page.click('[data-mb-action="tab"][data-tab="attendance"]'); w(page)
    sw = page.evaluate('document.getElementById("mainScroll").scrollWidth <= document.getElementById("mainScroll").clientWidth + 1')
    check('mobile: attendance tab no horizontal overflow', sw)
    page.screenshot(path=f'{OUT}/m-attendance.png', full_page=True)
    ctx.close()
    browser.close()

for n, ok in checks: print('OK ' if ok else 'FAIL', n)
print('errors:', errors)
print('FAILED' if any(not ok for _, ok in checks) or errors else 'ALL PASSED')
