// ── 手机端项目查询与逐级返回
globalThis.MobileWorkspace = (() => {
    'use strict';
    const tabs = ['projects', 'agenda', 'more'];
    const rowsSelector = '[data-m-action="project"],[data-m-action="event"],[data-m-action="file"]';
    const data = () => globalThis.MobileProjectData;
    const views = () => globalThis.MobileProjectViews;
    const routes = new Map();
    const roots = new Map();
    const session = Math.random().toString(36).slice(2);
    const list = {query:'', filter:'active', page:1, items:[], total:null, pageSize:100, hasMore:false, loading:false, error:''};
    let media, host, pane, returnButton, current;
    let routeNumber = 0, generation = 0, listRequest = 0, monthRequest = 0;
    let lastListKey = '', days = {}, loadedMonth = '', date = '', detail = null;
    let sidebarDeferred = false, sidebarLoading = null;
    let searchTimer, composing = false, pendingTab = '', closingPreview = false, leavingPreview = false, queuedBack = false;

    function route(kind, parent, props = {}) {
        const entry = {id:++routeNumber, kind, parent, depth:parent ? parent.depth + 1 : 0,
            tab:parent ? parent.tab : kind, top:0, anchor:'', rowIndex:-1, ...props};
        routes.set(entry.id, entry);
        return entry;
    }
    function rootFor(tab) {
        if (!roots.has(tab)) roots.set(tab, route(tab,null));
        return roots.get(tab);
    }
    function remember(entry, node) {
        if (!entry || host.hidden) return;
        entry.top = pane.scrollTop;
        const anchor = node?.closest?.('[data-anchor]');
        if (!anchor || !pane.contains(anchor)) return;
        entry.anchor = anchor.dataset.anchor;
        const rows = Array.from(pane.querySelectorAll(rowsSelector));
        entry.rowIndex = rows.indexOf(anchor);
        entry.offset = anchor.getBoundingClientRect().top - pane.getBoundingClientRect().top;
    }
    function restore(entry, focus) {
        pane.scrollTop = entry.top;
        if (!entry.anchor) return;
        let target = Array.from(pane.querySelectorAll('[data-anchor]')).find(node => node.dataset.anchor === entry.anchor);
        if (!target && entry.rowIndex >= 0) {
            const rows = pane.querySelectorAll(rowsSelector);
            target = rows[Math.min(entry.rowIndex, rows.length - 1)];
        }
        if (target && entry.rowIndex >= 0 && Number.isFinite(entry.offset)) {
            pane.scrollTop += target.getBoundingClientRect().top - pane.getBoundingClientRect().top - entry.offset;
        }
        if (focus) (target || pane.querySelector('[data-m-action="section"][aria-pressed="true"]') || pane).focus({preventScroll:true});
    }
    function writeHistory(entry, replace) {
        const state = {...history.state, mobileQuery:{session, id:entry.id}};
        history[replace ? 'replaceState' : 'pushState'](state, '');
    }
    function chrome(browsing) {
        host.hidden = !browsing;
        sizeForKeyboard();
        syncAccessBanner();
        document.body.classList.toggle('mobile-browsing', browsing);
        const full = !!media.matches && !browsing;
        document.body.classList.toggle('mobile-full-workspace', full);
        if (returnButton) returnButton.hidden = !full;
        document.querySelector('.skip-link')?.setAttribute('href', browsing ? '#mobileWorkspaceContent' : '#main');
    }
    function syncAccessBanner() {
        const slot = host?.querySelector('[data-mobile-access]');
        if (!slot) return;
        const banner = document.getElementById('appAccessBanner');
        slot.hidden = !banner || host.hidden;
        if (!banner) return;
        if (!host.hidden && !slot.contains(banner)) slot.append(banner);
        else if (host.hidden && slot.contains(banner)) document.getElementById('main').prepend(banner);
    }
    function sizeForKeyboard() {
        const viewport = window.visualViewport;
        if (!host.hidden && viewport && viewport.scale === 1 && viewport.height > 0) {
            host.style.setProperty('--mobile-workspace-height', viewport.height + 'px');
        } else {
            host.style.removeProperty('--mobile-workspace-height');
        }
    }
    function ensureSidebar() {
        if (!sidebarDeferred || typeof loadAllProjects !== 'function') return Promise.resolve();
        if (!sidebarLoading) {
            sidebarLoading = loadAllProjects().then(() => { sidebarDeferred = false; }).catch(() => {
                if (host.hidden && typeof toast === 'function') toast('工作区侧栏暂时未能加载，请重新进入工作区。','warning');
            }).finally(() => { sidebarLoading = null; });
        }
        return sidebarLoading;
    }
    function navigation(entry) {
        const back = host.querySelector('[data-mobile-back]');
        back.hidden = !entry.parent;
        const brand = host.querySelector('[data-mobile-brand]');
        if (brand) brand.hidden = !!entry.parent;
        for (const button of host.querySelectorAll('[data-m-action="tab"]')) {
            if (button.dataset.key === entry.tab) button.setAttribute('aria-current','page');
            else button.removeAttribute('aria-current');
        }
    }
    function announce(text) { host.querySelector('[data-mobile-live]').textContent = text; }
    function setPage(html) { pane.innerHTML = html; }
    function message(text, retry = false) {
        const box = document.createElement('div');
        box.className = 'mobile-load-message';
        box.setAttribute('role', retry ? 'alert' : 'status');
        const label = document.createElement('p');
        label.textContent = text; box.append(label);
        if (retry) {
            const button = document.createElement('button');
            button.type = 'button'; button.className = 'btn btn-secondary';
            button.dataset.mAction = 'retry'; button.textContent = '重试'; box.append(button);
        }
        pane.replaceChildren(box);
    }
    function listKey() { return JSON.stringify([list.query.trim(),list.filter,list.page]); }
    function paintResults() {
        const results = pane.querySelector('[data-mobile-results]');
        if (results) results.innerHTML = views().results(list);
        const clear = pane.querySelector('[data-m-action="clear"]');
        if (clear) clear.hidden = !list.query;
    }
    async function loadList(entry, focus = false, force = false) {
        const key = listKey();
        if (!force && key === lastListKey && !list.error) {
            paintResults(); restore(entry,focus); return;
        }
        const request = ++listRequest;
        lastListKey = '';
        Object.assign(list,{items:[],total:null,hasMore:false,loading:true,error:''});
        paintResults();
        try {
            const page = await data().list({query:list.query,filter:list.filter,page:list.page});
            if (request !== listRequest || current !== entry || key !== listKey() || host.hidden) return;
            if (Number.isInteger(page.total) && page.page > 1 && !page.items.length) {
                const last = Math.max(1,Math.ceil(page.total / (page.pageSize || list.pageSize)));
                if (last < list.page) { list.page = last; return loadList(entry,focus,true); }
            }
            Object.assign(list,page,{loading:false}); lastListKey = listKey();
            paintResults(); restore(entry,focus);
            if (list.total !== null) announce('找到 ' + list.total + ' 个项目');
        } catch (error) {
            if (request !== listRequest || current !== entry || host.hidden) return;
            Object.assign(list,{loading:false,error:error.message || '项目列表加载失败'});
            paintResults(); announce(list.error);
        }
    }
    function search(input, immediate) {
        if (current?.kind !== 'projects') return;
        clearTimeout(searchTimer);
        ++listRequest;
        if (list.query !== input.value) list.page = 1;
        list.query = input.value;
        current.top = 0; current.anchor = ''; current.rowIndex = -1; pane.scrollTop = 0;
        const entry = current;
        Object.assign(list,{items:[],total:null,hasMore:false,loading:true,error:''}); lastListKey = '';
        paintResults();
        const run = () => { if (current === entry && !host.hidden) void loadList(entry); };
        if (immediate) run(); else searchTimer = setTimeout(run,180);
    }
    async function loadAgenda(entry, focus, force = false) {
        const selected = date, month = selected.slice(0,7);
        const request = ++monthRequest;
        const cached = loadedMonth === month;
        setPage(views().agenda(selected,cached ? days : {},!cached,''));
        restore(entry,focus);
        if (cached && !force) return;
        try {
            const result = await data().month(selected);
            if (request !== monthRequest || current !== entry || date !== selected || host.hidden) return;
            days = result; loadedMonth = month;
            const picker = pane.querySelector('[data-mobile-date]');
            const hadDateFocus = picker && document.activeElement === picker;
            setPage(views().agenda(selected,days,false,'')); restore(entry,focus);
            if (hadDateFocus) pane.querySelector('[data-mobile-date]')?.focus({preventScroll:true});
        } catch (error) {
            if (request !== monthRequest || current !== entry || host.hidden) return;
            setPage(views().agenda(selected,cached ? days : {},false,error.message || '日程加载失败'));
        }
    }
    async function loadDetail(entry, focus, force = false) {
        const stamp = generation;
        if (!detail || Number(detail.id) !== entry.pid || force) {
            detail = null; message('正在读取项目详情…');
            try {
                const result = await data().detail(entry.pid);
                if (stamp !== generation || host.hidden) return false;
                if (!result || Number(result.id) !== entry.pid) throw Error('项目资料已变动，请重试。');
                detail = result;
            } catch (error) {
                if (stamp === generation && !host.hidden) message(error.message || '项目详情加载失败',true);
                return false;
            }
        }
        setPage(views().detail(detail,entry.section,entry.stageKey));
        restore(entry,focus); return true;
    }
    async function openFile(entry, aid, button, replay = false) {
        if (!detail || Number(detail.id) !== entry.pid || !Number.isSafeInteger(aid) || aid < 1) return;
        const file = data().describe(detail,entry.stageKey).files.find(att => Number(att.id) === aid);
        if (!file) { announce('该附件已变动，请重新打开项目。'); return; }
        remember(entry,button);
        const stamp = generation;
        const opening = viewAttachment(aid,file);
        // The existing viewer opens its overlay synchronously, then loads the document.
        if (!document.getElementById('docPreviewOverlay')?.classList.contains('open')) await opening;
        if (stamp !== generation || !document.getElementById('docPreviewOverlay')?.classList.contains('open')) return;
        if (!replay) {
            current = route('file',entry,{aid}); writeHistory(current,false);
        }
        await opening;
    }
    function closeForNavigation() {
        if (!document.getElementById('docPreviewOverlay')?.classList.contains('open')) return;
        closingPreview = true;
        try { closeDocPreview(); } finally { closingPreview = false; }
    }
    function previewClosed() {
        if (!closingPreview && !leavingPreview && current?.kind === 'file') {
            leavingPreview = true;
            history.back();
        }
    }
    function draftOpen() {
        return document.getElementById('view-settings')?.classList.contains('active')
            && typeof hasUnsavedSettingsChanges === 'function' && hasUnsavedSettingsChanges();
    }
    function guardLegacy() {
        if (current?.kind !== 'legacy') return false;
        const dialog = typeof topManagedDialog === 'function' ? topManagedDialog() : null;
        if (dialog?.close) { dialog.close(); return true; }
        if (draftOpen()) {
            if (typeof toast === 'function') toast('请先保存当前设置，再返回手机查询。','warning');
            return true;
        }
        if (typeof captureProjectInfoDraft === 'function') captureProjectInfoDraft();
        return false;
    }
    function openLegacy(entry) {
        if (entry.view === 'project') {
            return selectProject(entry.pid,{preserveViewOnFailure:true});
        }
        if (entry.view === 'notification') {
            if (typeof notificationCenterState !== 'undefined' && notificationCenterState.items.some(item => item.id === entry.nid)) {
                return openNotificationTarget(entry.nid);
            }
            return selectProject(entry.pid,{preserveViewOnFailure:true});
        }
        if (entry.view === 'event-detail') {
            const item = entry.event;
            if (item.kind === 'business_deadline') return showBusinessDeadlines(item.projectId,item.stageKey,item.itemId);
            if (item.kind === 'deposit_refund') return openCalendarGuarantee(item.projectId,item.registrationId,item.guaranteeAction);
            return openCalendarStage(item.projectId,item.stageKey);
        }
        if (entry.view === 'appearance') {
            if (typeof setSettingsCategory === 'function' && !draftOpen()) setSettingsCategory('general');
            switchView('settings');
        } else {
            switchView(entry.view);
        }
    }
    function render(entry, {focus = false, force = false, alreadyOpen = false} = {}) {
        current = entry; generation++; ++listRequest; ++monthRequest;
        clearTimeout(searchTimer); composing = false;
        const stamp = generation;
        if (entry.kind === 'legacy') {
            chrome(false); lastListKey = ''; loadedMonth = ''; detail = null;
            void ensureSidebar().then(() => {
                if (generation === stamp && !alreadyOpen) return openLegacy(entry);
            }).catch(error => {
                if (current === entry && typeof toast === 'function') toast(error.message || '工作区加载失败，请重试','error');
            });
            return;
        }
        chrome(true); navigation(entry);
        if (entry.kind === 'projects') {
            setPage(views().projects({...list,items:[],loading:true}));
            const searchBox = pane.querySelector('[data-mobile-search]');
            if (searchBox) searchBox.value = list.query;
            void loadList(entry,focus,force);
        } else if (entry.kind === 'agenda') {
            void loadAgenda(entry,focus,force);
        } else if (entry.kind === 'more') {
            setPage(views().more()); restore(entry,focus);
        } else if (entry.kind === 'detail') {
            void loadDetail(entry,focus,force);
        } else if (entry.kind === 'file') {
            void loadDetail(entry.parent,true,force).then(async ok => {
                if (!ok || generation !== stamp) return;
                if (!document.getElementById('docPreviewOverlay')?.classList.contains('open')) {
                    await openFile(entry.parent,entry.aid,document.activeElement,true);
                    if (current === entry && !document.getElementById('docPreviewOverlay')?.classList.contains('open')) back();
                }
            });
        }
    }
    function push(kind, props, button, alreadyOpen = false) {
        remember(current,button);
        const next = route(kind,current,props);
        writeHistory(next,false);
        render(next,{alreadyOpen,force:kind === 'detail'});
        if (kind === 'detail') host.querySelector('[data-mobile-back]')?.focus({preventScroll:true});
    }
    function back() {
        if (!current?.parent || guardLegacy()) return;
        if (leavingPreview) { queuedBack = true; return; }
        history.back();
    }
    function switchTab(tab) {
        if (!tabs.includes(tab)) return;
        if (current.parent) {
            if (guardLegacy()) return;
            pendingTab = tab;
            history.go(-current.depth);
            return;
        }
        remember(current, document.activeElement);
        const target = rootFor(tab);
        writeHistory(target,true); render(target,{force:true});
    }
    function pop(event) {
        const marker = event.state?.mobileQuery;
        const target = marker?.session === session ? routes.get(marker.id) : null;
        if (!target || target === current) return;
        if (media.matches && guardLegacy()) {
            pendingTab = '';
            const distance = current.depth - target.depth;
            if (distance) history.go(distance);
            else writeHistory(current,true);
            return;
        }
        const previous = current;
        leavingPreview = false;
        if (previous?.kind !== 'file') remember(previous,document.activeElement);
        if (previous?.kind === 'file') closeForNavigation();
        if (pendingTab && !target.parent) {
            const root = rootFor(pendingTab);
            pendingTab = ''; writeHistory(root,true); render(root,{focus:true,force:true}); return;
        }
        if (media.matches) {
            // Invalidate outstanding project work from the full workspace before re-entering browse mode.
            if (previous?.kind === 'legacy' && typeof projectNavigationVersion !== 'undefined') projectNavigationVersion++;
            render(target,{focus:true,force:true});
            if (queuedBack) { queuedBack = false; back(); }
        } else {
            current = target; desktop();
        }
    }
    function desktop() {
        const old = current;
        remember(old,document.activeElement);
        generation++; ++listRequest; ++monthRequest; clearTimeout(searchTimer);
        chrome(false);
        void ensureSidebar();
        if (!old || old.kind === 'legacy') return;
        const project = old.kind === 'file' ? old.parent : old;
        if (project.kind === 'detail') {
            const desktopTab = {summary:'board',progress:'timeline',files:'attachments'}[project.section] || 'board';
            if (detail && Number(detail.id) === project.pid && typeof renderProjectDetail === 'function') {
                renderProjectDetail(detail);
                switchProjectTab(desktopTab);
            } else if (typeof selectProject === 'function') {
                const stamp = generation;
                Promise.resolve(selectProject(project.pid)).then(ok => {
                    if (ok && generation === stamp && !media.matches) switchProjectTab(desktopTab);
                }).catch(() => {});
            }
        } else if (old.kind === 'agenda' && typeof calendarYear !== 'undefined') {
            calendarYear = Number(date.slice(0,4)); calendarMonth = Number(date.slice(5,7)); calendarSelectedDate = date;
            switchView('calendar');
        } else if (typeof loadPreferredHome === 'function') {
            void loadPreferredHome();
        }
    }
    function enterNarrow(resizing) {
        let entry = current || rootFor('projects');
        if (resizing) {
            const view = document.querySelector('#main .view.active')?.id?.replace(/^view-/,'');
            const projectDraft = view === 'project' && typeof projectInfoDrafts !== 'undefined'
                && typeof currentProject !== 'undefined' && projectInfoDrafts.has(Number(currentProject?.id))
                && typeof activeProjectTabName === 'function' && activeProjectTabName() === 'info';
            const editing = projectDraft || draftOpen() || document.activeElement?.closest?.('#main form, #main .view.active input, #main .view.active textarea, #main [contenteditable="true"]') ||
                (typeof topManagedDialog === 'function' && topManagedDialog() && entry.kind !== 'file');
            if (editing || entry.kind === 'legacy') {
                if (entry.kind !== 'legacy') {
                    writeHistory(entry,true);
                    const native = route('legacy',entry,{view:view || 'dashboard',pid:typeof currentProject !== 'undefined' ? currentProject?.id : null});
                    writeHistory(native,false); entry = native;
                }
                render(entry,{alreadyOpen:true}); return;
            }
            if (view === 'calendar') {
                entry = rootFor('agenda');
                if (typeof calendarSelectedDate !== 'undefined' && calendarSelectedDate && calendarSelectedDate !== date) {
                    date = calendarSelectedDate; entry.top = 0; entry.anchor = ''; entry.rowIndex = -1;
                }
                if (current?.depth) { pendingTab = 'agenda'; history.go(-current.depth); return; }
            } else if (view === 'project' && typeof currentProject !== 'undefined' && currentProject?.id) {
                const oldDetail = entry.kind === 'file' ? entry.parent : entry;
                const desktopTab = typeof activeProjectTabName === 'function' ? activeProjectTabName() : '';
                const section = {board:'summary',timeline:'progress',attachments:'files'}[desktopTab];
                if (oldDetail.kind !== 'detail' || oldDetail.pid !== Number(currentProject.id)) {
                    const parent = oldDetail.kind === 'detail' ? oldDetail.parent : rootFor('projects');
                    if (!oldDetail.parent) writeHistory(parent,true);
                    entry = route('detail',parent,{pid:Number(currentProject.id),section:section || 'summary',stageKey:''});
                    writeHistory(entry,!!oldDetail.parent);
                } else if (entry.kind === 'detail' && section) entry.section = section;
            }
        }
        writeHistory(entry,true); render(entry,{force:resizing && entry.kind !== 'file'});
    }
    function dateChange(value, focus) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value + 'T00:00:00Z'))) return false;
        date = value;
        current.top = 0; current.rowIndex = -1; current.anchor = focus ? 'day-' + value : '';
        void loadAgenda(current,focus); return true;
    }
    async function copyAddress(button) {
        const venue = detail && data().describe(detail,current.stageKey).opening?.venue;
        if (!venue) return;
        try {
            if (!navigator.clipboard?.writeText) throw Error('manual');
            await navigator.clipboard.writeText(venue);
            if (button.isConnected) { button.textContent = '地址已复制'; announce('地址已复制'); }
        } catch {
            if (!button.isConnected) return;
            const address = pane.querySelector('[data-mobile-venue]');
            if (address && window.getSelection) {
                const range = document.createRange(); range.selectNodeContents(address);
                const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
            }
            button.textContent = '长按地址复制'; announce('可长按完整地址并复制');
        }
    }
    function click(event) {
        const button = event.target.closest?.('button[data-m-action]');
        if (!button || !host.contains(button) || button.disabled) return;
        const key = button.dataset.key;
        switch (button.dataset.mAction) {
            case 'back': back(); break;
            case 'tab': switchTab(key); break;
            case 'page':
            case 'filter': {
                if (button.dataset.mAction === 'filter') { list.filter = key === 'all' ? 'all' : 'active'; list.page = 1; }
                else { const page = Number(key); if (!Number.isSafeInteger(page) || page < 1) return; list.page = page; }
                current.top = 0; current.anchor = ''; current.rowIndex = -1;
                render(current);
                if (button.dataset.mAction === 'filter') pane.querySelector('[data-m-action="filter"][data-key="' + list.filter + '"]')?.focus({preventScroll:true});
                break;
            }
            case 'clear': {
                const input = pane.querySelector('[data-mobile-search]');
                if (input) { input.value = ''; search(input,true); input.focus({preventScroll:true}); } break;
            }
            case 'project': {
                const pid = Number(key);
                if (Number.isSafeInteger(pid) && pid > 0) push('detail',{pid,section:'summary',stageKey:''},button);
                break;
            }
            case 'day': dateChange(key,true); break;
            case 'event':
            case 'event-detail': {
                const item = days[date]?.[Number(key)];
                if (!item || !(item.projectId > 0)) return;
                if (button.dataset.mAction === 'event-detail') push('legacy',{view:'event-detail',event:item},button);
                else push('detail',{pid:Number(item.projectId),section:'summary',stageKey:item.stageKey || ''},button);
                break;
            }
            case 'section':
                if (current.kind !== 'detail' || !['summary','progress','files'].includes(key)) return;
                current.section = key; current.top = 0; current.anchor = 'section-' + key; current.rowIndex = -1;
                void loadDetail(current,true); break;
            case 'file': void openFile(current,Number(key),button).catch(error => announce(error.message || '附件打开失败')); break;
            case 'copy': void copyAddress(button); break;
            case 'retry': render(current,{force:true}); break;
            case 'legacy':
                if (['dashboard','procure','settings','appearance','project'].includes(key)) push('legacy',{view:key,pid:current.pid},button);
                break;
            case 'notifications': if (typeof openNotificationDrawer === 'function') openNotificationDrawer(button); break;
            case 'account': if (typeof toggleUserMenu === 'function') toggleUserMenu(event); break;
        }
    }
    function prefersMobile() {
        return !!(data() && views() && document.getElementById('mobileWorkspace') && window.matchMedia?.('(max-width: 768px)').matches);
    }
    function start({deferSidebar = false} = {}) {
        if (media) return media.matches;
        host = document.getElementById('mobileWorkspace');
        if (!host || !window.matchMedia || !data() || !views()) return false;
        media = window.matchMedia('(max-width: 768px)');
        sidebarDeferred = deferSidebar && media.matches;
        host.innerHTML = views().shell(); pane = host.querySelector('[data-mobile-scroll]');
        returnButton = document.getElementById('mobileWorkspaceReturn');
        returnButton?.addEventListener('click',back);
        date = data().today();
        host.addEventListener('click',click);
        host.addEventListener('compositionstart', e => { if (e.target.matches('[data-mobile-search]')) composing = true; });
        host.addEventListener('compositionend', e => {
            if (e.target.matches('[data-mobile-search]')) { composing = false; search(e.target,false); }
        });
        host.addEventListener('input', e => {
            if (!composing && !e.isComposing && e.target.matches('[data-mobile-search]')) search(e.target,false);
        });
        host.addEventListener('keydown', e => {
            if (!composing && !e.isComposing && e.key === 'Enter' && e.target.matches('[data-mobile-search]')) {
                e.preventDefault(); search(e.target,true); e.target.blur();
            }
        });
        host.addEventListener('change', e => {
            if (e.target.matches('[data-mobile-date]') && !dateChange(e.target.value,false)) e.target.value = date;
        });
        media.addEventListener('change',() => media.matches ? enterNarrow(true) : desktop());
        window.visualViewport?.addEventListener('resize',sizeForKeyboard);
        window.addEventListener('popstate',pop);
        if (media.matches) enterNarrow(false);
        return media.matches;
    }
    function revealNotification(pid,nid) {
        if (media?.matches && current && !host.hidden) push('legacy',{view:'notification',pid,nid},document.activeElement,true);
    }
    function endSession() {
        if (!media) return;
        generation++; listRequest++; monthRequest++; clearTimeout(searchTimer);
        routes.clear(); roots.clear(); current = null; detail = null; days = {};
        Object.assign(list,{query:'',filter:'active',page:1,items:[],total:null,hasMore:false,error:''});
        host.replaceChildren();
        window.addEventListener('pageshow',event => { if (event.persisted) window.location.reload(); },{once:true});
    }
    return {start,prefersMobile,previewClosed,revealNotification,endSession,syncAccessBanner};
})();
