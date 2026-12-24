// Read-only phone views share project, workflow and calendar descriptions with the workspace.
(() => {
    'use strict';

    const escape = value => escHtml(String(value ?? ''));
    const icon = glyph => `<span data-ui-icon="${glyph}" aria-hidden="true"></span>`;
    const arrow = '<span class="mws-arrow" aria-hidden="true"></span>';
    const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
    const stageStates = { done: '已完成', skipped: '已跳过', removed: '已移除', current: '当前阶段', pending: '待办' };

    function action(name, key, anchor) {
        const keyAttribute = key == null ? '' : ` data-key="${escape(key)}"`;
        const anchorName = anchor ?? (key == null ? name : `${name}-${key}`);
        return `type="button" data-m-action="${name}"${keyAttribute} data-anchor="${escape(anchorName)}"`;
    }

    function textButton(name, label, key, anchor) {
        return `<button class="mws-text-button" ${action(name, key, anchor)}>${escape(label)}</button>`;
    }

    function menuRow(name, key, title, glyph, note = '', controls = '') {
        const popup = controls ? ` aria-controls="${controls}"` : '';
        return `<button class="mws-menu-row" ${action(name, key)}${popup}${name === 'account' ? ' aria-expanded="false"' : ''}>
            <span class="mws-menu-icon">${icon(glyph)}</span>
            <span class="mws-menu-copy"><strong>${escape(title)}</strong>${note ? `<small>${escape(note)}</small>` : ''}</span>
            ${arrow}</button>`;
    }

    function sectionLine(title, count = '') {
        return `<div class="mws-section-line"><h2>${escape(title)}</h2>${count ? `<span>${escape(count)}</span>` : ''}</div>`;
    }

    function message(title, description = '', button = '', role = 'status') {
        return `<div class="mws-message"><div role="${role}"><strong>${escape(title)}</strong>
            ${description ? `<p>${escape(description)}</p>` : ''}</div>${button}</div>`;
    }

    function requestError(title, error) {
        return message(title, error.message || error, textButton('retry', '重试'), 'alert');
    }

    function shell() {
        const entries = [['projects', '项目', '📁'], ['agenda', '日程', '📅'], ['more', '更多', '☰']];
        return `<header class="mws-top">
            <span class="mws-brand" data-mobile-brand><img src="/static/app-logo.svg" alt="" width="27" height="27">项目管理系统</span>
            <button class="mws-back" ${action('back')} data-mobile-back hidden><span class="mws-back-arrow" aria-hidden="true"></span>返回</button>
        </header>
        <div class="mws-access" data-mobile-access hidden></div>
        <main id="mobileWorkspaceContent" class="mws-scroll" data-mobile-scroll tabindex="-1" aria-label="手机查询"></main>
        <nav class="mws-bottom" aria-label="手机主导航">${entries.map(([key, title, glyph]) =>
            `<button ${action('tab', key)}${key === 'projects' ? ' aria-current="page"' : ''}>${icon(glyph)}<span>${title}</span></button>`
        ).join('')}</nav>
        <span class="mws-sr" data-mobile-live aria-live="polite" aria-atomic="true"></span>`;
    }

    // Calendar keys are Beijing civil days. UTC arithmetic avoids shifting them in a travelling user's browser.
    function calendarDay(key, offset = 0) {
        const day = new Date(`${key}T12:00:00Z`);
        day.setUTCDate(day.getUTCDate() + offset);
        return day;
    }

    function dayCaption(day) {
        return `${day.getUTCMonth() + 1}月${day.getUTCDate()}日`;
    }

    function projects(list) {
        const today = calendarDay(MobileProjectData.today());
        const filters = [['active', '进行中'], ['all', '全部']].map(([key, label]) =>
            `<button ${action('filter', key)} aria-pressed="${list.filter === key}">${label}</button>`
        ).join('');
        return `<header class="mws-page-head">
            <div class="mws-title-line"><h1>项目查询</h1><span class="mws-stamp">${dayCaption(today)}　周${weekdays[today.getUTCDay()]}</span></div>
            <div class="mws-search" role="search">${icon('🔍')}
                <input type="text" data-mobile-search data-anchor="search" inputmode="search" enterkeyhint="search"
                    aria-label="搜索项目名称、编号或采购人" placeholder="项目名称、编号或采购人"
                    autocomplete="off" spellcheck="false" value="${escape(list.query)}">
                <button ${action('clear')} aria-label="清空搜索"${list.query ? '' : ' hidden'}>${icon('✕')}</button>
            </div></header>
            <div class="mws-filters" role="group" aria-label="项目范围">${filters}</div>
            <div data-mobile-results>${results(list)}</div>`;
    }

    function badge(label, tone) {
        return `<span class="mws-badge mws-badge-${tone}">${escape(label)}</span>`;
    }

    function projectTone(project) {
        if (project.status === '进行中') return 'active';
        return project.status === '已完成' ? 'done' : 'closed';
    }

    function projectRow(raw) {
        const project = MobileProjectData.describe(raw);
        const active = project.status === '进行中';
        const stage = active ? project.next : project.last;
        const when = active ? stage?.plan : stage?.actual;
        let timing = '';
        if (when) {
            timing = `<span class="mws-list-plan"><span>${active ? '下一节点' : '最近完成'}</span>
                <strong>${escape(when)}</strong> ${escape(stage.name)} ${active && stage.overdue ? badge('已逾期', 'late') : ''}</span>`;
        } else if (active) {
            timing = '<span class="mws-list-plan">下一节点　暂未安排</span>';
        }
        const stageLabel = active ? (project.currentStage || project.status) : project.status;
        return `<button class="mws-project" ${action('project', project.id)}>
            <span class="mws-project-copy">
                <span class="mws-row-meta"><span class="mws-number">${escape(project.number)}</span>${badge(stageLabel, projectTone(project))}</span>
                <strong class="mws-project-title">${escape(project.name || '未命名项目')}</strong>
                ${project.buyer ? `<span class="mws-buyer">${escape(project.buyer)}</span>` : ''}
                ${timing}
            </span>${arrow}</button>`;
    }

    function pagination(list) {
        if (list.page <= 1 && !list.hasMore) return '';
        const previous = list.page > 1 ? textButton('page', '上一页', list.page - 1) : '<span></span>';
        const next = list.hasMore ? textButton('page', '下一页', list.page + 1) : '<span></span>';
        const pages = Number.isInteger(list.total) && list.total > 0 && list.pageSize > 0
            ? ` / ${Math.ceil(list.total / list.pageSize)}` : '';
        return `<nav class="mws-pages" aria-label="项目列表分页">${previous}<span>第 ${escape(list.page)}${pages} 页</span>${next}</nav>`;
    }

    function results(list) {
        const title = list.query?.trim() ? '搜索结果' : '项目列表';
        if (list.loading) return sectionLine(title) + message('正在查找项目…');
        if (list.error) return sectionLine(title) + requestError('项目读取失败', list.error);
        const count = Number.isInteger(list.total) && list.total >= 0 ? `${list.total} 项` : '';
        let content = list.items.map(projectRow).join('');
        if (!content) {
            const all = list.filter === 'active' ? textButton('filter', '查看全部项目', 'all', 'empty-all') : '';
            const reset = list.query && !all ? textButton('clear', '清空搜索', null, 'empty-clear') : '';
            content = message(list.query ? '没有找到项目' : '暂无项目',
                list.query ? '可用项目名称、编号或采购人再查一次。' : '', all || reset);
        }
        return sectionLine(title, count) + content + pagination(list);
    }

    function dateStrip(date, days) {
        const today = MobileProjectData.today();
        const buttons = [-2, -1, 0, 1, 2].map(offset => {
            const day = calendarDay(date, offset);
            const key = day.toISOString().slice(0, 10);
            const weekday = weekdays[day.getUTCDay()];
            const hasEvents = Boolean(days[key]?.length);
            return `<button class="mws-day" ${action('day', key)} aria-pressed="${key === date}"
                aria-label="${key} 星期${weekday}${hasEvents ? '，有安排' : ''}" data-has-events="${hasEvents}">
                <small>${key === today ? '今天' : '周' + weekday}</small><strong>${day.getUTCDate()}</strong><i aria-hidden="true"></i></button>`;
        }).join('');
        return `<div class="mws-days" role="group" aria-label="切换日程日期">${buttons}</div>`;
    }

    function agendaEvent(event, index, dateLabel) {
        const canOpen = Number.isSafeInteger(Number(event.projectId)) && Number(event.projectId) > 0;
        const special = event.kind === 'deposit_refund' || event.kind === 'business_deadline';
        const location = event.venue || (event.isOpening ? '地点待定' : '');
        const content = `<span class="mws-event-time">${escape(event.time || dateLabel)}</span>
            <span class="mws-event-copy"><span class="mws-event-heading"><span>${escape(event.label)}</span>
                ${event.status ? badge(event.status, 'neutral') : ''}</span>
                <strong class="mws-project-title">${escape(event.projectName || '未命名项目')}</strong>
                ${event.projectNumber ? `<span class="mws-number">${escape(event.projectNumber)}</span>` : ''}
                ${location ? `<span class="mws-location">${icon('📍')}<span>${escape(location)}</span></span>` : ''}
            </span>`;
        const row = canOpen
            ? `<button class="mws-event" ${action('event', index)}>${content}</button>`
            : `<div class="mws-event">${content}</div>`;
        const notes = [];
        if (event.kind === 'deposit_refund') {
            if (event.supplierName) notes.push(event.supplierName);
            if (event.balance !== '' && event.balance != null) notes.push(`待退 ${event.balance} 元`);
            if (event.estimated) notes.push('按阶段计划预估');
            if (event.needsRecheck) notes.push('期限待复核');
        }
        const detailButton = canOpen && special
            ? textButton('event-detail', event.kind === 'deposit_refund' ? '查看保证金明细' : '查看期限明细', index) : '';
        return `<li>${row}${notes.length || detailButton ? `<div class="mws-event-extra">
            ${notes.length ? `<p>${escape(notes.join(' · '))}</p>` : ''}${detailButton}</div>` : ''}</li>`;
    }

    function agenda(date, days = {}, loading, error) {
        const day = calendarDay(date);
        const items = days[date] || [];
        const picker = `<label class="mws-date-picker" data-preserve-native-temporal>${icon('📅')}选日期
            <input type="date" data-mobile-date data-anchor="date-picker" aria-label="选择日程日期" value="${escape(date)}"></label>`;
        let content;
        if (loading) content = message('正在读取日程…');
        else if (error) content = requestError('日程读取失败', error);
        else if (items.length) content = `<ol class="mws-agenda">${items.map((event, index) => agendaEvent(event, index, dayCaption(day))).join('')}</ol>`;
        else content = message('这一天没有安排', '可选择其他日期查看项目节点。');
        return `<header class="mws-page-head"><div class="mws-title-line"><h1>${dayCaption(day)}</h1>${picker}</div></header>
            ${dateStrip(date, days)}${sectionLine(`${day.getUTCFullYear()}年 · 星期${weekdays[day.getUTCDay()]}`,
                loading || error ? '' : `${items.length} 项安排`)}${content}`;
    }

    function field(label, html) {
        return `<div><dt>${label}</dt><dd>${html}</dd></div>`;
    }

    function openingDetails(opening, projectStatus) {
        if (!opening) return '';
        const skipped = opening.skipped || opening.state === 'skipped';
        const removed = opening.state === 'removed';
        const originalPlan = skipped || (!opening.historical && (removed || projectStatus !== '进行中'));
        let title = opening.historical ? '历史开标' : '开标安排';
        if (skipped) title = '已跳过的开标安排';
        else if (removed) title = opening.historical ? '历史开标（已完成，节点已移除）' : '已移除的开标安排';
        else if (originalPlan) title = '原开标安排';
        return `<section class="mws-opening"><h3>${title}${opening.name && opening.name !== '开标' ? ' · ' + escape(opening.name) : ''}</h3>
            <dl class="mws-fields">
                ${opening.plan ? field(originalPlan ? '原计划时间' : '计划时间', `<strong class="mws-when">${escape(opening.plan)}</strong>`) : ''}
                ${opening.actual ? field('实际时间', `<strong class="mws-when">${escape(opening.actual)}</strong>`) : ''}
                ${!opening.plan && !opening.actual ? field('开标时间', '时间待定') : ''}
            </dl>
            <div class="mws-address-head"><span>${originalPlan ? '原登记地点' : '开标地点'}</span>
                ${opening.venue && !originalPlan ? textButton('copy', '复制地址', opening.venue, 'copy-venue') : ''}</div>
            <p class="mws-location">${icon('📍')}<span data-mobile-venue>${escape(opening.venue || (originalPlan ? '未登记' : '地点待定'))}</span></p>
        </section>`;
    }

    function overview(project) {
        const active = project.status === '进行中';
        let timing = '';
        if (active) {
            const next = project.next;
            let value = '暂未安排';
            if (next) {
                // The opening section below labels plan and actual separately when it is also the next step.
                const separateTime = next.plan && next.key !== project.opening?.key;
                value = escape(next.name) + (separateTime ? ` <strong class="mws-when">${escape(next.plan)}</strong>` : '')
                    + (next.overdue ? ' ' + badge('已逾期', 'late') : '');
            }
            timing = field('下一节点', value);
        } else if (project.last?.actual) {
            timing = field('最近完成', `${escape(project.last.name)} <strong class="mws-when">${escape(project.last.actual)}</strong>`);
        }
        return `<section class="mws-panel mws-node-panel"><h2>节点信息</h2>
            <dl class="mws-fields">${field('当前阶段', escape(project.currentStage || project.status))}${timing}</dl>
            ${openingDetails(project.opening,project.status)}</section>
            <section class="mws-panel"><h2>采购信息</h2><dl class="mws-fields">
            ${field('采购人', escape(project.buyer || '未填写'))}${field('采购方式', escape(project.method || '未填写'))}
            </dl></section>`;
    }

    function packageProgress(raw) {
        const items=(raw.lot_supplier_state?.items||[]).filter(item=>item.lot_id!=null);
        if (!items.length) return '';
        const labels={liubiao:'已流标',feibiao:'已废标',warning:'家数不足待核对',pending_count:'待确认报名'};
        const rows=items.map(item=>{
            const title=[item.lot_number,item.lot_name].filter(Boolean).join(' ');
            const won=(raw.bid_results||[]).some(r=>Number(r.lot_id)===item.lot_id);
            const status=labels[item.status] || (won?'已中标 / 成交':raw.is_terminated?'项目已关闭':'进行中');
            const details=[status,item.phase_label,item.response_count==null?'':'实际 '+item.response_count+' 家',
                item.terminated_reason].filter(Boolean).join(' · ');
            return `<div class="lot-history-row"><strong>${escape(title)}</strong><p>${escape(details)}</p></div>`;
        });
        return `<section class="mws-panel" data-mobile-lots><h2>采购包进度</h2>${rows.join('')}</section>`;
    }

    function progress(project) {
        if (!project.steps.length) return message('暂无流程节点');
        const steps = project.steps.map(step => {
            const state = Object.hasOwn(stageStates, step.state) ? step.state : 'pending';
            let stateLabel = stageStates[state];
            if (state === 'removed' && (step.completed || step.skipped)) {
                stateLabel = (step.skipped ? '已跳过' : '已完成') + ' · ' + stateLabel;
            }
            const location = step.venue || (step.isOpening ? '地点待定' : '');
            return `<li data-step-state="${state}"><span class="mws-dot" aria-hidden="true"></span><div>
                <strong>${escape(step.name)}</strong>
                <p>${stateLabel}${step.overdue ? ' · 已逾期' : ''}</p>
                ${step.plan ? `<p>计划时间　${escape(step.plan)}</p>` : ''}
                ${step.actual ? `<p>实际时间　${escape(step.actual)}</p>` : ''}
                ${location ? `<p class="mws-location">${icon('📍')}<span>${escape(location)}</span></p>` : ''}
                </div></li>`;
        }).join('');
        return `<section class="mws-panel"><h2>流程进度</h2><ol class="mws-timeline">${steps}</ol></section>`;
    }

    function files(records) {
        if (!records.length) return message('暂无附件');
        return records.map(file => menuRow('file', file.id, file.filename, '📎',
            String(file.extension || '').toUpperCase())).join('');
    }

    function detail(raw, section = 'summary', stageKey) {
        const project = MobileProjectData.describe(raw, stageKey);
        const sections = [['summary', '概览'], ['progress', '进度'], ['files', '附件']];
        const current = sections.some(([key]) => key === section) ? section : 'summary';
        const tabs = sections.map(([key, title]) =>
            `<button ${action('section', key)} aria-pressed="${key === current}">${title}${key === 'files' ? ` <small>${project.files.length}</small>` : ''}</button>`
        ).join('');
        const body = current === 'progress' ? packageProgress(raw) + progress(project) : current === 'files' ? files(project.files) : overview(project);
        return `<header class="mws-page-head mws-detail-head">
            <div class="mws-row-meta"><span class="mws-number">${escape(project.number)}</span>${badge(project.status, projectTone(project))}</div>
            <h1>${escape(project.name || '未命名项目')}</h1></header>
            <div class="mws-detail-nav" role="group" aria-label="项目详情栏目">${tabs}</div>
            ${body}<div class="mws-detail-link">${menuRow('legacy', 'project', '打开完整工作区', '💻')}</div>`;
    }

    function more() {
        return `<header class="mws-page-head"><h1>更多</h1></header>
            ${sectionLine('完整工作区')}
            ${menuRow('legacy', 'dashboard', '总览看板', '📊')}
            ${menuRow('legacy', 'procure', '采购方式看板', '🧭')}
            ${sectionLine('设置与账户')}
            ${menuRow('legacy', 'appearance', '显示设置', '🎨')}
            ${menuRow('legacy', 'settings', '系统设置', '⚙')}
            ${menuRow('notifications', null, '通知', '🔔', '', 'notificationDrawer')}
            ${menuRow('account', null, '账户', '👤', '', 'userMenu')}`;
    }

    globalThis.MobileProjectViews = { shell, projects, results, agenda, detail, more };
})();
