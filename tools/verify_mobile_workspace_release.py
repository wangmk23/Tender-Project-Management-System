"""Exercise the mobile workspace served by a hash-pinned, isolated Windows EXE."""
from __future__ import annotations

import argparse
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import hashlib
import io
import json
from pathlib import Path
import platform
import sys
import tempfile
import time
from urllib.parse import parse_qs, urlencode, urlsplit

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from tools.release_browser import launch_browser, require_windows_candidate
from tools.verify_local_files_release import compatible_client
from tools.verify_media_release import Report, require, sha256, upload


PROJECT_COUNT = 236
SHANGHAI = timezone(timedelta(hours=8))
GROUP = '现场资料'
FIRST_ROOM = '东区采购服务中心三层第六开标会议室（从一楼东侧无障碍入口进入后乘直梯）'
SECOND_ROOM = '西区公共服务楼二层第二开标室（西门登记后沿连廊到达）'
SESSIONS = (('opening_a', '上午开标', '09:10', FIRST_ROOM),
            ('opening_b', '补充开标', '14:45', SECOND_ROOM))
ACCOUNT_PASSWORD = 'Synthetic-Mobile-Account-2026!'
MOBILE = '#mobileWorkspace'
SCROLLER = MOBILE + ' [data-mobile-scroll]'
SEARCH = MOBILE + ' [data-mobile-search]'
PICKER = MOBILE + ' input[type=date][data-mobile-date]'
PREVIEW = '#docPreviewOverlay.open'


def shanghai_today():
    return datetime.now(SHANGHAI).date()


def start_isolated(client):
    import requests
    # Frozen archives can take longer to unpack during the first antivirus scan.
    # Keep polling the same owned EXE when the shared client's first wait expires.
    try:
        client.start()
        return
    except RuntimeError as error:
        if 'did not become ready' not in str(error):
            raise RuntimeError('Isolated EXE startup or initial login failed') from None
    deadline = time.monotonic() + 90
    while client.process.poll() is None and time.monotonic() < deadline:
        try:
            response = client.session.get(client.base_url + '/login', timeout=2)
            if response.status_code == 200:
                client._login(response.text)
                return
        except requests.RequestException:
            pass
        time.sleep(.3)
    raise RuntimeError(f'Isolated EXE failed to open its login page on port {client.port}')


def fixture_rows(year):
    rows = []
    for i in range(1, PROJECT_COUNT + 1):
        name = f'{GROUP}合成采购第{i:04d}项'
        purchaser = f'隔离采购处{i:04d}'
        project_year = year - i % 2
        if i == 1:
            name, purchaser, project_year = GROUP + '旧年度照明改造', '跨年度图书采购处', year - 4
        elif i == 2:
            name = GROUP + '公共文化服务中心无障碍设施改造及多楼栋消防设备更新采购项目'
        elif i == 4:
            name, project_year = GROUP + '历史终止合同', year - 5
        rows.append(dict(number=f'MLQ-{i:04d}', name=name, purchaser=purchaser, year=project_year))
    return rows


def project_query(client, keyword='', *, status='active', page=1, size=100):
    query = urlencode(dict(q=keyword, status=status, year='all', sort='active_first',
                           compact=1, paginated=1, page=page, page_size=size))
    return client.request('GET', '/api/projects?' + query)


def opening_method(client, key, name):
    return client.request('POST', '/api/procurement-methods', {
        'revision': client.request('GET', '/api/procurement-methods')['revision'],
        'name': '隔离验收' + name, 'regime': 'enterprise', 'template_mode': 'independent',
        'quantity_rule': {'mode': 'unfixed', 'minimum': None},
        'stages': [{'id': key, 'name': name, 'modules': ['common', 'bid_opening']},
                   {'id': 'archive', 'name': '资料归档', 'modules': ['common', 'archive']}],
    })['method']


def plan_opening(client, pid, key, planned, room, **extra):
    stage = next(s for s in client.get_project(pid)['stages'] if s['key'] == key)
    client.request('PUT', f'/api/projects/{pid}/stages/{key}', {
        'planned_at': planned, 'opening_location': room, 'record_version': stage['record_version'], **extra})


def seed(client, root):
    from openpyxl import Workbook
    from PIL import Image, ImageDraw

    today = shanghai_today()
    day = (today.replace(day=1) - timedelta(days=1)).replace(day=9)
    method = opening_method(client, 'opening_a', '上午开标')
    rows = fixture_rows(today.year)
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = '项目'
    sheet.append(['项目编号', '项目名称', '采购人', '年度', '采购方式标识'])
    for row in rows:
        sheet.append([row['number'], row['name'], row['purchaser'], row['year'], method['id']])
    stream = io.BytesIO()
    workbook.save(stream)
    receipt = client.session.post(
        client.base_url + '/api/import/projects',
        files={'file': ('mobile-projects.xlsx', stream.getvalue(),
                        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')},
        headers={'X-CSRFToken': client.csrf_token}, timeout=180)
    receipt.raise_for_status()
    imported = receipt.json()
    require(imported.get('success') == PROJECT_COUNT and not imported.get('failed'),
            f'Candidate import counts differ: {imported}')
    result = project_query(client, status='all', size=500)
    require(result['total'] == len(result['items']) == PROJECT_COUNT, 'Imported project count differs')
    indexed = {p['number']: p for p in result['items']}
    selected = {}
    for role, i in [('far', 1), ('meeting', 2), ('neighbour', 3), ('closed', 4), ('midnight', 5),
                    ('files', 65), ('other_files', 66)]:
        expected = rows[i - 1]
        actual = indexed[expected['number']]
        require(actual['name'] == expected['name'] and int(actual['year']) == expected['year'] and
                actual['purchaser'] == expected['purchaser'], 'Imported project fields differ')
        selected[role] = dict(expected, id=actual['id'])
    closed = selected['closed']
    client.request('PUT', f"/api/projects/{closed['id']}", {
        'is_terminated': True, 'terminated_type': 'terminated', 'terminated_reason': '隔离验收历史合同'})
    # An active template permits one opening module. Change method through its
    # preview/fingerprint API to retain a real completed opening with its venue.
    pid = selected['meeting']['id']
    ledger = client.request('GET', f'/api/projects/{pid}/tender-guarantee')
    client.request('PUT', f'/api/projects/{pid}/tender-guarantee', {
        'revision': ledger['revision'], 'data': dict(ledger['data'], confirmed=True),
        'confirm_roster': True, 'reason': '隔离验收已核对参与名单'})
    plan_opening(client, pid, 'opening_a', day.isoformat() + 'T09:10', FIRST_ROOM,
                 completed=True, completed_at=day.isoformat() + 'T09:17')
    next_method = opening_method(client, 'opening_b', '补充开标')
    preview = client.request('POST', f'/api/projects/{pid}/workflow/preview',
                             {'mode': 'method', 'procurement_method_id': next_method['id']})
    require(not preview['blocked'] and any(s['id'] == 'opening_a' for s in preview['archived_history']),
            'Method change did not preserve the completed opening')
    client.request('PUT', f'/api/projects/{pid}', {
        'procurement_method_id': next_method['id'], 'method_flow_fingerprint': preview['base_fingerprint']})
    plan_opening(client, pid, 'opening_b', day.isoformat() + 'T14:45', SECOND_ROOM)
    plan_opening(client, selected['neighbour']['id'], 'opening_a', day.isoformat() + 'T11:25', '')
    plan_opening(client, selected['midnight']['id'], 'opening_a', (day + timedelta(days=1)).isoformat(), '')
    for label, color in [('files', '#176476'), ('other_files', '#944e2d')]:
        p = selected[label]
        path = root / (p['number'] + '-会场平面图.png')
        image = Image.new('RGB', (244, 108), '#f2f5f4')
        draw = ImageDraw.Draw(image)
        draw.rectangle((12, 12, 232, 96), outline=color, width=3)
        draw.text((24, 47), 'MOBILE WORKSPACE / ' + p['number'], fill=color)
        image.save(path)
        item = upload(client, p['id'], path)
        p['file'] = {key: item[key] for key in ('id', 'filename', 'sha256')}
    accounts = {}
    for role in ('viewer', 'editor'):
        account = client.request('POST', '/api/users', {
            'username': 'mobile_' + role, 'password': ACCOUNT_PASSWORD, 'role': role})
        accounts[role] = account['id']

    first200 = project_query(client, size=200)
    second = project_query(client, GROUP, status='all', page=2)
    require(first200['total'] == PROJECT_COUNT - 1 and len(first200['items']) == 200 and
            selected['far']['id'] not in {p['id'] for p in first200['items']},
            'Far historical active project must lie beyond the first 200 server matches')
    require({selected[role]['id'] for role in ('files', 'other_files')} <=
            {p['id'] for p in second['items']}, 'Both attachment projects must be on the second page')
    days = client.request('GET', f'/api/calendar?year={day.year}&month={day.month}')['cells']
    events = next(c['events'] for c in days if c.get('date_str') == day.isoformat())
    for key, _, clock, room in SESSIONS:
        require(any(e.get('project_id') == selected['meeting']['id'] and e.get('stage_key') == key
                    and e.get('planned_time') == clock and e.get('opening_location') == room for e in events),
                'Candidate calendar lost a seeded time or the location of its opening stage')
    return {'count': PROJECT_COUNT, 'active_count': first200['total'], 'date': day.isoformat(),
            'midnight_date': (day + timedelta(days=1)).isoformat(),
            'empty_date': (day + timedelta(days=2)).isoformat(), 'projects': selected, 'accounts': accounts}


def action(page, name, key=None):
    selector = f'{MOBILE} [data-m-action="{name}"]'
    if key is not None:
        selector += f'[data-key="{key}"]'
    return page.locator(selector)


def snap(page, evidence, stem):
    page.screenshot(path=str(evidence / (stem + '.png')), animations='disabled')


def login_page(page, client, username, password):
    page.goto(client.base_url, wait_until='domcontentloaded')
    require(urlsplit(page.url).path == '/login', 'Fresh browser context did not reach the login form')
    page.locator('[name=username]').fill(username)
    page.locator('[name=password]').fill(password)
    page.locator('button[type=submit]').click()
    page.wait_for_url(lambda url: urlsplit(url).path != '/login', wait_until='domcontentloaded')


def mobile_home(page):
    from playwright.sync_api import expect
    require(page.locator(MOBILE).count() == 1, 'The candidate does not serve the mobile workspace')
    expect(page.locator(SEARCH)).to_be_visible()
    expect(action(page, 'tab', 'projects')).to_have_attribute('aria-current', 'page')
    action(page, 'project').first.wait_for()


@contextmanager
def browser_page(browser, width, errors):
    context = browser.new_context(viewport={'width': width, 'height': 844 if width <= 768 else 900},
                                  has_touch=width <= 768, is_mobile=width <= 768, timezone_id='Asia/Shanghai',
                                  locale='zh-CN', reduced_motion='reduce')
    context.set_default_timeout(12000)
    page = context.new_page()
    page.on('pageerror', lambda error: errors.append(str(error)))
    try:
        yield page
    finally:
        context.close()


def is_list_response(response, query, status, page_number=1):
    url = urlsplit(response.url)
    params = parse_qs(url.query)
    return (url.path == '/api/projects' and response.request.method == 'GET' and
            params.get('q', [''])[0] == query and params.get('status', ['all'])[0] == status and
            params.get('year') == ['all'] and params.get('paginated') == ['1'] and
            params.get('page', ['1']) == [str(page_number)])


def list_after(page, move, query, status, page_number=1):
    from playwright.sync_api import expect
    with page.expect_response(lambda r: is_list_response(r, query, status, page_number)) as response:
        move()
    require(response.value.status == 200, f'Mobile list HTTP {response.value.status}')
    body = response.value.json()
    require(body['page'] == page_number and isinstance(body['total'], int), 'Missing server pagination totals')
    ids = [str(p['id']) for p in body['items']]
    rows = action(page, 'project')
    expect(rows).to_have_count(len(ids))
    if ids:
        expect(rows.first).to_have_attribute('data-key', ids[0])
    require(rows.evaluate_all('(rows) => rows.map(r => r.dataset.key)') == ids,
            'Rendered list order or project IDs differ from candidate response')
    return body


def search_for(page, keyword, status):
    return list_after(page, lambda: page.locator(SEARCH).fill(keyword), keyword, status)


def lookup_checks(page, fixture, evidence):
    from playwright.sync_api import expect
    q = page.locator(SEARCH)
    far, closed = (fixture['projects'][key] for key in ('far', 'closed'))
    for key in ('name', 'number', 'purchaser'):
        page_data = search_for(page, far[key], 'active')
        require(page_data['total'] == 1 and page_data['items'][0]['id'] == far['id'],
                'Cross-year lookup missed the far project by ' + key)
        expect(q).to_be_focused()
    # During Chinese composition the DOM node and focus must survive a full debounce.
    observed = []
    def collect(request):
        url = urlsplit(request.url)
        if url.path == '/api/projects':
            observed.extend(parse_qs(url.query).get('q', []))
    page.on('request', collect)
    try:
        q.evaluate("""(input) => {
            input.dispatchEvent(new CompositionEvent('compositionstart', {bubbles:true}));
            input.value = '候选词输入中';
            input.dispatchEvent(new InputEvent('input', {bubbles:true, isComposing:true}));
        }""")
        page.wait_for_timeout(400)
        require('候选词输入中' not in observed, 'The UI queried an unfinished Chinese composition')
        expect(q).to_be_focused()
        def commit():
            q.evaluate("""(input, text) => {
                input.value = text;
                input.dispatchEvent(new CompositionEvent('compositionend', {bubbles:true, data:text}));
            }""", closed['number'])
        empty = list_after(page, commit, closed['number'], 'active')
    finally:
        page.remove_listener('request', collect)
    require(empty['total'] == 0, 'Closed project visible in the active filter')
    view_all = page.locator(MOBILE).get_by_role('button', name='查看全部项目', exact=True)
    expect(view_all).to_be_visible()
    all_rows = list_after(page, view_all.click, closed['number'], 'all')
    require(all_rows['total'] == 1 and all_rows['items'][0]['id'] == closed['id'],
            'All-project search did not recover the historical closed project')
    expect(q).to_have_value(closed['number'])
    snap(page, evidence, 'cross-year-closed')
    return {'far_id': far['id'], 'far_year': far['year'], 'fields': ['name', 'number', 'purchaser'],
            'active_closed_matches': empty['total'], 'all_closed_matches': all_rows['total'],
            'ime': 'synthetic composition events in headless Chromium'}


def open_project(page, item):
    from playwright.sync_api import expect
    action(page, 'project', item['id']).click()
    expect(page.locator(SCROLLER + ' h1')).to_have_text(item['name'])


def open_preview(page, item):
    from playwright.sync_api import expect
    file = item['file']
    action(page, 'section', 'files').click()
    trigger = action(page, 'file', file['id'])
    expect(trigger).to_contain_text(file['filename'])
    path = f"/api/attachments/{file['id']}/view"
    with page.expect_response(lambda r: urlsplit(r.url).path == path) as response:
        trigger.click()
    require(response.value.status == 200 and hashlib.sha256(response.value.body()).hexdigest() == file['sha256'],
            'Visible preview did not receive the uploaded bytes from its own EXE attachment')
    expect(page.locator(PREVIEW + ' #previewFileName')).to_have_text(file['filename'])
    page.wait_for_function("""() => {
        const img = document.querySelector('#docPreviewOverlay.open #imageViewerContainer img');
        return img?.complete && img.naturalWidth === 244 && img.naturalHeight === 108;
    }""")
    return trigger


def attachment_checks(page, fixture, evidence):
    from playwright.sync_api import expect
    first = search_for(page, GROUP, 'all')
    second = list_after(page, lambda: action(page, 'page', 2).click(), GROUP, 'all', 2)
    first_ids = {p['id'] for p in first['items']}
    second_ids = [p['id'] for p in second['items']]
    require(first['total'] == second['total'] == PROJECT_COUNT and not first_ids.intersection(second_ids),
            'Server pages overlap or differ in total')
    item, other = (fixture['projects'][key] for key in ('files', 'other_files'))
    row = action(page, 'project', item['id'])
    row.evaluate("e => e.scrollIntoView({block:'center', behavior:'instant'})")
    before = page.locator(SCROLLER).evaluate('e => e.scrollTop')
    require(before > 0, 'Attachment path must start from a scrolled second list page')
    open_project(page, item)
    trigger = open_preview(page, item)
    snap(page, evidence, 'attachment-preview')
    page.go_back(wait_until='commit')
    expect(page.locator(PREVIEW)).to_have_count(0)
    expect(trigger).to_be_focused()
    expect(action(page, 'section', 'files')).to_have_attribute('aria-pressed', 'true')
    page.go_forward(wait_until='commit')
    expect(page.locator(PREVIEW + ' #previewFileName')).to_have_text(item['file']['filename'])
    page.get_by_role('button', name='关闭附件预览').click()
    expect(trigger).to_be_focused()
    action(page, 'back').click()
    expect(row).to_be_focused()
    expect(page.locator(SEARCH)).to_have_value(GROUP)
    expect(action(page, 'filter', 'all').first).to_have_attribute('aria-pressed', 'true')
    require(action(page, 'project').evaluate_all('(rows) => rows.map(r => Number(r.dataset.key))') == second_ids,
            'Returning from preview lost the second page')
    after = page.locator(SCROLLER).evaluate('e => e.scrollTop')
    require(abs(after - before) <= 2, f'Return changed scroll position from {before} to {after}')
    snap(page, evidence, 'project-page-two-return')
    open_project(page, other)
    other_file = open_preview(page, other)
    expect(action(page, 'file', item['file']['id'])).to_have_count(0)
    page.get_by_role('button', name='关闭附件预览').click()
    expect(other_file).to_be_focused()
    action(page, 'back').click()
    expect(action(page, 'project', other['id'])).to_be_focused()
    return {'server_page_size': first['page_size'], 'server_total': first['total'], 'page': second['page'],
            'scroll_top_before': before, 'scroll_top_after': after, 'focus_project_id': item['id'],
            'previewed': [p['file'] for p in (item, other)], 'history_forward_reopened_preview': True}


def agenda_checks(page, fixture, evidence):
    from playwright.sync_api import expect
    meeting, other = (fixture['projects'][key] for key in ('meeting', 'neighbour'))
    search_for(page, meeting['number'], 'all')
    open_project(page, meeting)
    venue = page.locator(SCROLLER + ' [data-mobile-venue]')
    expect(venue).to_have_text(SECOND_ROOM)
    expect(page.locator(SCROLLER)).to_contain_text('14:45')
    box = venue.bounding_box()
    require(box and box['y'] >= 0 and box['y'] + box['height'] <= page.viewport_size['height'],
            '390px first screen does not show the whole nearest opening location')
    snap(page, evidence, 'project-summary-390')
    action(page, 'section', 'progress').click()
    timeline = page.locator(SCROLLER + ' ol li')
    for key, name, clock, location in SESSIONS:
        step = timeline.filter(has_text=name)
        expect(step).to_contain_text(clock)
        expect(step).to_contain_text(location)
    action(page, 'section', 'files').click()
    expect(page.locator(SCROLLER)).to_contain_text('暂无附件')
    action(page, 'back').click()
    action(page, 'tab', 'agenda').click()
    picker = page.locator(PICKER)
    expect(picker).to_have_value(shanghai_today().isoformat())
    target = datetime.fromisoformat(fixture['date']).date()
    def month_response(response):
        url = urlsplit(response.url)
        query = parse_qs(url.query)
        return (url.path == '/api/calendar' and query.get('year') == [str(target.year)] and
                int(query.get('month', [0])[0]) == target.month)
    with page.expect_response(month_response) as month:
        picker.fill(fixture['date'])
    require(month.value.status == 200, 'Cross-month agenda request failed')
    events = action(page, 'event')
    morning = events.filter(has_text=FIRST_ROOM)
    afternoon = events.filter(has_text=SECOND_ROOM)
    missing = events.filter(has_text=other['number'])
    for event, clock, owner in [(morning, '09:10', meeting), (missing, '11:25', other), (afternoon, '14:45', meeting)]:
        expect(event).to_contain_text(clock)
        expect(event).to_contain_text(owner['name'])
    expect(morning).to_contain_text('已完成')
    expect(missing).to_contain_text('地点待定')
    ordered = events.all_inner_texts()
    visible_times = [next(i for i, text in enumerate(ordered) if clock in text)
                     for clock in ('09:10', '11:25', '14:45')]
    require(visible_times == sorted(visible_times), 'The daily openings are out of business-time order')
    snap(page, evidence, 'cross-month-agenda')
    morning.click()
    expect(page.locator(SCROLLER + ' h1')).to_have_text(meeting['name'])
    expect(venue).to_have_text(FIRST_ROOM)
    expect(page.locator(SCROLLER)).to_contain_text('09:10')
    expect(page.locator(SCROLLER)).to_contain_text('09:17')
    snap(page, evidence, 'selected-historical-opening')
    page.go_back(wait_until='commit')
    expect(picker).to_have_value(fixture['date'])
    expect(morning).to_be_focused()
    missing.click()
    expect(page.locator(SCROLLER + ' h1')).to_have_text(other['name'])
    expect(page.locator(SCROLLER)).to_contain_text('地点待定')
    action(page, 'back').click()
    picker.fill(fixture['midnight_date'])
    expect(events.filter(has_text=fixture['projects']['midnight']['number'])).to_contain_text('00:00（时分待核）')
    picker.fill(fixture['empty_date'])
    expect(events).to_have_count(0)
    expect(picker).to_have_value(fixture['empty_date'])
    require(any(text in page.locator(SCROLLER).inner_text() for text in ('没有安排', '暂无安排')),
            'Empty agenda did not explain the selected day')
    return {'date': fixture['date'], 'ordered_times': ['09:10', '11:25', '14:45'],
            'same_project_openings': 2, 'chosen_stage': 'opening_a', 'midnight_date': fixture['midnight_date'],
            'long_venue_bottom_css_px': round(box['y'] + box['height'], 1), 'empty_day': fixture['empty_date']}


def retry_and_stale(page, fixture, evidence):
    from playwright.sync_api import expect
    projects = fixture['projects']
    action(page, 'tab', 'projects').click()
    search = page.locator(SEARCH)
    old_query, new_query = projects['neighbour']['number'], projects['other_files']['number']
    old = []
    def hold_old(route):
        old.append(route)
    old_url = lambda url: urlsplit(url).path == '/api/projects' and parse_qs(urlsplit(url).query).get('q') == [old_query]
    page.route(old_url, hold_old, times=1)
    try:
        with page.expect_request(lambda req: old_url(req.url)):
            search.fill(old_query)
        current = search_for(page, new_query, 'all')
        require(len(old) == 1 and current['total'] == 1, 'Delayed-query fixture did not run')
        with page.expect_response(lambda r: is_list_response(r, old_query, 'all')) as replied:
            old[0].continue_()
        require(replied.value.status == 200, 'Delayed real EXE response failed')
        old_body = replied.value.json()
        require([p['id'] for p in old_body['items']] == [projects['neighbour']['id']],
                'The delayed candidate result must identify the earlier project')
        page.evaluate('() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')
        expect(action(page, 'project')).to_have_count(1)
        expect(action(page, 'project')).to_have_attribute('data-key', str(projects['other_files']['id']))
        expect(search).to_have_value(new_query)
    finally:
        page.unroute(old_url, hold_old)

    keyword = projects['far']['number']
    retry_url = lambda url: urlsplit(url).path == '/api/projects' and parse_qs(urlsplit(url).query).get('q') == [keyword]
    def temporary_failure(route):
        route.fulfill(status=503, content_type='application/json', body='{"error":"Synthetic temporary failure"}')
    page.route(retry_url, temporary_failure, times=1)
    try:
        search.fill(keyword)
        retry = action(page, 'retry')
        expect(retry).to_be_visible()
        expect(search).to_have_value(keyword)
        snap(page, evidence, 'search-failure-retry')
        recovered = list_after(page, retry.click, keyword, 'all')
        require(recovered['total'] == 1 and recovered['items'][0]['id'] == projects['far']['id'],
                'Retry changed the query or failed to read the actual candidate')
    finally:
        page.unroute(retry_url, temporary_failure)
    return {'delayed': 'held one real request until the later candidate response rendered',
            'retry': 'one injected 503 followed by genuine same-condition EXE HTTP 200'}


def responsive_checks(page, fixture, evidence):
    from playwright.sync_api import expect
    action(page, 'tab', 'more').click()
    action(page, 'legacy', 'appearance').click()
    expect(page.locator('#view-settings')).to_be_visible()
    expect(page.locator('#mobileWorkspaceReturn')).to_be_visible()
    snap(page, evidence, 'full-appearance-settings')
    page.locator('#mobileWorkspaceReturn').click()
    expect(action(page, 'tab', 'more')).to_have_attribute('aria-current', 'page')
    action(page, 'tab', 'projects').click()
    expect(page.locator(SEARCH)).to_have_value(fixture['projects']['far']['number'])
    sizes = []
    for width, theme in [(320, 'dark'), (390, 'default'), (430, 'green'), (768, 'blue')]:
        page.set_viewport_size({'width': width, 'height': 844})
        # Exercise real account/device appearance preferences on the rendered EXE page.
        page.evaluate("""theme => {
            updateUiPreference('theme', theme);
            updateUiPreference('size', 'large');
        }""", theme)
        expect(page.locator('html')).to_have_attribute('data-theme', theme)
        expect(page.locator('html')).to_have_attribute('data-ui-size', 'large')
        expect(page.locator(SEARCH)).to_be_visible()
        layout = page.locator(MOBILE).evaluate("""root => ({
            viewport: innerWidth, document: document.documentElement.scrollWidth,
            pane: root.querySelector('[data-mobile-scroll]').scrollWidth,
            paneWidth: root.querySelector('[data-mobile-scroll]').clientWidth,
            controls: [...root.querySelectorAll('[data-m-action=tab], [data-m-action=project], [data-m-action=filter], [data-mobile-search]')]
                .filter(e => e.getClientRects().length).map(e => {
                    const r = e.getBoundingClientRect();
                    return {width:r.width, height:r.height};
                })
        })""")
        require(layout['viewport'] == width and layout['document'] <= width + 1 and
                layout['pane'] <= layout['paneWidth'] + 1, f'Horizontal overflow at {width}px')
        require(layout['controls'] and all(min(r.values()) >= 44 for r in layout['controls']),
                f'A primary mobile touch target measures under 44px at {width}px')
        sizes.append({'width': width, 'theme': theme, 'size': 'large',
                      'min_target_px': min(min(r.values()) for r in layout['controls'])})
        snap(page, evidence, f'projects-{width}-{theme}')
    item = fixture['projects']['far']
    open_project(page, item)
    page.set_viewport_size({'width': 769, 'height': 900})
    expect(page.locator(MOBILE)).to_be_hidden()
    expect(page.locator('#view-project #projectName')).to_have_text(item['name'])
    snap(page, evidence, 'desktop-breakpoint-project')
    page.set_viewport_size({'width': 390, 'height': 844})
    expect(page.locator(SCROLLER + ' h1')).to_have_text(item['name'])
    action(page, 'legacy', 'project').click()
    expect(page.locator('#view-project')).to_be_visible()
    expect(page.locator('#projectName')).to_have_text(item['name'])
    page.locator('#mobileWorkspaceReturn').click()
    expect(page.locator(SCROLLER + ' h1')).to_have_text(item['name'])
    return {'mobile_widths': sizes, 'desktop_breakpoint': 769, 'resized_project': item['id'],
            'full_workspace_round_trips': ['appearance settings', 'project']}


def draft_shortcuts(page, client, origin, other, draft, saved_note, evidence):
    from playwright.sync_api import expect
    action(page, 'back').click()
    search_for(page, other['number'], 'active')
    open_project(page, other)
    other_note = client.get_project(other['id']).get('notes')
    writes = []
    def record(request):
        if request.method not in ('GET', 'HEAD', 'OPTIONS') and urlsplit(request.url).path.startswith('/api/projects/'):
            writes.append((request.method, urlsplit(request.url).path))
    page.on('request', record)
    try:
        page.keyboard.press('Control+s')
        page.keyboard.press('Meta+s')
        page.wait_for_load_state('networkidle')
        require(not writes, f'Shortcuts on mobile sent a project write: {writes}')
        require(client.get_project(origin['id']).get('notes') == saved_note and
                client.get_project(other['id']).get('notes') == other_note,
                'Shortcut on a different mobile project changed a persisted note')
    finally:
        page.remove_listener('request', record)
    # Verify that the separately checked unsaved draft also remains usable.
    action(page, 'back').click()
    search_for(page, origin['number'], 'active')
    open_project(page, origin)
    action(page, 'legacy', 'project').click()
    page.locator('#project-tab-info').click()
    expect(page.locator('#infoNotes')).to_have_value(draft)
    snap(page, evidence, 'editor-shortcuts-retained-draft')
    return {'draft_project': origin['id'], 'mobile_project': other['id'],
            'keys': ['Control+s', 'Meta+s'], 'project_write_count': len(writes),
            'stored_notes_unchanged': True, 'draft_restored': True}


def account_checks(browser, client, fixture, evidence, errors, role):
    from playwright.sync_api import expect
    item = fixture['projects']['files']
    path = f"/api/projects/{item['id']}"
    with browser_page(browser, 390, errors) as page:
        login_page(page, client, 'mobile_' + role, ACCOUNT_PASSWORD)
        mobile_home(page)
        policy = page.request.get(client.base_url + '/api/account-permissions').json()
        require(policy['role'] == role and policy['permissions']['edit_projects'] == (role == 'editor'),
                'Server-reported role or project edit permission differs')
        search_for(page, item['number'], 'active')
        open_project(page, item)
        if role == 'viewer':
            trigger = open_preview(page, item)
            file_id = item['file']['id']
            download_url = client.base_url + f'/api/attachments/{file_id}/download'
            require(page.request.get(download_url).status == 403, 'Default viewer could download the original')
            account = f"/api/users/{fixture['accounts'][role]}"
            client.request('PUT', account, {'permissions': {'export_data': True}})
            try:
                download = page.request.get(download_url)
                require(download.status == 200 and hashlib.sha256(download.body()).hexdigest() == item['file']['sha256'],
                        'Explicitly granted original download differs from the uploaded file')
            finally:
                client.request('PUT', account, {'permissions': {'export_data': False}})
            require(page.request.get(download_url).status == 403, 'Live download revocation did not take effect')
            page.get_by_role('button', name='关闭附件预览').click()
            expect(trigger).to_be_focused()
        action(page, 'legacy', 'project').click()
        page.locator('#project-tab-info').click()
        notes = page.locator('#infoNotes')
        save = page.locator('#infoContent').get_by_role('button', name='保存', exact=True)
        if role == 'viewer':
            expect(notes).to_be_disabled()
            before = client.get_project(item['id']).get('notes')
            denied = page.request.put(client.base_url + path, data={'notes': '隔离的查看者写入探针'},
                                      headers={'X-CSRFToken': page.evaluate('window.CSRF_TOKEN')})
            require(denied.status == 403 and client.get_project(item['id']).get('notes') == before,
                    'Viewer write was not denied without changing the synthetic project')
            status = denied.status
        else:
            expect(notes).to_be_editable()
            expect(save).to_be_enabled()
            note = '移动端完整工作区编辑验收'
            notes.fill(note)
            with page.expect_response(lambda r: urlsplit(r.url).path == path and r.request.method == 'PUT') as edited:
                save.click()
            status = edited.value.status
            require(status == 200 and client.get_project(item['id']).get('notes') == note,
                    'Editor did not persist the synthetic note')
            draft = '隔离编辑草稿，仅保留在当前浏览器'
            notes.fill(draft)
            expect(page.locator('#infoDraftNotice')).to_be_visible()
        snap(page, evidence, role + '-project-info')
        page.locator('#mobileWorkspaceReturn').click()
        expect(page.locator(SCROLLER + ' h1')).to_have_text(item['name'])
        result = {'role': role, 'project_id': item['id'], 'write_http_status': status,
                  'verified_original_download': role == 'viewer'}
        if role == 'editor':
            result['draft_shortcuts'] = draft_shortcuts(page, client, item, fixture['projects']['neighbour'],
                                                       draft, note, evidence)
        return result


def desktop_start(browser, client, evidence, errors):
    from playwright.sync_api import expect
    for width in (769, 1440):
        with browser_page(browser, width, errors) as page:
            login_page(page, client, 'admin', client.password)
            expect(page.locator('#view-dashboard')).to_be_visible()
            expect(page.locator(MOBILE)).to_be_hidden()
            expect(page.locator('#mobileWorkspaceReturn')).to_be_hidden()
            page.locator('#projectList .sidebar-project').first.wait_for(state='attached')
            if width > 769:
                expect(page.locator('#sidebar')).to_be_in_viewport()
            snap(page, evidence, f'desktop-start-{width}')
    return {'desktop_start_widths': [769, 1440], 'initial_view': 'dashboard'}


def legacy_sidebar(browser, client, evidence, errors):
    from playwright.sync_api import expect
    with browser_page(browser, 390, errors) as page:
        login_page(page, client, 'admin', client.password)
        mobile_home(page)
        action(page, 'tab', 'more').click()
        action(page, 'legacy', 'dashboard').click()
        page.locator('#hamburger').click()
        sidebar = page.locator('#sidebar.open')
        expect(sidebar).to_be_visible()
        rows = sidebar.locator('.sidebar-project')
        expect(rows).to_have_count(100)
        before = rows.first.get_attribute('data-project-id')
        browse = sidebar.locator('#sidebarBrowse')
        browse.evaluate('e => {e.scrollTop = e.scrollHeight;}')
        require(browse.evaluate('e => e.scrollTop') > 0, 'Full mobile sidebar did not scroll')
        pager = sidebar.get_by_role('group', name='项目列表分页')
        expect(pager).to_be_in_viewport()
        pager.get_by_role('button', name='下一页项目').click()
        expect(pager.get_by_role('status')).to_contain_text('2/')
        expect(rows.first).to_be_in_viewport()
        after = rows.first.get_attribute('data-project-id')
        require(after != before, 'Full workspace sidebar kept the first page after Next')
        ids = [int(rows.nth(i).get_attribute('data-project-id')) for i in range(2)]
        for i, pid in enumerate(ids):
            if i:
                page.locator('#hamburger').click()
            sidebar.locator(f'[data-project-id="{pid}"]').click()
            expect(sidebar).to_have_count(0)
            expect(page.locator('#projectName')).to_have_text(client.get_project(pid)['name'])
            page.wait_for_function("document.getElementById('view-project').contains(document.activeElement) || document.activeElement === document.getElementById('main')")
        snap(page, evidence, 'full-sidebar-second-selection')
        page.locator('#mobileWorkspaceReturn').click()
        expect(action(page, 'tab', 'more')).to_have_attribute('aria-current', 'page')
        return {'page': 2, 'first_page_first_id': int(before), 'second_page_first_id': int(after),
                'selected_project_ids': ids, 'first_row_visible_after_paging': True}


def simulated_read_only(browser, client, fixture, evidence, errors):
    from playwright.sync_api import expect
    item = fixture['projects']['files']
    intercepts = []
    with browser_page(browser, 390, errors) as page:
        def status(route):
            intercepts.append(route.request.method)
            route.fulfill(status=200, json={'status': 'expired', 'mode': 'read_only',
                                           'message': '隔离模拟：授权已到期，当前为只读模式'})
        page.route('**/api/license/status', status)
        login_page(page, client, 'mobile_editor', ACCOUNT_PASSWORD)
        mobile_home(page)
        page.wait_for_function("applicationAccessMode === 'read_only'")
        require(intercepts and set(intercepts) == {'GET'}, 'No simulated GET license response reached the UI')
        mobile_notice = page.locator(MOBILE + ' [data-mobile-access]')
        expect(mobile_notice).to_be_visible()
        expect(mobile_notice).to_contain_text('只读')
        snap(page, evidence, 'simulated-read-only-mobile-notice')
        search_for(page, item['number'], 'active')
        open_project(page, item)
        trigger = open_preview(page, item)
        snap(page, evidence, 'simulated-read-only-preview')
        page.go_back(wait_until='commit')
        expect(trigger).to_be_focused()
        action(page, 'legacy', 'project').click()
        page.locator('#project-tab-info').click()
        expect(page.locator('#appAccessBanner')).to_contain_text('只读')
        expect(page.locator('#infoNotes')).to_be_disabled()
        expect(page.locator('#infoContent').get_by_role('button', name='保存', exact=True)).to_be_disabled()
        snap(page, evidence, 'simulated-read-only-editor')
        page.locator('#mobileWorkspaceReturn').click()
        expect(page.locator(SCROLLER + ' h1')).to_have_text(item['name'])
        action(page, 'tab', 'agenda').click()
        page.locator(PICKER).fill(fixture['date'])
        expect(action(page, 'event').filter(has_text=SECOND_ROOM)).to_contain_text('14:45')
        return {'simulated_endpoint': 'GET /api/license/status', 'simulated_mode': 'read_only',
                'actual_candidate_license_mode': 'full', 'signed_expired_license_verified': False,
                'account': 'editor', 'real_reads': ['search', 'project', 'attachment bytes', 'agenda'],
                'mobile_read_only_notice_visible': True, 'existing_edit_controls_disabled': True}


def changed_records_on_return(browser, client, fixture, evidence, errors):
    """A second authenticated session removes only records created in this run."""
    from playwright.sync_api import expect
    item = fixture['projects']['other_files']
    with browser_page(browser, 390, errors) as page:
        login_page(page, client, 'admin', client.password)
        mobile_home(page)
        search_for(page, GROUP, 'active')
        second = list_after(page, lambda: action(page, 'page', 2).click(), GROUP, 'active', 2)
        ids = [p['id'] for p in second['items']]
        index = ids.index(item['id'])
        neighbours = [ids[index - 1], ids[index + 1]]
        row = action(page, 'project', item['id'])
        row.evaluate("e => e.scrollIntoView({block:'center', behavior:'instant'})")
        open_project(page, item)
        trigger = open_preview(page, item)
        file_id = item['file']['id']
        client.request('DELETE', f'/api/attachments/{file_id}')
        remaining = client.request('GET', f"/api/projects/{item['id']}/attachments")
        require(not any(a['id'] == file_id for a in remaining), 'The synthetic attachment did not leave the project')
        page.go_back(wait_until='commit')
        expect(page.locator(PREVIEW)).to_have_count(0)
        expect(page.locator(SCROLLER + ' h1')).to_have_text(item['name'])
        expect(action(page, 'section', 'files')).to_have_attribute('aria-pressed', 'true')
        expect(trigger).to_have_count(0)
        expect(page.locator(SCROLLER)).to_contain_text('暂无附件')
        snap(page, evidence, 'removed-attachment-return')
        client.request('DELETE', f"/api/projects/{item['id']}")
        require(project_query(client, item['number'], status='all')['total'] == 0,
                'The synthetic project remained in the candidate project list after removal')
        action(page, 'back').click()
        expect(page.locator(SEARCH)).to_have_value(GROUP)
        expect(action(page, 'filter', 'active')).to_have_attribute('aria-pressed', 'true')
        expect(action(page, 'page', 1)).to_be_visible()
        expect(row).to_have_count(0)
        page.wait_for_function("""ids => document.activeElement?.dataset.mAction === 'project'
            && ids.includes(Number(document.activeElement.dataset.key))""", arg=neighbours)
        recovered = int(page.evaluate('document.activeElement.dataset.key'))
        expect(action(page, 'project', recovered)).to_be_in_viewport()
        snap(page, evidence, 'removed-project-neighbour')
        return {'removed_file_id': file_id, 'project_moved_to_recycle_bin': item['id'],
                'retained_page': 2, 'retained_filter': 'active', 'focused_neighbour': recovered}


MOBILE_CHECKS = {
    'fresh mobile login', 'cross-year name, number and purchaser', 'second page, files and history',
    'cross-month agenda and selected opening', 'delayed search and failed request retry',
    'viewport, themes and full workspace',
}
REQUIRED = MOBILE_CHECKS | {
    'candidate SHA-256', 'compatible isolated startup', 'version and valid license', 'real synthetic fixtures',
    'desktop startup at 769 and 1440', 'full mobile sidebar pagination and selection', 'viewer permissions', 'editor permissions',
    'simulated read-only license UI', 'changed records on return', 'no unhandled browser errors',
    'candidate and authorization inputs unchanged',
}


def verify(args):
    from playwright.sync_api import sync_playwright
    evidence = args.evidence.resolve()
    evidence.mkdir(parents=True, exist_ok=False)
    candidate = args.candidate.resolve()
    report = Report(emit=True)
    report.metadata.update(expected_version=args.expected_version, candidate_sha256=args.sha256.lower(),
                           system=platform.platform(), python=sys.version.split()[0],
                           edition='compatible', complete_release_acceptance=False,
                           manual_checks=['physical phone, soft keyboard and back gesture',
                                          'expired signed compatibility license and read-only license mode',
                                          'native desktop host and external network'])
    protected = {}
    try:
        report.check('candidate SHA-256', lambda: require_windows_candidate(candidate, args.sha256))
        fixtures = args.compatible_license_dir.resolve(strict=True)
        require((fixtures / 'license.dat').is_file(), 'A compatible test authorization fixture is required')
        protected = {path: sha256(path) for path in
                     [fixtures / n for n in ('license.dat', '.license_state.bin', 'license_public_key.pem')]
                     if path.is_file()}
        with tempfile.TemporaryDirectory(prefix='pm-mobile-workspace-owned-') as directory:
            root = Path(directory)
            with compatible_client(candidate, root, 'candidate', fixtures, root / 'profile') as client:
                report.check('compatible isolated startup', lambda: start_isolated(client))
                def version():
                    system = client.request('GET', '/api/system-info')['version']
                    health = client.request('GET', '/health')['version']
                    actual = client.request('GET', '/api/license/status')['mode']
                    require(all(v.removeprefix('v') == args.expected_version.removeprefix('v')
                                for v in (system, health)), f'Actual version is {system} / {health}')
                    require(actual == 'full', 'Synthetic compatibility fixture did not enable licensed access')
                    return {'system': system, 'health': health, 'license_mode': actual}
                report.check('version and valid license', version)
                fixture = report.check('real synthetic fixtures', lambda: seed(client, root))
                errors = []
                with sync_playwright() as playwright:
                    browser, metadata = launch_browser(playwright, args.browser_executable)
                    report.metadata['browser'] = metadata
                    try:
                        def independent(name, check):
                            try:
                                report.check(name, check)
                            except Exception:
                                # Each independent browser context still records its own evidence.
                                pass
                        independent('desktop startup at 769 and 1440', lambda: desktop_start(browser, client, evidence, errors))
                        with browser_page(browser, 390, errors) as page:
                            def mobile_login():
                                with browser_page(browser, 768, errors) as boundary:
                                    login_page(boundary, client, 'admin', client.password)
                                    mobile_home(boundary)
                                login_page(page, client, 'admin', client.password)
                                mobile_home(page)
                                snap(page, evidence, 'mobile-start-390')
                                return {'widths': [390, 768], 'form_login': True, 'initial_tab': 'projects'}
                            try:
                                report.check('fresh mobile login', mobile_login)
                                for title, check in [
                                    ('cross-year name, number and purchaser', lookup_checks),
                                    ('second page, files and history', attachment_checks),
                                    ('cross-month agenda and selected opening', agenda_checks),
                                    ('delayed search and failed request retry', retry_and_stale),
                                    ('viewport, themes and full workspace', responsive_checks),
                                ]:
                                    report.check(title, lambda: check(page, fixture, evidence))
                            except Exception:
                                if urlsplit(page.url).path != '/login':
                                    snap(page, evidence, 'mobile-failure')
                        if any(c['name'] == 'fresh mobile login' and c['passed'] for c in report.checks):
                            independent('full mobile sidebar pagination and selection',
                                        lambda: legacy_sidebar(browser, client, evidence, errors))
                            for role in ('viewer', 'editor'):
                                independent(role + ' permissions',
                                            lambda: account_checks(browser, client, fixture, evidence, errors, role))
                            independent('simulated read-only license UI',
                                        lambda: simulated_read_only(browser, client, fixture, evidence, errors))
                            independent('changed records on return',
                                        lambda: changed_records_on_return(browser, client, fixture, evidence, errors))
                        report.check('no unhandled browser errors', lambda: require(not errors, repr(errors)))
                    finally:
                        browser.close()
    except Exception as error:
        report.metadata['error'] = f'{type(error).__name__}: {error}'
    finally:
        if protected:
            def inputs_unchanged():
                require(sha256(candidate) == args.sha256.lower() and all(
                    p.is_file() and sha256(p) == digest for p, digest in protected.items()),
                    'Candidate or an original compatible authorization fixture changed')
            try:
                report.check('candidate and authorization inputs unchanged', inputs_unchanged)
            except Exception as error:
                report.metadata['error'] = str(error)
    result = report.result()
    result['scope'] = 'Windows EXE, loopback HTTP, headless Chromium and synthetic projects'
    result['missing_required_checks'] = sorted(REQUIRED - {c['name'] for c in report.checks if c['passed']})
    result['passed'] = result['passed'] and not result['missing_required_checks']
    result['screenshots'] = sorted(p.name for p in evidence.glob('*.png'))
    (evidence / 'mobile-workspace-exe-acceptance.json').write_text(
        json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--candidate', type=Path, required=True)
    parser.add_argument('--sha256', required=True, help='Expected SHA-256 of the Windows candidate')
    parser.add_argument('--expected-version', required=True)
    parser.add_argument('--evidence', type=Path, required=True, help='New directory for JSON and screenshots')
    parser.add_argument('--compatible-license-dir', type=Path, required=True,
                        help='Dedicated local test authorization fixture directory')
    parser.add_argument('--browser-executable', type=Path)
    result = verify(parser.parse_args())
    print(json.dumps({key: result[key] for key in ('passed', 'total', 'failed', 'missing_required_checks')},
                     ensure_ascii=False))
    return 0 if result['passed'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
