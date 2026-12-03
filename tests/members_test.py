"""3단계 회원관리 테스트 (가짜 Firebase). usage: python3 -I members_test.py <siteDir> <outDir>"""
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
    P('workplaces', 'wp_b'): {'id': 'wp_b', 'name': 'B박스', 'colorIndex': 3, 'status': '근무 중'},
    P('members', 'm1'): {'id': 'm1', 'name': '김활성', 'phone': '010-1111-2222', 'workplaceId': 'wp_a', 'registeredAt': D(200), 'totalSessions': 20, 'usedSessions': 2, 'remainingSessions': 18, 'lastSessionDate': D(5), 'cautions': '왼쪽 무릎 통증', 'goal': '스쿼트 100kg'},
    P('members', 'm2'): {'id': 'm2', 'name': '이재등록', 'workplaceId': 'wp_b', 'registeredAt': D(60), 'totalSessions': 10, 'usedSessions': 8, 'lastSessionDate': D(3)},
    P('members', 'm3'): {'id': 'm3', 'name': '박만료', 'workplaceId': 'wp_a', 'registeredAt': D(90), 'totalSessions': 10, 'usedSessions': 10, 'lastSessionDate': D(2)},
    P('members', 'm4'): {'id': 'm4', 'name': '최휴면', 'workplaceId': 'wp_b', 'registeredAt': D(300), 'totalSessions': 20, 'usedSessions': 5, 'lastSessionDate': D(45)},
    P('members', 'm5'): {'id': 'm5', 'name': '정기간', 'workplaceId': '', 'registeredAt': D(20), 'totalSessions': 10, 'usedSessions': 0, 'lastSessionDate': D(1), 'expiresAt': D(1)},
    P('payments', 'p1'): {'id': 'p1', 'memberId': 'm1', 'date': D(13), 'productName': 'PT 10회', 'sessionsAdded': 10, 'amount': 600000, 'method': '카드'},
    P('payments', 'p0'): {'id': 'p0', 'memberId': 'm1', 'date': D(185), 'productName': 'PT 10회(첫 등록)', 'sessionsAdded': 10, 'amount': 550000, 'method': '현금'},
    P('payments', 'p3'): {'id': 'p3', 'memberId': 'm3', 'date': D(80), 'productName': 'PT 10회', 'sessionsAdded': 10, 'amount': 500000},
    P('payments', 'p2'): {'id': 'p2', 'memberId': 'm2', 'date': D(50), 'productName': 'PT 10회', 'sessionsAdded': 10, 'amount': 500000},
    P('lessonLogs', 'l1'): {'id': 'l1', 'memberId': 'm1', 'date': D(10), 'exercises': [{'name': '백스쿼트', 'weight': 80, 'sets': 5, 'reps': 5}], 'condition': '좋음', 'feedback': '무릎 모임 주의'},
    P('lessonLogs', 'l2'): {'id': 'l2', 'memberId': 'm1', 'date': D(5), 'exercises': [{'name': '백스쿼트', 'weight': 85, 'sets': 5, 'reps': 3}, {'name': '데드리프트', 'weight': 100, 'sets': 3, 'reps': 5}], 'condition': '보통', 'feedback': ''},
    P('lessonLogs', 'l0'): {'id': 'l0', 'memberId': 'm1', 'date': D(150), 'exercises': [{'name': '백스쿼트', 'weight': 70, 'sets': 5, 'reps': 5}], 'condition': '좋음'},
    P('lessonLogs', 'l3'): {'id': 'l3', 'memberId': 'm3', 'date': D(2), 'exercises': [{'name': '벤치프레스', 'weight': 40, 'sets': 3, 'reps': 10}]},
    P('memberBodyRecords', 'b1'): {'id': 'b1', 'memberId': 'm1', 'date': D(30), 'weight': 72, 'skeletalMuscle': 31, 'bodyFatPercent': 22, 'bodyFatMass': 15.8},
    P('memberBodyRecords', 'b2'): {'id': 'b2', 'memberId': 'm1', 'date': D(2), 'weight': 70.5, 'skeletalMuscle': 31.6, 'bodyFatPercent': 20, 'bodyFatMass': 14.1},
    P('sessions', 's1'): {'id': 's1', 'memberId': 'm1', 'date': D(5), 'startTime': '10:00', 'endTime': '10:50', 'workplaceId': 'wp_a', 'status': 'attended'},
}

checks, errors = [], []
def check(name, ok): checks.append((name, bool(ok)))

def open_page(browser, mobile=False):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844} if mobile else {'width': 1400, 'height': 900}, is_mobile=mobile, has_touch=mobile, accept_downloads=True)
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

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx, page = open_page(browser)
    page.click('.side-nav-btn[data-menu="members"]'); w(page, 400)
    body = page.inner_text('#mbRoot')
    check('5 members listed', all(n in body for n in ['김활성', '이재등록', '박만료', '최휴면', '정기간']))
    def row_text(name): return page.locator('.mb-table-view tr', has_text=name).inner_text()
    check('김활성 = 활성, 18/20', '활성' in row_text('김활성') and '18' in row_text('김활성') and '/ 20회' in row_text('김활성'))
    check('이재등록 = 재등록 필요', '재등록 필요' in row_text('이재등록'))
    check('박만료 = 만료', '만료' in row_text('박만료'))
    check('최휴면 = 휴면', '휴면' in row_text('최휴면'))
    check('정기간 = 만료 (기간 지남)', '기간 지남' in row_text('정기간'))
    page.screenshot(path=f'{OUT}/list.png')
    # search / filter / sort
    page.fill('[data-mb-change="search"]', '김'); w(page)
    rows = page.locator('.mb-table-view tbody tr').count()
    check(f'search 김 -> 1 row ({rows}), focus kept', rows == 1 and page.evaluate("document.activeElement.dataset.mbChange") == 'search')
    page.fill('[data-mb-change="search"]', ''); w(page)
    page.select_option('[data-mb-change="workplace"]', 'wp_b'); w(page)
    check('workplace filter B박스 -> 2', page.locator('.mb-table-view tbody tr').count() == 2)
    page.select_option('[data-mb-change="workplace"]', 'all'); w(page)
    page.select_option('[data-mb-change="status"]', 'renew'); w(page)
    check('status filter renew -> 이재등록', page.locator('.mb-table-view tbody tr').count() == 1 and '이재등록' in page.inner_text('.mb-table-view tbody'))
    page.select_option('[data-mb-change="status"]', 'all'); w(page)
    page.select_option('[data-mb-change="sort"]', 'remaining'); w(page)
    first = page.locator('.mb-table-view tbody tr').first.inner_text()
    check('sort remaining -> 박만료 first (0)', '박만료' in first)
    page.select_option('[data-mb-change="sort"]', 'recent'); w(page)
    check('sort recent -> 정기간 first (1일 전)', '정기간' in page.locator('.mb-table-view tbody tr').first.inner_text())
    page.click('.mb-kpi[data-status="dormant"]'); w(page)
    check('KPI click filters dormant', page.locator('.mb-table-view tbody tr').count() == 1)
    page.click('.mb-kpi[data-status="all"]'); w(page)

    # detail
    page.locator('.mb-table-view tr', has_text='김활성').click(); w(page, 400)
    d = page.inner_text('#mbRoot')
    check('detail header & cautions', '김활성' in d and '왼쪽 무릎 통증' in d and '스쿼트 100kg' in d)
    page.screenshot(path=f'{OUT}/detail-info.png')
    page.click('[data-mb-action="tab"][data-tab="payments"]'); w(page)
    t = page.inner_text('#mbRoot')
    check('payments tab: recent p1 shown, old p0 not yet', 'PT 10회' in t and '첫 등록' not in t)
    check('range bar label for payments', '부터의 결제 이력' in t)
    page.click('[data-mb-action="load-earlier"]'); w(page, 400)
    page.click('[data-mb-action="load-earlier"]'); w(page, 400)
    check('after 2x load earlier, old payment appears', '첫 등록' in page.inner_text('#mbRoot'))
    page.screenshot(path=f'{OUT}/detail-payments.png')
    # new payment
    page.click('.mb-quick [data-mb-action="new-payment"]'); w(page)
    page.fill('#pfSessions', '-1'); modal_btn(page, '결제 등록')
    check('negative sessions rejected', page.is_visible('#formModalBackdrop') and '0 이상' in toast(page))
    page.fill('#pfSessions', '5'); page.fill('#pfAmount', '-100'); modal_btn(page, '결제 등록')
    check('negative amount rejected', page.is_visible('#formModalBackdrop') and '금액' in toast(page))
    page.fill('#pfAmount', '300000'); page.fill('#pfProduct', 'PT 5회 추가'); page.fill('#pfValid', (TODAY + datetime.timedelta(days=60)).isoformat())
    page.select_option('#pfMethod', '계좌이체')
    modal_btn(page, '결제 등록'); w(page, 300)
    m = mem(page, 'm1')
    check(f"payment add -> total 25, remaining 23 (got {m['totalSessions']}/{m['remainingSessions']})", m['totalSessions'] == 25 and m['remainingSessions'] == 23)
    check('expiresAt set from validUntil', m['expiresAt'] == (TODAY + datetime.timedelta(days=60)).isoformat())
    newp = [v for k, v in st(page).items() if '/payments/' in k and v.get('productName') == 'PT 5회 추가'][0]
    check('payment has linkedTransactionId field + method', 'linkedTransactionId' in newp and newp['method'] == '계좌이체')
    check('UI shows 23 / 25회', '23 / 25회' in page.inner_text('.mb-summary'))
    # edit p1 sessions 10 -> 12
    page.locator('tr', has_text='2026').filter(has_text='600,000').locator('[data-mb-action="edit-payment"]').click(); w(page)
    page.fill('#pfSessions', '12'); modal_btn(page, '수정 저장'); w(page, 300)
    check('edit payment -> total 27', mem(page, 'm1')['totalSessions'] == 27)
    # delete new payment
    page.locator('tr', has_text='PT 5회 추가').locator('[data-mb-action="edit-payment"]').click(); w(page)
    modal_btn(page, '삭제')
    check('delete payment confirm', '결제 내역을 삭제할까요' in page.inner_text('#modalTitle'))
    confirm(page, '삭제'); w(page, 300)
    m = mem(page, 'm1')
    check(f"delete payment -> total 22, expiresAt cleared (got {m['totalSessions']}, '{m['expiresAt']}')", m['totalSessions'] == 22 and m['expiresAt'] == '')

    # attendance
    page.click('[data-mb-action="tab"][data-tab="attendance"]'); w(page)
    check('attendance tab shows seeded session', '출석' in page.inner_text('#mbRoot') and '10:00~10:50' in page.inner_text('#mbRoot'))

    # lessons
    page.click('[data-mb-action="tab"][data-tab="lessons"]'); w(page)
    t = page.inner_text('#mbRoot')
    check('lessons tab: recent l1,l2 listed', '무릎 모임 주의' in t and '데드리프트' in t)
    page.click('.mb-card-header, [data-mb-action="new-lesson"] >> nth=0'); w(page)
    opts = page.evaluate("[...document.querySelectorAll('#mbExerciseList option')].map(o=>o.value)")
    check(f'datalist has workout menu exercises ({len(opts)})', '스내치 콤플렉스' in opts and '백스쿼트' in opts)
    page.locator('#lfmExercises [data-ex="name"]').first.fill('백스쿼트')
    page.locator('#lfmExercises [data-ex="weight"]').first.fill('90')
    page.locator('#lfmExercises [data-ex="sets"]').first.fill('3')
    page.locator('#lfmExercises [data-ex="reps"]').first.fill('3')
    page.click('#lfmAddEx'); w(page, 100)
    page.locator('#lfmExercises [data-ex="name"]').nth(1).fill('케틀벨 스윙')
    page.locator('#lfmExercises [data-ex="sets"]').nth(1).fill('3')
    page.locator('#lfmExercises [data-ex="reps"]').nth(1).fill('15')
    page.click('#lfmCondition [data-cond="최상"]')
    page.fill('#lfmFeedback', '스쿼트 깊이 좋아짐')
    page.screenshot(path=f'{OUT}/lesson-form.png')
    modal_btn(page, '수업 기록 저장'); w(page, 300)
    nl = [v for k, v in st(page).items() if '/lessonLogs/' in k and v.get('feedback') == '스쿼트 깊이 좋아짐']
    check('lesson saved with 2 exercises + condition', nl and len(nl[0]['exercises']) == 2 and nl[0]['condition'] == '최상' and nl[0]['exercises'][1]['weight'] == '')
    check('member lastSessionDate = today', mem(page, 'm1')['lastSessionDate'] == TODAY.isoformat())
    check('lesson listed', '케틀벨 스윙' in page.inner_text('#mbRoot'))

    # records
    page.click('[data-mb-action="tab"][data-tab="records"]'); w(page)
    t = page.inner_text('#mbRoot')
    check('records: 백스쿼트 best 90kg, 데드리프트 100kg', '90kg' in t and '100kg' in t and '백스쿼트' in t)
    check('records: chart svg', page.locator('.mb-chart svg').count() == 1)
    page.screenshot(path=f'{OUT}/detail-records.png')

    # body
    page.click('[data-mb-action="tab"][data-tab="body"]'); w(page)
    check('body: chart & latest 70.5kg', page.locator('.mb-chart svg').count() == 1 and '70.5kg' in page.inner_text('#mbRoot'))
    page.click('[data-mb-action="body-metric"][data-metric="bodyFatPercent"]'); w(page)
    check('body metric switch shows 처음 대비 -2%', '-2%' in page.inner_text('#mbRoot'))
    page.locator('.card-header [data-mb-action="new-body"]').click(); w(page)
    page.fill('#bfWeight', '70'); page.fill('#bfFatPct', '19')
    modal_btn(page, '체성분 저장'); w(page, 300)
    nb = [v for k, v in st(page).items() if '/memberBodyRecords/' in k and v.get('date') == TODAY.isoformat()]
    check(f'body saved, fat mass auto 13.3 (got {nb[0]["bodyFatMass"] if nb else None})', nb and abs(nb[0]['bodyFatMass'] - 13.3) < 0.01)
    page.screenshot(path=f'{OUT}/detail-body.png')

    # edit member: usedSessions
    page.click('.card-header [data-mb-action="edit-member"]'); w(page)
    page.fill('#mfUsed', '4'); modal_btn(page, '수정 저장'); w(page, 300)
    m = mem(page, 'm1')
    check(f"used 4 -> remaining 18 (got {m['remainingSessions']})", m['usedSessions'] == 4 and m['remainingSessions'] == 18)
    page.click('[data-mb-action="back-list"]'); w(page)

    # new member
    page.click('[data-mb-action="new-member"]'); w(page)
    modal_btn(page, '회원 등록')
    check('empty name rejected', page.is_visible('#formModalBackdrop') and '이름' in toast(page))
    page.fill('#mfName', '신규회원'); page.fill('#mfPhone', '010-9999-0000'); page.select_option('#mfGender', '여'); page.fill('#mfBirth', '1995-05-05')
    page.select_option('#mfWorkplace', 'wp_b')
    modal_btn(page, '회원 등록'); w(page, 300)
    nm = [v for k, v in st(page).items() if '/members/' in k and v.get('name') == '신규회원']
    check('new member saved & detail opened', nm and nm[0]['workplaceId'] == 'wp_b' and '신규회원' in page.inner_text('#mbRoot') and '만료 (결제 없음)' in page.inner_text('#mbRoot'))
    check('age shown', '만 31세' in page.inner_text('#mbRoot'))
    page.click('[data-mb-action="back-list"]'); w(page)

    # delete m3 with records
    page.locator('.mb-table-view tr', has_text='박만료').click(); w(page)
    page.click('.card-header [data-mb-action="delete-member"]'); w(page, 500)
    dtext = page.inner_text('#formModalBody')
    check('delete dialog shows counts', '결제' in dtext and '1건' in dtext)
    page.locator('#formModalActions button', has_text='기록까지 모두 삭제').click(); w(page, 500)
    s = st(page)
    check('m3 + payments + lessons deleted', P('members', 'm3') not in s and P('payments', 'p3') not in s and P('lessonLogs', 'l3') not in s)
    # delete m2 keep records
    page.locator('.mb-table-view tr', has_text='이재등록').click(); w(page)
    page.click('.card-header [data-mb-action="delete-member"]'); w(page, 500)
    page.locator('#formModalActions button', has_text='회원만 삭제').click(); w(page, 500)
    s = st(page)
    check('m2 deleted but payment p2 kept', P('members', 'm2') not in s and P('payments', 'p2') in s)
    check('list now without 박만료/이재등록', '박만료' not in page.inner_text('#mbRoot') and '이재등록' not in page.inner_text('#mbRoot'))

    # backup includes new collections
    page.click('#backupBtn'); w(page)
    with page.expect_download() as dl:
        page.click('#bkDownloadBtn')
    path = f'{OUT}/backup.json'; dl.value.save_as(path)
    cols = json.load(open(path, encoding='utf8'))['collections']
    check('backup includes members/payments/sessions/lessonLogs/memberBodyRecords', all(k in cols for k in ['members', 'payments', 'sessions', 'lessonLogs', 'memberBodyRecords']) and len(cols['lessonLogs']) == 4)
    check('backup modal lists 수업 기록/회원 체성분', '수업 기록' in page.inner_text('#formModalBody') and '회원 체성분' in page.inner_text('#formModalBody'))
    page.click('#formModalActions button:has-text("닫기")')
    # logout clears
    page.click('#logoutBtn'); confirm(page, '로그아웃')
    page.fill('#authEmailInput', 'a@b.c'); page.fill('#authPasswordInput', '123456'); page.click('#emailSubmitBtn'); w(page, 700)
    page.click('.side-nav-btn[data-menu="members"]'); w(page, 400)
    check('after re-login members list shown', '김활성' in page.inner_text('#mbRoot'))
    # other menus still fine
    page.click('.side-nav-btn[data-menu="workplaces"]'); w(page, 300)
    check('workplaces menu still renders', 'A짐' in page.inner_text('#view-workplaces'))
    page.click('.side-nav-btn[data-menu="workout"]'); w(page, 300)
    check('workout menu still renders', page.locator('#calGrid .cal-cell:not(.empty)').count() > 20)
    ctx.close()

    # mobile
    ctx, page = open_page(browser, mobile=True)
    page.click('#mobileMenuBtn'); w(page, 300)
    page.click('.side-nav-btn[data-menu="members"]'); w(page, 400)
    check('mobile: cards shown, table hidden', page.locator('.mb-card').first.is_visible() and not page.locator('.mb-table-view').is_visible())
    page.screenshot(path=f'{OUT}/m-list.png', full_page=False)
    page.locator('.mb-card', has_text='김활성').click(); w(page, 400)
    page.screenshot(path=f'{OUT}/m-detail.png')
    page.click('[data-mb-action="tab"][data-tab="lessons"]'); w(page)
    page.locator('.card-header [data-mb-action="new-lesson"]').click(); w(page)
    page.screenshot(path=f'{OUT}/m-lesson-form.png')
    page.click('#formModalCloseBtn'); w(page)
    page.click('[data-mb-action="tab"][data-tab="body"]'); w(page)
    page.screenshot(path=f'{OUT}/m-body.png', full_page=True)
    sw = page.evaluate('document.getElementById("mainScroll").scrollWidth <= document.getElementById("mainScroll").clientWidth + 1')
    check('mobile: no horizontal page overflow', sw)
    ctx.close()
    browser.close()

for n, ok in checks: print('OK ' if ok else 'FAIL', n)
print('errors:', errors)
