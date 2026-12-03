"""홈 화면 앱(아이콘·매니페스트)·아이폰 안전 영역 테스트. usage: python3 -I pwa_test.py <siteDir> <outDir>
브라우저에서 env(safe-area-inset-*)를 흉내 낼 수 없어서, CSS 변수 --safe-* 에 아이폰 값을 넣어 확인한다."""
import json, os, sys
from playwright.sync_api import sync_playwright

SITE, OUT = sys.argv[1], sys.argv[2]
FAKE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fake')
os.makedirs(OUT, exist_ok=True)
checks, errors, served = [], [], {}
def check(name, ok): checks.append((name, bool(ok)))

def open_page(browser, vw, vh, safe, mobile=True):
    ctx = browser.new_context(viewport={'width': vw, 'height': vh}, is_mobile=mobile, has_touch=mobile, device_scale_factor=2)
    seed = {'users/testuid/members/m1': {'id': 'm1', 'name': '김회원', 'totalSessions': 10, 'usedSessions': 1, 'lastSessionDate': '2026-12-01'}}
    ctx.add_init_script(f"if(!sessionStorage.__seeded){{localStorage.setItem('__fakefs', {json.dumps(json.dumps(seed))});sessionStorage.__seeded='1';}}")
    css = ':root{' + ''.join(f'--safe-{k}:{v}px !important;' for k, v in safe.items()) + '}'
    ctx.add_init_script("document.addEventListener('DOMContentLoaded',()=>{const s=document.createElement('style');s.textContent=%s;document.head.appendChild(s);});" % json.dumps(css))
    def handle(route):
        url = route.request.url
        if 'gstatic.com/firebasejs' in url:
            return route.fulfill(path=os.path.join(FAKE, url.rsplit('/', 1)[1]), content_type='application/javascript')
        if url.startswith('http://test.local/'):
            rel = url[len('http://test.local/'):].split('?')[0] or 'index.html'
            fp = os.path.join(SITE, rel)
            served[rel] = os.path.exists(fp)
            if not os.path.exists(fp): return route.fulfill(status=404, body='')
            ct = {'html': 'text/html', 'css': 'text/css', 'json': 'application/manifest+json', 'png': 'image/png'}.get(fp.rsplit('.', 1)[1], 'application/javascript')
            return route.fulfill(path=fp, content_type=ct)
        return route.abort()
    ctx.route('**/*', handle)
    page = ctx.new_page()
    page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
    page.on('console', lambda m: m.type == 'error' and 'ERR_FAILED' not in m.text and errors.append('console: ' + m.text))
    page.goto('http://test.local/index.html')
    page.wait_for_selector('#appShell:not(.hidden)')
    page.wait_for_timeout(600)
    return ctx, page

def rect(page, sel):
    return page.evaluate("s => { const r = document.querySelector(s).getBoundingClientRect(); return {top:r.top, bottom:r.bottom, left:r.left, right:r.right, w:r.width, h:r.height}; }", sel)

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])

    # ---- 1. 아이콘·매니페스트 ----
    ctx, page = open_page(browser, 390, 844, {'top': 0, 'bottom': 0, 'left': 0, 'right': 0})
    head = page.evaluate("""() => ({
      touch: document.querySelector('link[rel=apple-touch-icon]')?.getAttribute('href'),
      sizes: document.querySelector('link[rel=apple-touch-icon]')?.getAttribute('sizes'),
      manifest: document.querySelector('link[rel=manifest]')?.getAttribute('href'),
      capable: document.querySelector('meta[name=apple-mobile-web-app-capable]')?.content,
      title: document.querySelector('meta[name=apple-mobile-web-app-title]')?.content,
      vp: document.querySelector('meta[name=viewport]')?.content })""")
    check(f'head links: {head}', head['touch'] == 'icons/apple-touch-icon.png' and head['sizes'] == '180x180' and head['manifest'] == 'manifest.json' and head['capable'] == 'yes' and head['title'] == '트레이너 매니저' and 'viewport-fit=cover' in head['vp'])
    man = page.evaluate("fetch('manifest.json').then(r=>r.json())")
    check('manifest: name, standalone, start_url', man['name'] == '트레이너 매니저' and man['display'] == 'standalone' and man['start_url'] == './')
    for ic in man['icons'] + [{'src': 'icons/apple-touch-icon.png', 'sizes': '180x180'}]:
        dims = page.evaluate("src => new Promise(r => { const i = new Image(); i.onload = () => r(i.naturalWidth + 'x' + i.naturalHeight); i.onerror = () => r('ERR'); i.src = src; })", ic['src'])
        check(f"icon {ic['src']} = {dims}", dims == ic['sizes'])
    ctx.close()

    # ---- 2. 세로 (노치 47 / 홈 바 34) ----
    SAFE_P = {'top': 47, 'bottom': 34, 'left': 0, 'right': 0}
    ctx, page = open_page(browser, 390, 844, SAFE_P)
    t = rect(page, '#topbarTitle'); hb = rect(page, '#mobileMenuBtn')
    check(f'portrait: topbar content below notch (title top {t["top"]:.0f}, menu btn top {hb["top"]:.0f})', t['top'] >= 47 and hb['top'] >= 47)
    page.screenshot(path=f'{OUT}/portrait-dashboard.png')
    page.click('#mobileMenuBtn'); page.wait_for_timeout(350)
    b = rect(page, '.sidebar-brand'); lo = rect(page, '#logoutBtn')
    check(f'portrait drawer: brand top {b["top"]:.0f} >= 47, logout bottom {lo["bottom"]:.0f} <= 810', b['top'] >= 47 and lo['bottom'] <= 844 - 34)
    page.screenshot(path=f'{OUT}/portrait-drawer.png')
    page.click('.side-nav-btn[data-menu="members"]'); page.wait_for_timeout(400)
    pad = page.evaluate("parseFloat(getComputedStyle(document.getElementById('mainScroll')).paddingBottom)")
    check(f'portrait: page bottom padding {pad}px >= 34+', pad >= 34 + 40)
    page.click('[data-mb-action="new-member"]'); page.wait_for_timeout(300)
    mb = rect(page, '.form-modal-box')
    check(f'portrait: form modal inside safe area ({mb["top"]:.0f}~{mb["bottom"]:.0f})', mb['top'] >= 47 and mb['bottom'] <= 844 - 34)
    page.screenshot(path=f'{OUT}/portrait-modal.png')
    page.click('#formModalCloseBtn')
    page.evaluate("document.getElementById('toast').textContent='테스트 알림';document.getElementById('toast').classList.add('show')"); page.wait_for_timeout(300)
    tr = rect(page, '#toast')
    check(f'portrait: toast above home bar (bottom {tr["bottom"]:.0f})', tr['bottom'] <= 844 - 34)
    # login screen
    page.click('#mobileMenuBtn'); page.wait_for_timeout(300)
    page.click('#logoutBtn'); page.locator('#modalActions button', has_text='로그아웃').click(); page.wait_for_timeout(500)
    ac = rect(page, '.auth-card')
    check(f'portrait: login card inside safe area ({ac["top"]:.0f}~{ac["bottom"]:.0f})', ac['top'] >= 47 and ac['bottom'] <= 844 - 34 + 1)
    page.screenshot(path=f'{OUT}/portrait-login.png')
    ctx.close()

    # ---- 3. 가로 (양옆 노치 47 / 홈 바 21) → 844px라 PC 레이아웃 ----
    SAFE_L = {'top': 0, 'bottom': 21, 'left': 47, 'right': 47}
    ctx, page = open_page(browser, 844, 390, SAFE_L)
    nav = rect(page, '.side-nav-btn[data-menu="dashboard"]'); sp = rect(page, '#saveStatusPill')
    check(f'landscape: sidebar menu clear of left notch (left {nav["left"]:.0f})', nav['left'] >= 47)
    check(f'landscape: top-right status clear of right notch (right {sp["right"]:.0f} <= 797)', sp['right'] <= 844 - 47)
    page.click('.side-nav-btn[data-menu="members"]'); page.wait_for_timeout(400)
    cr = rect(page, '#mbRoot')
    check(f'landscape: content clear of right notch (right {cr["right"]:.0f})', cr['right'] <= 844 - 47)
    lo = rect(page, '#logoutBtn')
    check(f'landscape: logout above home bar (bottom {lo["bottom"]:.0f} <= 369)', lo['bottom'] <= 390 - 21)
    page.screenshot(path=f'{OUT}/landscape.png')
    ctx.close()

    # ---- 4. 안전 영역 0 (PC)일 때 사이드바 폭 그대로 ----
    ctx, page = open_page(browser, 1400, 900, {}, mobile=False)
    w = rect(page, '#appSidebar')['w']
    check(f'desktop: sidebar width unchanged ({w})', abs(w - 240) < 1)
    page.click('#sidebarCollapseBtn'); page.wait_for_timeout(300)
    w2 = rect(page, '#appSidebar')['w']
    check(f'desktop: collapsed width unchanged ({w2})', abs(w2 - 76) < 1)
    ctx.close()
    browser.close()

for n, ok in checks: print('OK ' if ok else 'FAIL', n)
print('errors:', errors)
