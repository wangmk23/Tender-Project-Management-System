// ── 手机端项目与日程查询 ──
globalThis.MobileProjectData = (() => {
    const dayMs = 24 * 60 * 60 * 1000;
    const beijingOffset = 8 * 60 * 60 * 1000;
    let detailSequence = 0;

    function today() {
        return new Date(Date.now() + beijingOffset).toISOString().slice(0, 10);
    }

    function positiveInteger(value, fallback) {
        const number = Number(value);
        return Number.isSafeInteger(number) && number > 0 ? number : fallback;
    }

    async function list({query = '', filter = 'active', page = 1} = {}) {
        const search = String(query).trim();
        const status = filter === 'all' ? 'all' : 'active';
        const sort = currentSidebarSortKey();
        const requestedPage = positiveInteger(page, 1);
        const params = new URLSearchParams({
            year: 'all', status, sort, compact: '1', paginated: '1',
            page: String(requestedPage), page_size: String(SIDEBAR_PAGE_SIZE),
        });
        if (search) params.set('q', search);
        const response = await api('GET', '/api/projects?' + params);
        if (Array.isArray(response)) {
            const lower = search.toLowerCase();
            const matches = response.filter(project => {
                if (status === 'active' && !isActiveProjectSummary(project)) return false;
                if (!lower) return true;
                const fields = [project.number, project.name, project.purchaser, project.method,
                    project.prepare_owner, project.review_owner, project.year];
                return fields.join(' ').toLowerCase().includes(lower);
            });
            const sorted = sortUiProjects(matches, sort);
            const start = (requestedPage - 1) * SIDEBAR_PAGE_SIZE;
            return {items: sorted.slice(start, start + SIDEBAR_PAGE_SIZE), total: sorted.length,
                page: requestedPage, pageSize: SIDEBAR_PAGE_SIZE, hasMore: start + SIDEBAR_PAGE_SIZE < sorted.length};
        }
        if (!Array.isArray(response?.items)) throw new Error('项目列表数据格式不正确');
        const resultPage = positiveInteger(response.page, requestedPage);
        const pageSize = positiveInteger(response.page_size, SIDEBAR_PAGE_SIZE);
        const total = Number.isSafeInteger(response.total) && response.total >= 0 ? response.total : null;
        return {items: response.items, total, page: resultPage, pageSize,
            hasMore: response.has_more ?? (total !== null && resultPage * pageSize < total)};
    }

    async function detail(id) {
        const version = ++detailSequence;
        const key = positiveInteger(id, null);
        if (key === null) throw new Error('项目编号无效');
        try {
            const result = await requestProjectDetail(key);
            if (version !== detailSequence || !result.accepted) return null;
            if (Number(result.project?.id) !== key) throw new Error('项目详情数据格式不正确');
            return result.project;
        } catch (error) {
            if (version !== detailSequence) return null;
            throw error;
        }
    }

    function withClock(value, clock) {
        return value && String(value).length === 10 && clock ? value + 'T' + clock : value;
    }

    function timing(value, legacyPlan = false) {
        const raw = String(value || '').trim().replace(' ', 'T');
        const instant = chartTimelineDate(raw);
        if (!instant) return null;
        const ms = instant.getTime();
        const local = new Date(ms + beijingOffset).toISOString();
        const day = local.slice(0, 10);
        const timed = raw.includes('T');
        let clock = timed ? local.slice(11, 16) : '';
        // A legacy stage DATETIME stores a date-only plan and a local midnight identically.
        // Completed-at, deadline strings and separate date/time fields retain their precision.
        if (legacyPlan && /T00:00(?::00(?:\.0+)?)?$/.test(raw)) clock += '（时分待核）';
        return {day, raw, ms, time: clock, label: formatDate(day) + (clock ? ' ' + clock : ''),
            sortTime: timed ? ms : ms + dayMs - 1};
    }

    function stageEntry(stage, project, current, active, now) {
        const definition = projectStageDefinition(stage, project);
        const opening = definition.modules.includes('bid_opening');
        const rawPlan = commandStageDate(stage);
        const splitClock = rawPlan && String(rawPlan).length === 10 && stage.planned_time;
        const plan = timing(withClock(rawPlan, splitClock), !splitClock);
        const actual = timing(stage.completed_at || stage.completed_date);
        const state = stage.template_removed ? 'removed' : stage.skipped ? 'skipped' : stage.completed ? 'done'
            : stage === current ? 'current' : 'pending';
        const pending = active && (state === 'current' || state === 'pending');
        const overdue = Boolean(pending && plan && calendarEventStatus({planned_at: plan.raw}, plan.day, now).key === 'overdue');
        return {opening, pending, plan, actual, step: {
            key: definition.key, name: definition.name, state, plan: plan?.label || '',
            completed: Boolean(stage.completed), skipped: Boolean(stage.skipped),
            actual: actual?.label || '', venue: opening ? String(stage.opening_location || '').trim() : '',
            isOpening: opening, overdue,
        }};
    }

    function describe(project, stageKey = '') {
        const active = isActiveProjectSummary(project);
        const status = project.is_terminated ? projectStatusInfo(project).text : active ? '进行中' : '已完成';
        const workspace = projectWorkspaceModel(project);
        const stages = project.stages?.some(stage => stage.template_removed) ? orderProjectStages(project.stages) : workspace.stages;
        const now = Date.now();
        const entries = stages.map(stage => stageEntry(stage, project, workspace.currentStage, active, now));
        const scheduled = entries.filter(row => row.pending && row.plan).sort((a, b) => a.plan.sortTime - b.plan.sortTime);
        const done = entries.filter(row => row.step.completed && !row.step.skipped);
        const last = done.filter(row => row.actual).sort((a, b) => b.actual.ms - a.actual.ms)[0];
        const openings = entries.filter(row => row.opening);
        const selected = openings.find(row => row.step.key === stageKey)
            || scheduled.find(row => row.opening)
            || openings.find(row => row.pending)
            || done.filter(row => row.opening).sort((a, b) =>
                (b.actual?.ms ?? b.plan?.ms ?? -Infinity) - (a.actual?.ms ?? a.plan?.ms ?? -Infinity))[0];
        const current = entries.find(row => row.step.state === 'current');
        return {id: project.id, number: project.number || '', name: project.name || '', buyer: project.purchaser || '',
            method: procurementProjectLabel(project), status, currentStage: active ? current?.step.name || project.current_stage_name || '未初始化流程' : status,
            next: scheduled[0]?.step || null, last: last?.step || null,
            opening: selected ? {...selected.step, historical: selected.step.completed && !selected.step.skipped} : null,
            steps: entries.map(row => row.step), files: Array.isArray(project.attachments) ? project.attachments : []};
    }

    function calendarOpening(event, key) {
        if (typeof event.is_opening === 'boolean') return event.is_opening;
        if (event.opening_location) return true;
        const project = projectById.get(Number(event.project_id));
        return stageHasModule(key, 'bid_opening', project || {method: event.method});
    }

    function calendarEntry(event, cellDate, now) {
        const kind = event.kind || 'stage';
        const stageKey = String(event.stage_key || event.key || event.stage_name || '');
        const plan = timing(withClock(event.planned_at || event.date_str || cellDate, event.planned_time || event.time), kind === 'stage');
        const date = plan?.day || cellDate;
        const opening = kind === 'stage' && calendarOpening(event, stageKey);
        const metadata = calendarEventMetadata(event);
        const label = typeof event.is_opening === 'boolean' && event.stage_name && event.stage_name !== stageKey
            ? event.stage_name : metadata.name;
        let status = calendarEventStatus(event, cellDate, now).label;
        if (event.template_removed) status = event.completed || event.skipped ? status + ' · 已移除' : '已移除';
        const item = {projectId: positiveInteger(event.project_id, null), projectName: event.project_name || event.name || '',
            projectNumber: event.project_number || event.number || '', stageKey, label, time: plan?.time || '',
            venue: opening ? metadata.openingLocation || '' : '', status, kind, isOpening: opening,
            itemId: event.deadline_item_id || event.item_id || '', registrationId: null, guaranteeAction: ''};
        if (kind === 'deposit_refund') {
            const eventId = String(event.event_id || '');
            item.registrationId = positiveInteger(event.registration_id || eventId.split(':')[2], null);
            item.guaranteeAction = event.guarantee_action || (eventId.endsWith(':review_at') || event.estimated ? 'review' : 'refund');
            item.supplierName = event.supplier_name || '';
            item.balance = String(event.balance ?? '');
            item.estimated = Boolean(event.estimated);
            item.needsRecheck = Boolean(event.needs_recheck);
        }
        return {date, sortTime: plan?.sortTime ?? Infinity, item};
    }

    async function month(date) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || commandDateOrdinal(date) === null) throw new Error('日程日期无效');
        const [year, monthNumber] = date.split('-').map(Number);
        const result = await api('GET', `/api/calendar?year=${year}&month=${monthNumber}`);
        if (!Array.isArray(result?.cells)) throw new Error('日程数据格式不正确');
        if (result.holiday_calendar?.error) throw new Error('部分日程未能读取，请重试后查看当天安排。');
        const days = {};
        const prefix = date.slice(0, 7) + '-';
        const now = Date.now();
        for (const cell of result.cells) {
            if (cell.empty || !/^\d{4}-\d{2}-\d{2}$/.test(cell.date_str) || !cell.date_str.startsWith(prefix)) continue;
            days[cell.date_str] ??= [];
            for (const event of cell.events || []) {
                const row = calendarEntry(event, cell.date_str, now);
                if (row.date.startsWith(prefix)) (days[row.date] ??= []).push(row);
            }
        }
        for (const day of Object.keys(days)) {
            days[day] = days[day].sort((a, b) => a.sortTime - b.sortTime).map(row => row.item);
        }
        return days;
    }

    return {list, detail, describe, month, today};
})();
