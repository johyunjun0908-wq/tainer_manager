"""6단계 내 정보 테스트 (가짜 Firebase). usage: python3 -I profile_test.py <siteDir> <outDir>"""
import json, os, sys, datetime, base64, io
from playwright.sync_api import sync_playwright
from PIL import Image

SITE, OUT = sys.argv[1], sys.argv[2]
FAKE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fake')
os.makedirs(OUT, exist_ok=True)
TODAY = datetime.date.today()
D = lambda n: (TODAY + datetime.timedelta(days=n)).isoformat()
T = TODAY.isoformat()
P = lambda c, i: f'users/testuid/{c}/{i}'

# 큰 테스트 사진 (1200x800)
img = Image.new('RGB', (1200, 800), (47, 118, 104))
for x in range(0, 1200, 40):
    for y in range(0, 800, 40):
        if (x + y) // 40 % 2: img.paste((156, 232, 44), (x, y, x + 40, y + 40))
PHOTO = os.path.join(OUT, 'big_photo.png'); img.save(PHOTO)

SEED = {
    P('profile', 'main'): {'id': 'main', 'displayName': '조현준', 'roleTitle': '트레이너', 'customTaskTypes': ['내업무A']},
    P('certificates', 'c1'): {'id': 'c1', 'name': '생활스포츠지도사 2급', 'issuer': '국민체육진흥공단', 'acquiredDate': '2022-03-01', 'expiryDate': D(10)},
    P('certificates', 'c2'): {'id': 'c2', 'name': 'CPR 수료', 'issuer': '대한적십자사', 'acquiredDate': '2024-01-01', 'expiryDate': D(-5)},
    P('certificates', 'c3'): {'id': 'c3', 'name': '역도 지도자', 'issuer': '대한역도연맹', 'acquiredDate': '2021-05-01', 'expiryDate': ''},
    P('prRecords', 'r1'): {'id': 'r1', 'name': '스내치', 'weight': 100, 'reps': 1, 'date': '2026-06-01'},
    P('prRecords', 'r2'): {'id': 'r2', 'name': '스내치', 'weight': 105, 'reps': 1, 'date': '2026-09-01', 'memo': '대회 https://youtu.be/abc'},
    P('prRecords', 'r3'): {'id': 'r3', 'name': '클린앤저크', 'weight': 130, 'reps': 1, 'date': '2026-08-01'},
    P('prRecords', 'r4'): {'id': 'r4', 'name': '백스쿼트', 'weight': 180, 'reps': 1, 'date': '2026-07-01'},
    P('bodyRecords', 'b1'): {'id': 'b1', 'date': D(-20), 'weight': 82.5, 'bodyFatPercent': 15, 'skeletalMuscle': 40},
    P('bodyRecords', 'b2'): {'id': 'b2', 'date': D(-2), 'weight': 81.2, 'bodyFatPercent': 14.2, 'skeletalMuscle': 40.4},
    P('bodyRecords', 'b0'): {'id': 'b0', 'date': D(-160), 'weight': 85, 'bodyFatPercent': 17, 'skeletalMuscle': 39},
    P('workoutData', 'main'): {'id': 'main', 'logs': {T: {'completed': False, 'note': '', 'warmupDone': {}, 'cooldownDone': {}, 'exercises': {'back_squat': {'weight': 190, 'setsChecked': [True, False, False]}, 'snatch_complex': {'weight': 120, 'setsChecked': [True]}}}}},
}

checks, errors = [], []
def check(name, ok): checks.append((name, bool(ok)))

def open_page(browser, mobile=False):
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
    page.wait_for_timeout(600)
    return ctx, page

def st(page): return page.evaluate('window.__fakeStore()')
def docs(page, c): return {k.split('/')[-1]: v for k, v in st(page).items() if f'/{c}/' in k}
def w(page, ms=300): page.wait_for_timeout(ms)
def modal_btn(page, label): page.locator('#formModalActions button', has_text=label).first.click(); w(page, 600)
def confirm(page, label): page.locator('#modalActions button', has_text=label).first.click(); w(page, 700)
def toast(page): return page.inner_text('#toast')
def root(page): return page.inner_text('#pfRoot')
def tab(page, k): page.click(f'[data-pf-tab="{k}"]'); w(page)

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx, page = open_page(browser)
    # PR 갱신 제안 (운동 메뉴 기록: 백스쿼트 190 > 180)
    w(page, 1800)
    check('PR prompt shown for workout record', page.is_visible('#modalBackdrop.open') and 'PR 갱신할까요' in page.inner_text('#modalTitle') and '백스쿼트 190kg' in page.inner_text('#modalDesc'))
    check('complex not matched (스내치 콤플렉스 ≠ 스내치)', '스내치' not in page.inner_text('#modalDesc').split('백스쿼트')[0].split('\n', 1)[-1] or '스내치 120' not in page.inner_text('#modalDesc'))
    page.screenshot(path=f'{OUT}/pr-prompt.png')
    confirm(page, 'PR 등록')
    bs = [v for v in docs(page, 'prRecords').values() if v.get('name') == '백스쿼트' and v.get('weight') == 190]
    check('PR from workout registered (10RM, source workout)', bs and bs[0]['reps'] == 10 and bs[0]['source'] == 'workout' and bs[0]['date'] == T)

    page.click('.side-nav-btn[data-menu="profile"]'); w(page, 500)
    r = root(page)
    check('cert alert banner lists soon + expired', '자격증 만료 알림' in r and '생활스포츠지도사' in r and 'CPR' in r and '역도 지도자' not in r.split('자격증 만료 알림')[1].split('프로필')[0])
    check('profile shows name', '조현준' in r)
    # 프로필 수정 + 사진
    page.click('[data-pf-action="edit-profile"]'); w(page)
    page.set_input_files('#pfPhotoInput', PHOTO); w(page, 800)
    check('photo preview shown', page.locator('#pfPhotoPreview img').count() == 1)
    page.fill('#pfPhone', '010-1234-5678'); page.fill('#pfSpecialties', '역도, 체형 교정, 다이어트'); page.fill('#pfBio', '역도 전문 트레이너입니다.')
    page.locator('#pfCareers [data-cr="from"]').first.fill('2020-03'); page.locator('#pfCareers [data-cr="to"]').first.fill('2023-02')
    page.locator('#pfCareers [data-cr="workplace"]').first.fill('A짐'); page.locator('#pfCareers [data-cr="content"]').first.fill('PT 담당')
    page.click('#pfAddCareer'); w(page, 100)
    page.locator('#pfCareers [data-cr="from"]').nth(1).fill('2023-03'); page.locator('#pfCareers [data-cr="workplace"]').nth(1).fill('B박스')
    page.screenshot(path=f'{OUT}/profile-form.png')
    modal_btn(page, '저장'); w(page, 400)
    prof = docs(page, 'profile')['main']
    photo = prof.get('photo', '')
    raw = base64.b64decode(photo.split(',', 1)[1]) if photo.startswith('data:image/jpeg') else b''
    dims = Image.open(io.BytesIO(raw)).size if raw else None
    check(f'photo resized to JPEG {dims}, {len(photo)//1024}KB (< 80KB)', dims == (320, 320) and len(photo) < 80 * 1024)
    check('customTaskTypes preserved', prof.get('customTaskTypes') == ['내업무A'])
    check('careers saved newest first, phone, specialties', len(prof['careers']) == 2 and prof['careers'][0]['workplace'] == 'B박스' and prof['phone'] == '010-1234-5678')
    r = root(page)
    check('profile view: specialties chips, careers, current', '체형 교정' in r and '2023.03 ~ 현재' in r and '2020.03 ~ 2023.02' in r and page.locator('.pf-hero img.pf-photo').count() == 1)
    page.screenshot(path=f'{OUT}/profile.png')
    # 근무지 메뉴가 업무 종류를 추가해도 사진·경력 유지 (wpData.profile 동기화)
    page.click('.side-nav-btn[data-menu="workplaces"]'); w(page, 300)
    page.click('#wpTabs [data-wp-tab="timetable"]'); w(page, 300)
    has_new_shift = page.locator('#view-workplaces [data-wp-action="new-shift"]:visible').count()
    page.click('.side-nav-btn[data-menu="profile"]'); w(page, 300)

    # 자격증
    tab(page, 'certs')
    t = root(page)
    check('cert statuses: D-10, 만료됨, 만료일 없음', 'D-10' in t and '만료됨' in t and '만료일 없음' in t)
    page.click('[data-pf-action="new-cert"]'); w(page)
    page.fill('#ctName', 'NSCA-CPT'); page.fill('#ctAcq', '2025-01-01'); page.fill('#ctExp', '2024-12-31')
    modal_btn(page, '추가')
    check('expiry before acquired rejected', page.is_visible('#formModalBackdrop.open') and '만료일' in toast(page))
    page.fill('#ctExp', D(400)); modal_btn(page, '추가')
    check('cert added (유효)', any(v['name'] == 'NSCA-CPT' for v in docs(page, 'certificates').values()) and '유효' in root(page))
    page.locator('[data-pf-cert="c3"]').click(); w(page); modal_btn(page, '삭제')
    check('cert delete confirm', '자격증을 삭제할까요' in page.inner_text('#modalTitle'))
    confirm(page, '삭제')
    check('cert deleted', 'c3' not in docs(page, 'certificates'))
    page.screenshot(path=f'{OUT}/certs.png')

    # PR
    tab(page, 'pr')
    t = root(page)
    check(f'total 235kg (105+130)', '235kg' in t and '스내치 105kg + 클린앤저크 130kg' in t)
    card = page.locator('[data-pf-pr="스내치"]').inner_text()
    check(f'snatch card 105kg, ▲5kg ({card!r})', '105kg' in card and '▲ 5kg' in card)
    bc = page.locator('[data-pf-pr="백스쿼트"]').inner_text(); check(f'backsquat card = heaviest 190kg with 10RM tag, ▲10kg ({bc!r})', '190kg' in bc and '10RM' in bc and '▲ 10kg' in bc)
    check('10 default PR exercises', page.locator('.pf-pr-card').count() == 10)
    page.screenshot(path=f'{OUT}/pr.png')
    page.locator('[data-pf-pr="스내치"]').click(); w(page, 400)
    d = page.inner_text('#formModalBody')
    check('detail: history + chart + PR 갱신 badges + link', page.locator('#formModalBody .mb-chart svg').count() == 1 and d.count('PR 갱신') >= 2 and page.locator('#formModalBody a[href="https://youtu.be/abc"]').count() == 1)
    page.screenshot(path=f'{OUT}/pr-detail.png')
    modal_btn(page, '+ 기록 추가')
    check('add form preselects exercise', page.input_value('#prName') == '스내치')
    page.select_option('#prName', '클린앤저크'); page.fill('#prWeight', '135'); page.fill('#prMemo', '연습 https://youtu.be/xyz')
    modal_btn(page, '기록'); w(page, 300)
    check(f'new PR toast ({toast(page)})', '새 PR' in toast(page))
    check('total updates to 240kg', '240kg' in root(page))
    page.click('[data-pf-action="new-pr"]'); w(page)
    page.fill('#prWeight', '-5'); modal_btn(page, '기록')
    check('negative weight rejected', page.is_visible('#formModalBackdrop.open') and '0보다' in toast(page))
    page.select_option('#prReps', 'other'); w(page, 100)
    check('custom RM input appears', page.is_visible('#prRepsOther'))
    page.click('#formModalCloseBtn'); w(page)
    # 종목 관리
    page.click('[data-pf-action="pr-exercises"]'); w(page)
    page.fill('#prExNew', '파워 스내치'); page.click('#prExAdd'); w(page, 500)
    idx = docs(page, 'profile')['main']['prExercises'].index('벤치프레스')
    page.locator(f'[data-ex-del="{idx}"]').click(); w(page); confirm(page, '빼기'); w(page, 400)
    prof = docs(page, 'profile')['main']
    check('exercise added/removed, customTaskTypes & photo kept', '파워 스내치' in prof['prExercises'] and '벤치프레스' not in prof['prExercises'] and prof['customTaskTypes'] == ['내업무A'] and prof['photo'].startswith('data:image/jpeg'))
    check('total lifts locked', page.locator('#formModalBody .lg-lock').count() == 2)
    page.click('#formModalCloseBtn'); w(page)

    # 신체 기록
    tab(page, 'body')
    t = root(page)
    check('body: recent 2 shown, old not, latest 81.2kg', '81.2kg' in t and '82.5kg' in t and '85kg' not in t and page.locator('#pfRoot .mb-chart svg').count() == 1)
    page.click('[data-pf-metric="bodyFatPercent"]'); w(page)
    check('metric switch -0.8%', '-0.8%' in root(page))
    page.click('[data-pf-action="new-body"]'); w(page)
    page.fill('#bdWeight', '80.8'); page.fill('#bdFat', '13.9'); modal_btn(page, '저장')
    check('body record added', any(v.get('weight') == 80.8 for v in docs(page, 'bodyRecords').values()))
    page.click('[data-pf-action="body-earlier"]'); w(page, 300); page.click('[data-pf-action="body-earlier"]'); w(page, 500)
    check('load earlier shows old record (85kg)', '85kg' in root(page))
    page.locator('[data-pf-body="b1"]').click(); w(page); modal_btn(page, '삭제'); confirm(page, '삭제')
    check('body record deleted with confirm', 'b1' not in docs(page, 'bodyRecords'))
    page.screenshot(path=f'{OUT}/body.png')

    # 데이터 관리
    tab(page, 'data')
    t = root(page)
    check('data tab lists new collections', all(x in t for x in ['자격증', 'PR 기록', '내 신체 기록', '프로필']))
    page.click('[data-pf-action="backup"]'); w(page)
    with page.expect_download() as dl:
        page.click('#bkDownloadBtn')
    path = f'{OUT}/backup.json'; dl.value.save_as(path)
    cols = json.load(open(path, encoding='utf8'))['collections']
    check('backup has certificates/prRecords/bodyRecords/profile(photo)', len(cols['certificates']) == 3 and len(cols['prRecords']) >= 6 and len(cols['bodyRecords']) >= 3 and cols['profile'][0]['photo'].startswith('data:image/jpeg'))
    page.click('#formModalActions button:has-text("닫기")'); w(page)
    page.screenshot(path=f'{OUT}/data.png')

    # 새로고침 → PR 제안 다시 안 뜸
    page.reload(); page.wait_for_selector('#appShell:not(.hidden)'); w(page, 2200)
    check('PR prompt not shown again after reload', not page.is_visible('#modalBackdrop.open'))
    ctx.close()

    # 모바일
    ctx, page = open_page(browser, mobile=True)
    w(page, 1800)
    if page.is_visible('#modalBackdrop.open'): confirm(page, '나중에')
    page.click('#mobileMenuBtn'); w(page, 300)
    page.click('.side-nav-btn[data-menu="profile"]'); w(page, 500)
    page.screenshot(path=f'{OUT}/m-profile.png')
    tab(page, 'pr'); page.screenshot(path=f'{OUT}/m-pr.png')
    check('mobile PR grid 2 columns', page.evaluate("getComputedStyle(document.querySelector('.pf-pr-grid')).gridTemplateColumns.split(' ').length") == 2)
    page.click('[data-pf-action="new-pr"]'); w(page); page.screenshot(path=f'{OUT}/m-pr-form.png'); page.click('#formModalCloseBtn'); w(page)
    tab(page, 'profile'); page.click('[data-pf-action="edit-profile"]'); w(page); page.screenshot(path=f'{OUT}/m-profile-form.png'); page.click('#formModalCloseBtn'); w(page)
    tab(page, 'certs'); page.screenshot(path=f'{OUT}/m-certs.png')
    sw = page.evaluate('document.getElementById("mainScroll").scrollWidth <= document.getElementById("mainScroll").clientWidth + 1')
    check('mobile: no sideways overflow', sw)
    ctx.close()
    browser.close()

for n, ok in checks: print('OK ' if ok else 'FAIL', n)
print('errors:', errors)
