"""인스타 포스터 사진 저장 테스트. usage: python3 -I poster_test.py <siteDir> <outDir> [failSave]"""
import json, os, sys
from playwright.sync_api import sync_playwright
from PIL import Image

SITE, OUT = sys.argv[1], sys.argv[2]
FAIL = len(sys.argv) > 3
FAKE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fake')
os.makedirs(OUT, exist_ok=True)
BLUE = os.path.join(OUT, 'blue.jpg')
import random
_im = Image.new('RGB', (3000, 4000), (20, 60, 230)); _px = _im.load()
random.seed(1)
for _y in range(0, 4000, 2):
    for _x in range(0, 3000, 2):
        if (_x // 300 + _y // 300) % 2: _px[_x, _y] = (random.randint(0, 60), random.randint(40, 90), random.randint(200, 255))
_im.save(BLUE, quality=95)
checks, errors, logs = [], [], []
def check(n, ok): checks.append((n, bool(ok)))
def w(p, ms=400): p.wait_for_timeout(ms)
SEED = {'users/testuid/profile/main': {'id': 'main', 'displayName': '조현준', 'customTaskTypes': ['내업무A']}}

with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 1400, 'height': 1000})
    extra = "localStorage.setItem('__fakeFailCol','profile');" if FAIL else ''
    ctx.add_init_script(f"if(!sessionStorage.__seeded){{localStorage.setItem('__fakefs', {json.dumps(json.dumps(SEED))});{extra}sessionStorage.__seeded='1';}}")
    def handle(route):
        url = route.request.url
        if 'gstatic.com/firebasejs' in url: return route.fulfill(path=os.path.join(FAKE, url.rsplit('/', 1)[1]), content_type='application/javascript')
        if url.startswith('http://test.local/'):
            rel = url[len('http://test.local/'):].split('?')[0] or 'index.html'
            fp = os.path.join(SITE, rel)
            if not os.path.exists(fp): return route.fulfill(status=404, body='')
            ct = {'html': 'text/html', 'css': 'text/css', 'json': 'application/json', 'png': 'image/png'}.get(fp.rsplit('.', 1)[1], 'application/javascript')
            return route.fulfill(path=fp, content_type=ct)
        return route.abort()
    ctx.route('**/*', handle)
    page = ctx.new_page()
    page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
    page.on('console', lambda m: (logs.append(m.type + ': ' + m.text), m.type == 'error' and 'ERR_FAILED' not in m.text and 'fake' not in m.text and errors.append('console: ' + m.text)))
    def open_promo():
        page.wait_for_selector('#appShell:not(.hidden)'); w(page, 800)
        page.click('.side-nav-btn[data-menu="profile"]'); w(page)
        page.click('[data-pf-tab="promo"]'); w(page, 1500)
    def photo_pixel():
        return page.evaluate("(() => { const c = document.getElementById('promoPoster'); const d = c.getContext('2d').getImageData(282, 342, 1, 1).data; return [d[0], d[1], d[2]]; })()")
    is_blue = lambda px: px[2] > 180 and px[0] < 80
    page.goto('http://test.local/index.html'); open_promo()
    page.set_input_files('#promoPhotoInput', BLUE); w(page, 2000)
    px1 = photo_pixel()
    check(f'after picking: poster shows chosen photo {px1}', is_blue(px1))
    t1 = page.inner_text('#toast')
    prof = page.evaluate("window.__fakeStore()['users/testuid/profile/main']")
    pp = prof.get('posterPhoto', '')
    check(f"saved to Firestore profile/main.posterPhoto ({len(pp)//1024}KB)", pp.startswith('data:image/jpeg') and len(pp) < 400 * 1024)
    check('customTaskTypes preserved', prof.get('customTaskTypes') == ['내업무A'])
    page.reload(); open_promo()
    px2 = photo_pixel()
    check(f'after reload: chosen photo still there {px2}', is_blue(px2))
    page.screenshot(path=f'{OUT}/poster{"_fail" if FAIL else ""}.png')
    print('TOAST after pick:', t1)
    if FAIL: print('TOAST later:', page.inner_text('#toast'))
    b.close()
for n, ok in checks: print('OK ' if ok else 'FAIL', n)
print('errors:', errors)
