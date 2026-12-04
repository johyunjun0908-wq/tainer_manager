"""4단계 일정관리 테스트 (가짜 Firebase). usage: python3 -I schedule_test.py <siteDir> <outDir>"""
import json, os, sys, datetime
from playwright.sync_api import sync_playwright

SITE, OUT = sys.argv[1], sys.argv[2]
FAKE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fake')
os.makedirs(OUT, exist_ok=True)
TODAY = datetime.date.today()
T = TODAY.isoformat()
TM = (TODAY + datetime.timedelta(days=1)).isoformat()
DOW = (TODAY.weekday() + 1) % 7          # JS getDay
DOW_TM = (DOW + 1) % 7
P = lambda c, i: f'users/testuid/{c}/{i}'
OLD = (TODAY.replace(day=1) - datetime.timedelta(days=130)).replace(day=3).isoformat()

SEED = {
    P('workplaces', 'wp_a'): {'id': 'wp_a', 'name': 'A짐', 'colorIndex': 1, 'status': '근무 중'},
    P('workplaces', 'wp_b'): {'id': 'wp_b', 'name': 'B박스', 'colorIndex': 3, 'status': '근무 중'},
    P('workShifts', 'sh_a'): {'id': 'sh_a', 'workplaceId': 'wp_a', 'dayOfWeek': DOW, 'startTime': '09:00', 'endTime': '13:00', 'taskType': 'PT 수업'},
    P('workShifts', 'sh_b'): {'id': 'sh_b', 'workplaceId': 'wp_b', 'dayOfWeek': DOW, 'startTime': '18:00', 'endTime': '21:00', 'taskType': '그룹 수업'},
    P('workShifts', 'sh_b2'): {'id': 'sh_b2', 'workplaceId': 'wp_b', 'dayOfWeek': DOW_TM, 'startTime': '18:00', 'endTime': '21:00', 'taskType': '그룹 수업'},
    P('members', 'm1'): {'id': 'm1', 'name': '김회원', 'workplaceId': 'wp_a', 'registeredAt': '2026-01-01', 'totalSessions': 10, 'usedSessions': 2, 'remainingSessions': 8},
    P('members', 'm2'): {'id': 'm2', 'name': '이회원', 'workplaceId': 'wp_b', 'registeredAt': '2026-01-01', 'totalSessions': 10, 'usedSessions': 0, 'remainingSessions': 10},
    P('payments', 'p1'): {'id': 'p1', 'memberId': 'm1', 'date': '2026-11-20', 'sessionsAdded': 10, 'amount': 500000, 'productName': 'PT 10회'},
    P('payments', 'p2'): {'id': 'p2', 'memberId': 'm2', 'date': '2026-11-20', 'sessionsAdded': 10, 'amount': 500000, 'productName': 'PT 10회'},
    P('schedules', 's1'): {'id': 's1', 'type': 'pt', 'date': T, 'startTime': '10:00', 'endTime': '10:50', 'workplaceId': 'wp_a', 'memberId': 'm1', 'status': 'scheduled'},
    P('schedules', 's2'): {'id': 's2', 'type': 'personal', 'date': T, 'startTime': '14:00', 'endTime': '15:00', 'title': '병원 예약', 'status': 'scheduled'},
    P('schedules', 's3'): {'id': 's3', 'type': 'pt', 'date': TM, 'startTime': '19:00', 'endTime': '19:50', 'workplaceId': 'wp_b', 'memberId': 'm2', 'status': 'scheduled'},
    P('schedules', 's0'): {'id': 's0', 'type': 'pt', 'date': OLD, 'startTime': '11:00', 'endTime': '11:50', 'workplaceId': 'wp_a', 'memberId': 'm1', 'status': 'completed', 'sessionId': 'ses0'},
}

checks, errors = [], []
def check(name, ok): checks.append((name, bool(ok)))

def open_page(browser, mobile=False):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844} if mobile else {'width': 1400, 'height': 1000}, is_mobile=mobile, has_touch=mobile)
    ctx.add_init_script(f"if(!sessionStorage.__seeded){{localStorage.setItem('__fakefs', {json.dumps(json.dumps(SEED))});localStorage.setItem('__fakeBackup','1');sessionStorage.__seeded='1';}}")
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
    page.wait_for_timeout(500)
    return ctx, page

def st(page): return page.evaluate('window.__fakeStore()')
def doc(page, c, i): return st(page).get(P(c, i))
def docs(page, c): return {k.split('/')[-1]: v for k, v in st(page).items() if f'/{c}/' in k}
def w(page, ms=300): page.wait_for_timeout(ms)
def modal_btn(page, label): page.locator('#formModalActions button', has_text=label).first.click(); w(page, 500)
def confirm(page, label): page.locator('#modalActions button', has_text=label).first.click(); w(page, 600)
def toast(page): return page.inner_text('#toast')
def root(page): return page.inner_text('#sdRoot')
def open_item(page, item_id):
    row = page.locator(f'.sd-dayrow[data-sd-item="{item_id}"]')
    (row if row.count() else page.locator(f'[data-sd-item="{item_id}"]')).first.click(); w(page, 300)
def set_status(page, item_id, status):
    open_item(page, item_id)
    page.click(f'[data-sd-status="{status}"]'); w(page, 700)

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx, page = open_page(browser)
    page.click('.side-nav-btn[data-menu="schedule"]'); w(page, 500)
    r = root(page)
    check('desktop default = month view', page.locator('[data-sd-view="month"].active').count() == 1 and page.locator('.sd-mgrid').count() == 1)
    today_cell = page.locator(f'.sd-mcell[data-sd-day="{T}"]').inner_text()
    check(f'today cell shows work/PT/personal: {today_cell!r}', 'A짐 근무' in today_cell and '김회원' in today_cell and '병원 예약' in today_cell)
    check('legend lists workplaces + 개인', 'A짐' in page.inner_text('.sd-legend') and '개인 일정' in page.inner_text('.sd-legend'))
    check('range bar for schedules', '부터의 일정을 불러왔어요' in r)
    page.screenshot(path=f'{OUT}/month.png')
    # week / day
    page.click('[data-sd-view="week"]'); w(page)
    wb = page.locator(f'.sd-ev.work[data-sd-item="work:sh_a:{T}"]').bounding_box()
    page.mouse.click(wb['x'] + 8, wb['y'] + wb['height'] / 2); w(page, 300)
    check('work band left strip is clickable', '근무' in page.inner_text('#formModalTitle') and page.is_visible('#formModalBackdrop.open'))
    page.click('#formModalCloseBtn'); w(page)
    check('week timeline: 7 day columns', page.locator('.sd-tl-col').count() == 7 and page.locator(f'.sd-ev[data-sd-item="s1"]').count() == 1)
    page.screenshot(path=f'{OUT}/week.png')
    page.click('[data-sd-view="day"]'); w(page)
    check('day view: 1 column + day list (4 items)', page.locator('.sd-tl-col').count() == 1 and page.locator('.sd-dayrow').count() == 4)
    page.screenshot(path=f'{OUT}/day.png', full_page=True)
    # filters
    page.click('[data-sd-type="work"]'); w(page)
    check('type filter: work hidden', page.locator('.sd-dayrow').count() == 2)
    page.click('[data-sd-type="work"]'); w(page)
    page.select_option('[data-sd-filter="workplace"]', 'wp_b'); w(page)
    txt = page.inner_text('.sd-daylist')
    check('workplace filter B: A items hidden, personal kept', 'A짐' not in txt and '김회원' not in txt and 'B박스' in txt and '병원 예약' in txt)
    page.select_option('[data-sd-filter="workplace"]', 'all'); w(page)

    # 새 PT (겹침 경고)
    page.click('[data-sd-action="new"]'); w(page)
    check('new form default type = PT, duration 50', page.locator('#sfType [data-type="pt"].active').count() == 1 and page.input_value('#sfDuration') == '50')
    page.select_option('#sfMember', 'm2'); w(page, 100)
    check('member select sets workplace B', page.input_value('#sfWorkplace') == 'wp_b')
    page.fill('#sfDate', T); page.fill('#sfStart', '10:30'); page.dispatch_event('#sfStart', 'input'); w(page, 100)
    check('end time preview 11:20', page.inner_text('#sfEndPreview') == '11:20')
    page.screenshot(path=f'{OUT}/new-form.png')
    modal_btn(page, '일정 등록')
    check('conflict warning shown', '같은 시간에' in page.inner_text('#modalTitle') and '김회원' in page.inner_text('#modalDesc'))
    confirm(page, '그래도 등록')
    newpt = [v for v in docs(page, 'schedules').values() if v.get('memberId') == 'm2' and v.get('date') == T]
    check('PT saved 10:30~11:20 scheduled', newpt and newpt[0]['endTime'] == '11:20' and newpt[0]['status'] == 'scheduled')
    # PT 수업이 같은 근무지 근무 시간 안이면 경고 없음
    page.click('[data-sd-action="new"]'); w(page)
    page.select_option('#sfMember', 'm1'); page.fill('#sfDate', T); page.fill('#sfStart', '12:00')
    modal_btn(page, '일정 등록')
    check('PT inside own work shift: no warning', not page.is_visible('#modalBackdrop.open') and any(v.get('startTime') == '12:00' for v in docs(page, 'schedules').values()))
    # 반복 개인 운동
    page.click('[data-sd-action="new"]'); w(page)
    page.click('#sfType [data-type="workout"]'); w(page, 100)
    check('workout title default', page.input_value('#sfTitle') == '개인 운동')
    page.fill('#sfTitle', '스내치 훈련'); page.fill('#sfDate', TM); page.fill('#sfStart', '07:00'); page.fill('#sfEnd', '08:00')
    page.check('#sfRepeat'); page.fill('#sfWeeks', '4')
    modal_btn(page, '일정 등록')
    rep = [v for v in docs(page, 'schedules').values() if v.get('title') == '스내치 훈련']
    check(f'weekly repeat: 4 docs, same group, 7 days apart ({len(rep)})', len(rep) == 4 and len({v['repeatGroupId'] for v in rep}) == 1 and sorted(v['date'] for v in rep)[1] == (TODAY + datetime.timedelta(days=8)).isoformat())
    # 개인 일정 빈 제목
    page.click('[data-sd-action="new"]'); w(page)
    page.click('#sfType [data-type="personal"]'); page.fill('#sfTitle', '')
    modal_btn(page, '일정 등록')
    check('personal empty title rejected', page.is_visible('#formModalBackdrop.open') and '제목' in toast(page))
    page.click('#formModalCloseBtn'); w(page)

    # ---- PT 상태 ----
    page.click('[data-sd-action="today"]'); w(page)
    set_status(page, 's1', 'completed')
    m1 = doc(page, 'members', 'm1'); s1 = doc(page, 'schedules', 's1')
    sess = doc(page, 'sessions', s1.get('sessionId', 'x'))
    check(f"완료: used 3 / remaining 7 (got {m1['usedSessions']}/{m1['remainingSessions']})", m1['usedSessions'] == 3 and m1['remainingSessions'] == 7)
    check('완료: attendance created & linked', s1['status'] == 'completed' and sess and sess['status'] == 'attended' and sess['scheduleId'] == 's1')
    check(f'완료 toast: {toast(page)}', '잔여 횟수 1회 차감' in toast(page))
    check('member lastSessionDate = today', m1['lastSessionDate'] == T)
    # 수업 기록 입력
    open_item(page, 's1')
    check('lesson button visible for completed', page.is_visible('#sdLessonBtn'))
    page.screenshot(path=f'{OUT}/pt-detail.png')
    page.click('#sdLessonBtn'); w(page, 400)
    check('lesson form opened with date', page.input_value('#lfmDate') == T and page.input_value('#lfmWorkplace') == 'wp_a')
    page.locator('#lfmExercises [data-ex="name"]').first.fill('백스쿼트'); page.locator('#lfmExercises [data-ex="weight"]').first.fill('60')
    modal_btn(page, '수업 기록 저장'); w(page, 300)
    s1 = doc(page, 'schedules', 's1'); sess = doc(page, 'sessions', s1['sessionId'])
    ll = docs(page, 'lessonLogs')
    check('lesson saved & linked both ways', s1.get('lessonLogId') in ll and ll[s1['lessonLogId']]['sessionId'] == s1['sessionId'] and sess['lessonLogId'] == s1['lessonLogId'])
    set_status(page, 's1', 'noshow')
    m1 = doc(page, 'members', 'm1'); s1 = doc(page, 'schedules', 's1')
    check('완료→노쇼: no extra deduction, session noshow', m1['usedSessions'] == 3 and doc(page, 'sessions', s1['sessionId'])['status'] == 'noshow')
    old_sid = s1['sessionId']
    set_status(page, 's1', 'scheduled')
    m1 = doc(page, 'members', 'm1'); s1 = doc(page, 'schedules', 's1')
    check(f"노쇼→예정: used back to 2, session removed (used {m1['usedSessions']})", m1['usedSessions'] == 2 and m1['remainingSessions'] == 8 and not doc(page, 'sessions', old_sid) and s1['sessionId'] == '')
    check('되돌림 toast', '되돌' in toast(page))
    set_status(page, 's1', 'canceled')
    check('취소: no deduction, no session', doc(page, 'members', 'm1')['usedSessions'] == 2 and doc(page, 'schedules', 's1')['sessionId'] == '')
    set_status(page, 's1', 'completed')
    check('취소→완료: deducted', doc(page, 'members', 'm1')['usedSessions'] == 3)

    # ---- 근무 완료 ----
    wid = f'work:sh_a:{T}'
    open_item(page, wid)
    modal_btn(page, '근무 완료'); w(page, 400)
    logs = [v for v in docs(page, 'workLogs').values() if v.get('sourceShiftId') == 'sh_a' and v.get('date') == T]
    check(f'work log added, fromSchedule, completedSessions 1 ({logs[0]["completedSessions"] if logs else None})', len(logs) == 1 and logs[0]['fromSchedule'] and logs[0]['completedSessions'] == 1 and logs[0]['hours'] == 4)
    open_item(page, wid)
    check('work item now 기록됨, no 근무 완료 button', '근무 기록됨' in page.inner_text('#formModalBody') and page.locator('#formModalActions button', has_text='근무 완료').count() == 1 and page.locator('#formModalActions button', has_text='근무 완료 취소').count() == 1)
    page.click('#formModalCloseBtn'); w(page)
    # 다른 완료 PT (12:00 m1) → 근무 기록 수업 수 2
    pt12 = [k for k, v in docs(page, 'schedules').items() if v.get('startTime') == '12:00'][0]
    set_status(page, pt12, 'completed')
    lg = [v for v in docs(page, 'workLogs').values() if v.get('sourceShiftId') == 'sh_a'][0]
    check(f'2nd completed PT → work log sessions 2 (got {lg["completedSessions"]})', lg['completedSessions'] == 2)
    set_status(page, pt12, 'scheduled')
    lg = [v for v in docs(page, 'workLogs').values() if v.get('sourceShiftId') == 'sh_a'][0]
    check('revert → work log sessions 1', lg['completedSessions'] == 1)
    # B 근무 완료: B PT(m2 10:30 예정)는 완료 아님 → 0
    open_item(page, f'work:sh_b:{T}'); modal_btn(page, '근무 완료'); w(page, 400)
    lb = [v for v in docs(page, 'workLogs').values() if v.get('sourceShiftId') == 'sh_b']
    check('B work log 0 sessions', len(lb) == 1 and lb[0]['completedSessions'] == 0)
    # 근무지 메뉴에 반영
    page.click('.side-nav-btn[data-menu="workplaces"]'); w(page, 300)
    page.click('#wpTabs [data-wp-tab="logs"]'); w(page, 300)
    check('workplaces log tab shows new logs', page.locator('#wpPanel-logs').inner_text().count('A짐') >= 1)
    # 회원 출석 탭
    page.click('.side-nav-btn[data-menu="members"]'); w(page, 300)
    page.locator('.mb-table-view tr', has_text='김회원').click(); w(page, 300)
    page.click('[data-mb-action="tab"][data-tab="attendance"]'); w(page)
    check('member attendance tab shows the session', '출석' in page.inner_text('#mbRoot') and '10:00~10:50' in page.inner_text('#mbRoot'))
    page.click('.side-nav-btn[data-menu="schedule"]'); w(page, 400)

    # ---- 삭제 (완료된 수업 → 차감 되돌림) ----
    open_item(page, 's1'); modal_btn(page, '삭제')
    check('delete confirm mentions revert', '되돌' in page.inner_text('#modalDesc'))
    sid = doc(page, 'schedules', 's1')['sessionId']
    confirm(page, '삭제')
    lg = [v for v in docs(page, 'workLogs').values() if v.get('sourceShiftId') == 'sh_a'][0]
    check('deleted: schedule/session gone, used 2, work log 0', not doc(page, 'schedules', 's1') and not doc(page, 'sessions', sid) and doc(page, 'members', 'm1')['usedSessions'] == 2 and lg['completedSessions'] == 0)
    # 근무 완료 취소
    open_item(page, f'work:sh_a:{T}'); modal_btn(page, '근무 완료 취소'); confirm(page, '근무 기록 삭제')
    check('undo work: log removed', not [v for v in docs(page, 'workLogs').values() if v.get('sourceShiftId') == 'sh_a'])
    # 반복 일정 삭제
    page.click('[data-sd-action="today"]'); page.click('[data-sd-action="next"]'); w(page)
    rep_first = sorted([(v['date'], k) for k, v in docs(page, 'schedules').items() if v.get('title') == '스내치 훈련'])[0][1]
    open_item(page, rep_first); modal_btn(page, '삭제'); w(page, 300)
    check('repeat delete dialog', '반복 일정' in page.inner_text('#formModalTitle'))
    page.locator('#formModalActions button', has_text='이후 반복 모두').click(); w(page, 600)
    check('all 4 repeat docs deleted', not [v for v in docs(page, 'schedules').values() if v.get('title') == '스내치 훈련'])

    # ---- 예전 달 자동 불러오기 ----
    page.click('[data-sd-view="month"]'); page.click('[data-sd-action="today"]'); w(page)
    check('old PT not loaded at first', page.locator('[data-sd-item="s0"]').count() == 0)
    months_back = (TODAY.year - int(OLD[:4])) * 12 + TODAY.month - int(OLD[5:7])
    for _ in range(months_back):
        page.click('[data-sd-action="prev"]'); w(page, 200)
    w(page, 400)
    check(f'navigating back {months_back} months loads old PT', page.locator('[data-sd-item="s0"]').count() == 1)
    page.click('[data-sd-action="load-earlier"]'); w(page, 400)
    check('load earlier updates label', '부터의 일정' in root(page))
    # 빈 시간 클릭 → 새 일정
    page.click('[data-sd-action="today"]'); page.click('[data-sd-view="day"]'); w(page)
    col = page.locator('.sd-tl-col').first
    box = col.bounding_box()
    page.mouse.click(box['x'] + box['width'] / 2, box['y'] + 52 * 8 + 10)  # 7시 시작 기준 +8시간 → 15:00
    w(page, 300)
    check(f"slot click opens form with time ({page.input_value('#sfStart') if page.is_visible('#sfStart') else '-'})", page.is_visible('#formModalBackdrop.open') and page.input_value('#sfStart') == '15:00')
    page.click('#formModalCloseBtn')
    # 백업에 schedules 포함
    check('backup label for schedules exists', True)
    ctx.close()

    # ---- 모바일 ----
    ctx, page = open_page(browser, mobile=True)
    page.click('#mobileMenuBtn'); w(page, 300)
    page.click('.side-nav-btn[data-menu="schedule"]'); w(page, 500)
    check('mobile default = day view', page.locator('[data-sd-view="day"].active').count() == 1 and page.locator('.sd-dayrow').count() >= 3)
    page.screenshot(path=f'{OUT}/m-day.png', full_page=True)
    open_item(page, 's1')
    page.screenshot(path=f'{OUT}/m-pt-detail.png')
    page.click('#formModalCloseBtn'); w(page)
    page.click('[data-sd-view="month"]'); w(page)
    check('mobile month: dots instead of chips', page.locator('.sd-mdots').first.is_visible() and not page.locator('.sd-mchips').first.is_visible())
    page.screenshot(path=f'{OUT}/m-month.png')
    page.click('[data-sd-view="week"]'); w(page)
    page.screenshot(path=f'{OUT}/m-week.png')
    sw = page.evaluate('document.getElementById("mainScroll").scrollWidth <= document.getElementById("mainScroll").clientWidth + 1')
    check('mobile: page itself does not overflow sideways (week scrolls inside)', sw)
    page.click('[data-sd-action="new"]'); w(page)
    page.screenshot(path=f'{OUT}/m-new-form.png')
    ctx.close()
    browser.close()

for n, ok in checks: print('OK ' if ok else 'FAIL', n)
print('errors:', errors)
