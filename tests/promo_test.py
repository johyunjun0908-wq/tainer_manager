"""내 정보 → 홍보 프로필 탭 테스트 (가짜 Firebase). usage: python3 -I promo_test.py <siteDir> <outDir>"""
import json, os, sys
from playwright.sync_api import sync_playwright
from PIL import Image

SITE, OUT = sys.argv[1], sys.argv[2]
FAKE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fake')
os.makedirs(OUT, exist_ok=True)
P = lambda c, i: f'users/testuid/{c}/{i}'

img = Image.new('RGB', (900, 1200), (60, 70, 66))
for y in range(0, 1200, 60): img.paste((47 + y // 20, 118, 104), (0, y, 900, y + 30))
PHOTO = os.path.join(OUT, 'poster_photo.png'); img.save(PHOTO)

SEED = {P('profile', 'main'): {'id': 'main', 'displayName': '조현준', 'roleTitle': '트레이너', 'customTaskTypes': ['내업무A']}}

# 원문 경력·수상 내역 (한 글자도 달라지면 안 됨)
ORIGINAL = [
    '인천대학교 운동건강학부 PT 전공',
    '현) 2024. 05 ~ 팀크루즈 주안 역도 코치',
    '현) 2025. 12 ~ 에이드 송도 코치',
    '생활 체육 지도자 2급 보디빌딩',
    '2024 고성 전국 생활 체육 역도 대회 -89 종합 동메달',
    '2025 고성 전국 생활 체육 역도 대회 -89 종합 동메달',
    '2026 경기도의장배 역도 대회 -110 인상 금/용상 은/종합 금메달',
    '2026 고성 전국 생활 체육 역도 대회 -95 인상/용상/종합 은메달',
]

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
def prof(page): return {k.split('/')[-1]: v for k, v in st(page).items() if '/profile/' in k}['main']
def w(page, ms=300): page.wait_for_timeout(ms)
def modal_btn(page, label): page.locator('#formModalActions button', has_text=label).first.click(); w(page, 600)

def goto_promo(page, mobile=False):
    if mobile: page.click('#mobileMenuBtn'); w(page)
    page.click('.side-nav-btn[data-menu="profile"]'); w(page, 500)
    page.click('[data-pf-tab="promo"]'); w(page, 1500)

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx, page = open_page(browser)
    goto_promo(page)
    insta = page.inner_text('[data-promo-text="insta"]'); blog = page.inner_text('[data-promo-text="blog"]')
    for line in ORIGINAL:
        check(f'insta has: {line}', line in insta)
        check(f'blog has: {line}', line in blog)
    order = [blog.index(k) for k in ['■ 학력 · 자격', '■ 현재 경력', '■ 수상 내역']]
    check('blog order: 소개 → 학력·자격 → 현재 경력 → 수상', blog.index('안녕하세요') < order[0] < order[1] < order[2])
    import re
    for name, pat in [('가격', r'\d+\s*(만\s*)?원'), ('후기', '후기'), ('연락처', r'010|\d{2,3}-\d{3,4}-\d{4}'), ('계정·주소', r'@|https?://')]:
        check(f'no invented/sensitive text ({name})', not re.search(pat, insta) and not re.search(pat, blog))
    check('poster drawn', page.evaluate("document.getElementById('promoPoster').dataset.ready") == '1')
    page.screenshot(path=f'{OUT}/promo_pc.png', full_page=True)
    page.locator('#promoPoster').screenshot(path=f'{OUT}/poster_noPhoto.png')

    # 사진 고르기 → 다시 그림, 저장 안 됨
    page.set_input_files('#promoPhotoInput', PHOTO); w(page, 1200)
    with page.expect_download() as dl:
        page.click('[data-pf-action="promo-download"]')
    path = f'{OUT}/poster.png'; dl.value.save_as(path)
    im = Image.open(path)
    check(f'poster PNG 1080x1350 ({im.size})', im.size == (1080, 1350))
    check('poster photo not saved to profile', not prof(page).get('photo'))

    # 복사
    page.click('[data-pf-action="promo-copy-insta"]'); w(page)
    check('copy toast', '복사' in page.inner_text('#toast'))

    # 공유 (PC: 공유 창 없음 → 링크 복사)
    page.evaluate("""navigator.share = undefined; window.__copied = null;
      const orig = document.execCommand.bind(document);
      document.execCommand = (c) => { window.__copied = document.activeElement && document.activeElement.value; return orig(c); }; 0""")
    page.click('[data-pf-action="promo-share"]'); w(page, 500)
    check(f'PC share → link copied toast ({page.inner_text("#toast")})', '링크가 복사되었습니다' in page.inner_text('#toast'))
    check('copied text = page url', page.evaluate('window.__copied') == page.url)
    # 복사 실패 → 오류 안내
    page.evaluate("document.execCommand = () => false; 0")
    page.click('[data-pf-action="promo-share"]'); w(page, 500)
    check(f'copy fail → error toast ({page.inner_text("#toast")})', '복사하지 못했어요' in page.inner_text('#toast'))
    # 공유 창 있는 환경 (휴대폰 흉내)
    page.evaluate("""window.__shared = null;
      navigator.canShare = (d) => !!(d && d.files);
      navigator.share = (d) => { window.__shared = { title: d.title, url: d.url, files: (d.files || []).map(f => [f.name, f.type, f.size]) }; return Promise.resolve(); }; 0""")
    page.click('[data-pf-action="promo-share"]'); w(page, 500)
    sh = page.evaluate('window.__shared')
    check(f'Web Share called with page url/title + poster PNG ({sh})', sh and sh['url'] == page.url and sh['title'] == page.title() and sh['files'] and sh['files'][0][1] == 'image/png' and sh['files'][0][2] > 10000)
    page.evaluate("navigator.share = () => Promise.reject(Object.assign(new Error('c'), {name: 'AbortError'})); document.getElementById('toast').textContent = ''")
    page.click('[data-pf-action="promo-share"]'); w(page, 500)
    check('share cancelled → no error toast', '복사' not in page.inner_text('#toast'))
    page.reload(); page.wait_for_selector('#appShell:not(.hidden)'); w(page, 600); goto_promo(page)

    # 비워서 저장 → 빈 상태 안내, 다른 값 유지
    page.locator('[data-pf-action="promo-edit"]').first.click(); w(page)
    page.fill('#promoInstaInput', ''); modal_btn(page, '저장'); w(page, 500)
    check('empty insta → 안내 문구', page.locator('[data-promo-empty="insta"]').count() == 1 and '비어 있어요' in page.inner_text('[data-promo-empty="insta"]'))
    check('insta copy button disabled', page.locator('[data-pf-action="promo-copy-insta"]').is_disabled())
    pr = prof(page)
    check('saved promoInsta empty, customTaskTypes kept', pr.get('promoInsta') == '' and pr['customTaskTypes'] == ['내업무A'] and pr['displayName'] == '조현준')
    page.screenshot(path=f'{OUT}/promo_empty.png', full_page=True)

    # 기본 문구 불러오기
    page.locator('[data-pf-action="promo-edit"]').first.click(); w(page)
    modal_btn(page, '기본 문구 불러오기'); modal_btn(page, '저장'); w(page, 500)
    check('default restored', ORIGINAL[6] in page.inner_text('[data-promo-text="insta"]'))

    # 새로고침 후 유지 + 프로필 수정해도 문구 유지
    page.locator('[data-pf-action="promo-edit"]').first.click(); w(page)
    page.fill('#promoBlogInput', '테스트 블로그'); modal_btn(page, '저장')
    page.reload(); page.wait_for_selector('#appShell:not(.hidden)'); w(page, 600); goto_promo(page)
    check('blog persisted after reload', '테스트 블로그' in page.inner_text('[data-promo-text="blog"]'))
    page.click('[data-pf-tab="profile"]'); w(page); page.click('[data-pf-action="edit-profile"]'); w(page); modal_btn(page, '저장')
    check('profile edit keeps promoBlog', prof(page).get('promoBlog') == '테스트 블로그')
    ctx.close()

    # 모바일
    ctx, page = open_page(browser, mobile=True)
    w(page, 1000)
    goto_promo(page, mobile=True)
    sw = page.evaluate('document.getElementById("mainScroll").scrollWidth <= document.getElementById("mainScroll").clientWidth + 1')
    check('mobile: no sideways overflow', sw)
    box = page.locator('#promoPoster').bounding_box()
    check(f'mobile: poster fits ({box})', box and box['width'] <= 390 and box['width'] > 250)
    page.screenshot(path=f'{OUT}/promo_mobile.png', full_page=True)
    ctx.close()
    browser.close()

bad = [c for c in checks if not c[1]]
for n, ok in checks: print(('PASS ' if ok else 'FAIL ') + n)
for e in errors: print('ERROR', e)
print(f'{len(checks) - len(bad)}/{len(checks)} passed, {len(errors)} errors')
sys.exit(1 if bad or errors else 0)
