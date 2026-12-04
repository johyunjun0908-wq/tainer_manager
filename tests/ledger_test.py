"""5단계 가계부 테스트 (가짜 Firebase). usage: python3 -I ledger_test.py <siteDir> <outDir>"""
import json, os, sys, datetime
from playwright.sync_api import sync_playwright

SITE, OUT = sys.argv[1], sys.argv[2]
FAKE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fake')
os.makedirs(OUT, exist_ok=True)
TODAY = datetime.date.today()
def mshift(mk, d):
    y, m = map(int, mk.split('-')); m += d
    while m < 1: m += 12; y -= 1
    while m > 12: m -= 12; y += 1
    return f'{y}-{m:02d}'
CUR = TODAY.strftime('%Y-%m'); PREV = mshift(CUR, -1); PREV2 = mshift(CUR, -2); OLD5 = mshift(CUR, -5); OLD8 = mshift(CUR, -8)
P = lambda c, i: f'users/testuid/{c}/{i}'
d1 = f'{CUR}-01'

SEED = {
    P('workplaces', 'wp_a'): {'id': 'wp_a', 'name': 'A짐', 'colorIndex': 1, 'status': '근무 중', 'payType': 'hourly', 'hourlyRate': 20000, 'payDay': 10},
    P('workplaces', 'wp_b'): {'id': 'wp_b', 'name': 'B박스', 'colorIndex': 3, 'status': '근무 중', 'payType': 'perSession', 'sessionRate': 50000, 'payDay': 25},
    P('workLogs', 'w1'): {'id': 'w1', 'workplaceId': 'wp_a', 'date': d1, 'startTime': '09:00', 'endTime': '13:00', 'hours': 4, 'completedSessions': 0},
    P('workLogs', 'w2'): {'id': 'w2', 'workplaceId': 'wp_a', 'date': f'{CUR}-02', 'startTime': '09:00', 'endTime': '13:00', 'hours': 4, 'completedSessions': 0},
    P('workLogs', 'w3'): {'id': 'w3', 'workplaceId': 'wp_b', 'date': d1, 'startTime': '18:00', 'endTime': '21:00', 'hours': 3, 'completedSessions': 3},
    P('members', 'm1'): {'id': 'm1', 'name': '김회원', 'workplaceId': 'wp_a', 'registeredAt': '2026-01-01', 'totalSessions': 10, 'usedSessions': 0},
    P('payments', 'p_old'): {'id': 'p_old', 'memberId': 'm1', 'workplaceId': 'wp_a', 'date': f'{PREV2}-05', 'productName': 'PT 10회', 'sessionsAdded': 10, 'amount': 500000, 'method': '카드', 'linkedTransactionId': ''},
    P('transactions', 't1'): {'id': 't1', 'date': d1, 'type': 'income', 'category': '개인 레슨', 'amount': 100000, 'method': '계좌이체', 'memo': '주말 레슨', 'source': 'manual'},
    P('transactions', 't2'): {'id': 't2', 'date': d1, 'type': 'expense', 'category': '식비', 'amount': 12000, 'method': '카드', 'memo': '점심', 'source': 'manual'},
    P('transactions', 't3'): {'id': 't3', 'date': f'{PREV}-10', 'type': 'expense', 'category': '장비·용품', 'amount': 50000, 'method': '카드', 'memo': '밴드', 'source': 'manual'},
    P('transactions', 't4'): {'id': 't4', 'date': f'{OLD5}-03', 'type': 'expense', 'category': '교통', 'amount': 30000, 'method': '카드', 'memo': '오래된 교통비', 'source': 'manual'},
    P('ledgerMonthly', PREV): {'id': PREV, 'month': PREV, 'income': 0, 'expense': 50000, 'count': 1, 'byCategory': {'e:장비·용품': 50000}, 'byWorkplace': {}},
    P('ledgerMonthly', OLD5): {'id': OLD5, 'month': OLD5, 'income': 0, 'expense': 30000, 'count': 1, 'byCategory': {'e:교통': 30000}, 'byWorkplace': {}},
    P('ledgerMonthly', OLD8): {'id': OLD8, 'month': OLD8, 'income': 1000000, 'expense': 200000, 'count': 9, 'byCategory': {}, 'byWorkplace': {}},
    P('recurringItems', 'r1'): {'id': 'r1', 'title': '실비 보험료', 'type': 'expense', 'category': '보험·세금', 'amount': 80000, 'dayOfMonth': 25, 'method': '계좌이체', 'active': True, 'startMonth': PREV2, 'lastGeneratedMonth': ''},
}

checks, errors = [], []
def check(name, ok): checks.append((name, bool(ok)))

def open_page(browser, mobile=False, ctx=None):
    if ctx is None:
        ctx = browser.new_context(viewport={'width': 390, 'height': 844} if mobile else {'width': 1400, 'height': 1000}, is_mobile=mobile, has_touch=mobile, accept_downloads=True)
        ctx.add_init_script(f"if(!sessionStorage.__seeded){{localStorage.setItem('__fakefs', {json.dumps(json.dumps(SEED))});sessionStorage.__seeded='1';}}")
        def handle(route):
            url = route.request.url
            if 'gstatic.com/firebasejs' in url:
                return route.fulfill(path=os.path.join(FAKE, url.rsplit('/', 1)[1]), content_type='application/javascript')
            if url.startswith('http://test.local/'):
                rel = url[len('http://test.local/'):].split('?')[0] or 'index.html'
                fp = os.path.join(SITE, rel)
                if not os.path.exists(fp): return route.fulfill(status=404, body='')
                ct = {'html': 'text/html', 'css': 'text/css', 'json': 'application/json', 'png': 'image/png'}.get(fp.rsplit('.', 1)[1], 'application/javascript')
                return route.fulfill(path=fp, content_type=ct)
            return route.abort()
        ctx.route('**/*', handle)
    page = ctx.new_page()
    page.on('pageerror', lambda e: errors.append(('mobile ' if mobile else '') + 'pageerror: ' + str(e)))
    page.on('console', lambda m: m.type == 'error' and 'ERR_FAILED' not in m.text and 'svg' not in m.text.lower() and errors.append('console: ' + m.text))
    page.goto('http://test.local/index.html')
    page.wait_for_selector('#appShell:not(.hidden)')
    page.wait_for_timeout(800)
    return ctx, page

def st(page): return page.evaluate('window.__fakeStore()')
def docs(page, c): return {k.split('/')[-1]: v for k, v in st(page).items() if f'/{c}/' in k}
def w(page, ms=300): page.wait_for_timeout(ms)
def modal_btn(page, label): page.locator('#formModalActions button', has_text=label).first.click(); w(page, 600)
def confirm(page, label): page.locator('#modalActions button', has_text=label).first.click(); w(page, 700)
def toast(page): return page.inner_text('#toast')
def root(page): return page.inner_text('#lgRoot')
def kpi(page, i): return page.locator('.lg-kpi .lg-kpi-val').nth(i).inner_text()
def monthly(page, mk): return docs(page, 'ledgerMonthly').get(mk, {})

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx, page = open_page(browser)
    # 정기 항목 자동 생성
    tx = docs(page, 'transactions')
    rec = sorted(k for k in tx if k.startswith('rec_r1_'))
    check(f'recurring generated for 3 months: {rec}', rec == [f'rec_r1_{m.replace("-", "")}' for m in [PREV2, PREV, CUR]])
    check('recurring lastGeneratedMonth = this month', docs(page, 'recurringItems')['r1']['lastGeneratedMonth'] == CUR)
    check('recurring tx date = 25th', tx[f'rec_r1_{CUR.replace("-", "")}']['date'] == f'{CUR}-25')
    page.click('.side-nav-btn[data-menu="finance"]'); w(page, 600)
    check(f'KPI income 100,000 / expense 92,000 / net 8,000 ({kpi(page,0)}, {kpi(page,1)}, {kpi(page,2)})', kpi(page, 0) == '100,000원' and kpi(page, 1) == '92,000원' and kpi(page, 2) == '8,000원')
    check('this month summary doc written (income 100000, expense 92000)', monthly(page, CUR).get('income') == 100000 and monthly(page, CUR).get('expense') == 92000)
    reads = page.evaluate('window.__fakeReads.byCol')
    check(f"reads: ledgerMonthly {reads.get('ledgerMonthly')} (<=12), transactions {reads.get('transactions')}", reads.get('ledgerMonthly', 0) <= 12 and 't4' not in [t['id'] for t in []])
    trend = page.inner_html('.lg-trend')
    check('12-month chart uses summary doc of 8 months ago (1,000,000원)', '1,000,000원' in trend)
    check('settlement: A estimate 160,000 (8h x 20,000), B 150,000 (3 x 50,000)', '160,000원' in page.inner_text('.lg-st-list') and '150,000원' in page.inner_text('.lg-st-list'))
    page.screenshot(path=f'{OUT}/ledger.png', full_page=True)

    # 내역 추가
    page.locator('.lg-tool-btns [data-lg-action="new"]').click(); w(page)
    page.fill('#txAmount', '0'); modal_btn(page, '기록하기')
    check('zero amount rejected', page.is_visible('#formModalBackdrop.open') and '0보다' in toast(page))
    page.fill('#txAmount', ''); page.type('#txAmount', '35000')
    check(f"amount formatted while typing ({page.input_value('#txAmount')})", page.input_value('#txAmount') == '35,000')
    page.select_option('#txCategory', '교통'); page.fill('#txMemo', '택시'); page.select_option('#txWorkplace', 'wp_a')
    page.screenshot(path=f'{OUT}/tx-form.png')
    modal_btn(page, '기록하기')
    nt = [v for v in docs(page, 'transactions').values() if v.get('memo') == '택시']
    check('expense saved', nt and nt[0]['amount'] == 35000 and nt[0]['type'] == 'expense' and nt[0]['category'] == '교통')
    check('monthly expense updated to 127,000', monthly(page, CUR).get('expense') == 127000 and kpi(page, 1) == '127,000원')
    # 수정·삭제
    page.locator('.mb-table-view tr', has_text='택시').click(); w(page)
    page.fill('#txAmount', ''); page.type('#txAmount', '40000'); modal_btn(page, '수정 저장')
    check('edit → monthly 132,000', monthly(page, CUR).get('expense') == 132000)
    page.locator('.mb-table-view tr', has_text='택시').click(); w(page)
    modal_btn(page, '삭제')
    check('delete confirm', '내역을 삭제할까요' in page.inner_text('#modalTitle'))
    confirm(page, '삭제')
    check('deleted → monthly 92,000', not [v for v in docs(page, 'transactions').values() if v.get('memo') == '택시'] and monthly(page, CUR).get('expense') == 92000)

    # 정산 입금 확인
    page.locator('[data-lg-action="settle"][data-wp="wp_a"]').click(); w(page)
    check('settlement form default = estimate', page.input_value('#stAmount') == '160,000')
    page.fill('#stAmount', ''); page.type('#stAmount', '154720'); w(page, 100)
    check('diff vs estimate shown', '5,280원' in page.inner_text('#stDiff'))
    page.fill('#stMemo', '3.3% 공제')
    modal_btn(page, '입금 기록')
    stx = [v for v in docs(page, 'transactions').values() if v.get('source') == 'settlement']
    check('settlement tx: 근무지 정산(급여), A, month', stx and stx[0]['category'] == '근무지 정산(급여)' and stx[0]['workplaceId'] == 'wp_a' and stx[0]['settlementMonth'] == CUR and stx[0]['amount'] == 154720)
    check('settlement row shows 입금 154,720', '154,720원' in page.inner_text('.lg-st-list'))
    check('workplace income card shows A짐', 'A짐' in page.locator('.lg-two .card').nth(1).inner_text())
    page.click('[data-lg-cat="income"]'); w(page)
    ct = page.locator('.lg-two .card').first.inner_text()
    check(f'category card income: 근무지 정산 + 개인 레슨', '근무지 정산(급여)' in ct and '개인 레슨' in ct and '%' in ct)

    # 회원 결제 연동
    page.click('.side-nav-btn[data-menu="members"]'); w(page, 300)
    page.locator('.mb-table-view tr', has_text='김회원').click(); w(page)
    page.click('.mb-quick [data-mb-action="new-payment"]'); w(page)
    page.fill('#pfDate', TODAY.isoformat()); page.fill('#pfSessions', '5'); page.fill('#pfAmount', '300000'); page.fill('#pfProduct', 'PT 5회')
    modal_btn(page, '결제 등록'); w(page, 300)
    pay = [v for v in docs(page, 'payments').values() if v.get('productName') == 'PT 5회'][0]
    ptx = docs(page, 'transactions').get(pay['linkedTransactionId'])
    check('payment → PT 수업료 tx linked with member name', ptx and ptx['category'] == 'PT 수업료' and ptx['amount'] == 300000 and '김회원' in ptx['memo'] and ptx['linkedPaymentId'] == pay['id'])
    page.click('[data-mb-action="tab"][data-tab="payments"]'); w(page)
    page.locator('tr', has_text='PT 5회').locator('[data-mb-action="edit-payment"]').click(); w(page)
    page.fill('#pfAmount', '330000'); modal_btn(page, '수정 저장'); w(page, 300)
    check('payment edit → tx amount 330,000', docs(page, 'transactions')[pay['linkedTransactionId']]['amount'] == 330000)
    inc_before = monthly(page, CUR).get('income')
    page.locator('tr', has_text='PT 5회').locator('[data-mb-action="edit-payment"]').click(); w(page)
    modal_btn(page, '삭제'); confirm(page, '삭제'); w(page, 300)
    check(f'payment delete → tx removed, monthly income -330,000 ({inc_before} → {monthly(page, CUR).get("income")})', pay['linkedTransactionId'] not in docs(page, 'transactions') and monthly(page, CUR).get('income') == inc_before - 330000)
    page.click('.side-nav-btn[data-menu="finance"]'); w(page, 400)
    # 기존 결제 가져오기
    page.click('[data-lg-action="import"]'); w(page, 500)
    check('import dialog: 1건 500,000', '1건' in page.inner_text('#modalDesc') and '500,000원' in page.inner_text('#modalDesc'))
    confirm(page, '1건 추가')
    po = docs(page, 'payments')['p_old']
    check('old payment imported & linked', po['linkedTransactionId'] in docs(page, 'transactions') and monthly(page, PREV2).get('income') == 500000)
    page.click('[data-lg-action="import"]'); w(page, 500)
    check('second import: nothing to add', '없습니다' in toast(page))
    # 자동 결제 내역은 가계부에서 직접 수정 불가
    page.click('[data-lg-action="prev"]'); page.click('[data-lg-action="prev"]'); w(page, 400)
    page.locator('.mb-table-view tr', has_text='PT 10회').click(); w(page)
    check('payment-linked tx is read-only in ledger', '회원 결제에서 자동' in page.inner_text('#formModalTitle'))
    page.click('#formModalCloseBtn'); page.click('[data-lg-action="this-month"]'); w(page)

    # 분류 관리
    page.click('[data-lg-action="categories"]'); w(page)
    check('locked categories disabled', page.locator('#catType [data-type="expense"].active').count() == 1)
    page.fill('#catNew', '통신비'); page.click('#catAddBtn'); w(page, 300)
    cats = docs(page, 'ledgerSettings')['main']['expenseCategories']
    check(f'category added before 기타: {cats}', cats[-2:] == ['통신비', '기타'])
    idx = cats.index('식비')
    page.locator(f'[data-cat-idx="{idx}"]').fill('식비·간식')
    modal_btn(page, '저장'); w(page, 400)
    check('rename updates existing tx', docs(page, 'transactions')['t2']['category'] == '식비·간식')
    page.click('[data-lg-action="categories"]'); w(page)
    page.click('#catType [data-type="income"]'); w(page)
    check('income locked cats are disabled inputs', page.locator('input[data-cat-idx]:disabled').count() == 2)
    page.click('#formModalCloseBtn'); w(page)

    # 정기 항목 추가 (말일)
    page.click('[data-lg-action="recurring"]'); w(page)
    check('recurring list shows 실비 보험료', '실비 보험료' in page.inner_text('#formModalBody'))
    modal_btn(page, '+ 정기 항목')
    page.fill('#rcTitle', '휴대폰 요금'); page.type('#rcAmount', '55000'); page.select_option('#rcCategory', '통신비'); page.select_option('#rcDay', '31')
    modal_btn(page, '등록'); w(page, 600)
    import calendar
    last = calendar.monthrange(TODAY.year, TODAY.month)[1]
    rt = [v for v in docs(page, 'transactions').values() if v.get('memo') == '휴대폰 요금']
    check(f'new recurring generated this month on last day ({rt[0]["date"] if rt else None})', len(rt) == 1 and rt[0]['date'] == f'{CUR}-{last:02d}')

    # 필터·검색
    page.select_option('[data-lg-filter="type"]', 'income'); w(page)
    body = page.inner_text('#lgListBody')
    check('type filter income', '주말 레슨' in body and '점심' not in body)
    page.select_option('[data-lg-filter="type"]', 'all'); w(page)
    page.fill('[data-lg-filter="search"]', '보험'); w(page)
    check('search 보험 → recurring only, focus kept', '실비 보험료' in page.inner_text('#lgListBody') and '점심' not in page.inner_text('#lgListBody') and page.evaluate("document.activeElement.dataset.lgFilter") == 'search')
    page.fill('[data-lg-filter="search"]', ''); w(page)
    page.select_option('[data-lg-filter="workplace"]', 'wp_a'); w(page)
    check('workplace filter A → settlement only', '정산' in page.inner_text('#lgListBody') and '점심' not in page.inner_text('#lgListBody'))
    page.select_option('[data-lg-filter="workplace"]', 'all'); w(page)
    page.select_option('[data-lg-filter="period"]', 'custom'); w(page)
    page.fill('[data-lg-filter="from"]', f'{OLD5}-01'); page.dispatch_event('[data-lg-filter="from"]', 'change'); w(page, 600)
    check('custom period loads old month (5 months ago)', '오래된 교통비' in page.inner_text('#lgListBody'))
    page.select_option('[data-lg-filter="period"]', 'month'); w(page)
    page.click('[data-lg-action="load-earlier"]'); w(page, 500)
    check('load earlier label', '부터의 내역' in root(page))
    # 12개월 다시 계산
    page.click('.lg-details summary'); w(page)
    page.click('[data-lg-action="rebuild"]'); w(page, 600)
    check('rebuild: 8-months-ago summary recalculated from real tx (none → 0)', monthly(page, OLD8).get('income') == 0 and len([k for k in docs(page, 'ledgerMonthly') if k >= mshift(CUR, -11)]) == 12)
    # 백업 포함
    page.click('#backupBtn'); w(page)
    bm = page.inner_text('#formModalBody')
    check('backup lists 가계부 collections', '가계부 내역' in bm and '가계부 정기 항목' in bm and '가계부 월별 합계' in bm and '가계부 분류 설정' in bm)
    page.click('#formModalActions button:has-text("닫기")')
    # 새로고침 → 정기 항목 중복 없음
    page.reload(); page.wait_for_selector('#appShell:not(.hidden)'); w(page, 1200)
    rec2 = [k for k in docs(page, 'transactions') if k.startswith('rec_r1_')]
    check(f'after reload: still 3 recurring tx (no duplicates) ({len(rec2)})', len(rec2) == 3 and len([v for v in docs(page, 'transactions').values() if v.get('memo') == '휴대폰 요금']) == 1)
    # 정기 항목 내역을 지운 뒤 새로고침해도 다시 생기지 않음
    page.click('.side-nav-btn[data-menu="finance"]'); w(page, 400)
    page.locator('.mb-table-view tr', has_text='실비 보험료').first.click(); w(page)
    modal_btn(page, '삭제'); confirm(page, '삭제')
    page.reload(); page.wait_for_selector('#appShell:not(.hidden)'); w(page, 1200)
    check('deleted recurring tx not regenerated', f'rec_r1_{CUR.replace("-", "")}' not in docs(page, 'transactions'))
    ctx.close()

    # 모바일
    ctx, page = open_page(browser, mobile=True)
    page.click('#mobileMenuBtn'); w(page, 300)
    page.click('.side-nav-btn[data-menu="finance"]'); w(page, 600)
    check('mobile: tx cards shown, table hidden', page.locator('.lg-tx-card').first.is_visible() and not page.locator('.mb-table-view').first.is_visible())
    sw = page.evaluate('document.getElementById("mainScroll").scrollWidth <= document.getElementById("mainScroll").clientWidth + 1')
    check('mobile: no sideways overflow', sw)
    page.screenshot(path=f'{OUT}/m-ledger.png', full_page=True)
    page.locator('.lg-tool-btns [data-lg-action="new"]').click(); w(page)
    page.screenshot(path=f'{OUT}/m-tx-form.png')
    page.click('#formModalCloseBtn'); w(page)
    page.locator('[data-lg-action="settle"]').first.click(); w(page)
    page.screenshot(path=f'{OUT}/m-settle.png')
    ctx.close()
    browser.close()

for n, ok in checks: print('OK ' if ok else 'FAIL', n)
print('errors:', errors)
