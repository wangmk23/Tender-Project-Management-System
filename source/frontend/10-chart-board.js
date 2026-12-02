// ── Hardened Chart Board ──
'use strict';

const CHART_BOARD_CANCELLED = Symbol('chart-board-cancelled');
const chartBoardTimers = new Map();
let chartBoardData = null;
let chartBoardPending = null;
let chartBoardGeneration = 0;
const chartTimelineState = {search: '', status: 'all', sort: 'created', page: 1};
const CHART_TIMELINE_STATUSES = {active:'进行中',completed:'已完成',terminated:'已终止',liubiao:'流标',feibiao:'废标'};
let chartActivityPending = null;
let chartActivityGeneration = 0;
const chartActivityState = {
    items: [],
    nextCursor: null,
    filters: {userId: '', projectId: '', action: ''},
    loaded: false,
    loading: false,
    error: '',
};

const CHART_ACTIVITY_ACTIONS = [
    ['project.create', '新增项目'],
    ['project.update', '修改项目'],
    ['project.delete', '删除项目'],
    ['project.terminate', '终止项目'],
    ['project.restore', '恢复项目'],
    ['stage.complete', '完成阶段'],
    ['stage.undo', '撤销阶段完成'],
    ['stage.skip', '跳过阶段'],
    ['stage.unskip', '恢复阶段适用'],
    ['stage.schedule', '修改阶段计划'],
    ['stage.batch_advance', '批量推进阶段'],
    ['registration.create', '新增报名登记'],
    ['registration.update', '修改报名登记'],
    ['registration.delete', '删除报名登记'],
    ['attachment.upload', '上传附件'],
    ['attachment.update', '修改附件'],
    ['attachment.delete', '删除附件'],
    ['clarification.create', '新增澄清更正'],
    ['complaint.create', '新增质疑投诉'],
    ['archive.bulk_update', '批量核验归档资料'],
];

function chartSafeText(value) {
    try {
        if (value === null || value === undefined) return '';
        return String(value);
    } catch (_) {
        return '';
    }
}

function chartEscape(value) {
    return chartSafeText(value).replace(/[&<>'"]/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;',
    })[character]);
}

function chartNumber(value) {
    try {
        const number = Number(value);
        return Number.isFinite(number) ? number : 0;
    } catch (_) {
        return 0;
    }
}

function safeRatio(value, total) {
    const numerator = chartNumber(value);
    const denominator = chartNumber(total);
    return denominator > 0 && numerator >= 0 ? numerator / denominator : 0;
}

function chartDate(value) {
    if (!value) return null;
    const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
}

function chartDayOrdinal(value) {
    const date = chartDate(value);
    if (!date) return null;
    return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);
}

function chartCountRows(counts) {
    return [...counts.entries()]
        .map(([name, count]) => ({name, count}))
        .sort((left, right) => right.count - left.count
            || right.name.localeCompare(left.name, 'zh-CN'));
}

function chartMonthRanges(now) {
    const current = chartDate(now) || new Date();
    const ranges = [];
    for (let offset = 5; offset >= 0; offset -= 1) {
        const start = new Date(current.getFullYear(), current.getMonth() - offset, 1);
        const next = new Date(start.getFullYear(), start.getMonth() + 1, 1);
        ranges.push({
            month: `${start.getMonth() + 1}月`,
            start: start.getTime(),
            next: next.getTime(),
        });
    }
    return ranges;
}

function chartTimelineDate(value) {
    const raw=chartSafeText(value);
    if(!/^\d{4}-\d{2}-\d{2}(?:$|[T ])/.test(raw))return null;
    const day=raw.slice(0,10),[y,m,d]=day.split('-').map(Number),valid=new Date(Date.UTC(y,m-1,d));
    if(valid.getUTCFullYear()!==y||valid.getUTCMonth()!==m-1||valid.getUTCDate()!==d)return null;
    return chartDate(raw.length===10?raw+'T00:00:00+08:00':/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)?raw:raw+'+08:00');
}

function chartTimelineDay(value) {
    const date=chartTimelineDate(value);
    return date?Math.floor((date.getTime()+8*3600000)/86400000):null;
}

function buildChartTimelineRow(project, now) {
    const facts=project.project_timeline||{};
    const state=Object.hasOwn(CHART_TIMELINE_STATUSES,facts.state)?facts.state:
        project.is_terminated?(Object.hasOwn(CHART_TIMELINE_STATUSES,project.terminated_type)?project.terminated_type:'terminated'):
        chartNumber(project.progress)>=100?'completed':'active';
    const createdAt=facts.created_at||project.created_at||null;
    const endedAt=state==='active'?null:(facts.ended_at||(!project.project_timeline&&state==='completed'?project.completed_at:null)||null);
    const today=Math.floor((now.getTime()+8*3600000)/86400000);
    const start=chartTimelineDay(createdAt),end=state==='active'?today:chartTimelineDay(endedAt);
    const dateIssue=(state!=='active'&&end!==null&&end>today)||(start!==null&&end!==null&&(end<start||(state!=='active'&&String(endedAt).length>10&&String(createdAt).length>10&&Math.floor(chartTimelineDate(endedAt).getTime()/60000)<Math.floor(chartTimelineDate(createdAt).getTime()/60000))));
    return {id:chartNumber(project.id),number:chartSafeText(project.number),name:chartSafeText(project.name),
        method:chartSafeText(project.method||'未设置'),state,createdAt,endedAt,dateIssue,
        elapsedDays:start!==null&&end!==null&&!dateIssue?end-start:null};
}

function chartTimelineDateText(value) {
    if(!chartTimelineDate(value))return '未记录';
    if(typeof formatDisplayDate==='function')return formatDisplayDate(value);
    if(String(value).length===10)return String(value);
    return new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(chartTimelineDate(value));
}

function renderProjectTimeline(rows=[]) {
    const state=chartTimelineState,query=state.search.trim().toLocaleLowerCase();
    const filtered=rows.filter(row=>(state.status==='all'||row.state===state.status)&&(!query||[row.number,row.name,row.method].some(value=>value.toLocaleLowerCase().includes(query))));
    filtered.sort((a,b)=>{
        if(state.sort==='duration')return (b.elapsedDays??-1)-(a.elapsedDays??-1)||a.number.localeCompare(b.number,'zh-CN');
        const field=state.sort==='ended'?'endedAt':'createdAt';
        return (chartTimelineDate(b[field])?.getTime()??-Infinity)-(chartTimelineDate(a[field])?.getTime()??-Infinity)||a.number.localeCompare(b.number,'zh-CN')||a.id-b.id;
    });
    const pages=Math.max(1,Math.ceil(filtered.length/20));state.page=Math.max(1,Math.min(pages,state.page));
    const visible=filtered.slice((state.page-1)*20,state.page*20);
    const table=visible.length?`<div class="cb-timeline-table" role="region" aria-label="项目起止时间表，可左右滚动" tabindex="0"><table><caption class="sr-only">项目创建至结束时间及自然日历时</caption><thead><tr><th scope="col">项目</th><th scope="col">采购方式</th><th scope="col">状态</th><th scope="col">创建时间</th><th scope="col">结束时间</th><th scope="col">历时</th></tr></thead><tbody>${visible.map(row=>`<tr>
        <td class="cb-timeline-project" data-label="项目">${Number.isSafeInteger(row.id)&&row.id>0?`<button type="button" data-cb-timeline-project="${row.id}" title="查看项目：${chartEscape(row.name)}">${chartEscape(row.name||'未命名项目')}</button>`:chartEscape(row.name||'未命名项目')}<small>${chartEscape(row.number||'未填写编号')}</small></td>
        <td data-label="采购方式">${chartEscape(row.method)}</td><td data-label="状态"><span class="cb-timeline-state" data-state="${row.state}">${CHART_TIMELINE_STATUSES[row.state]}</span></td>
        <td data-label="创建时间">${chartEscape(chartTimelineDateText(row.createdAt))}</td><td data-label="结束时间">${row.state==='active'?'<span class="cb-timeline-muted">尚未结束</span>':chartEscape(chartTimelineDateText(row.endedAt))}</td>
        <td data-label="历时">${row.dateIssue?'<span class="cb-timeline-issue" title="结束时间早于创建时间或记录在未来，请核对原始记录">时间待核对</span>':row.elapsedDays===null?'—':`${row.elapsedDays} 天${row.state==='active'?'<small>截至今天</small>':''}`}</td></tr>`).join('')}</tbody></table></div>`:`<div class="cb-empty">${rows.length?'没有符合条件的项目，请调整搜索或状态筛选。':'暂无项目，创建项目后自动显示起止时间。'}</div>`;
    return `<article class="cb-panel cb-timeline" aria-labelledby="cbTimelineTitle"><header><div><h3 id="cbTimelineTitle">项目起止时间表</h3><p>创建至结束按自然日期差统计，同日为 0 天；进行中计至今天。时间按北京时间显示。</p></div><span class="cb-timeline-count" aria-live="polite">共 ${filtered.length} 个项目</span></header>
        <div class="cb-timeline-controls"><label for="cbTimelineSearch">搜索项目<input id="cbTimelineSearch" type="search" value="${chartEscape(state.search)}" placeholder="项目名称、编号或采购方式" data-cb-timeline-filter="search"></label>
        <label for="cbTimelineStatus">项目状态<select id="cbTimelineStatus" data-cb-timeline-filter="status"><option value="all">全部状态</option>${Object.entries(CHART_TIMELINE_STATUSES).map(([value,label])=>`<option value="${value}" ${state.status===value?'selected':''}>${label}</option>`).join('')}</select></label>
        <label for="cbTimelineSort">排序<select id="cbTimelineSort" data-cb-timeline-filter="sort">${[['created','创建时间：新到旧'],['ended','结束时间：新到旧'],['duration','历时：长到短']].map(([value,label])=>`<option value="${value}" ${state.sort===value?'selected':''}>${label}</option>`).join('')}</select></label></div>${table}
        <footer><p>正常结束取全部有效阶段的实际完成记录；终止、流标、废标分别记时。历史时间缺失显示“未记录”。</p><div><button type="button" class="btn btn-secondary" data-cb-timeline-page="prev" ${state.page<=1?'disabled':''}>上一页</button><span class="cb-timeline-page-status" aria-live="polite">${state.page} / ${pages}</span><button type="button" class="btn btn-secondary" data-cb-timeline-page="next" ${state.page>=pages?'disabled':''}>下一页</button></div></footer></article>`;
}

function renderProjectTimelineOnly() {
    const host=document.getElementById('cbTimelineHost');if(!host)return;
    const focused=document.activeElement,id=focused?.id,start=focused?.selectionStart,end=focused?.selectionEnd,pageAction=focused?.dataset?.cbTimelinePage;
    host.innerHTML=renderProjectTimeline(chartBoardData?.timelineRows||[]);
    let control=id?document.getElementById(id):['prev','next'].includes(pageAction)?host.querySelector(`[data-cb-timeline-page="${pageAction}"]`):null;
    if(control?.disabled){control=host.querySelector('[data-cb-timeline-page]:not(:disabled)')||host.querySelector('.cb-timeline-page-status');if(control?.classList.contains('cb-timeline-page-status'))control.tabIndex=-1;}
    if(control&&focused?.closest('.cb-timeline')){control.focus({preventScroll:true});if(typeof start==='number')control.setSelectionRange(start,end);}
}

function buildChartBoardData(projects, now = new Date()) {
    const source = Array.isArray(projects) ? projects : [];
    const current = chartDate(now) || new Date();
    const today = chartDayOrdinal(current);
    const monthRanges = chartMonthRanges(current);
    const ordinalCache = new Map();
    const cachedOrdinal = value => {
        if (!value) return null;
        const key = chartSafeText(value);
        if (ordinalCache.has(key)) return ordinalCache.get(key);
        const ordinal = chartDayOrdinal(value);
        ordinalCache.set(key, ordinal);
        return ordinal;
    };
    const monthlyTrend = monthRanges.map(range => ({
        month: range.month,
        created: 0,
        completed: 0,
    }));
    const methods = new Map();
    const timelineRows=[];
    let active = 0;
    let completed = 0;
    let terminated = 0;
    let overdue = 0;
    let dueSoon = 0;
    let challenged = 0;

    for (const rawProject of source) {
        const project = rawProject || {};
        const timelineRow=buildChartTimelineRow(project,current);
        timelineRows.push(timelineRow);
        const progress = chartNumber(project.progress);
        const isTerminated = Boolean(project.is_terminated);
        const isCompleted = !isTerminated && (project.project_timeline?timelineRow.state==='completed':progress>=100);
        const isActive = !isTerminated && !isCompleted;
        if (isActive) active += 1;
        if (isCompleted) completed += 1;
        if (isTerminated) terminated += 1;

        const method = chartSafeText(project.method || project.procurement_method || '未设置');
        methods.set(method, (methods.get(method) || 0) + 1);

        const createdAt = chartDate(project.created_at || project.createdAt);
        const completedAt = chartDate(project.project_timeline?timelineRow.endedAt:project.completed_at || project.completedAt);
        for (let index = 0; index < monthRanges.length; index += 1) {
            const range = monthRanges[index];
            if (createdAt && createdAt.getTime() >= range.start && createdAt.getTime() < range.next) {
                monthlyTrend[index].created += 1;
            }
            if (isCompleted && completedAt
                && completedAt.getTime() >= range.start && completedAt.getTime() < range.next) {
                monthlyTrend[index].completed += 1;
            }
        }

        let projectOverdue = Boolean(project.is_overdue || project.overdue);
        let projectSoon = Boolean(project.due_soon || project.is_due_soon);
        if (isActive && Array.isArray(project.stages)) {
            for (const stage of project.stages) {
                if (!stage || stage.completed || stage.skipped) continue;
                const planned = cachedOrdinal(
                    stage.planned_at || stage.plannedAt || stage.planned_date,
                );
                if (planned === null) continue;
                const remaining = planned - today;
                if (remaining < 0) projectOverdue = true;
                else if (remaining <= 7) projectSoon = true;
            }
        }
        if (isActive && projectOverdue) overdue += 1;
        if (isActive && !projectOverdue && projectSoon) dueSoon += 1;
        if (isActive && (
            chartSafeText(project.challenge_state).trim()
            || chartNumber(project.open_complaint_count || project.complaint_count) > 0
        )) challenged += 1;
    }

    return {
        timelineRows:timelineRows.sort((a,b)=>a.id-b.id||a.number.localeCompare(b.number,'zh-CN')),
        timelineAsOf:Math.floor((current.getTime()+8*3600000)/86400000),
        kpis: {total: source.length, active, overdue, completed},
        monthlyTrend,
        statusDistribution: [
            {name: '进行中', count: active},
            {name: '已完成', count: completed},
            {name: '已终止', count: terminated},
        ].filter(item => item.count > 0),
        methodDistribution: chartCountRows(methods),
        riskDistribution: [
            {name: '逾期', count: overdue},
            {name: '7天内', count: dueSoon},
            {name: '质疑投诉', count: challenged},
            {name: '已终止', count: terminated},
        ].filter(item => item.count > 0),
    };
}

function renderChartKpis(kpis) {
    const cards = [
        ['项目总数', kpis.total, '全部项目'],
        ['进行中', kpis.active, '当前执行项目'],
        ['逾期项目', kpis.overdue, '含逾期节点的项目，按项目计数'],
        ['已完成', kpis.completed, '累计完成项目'],
    ];
    return `<div class="cb-kpis">${cards.map(([label, value, hint], index) => {
        const numeric = chartNumber(value);
        return `
        <article class="cb-kpi cb-kpi-${index + 1}${numeric > 0 ? '' : ' is-zero'}" data-metric-zero="${numeric > 0 ? 'false' : 'true'}">
            <span>${chartEscape(label)}</span><strong>${numeric}</strong> <small class="cb-kpi-unit">个项目</small><small>${chartEscape(hint)}</small>
        </article>`;
    }).join('')}</div>`;
}

function renderTrendChart(rows) {
    const trendRows = (Array.isArray(rows) ? rows : []).map(row => ({
        month: chartSafeText(row?.month),
        created: Math.max(0, Math.floor(chartNumber(row?.created))),
        completed: Math.max(0, Math.floor(chartNumber(row?.completed))),
    }));
    const maximum = Math.max(1, ...trendRows.flatMap(row => [row.created, row.completed]));
    const xAt = index => trendRows.length === 1 ? 262 : 64 + index * 396 / Math.max(1, trendRows.length - 1);
    const yAt = value => 184 - safeRatio(value, maximum) * 130;
    const ticks = [...new Set([0, Math.ceil(maximum / 2), maximum])];
    const scale = ticks.map(value => `<line x1="64" y1="${yAt(value)}" x2="460" y2="${yAt(value)}" class="cb-axis cb-trend-grid"></line><text x="54" y="${yAt(value) + 4}" text-anchor="end" class="cb-trend-scale">${value}</text>`).join('');
    const createdPoints = trendRows.map((row, index) => `${xAt(index)},${yAt(row.created)}`).join(' ');
    const completedPoints = trendRows.map((row, index) => `${xAt(index)},${yAt(row.completed)}`).join(' ');
    const labels = trendRows.map((row, index) => {
        const characters = Array.from(row.month);
        const label = characters.length > 6 ? `${characters.slice(0, 5).join('')}…` : row.month;
        return `<text x="${xAt(index)}" y="214" text-anchor="middle" class="cb-trend-month">${chartEscape(label)}<title>${chartEscape(row.month)}</title></text>`;
    }).join('');
    const dots = trendRows.map((row, index) => `
        <circle cx="${xAt(index)}" cy="${yAt(row.created)}" r="4" class="cb-trend-created"><title>${chartEscape(row.month)} 新增 ${row.created}</title></circle>
        <circle cx="${xAt(index)}" cy="${yAt(row.completed)}" r="4" class="cb-trend-completed"><title>${chartEscape(row.month)} 完成 ${row.completed}</title></circle>`).join('');
    const tableRows = trendRows.map(row => `<tr><th scope="row">${chartEscape(row.month)}</th><td>${row.created}</td><td>${row.completed}</td></tr>`).join('');
    return `<article class="cb-panel cb-trend" data-chart-type="six-month-trend">
        <header><div><h3>近 6 个月项目趋势</h3><p>新增与完成项目数量（项），每月准确数量见下方数据表</p></div><div class="cb-legend"><span>新增</span><span>完成</span></div></header>
        <svg viewBox="0 0 500 230" role="img" aria-label="近六个月项目新增与完成趋势，纵轴单位为项，每月数量见下方数据表">
            ${scale}
            <polyline points="${createdPoints}" class="cb-line cb-line-created"></polyline>
            <polyline points="${completedPoints}" class="cb-line cb-line-completed"></polyline>
            ${dots}${labels}
        </svg>
        <details class="cb-trend-data"><summary>查看每月项目数据</summary><div class="cb-trend-table-wrap">
            <table><caption>近 6 个月项目新增与完成数量</caption><thead><tr><th scope="col">月份</th><th scope="col">新增（项）</th><th scope="col">完成（项）</th></tr></thead><tbody>${tableRows}</tbody></table>
        </div></details>
    </article>`;
}

function renderDistribution(title, type, rows) {
    if (!rows.length) {
        return `<article class="cb-panel cb-distribution" data-chart-type="${type}"><header><h3>${chartEscape(title)}</h3></header><p class="cb-chart-empty">暂无数据</p></article>`;
    }
    const maximum = Math.max(1, ...rows.map(row => chartNumber(row.count)));
    return `<article class="cb-panel cb-distribution" data-chart-type="${type}">
        <header><h3>${chartEscape(title)}</h3></header>
        <ol>${rows.map((row, index) => `
            <li data-status="${chartEscape((type === 'risk-distribution' ? {'逾期':'overdue','7天内':'due-soon','质疑投诉':'challenge','已终止':'terminated'} : type === 'status-distribution' ? {'进行中':'active','已完成':'completed','已终止':'terminated'} : {})[row.name] || '')}"><div><span><i class="cb-swatch cb-swatch-${index % 4 + 1}"></i>${chartEscape(row.name)}</span><strong>${chartNumber(row.count)}</strong></div>
            <b><i style="width:${Math.max(2, safeRatio(row.count, maximum) * 100).toFixed(2)}%"></i></b></li>`).join('')}</ol>
    </article>`;
}

function chartActivityUrl(filters = {}, cursor = null) {
    const query = new URLSearchParams({project_activity_view: 'recent', limit: '30'});
    if (cursor) query.set('before_id', chartSafeText(cursor));
    if (filters.userId) query.set('user_id', chartSafeText(filters.userId));
    if (filters.projectId) query.set('project_id', chartSafeText(filters.projectId));
    if (filters.action) query.set('action', chartSafeText(filters.action));
    return `/api/settings?${query.toString()}`;
}

function chartSelectOptions(rows, selected, placeholder) {
    const seen = new Set();
    const options = rows.filter(row => {
        const key = chartSafeText(row.value);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
    return `<option value="">${chartEscape(placeholder)}</option>${options.map(row => {
        const value = chartSafeText(row.value);
        return `<option value="${chartEscape(value)}" ${value === chartSafeText(selected) ? 'selected' : ''}>${chartEscape(row.label)}</option>`;
    }).join('')}`;
}

function renderActivityFilters() {
    const actorOptions = chartActivityState.items.map(item => ({
        value: item.user_id,
        label: item.actor_label || item.username || `用户 ${item.user_id}`,
    }));
    const projectOptions = (Array.isArray(allProjects) ? allProjects : []).map(project => ({
        value: project.id,
        label: `${project.number || ''} ${project.name || ''}`.trim(),
    }));
    const actionOptions = CHART_ACTIVITY_ACTIONS.map(([value, label]) => ({value, label}));
    return `<div class="cb-activity-filters">
        <label><span>用户</span><select data-cb-filter="userId">${chartSelectOptions(actorOptions, chartActivityState.filters.userId, '全部用户')}</select></label>
        <label><span>项目</span><select data-cb-filter="projectId">${chartSelectOptions(projectOptions, chartActivityState.filters.projectId, '全部项目')}</select></label>
        <label><span>操作</span><select data-cb-filter="action">${chartSelectOptions(actionOptions, chartActivityState.filters.action, '全部操作')}</select></label>
    </div>`;
}

function renderActivityRows() {
    if (chartActivityState.loading && !chartActivityState.items.length) {
        return '<div class="cb-activity-state" role="status">正在读取操作记录…</div>';
    }
    if (chartActivityState.error && !chartActivityState.items.length) {
        return `<div class="cb-activity-state cb-activity-error" role="alert">操作记录加载失败：${chartEscape(chartActivityState.error)}</div>`;
    }
    if (!chartActivityState.items.length) {
        return '<div class="cb-activity-state" role="status">暂无符合条件的操作记录</div>';
    }
    return chartActivityState.items.map(item => {
        const project = item.project || {};
        const changes = Array.isArray(item.changes) ? item.changes.slice(0, 3) : [];
        const changeText = changes.map(change => `${chartSafeText(change.field)}：${chartSafeText(change.before)} → ${chartSafeText(change.after)}`).join('；');
        const created = chartDate(item.created_at);
        const createdText = created ? created.toLocaleString('zh-CN') : chartSafeText(item.created_at);
        return `<article class="cb-activity-item" data-activity-id="${chartEscape(item.id)}">
            <div class="cb-activity-dot" aria-hidden="true"></div>
            <div class="cb-activity-copy">
                <div><strong>${chartEscape(item.label || item.action)}</strong><time>${chartEscape(createdText)}</time></div>
                <p>${chartEscape(project.number || '已删除项目')} · ${chartEscape(project.name || '项目名称不可用')}</p>
                ${changeText ? `<small title="${chartEscape(changeText)}">${chartEscape(changeText)}</small>` : ''}
                <span>${chartEscape(item.actor_label || item.username || '未知用户')}</span>
            </div>
        </article>`;
    }).join('');
}

function renderActivityPanel() {
    const more = chartActivityState.nextCursor
        ? '<button type="button" class="cb-load-more" data-cb-activity-action="more">加载更多</button>'
        : '';
    return `<aside class="cb-activity" aria-label="项目操作记录">
        <header><div><h3>项目操作记录</h3><p>成功写入项目的数据变更</p></div></header>
        ${renderActivityFilters()}
        <div class="cb-activity-list">${renderActivityRows()}</div>
        ${chartActivityState.error && chartActivityState.items.length ? `<p class="cb-inline-error">操作记录加载失败：${chartEscape(chartActivityState.error)}</p>` : ''}
        ${more}
    </aside>`;
}

function renderChartBoard(data) {
    const container = document.getElementById('chartBoardContent');
    if (!container) return;
    chartBoardData = data || buildChartBoardData([], new Date());
    const safeData = chartBoardData;
    container.innerHTML = `<section class="chart-board-shell">
        <header class="cb-header"><div><h2>项目数据看板</h2><p>项目进度、风险与操作动态</p></div></header>
        ${renderChartKpis(safeData.kpis || {total: 0, active: 0, overdue: 0, completed: 0})}
        <div class="cb-board-grid">
            <section class="cb-analysis" aria-label="项目趋势与分布">
                ${renderTrendChart(safeData.monthlyTrend || [])}
                <div class="cb-supporting">
                    ${renderDistribution('项目状态', 'status-distribution', safeData.statusDistribution || [])}
                    ${renderDistribution('采购方式', 'method-distribution', safeData.methodDistribution || [])}
                    ${renderDistribution('风险提醒', 'risk-distribution', safeData.riskDistribution || [])}
                </div>
            </section>
            ${renderActivityPanel()}
        </div>
        <div id="cbTimelineHost">${renderProjectTimeline(safeData.timelineRows||[])}</div>
    </section>`;
}

function renderChartActivityOnly() {
    const container = document.getElementById('chartBoardContent');
    const previousList = container?.querySelector?.('.cb-activity-list');
    const scrollTop = previousList?.scrollTop || 0;
    const panel = container?.querySelector?.('.cb-activity');
    if (panel) panel.outerHTML = renderActivityPanel();
    else renderChartBoard(chartBoardData || buildChartBoardData(allProjects, new Date()));
    const nextList = container?.querySelector?.('.cb-activity-list');
    if (nextList) nextList.scrollTop = scrollTop;
}

async function loadChartActivity({reset = false} = {}) {
    if (chartActivityPending && !reset) return chartActivityPending;
    if (!reset && chartActivityState.loaded && !chartActivityState.nextCursor) return false;
    if (reset) {
        chartActivityGeneration += 1;
        chartActivityState.items = [];
        chartActivityState.nextCursor = null;
        chartActivityState.error = '';
        chartActivityPending = null;
    }
    const generation = chartActivityGeneration;
    const cursor = reset ? null : chartActivityState.nextCursor;
    chartActivityState.loading = true;
    renderChartActivityOnly();
    let request;
    request = api('GET', chartActivityUrl(chartActivityState.filters, cursor))
        .then(result => {
            if (generation !== chartActivityGeneration) return false;
            const incoming = Array.isArray(result?.items) ? result.items : [];
            const existingIds = new Set(chartActivityState.items.map(item => chartSafeText(item.id)));
            for (const item of incoming) {
                const key = chartSafeText(item?.id);
                if (key && !existingIds.has(key)) {
                    chartActivityState.items.push(item);
                    existingIds.add(key);
                }
            }
            chartActivityState.nextCursor = result?.next_cursor || null;
            chartActivityState.loaded = true;
            chartActivityState.error = '';
            return true;
        })
        .catch(error => {
            if (generation !== chartActivityGeneration) return false;
            chartActivityState.error = chartSafeText(error?.message || error || '未知错误');
            return false;
        })
        .finally(() => {
            if (generation === chartActivityGeneration) {
                chartActivityState.loading = false;
                renderChartActivityOnly();
            }
            if (chartActivityPending === request) chartActivityPending = null;
        });
    chartActivityPending = request;
    return request;
}

function updateChartActivityFilter(name, value) {
    if (!Object.hasOwn(chartActivityState.filters, name)) return Promise.resolve(false);
    chartActivityState.filters[name] = chartSafeText(value);
    return loadChartActivity({reset: true});
}

function ensureChartBoardWorkspace() {
    if (!document.querySelector('.nav-item[data-view="chart-board"]')) {
        const procureNav = document.querySelector('.nav-item[data-view="procure"]');
        if (procureNav) {
            const nav = document.createElement('button');
            nav.type = 'button';
            nav.className = 'nav-item';
            nav.dataset.view = 'chart-board';
            nav.innerHTML = '<svg class="workspace-icon" data-name="charts" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3v17h19" fill="none" stroke="#276DBD"/><rect x="6" y="12" width="3.8" height="5.5" rx="1" fill="#BBD6F3"/><rect x="11.5" y="8" width="3.8" height="9.5" rx="1" fill="#629DE0"/><rect x="17" y="3.5" width="3.8" height="14" rx="1" fill="#276DBD"/></svg><span>图表看板</span>';
            nav.addEventListener('click', () => {
                switchView('chart-board');
                if (typeof closeSidebar === 'function') closeSidebar();
            });
            procureNav.insertAdjacentElement('afterend', nav);
        }
    }
    if (!document.getElementById('view-chart-board')) {
        const procureView = document.querySelector('#view-procure')
            || document.getElementById('view-procure');
        if (procureView) {
            const view = document.createElement('div');
            view.id = 'view-chart-board';
            view.className = 'view';
            view.innerHTML = '<div id="chartBoardContent"></div>';
            procureView.insertAdjacentElement('afterend', view);
        }
    }
}

function scheduleChartBoardWork(work) {
    return new Promise((resolve, reject) => {
        const timerId = setTimeout(() => {
            if (!chartBoardTimers.has(timerId)) return;
            chartBoardTimers.delete(timerId);
            try { resolve(work()); } catch (error) { reject(error); }
        }, 0);
        chartBoardTimers.set(timerId, resolve);
    });
}

function cancelScheduledChartBoardWork() {
    for (const [timerId, resolve] of chartBoardTimers) {
        clearTimeout(timerId);
        chartBoardTimers.delete(timerId);
        resolve(CHART_BOARD_CANCELLED);
    }
}

function invalidateChartBoardData() {
    chartBoardGeneration += 1;
    chartActivityGeneration += 1;
    cancelScheduledChartBoardWork();
    chartBoardData = null;
    chartBoardPending = null;
    chartActivityPending = null;
    chartActivityState.loading = false;
    chartActivityState.loaded = false;
    chartActivityState.nextCursor = null;
}

function cleanupChartBoardLifecycle() {
    chartBoardGeneration += 1;
    chartActivityGeneration += 1;
    cancelScheduledChartBoardWork();
    chartBoardPending = null;
    chartActivityPending = null;
    chartActivityState.loading = false;
}

function refreshChartBoard({force = false} = {}) {
    ensureChartBoardWorkspace();
    const target = document.getElementById('chartBoardContent');
    if (!target) return Promise.resolve(false);
    if (chartBoardData && !force && chartBoardData.timelineAsOf===Math.floor((Date.now()+8*3600000)/86400000)) {
        renderChartBoard(chartBoardData);
        if (!chartActivityState.loaded && !chartActivityState.loading) {
            loadChartActivity({reset: true});
        }
        return Promise.resolve(true);
    }
    if (chartBoardPending && !force) return chartBoardPending;
    if (force) {
        chartBoardGeneration += 1;
        cancelScheduledChartBoardWork();
    }
    const generation = chartBoardGeneration;
    const loadProjects = (typeof ensureFullBusinessProjects === 'function' && !(typeof allProjectsComplete !== 'undefined' && allProjectsComplete))
        ? ensureFullBusinessProjects()
        : Promise.resolve(Array.isArray(allProjects) ? allProjects : []);
    const request = loadProjects
        .then(projects => {
            if (generation !== chartBoardGeneration) return CHART_BOARD_CANCELLED;
            return scheduleChartBoardWork(() => buildChartBoardData(Array.isArray(projects) ? projects : [], new Date()));
        })
        .then(data => {
            if (data === CHART_BOARD_CANCELLED || generation !== chartBoardGeneration) return false;
            renderChartBoard(data);
            if (!chartActivityState.loaded && !chartActivityState.loading) {
                loadChartActivity({reset: true});
            }
            return true;
        })
        .catch(error => {
            if (generation !== chartBoardGeneration) return false;
            target.innerHTML = `<div class="cb-board-error" role="alert">图表加载失败：${chartEscape(error?.message)}</div>`;
            return false;
        })
        .finally(() => {
            if (chartBoardPending === request) chartBoardPending = null;
        });
    chartBoardPending = request;
    return request;
}

function installChartBoardInteractions() {
    const root = document.documentElement;
    if (root.dataset.chartBoardInteractions === '1') return;
    root.dataset.chartBoardInteractions = '1';
    document.addEventListener('click', event => {
        const project=event.target?.closest?.('[data-cb-timeline-project]');
        if(project){const id=Number(project.dataset.cbTimelineProject);if(Number.isSafeInteger(id)&&id>0)selectProject(id);return;}
        const page=event.target?.closest?.('[data-cb-timeline-page]');
        if(page&&!page.disabled){chartTimelineState.page+=page.dataset.cbTimelinePage==='next'?1:-1;renderProjectTimelineOnly();return;}
        const control = event.target?.closest?.('[data-cb-activity-action]');
        if (!control) return;
        if (control.dataset.cbActivityAction === 'more') loadChartActivity();
    });
    document.addEventListener('change', event => {
        const timeline=event.target?.closest?.('[data-cb-timeline-filter]');
        if(timeline){if(timeline.dataset.cbTimelineFilter==='search')return;chartTimelineState[timeline.dataset.cbTimelineFilter]=timeline.value;chartTimelineState.page=1;renderProjectTimelineOnly();return;}
        const control = event.target?.closest?.('[data-cb-filter]');
        if (!control) return;
        updateChartActivityFilter(control.dataset.cbFilter, control.value);
    });
    const searchControl=event=>event.target?.closest?.('[data-cb-timeline-filter="search"]');
    const applySearch=event=>{
        const control=searchControl(event);if(!control||event.isComposing||control.dataset.cbComposing==='1')return;
        chartTimelineState.search=control.value;chartTimelineState.page=1;renderProjectTimelineOnly();
    };
    document.addEventListener('input',applySearch);
    document.addEventListener('compositionstart',event=>{const control=searchControl(event);if(control)control.dataset.cbComposing='1';});
    document.addEventListener('compositionend',event=>{const control=searchControl(event);if(control){delete control.dataset.cbComposing;applySearch(event);}});
}

function installChartBoardShell() {
    ensureChartBoardWorkspace();
    installChartBoardInteractions();
}
