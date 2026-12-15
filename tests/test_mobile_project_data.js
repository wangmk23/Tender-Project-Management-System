'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const {JSDOM} = require('jsdom');

const frontend = path.join(__dirname, '..', 'source', 'frontend');
const businessScripts = ['01-core', '02-projects', '05-views', '09-command-center', '10-chart-board',
    '11-stage-settings', '22-procurement-methods', '24-ui-preferences', '30-mobile-project-data'];
const now = Date.parse('2026-12-03T16:05:00Z'); // Beijing, December 4 at 00:05

function application(t, api) {
    const dom = new JSDOM('', {url: 'http://localhost/', runScripts: 'outside-only'});
    t.after(() => dom.window.close());
    const ctx = dom.getInternalVMContext();
    ctx.Date = class extends dom.window.Date {
        constructor(...args) { super(...(args.length ? args : [now])); }
        static now() { return now; }
    };
    ctx.CURRENT_USER = {id: 8};
    ctx.localStorage.setItem('pm_ui_preferences_v1:8',
        JSON.stringify({version: 1, values: {sort: 'number_desc'}}));
    for (const name of businessScripts) {
        const file = name + '.js';
        vm.runInContext(fs.readFileSync(path.join(frontend, file), 'utf8'), ctx, {filename: file});
    }
    if (api) ctx.api = api;
    return {data: ctx.MobileProjectData, ctx};
}

test('remote search covers all years and preserves server totals, page order and account sorting', async t => {
    const requests = [];
    const items = [{id: 21, name: '采购设备', number: 'TEST-021', purchaser: '实验中心'}];
    const {data} = application(t, async (method, path) => {
        assert.equal(method, 'GET');
        const url = new URL(path, 'http://localhost/');
        assert.equal(url.pathname, '/api/projects');
        requests.push(url.searchParams);
        if (requests.length === 1) return {items, page: 2, total: 214, page_size: 100, has_more: true};
        return {items: [], page: 1, page_size: 100, has_more: false};
    });
    const query = '采购 & A+1';
    const result = await data.list({query: '  ' + query + ' ', filter: 'active', page: 2});
    const args = requests[0];
    assert.equal(args.get('q'), query);
    assert.equal(args.get('year'), 'all');
    assert.equal(args.get('status'), 'active');
    assert.equal(args.get('compact'), '1');
    assert.equal(args.get('paginated'), '1');
    assert.equal(args.get('sort'), 'number_desc');
    assert.equal(args.get('page'), '2');
    assert.equal(args.get('page_size'), '100');
    assert.equal(result.items, items);
    assert.deepEqual([result.page, result.pageSize, result.total, result.hasMore], [2, 100, 214, true]);
    const second = await data.list({query, filter: 'all', page: 1});
    assert.equal(requests[1].get('year'), 'all');
    assert.equal(requests[1].get('status') || 'all', 'all');
    assert.equal(requests[1].get('q'), query);
    assert.equal(second.total, null, 'incomplete metadata must not present a guessed count');
});

test('legacy array search filters, sorts and pages the whole visible set before taking page two', async t => {
    const active = Array.from({length: 102}, (_, i) => ({id: i + 1, number: 'TEST-' + (i + 1),
        name: '检验设备', purchaser: '实验中心', year: i % 2 ? '2026' : '2018', progress: 30}));
    const completed = {id: 150, number: 'H-150', name: '历史归档', purchaser: '实验中心', progress: 100};
    const failed = {id: 151, number: 'H-151', name: '历史终止', purchaser: '实验中心', is_terminated: true};
    const unconnected = {id: 152, number: 'H-152', name: '教学用具', purchaser: '培训部', progress: 10};
    const records = Object.freeze([completed, ...active, failed, unconnected]);
    const {data} = application(t, async () => records);
    const page = await data.list({query: '实验中心', filter: 'active', page: 2});
    assert.equal(page.total, 102);
    assert.deepEqual(Array.from(page.items, row => row.id), [2, 1]);
    assert.equal(page.hasMore, false);
    const all = await data.list({query: '历史', filter: 'all'});
    assert.deepEqual(Array.from(all.items, row => row.id), [151, 150]);
    assert.deepEqual(Array.from((await data.list({query: 'test-2', filter: 'all'})).items,
        row => row.id), [29, 28, 27, 26, 25, 24, 23, 22, 21, 20, 2]);
});

test('detail returns the full project by id and drops late selections and invalidated detail reads', async t => {
    const pending = new Map();
    const {ctx, data} = application(t, (method, url) => new Promise(resolve => {
        assert.equal(method, 'GET');
        pending.set(url, resolve);
    }));
    const old = data.detail(11);
    const current = data.detail('12');
    const project = {id: 12, number: 'B12', name: '当前项目', attachments: [{id: 31, filename: '原件.pdf'}]};
    pending.get('/api/projects/12')(project);
    assert.equal(await current, project);
    pending.get('/api/projects/11')({id: 11, name: '旧项目'});
    assert.equal(await old, null);
    const revoked = data.detail(12);
    ctx.dropProjectDetail(12);
    pending.get('/api/projects/12')({id: 12, name: '回收前的响应'});
    assert.equal(await revoked, null);
});

function procurement() {
    const file = {id: 31, filename: '二号馆采购清单.pdf', project_id: 9, file_type: 'pdf'};
    return {id: 9, number: 'ZB-9', name: '馆藏采购', purchaser: '工程部', method: '公开招标', progress: 30,
        current_stage_key: 'later', attachments: [file], registrations: [{attachments: [{id: 99}]}],
        stages: [
            {key: 'late-tie', order: 6, name: '相同时刻第二项', planned_at: '2026-12-01T09:15'},
            {key: 'later', order: 1, name: '第一场', modules: ['bid_opening'], planned_at: '2026-12-01T11:00', opening_location: '一楼大厅'},
            {key: 'day-only', order: 3, name: '只填日期', planned_at: '2026-12-01'},
            {key: 'early', order: 4, name: '第二场', modules: ['bid_opening'], planned_at: '2026-12-01T09:15', opening_location: '  二号楼三层开标室  '},
            {key: 'archived-opening', order: 0, name: '首次开标', modules: ['bid_opening'], completed: true,
                planned_at: '2026-09-01T13:00', completed_at: '2026-09-01T14:10', opening_location: '原地址'},
            {key: 'bid_opening', order: 7, name: '评审', modules: ['evaluation'], opening_location: '不属于该模块'},
            {key: 'skip', order: 8, name: '跳过', skipped: true, completed: true, planned_at: '2020-01-01', completed_at: '2027-01-01T12:00'},
            {key: 'remove', order: 9, name: '已移除', template_removed: true, planned_at: '2018-01-01'},
        ]};
}

test('workspace current stage, earliest pending plan, opening venue, and attachment originals stay distinct', t => {
    const {data} = application(t);
    const project = procurement();
    const result = data.describe(project);
    assert.deepEqual([result.id, result.number, result.name, result.buyer, result.method, result.status],
        [9, 'ZB-9', '馆藏采购', '工程部', '公开招标', '进行中']);
    assert.equal(result.currentStage, '第一场');
    assert.deepEqual([result.next.key, result.next.plan, result.next.overdue], ['early', '2026-12-01 09:15', true]);
    assert.deepEqual([result.opening.key, result.opening.venue, result.opening.historical], ['early', '二号楼三层开标室', false]);
    assert.equal(result.last.key, 'archived-opening');
    assert.equal(result.last.actual, '2026-09-01 14:10');
    assert.deepEqual(Array.from(result.steps, step => step.state), ['done', 'current', 'pending', 'pending', 'pending', 'pending', 'skipped', 'removed']);
    assert.equal(result.steps.find(step => step.key === 'bid_opening').venue, '');
    assert.equal(result.files.length, 1);
    assert.equal(result.files[0], project.attachments[0]);
    const historic = data.describe(project, 'archived-opening').opening;
    assert.deepEqual([historic.historical, historic.venue, historic.plan, historic.actual],
        [true, '原地址', '2026-09-01 13:00', '2026-09-01 14:10']);
    assert.equal(data.describe(project, 'later').opening.venue, '一楼大厅');
    assert.equal(data.describe({id: 99, stages: [project.stages.find(s => s.key === 'bid_opening')]}).opening, null);
});

test('closed and completed projects only report actual finished stages and genuine historic openings', t => {
    const {data} = application(t);
    const base = procurement();
    base.stages.push({key: 'finish', name: '验收', completed: true, completed_date: '2026-10-18'});
    for (const [closing, status] of [[{progress: 100}, '已完成'], [{is_terminated: true}, '已终止'],
        [{is_terminated: true, terminated_type: 'liubiao'}, '流标'], [{is_terminated: true, terminated_type: 'feibiao'}, '废标']]) {
        const model = data.describe({...base, ...closing});
        assert.equal(model.status, status);
        assert.equal(model.currentStage, status);
        assert.equal(model.next, null);
        assert.equal(model.last.actual, '2026-10-18');
        assert.equal(model.opening.key, 'archived-opening');
        assert.equal(model.opening.historical, true);
    }
    const empty = data.describe({id: 9, is_terminated: true, completed_at: '2026-11-01',
        stages: [{key: 'bid_opening', planned_at: '2026-12-09'}, {key: 'skip', skipped: true, completed: true, completed_date: '2026-11-01'}]});
    assert.equal(empty.next, null);
    assert.equal(empty.last, null);
    assert.equal(empty.opening, null);
});

test('stage precision distinguishes date-only, legacy midnight, explicit minutes and Beijing offsets', t => {
    const {data} = application(t);
    const steps = [
        {key: 'date', planned_at: '2026-12-04'},
        {key: 'ambiguous', planned_at: '2026-12-04T00:00:00'},
        {key: 'split', planned_date: '2026-12-04', planned_time: '00:00'},
        {key: 'offset', planned_at: '2026-12-03T17:10:00Z'},
        {key: 'seconds', planned_at: '2026-12-04T00:00:30'},
        {key: 'complete', completed: true, completed_date: '2026-12-04', completed_at: '2026-12-04T00:00'},
        {key: 'invalid', planned_at: '2026-02-30T10:40'},
    ];
    const project = {id: 5, method: '公开招标', stages: steps};
    const result = data.describe(project);
    assert.equal(data.today(), '2026-12-04');
    assert.deepEqual(Array.from(result.steps, step => step.plan), ['2026-12-04', '2026-12-04 00:00（时分待核）',
        '2026-12-04 00:00', '2026-12-04 01:10', '2026-12-04 00:00', '', '']);
    assert.deepEqual(Array.from(result.steps.slice(0, 4), step => step.overdue), [false, true, true, false]);
    assert.equal(result.last.actual, '2026-12-04 00:00');
    assert.equal(result.next.key, 'ambiguous');
    assert.equal(data.describe({id: 7, stages: [{key: 'empty'}]}).next, null);
});

test('变更流程后仅存的已完成开标仍有实际时间、原地点和办理状态', async t => {
    const stage = {key:'old-session', name:'原开标', modules:['bid_opening'], template_removed:true,
        completed:true, planned_at:'2026-12-04T09:10', completed_at:'2026-12-04T09:17', opening_location:'原开标室'};
    const event = {project_id:9, stage_key:stage.key, stage_name:stage.name, is_opening:true, ...stage};
    const {data} = application(t, async () => ({cells:[{date_str:'2026-12-04',events:[event]}]}));
    const summary = data.describe({id:9,progress:100,stages:[stage]});
    assert.equal(summary.last?.actual,'2026-12-04 09:17');
    assert.equal(summary.opening?.venue,'原开标室');
    assert.equal(summary.opening?.historical,true);
    const days = await data.month('2026-12-04');
    assert.match(days['2026-12-04'][0].status,/已完成/);
    assert.match(days['2026-12-04'][0].status,/已移除/);
});

test('month groups by Beijing date, orders times and preserves deadline, refund and recheck targets', async t => {
    const day = '2026-12-04';
    const base = {project_id: 9, project_name: '馆藏采购', project_number: 'ZB-9'};
    const rows = [
        {...base, stage_key: 'evaluation', stage_name: '评审', is_opening: false, opening_location: '已失效', planned_at: day + 'T10:30'},
        {...base, kind: 'deposit_refund', stage_name: '保证金处理复核', stage_key: 'deposit_refund', event_id: '9:registration:51:review_at', planned_at: day, needs_recheck: true, supplier_name: '乙厂', balance: '1800'},
        {...base, stage_key: 'slot', stage_name: '二次开标', is_opening: true, planned_time: '00:00', planned_at: day + 'T00:00:00', opening_location: '东楼长地址'},
        {...base, stage_key: 'unlocated', stage_name: '现场唱标', is_opening: true, planned_time: '09:30'},
        {...base, kind: 'business_deadline', stage_key: 'result', stage_name: '质疑答复', deadline_item_id: 'dl-12', planned_at: day + 'T00:00', planned_time: '00:00', needs_review: true},
        {...base, kind: 'deposit_refund', stage_key: 'deposit_refund', stage_name: '退还截止', registration_id: 52, guarantee_action: 'refund', planned_at: day, estimated: true},
    ];
    const {data} = application(t, async (method, url) => {
        assert.equal(method, 'GET');
        assert.equal(url, '/api/calendar?year=2026&month=12');
        return {cells: [{empty: true}, {date_str: '2026-12-03', events: [{...base, stage_key: 'night', stage_name: '夜班', planned_at: '2026-12-03T17:30:00Z'}]},
            {date_str: day, events: rows}, {date_str: '2026-12-05', events: []}]};
    });
    const days = await data.month(day);
    assert.equal(Array.isArray(days), false);
    assert.deepEqual(Array.from(days['2026-12-03']), []);
    assert.deepEqual(Array.from(days['2026-12-05']), []);
    const events = days[day];
    assert.deepEqual(Array.from(events, event => event.label), ['二次开标', '质疑答复', '夜班', '现场唱标', '评审', '保证金处理复核', '退还截止']);
    assert.deepEqual(Array.from(events, event => event.time), ['00:00（时分待核）', '00:00', '01:30', '09:30', '10:30', '', '']);
    const [opening, deadline, , pending, evaluation, review, refund] = events;
    assert.deepEqual([opening.kind, opening.status, opening.venue, opening.projectName, opening.projectNumber,
        opening.projectId, opening.stageKey], ['stage', '逾期未完成', '东楼长地址', '馆藏采购', 'ZB-9', 9, 'slot']);
    assert.deepEqual([deadline.kind, deadline.itemId, deadline.status], ['business_deadline', 'dl-12', '待复核']);
    assert.deepEqual([pending.isOpening, pending.venue, evaluation.isOpening, evaluation.venue], [true, '', false, '']);
    assert.deepEqual([review.kind, review.registrationId, review.guaranteeAction, review.status, review.supplierName, review.balance],
        ['deposit_refund', 51, 'review', '待复核', '乙厂', '1800']);
    assert.deepEqual([refund.registrationId, refund.guaranteeAction, refund.status], [52, 'refund', '预计日期']);
});

test('malformed responses and inaccessible records reach the retry path', async t => {
    const {data} = application(t, async (_method, url) => {
        if (url === '/api/projects/72') throw new Error('项目已移入回收站');
        return {};
    });
    await assert.rejects(data.list(), /项目列表/);
    await assert.rejects(data.month('2026-12-04'), /日程|日历/);
    await assert.rejects(data.detail(72), /回收站/);
    const partial = application(t,async () => ({cells:[{date_str:'2026-12-04',events:[]}],
        holiday_calendar:{error:'CALENDAR_EXTENSION_FAILED'}})).data;
    await assert.rejects(partial.month('2026-12-04'), /日程.*重试/);
});
