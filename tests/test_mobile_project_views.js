'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require('jsdom');

const frontend = path.join(__dirname, '..', 'source', 'frontend');
const core = fs.readFileSync(path.join(frontend, '01-core.js'), 'utf8');
const viewPath = path.join(frontend, '31-mobile-project-views.js');

const firstOpening = {
    key: 'first', name: '第一包开标', state: 'done', plan: '2026-11-30 09:00',
    actual: '2026-11-30 09:18', venue: '第一会议室', historical: true,
};
const secondOpening = {
    key: 'second', name: '第二包开标', state: 'pending', plan: '2026-12-04 00:00（时分待核）',
    actual: '', venue: '中心大楼二楼 · 综合交易室（东区）',
};
function project(changes = {}) {
    return {
        id: 73, number: '采购-2026-073', name: '跨校区公共设施采购',
        buyer: '学校联合采购中心', method: '公开招标', status: '进行中',
        currentStage: '样品确认', next: secondOpening, last: firstOpening,
        opening: secondOpening, steps: [firstOpening, secondOpening], files: [],
        ...changes,
    };
}
const list = changes => ({
    query: '', filter: 'active', page: 1, pageSize: 100, items: [], total: null,
    hasMore: false, loading: false, error: '', ...changes,
});

function fixture(t) {
    const dom = new JSDOM('<!doctype html><html lang="zh-CN"><body></body></html>', {
        url: 'http://localhost/', runScripts: 'outside-only',
    });
    t.after(() => dom.window.close());
    dom.window.eval(core);
    // Presentation consumes the adapter's contract. A selected event can point at a historical opening.
    dom.window.MobileProjectData = {
        today: () => '2026-12-04',
        describe: (raw, key) => key === 'first' ? { ...raw, opening: firstOpening } : raw,
    };
    assert.ok(fs.existsSync(viewPath), '手机项目视图入口应已实现');
    dom.window.eval(fs.readFileSync(viewPath, 'utf8'));
    const views = dom.window.MobileProjectViews;
    assert.ok(views, '应向工作区注册 MobileProjectViews');
    const body = dom.window.document.body;
    return {
        views,
        show(markup) {
            body.innerHTML = markup;
            return body;
        },
    };
}
function actions(root, name) {
    return [...root.querySelectorAll('button[data-m-action]')].filter(button => button.dataset.mAction === name);
}

test('手机壳保留一个主内容区、逐级返回、项目/日程/更多和读屏反馈', t => {
    const { views, show } = fixture(t);
    const root = show(views.shell());
    assert.equal(root.querySelectorAll('[data-mobile-scroll]').length, 1);
    assert.ok(root.querySelector('[data-mobile-brand]').textContent.includes('项目管理系统'));
    assert.equal(root.querySelector('[data-mobile-back]').dataset.mAction, 'back');
    assert.equal(root.querySelector('[data-mobile-live]').getAttribute('aria-live'), 'polite');
    const nav = actions(root.querySelector('nav'), 'tab');
    assert.deepEqual(nav.map(button => button.dataset.key), ['projects', 'agenda', 'more']);
    assert.deepEqual(nav.map(button => button.textContent.trim()), ['项目', '日程', '更多']);
    assert.ok(nav.every(button => button.querySelector('[data-ui-icon]')));
    assert.ok([...root.querySelectorAll('button')].every(button => button.type === 'button'));
});

test('搜索、范围与逐页更新分开，使用服务端项目 ID、总数和相邻页码', t => {
    const { views, show } = fixture(t);
    const query = '采购 "东区" <二包>';
    const paged = list({ query, filter: 'all', items: [project()], page: 2, total: 205, hasMore: true });
    const root = show(views.projects(paged));
    const search = root.querySelector('[data-mobile-search]');
    assert.equal(search.value, query);
    assert.match(search.getAttribute('aria-label'), /名称.*编号.*采购人/);
    assert.ok(!actions(root, 'clear')[0].hidden);
    assert.equal(actions(root, 'filter').find(button => button.getAttribute('aria-pressed') === 'true').dataset.key, 'all');
    const results = root.querySelector('[data-mobile-results]');
    assert.ok(!results.contains(search));
    assert.match(results.textContent, /205\s*项/);
    assert.deepEqual(actions(results, 'page').map(button => button.dataset.key), ['1', '3']);
    const row = actions(results, 'project')[0];
    assert.equal(row.dataset.key, '73');
    assert.equal(row.dataset.anchor, 'project-73');
    for (const text of ['采购-2026-073', '跨校区公共设施采购', '样品确认', '第二包开标', '2026-12-04 00:00（时分待核）']) {
        assert.ok(row.textContent.includes(text));
    }
    assert.ok(!row.textContent.includes('2026-11-30'));
    assert.equal(show(views.results(paged)).querySelector('[data-mobile-search]'), null);
});

test('请求中、失败、空范围与未知总数各有正确操作', t => {
    const { views, show } = fixture(t);
    const empty = show(views.results(list({ query: '旧项目' })));
    assert.ok(actions(empty, 'filter').some(button => button.dataset.key === 'all'));
    assert.doesNotMatch(empty.textContent, /0\s*项/);
    const allEmpty = show(views.results(list({ query: '旧项目', filter: 'all', total: 0 })));
    assert.equal(actions(allEmpty, 'filter').length, 0);
    assert.match(allEmpty.textContent, /0\s*项/);
    const failed = show(views.results(list({ error: '连接中断' })));
    assert.match(failed.textContent, /连接中断/);
    assert.equal(actions(failed, 'retry').length, 1);
    const pending = show(views.results(list({ loading: true })));
    assert.match(pending.textContent, /正在/);
    assert.equal(actions(pending, 'retry').length, 0);
});

test('项目列表只以有实际时间的完成节点显示最近完成，保留逾期提示', t => {
    const { views, show } = fixture(t);
    const closed = project({ status: '已终止', currentStage: '已终止', next: null, last: { ...firstOpening, actual: '' } });
    const row = data => actions(show(views.results(list({ items: [data] }))), 'project')[0].textContent;
    assert.match(row(closed), /已终止/);
    assert.doesNotMatch(row(closed), /最近完成|2026-11-30|暂未安排/);
    assert.match(row({ ...closed, last: firstOpening }), /最近完成/);
    assert.match(row({ ...closed, last: firstOpening }), /2026-11-30 09:18/);
    assert.match(row(project({ next: null })), /暂未安排/);
    assert.match(row(project({ next: { ...secondOpening, overdue: true } })), /逾期/);
});

test('点进已跳过或移除的未来开标时，原计划和地点保留明确的状态', t => {
    const {views,show} = fixture(t);
    for (const [state,label] of [['skipped','已跳过'],['removed','已移除']]) {
        const opening = {...secondOpening,state,skipped:state === 'skipped',historical:false};
        const root = show(views.detail(project({opening}), 'summary', 'second'));
        const section = root.querySelector('.mws-opening');
        assert.ok(section.querySelector('h3').textContent.includes(label));
        assert.match(section.textContent,/原计划时间/);
        assert.equal(section.querySelector('[data-mobile-venue]').textContent,opening.venue);
        assert.match(section.textContent,/原登记地点/);
        assert.equal(actions(section,'copy').length,0);
    }
});

test('概览显示从日程选中的开标记录，将计划、实际、历史和完整地点对应起来', t => {
    const { views, show } = fixture(t);
    const root = show(views.detail(project(), 'summary', 'first'));
    assert.equal(root.querySelector('h1').textContent, '跨校区公共设施采购');
    assert.match(root.textContent, /历史开标/);
    assert.match(root.textContent, /第一包开标/);
    assert.match(root.textContent, /计划[\s\S]*2026-11-30 09:00/);
    assert.match(root.textContent, /实际[\s\S]*2026-11-30 09:18/);
    assert.equal(root.querySelector('[data-mobile-venue]').textContent.trim(), '第一会议室');
    assert.equal(actions(root, 'copy')[0].dataset.key, '第一会议室');
    assert.ok(!root.textContent.includes(secondOpening.venue));
    assert.equal(actions(root, 'legacy')[0].dataset.key, 'project');
    assert.deepEqual(actions(root, 'section').map(button => button.dataset.anchor), ['section-summary', 'section-progress', 'section-files']);
});

test('缺地点、无开标和缺附件按项目内容呈现，文件按原件名及稳定 ID 打开', t => {
    const { views, show } = fixture(t);
    const unknown = show(views.detail(project({ opening: { ...secondOpening, venue: '' } }), 'summary'));
    assert.match(unknown.textContent, /地点待定/);
    assert.equal(actions(unknown, 'copy').length, 0);
    const ordinary = show(views.detail(project({ opening: null, next: null }), 'summary'));
    assert.doesNotMatch(ordinary.textContent, /开标地点|开标安排/);
    assert.match(ordinary.textContent, /暂未安排/);
    assert.match(show(views.detail(project(), 'files')).textContent, /暂无附件/);
    const filename = '采购清单 <最终版> & 副本.docx';
    const files = show(views.detail(project({ files: [{ id: 81, filename, extension: 'docx' }] }), 'files'));
    const button = actions(files, 'file')[0];
    assert.ok(button.textContent.includes(filename));
    assert.equal(button.dataset.key, '81');
    assert.equal(button.dataset.anchor, 'file-81');
    assert.equal(files.querySelector('最终版'), null);
    assert.equal(actions(files, 'section').find(tab => tab.dataset.key === 'files').getAttribute('aria-pressed'), 'true');
});

test('进度按原流程显示每个节点的状态、计划、实际与地点', t => {
    const { views, show } = fixture(t);
    const skipped = { key: 'skip', name: '澄清', state: 'skipped', plan: '', actual: '', venue: '' };
    const removed = { key: 'removed', name: '旧审查', state: 'removed', plan: '', actual: '', venue: '' };
    const root = show(views.detail(project({ steps: [firstOpening, secondOpening, skipped, removed] }), 'progress'));
    const timeline = [...root.querySelectorAll('ol li')].map(step => step.textContent);
    assert.equal(timeline.length, 4);
    assert.match(timeline[0], /第一包开标/);
    assert.match(timeline[0], /已完成/);
    assert.match(timeline[0], /09:00/);
    assert.match(timeline[0], /09:18/);
    assert.match(timeline[0], /第一会议室/);
    assert.match(timeline[1], /时分待核/);
    assert.match(timeline[2], /已跳过/);
    assert.match(timeline[3], /已移除/);
    const missing = show(views.detail(project({ steps: [{ ...secondOpening, isOpening: true, venue: '' }] }), 'progress'));
    assert.match(missing.querySelector('li').textContent, /地点待定/);
});

test('日程跨月选日并保留清晰的日期精度、项目和专用事项入口', t => {
    const { views, show } = fixture(t);
    const day = '2026-12-01';
    const event = { projectId: 73, projectNumber: '073', projectName: '学校采购',
        stageKey: 'first', label: '第一包开标', time: '00:00（时分待核）', venue: '第一会议室', status: '待办', kind: 'stage', isOpening: true };
    const root = show(views.agenda(day, { [day]: [
        event,
        { ...event, label: '业务期限', kind: 'business_deadline', itemId: 51, time: '', venue: '', isOpening: false },
        { ...event, label: '保证金退还', kind: 'deposit_refund', registrationId: 12,
            time: '', venue: '', isOpening: false, supplierName: '供应单位', balance: 0, needsRecheck: true, estimated: true },
        { ...event, label: '第二次开标', time: '16:30', venue: '' },
    ] }, false, ''));
    const picker = root.querySelector('[data-mobile-date]');
    assert.equal(picker.type, 'date');
    assert.equal(picker.value, day);
    assert.ok(picker.closest('[data-preserve-native-temporal]'));
    assert.deepEqual(actions(root, 'day').map(button => button.dataset.key), ['2026-11-29', '2026-11-30', day, '2026-12-02', '2026-12-03']);
    assert.equal(actions(root, 'day').find(button => button.getAttribute('aria-pressed') === 'true').dataset.anchor, 'day-' + day);
    assert.deepEqual(actions(root, 'event').map(button => button.dataset.key), ['0', '1', '2', '3']);
    assert.deepEqual(actions(root, 'event-detail').map(button => button.dataset.key), ['1', '2']);
    assert.match(actions(root, 'event')[1].textContent, /12月1日/);
    for (const text of ['学校采购', '第一会议室', '地点待定', '00:00（时分待核）', '供应单位', '待复核', '0 元']) {
        assert.ok(root.textContent.includes(text));
    }
    assert.match(root.textContent, /预估/);
    assert.ok(!root.querySelector('button button'));
});

test('日程没有记录、尚在加载或失败时仍能选日期，失败可重试', t => {
    const { views, show } = fixture(t);
    const render = (...state) => show(views.agenda('2026-12-06', {}, ...state));
    assert.match(render(false, '').textContent, /没有安排|暂无安排/);
    assert.ok(render(true, '').querySelector('[data-mobile-date]'));
    const error = render(false, '本月读取失败');
    assert.match(error.textContent, /本月读取失败/);
    assert.ok(error.querySelector('[data-mobile-date]'));
    assert.equal(actions(error, 'retry').length, 1);
});

test('用户给出的名称、编号、地址、错误内容在文字和按钮属性中完整保真', t => {
    const { views, show } = fixture(t);
    const incoming = '<em lang="ja">校区</em> & "东区"';
    const example = project({
        number: incoming, name: incoming, buyer: incoming, currentStage: incoming,
        opening: { ...secondOpening, venue: incoming },
    });
    const detail = show(views.detail(example, 'summary'));
    assert.equal(detail.querySelector('h1').textContent, incoming);
    assert.equal(actions(detail, 'copy')[0].dataset.key, incoming);
    assert.equal(detail.querySelector('em[lang="ja"]'), null);
    const page = show(views.projects(list({ query: incoming, items: [example] })));
    assert.equal(page.querySelector('[data-mobile-search]').value, incoming);
    assert.ok(page.textContent.includes(incoming));
    assert.equal(page.querySelector('em[lang="ja"]'), null);
    const error = show(views.results(list({ error: incoming })));
    assert.ok(error.textContent.includes(incoming));
    assert.equal(error.querySelector('em[lang="ja"]'), null);
});

test('更多保留完整看板、显示/系统设置、原有通知与账户入口', t => {
    const { views, show } = fixture(t);
    const root = show(views.more());
    assert.deepEqual(actions(root, 'legacy').map(button => button.dataset.key).sort(), ['appearance', 'dashboard', 'procure', 'settings']);
    assert.equal(actions(root, 'notifications').length, 1);
    const account = actions(root, 'account')[0];
    assert.equal(account.getAttribute('aria-controls'), 'userMenu');
    assert.equal(account.getAttribute('aria-expanded'), 'false');
    for (const text of ['总览看板', '采购方式看板', '显示设置', '系统设置', '通知', '账户', '完整工作区']) {
        assert.ok(root.textContent.includes(text));
    }
});


test('手机宽度下保留一处滚动、可达底栏和完整文字，完整工作区与桌面恢复自身布局', async t => {
    const { chromium } = require('playwright');
    const styleFolder = path.join(__dirname, '..', 'src', 'project_manager', 'static');
    const stylePath = path.join(styleFolder, 'css', 'mobile-workspace.css');
    const { views } = fixture(t);
    const projectList = list({
        total: 38, query: '校区',
        items: Array.from({ length: 38 }, (_, index) =>
            project({ id: index + 1, number: 'A'.repeat(65), name: '校区教学设备及运行维护服务采购项目'.repeat(3) })),
    });
    const edge = process.env.PM_EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
    const browser = await chromium.launch({ headless: true, ...(fs.existsSync(edge) ? { executablePath: edge } : {}) });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 390, height: 780 } });
    await page.setContent('<body class="mobile-browsing"><div id="app"><aside class="sidebar" id="sidebar"></aside>' +
        '<main class="main" id="main"><button id="hamburger" class="hamburger">菜单</button>' +
        '<button id="mobileWorkspaceReturn">返回手机查询</button></main><section id="mobileWorkspace">' +
        views.shell() + '</section><button id="userBtn" class="user-btn">账户</button>' +
        '<button id="notifBellBtn" class="notif-bell-btn">通知</button><div id="userMenu"></div></div></body>');
    await page.addStyleTag({ path: path.join(styleFolder, 'style.css') });
    if (fs.existsSync(stylePath)) await page.addStyleTag({ path: stylePath });
    await page.addScriptTag({ path: path.join(frontend, '00-icons.js') });
    const scroll = page.locator('[data-mobile-scroll]');
    await scroll.evaluate((node, content) => { node.innerHTML = content; }, views.projects(projectList));
    const scoped = page.locator('#mobileWorkspace');
    for (const width of [320, 390, 430, 768]) {
        await page.setViewportSize({ width, height: 780 });
        for (const theme of ['default', 'blue', 'green', 'dark']) {
            await page.evaluate(value => {
                document.documentElement.dataset.theme = value;
                document.documentElement.dataset.uiSize = 'large';
            }, theme);
            assert.ok(await scoped.isVisible(), '手机首页应可见');
            assert.equal(await page.locator('#main').isVisible(), false, '手机浏览时应收起原主区域');
            assert.equal(await page.locator('.sidebar').isVisible(), false);
            assert.equal(await page.locator('#userBtn').isVisible(), false);
            assert.equal(await page.locator('#notifBellBtn').isVisible(), false);
            const layout = await scoped.evaluate(root => {
                const viewport = root.querySelector('[data-mobile-scroll]');
                const nav = root.querySelector('nav');
                viewport.scrollTop = viewport.scrollHeight;
                const last = root.querySelector('[data-anchor="project-38"]').getBoundingClientRect();
                return {
                    fits: viewport.scrollWidth <= viewport.clientWidth + 1,
                    scrollable: viewport.scrollTop > 0,
                    lastVisible: last.bottom <= nav.getBoundingClientRect().top + 1,
                    navVisible: nav.getBoundingClientRect().bottom <= window.innerHeight + 1,
                    smallTargets: [...root.querySelectorAll('button:not([hidden]),input')].filter(item => {
                        const rect = item.getBoundingClientRect();
                        return rect.width < 44 || rect.height < 44;
                    }).map(item => item.dataset.anchor || item.textContent),
                };
            });
            assert.deepEqual(layout, { fits: true, scrollable: true, lastVisible: true, navVisible: true, smallTargets: [] }, width + 'px / ' + theme);
        }
    }
    await page.setViewportSize({ width: 390, height: 780 });
    await scroll.evaluate((node, content) => {
        node.innerHTML = content;
        node.scrollTop = 0;
    }, views.detail(project(), 'summary'));
    const address = await scoped.locator('[data-mobile-venue]').boundingBox();
    const footer = await scoped.locator('nav').boundingBox();
    assert.ok(address.y + address.height < footer.y, '390px 项目详情首屏应完整显示示例开标地点');
    await page.addScriptTag({ path: path.join(frontend, '17-datetime-picker.js') });
    await scroll.evaluate((node, content) => { node.innerHTML = content; }, views.agenda('2026-12-04', {}, false, ''));
    await page.evaluate(() => window.PMDateTime.refresh());
    assert.ok(await scoped.locator('[data-mobile-date]').isVisible(), '日期原生入口应持续可操作');
    await page.evaluate(() => { document.body.className = 'mobile-full-workspace'; });
    for (const width of [320, 390, 768]) {
        await page.setViewportSize({ width, height: 780 });
        const back = await page.locator('#mobileWorkspaceReturn').boundingBox();
        const menu = await page.locator('#hamburger').boundingBox();
        assert.ok(back && menu && back.x >= menu.x + menu.width, '返回按钮应避开侧栏菜单');
        assert.equal(await scoped.isVisible(), false);
    }
    await page.setViewportSize({ width: 769, height: 780 });
    assert.equal(await page.locator('#mobileWorkspaceReturn').isVisible(), false);
    assert.equal(await scoped.isVisible(), false);
    assert.ok(await page.locator('#main').isVisible());
});
