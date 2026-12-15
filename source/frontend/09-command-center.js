// ── Procurement Command Center ──
function commandStageDate(stage) {
    if (!stage) return '';
    return stage.planned_at || stage.planned_datetime || stage.planned_date || '';
}

function commandDateOnly(value) {
    if (!value) return null;
    const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!match) return null;
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return Number.isNaN(date.getTime()) ? null : date;
}

function commandDateOrdinal(value) {
    if (!value) return null;
    const text = typeof value === 'string' ? value : String(value);
    if (text.length < 10 || text.charCodeAt(4) !== 45 || text.charCodeAt(7) !== 45) return null;
    const y0 = text.charCodeAt(0) - 48;
    const y1 = text.charCodeAt(1) - 48;
    const y2 = text.charCodeAt(2) - 48;
    const y3 = text.charCodeAt(3) - 48;
    const m0 = text.charCodeAt(5) - 48;
    const m1 = text.charCodeAt(6) - 48;
    const d0 = text.charCodeAt(8) - 48;
    const d1 = text.charCodeAt(9) - 48;
    if ([y0, y1, y2, y3, m0, m1, d0, d1].some(digit => digit < 0 || digit > 9)) return null;
    let year = y0 * 1000 + y1 * 100 + y2 * 10 + y3;
    const month = m0 * 10 + m1;
    const day = d0 * 10 + d1;
    if (!Number.isFinite(year) || month < 1 || month > 12 || day < 1 || day > 31) return null;
    const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (day > daysInMonth[month - 1]) return null;
    year -= month <= 2 ? 1 : 0;
    const era = Math.floor(year / 400);
    const yearOfEra = year - era * 400;
    const monthPrime = month + (month > 2 ? -3 : 9);
    const dayOfYear = Math.floor((153 * monthPrime + 2) / 5) + day - 1;
    return era * 146097 + yearOfEra * 365 + Math.floor(yearOfEra / 4)
        - Math.floor(yearOfEra / 100) + dayOfYear;
}

function commandTodayOrdinal(now) {
    const month = now.getMonth() + 1;
    const value = `${String(now.getFullYear()).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    return commandDateOrdinal(value);
}

function commandDayDifference(value, now = new Date(), todayOrdinal = commandTodayOrdinal(now)) {
    const targetOrdinal = commandDateOrdinal(value);
    return targetOrdinal === null ? null : targetOrdinal - todayOrdinal;
}

function commandDeadline(value) {
    if (!value) return null;
    const match = String(value).trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?)?$/);
    if (!match || commandDateOrdinal(match[0]) === null) return null;
    const hasTime = match[4] !== undefined;
    const hour = hasTime ? Number(match[4]) : 23;
    const minute = hasTime ? Number(match[5]) : 59;
    const second = hasTime && match[6] !== undefined ? Number(match[6]) : hasTime ? 0 : 59;
    const millisecond = hasTime ? Number((match[7] || '').padEnd(3, '0').slice(0, 3)) : 999;
    if (hour > 23 || minute > 59 || second > 59) return null;
    const date = new Date(
        Number(match[1]),
        Number(match[2]) - 1,
        Number(match[3]),
        hour,
        minute,
        second,
        millisecond,
    );
    return Number.isNaN(date.getTime()) ? null : date;
}

function commandCountdownParts(value, now = new Date()) {
    const deadline = commandDeadline(value);
    if (!deadline) return null;
    const delta = deadline.getTime() - now.getTime();
    const overdue = delta < 0;
    let secondsRemaining = Math.floor(Math.abs(delta) / 1000);
    const days = Math.floor(secondsRemaining / 86400);
    secondsRemaining -= days * 86400;
    const hours = Math.floor(secondsRemaining / 3600);
    secondsRemaining -= hours * 3600;
    const minutes = Math.floor(secondsRemaining / 60);
    const seconds = secondsRemaining - minutes * 60;
    return {overdue, days, hours, minutes, seconds};
}

function commandCountdownLabel(parts) {
    if (!parts) return '尚未设置计划时间';
    const prefix = parts.overdue ? '已逾期' : '距离计划节点';
    return `${prefix} ${parts.days} 天 ${parts.hours} 小时 ${parts.minutes} 分 ${parts.seconds} 秒`;
}

let commandCenterModelCache = {
    projects: null,
    version: null,
    dateKey: '',
    timeKey: '',
    statsKey: '',
    model: null,
};
let commandDashboardModel = null;
let commandTaskFilter = 'all';

function invalidateCommandCenterData() {
    commandCenterModelCache = {
        projects: null,
        version: null,
        dateKey: '',
        timeKey: '',
        statsKey: '',
        model: null,
    };
    if (typeof commandSearchCache !== 'undefined') {
        commandSearchCache = {projects: null, version: null, entries: null};
    }
}

function rankCommandActions(projects, now = new Date()) {
    const todayOrdinal = commandTodayOrdinal(now);
    const dateOrdinals = new Map();
    const actionsByDay = new Map();
    const orderedProjects = (projects || [])
        .filter(project => !project.is_terminated && Number(project.progress || 0) < 100)
        .slice()
        .sort((left, right) => {
            const leftNumber = String(left.number || '');
            const rightNumber = String(right.number || '');
            return leftNumber < rightNumber ? -1 : leftNumber > rightNumber ? 1 : 0;
        });
    orderedProjects.forEach(project => {
        (project.stages || []).forEach(stage => {
            const plannedAt = commandStageDate(stage);
            if (stage.template_removed || stage.completed || stage.skipped || !plannedAt) return;
            if (!dateOrdinals.has(plannedAt)) dateOrdinals.set(plannedAt, commandDateOrdinal(plannedAt));
            const targetOrdinal = dateOrdinals.get(plannedAt);
            if (targetOrdinal === null) return;
            const plannedText = String(plannedAt);
            const hasTime = plannedText.length > 10;
            const deadline = hasTime ? commandDeadline(plannedText) : null;
            if (hasTime && !deadline) return;
            const days = targetOrdinal - todayOrdinal;
            const overdueByTime = days === 0 && deadline && deadline.getTime() < now.getTime();
            const urgency = overdueByTime || days < 0 ? 'overdue' : days === 0 ? 'today' : days <= 7 ? 'soon' : 'later';
            const bucket = actionsByDay.get(days) || [];
            bucket.push({
                projectId: project.id,
                projectNumber: project.number || '',
                projectName: project.name || '',
                stageKey: stage.key || stage.stage_key || '',
                stageName: stage.name || '',
                responsiblePerson: stage.responsible_person || (stage.key==='doc_prepare'?project.prepare_owner:stage.key==='doc_review'?project.review_owner:'') || '',
                plannedAt,
                deadlineAt: deadline ? deadline.getTime() : Number.POSITIVE_INFINITY,
                days,
                urgency,
            });
            if (!actionsByDay.has(days)) actionsByDay.set(days, bucket);
        });
    });
    const actions = [];
    Array.from(actionsByDay.keys()).sort((left, right) => left - right).forEach(days => {
        const bucket = actionsByDay.get(days);
        bucket.sort((left, right) => {
            const urgencyOrder = {overdue: 0, today: 1, soon: 2, later: 3};
            const urgencyDifference = urgencyOrder[left.urgency] - urgencyOrder[right.urgency];
            if (urgencyDifference) return urgencyDifference;
            return left.deadlineAt - right.deadlineAt;
        });
        actions.push(...bucket);
    });
    return actions;
}

function commandCenterInsights(projects, actions = null) {
    const source = projects || [];
    const ranked = actions || rankCommandActions(source);
    const methods = {};
    const stageCounts = {};
    const overdueIds = new Set(
        ranked.filter(item => item.urgency === 'overdue').map(item => item.projectId),
    );
    source.forEach(project => {
        const method = procurementProjectLabel(project);
        methods[method] = (methods[method] || 0) + 1;
        if (!project.is_terminated && Number(project.progress || 0) < 100) {
            const stage = project.current_stage_key || 'unassigned';
            stageCounts[stage] = (stageCounts[stage] || 0) + 1;
        }
    });
    return {
        methods,
        stageCounts,
        riskProjects: source.filter(project => (
            overdueIds.has(project.id)
            || project.challenge_state === '质疑中'
            || project.challenge_state === '投诉中'
        )),
    };
}

function projectIsUnopened(project, settings = (typeof systemSettings !== 'undefined' ? systemSettings : null)) {
    if (!project || project.is_terminated || Number(project.progress || 0) >= 100) return false;
    let openingStageId = '';
    const method = String(project.method || '');
    if (settings?.stage_templates && typeof normalizeClientStageTemplates === 'function') {
        const templates = normalizeClientStageTemplates(settings.stage_templates, settings);
        const definition = (templates[method] || []).find(stage => (stage.modules || []).includes('bid_opening'));
        openingStageId = String(definition?.id || '');
    }
    const openingStage = (project.stages || []).find(stage => {
        const key = String(stage.stage_key || stage.key || '');
        return (openingStageId && key === openingStageId) || (stage.modules || []).includes('bid_opening');
    });
    return Boolean(openingStage && !openingStage.completed && !openingStage.skipped && !openingStage.template_removed);
}

function commandCenterModel(projects, stats, now = new Date()) {
    const source = projects || [];
    const version = typeof sidebarDataVersion === 'number' ? sidebarDataVersion : source;
    const dateKey = [
        now.getFullYear(),
        String(now.getMonth() + 1).padStart(2, '0'),
        String(now.getDate()).padStart(2, '0'),
    ].join('-');
    const timeKey = `${dateKey}T${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const statsKey = [stats?.total ?? '', stats?.in_progress ?? '', stats?.completed ?? ''].join('|');
    if (
        commandCenterModelCache.projects === source
        && commandCenterModelCache.version === version
        && commandCenterModelCache.dateKey === dateKey
        && commandCenterModelCache.timeKey === timeKey
        && commandCenterModelCache.statsKey === statsKey
    ) {
        return commandCenterModelCache.model;
    }
    const active = source.filter(project => (
        !project.is_terminated && Number(project.progress || 0) < 100
    ));
    const completed = source.filter(project => (
        !project.is_terminated && Number(project.progress || 0) >= 100
    ));
    const unopenedProjects = active.filter(project => projectIsUnopened(project));
    const actions = rankCommandActions(source, now);
    const model = {
        metrics: {
            total: source.length,
            active: active.length,
            overdue: actions.filter(item => item.urgency === 'overdue').length,
            dueSoon: actions.filter(item => item.urgency === 'soon' || item.urgency === 'today').length,
            completed: completed.length,
            unopened: unopenedProjects.length,
        },
        actions,
        activeProjects: active,
        completedProjects: completed,
        unopenedProjects,
        insights: commandCenterInsights(source, actions),
        deadlineOverview: commandBusinessDeadlineOverview(source),
    };
    commandCenterModelCache = {projects: source, version, dateKey, timeKey, statsKey, model};
    return model;
}

function commandCenterModelFromSummary(summary) {
    const src = summary && typeof summary === 'object' ? summary : {};
    return {
        isAggregated: true,
        metrics: {
            total: Number(src.metrics?.total || 0),
            active: Number(src.metrics?.active || 0),
            overdue: Number(src.metrics?.overdue || 0),
            dueSoon: Number(src.metrics?.dueSoon || 0),
            completed: Number(src.metrics?.completed || 0),
            unopened: Number(src.metrics?.unopened || 0),
        },
        actions: Array.isArray(src.actions) ? src.actions : [],
        actionsTotal: Number(src.actions_total ?? (Array.isArray(src.actions) ? src.actions.length : 0)),
        taskBuckets: src.task_buckets && typeof src.task_buckets === 'object' ? src.task_buckets : null,
        activeProjects: Array.isArray(src.active_projects) ? src.active_projects : [],
        activeMethodCounts: src.active_method_counts && typeof src.active_method_counts === 'object' ? src.active_method_counts : null,
        completedProjects: [],
        unopenedProjects: [],
        insights: {
            methods: src.insights?.methods && typeof src.insights.methods === 'object' ? src.insights.methods : {},
            stageCounts: src.insights?.stageCounts && typeof src.insights.stageCounts === 'object' ? src.insights.stageCounts : {},
            riskProjects: Array.isArray(src.insights?.riskProjects) ? src.insights.riskProjects : [],
        },
        deadlineOverview: src.deadline_overview || {total: 0, overdue: 0, dueSoon: 0, review: 0, alerts: 0, items: [], unavailable: false},
        keyNodes: Array.isArray(src.key_nodes) ? src.key_nodes : [],
    };
}

function commandDashboardKeyNodes(now = new Date()) {
    const fullReady = typeof allProjectsComplete !== 'undefined' ? Boolean(allProjectsComplete) : true;
    if (commandDashboardModel?.isAggregated && !fullReady && Array.isArray(commandDashboardModel.keyNodes)) {
        const nowMs = now.getTime();
        return commandDashboardModel.keyNodes
            .map(node => {
                const deadline = commandDeadline(node.plannedAt);
                if (!deadline) return null;
                const delta = deadline.getTime() - nowMs;
                if (delta < 0) return null;
                return {...node, delta};
            })
            .filter(Boolean)
            .sort((left, right) => left.delta - right.delta);
    }
    return collectKeyNodes(typeof allProjects !== 'undefined' ? allProjects : [], now);
}

function commandBusinessDeadlineOverview(projects) {
    const result = {total: 0, overdue: 0, dueSoon: 0, review: 0, alerts: 0, items: [], unavailable: false};
    (projects || []).forEach(project => {
        const summary = project.business_deadline_summary || {};
        for (const field of ['total','overdue','dueSoon','review','alerts']) result[field] += Number(summary[field]) || 0;
        result.unavailable ||= !!project.business_deadline_summary_error;
        (project.business_deadline_alerts || []).forEach(item => result.items.push({...item, projectId: project.id, projectName: project.name}));
    });
    result.items.sort((a,b) => Number(b.time_status === 'overdue') - Number(a.time_status === 'overdue') || String(a.confirmed_deadline).localeCompare(String(b.confirmed_deadline)));
    return result;
}

function renderBusinessDeadlineOverview(value) {
    if (!value || (!value.alerts && !value.unavailable)) return '';
    const rows = value.items.slice(0,6);
    return `<article class="command-panel command-deadline-panel"><div class="command-panel-head"><div><span>已确认业务期限</span><small>逾期 ${value.overdue} 个事项 · 7 天内 ${value.dueSoon} 个事项 · 待复核 ${value.review} 个事项</small></div></div>
        <p class="command-deadline-scope">与阶段节点分开计数；提示类别可能涉及同一事项。${value.unavailable ? '部分期限暂时无法读取，请在期限助手核对。' : '待复核事项继续按原确认期限提示。'}</p>
        <div class="command-risk-list">${rows.map(item => `<button type="button" class="command-deadline-row" data-command-action="open-business-deadline" data-project-id="${escHtml(String(item.projectId))}" data-stage-key="${escHtml(item.stage_key || '')}" data-deadline-id="${escHtml(String(item.id))}"><span><strong>${escHtml(item.title)}${item.time_status === 'overdue' ? ' · 已逾期' : ''}${item.needs_review ? ' · 待复核' : ''}</strong><small>${escHtml(item.projectName || '')} · ${escHtml(commandDisplayPlan(item.confirmed_deadline))}</small></span><i aria-hidden="true">→</i></button>`).join('')}</div>
        ${value.alerts > rows.length ? `<p class="command-deadline-scope">显示前 ${rows.length} 条，共 ${value.alerts} 个关注事项；进入对应项目期限助手查看全部。</p>` : ''}</article>`;
}

function commandDisplayPlan(value) {
    return typeof formatDisplayDate === 'function'
        ? formatDisplayDate(value)
        : String(value || '').replace('T', ' ').slice(0, 16);
}

function commandUrgencyLabel(item) {
    if (item.urgency === 'overdue') return `逾期 ${Math.abs(item.days)} 天`;
    if (item.urgency === 'today') return '今天到期';
    if (item.urgency === 'soon') return `${item.days} 天后到期`;
    return `计划 ${commandDisplayPlan(item.plannedAt)}`;
}

function commandUsesWorkspaceTheme(theme = globalThis.document?.documentElement?.dataset?.theme) {
    return ['enterprise', 'cobalt', 'teal', 'obsidian'].includes(theme);
}

function enterpriseProjectLink(id, name, number, stageKey) {
    const stage = stageKey !== undefined;
    return `<button type="button" class="enterprise-project-link" data-command-action="${stage ? 'open-project-stage' : 'select-project'}" data-project-id="${escHtml(String(id ?? ''))}"${stage ? ` data-stage-key="${escHtml(String(stageKey ?? ''))}"` : ''}>${escHtml(name || number || '未命名项目')}</button><small>${escHtml(number || '—')}</small>`;
}

function renderEnterpriseTasks(items) {
    if (!items.length) return '<div class="command-empty">当前条件下暂无待办节点</div>';
    const rows = items.map(item => {
        const label = item.urgency === 'later' ? '待办理'
            : item.urgency === 'overdue' && item.days === 0 ? '今日已逾期' : commandUrgencyLabel(item);
        return `<tr><td>${enterpriseProjectLink(item.projectId, item.projectName, item.projectNumber, item.stageKey || '')}</td>
            <td>${escHtml(item.stageName || '待处理阶段')}${item.responsiblePerson ? `<small>${escHtml(item.responsiblePerson)}</small>` : ''}</td>
            <td><time datetime="${escHtml(String(item.plannedAt).replace(' ', 'T'))}">${escHtml(commandDisplayPlan(item.plannedAt))}</time></td>
            <td><span class="enterprise-status urgency-${escHtml(item.urgency)}">${escHtml(label)}</span></td></tr>`;
    }).join('');
    return `<table class="enterprise-table enterprise-tasks" aria-label="待办节点"><thead><tr><th scope="col">项目名称</th><th scope="col">待办节点</th><th scope="col">计划时间</th><th scope="col">状态</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function renderEnterpriseProjects(projects, total) {
    if (!projects.length) return '<div class="command-empty">暂无进行中项目</div>';
    const rows = projects.slice(0,5).map(project => {
        const value = Math.max(0, Math.min(100, Number(project.progress) || 0));
        return `<tr><td>${enterpriseProjectLink(project.id, project.name, project.number)}</td><td>${escHtml(procurementProjectLabel(project))}</td><td><span class="enterprise-progress"><progress value="${value}" max="100" aria-label="项目进度"></progress>${value}%</span></td></tr>`;
    }).join('');
    const more = total > Math.min(projects.length,5) ? `<button type="button" class="command-project-more" data-command-action="open-metric-list" data-metric="active">查看全部 ${total} 个项目 →</button>` : '';
    return `<table class="enterprise-table enterprise-projects" aria-label="进行中项目"><thead><tr><th scope="col">项目名称</th><th scope="col">采购方式</th><th scope="col">进度</th></tr></thead><tbody>${rows}</tbody></table>${more}`;
}

function renderPriorityAction(item) {
    const owner = item.responsiblePerson ? `负责人：${item.responsiblePerson}` : '负责人未指定';
    const planned = commandDisplayPlan(item.plannedAt);
    return `<button type="button" class="command-action-row urgency-${item.urgency}" data-command-action="open-project-stage" data-project-id="${escHtml(String(item.projectId ?? ''))}" data-stage-key="${escHtml(String(item.stageKey ?? ''))}">
        <span class="command-action-signal" aria-hidden="true"></span>
        <span class="command-action-copy">
            <strong>${escHtml(item.projectName || item.projectNumber || '未命名项目')}</strong>
            <small>${escHtml([item.stageName || '待处理阶段', item.projectNumber].filter(Boolean).join(' · '))}</small>
            <small class="command-action-meta">${escHtml(planned)} · ${escHtml(owner)}</small>
        </span>
        <span class="command-action-time">${escHtml(commandUrgencyLabel(item))}</span>
        <span class="command-action-arrow" aria-hidden="true">办理 ›</span>
    </button>`;
}

function renderInsightBreakdown(insights) {
    const methodEntries = Object.entries(insights.methods).sort((left, right) => right[1] - left[1]);
    const methodMax = Math.max(1, ...methodEntries.map(entry => entry[1]));
    return `<div class="command-insight-list">
        ${methodEntries.map(([name, count]) => `<button type="button" class="command-insight-row" data-command-action="switch-view" data-view="procure" aria-label="${escHtml(`${name}：${count} 个项目`)}">
            <span>${escHtml(name)}</span>
            <i><b style="width:${Math.round(count / methodMax * 100)}%"></b></i>
            <strong class="command-insight-count">${count}</strong>
        </button>`).join('') || '<div class="command-empty">暂无采购方式数据</div>'}
    </div>`;
}

// 有效关键节点：未删除/未取消/未完成/未关闭，时间可解析，且未过期（过期节点不再进入轮播队列）。
// 返回按截止时间升序排列的节点列表。
const commandInvalidPlanWarnings = new Set();
function collectKeyNodes(projects, now = new Date()) {
    const collected = [];
    (projects || []).forEach(project => {
        if (!project || project.is_terminated || Number(project.progress || 0) >= 100) return;
        (project.stages || []).forEach(stage => {
            if (!stage) return;
            const isGone = stage.template_removed || stage.deleted || stage.is_deleted || stage.cancelled || stage.is_cancelled;
            if (isGone || stage.completed || stage.skipped) return;
            const status = String(stage.status || stage.state || '');
            if (status === 'completed' || status === 'closed' || status === 'cancelled' || status === 'deleted') return;
            const plannedAt = commandStageDate(stage);
            if (!String(plannedAt ?? '').trim()) return;
            const deadline = commandDeadline(plannedAt);
            if (!deadline) {
                const diagnostic = JSON.stringify([project.id, stage.key || stage.stage_key, String(plannedAt).slice(0, 200)]);
                if (typeof console !== 'undefined' && console.warn && !commandInvalidPlanWarnings.has(diagnostic)
                    && commandInvalidPlanWarnings.size < 20) {
                    commandInvalidPlanWarnings.add(diagnostic);
                    console.warn(`[倒计时] 忽略无法解析的计划时间: ${String(plannedAt).slice(0, 200)} (项目 ${project.name || project.id}, 阶段 ${stage.name || stage.key || ''})`);
                    if (commandInvalidPlanWarnings.size === 20) console.warn('[倒计时] 无效计划时间警告已达本次页面上限，后续重复或新增警告将省略');
                }
                return;
            }
            if (deadline.getTime() - now.getTime() < 0) return;
            collected.push({
                projectId: project.id,
                projectName: project.name || '',
                projectNumber: project.number || '',
                stageKey: stage.key || stage.stage_key || '',
                stageName: stage.name || '',
                plannedAt,
                delta: deadline.getTime() - now.getTime(),
            });
        });
    });
    collected.sort((left, right) => left.delta - right.delta);
    return collected;
}

function pickNearestKeyNode(projects, now = new Date()) {
    return collectKeyNodes(projects, now)[0] || null;
}

function renderNearestNodeCountdown(node, now = new Date()) {
    if (!node) return '<div class="command-node-empty">暂无未到期计划节点</div>';
    const parts = commandCountdownParts(node.plannedAt, now);
    const overdue = parts ? parts.overdue : false;
    if (!parts) return '<div class="command-node-empty">暂无未到期计划节点</div>';
    // 未逾期：显示真实剩余时间（可能正在减少）；逾期：按需求固定为 00:00:00 + “已逾期”
    const display = overdue
        ? {days: 0, hours: 0, minutes: 0, seconds: 0}
        : {days: parts.days, hours: parts.hours, minutes: parts.minutes, seconds: parts.seconds};
    const showSeconds = !overdue && parts.days === 0 && /开标|竞价/.test(node.stageName || node.stageKey || '');
    const countdown = showSeconds ? `<strong class="${overdue ? 'is-overdue' : ''}" role="timer" aria-label="${escHtml(commandCountdownLabel(parts))}"><b data-countdown-unit="days">${display.days}</b><small>天</small><b data-countdown-unit="hours">${String(display.hours).padStart(2, '0')}</b><small>时</small><b data-countdown-unit="minutes">${String(display.minutes).padStart(2, '0')}</b><small>分</small><b data-countdown-unit="seconds">${String(display.seconds).padStart(2, '0')}</b><small>秒</small></strong>` : `<time class="command-node-date" datetime="${escHtml(String(node.plannedAt))}">${escHtml(commandDisplayPlan(node.plannedAt))}</time>`;
    const enterprise = commandUsesWorkspaceTheme();
    const plan = commandDisplayPlan(node.plannedAt);
    const clock = plan.match(/ (\d{2}:\d{2})$/);
    const plannedTime = enterprise
        ? `<time class="enterprise-node-plan" datetime="${escHtml(String(node.plannedAt).replace(' ', 'T'))}"><b>${escHtml(clock ? clock[1] : plan)}</b>${clock ? `<small>${escHtml(plan.slice(0, clock.index))}</small>` : ''}</time>`
        : '';
    const projectName = escHtml(node.projectName || '未命名项目');
    const name = enterprise
        ? `<button type="button" class="command-node-name" data-command-action="open-project-stage" data-project-id="${escHtml(String(node.projectId ?? ''))}" data-stage-key="${escHtml(String(node.stageKey ?? ''))}">${projectName}</button>`
        : `<strong class="command-node-name" title="${escHtml(node.projectName || '')}">${projectName}</strong>`;
    const overdueBadge = overdue ? '<span class="command-node-status is-overdue">已逾期</span>' : '';
    return `<div class="command-node-countdown" data-command-deadline="${escHtml(String(node.plannedAt ?? ''))}" data-command-node-project="${escHtml(String(node.projectId ?? ''))}" data-command-node-stage="${escHtml(String(node.stageKey ?? ''))}">
        <div class="command-node-time">${plannedTime}${!enterprise || showSeconds ? countdown : ''}${overdueBadge}</div>
        <div class="command-node-meta">
            ${name}
            <span class="command-node-number">${escHtml(node.projectNumber || '—')}</span>
        </div>
        <span class="command-node-watermark" aria-hidden="true">${escHtml(node.stageName || '')}</span>
    </div>`;
}

function renderActiveProjectList(projects, emptyText = '暂无进行中项目', limit = 12, totalCount = null, methodCounts = null) {
    const source = projects || [];
    if (!source.length) return `<div class="command-empty">${escHtml(emptyText)}</div>`;
    const groups = new Map();
    source.forEach(project => {
        const method = procurementProjectKey(project);
        if (!groups.has(method)) groups.set(method, []);
        groups.get(method).push(project);
    });
    const preferred = procurementCatalog().methods.map(m=>m.id);
    const order = [...preferred.filter(method => groups.has(method)), ...[...groups.keys()].filter(method => !preferred.includes(method))];
    let remaining = limit;
    const rows = order.map(method => {
        const items = groups.get(method).slice(0, remaining);
        remaining -= items.length;
        if (!items.length) return '';
        const label = procurementProjectLabel(groups.get(method)[0]);
        const groupCount = methodCounts && Object.hasOwn(methodCounts, label) ? Number(methodCounts[label]) : groups.get(method).length;
        return `<section class="command-project-group"><h4><span>${escHtml(label)}</span><b>${groupCount}</b></h4>${items.map(p => `<button type="button" class="command-project-row" data-command-action="select-project" data-project-id="${escHtml(String(p.id ?? ''))}" title="点击查看项目详情">
        <span class="command-project-dot" style="background:${escHtml(projectColor(p))}"></span>
        <span class="command-project-copy"><strong>${escHtml(p.name || '未命名项目')}</strong><small>${escHtml(p.number || '—')} · ${escHtml(p.method || '未设置')} · ${Number(p.progress || 0)}%</small></span>
        <i aria-hidden="true">→</i>
    </button>`).join('')}</section>`;
    }).join('');
    const effectiveTotal = totalCount != null ? Number(totalCount) : source.length;
    const more = effectiveTotal > limit
        ? `<button type="button" class="command-project-more" data-command-action="open-metric-list" data-metric="active">查看全部 ${effectiveTotal} 个项目 →</button>`
        : '';
    return rows + more;
}

function commandMetricList(model, metric) {
    const definitions = {
        active: {title: '进行中', unit: '个项目', description: '查看正在推进的项目及当前阶段。', empty: '暂无进行中项目'},
        unopened: {title: '未开标项目', unit: '个项目', description: '查看开标节点尚未完成的项目。', empty: '暂无未开标项目'},
        dueSoon: {title: '7 天内节点', unit: '个节点', description: '查看今天至未来 7 天内到期的待办节点。', empty: '7 天内暂无待办节点', nodes: true},
        overdue: {title: '逾期节点', unit: '个节点', description: '按待办节点计数；一个项目可有多个逾期节点。', empty: '暂无逾期节点', nodes: true},
        completed: {title: '已完成', unit: '个项目', description: '查看进度已完成的项目。', empty: '暂无已完成项目'},
        pending: {title: '待办节点', unit: '个节点', description: '查看全部已设置计划的待办节点。', empty: '暂无待办节点', nodes: true},
    };
    const definition = definitions[metric];
    if (!model || !definition) return null;
    let rows;
    if (definition.nodes) {
        const projects = new Map((model.activeProjects || []).map(project => [String(project.id), project]));
        rows = (model.actions || []).filter(action => metric === 'pending' || (metric === 'overdue'
            ? action.urgency === 'overdue'
            : action.urgency === 'today' || action.urgency === 'soon'))
            .map(action => ({project: projects.get(String(action.projectId)) || {
                id: action.projectId, number: action.projectNumber, name: action.projectName,
            }, action}));
    } else {
        const projects = metric === 'active' ? model.activeProjects
            : metric === 'unopened' ? model.unopenedProjects : model.completedProjects;
        rows = (projects || []).map(project => ({project}));
    }
    return {...definition, rows, count: Number(model.metrics?.[metric] ?? rows.length)};
}

function renderCommandMetricRows(list, rows, filtered = false) {
    if (!rows.length) {
        return `<div class="command-metric-list-empty"><span data-ui-icon="${filtered ? '🔍' : '📋'}" aria-hidden="true"></span><strong>${escHtml(filtered ? '没有符合条件的结果' : list.empty)}</strong><p>${filtered ? '调整搜索内容或采购方式后重试。' : '关闭窗口可继续查看项目总览。'}</p></div>`;
    }
    const headings = list.nodes ? ['项目', '待办节点', '计划时间', '采购方式', '状态']
        : ['项目', '采购人', '采购方式', '当前阶段', '进度'];
    return `<table class="command-metric-list-table"><thead><tr>${headings.map(heading => `<th scope="col">${heading}</th>`).join('')}</tr></thead><tbody>${rows.map(({project, action}) => {
        const progress = Math.max(0, Math.min(100, Number(project.progress) || 0));
        const currentStage = project.current_stage_name || (project.stages || []).find(stage =>
            String(stage.key || stage.stage_key || '') === String(project.current_stage_key || ''))?.name || '未设置';
        const projectCell = `<td data-label="项目"><button type="button" class="command-metric-project-link" data-command-action="open-metric-project" data-project-id="${escHtml(String(project.id ?? ''))}" aria-label="${escHtml(`查看项目：${project.name || '未命名项目'}`)}"><strong>${escHtml(project.name || '未命名项目')}</strong><span data-ui-icon="▸" aria-hidden="true"></span></button><small class="command-metric-project-meta">${escHtml(project.number || '—')}${list.nodes ? ` · ${escHtml(project.purchaser || '未设置采购人')}` : ''}</small></td>`;
        const cells = list.nodes
            ? `<td data-label="待办节点"><strong>${escHtml(action.stageName || '待处理阶段')}</strong></td><td data-label="计划时间"><time datetime="${escHtml(String(action.plannedAt).replace(' ', 'T'))}">${escHtml(String(action.plannedAt).replace('T', ' '))}</time></td><td data-label="采购方式">${escHtml(project.method || '未设置')}</td><td data-label="状态"><span class="command-metric-status urgency-${escHtml(action.urgency)}">${escHtml(commandUrgencyLabel(action))}</span></td>`
            : `<td data-label="采购人">${escHtml(project.purchaser || '未设置')}</td><td data-label="采购方式">${escHtml(project.method || '未设置')}</td><td data-label="当前阶段">${escHtml(currentStage)}</td><td data-label="进度"><span class="command-metric-progress"><strong>${progress}%</strong><span role="progressbar" aria-label="项目进度" aria-valuenow="${progress}" aria-valuemin="0" aria-valuemax="100"><i style="width:${progress}%"></i></span></span></td>`;
        return `<tr class="command-metric-result">${projectCell}${cells}</tr>`;
    }).join('')}</tbody></table>`;
}

function openCommandMetricList(metric) {
    if (commandDashboardModel?.isAggregated) {
        const fullReady = typeof allProjectsComplete !== 'undefined'
            && Boolean(allProjectsComplete)
            && typeof allProjects !== 'undefined'
            && Array.isArray(allProjects);
        if (fullReady) {
            commandDashboardModel = commandCenterModel(allProjects, null, new Date());
        } else if (typeof ensureFullBusinessProjects === 'function') {
            showModal('正在加载明细…', '<div data-metric-loading style="text-align:center;padding:32px;color:var(--text2)" role="status">正在按需加载完整项目明细…</div>');
            const loading = document.querySelector('#modalBody [data-metric-loading]');
            const stillOpen = () => loading?.isConnected && document.getElementById('modalOverlay')?.classList.contains('open');
            void ensureFullBusinessProjects()
                .then(fullProjects => {
                    if (!stillOpen()) return;
                    commandDashboardModel = commandCenterModel(fullProjects, null, new Date());
                    openCommandMetricList(metric);
                })
                .catch(err => {
                    if (!stillOpen()) return;
                    loading.setAttribute('role', 'alert');
                    loading.style.color = 'var(--danger)';
                    loading.textContent = '加载完整项目明细失败：' + (err?.message || '请重试');
                });
            return;
        }
    }
    const list = commandMetricList(commandDashboardModel, metric);
    if (!list) return;
    const methods = [...new Set(list.rows.map(row => String(row.project.method || '未设置')))];
    showModal(`${list.title} · ${list.count} ${list.unit}`, `<section class="command-metric-list">
        <p class="command-metric-list-description">${escHtml(list.description)}</p>
        <div class="command-metric-list-toolbar">
            <label class="command-metric-search"><span data-ui-icon="🔍" aria-hidden="true"></span><input type="search" data-metric-query aria-label="搜索项目、编号、采购人或节点" placeholder="搜索项目、编号、采购人${list.nodes ? '或节点' : ''}" autocomplete="off"></label>
            <label class="command-metric-method"><span>采购方式</span><select data-metric-method aria-label="筛选采购方式"><option value="">全部采购方式</option>${methods.map(method => `<option value="${escHtml(method)}">${escHtml(method)}</option>`).join('')}</select></label>
            <button type="button" class="btn btn-secondary" data-metric-reset>重置筛选</button>
        </div>
        <div class="command-metric-list-summary" data-metric-summary role="status" aria-live="polite"></div>
        <p id="commandMetricScrollHint" class="sr-only">表格较宽时可左右滚动；聚焦表格区域后可使用左右方向键。</p>
        <div class="command-metric-list-results" data-metric-results role="region" aria-label="指标明细表格" aria-describedby="commandMetricScrollHint" tabindex="0"></div>
        <div class="command-metric-list-footer"><span>点击项目名称查看详情</span><button type="button" class="btn btn-secondary" data-metric-close>关闭列表</button></div>
    </section>`);
    document.getElementById('modal').classList.add('modal-wide');
    const root = document.getElementById('modalBody').querySelector('.command-metric-list');
    const query = root.querySelector('[data-metric-query]');
    const method = root.querySelector('[data-metric-method]');
    const update = () => {
        const text = query.value.trim().toLocaleLowerCase();
        const rows = list.rows.filter(({project, action}) => {
            const methodName = String(project.method || '未设置');
            if (method.value && methodName !== method.value) return false;
            return !text || [project.name, project.number, project.purchaser, methodName,
                project.current_stage_name, action?.stageName, action?.plannedAt]
                .join(' ').toLocaleLowerCase().includes(text);
        });
        root.querySelector('[data-metric-summary]').textContent = `显示 ${rows.length} / ${list.count} ${list.unit}`;
        root.querySelector('[data-metric-results]').innerHTML = renderCommandMetricRows(list, rows, Boolean(text || method.value));
    };
    query.addEventListener('input', update);
    method.addEventListener('change', update);
    root.querySelector('[data-metric-reset]').addEventListener('click', () => {
        query.value = '';
        method.value = '';
        method.dispatchEvent(new Event('change', {bubbles: true}));
        query.focus({preventScroll: true});
    });
    root.querySelector('[data-metric-close]').addEventListener('click', closeModal);
    update();
}

function renderCommandCenterDashboard(model, now = new Date()) {
    commandDashboardModel = model;
    const riskProjects = model.insights.riskProjects.slice(0, 5);
    const focus = (typeof commandDashboardKeyNodes === 'function' ? commandDashboardKeyNodes(now) : collectKeyNodes(typeof allProjects !== 'undefined' ? allProjects : [], now))[0] || null;
    const totalActionsCount = Number(model.actionsTotal ?? model.actions.length);
    const totalActiveCount = Number(model.metrics?.active ?? model.activeProjects.length);
    const enterprise = commandUsesWorkspaceTheme();
    const secondaryActions = `<button class="btn btn-secondary" data-command-action="batch-advance">批量推进</button>
                <button class="btn btn-secondary" data-command-action="import-projects">导入项目</button>
                <button class="btn btn-secondary" data-command-action="export">导出项目</button>`;
    const actions = enterprise
        ? `<details class="project-more-menu enterprise-actions"><summary class="btn btn-secondary project-more-trigger">更多操作 <span aria-hidden="true">▾</span></summary><div class="project-more-dropdown">${secondaryActions}</div></details>`
        : secondaryActions;
    const intro = `<header class="command-page-intro">
            <div>
                <h1>总览看板</h1>
                <p>${enterprise ? now.toLocaleDateString('zh-CN', {year:'numeric', month:'long', day:'numeric', weekday:'long'}) : '查看待办事项、项目进度和临近节点。'}</p>
            </div>
            <div class="command-page-actions">
                ${actions}
                <button class="btn btn-primary" data-command-action="new-project">＋ 新建项目</button>
            </div>
        </header>`;
    const queue = `<article class="command-panel command-action-queue">
                <div class="command-panel-head"><div><span>待办节点</span><small>按紧急程度排序，点击直接处理对应阶段</small></div><button type="button" class="btn btn-ghost btn-sm" data-command-action="open-metric-list" data-metric="pending">全部待办 ${totalActionsCount}</button></div>
                <div id="commandTaskArea">${renderCommandTaskArea(model)}</div>
            </article>`;
    const node = `<article class="command-node-card" data-command-node-card>
                <i class="command-node-accent" aria-hidden="true"></i>
                <header class="command-node-head">
                    <div class="command-node-title"><span class="command-node-dot" aria-hidden="true"></span>下一个关键节点</div>
                    <div class="command-node-head-right">
                        ${focus ? `<span class="command-node-tag" title="${escHtml(focus.stageName || '')}">${escHtml(focus.stageName || '关键节点')}</span>` : ''}
                        <button type="button" class="command-node-next" data-command-node-next title="切换到下一个关键节点" ${focus ? '' : 'disabled'}>下一个 →</button>
                    </div>
                </header>
                <div class="command-node-body">${renderNearestNodeCountdown(focus, new Date())}</div>
                <p class="command-node-context">仅展示尚未到期的计划节点；${model.metrics.overdue ? `另有 ${model.metrics.overdue} 个逾期节点，请在逾期明细中处理。` : '当前没有逾期节点。'}</p>
            </article>`;
    const metricIcon = name => enterprise
        ? `<span class="workspace-metric-icon" aria-hidden="true">${globalThis.PMIcons?.workspace?.(name) || ''}</span>` : '';
    const metrics = `<div class="command-metric-grid">
                <button type="button" class="command-metric${Number(model.metrics.active) > 0 ? '' : ' is-zero'}" data-command-action="open-metric-list" data-metric="active" data-metric-zero="${Number(model.metrics.active) > 0 ? 'false' : 'true'}" aria-haspopup="dialog"><span>${metricIcon('active')}进行中</span><strong>${model.metrics.active}</strong> <small class="command-metric-unit">个项目</small></button>
                <button type="button" class="command-metric info${Number(model.metrics.unopened) > 0 ? '' : ' is-zero'}" data-command-action="open-metric-list" data-metric="unopened" data-metric-zero="${Number(model.metrics.unopened) > 0 ? 'false' : 'true'}" aria-haspopup="dialog"><span>${metricIcon('unopened')}未开标项目</span><strong>${model.metrics.unopened}</strong> <small class="command-metric-unit">个项目</small></button>
                <button type="button" class="command-metric warning${Number(model.metrics.dueSoon) > 0 ? '' : ' is-zero'}" data-command-action="open-metric-list" data-metric="dueSoon" data-metric-zero="${Number(model.metrics.dueSoon) > 0 ? 'false' : 'true'}" aria-haspopup="dialog"><span>${metricIcon('dueSoon')}7 天内节点</span><strong>${model.metrics.dueSoon}</strong> <small class="command-metric-unit">个节点</small></button>
                <button type="button" class="command-metric danger${Number(model.metrics.overdue) > 0 ? '' : ' is-zero'}" data-command-action="open-metric-list" data-metric="overdue" data-metric-zero="${Number(model.metrics.overdue) > 0 ? 'false' : 'true'}" aria-haspopup="dialog"><span>${metricIcon('overdue')}逾期节点</span><strong>${model.metrics.overdue}</strong> <small class="command-metric-unit">个节点</small></button>
                <button type="button" class="command-metric positive${Number(model.metrics.completed) > 0 ? '' : ' is-zero'}" data-command-action="open-metric-list" data-metric="completed" data-metric-zero="${Number(model.metrics.completed) > 0 ? 'false' : 'true'}" aria-haspopup="dialog"><span>${metricIcon('completed')}已完成</span><strong>${model.metrics.completed}</strong> <small class="command-metric-unit">个项目</small></button>
            </div>`;
    const risks = `<article class="command-panel command-risk-panel">
                <div class="command-panel-head"><div><span>风险事项</span><small>逾期、质疑与投诉</small></div><b class="${riskProjects.length > 0 ? 'has-risk' : 'is-zero'}" data-metric-zero="${riskProjects.length > 0 ? 'false' : 'true'}">${riskProjects.length}</b></div>
                <div class="command-risk-list">${riskProjects.map(project => `<button type="button" data-command-action="select-project" data-project-id="${escHtml(String(project.id ?? ''))}">
                    <span class="command-risk-dot"></span><span><strong>${escHtml(project.name)}</strong><small>${escHtml(project.number || '')} · ${escHtml(project.challenge_state || '存在逾期节点')}</small></span><i>→</i>
                </button>`).join('') || '<div class="command-empty command-empty-positive">未发现高优先级风险</div>'}</div>
            </article>`;
    const active = `<article class="command-panel command-project-panel">
                <div class="command-panel-head"><div><span>进行中项目</span><small>显示前 5 个，完整项目保留在侧栏与明细列表</small></div><b>${totalActiveCount}</b></div>
                <div class="command-project-list">${enterprise ? renderEnterpriseProjects(model.activeProjects, totalActiveCount) : renderActiveProjectList(model.activeProjects, '暂无进行中项目', 5, model.isAggregated ? totalActiveCount : null, model.activeMethodCounts || null)}</div>
            </article>`;
    const methods = `<article class="command-panel command-insight-panel">
                <div class="command-panel-head"><div><span>采购方式分布</span><small>全部项目，含已关闭；点击进入采购方式看板</small></div><b>${model.metrics.total}</b></div>
                ${renderInsightBreakdown(model.insights)}
            </article>`;
    const deadlines = renderBusinessDeadlineOverview(model.deadlineOverview);
    const content = enterprise
        ? `${metrics}<div class="enterprise-overview">${queue}<div class="enterprise-priorities">${node}${risks}</div>${active}${methods}</div>${deadlines}`
        : `<section class="command-overview-grid">${queue}${node}${metrics}</section><section class="command-content-grid">${risks}${active}${methods}${deadlines}</section>`;
    return `<div class="command-dashboard command-dashboard-enter command-dashboard-v22${enterprise ? ' enterprise-dashboard' : ''}">${intro}${content}</div>`;
}

function renderCommandTaskArea(model) {
    const labels = {all:'全部',overdue:'逾期',today:'今日',soon:'7 天内'};
    const bucket = model?.isAggregated && model?.taskBuckets?.[commandTaskFilter];
    let preview;
    let totalCount;
    if (bucket && Array.isArray(bucket.items)) {
        preview = bucket.items.slice(0, 6);
        totalCount = Number(bucket.count ?? preview.length);
    } else {
        const rows = (model.actions || []).filter(item => commandTaskFilter==='all'
            || (commandTaskFilter==='soon' ? ['today','soon'].includes(item.urgency) : item.urgency===commandTaskFilter));
        preview = rows.slice(0, 6);
        totalCount = rows.length;
    }
    const summary = totalCount > preview.length
        ? `显示前 ${preview.length} 条，共 ${totalCount} 个节点` : `${totalCount} 个节点`;
    const list = commandUsesWorkspaceTheme() ? renderEnterpriseTasks(preview) : `<div class="command-action-list">${preview.map(renderPriorityAction).join('') || '<div class="command-empty">当前条件下暂无待办节点</div>'}</div>`;
    return `<div class="command-task-filters" role="group" aria-label="筛选待办节点">${Object.entries(labels).map(([key,label])=>`<button type="button" data-command-action="filter-tasks" data-command-filter="${key}" aria-pressed="${key===commandTaskFilter}" class="${key===commandTaskFilter?'active':''}">${label}</button>`).join('')}<span>${summary}</span></div>${list}`;
}

function filterCommandTasks(filter) {
    if (!['all','overdue','today','soon'].includes(filter) || !commandDashboardModel) return;
    commandTaskFilter=filter;
    const area=document.getElementById('commandTaskArea');
    if (!area) return;
    area.innerHTML=renderCommandTaskArea(commandDashboardModel);
    area.querySelector(`[data-command-filter="${filter}"]`)?.focus({preventScroll:true});
}

function buildProjectNextActions(project, currentStage) {
    if (!project || project.is_terminated || Number(project.progress || 0) >= 100) return [];
    const actions = [];
    if (currentStage) {
        actions.push({
            kind: 'complete-stage',
            stageKey: currentStage.key || currentStage.stage_key || '',
            label: `处理${currentStage.name || '当前阶段'}`,
        });
        if (!commandStageDate(currentStage)) {
            actions.push({
                kind: 'schedule-stage',
                stageKey: currentStage.key || currentStage.stage_key || '',
                label: '设置计划日期',
            });
        }
    }
    return actions.slice(0, 3);
}

function projectRiskSummary(project, now = new Date()) {
    const risks = [];
    if (project?.challenge_state) risks.push(project.challenge_state);
    const overdue = rankCommandActions([project],now).filter(item=>item.urgency==='overdue').length;
    if (overdue) risks.push(`${overdue} 个逾期节点`);
    if (!project?.is_terminated && Number(project?.progress || 0)<100 && !project?.prepare_owner && !project?.review_owner) risks.push('关键负责人待补充');
    return risks;
}

function projectWorkspaceModel(project) {
    const stages = orderProjectStages(project?.stages).filter(stage=>!stage.template_removed);
    const currentStage = project?.is_terminated || Number(project?.progress || 0)>=100 ? null : stages.find(stage => (
        (stage.key || stage.stage_key) === project?.current_stage_key
        && !stage.completed && !stage.skipped
    )) || stages.find(stage => !stage.completed && !stage.skipped) || null;
    return {
        project,
        stages,
        currentStage,
        nextActions: buildProjectNextActions(project, currentStage),
        risk: projectRiskSummary(project),
    };
}

function renderProjectIdentity(project) {
    const status = project.is_terminated ? '已关闭' : Number(project.progress || 0) >= 100 ? '已完成' : '进行中';
    return `<div class="project-command-identity">
        <div>
            <h2>${escHtml(project.name || '')}</h2>
            <p>${escHtml(project.number || '')} · ${escHtml(project.method || '未设置采购方式')} · ${escHtml(project.purchaser || '未设置采购人')}</p>
        </div>
        <div class="project-command-progress">
            <span>${escHtml(status)}</span><strong>${Number(project.progress || 0)}%</strong>
            <i><b style="width:${Math.max(0, Math.min(100, Number(project.progress || 0)))}%"></b></i>
        </div>
    </div>`;
}

function renderStageRail(model) {
    const currentKey = model.currentStage?.key || model.currentStage?.stage_key || '';
    const preparation=['plan_received','online_documents','agreement_signed'];
    if(typeof hasInlineOnlineBidding==='function' && hasInlineOnlineBidding(model.project)
        && preparation.every((key,index)=>(model.stages[index]?.key || model.stages[index]?.stage_key)===key)) {
        const node=(stage,index)=>{
            const key=stage.key || stage.stage_key;
            const state=stage.skipped?'skipped':stage.completed?'done':key===currentKey?'current':'pending';
            return `<button type="button" class="project-stage-node ${state}" data-command-action="open-stage" data-stage-key="${escHtml(key)}" title="${escHtml(stage.name || '')}"><span>${stage.completed?'✓':stage.skipped?'–':index+1}</span><small>${escHtml(stage.name || '')}</small></button>`;
        };
        const prepared=model.stages.slice(0,3),done=prepared.filter(s=>s.completed || s.skipped).length;
        return `<div class="project-stage-rail online-stage-rail" aria-label="网上竞价办理步骤"><details class="online-stage-group online-stage-preparation" ${preparation.includes(currentKey)?'open':''}><summary><span>1</span><strong>项目准备</strong><small>${done}/3 已办</small></summary><div>${prepared.map(node).join('')}</div></details>${model.stages.slice(3).map((s,index)=>`<div class="online-stage-group">${node(s,index+1)}</div>`).join('')}</div>`;
    }
    return `<div class="project-stage-rail" aria-label="项目阶段轨道">
        ${model.stages.map((stage, index) => {
            const key = stage.key || stage.stage_key || '';
            const state = stage.skipped ? 'skipped' : stage.completed ? 'done' : key === currentKey ? 'current' : 'pending';
            return `<button type="button" class="project-stage-node ${state}" data-command-action="open-stage" data-stage-key="${escHtml(String(key))}" title="${escHtml(stage.name || '')}">
                <span>${stage.completed ? '✓' : stage.skipped ? '–' : index + 1}</span>
                <small>${escHtml(stage.name || '')}</small>
            </button>`;
        }).join('')}
    </div>`;
}

function renderProjectActionStrip(model) {
    const riskText = model.risk.length ? model.risk.join(' · ') : '当前未发现高优先级风险';
    const stage=model.currentStage;
    const owner=stage?.responsible_person || (stage?.key==='doc_prepare'?model.project?.prepare_owner:stage?.key==='doc_review'?model.project?.review_owner:'') || '未指定';
    const deadline=commandStageDate(stage);
    const schedule=deadline ? commandDisplayPlan(deadline) : '未设置计划时间';
    const definition = stage && typeof projectStageDefinition === 'function' ? projectStageDefinition(stage, model.project) : stage;
    const timing = stage && typeof stageTiming === 'function' ? stageTiming(stage) : null;
    const currentIndex = model.stages.indexOf(stage);
    const next = currentIndex < 0 ? null : model.stages.slice(currentIndex + 1).find(item => !item.completed && !item.skipped);
    return `<div class="project-command-summary">
        <div class="project-command-now">
            <span>当前阶段</span>
            <strong>${definition?.icon ? `<span data-ui-icon="${escHtml(definition.icon)}"></span> ` : ''}${escHtml(definition?.name || (model.project?.is_terminated?'项目已关闭':'项目已完成'))}</strong>
            ${stage ? `<span class="project-action-context">负责人：${escHtml(owner)}<i aria-hidden="true">·</i>计划：${escHtml(schedule)}</span>` : ''}
            <small class="project-action-risk">${timing?.label ? `<span class="timing-badge ${timing.cls}">${escHtml(timing.label)}</span> ` : ''}${escHtml(riskText)}${next ? `<span class="project-action-next">下一步：${escHtml(next.name || next.stage_name || '')}</span>` : ''}</small>
        </div>
        <div class="project-command-actions">
            ${model.nextActions.map((action, index) => `<button type="button" class="btn ${index === 0 ? 'btn-primary' : 'btn-secondary'}" data-command-action="${action.stageKey ? 'open-stage' : 'switch-project-tab'}" ${action.stageKey ? `data-stage-key="${escHtml(String(action.stageKey))}"` : 'data-tab="tasks"'}>${escHtml(action.label)}</button>`).join('')}
            <button type="button" class="btn btn-secondary project-overview-toggle" data-command-action="toggle-project-overview" aria-expanded="false">展开概览</button>
        </div>
    </div>`;
}

function toggleProjectQuickOverview(control) {
    const body = control?.closest?.('.project-command-workspace')?.querySelector?.('.project-quick-overview');
    if (!body) return false;
    const expanded = control.getAttribute('aria-expanded') !== 'true';
    control.setAttribute('aria-expanded', String(expanded));
    control.textContent = expanded ? '收起概览' : '展开概览';
    body.hidden = !expanded;
    return expanded;
}

function mountProjectWorkspace(project) {
    const tabs = document.getElementById('projectTabs');
    if (!tabs?.parentNode) return;
    let workspace = document.getElementById('commandProjectWorkspace');
    if (!workspace) {
        workspace = document.createElement('section');
        workspace.id = 'commandProjectWorkspace';
        workspace.className = 'project-command-workspace';
        tabs.parentNode.insertBefore(workspace, tabs);
    }
    const model = projectWorkspaceModel(project);
    const supplierRiskBanner = typeof renderSupplierRiskBanner === 'function' ? renderSupplierRiskBanner(project) : '';
    const supplierRows = typeof renderLotSupplierRows === 'function' ? renderLotSupplierRows(project) : '';
    workspace.innerHTML = `${renderProjectActionStrip(model)}<div class="project-quick-overview" hidden>${supplierRiskBanner}${renderStageRail(model)}${supplierRows}</div>`;
    if (typeof applyStableVisualSemantics === 'function') applyStableVisualSemantics(workspace);
}

let commandPaletteReturnFocus = null;
let commandSearchCache = {projects: null, version: null, entries: null};
let commandPaletteRemoteProjects = [];
let commandPaletteSearchSeq = 0;
let commandPaletteSearchTimer = null;

function trapModalFocus(event, container) {
    if (event.key !== 'Tab') return;
    const controls = Array.from(container.querySelectorAll(
        'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
    ));
    if (!controls.length) return;
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (controls.length === 1
        || (event.shiftKey && document.activeElement === first)
        || (!event.shiftKey && document.activeElement === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
    }
}

function focusSafely(target) {
    if (!target || typeof target.focus !== 'function' || target.isConnected === false) return false;
    for (let node = target; node; node = node.parentElement) {
        if (
            node.isConnected === false
            || node.disabled === true
            || node.hidden === true
            || node.inert === true
            || node.hasAttribute?.('disabled')
            || node.hasAttribute?.('hidden')
            || node.hasAttribute?.('inert')
            || node.getAttribute?.('aria-disabled') === 'true'
            || node.getAttribute?.('aria-hidden') === 'true'
        ) return false;
        if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
            const style = window.getComputedStyle(node);
            if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
                return false;
            }
        }
    }
    try {
        target.focus();
    } catch (error) {
        return false;
    }
    return document.activeElement === target;
}

function focusFallback(excludedOverlay = null) {
    const selector = 'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';
    const overlay = document.getElementById('commandPalette');
    if (overlay && overlay !== excludedOverlay && overlay.classList.contains('open')) {
        const controls = Array.from(overlay.querySelectorAll?.(selector) || []);
        if (controls.some(control => focusSafely(control))) return true;
    }
    if (focusSafely(document.querySelector?.('.nav-item.active'))) return true;
    const focusTemporary = target => {
        if (!target) return false;
        const hadTabIndex = target.hasAttribute?.('tabindex') || false;
        if (!hadTabIndex) target.setAttribute?.('tabindex', '-1');
        const focused = focusSafely(target);
        if (!hadTabIndex) target.removeAttribute?.('tabindex');
        return focused;
    };
    if (focusTemporary(document.querySelector?.('.view.active'))) return true;
    return focusTemporary(document.getElementById('app'));
}

function enhancePrimaryNavigation() {
    document.querySelector('.command-global-rail')?.remove();
    const versionBadge = document.querySelector('.logo span');
    versionBadge?.remove();
    document.querySelector('#view-dashboard > .view-header')?.remove();
}

function ensureCommandPalette() {
    if (document.getElementById('commandPalette')) return;
    const overlay = document.createElement('div');
    overlay.id = 'commandPalette';
    overlay.className = 'command-palette-overlay';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.innerHTML = `
        <section class="command-palette" role="dialog" aria-modal="true" aria-label="搜索与命令">
            <div class="command-palette-search">
                <span aria-hidden="true">⌕</span>
                <input id="commandPaletteInput" autocomplete="off" placeholder="搜索项目、编号、采购人或命令" aria-label="搜索项目或命令" role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="commandPaletteResults">
                <kbd>Esc</kbd>
                <button class="command-palette-close" type="button" aria-label="关闭命令面板">关闭</button>
            </div>
            <div id="commandPaletteStatus" class="sr-only" role="status" aria-live="polite"></div>
            <div id="commandPaletteResults" class="command-palette-results" role="listbox" aria-label="项目与命令搜索结果"></div>
        </section>`;
    overlay.addEventListener('click', event => {
        if (event.target === overlay || event.target.closest('.command-palette-close')) {
            closeCommandPalette();
            return;
        }
        const item = event.target.closest('[data-command-entry]');
        if (!item) return;
        runCommandPaletteEntry(item.dataset.commandType, item.dataset.commandValue);
    });
    overlay.querySelector('input').addEventListener('input', event => {
        filterCommandPalette(event.target.value);
    });
    overlay.addEventListener('keydown', event => {
        if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
        const input = overlay.querySelector('input');
        const entries = [...overlay.querySelectorAll('[data-command-entry]')];
        const onInput = event.target === input;
        const onResult = !!event.target.closest('[data-command-entry]');
        if ((onInput || onResult) && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
            event.preventDefault();
            if (!entries.length) return;
            const index = entries.findIndex(entry => entry.classList.contains('active'));
            const next = (index + (event.key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length;
            activateCommandPaletteResult(entries[next]);
            if (onResult) entries[next].focus();
            return;
        }
        if (onInput && event.key === 'Enter') {
            event.preventDefault();
            entries.find(entry => entry.classList.contains('active'))?.click();
            return;
        }
        trapModalFocus(event, overlay);
    });
    overlay.addEventListener('focusin', event => {
        const entry = event.target.closest('[data-command-entry]');
        if (entry) activateCommandPaletteResult(entry);
    });
    document.body.appendChild(overlay);
}

function commandPaletteProjectSource() {
    const fullReady = typeof allProjectsComplete !== 'undefined' && Boolean(allProjectsComplete);
    if (fullReady || (typeof allProjects !== 'undefined' && Array.isArray(allProjects) && allProjects.length > 0)) {
        return allProjects;
    }
    const merged = [];
    const seen = new Set();
    const pushAll = list => {
        if (!Array.isArray(list)) return;
        for (const p of list) {
            if (!p || p.id == null) continue;
            const id = Number(p.id);
            if (seen.has(id)) continue;
            seen.add(id);
            merged.push(p);
        }
    };
    if (typeof commandPaletteRemoteProjects !== 'undefined') pushAll(commandPaletteRemoteProjects);
    if (typeof sidebarPageProjects !== 'undefined') pushAll(sidebarPageProjects);
    if (typeof projectById !== 'undefined' && projectById instanceof Map) pushAll(Array.from(projectById.values()));
    return merged;
}

function commandPaletteEntries() {
    const commands = [
        {type: 'view', value: 'dashboard', title: '打开总览看板', meta: '工作区'},
        {type: 'view', value: 'procure', title: '打开采购方式看板', meta: '工作区'},
        {type: 'view', value: 'calendar', title: '打开日历视图', meta: '工作区'},
        {type: 'import', value: 'projects', title: '导入项目', meta: '操作'},
        {type: 'new', value: 'project', title: '新建项目', meta: '操作'},
    ];
    const projectSource = typeof commandPaletteProjectSource === 'function'
        ? commandPaletteProjectSource()
        : (typeof allProjects === 'undefined' ? [] : allProjects);
    const projects = commandSearchIndex(projectSource).map(entry => ({
        type: 'project',
        value: String(entry.project.id),
        title: entry.project.name || '',
        meta: `${entry.project.number || ''} · ${entry.project.purchaser || '未设置采购人'}`,
        searchText: entry.normalized,
    }));
    return [...commands, ...projects];
}

function commandSearchIndex(projects) {
    const source = projects || [];
    const version = typeof sidebarDataVersion === 'number' ? sidebarDataVersion : source;
    if (commandSearchCache.projects === source && commandSearchCache.version === version) {
        return commandSearchCache.entries;
    }
    const entries = source.map(project => ({
        project,
        normalized: projectSearchById.get(Number(project.id)) || projectSearchText(project),
    }));
    commandSearchCache = {projects: source, version, entries};
    return entries;
}

function _renderCommandPaletteMatches(query = '', loadingRemote = false) {
    const results = document.getElementById('commandPaletteResults');
    if (!results) return [];
    const normalized = String(query).trim().toLocaleLowerCase();
    const matches = commandPaletteEntries().filter(entry => (
        !normalized || `${entry.title} ${entry.meta} ${entry.searchText || ''}`.toLocaleLowerCase().includes(normalized)
    )).slice(0, 12);
    results.innerHTML = matches.length ? matches.map((entry, index) => `
        <button type="button" class="command-palette-item" id="commandPaletteResult${index}" role="option" aria-selected="false"
            data-command-entry data-command-type="${entry.type}" data-command-value="${escHtml(entry.value)}">
            <span><strong>${escHtml(entry.title)}</strong><small>${escHtml(entry.meta)}</small></span>
            <kbd>↵</kbd>
        </button>`).join('') : `<div class="command-palette-empty">${loadingRemote ? '正在检索项目…' : '没有匹配的项目或命令'}</div>`;
    const status = document.getElementById('commandPaletteStatus');
    if (status) status.textContent = `${matches.length} 个搜索结果，使用上下方向键选择，回车打开。`;
    activateCommandPaletteResult(results.querySelector('[data-command-entry]'));
    return matches;
}

function filterCommandPalette(query = '') {
    const results = document.getElementById('commandPaletteResults');
    if (!results) return [];
    const rawTrimmed = String(query).trim();
    const normalized = rawTrimmed.toLocaleLowerCase();
    const fullReady = typeof allProjectsComplete !== 'undefined' && Boolean(allProjectsComplete);
    const hasUnloadedPool = !fullReady && (
        (typeof sidebarServerPagination !== 'undefined' && Boolean(sidebarServerPagination.enabled))
        || (typeof projectYearSummary !== 'undefined' && Number(projectYearSummary?.total_count || 0) > 200)
    );
    if (typeof commandPaletteSearchTimer !== 'undefined' && commandPaletteSearchTimer) {
        clearTimeout(commandPaletteSearchTimer);
        commandPaletteSearchTimer = null;
    }
    if (!normalized || !hasUnloadedPool || typeof api !== 'function') {
        if (typeof commandPaletteSearchSeq === 'number') commandPaletteSearchSeq += 1;
        return typeof _renderCommandPaletteMatches === 'function'
            ? _renderCommandPaletteMatches(query, false)
            : [];
    }
    const seq = ++commandPaletteSearchSeq;
    const initialMatches = _renderCommandPaletteMatches(query, true);
    commandPaletteSearchTimer = setTimeout(() => {
        const params = new URLSearchParams({
            year: 'all',
            q: rawTrimmed,
            compact: '1',
            paginated: '1',
            page: '1',
            page_size: '20',
        });
        void api('GET', `/api/projects?${params.toString()}`)
            .then(res => {
                if (seq !== commandPaletteSearchSeq) return;
                const items = Array.isArray(res) ? res : (Array.isArray(res?.items) ? res.items : []);
                commandPaletteRemoteProjects = items;
                items.forEach(p => {
                    if (!p || p.id == null) return;
                    const pid = Number(p.id);
                    if (typeof projectById !== 'undefined' && projectById instanceof Map && !projectById.has(pid)) {
                        projectById.set(pid, p);
                    }
                    if (typeof projectSearchById !== 'undefined' && projectSearchById instanceof Map && typeof projectSearchText === 'function') {
                        projectSearchById.set(pid, projectSearchText(p));
                    }
                });
                commandSearchCache = {projects: null, version: null, entries: null};
                const overlay = document.getElementById('commandPalette');
                const input = document.getElementById('commandPaletteInput');
                if (overlay?.classList?.contains('open') && String(input?.value || '').trim().toLocaleLowerCase() === normalized) {
                    _renderCommandPaletteMatches(input.value, false);
                }
            })
            .catch(() => {
                if (seq !== commandPaletteSearchSeq) return;
                const overlay = document.getElementById('commandPalette');
                const input = document.getElementById('commandPaletteInput');
                if (overlay?.classList?.contains('open') && String(input?.value || '').trim().toLocaleLowerCase() === normalized) {
                    _renderCommandPaletteMatches(input.value, false);
                }
            });
    }, 80);
    return initialMatches;
}

function activateCommandPaletteResult(active) {
    document.querySelectorAll('#commandPaletteResults [data-command-entry]').forEach(entry => {
        entry.classList.toggle('active', entry === active);
        entry.setAttribute('aria-selected', String(entry === active));
    });
    const input = document.getElementById('commandPaletteInput');
    if (active) {
        input?.setAttribute('aria-activedescendant', active.id);
        active.scrollIntoView?.({block: 'nearest'});
    } else input?.removeAttribute('aria-activedescendant');
}

function runCommandPaletteEntry(type, value) {
    closeCommandPalette();
    if (type === 'project') selectProject(Number(value));
    else if (type === 'view') switchView(value);
    else if (type === 'new') showNewProjectModal();
    else if (type === 'import') showProjectImportDialog();
}

function openCommandPalette(query = '') {
    ensureCommandPalette();
    const overlay = document.getElementById('commandPalette');
    const input = document.getElementById('commandPaletteInput');
    if (!overlay.classList.contains('open')) commandPaletteReturnFocus = document.activeElement;
    overlay.classList.add('open');
    overlay.setAttribute('aria-hidden', 'false');
    input.value = query;
    filterCommandPalette(query);
    input.focus();
}

function closeCommandPalette() {
    const overlay = document.getElementById('commandPalette');
    if (!overlay?.classList.contains('open')) return;
    const shouldRestoreFocus = typeof overlay.contains !== 'function'
        || overlay.contains(document.activeElement);
    overlay.classList.remove('open');
    overlay.setAttribute('aria-hidden', 'true');
    if (shouldRestoreFocus && !focusSafely(commandPaletteReturnFocus)) focusFallback(overlay);
    commandPaletteReturnFocus = null;
}

let commandFocusRotationTimer = null;
let commandCountdownTimer = null;
let commandCarouselTimer = null;
let commandCarouselPaused = false;
let commandMotionPreference = null;

// 获取当前卡片展示的有效节点列表（按截止时间升序）。
// 优先使用卡片自身的缓存（避免每次 tick 全量重算）；无缓存时重新收集。
function cardNodeList(card, now) {
    if (!card || !card.__nodeList || !card.__nodeList.length) {
        card.__nodeList = typeof commandDashboardKeyNodes === 'function' ? commandDashboardKeyNodes(now) : collectKeyNodes(typeof allProjects !== 'undefined' ? allProjects : [], now);
    }
    return card.__nodeList;
}

// 从卡片当前展示的节点反查其在列表中的下标；找不到则回退到列表第一项。
function cardCurrentIndex(card, now) {
    const nodes = cardNodeList(card, now);
    if (!nodes.length) return -1;
    const projectId = card.getAttribute('data-command-node-project');
    const stageKey = card.getAttribute('data-command-node-stage');
    const index = nodes.findIndex(node => (
        String(node.projectId ?? '') === String(projectId ?? '')
        && String(node.stageKey ?? '') === String(stageKey ?? '')
    ));
    return index >= 0 ? index : 0;
}

// 将轮播切换到指定下标的节点；切换时刷新节点列表、卡片内容和头部标签/按钮状态。
function showCommandNode(card, index, now = new Date()) {
    const nodes = typeof commandDashboardKeyNodes === 'function' ? commandDashboardKeyNodes(now) : collectKeyNodes(typeof allProjects !== 'undefined' ? allProjects : [], now);
    card.__nodeList = nodes;
    if (!nodes.length) {
        card.__node = null;
        card.removeAttribute('data-command-node-project');
        card.removeAttribute('data-command-node-stage');
        const body = card.querySelector('.command-node-body');
        if (body) {
            body.setAttribute('data-rendered', 'empty');
            body.innerHTML = '<div class="command-node-empty">暂无未到期计划节点</div>';
        }
        const tag = card.querySelector('.command-node-tag');
        if (tag) tag.remove();
        const nextBtn = card.querySelector('[data-command-node-next]');
        if (nextBtn) nextBtn.setAttribute('disabled', '');
        return;
    }
    const safeIndex = ((Number(index) % nodes.length) + nodes.length) % nodes.length;
    const node = nodes[safeIndex];
    card.__node = node;
    card.setAttribute('data-command-node-project', String(node.projectId ?? ''));
    card.setAttribute('data-command-node-stage', String(node.stageKey ?? ''));
    const body = card.querySelector('.command-node-body');
    if (body) {
        body.setAttribute('data-rendered', 'node');
        body.innerHTML = renderNearestNodeCountdown(node, now);
    }
    const tag = card.querySelector('.command-node-tag');
    if (tag) {
        tag.textContent = node.stageName || '关键节点';
        tag.title = node.stageName || '';
        tag.classList.remove('is-overdue');
    }
    const nextBtn = card.querySelector('[data-command-node-next]');
    if (nextBtn) nextBtn.removeAttribute('disabled');
    card.classList.add('is-switching');
    requestAnimationFrame(() => card.classList.remove('is-switching'));
    card.dataset.commandNodeIndex = String(safeIndex);
}

// 自动轮播与「下一个」按钮共用的切换入口：总是切到列表中的下一项（循环回第一项），
// 并重置完整的 8 秒轮播计时。基于实时收集的有效节点，避免缓存列表中的过期节点。
function switchToNextNode(root, now = new Date()) {
    const scope = root && typeof root.querySelectorAll === 'function' ? root : document;
    const card = scope.querySelector?.('[data-command-node-card]');
    if (!card) return;
    const nodes = typeof commandDashboardKeyNodes === 'function' ? commandDashboardKeyNodes(now) : collectKeyNodes(typeof allProjects !== 'undefined' ? allProjects : [], now);
    card.__nodeList = nodes;
    if (nodes.length < 2) return;
    const nextIndex = (cardCurrentIndex(card, now) + 1) % nodes.length;
    showCommandNode(card, nextIndex, now);
    resetCommandCarousel(root);
}

// 重置（并重启）8 秒自动轮播计时。每次手动点击/切换节点后必须调用，保证完整 8 秒周期。
function resetCommandCarousel(root = document) {
    if (commandCarouselTimer) clearInterval(commandCarouselTimer);
    commandCarouselTimer = null;
    const scope = root && typeof root.querySelectorAll === 'function' ? root : document;
    const card = scope.querySelector?.('[data-command-node-card]');
    if (!card) return;
    const nodes = cardNodeList(card, new Date());
    if (nodes.length < 2 || commandCarouselPaused) return;
    if ((typeof effectiveMotionPreference==='function'?effectiveMotionPreference()!=='normal':globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches)) return;
    commandCarouselTimer = setInterval(() => {
        if (commandCarouselPaused || card.contains?.(globalThis.document?.activeElement)) return;
        const now = new Date();
        const fresh = typeof commandDashboardKeyNodes === 'function' ? commandDashboardKeyNodes(now) : collectKeyNodes(typeof allProjects !== 'undefined' ? allProjects : [], now);
        if (fresh.length < 2) {
            // 有效节点不足两个（含当前节点已到期被剔除的情况）：刷新展示并等待
            card.__nodeList = fresh;
            if (fresh.length === 0) showCommandNode(card, 0, now);
            else if (!card.__node || !fresh.some(node => (
                String(node.projectId ?? '') === String(card.__node.projectId ?? '')
                && String(node.stageKey ?? '') === String(card.__node.stageKey ?? '')
            ))) {
                showCommandNode(card, 0, now);
            }
            return;
        }
        const nextIndex = (cardCurrentIndex(card, now) + 1) % fresh.length;
        showCommandNode(card, nextIndex, now);
    }, 8000);
}

function updateNearestNodeCountdown(root = document, now = new Date()) {
    const scope = root && typeof root.querySelectorAll === 'function' ? root : document;
    const card = scope.querySelector?.('[data-command-node-card]');
    if (!card) return;
    const projectIdAttr = card.getAttribute('data-command-node-project');
    const stageKeyAttr = card.getAttribute('data-command-node-stage');
    let node = card.__node;
    if (!(projectIdAttr && stageKeyAttr) || !node) {
        node = (typeof commandDashboardKeyNodes === 'function' ? commandDashboardKeyNodes(now) : collectKeyNodes(typeof allProjects !== 'undefined' ? allProjects : [], now))[0] || null;
    }
    if (!node) {
        card.__node = null;
        card.removeAttribute('data-command-node-project');
        card.removeAttribute('data-command-node-stage');
        const body = card.querySelector('.command-node-body');
        if (body && body.getAttribute('data-rendered') !== 'empty') {
            body.setAttribute('data-rendered', 'empty');
            body.innerHTML = '<div class="command-node-empty">暂无未到期计划节点</div>';
        }
        const tag = card.querySelector('.command-node-tag');
        if (tag) tag.remove();
        const nextBtn = card.querySelector('[data-command-node-next]');
        if (nextBtn) nextBtn.setAttribute('disabled', '');
        return;
    }
    const changed = projectIdAttr !== String(node.projectId ?? '') || stageKeyAttr !== String(node.stageKey ?? '');
    card.__node = node;
    card.setAttribute('data-command-node-project', String(node.projectId ?? ''));
    card.setAttribute('data-command-node-stage', String(node.stageKey ?? ''));
    if (changed) {
        const body = card.querySelector('.command-node-body');
        if (body) {
            body.setAttribute('data-rendered', 'node');
            body.innerHTML = renderNearestNodeCountdown(node, now);
        }
        const tag = card.querySelector('.command-node-tag');
        if (tag) {
            tag.textContent = node.stageName || '关键节点';
            tag.title = node.stageName || '';
        }
    }
    updateCommandCountdown(card, now);
    // 节点已到期：按实时时间判断（delta 是收集时的快照，不可靠），
    // 到期后立即从有效列表剔除，并切换到下一个未到期节点
    const deadline = commandDeadline(node.plannedAt);
    if (deadline && deadline.getTime() - now.getTime() <= 0) {
        const fresh = typeof commandDashboardKeyNodes === 'function' ? commandDashboardKeyNodes(now) : collectKeyNodes(typeof allProjects !== 'undefined' ? allProjects : [], now);
        card.__nodeList = fresh;
        showCommandNode(card, 0, now);
    }
}

function updateCommandCountdown(root = document, now = new Date()) {
    const scope = root && typeof root.querySelectorAll === 'function' ? root : document;
    scope.querySelectorAll('[data-command-deadline]').forEach(node => {
        const parts = commandCountdownParts(node.dataset.commandDeadline, now);
        if (!parts) return;
        node.classList.toggle('is-overdue', parts.overdue);
        node.classList.toggle('is-upcoming', !parts.overdue);
        const label = node.querySelector('.command-countdown-label');
        if (label) label.textContent = parts.overdue ? '已逾期' : '剩余时间';
        const values = {
            days: String(parts.days),
            hours: String(parts.hours).padStart(2, '0'),
            minutes: String(parts.minutes).padStart(2, '0'),
            seconds: String(parts.seconds).padStart(2, '0'),
        };
        Object.entries(values).forEach(([unit, value]) => {
            const target = node.querySelector(`[data-countdown-unit="${unit}"]`);
            if (!target || target.textContent === value) return;
            target.textContent = value;
            target.classList.remove('is-ticking');
            if (!(typeof effectiveMotionPreference==='function'?effectiveMotionPreference()!=='normal':globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches)) {
                void target.offsetWidth;
                target.classList.add('is-ticking');
            }
        });
        if (node.querySelector('[role="timer"]')) node.setAttribute('aria-label', commandCountdownLabel(parts));
        // 节点标签：逾期时红色
        const tag = node.closest('.command-node-card')?.querySelector?.('.command-node-tag');
        if (tag) tag.classList.toggle('is-overdue', parts.overdue);
        // 逾期：停止显示负数，改为 00:00:00 与“已逾期”
        const timeWrap = node.querySelector('.command-node-time');
        const status = node.querySelector('.command-node-status');
        if (parts.overdue) {
            if (timeWrap) timeWrap.classList.add('is-overdue');
            if (status && !status.textContent.includes('已逾期')) status.textContent = '已逾期';
        } else if (timeWrap) {
            timeWrap.classList.remove('is-overdue');
            const existingStatus = node.querySelector('.command-node-status');
            if (existingStatus) existingStatus.remove();
        }
    });
}

function setCommandFocusSlide() { return undefined; }

function startCommandFocusRotation() { return undefined; }

function cleanupCommandCenterMotion() {
    if (commandCountdownTimer) clearInterval(commandCountdownTimer);
    if (commandFocusRotationTimer) clearInterval(commandFocusRotationTimer);
    if (commandCarouselTimer) clearInterval(commandCarouselTimer);
    commandCountdownTimer = null;
    commandFocusRotationTimer = null;
    commandCarouselTimer = null;
    commandCarouselPaused = false;
}

function syncCommandMotionPreference() {
    const dashboard = document.getElementById('dashboardContent');
    if (!dashboard?.closest?.('.view')?.classList?.contains('active')) return;
    if (commandMotionPreference?.matches) {
        if (commandCarouselTimer) clearInterval(commandCarouselTimer);
        commandCarouselTimer = null;
    } else {
        resetCommandCarousel(dashboard);
    }
}

function initializeCommandCenterMotion(root = document) {
    cleanupCommandCenterMotion();
    const now = new Date();
    updateNearestNodeCountdown(root, now);
    const scope = root && typeof root.querySelectorAll === 'function' ? root : document;
    const card = scope.querySelector?.('[data-command-node-card]');
    if (card) {
        card.__nodeList = typeof commandDashboardKeyNodes === 'function' ? commandDashboardKeyNodes(now) : collectKeyNodes(typeof allProjects !== 'undefined' ? allProjects : [], now);
        const nextBtn = card.querySelector('[data-command-node-next]');
        if (nextBtn && !card.__nodeList.length) nextBtn.setAttribute('disabled', '');
        // 悬停暂停/恢复仅作用于 8 秒自动轮播；1 秒倒计时始终运行。
        // 移出时重置完整 8 秒计时，保证每次恢复后都有完整观察周期。
        if (card.dataset.commandMotionListeners !== '1') {
            card.dataset.commandMotionListeners = '1';
            card.addEventListener('mouseenter', () => { commandCarouselPaused = true; });
            card.addEventListener('mouseleave', () => {
                commandCarouselPaused = false;
                resetCommandCarousel(root);
            });
        }
    }
    if (root?.querySelector?.('[data-command-deadline]')) {
        commandCountdownTimer = setInterval(() => updateNearestNodeCountdown(root), 1000);
    }
    resetCommandCarousel(root);
}

function applyStableVisualSemantics(root = document) {
    const scope = root && typeof root.querySelectorAll === 'function' ? root : document;
    scope.querySelectorAll('.view-header-actions, .command-page-actions, .project-command-actions, .settings-actions')
        .forEach(node => node.classList.add('stable-primary-actions'));
    scope.querySelectorAll('.nav-item, .sidebar-project').forEach(node => {
        if (node.tagName === 'BUTTON') return;
        node.setAttribute('role', 'button');
        node.setAttribute('tabindex', '0');
        if (node.hasAttribute('onkeydown')) {
            node.dataset.stableKeyboard = '1';
            return;
        }
        if (node.dataset.stableKeyboard === '1') return;
        node.dataset.stableKeyboard = '1';
        node.addEventListener('keydown', event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            node.click();
        });
    });
    const hamburger = document.getElementById('hamburger');
    if (hamburger) {
        hamburger.setAttribute('aria-label', '打开项目导航');
        hamburger.setAttribute('aria-controls', 'sidebar');
    }
}

function openCommandAction(projectId, stageKey) {
    return Promise.resolve(selectProject(projectId)).then(selected => {
        if (!selected) return false;
        if (stageKey) openStageSlide(stageKey);
        return true;
    });
}

function dispatchCommandAction(control) {
    const action = control?.dataset?.commandAction;
    if (action === 'open-business-deadline') return showBusinessDeadlines(Number(control.dataset.projectId), control.dataset.stageKey || '', control.dataset.deadlineId);
    if (action === 'filter-tasks') return filterCommandTasks(control.dataset.commandFilter);
    if (action === 'open-metric-list') return openCommandMetricList(control.dataset.metric);
    if (action === 'open-metric-project') {
        closeModal();
        return selectProject(control.dataset.projectId);
    }
    if (action === 'open-project-stage') {
        return openCommandAction(control.dataset.projectId, control.dataset.stageKey);
    }
    if (action === 'open-stage') return openStageSlide(control.dataset.stageKey);
    if (action === 'select-project') return selectProject(control.dataset.projectId);
    if (action === 'switch-view') return switchView(control.dataset.view);
    if (action === 'batch-advance') return openBatchAdvanceDialog();
    if (action === 'import-projects') return showProjectImportDialog();
    if (action === 'export') return exportData();
    if (action === 'new-project') return showNewProjectModal();
    if (action === 'switch-project-tab') return switchProjectTab(control.dataset.tab);
    if (action === 'toggle-project-overview') return toggleProjectQuickOverview(control);
    return undefined;
}

function installCommandActionDelegation(root = document) {
    root.addEventListener?.('keydown', event => {
        if (event.key !== 'Escape') return;
        const openMenu = event.target?.closest?.('.project-more-menu[open]')
            || root.querySelector?.('.project-more-menu[open]');
        if (openMenu) {
            openMenu.removeAttribute('open');
            openMenu.querySelector('summary')?.focus?.({preventScroll: true});
        }
    });
    root.addEventListener('click', event => {
        if (!event.target?.closest?.('.project-more-menu')) {
            root.querySelectorAll?.('.project-more-menu[open]').forEach(menu => menu.removeAttribute('open'));
        }
        // 「下一个 →」按钮：切到下一节点并重置完整 8 秒轮播
        const nextBtn = event.target?.closest?.('[data-command-node-next]');
        if (nextBtn) {
            switchToNextNode(root);
            return;
        }
        const control = event.target?.closest?.('[data-command-action]');
        if (control) {
            const menu = control.closest?.('.enterprise-actions[open]');
            if (menu) { menu.open = false; menu.querySelector('summary')?.focus({preventScroll:true}); }
            dispatchCommandAction(control);
            return;
        }
        // 最近关键节点倒计时卡片：点击整卡 → 跳转所属项目详情
        const nodeCard = event.target?.closest?.('[data-command-node-card]');
        if (nodeCard && !event.target?.closest?.('button, a, [data-command-action]')) {
            const projectId = nodeCard.getAttribute('data-command-node-project') || nodeCard.__node?.projectId;
            if (projectId) {
                selectProject(Number(projectId)).then(selected => {
                    const stageKey = nodeCard.getAttribute('data-command-node-stage') || nodeCard.__node?.stageKey;
                    if (selected && stageKey && typeof openStageSlide === 'function') {
                        openStageSlide(stageKey);
                    }
                });
            }
            return;
        }
    });
}

function enhanceApplicationShell() {
    if (document.documentElement.dataset.commandCenterShell === '1') return;
    document.documentElement.dataset.commandCenterShell = '1';
    document.getElementById('app')?.classList.add('command-center-app');
    document.getElementById('sidebar')?.classList.add('command-project-rail');
    installCommandActionDelegation(document);
    globalThis.addEventListener?.('pagehide', cleanupCommandCenterMotion);
    commandMotionPreference = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)') || null;
    commandMotionPreference?.addEventListener?.('change', syncCommandMotionPreference);
    document.addEventListener?.('visibilitychange', () => {
        const dashboard = document.getElementById('dashboardContent');
        if (document.hidden) cleanupCommandCenterMotion();
        else if (dashboard?.closest?.('.view')?.classList?.contains('active')) initializeCommandCenterMotion(dashboard);
    });
    enhancePrimaryNavigation();
    initializeSidebarAccessibility();
    if (typeof installProjectTabKeyboard === 'function') installProjectTabKeyboard();
    ensureCommandPalette();
    applyStableVisualSemantics(document);
}
