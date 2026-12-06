"""할 일 메모 테스트 (가짜 Firebase). usage: python3 -I todo_test.py <siteDir> <outDir>"""
import json, os, sys
from playwright.sync_api import sync_playwright

SITE, OUT = sys.argv[1], sys.argv[2]
FAKE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fake')
os.makedirs(OUT, exist_ok=True)
checks, errors = [], []
def check(name, ok): checks.append((name, bool(ok)))
def w(page, ms=300): page.wait_for_timeout(ms)

def open_page(browser, mobile=False, extra=None):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844} if mobile else {'width': 1400, 'height': 900}, is_mobile=mobile, has_touch=mobile)
    ls = "localStorage.setItem('__fakefs','{}');"
    for k, v in (extra or {}).items(): ls += f"localStorage.setItem({json.dumps(k)},{json.dumps(v)});"
    ctx.add_init_script(f"if(!sessionStorage.__seeded){{{ls}sessionStorage.__seeded='1';}}")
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
    page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
    page.on('console', lambda m: m.type == 'error' and 'ERR_FAILED' not in m.text and 'fake' not in m.text and 'svg' not in m.text.lower() and errors.append('console: ' + m.text))
    page.goto('http://test.local/index.html'); page.wait_for_selector('#appShell:not(.hidden)'); w(page, 600)
    return ctx, page

def todos(page): return {k: v for k, v in page.evaluate('window.__fakeStore()').items() if '/todos/' in k}
def items(page): return page.locator('.td-item .td-text').all_inner_texts()

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx, page = open_page(b)
    order = page.evaluate("[...document.querySelectorAll('.side-nav-btn')].map(x => x.dataset.menu)")
    check(f'menu order kept, 할 일 메모 last: {order}', order == ['dashboard', 'schedule', 'workplaces', 'members', 'workout', 'finance', 'profile', 'todo'])
    page.click('.side-nav-btn[data-menu="todo"]'); w(page)
    check('page opens with title + empty message', page.is_visible('#view-todo') and page.inner_text('#topbarTitle') == '할 일 메모' and '아직 메모가 없어요' in page.inner_text('#tdRoot'))
    page.screenshot(path=f'{OUT}/empty.png')
    page.fill('#tdInput', '단백질 주문'); page.press('#tdInput', 'Enter'); w(page)
    page.fill('#tdInput', '보험 서류 정리'); page.click('#tdForm button[type="submit"]'); w(page)
    check(f'add by Enter and by button, newest first: {items(page)}', items(page) == ['보험 서류 정리', '단백질 주문'] and page.input_value('#tdInput') == '')
    check('focus stays in input after adding', page.evaluate("document.activeElement.id") == 'tdInput')
    page.fill('#tdInput', '   '); page.press('#tdInput', 'Enter'); w(page)
    check('empty input → short hint, nothing added', '입력해 주세요' in page.inner_text('#toast') and len(todos(page)) == 2)
    check('stored under users/testuid/todos', all(k.startswith('users/testuid/todos/') for k in todos(page)))
    page.locator('.td-item', has_text='보험 서류 정리').locator('input[type="checkbox"]').check(); w(page)
    check(f'done → moves below, strikethrough: {items(page)}', items(page) == ['단백질 주문', '보험 서류 정리'] and page.locator('.td-item.done').count() == 1)
    page.screenshot(path=f'{OUT}/list.png')
    page.reload(); page.wait_for_selector('#appShell:not(.hidden)'); w(page, 600)
    page.click('.side-nav-btn[data-menu="todo"]'); w(page)
    check('reload: memos and done state kept', items(page) == ['단백질 주문', '보험 서류 정리'] and page.locator('.td-item.done input').is_checked())
    page.locator('.td-item.done input').uncheck(); w(page)
    check('uncheck works', page.locator('.td-item.done').count() == 0)
    page.locator('.td-item', has_text='단백질 주문').locator('[data-td-delete]').click(); w(page)
    check('delete asks confirm', '메모를 삭제할까요' in page.inner_text('#modalTitle'))
    page.locator('#modalActions button', has_text='취소').click(); w(page)
    check('cancel keeps memo', len(todos(page)) == 2)
    page.locator('.td-item', has_text='단백질 주문').locator('[data-td-delete]').click(); w(page)
    page.locator('#modalActions button', has_text='삭제').click(); w(page)
    check('delete removes memo', items(page) == ['보험 서류 정리'] and len(todos(page)) == 1)
    page.click('#backupBtn'); w(page)
    check('backup includes 할 일 메모', '할 일 메모' in page.inner_text('#formModalBody'))
    page.click('#formModalCloseBtn')
    ctx.close()
    # 불러오기·저장 실패
    ctx, page = open_page(b, extra={'__fakeFailCol': 'todos'})
    page.click('.side-nav-btn[data-menu="todo"]'); w(page, 500)
    check('load failure → short error message', '불러오지 못했어요' in page.inner_text('#tdRoot'))
    page.fill('#tdInput', '저장 실패 테스트'); page.press('#tdInput', 'Enter'); w(page, 500)
    check('save failure → short error message', '저장하지 못했어요' in page.inner_text('#tdRoot'))
    page.screenshot(path=f'{OUT}/error.png')
    ctx.close()
    # 모바일
    ctx, page = open_page(b, mobile=True)
    page.click('#mobileMenuBtn'); w(page); page.click('.side-nav-btn[data-menu="todo"]'); w(page)
    page.fill('#tdInput', '휴대폰에서 추가'); page.press('#tdInput', 'Enter'); w(page)
    check('mobile: add works, no overflow', items(page) == ['휴대폰에서 추가'] and page.evaluate('document.getElementById("mainScroll").scrollWidth <= document.getElementById("mainScroll").clientWidth + 1'))
    page.screenshot(path=f'{OUT}/m-todo.png')
    ctx.close(); b.close()

for n, ok in checks: print('OK ' if ok else 'FAIL', n)
print('errors:', errors)
