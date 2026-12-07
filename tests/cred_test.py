"""포스터 내역(경력·수상·자격증) 편집 테스트. usage: python3 -I cred_test.py <siteDir> <outDir> [prevSiteDir]  (prevSiteDir: 포스터 모양이 같은 이전 버전과 픽셀 비교할 때만)"""
import json, os, sys
from playwright.sync_api import sync_playwright

SITE, OUT = sys.argv[1], sys.argv[2]
PREV = sys.argv[3] if len(sys.argv) > 3 else None
FAKE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fake')
os.makedirs(OUT, exist_ok=True)
checks, errors = [], []
def check(n, ok): checks.append((n, bool(ok)))
def w(p, ms=400): p.wait_for_timeout(ms)
BASE = {'users/testuid/profile/main': {'id': 'main', 'displayName': '조현준', 'customTaskTypes': ['내업무A']}}

def open_ctx(b, site=SITE, seed=BASE, mobile=False, fail_from_start=False):
    ctx = b.new_context(viewport={'width': 390, 'height': 844} if mobile else {'width': 1400, 'height': 1000}, is_mobile=mobile, has_touch=mobile)
    extra = "localStorage.setItem('__fakeFailCol','profile');" if fail_from_start else ''
    ctx.add_init_script(f"if(!sessionStorage.__seeded){{localStorage.setItem('__fakefs', {json.dumps(json.dumps(seed))});{extra}sessionStorage.__seeded='1';}}")
    def handle(route):
        url = route.request.url
        if 'gstatic.com/firebasejs' in url: return route.fulfill(path=os.path.join(FAKE, url.rsplit('/', 1)[1]), content_type='application/javascript')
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
        page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
        page.on('console', lambda m: m.type == 'error' and 'ERR_FAILED' not in m.text and 'fake' not in m.text and 'svg' not in m.text.lower() and errors.append('console: ' + m.text))
    page.goto('http://test.local/index.html'); page.wait_for_selector('#appShell:not(.hidden)'); w(page, 800)
    return ctx, page

def open_promo(page):
    if page.is_visible('#mobileMenuBtn'): page.click('#mobileMenuBtn'); w(page)
    page.click('.side-nav-btn[data-menu="profile"]'); w(page); page.click('[data-pf-tab="promo"]'); w(page, 1800)

def poster(page): return page.evaluate("document.getElementById('promoPoster').toDataURL('image/png')")
def cred(page): return page.evaluate("window.__fakeStore()['users/testuid/profile/main']").get('posterCredentials')
def modal_btn(page, label): page.locator('#formModalActions button', has_text=label).first.click(); w(page, 700)
def toast(page): return page.inner_text('#toast')

with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    # 1) 처음 열기: 원문 → 초기 데이터로 옮김, 포스터는 이전 버전과 똑같음
    ctx, page = open_ctx(b); open_promo(page)
    first = poster(page)
    c = cred(page)
    check(f'migrated once: certs 2, careers 2, awards 4', c and len(c['certs']) == 2 and len(c['careers']) == 2 and len(c['awards']) == 4 and c['awards'][0]['medal'] == 'gold')
    check('customTaskTypes kept after migration', page.evaluate("window.__fakeStore()['users/testuid/profile/main']")['customTaskTypes'] == ['내업무A'])
    page.screenshot(path=f'{OUT}/before-edit.png')
    if PREV:
        pctx, ppage = open_ctx(b, site=PREV); open_promo(ppage)
        prev_img = poster(ppage); pctx.close()
        check('poster identical to previous version (pixel-for-pixel)', prev_img == first)
    # 2) 편집: 자격증 추가, 경력 수정, 수상 삭제(확인 창) + 추가
    page.click('[data-pf-action="promo-cred-edit"]'); w(page)
    check('editor shows 3 sections with counts', all(s in page.inner_text('#formModalBody') for s in ['학력·자격증 2/3', '경력 2/6', '수상 4/6']))
    page.click('[data-cred-add="certs"]'); w(page, 200)
    page.locator('[data-cred="certs"][data-i="2"]').fill('NSCA-CPT')
    check('certs at limit → add disabled', page.locator('[data-cred-add="certs"]').is_disabled())
    page.locator('[data-cred="careers"][data-i="1"]').fill('현) 2025. 12 ~ 에이드 송도 수석 코치')
    page.locator('[data-cred-del="awards"][data-i="3"]').click(); w(page)
    check('delete asks confirm', '이 항목을 삭제할까요' in page.inner_text('#modalTitle'))
    page.locator('#modalActions button', has_text='취소').click(); w(page)
    check('cancel keeps item', page.locator('[data-cred-award]').count() == 4)
    page.locator('[data-cred-del="awards"][data-i="3"]').click(); w(page)
    page.locator('#modalActions button', has_text='삭제').click(); w(page)
    check('confirm deletes item (in editor)', page.locator('[data-cred-award]').count() == 3)
    check('typed edits survive re-render', page.input_value('[data-cred="careers"][data-i="1"]') == '현) 2025. 12 ~ 에이드 송도 수석 코치' and page.input_value('[data-cred="certs"][data-i="2"]') == 'NSCA-CPT')
    page.click('[data-cred-add="awards"]'); w(page, 200)
    page.locator('[data-cred-award][data-i="0"] [data-aw="result"]').fill('-96 종합 은메달')
    modal_btn(page, '저장')
    check('award without event name → message', page.is_visible('#formModalBackdrop.open') and '대회 이름' in toast(page))
    page.locator('[data-cred-award][data-i="0"] [data-aw="medal"]').select_option('silver')
    page.locator('[data-cred-award][data-i="0"] [data-aw="event"]').fill('2027 전국 역도 대회')
    page.locator('[data-cred-award][data-i="0"] [data-aw="result"]').fill('-96 종합 은메달')
    page.screenshot(path=f'{OUT}/editor.png')
    modal_btn(page, '저장'); w(page, 1500)
    c = cred(page)
    check(f'saved: certs 3 (NSCA-CPT), career edited, awards 4 with new on top', c['certs'][-1] == 'NSCA-CPT' and c['careers'][1].endswith('수석 코치') and len(c['awards']) == 4 and c['awards'][0] == {'medal': 'silver', 'event': '2027 전국 역도 대회', 'result': '-96 종합 은메달'} and '2024' not in json.dumps(c['awards'], ensure_ascii=False))
    check(f'save toast ({toast(page)})', '저장했어요' in toast(page))
    edited = poster(page)
    check('poster redrawn with new content', edited != first)
    page.screenshot(path=f'{OUT}/after-edit.png')
    # 3) 새로고침 유지
    page.reload(); page.wait_for_selector('#appShell:not(.hidden)'); w(page, 800); open_promo(page)
    check('reload: poster same as after edit', poster(page) == edited)
    page.click('[data-pf-action="promo-cred-edit"]'); w(page)
    check('reload: editor shows saved values', page.input_value('[data-cred="certs"][data-i="2"]') == 'NSCA-CPT')
    # 4) 전부 지우기 → 빈 상태
    for k in ['awards', 'careers', 'certs']:
        while page.locator(f'[data-cred-del="{k}"]').count():
            page.locator(f'[data-cred-del="{k}"]').first.click(); w(page, 200)
            if page.is_visible('#modalBackdrop.open'): page.locator('#modalActions button', has_text='삭제').click(); w(page, 200)
    check('editor empty-state messages', page.inner_text('#formModalBody').count('아직 등록된') == 3)
    modal_btn(page, '저장'); w(page, 1500)
    check('card empty-state message after saving empty lists', '내역이 없어요' in page.inner_text('#pfRoot') and cred(page) == {'certs': [], 'careers': [], 'awards': []})
    page.screenshot(path=f'{OUT}/empty.png')
    # 5) 저장 실패
    page.evaluate("localStorage.setItem('__fakeFailCol','profile')")
    page.click('[data-pf-action="promo-cred-edit"]'); w(page)
    page.click('[data-cred-add="careers"]'); page.locator('[data-cred="careers"][data-i="0"]').fill('실패 테스트')
    modal_btn(page, '저장'); w(page, 800)
    check(f'save failure → error message ({toast(page)})', '저장하지 못했어요' in toast(page))
    page.evaluate("localStorage.removeItem('__fakeFailCol')")
    # 6) 로그아웃: 편집 버튼 없음
    page.click('#logoutBtn'); page.locator('#modalActions button', has_text='로그아웃').click(); page.wait_for_selector('#authScreen:not(.hidden)'); w(page)
    check('logged out: no edit button / poster data in page', page.locator('[data-pf-action="promo-cred-edit"]').count() == 0 and 'NSCA-CPT' not in page.content())
    ctx.close()
    # 7) 이미 편집된 내역은 다시 옮기지 않음
    seed = dict(BASE); seed['users/testuid/profile/main'] = {**BASE['users/testuid/profile/main'], 'posterCredentials': {'certs': ['내 자격증'], 'careers': [], 'awards': []}}
    ctx, page = open_ctx(b, seed=seed); open_promo(page)
    check('existing edited credentials not overwritten by migration', cred(page) == {'certs': ['내 자격증'], 'careers': [], 'awards': []})
    ctx.close()
    # 8) 불러오기 실패
    ctx, page = open_ctx(b, fail_from_start=True); open_promo(page)
    check('load failure → error message on poster card', '불러오지 못했어요' in page.inner_text('#pfRoot'))
    ctx.close()
    # 9) 모바일
    ctx, page = open_ctx(b, mobile=True); open_promo(page)
    page.click('[data-pf-action="promo-cred-edit"]'); w(page)
    page.screenshot(path=f'{OUT}/m-editor.png')
    ov = page.evaluate("(() => { const m = document.querySelector('#formModalBody'); return m.scrollWidth <= m.clientWidth + 1; })()")
    page.click('#formModalCloseBtn'); w(page)
    ok = page.evaluate('document.getElementById("mainScroll").scrollWidth <= document.getElementById("mainScroll").clientWidth + 1')
    check('mobile: editor and poster area do not overflow', ov and ok)
    page.screenshot(path=f'{OUT}/m-poster.png')
    ctx.close(); b.close()
for n, ok in checks: print('OK ' if ok else 'FAIL', n)
print('errors:', errors)
