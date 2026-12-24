// ── 时间格式化辅助 ──
function parseAttachmentTimestamp(value) {
    if (value === null || value === undefined || value === '') return null;
    const raw = String(value).trim();
    const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : `${raw}Z`;
    const parsed = new Date(normalized);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatDateTimeShort(value) {
    if (value === null || value === undefined || value === '') return '';
    const parsed = parseAttachmentTimestamp(value);
    if (!parsed) return String(value);
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Shanghai',
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
    }).formatToParts(parsed).map(part => [part.type, part.value]));
    return `${Number(parts.month)}/${Number(parts.day)} ${parts.hour}:${parts.minute}`;
}


// 信息页草稿只保存在当前会话，按项目隔离，不自动写入服务器。
const projectInfoDrafts = new Map();
const projectInfoFieldIds = ['infoName', 'infoNumber', 'infoPurchaser', 'infoPrepareOwner',
    'infoReviewOwner', 'infoMethod', 'infoBudget', 'infoYear', 'infoNoDeposit', 'infoNotes', 'infoSecondTender'];
let renderedProjectInfoId = null;
let projectInfoBaseline = null;
let projectInfoDraftVersion = 0;
let projectInfoSaveRequest = null;

function readProjectInfoValues() {
    const values = {};
    for (const id of projectInfoFieldIds) {
        const input = document.getElementById(id);
        if (input) values[id] = input.type === 'checkbox' ? input.checked : input.value;
    }
    return values;
}

function captureProjectInfoDraft() {
    if (renderedProjectInfoId === null || !projectInfoBaseline || !document.getElementById('infoName')) return;
    const values = readProjectInfoValues();
    if (JSON.stringify(values) === JSON.stringify(projectInfoBaseline)) projectInfoDrafts.delete(renderedProjectInfoId);
    else {
        const version = projectInfoDrafts.get(renderedProjectInfoId)?._recordVersion ?? document.getElementById('infoContent')?.recordVersion;
        Object.defineProperty(values, '_recordVersion', {value: version, enumerable: false});
        projectInfoDrafts.set(renderedProjectInfoId, values);
    }
    const notice = document.getElementById('infoDraftNotice');
    if (notice) notice.hidden = !projectInfoDrafts.has(renderedProjectInfoId);
}

function projectInfoFieldChanged() {
    projectInfoDraftVersion += 1;
    captureProjectInfoDraft();
}

function discardProjectInfoDraft() {
    projectInfoDrafts.delete(Number(currentProject.id));
    renderedProjectInfoId = null;
    renderInfo();
}

function clearSavedProjectInfoDraft(projectId, submittedValues) {
    const key = Number(projectId);
    const submitted = JSON.stringify(submittedValues);
    if (renderedProjectInfoId === key) {
        projectInfoBaseline = submittedValues;
        captureProjectInfoDraft();
    } else if (JSON.stringify(projectInfoDrafts.get(key)) === submitted) {
        projectInfoDrafts.delete(key);
    }
}

// ── Render Info (信息) ──
function renderInfo() {
    captureProjectInfoDraft();
    const p = currentProject;
    const container = document.getElementById('infoContent');
    const lots = p.lots || [];
    const rolledUp = p.is_terminated && lots.length && typeof lotEnded==='function' && lots.every(l=>lotEnded(p,l.id));
    const lotsHtml = lots.length ? lots.map(l => `
        <div class="info-lot-row">
            <div class="info-lot-main">
                <strong>${escHtml(l.lot_number || '')}</strong>
                <span>${escHtml(l.lot_name || '')}</span>
                ${l.budget ? `<em>${escHtml(projectBudgetDisplay(l.budget))}</em>` : ''}
                ${typeof lotDispositionRow==='function' ? lotDispositionRow(p,l) : ''}
                ${l.notes ? `<small>${escHtml(l.notes)}</small>` : ''}
            </div>
            <div class="info-lot-actions">
                ${typeof engineeringLotEntry === 'function' ? engineeringLotEntry(l.id) : ''}
                ${typeof lotEnded==='function' && lotEnded(p,l.id)?'':`
                <button class="btn btn-sm btn-secondary" onclick="showLotForm(${l.id})">编辑</button>
                <button class="btn btn-sm btn-danger" onclick="deleteLot(${l.id})">删除</button>`}
            </div>
        </div>
    `).join('') : typeof engineeringLotEntry === 'function' ? '' : '<div class="info-lot-empty">暂无包/标段</div>';

    container.innerHTML = `<div class="info-form">
        <div id="infoDraftNotice" class="muted" hidden>未保存草稿已在本次会话中保留，切换项目后可继续编辑。<button type="button" class="btn btn-sm btn-secondary" onclick="discardProjectInfoDraft()">放弃草稿</button></div>
        <div id="infoSaveError" class="form-error" role="alert" tabindex="-1" hidden></div>
        <p id="infoSaveStatus" class="settings-note" role="status" hidden></p>
        ${p.second_tender_source ? `
        <div class="retender-source-banner">
            ↩️ 本项目是 <strong>${escHtml(p.second_tender_source.number)}</strong> 的二次/重新招标项目
            <button class="btn btn-secondary btn-sm" onclick="goToSecondTender(${p.second_tender_source.id})">查看来源项目</button>
        </div>` : ''}
        <section class="deadline-project-entry"><strong>业务期限</strong><button type="button" class="btn btn-secondary" onclick="showDeadlineProjectSettings(${Number(p.id)})">期限适用规则</button> ${typeof renderDeadlineEntry==='function'?renderDeadlineEntry(p):''}</section>
        <div class="form-group"><label for="infoName">项目名称</label><input id="infoName" value="${escHtml(p.name)}"></div>
        <div class="form-group"><label for="infoNumber">项目编号</label><input id="infoNumber" value="${escHtml(p.number)}"></div>
        <div class="form-group"><label for="infoPurchaser">采购人</label><input id="infoPurchaser" value="${escHtml(p.purchaser)}"></div>
        <div class="form-group"><label for="infoPrepareOwner">文件编制负责人</label><input id="infoPrepareOwner" value="${escHtml(p.prepare_owner)}" placeholder="编制人姓名"></div>
        <div class="form-group"><label for="infoReviewOwner">文件审核负责人</label><input id="infoReviewOwner" value="${escHtml(p.review_owner)}" placeholder="审核人姓名"></div>
        <div class="form-group"><label for="infoMethod">采购方式</label>
            <select id="infoMethod" aria-describedby="infoMethodHint">${procurementSelectOptions(p,'change')}</select><details class="method-controls"><summary>流程设置</summary><button type="button" class="btn btn-secondary btn-sm" data-project-info-save onclick="saveProjectInfo({syncMethodFlow:true})">同步所选方式流程</button> <button type="button" class="btn btn-secondary btn-sm" onclick="showProjectWorkflowEditor(currentProject.id)">调整本项目流程</button>
            <p id="infoMethodHint" class="settings-note">更换方式或同步前会预览影响。同方式普通保存保留本项目流程；同步会一并保存信息页草稿，原完成和跳过记录将保留。</p></details>
        </div>
        <div class="form-group"><label for="infoBudget">预算金额</label><input id="infoBudget" value="${escHtml(p.budget)}"></div>
        <div class="form-group"><label for="infoYear">年度</label><input id="infoYear" type="number" value="${p.year}"></div>
        <div class="form-group">
            <div class="toggle-row" onclick="toggleDepositRow()">
            <div class="toggle-switch">
                <input type="checkbox" id="infoNoDeposit" aria-labelledby="infoNoDepositLabel" onclick="event.stopPropagation()" onchange="saveNoDeposit()" ${p.no_deposit ? 'checked' : ''}>
                <span class="toggle-slider toggle-warning"></span>
            </div>
            <span class="toggle-label" id="infoNoDepositLabel">无需投标保证金</span>
            <span class="toggle-desc">自动跳过"保证金退还"</span>
        </div>
        </div>
        ${typeof renderDocumentAmountSummary==='function'?renderDocumentAmountSummary(p):''}
        <div class="form-group">
            <div class="info-section-head">
                <label>包/标段</label>
                <button class="btn btn-sm btn-primary" onclick="showLotForm()">+ 添加包/标段</button>
            </div>
            <div class="info-lot-list">${lotsHtml}
                ${typeof engineeringLotEntry === 'function' && (!lots.length || p.engineering_lots?.some(item => !item.lot_id)) ? `<div class="info-lot-row"><div class="info-lot-main"><strong>${lots.length ? '原整体项目' : '整体项目'}</strong></div><div class="info-lot-actions">${engineeringLotEntry(0)}</div></div>` : ''}
            </div>
        </div>
        <div class="form-group"><label for="infoNotes">备注</label><textarea id="infoNotes">${escHtml(p.notes)}</textarea></div>
        ${(p.is_terminated && (p.terminated_type === 'liubiao' || p.terminated_type === 'feibiao')) ? `
        <div class="close-reason-box ${p.terminated_type}">
            <div class="close-reason-head">
                <span class="close-reason-tag"><span data-ui-icon="${p.terminated_type === 'liubiao' ? '🚫' : '🟠'}"></span> ${p.terminated_type === 'liubiao' ? '流标原因' : '废标原因'}</span>
                ${rolledUp?'':'<button class="btn btn-secondary btn-sm" onclick="editCloseReason()">修改</button>'}
            </div>
            <div class="close-reason-text">${p.terminated_reason ? escHtml(p.terminated_reason) : '<span class="muted">(未填写原因)</span>'}</div>
        </div>` : ''}
        ${(p.is_terminated && (p.terminated_type === 'liubiao' || p.terminated_type === 'feibiao')) ? `
        <div class="retender-box">
            <div class="retender-head">
                <span class="retender-tag"><span data-ui-icon='🔁'></span> 二次/重新招标关联</span>
                <span class="retender-hint">可选：关联重新招标的新项目，便于从本项目一键跳转</span>
            </div>
            <div class="form-group" style="margin:8px 0">
                <label for="infoSecondTender">关联二次/重新招标项目</label>
                <select id="infoSecondTender">
                    <option value="0">— 不关联（本项目无二次/重新招标）—</option>
                    ${(p.second_tender && !allProjects.some(x => x.id === p.second_tender.id)) ? `<option value="${p.second_tender.id}" selected>${escHtml(p.second_tender.number)} · ${escHtml(p.second_tender.name)}</option>` : ''}
                    ${allProjects.filter(x => x.id !== p.id).map(x => `<option value="${x.id}" ${p.second_tender_id === x.id ? 'selected' : ''}>${escHtml(x.number)} · ${escHtml(x.name)}</option>`).join('')}
                </select>
            </div>
            ${p.second_tender ? `<button class="btn btn-primary btn-sm" onclick="goToSecondTender(${p.second_tender.id})">前往二次/重新招标项目（${escHtml(p.second_tender.number)}）</button>` : ''}
        </div>` : ''}
        <div class="form-group" style="display:flex;flex-wrap:wrap;gap:8px">
            <button class="btn btn-primary" data-project-info-save onclick="saveProjectInfo()">保存</button>
            <button class="btn btn-secondary" onclick="refreshProject()">刷新</button>
            ${rolledUp ? '<div class="settings-note">所有采购包均已结束。如需恢复，请由管理员在相应包中撤销或重新采购。</div>' : p.is_terminated ? `
                <button class="btn btn-success" onclick="reopenProject()">恢复进行中</button>
                ${p.terminated_type !== 'liubiao' ? `<button class="btn btn-warning" onclick="setCloseType('liubiao')">改为流标</button>` : ''}
                ${p.terminated_type !== 'feibiao' ? `<button class="btn btn-warning" onclick="setCloseType('feibiao')">改为废标</button>` : ''}
            ` : `
                <button class="btn btn-danger" onclick="setCloseType('terminated')">终止项目</button>
                <button class="btn btn-warning" onclick="setCloseType('liubiao')">${lots.length?"整项目":"标记"}流标</button>
                <button class="btn btn-warning" onclick="setCloseType('feibiao')">${lots.length?"整项目":"标记"}废标</button>
            `}
        </div>
    </div>`;
    globalThis.PMForms?.enhance(container);
    renderedProjectInfoId = Number(p.id);
    container.recordVersion = p.record_version;
    projectInfoBaseline = readProjectInfoValues();
    if (
        p.is_terminated
        && (p.terminated_type === 'liubiao' || p.terminated_type === 'feibiao')
        && typeof ensureFullBusinessProjects === 'function'
        && !(typeof allProjectsComplete !== 'undefined' && allProjectsComplete)
    ) {
        const pid = Number(p.id);
        void ensureFullBusinessProjects().then(fullList => {
            if (renderedProjectInfoId !== pid) return;
            const sel = document.getElementById('infoSecondTender');
            if (!sel) return;
            const currentVal = sel.value;
            sel.innerHTML = '<option value="0">— 不关联（本项目无二次/重新招标）—</option>'
                + (fullList || []).filter(x => x.id !== pid).map(x => `<option value="${x.id}" ${String(x.id) === String(currentVal) ? 'selected' : ''}>${escHtml(x.number)} · ${escHtml(x.name)}</option>`).join('');
            sel.value = currentVal;
        }).catch(() => {});
    }
    const draft = projectInfoDrafts.get(renderedProjectInfoId);
    if (draft) {
        for (const [id, value] of Object.entries(draft)) {
            const input = document.getElementById(id);
            if (!input) continue;
            if (input.type === 'checkbox') input.checked = value;
            else input.value = value;
        }
        if (draft._recordVersion !== undefined && JSON.stringify(readProjectInfoValues()) !== JSON.stringify(projectInfoBaseline)) container.recordVersion = draft._recordVersion;
    }
    for (const id of projectInfoFieldIds) {
        const input = document.getElementById(id);
        if (!input) continue;
        input.addEventListener('input', projectInfoFieldChanged);
        input.addEventListener('change', projectInfoFieldChanged);
    }
    captureProjectInfoDraft();
}

// ── Save Project Info ──
async function saveProjectInfo({syncMethodFlow = false} = {}) {
    if (projectInfoSaveRequest || !currentProject || !document.getElementById('infoName')) return false;
    const p = currentProject;
    const formContainer = document.getElementById('infoContent');
    const nameInput = document.getElementById('infoName');
    const submittedValues = readProjectInfoValues();
    const submittedSignature = JSON.stringify(submittedValues);
    const draftVersion = projectInfoDraftVersion;
    const editVersion = projectEditVersion;
    const navigationVersion = projectNavigationVersion;
    const ownsForm = () => Number(currentProject?.id) === Number(p.id)
        && formContainer === document.getElementById('infoContent')
        && nameInput === document.getElementById('infoName');
    const isCurrent = () => ownsForm() && editVersion === projectEditVersion
        && navigationVersion === projectNavigationVersion && draftVersion === projectInfoDraftVersion
        && submittedSignature === JSON.stringify(readProjectInfoValues());
    const data = {
        number: document.getElementById('infoNumber').value,
        name: document.getElementById('infoName').value,
        purchaser: document.getElementById('infoPurchaser').value,
        prepare_owner: document.getElementById('infoPrepareOwner').value,
        review_owner: document.getElementById('infoReviewOwner').value,
        ...procurementSelectionPayload(document.getElementById('infoMethod').value,currentProject),
        budget: document.getElementById('infoBudget').value,
        year: parseInt(document.getElementById('infoYear').value) || 2026,
        notes: document.getElementById('infoNotes').value,
        no_deposit: document.getElementById('infoNoDeposit').checked,
        second_tender_id: document.getElementById('infoSecondTender') ? (parseInt(document.getElementById('infoSecondTender').value) || 0) : undefined,
    };
    if (formContainer?.recordVersion !== undefined) data.record_version = formContainer.recordVersion;
    const request = projectInfoSaveRequest = {};
    const buttons = [...formContainer.querySelectorAll('[data-project-info-save]')].map(button => ({button, disabled:button.disabled}));
    buttons.forEach(({button, disabled}) => {button.dataset.operationWasDisabled = disabled ? '1' : '0';button.dataset.operationBusy = '1';button.disabled = true; button.setAttribute('aria-busy', 'true');});
    const errorHost = document.getElementById('infoSaveError');
    if (errorHost) {errorHost.hidden = true; errorHost.textContent = '';}
    const statusHost = document.getElementById('infoSaveStatus');
    if (statusHost) {statusHost.hidden = false; statusHost.textContent = '正在保存项目信息…';}
    try {
        const methodChanged = data.procurement_method_id && data.procurement_method_id !== p.procurement?.method_id;
        const electronicChanged=typeof data.electronic_tender==='boolean'&&data.electronic_tender!==isElectronicTender(p);
        if(electronicChanged&&!methodChanged&&!syncMethodFlow){
            const target=document.getElementById('infoMethod').selectedOptions[0].textContent;
            if(!await confirmDialog('更改为'+target,(data.electronic_tender?'报名阶段改为截止后确认报名有效性，开标解密后登记供应商和报价。':'报名阶段恢复原供应商登记方式。')+'已有供应商、报价、附件、保证金和阶段完成记录保留，本次不替换阶段流程。确认更改？'))return false;
            if(!isCurrent())throw new Error('页面或草稿已变化，请重新核对后保存。');
        }
        if (methodChanged || syncMethodFlow) {
            if (!data.procurement_method_id) throw new Error('请先选择采购方式，再同步流程。');
            if (statusHost) statusHost.textContent = '正在预览所选方式流程，请核对影响后确认…';
            const preview = await previewAndConfirmMethodFlow(p.id, data.procurement_method_id, {syncMethodFlow, isCurrent});
            if (!preview) return false;
            if (!isCurrent()) throw new Error('页面或草稿已变化，请重新预览后保存。');
            data.method_flow_fingerprint = preview.base_fingerprint;
            if (syncMethodFlow) data.sync_method_flow = true;
        }
        if (statusHost && ownsForm()) statusHost.textContent = '正在保存项目信息…';
        const result = await api('PUT', `/api/projects/${p.id}`, data);
        const canRefresh = isCurrent();
        if (ownsForm() && renderedProjectInfoId === Number(p.id) && result?.record_version !== undefined) formContainer.recordVersion = result.record_version;
        clearSavedProjectInfoDraft(p.id, submittedValues);
        toast('✅ 保存成功', 'success');
        if (canRefresh) await refreshProject();
        return true;
    } catch(e) {
        if (ownsForm()) {
            captureProjectInfoDraft();
            const host = document.getElementById('infoSaveError');
            if (host) {host.hidden = false; host.textContent = e.message; host.focus({preventScroll:true});}
            else toast('❌ ' + e.message, 'error');
        }
        return false;
    } finally {
        if (projectInfoSaveRequest === request) projectInfoSaveRequest = null;
        buttons.forEach(({button, disabled}) => {delete button.dataset.operationBusy;delete button.dataset.operationWasDisabled;button.disabled = disabled || !!button.dataset.accountDisabled || !!button.dataset.accessDisabled; button.removeAttribute('aria-busy');});
        if (typeof refreshApplicationAccessControls === 'function') refreshApplicationAccessControls();
        if (statusHost) statusHost.hidden = true;
    }
}

// ── Close Project (终止 / 流标 / 废标) ──
async function setCloseType(type) {
    if (!currentProject) return;
    const labelMap = {terminated: '终止', liubiao: '流标', feibiao: '废标'};
    const label = labelMap[type] || '关闭';
    const project=currentProject;
    if (project.lots?.length && !await confirmDialog('确认处理整个项目',
        `项目含 ${project.lots.length} 个采购包，整项目${label}会停止全部包的后续办理。如只处理其中一个包，请取消并到“包/标段”操作。`,
        '继续处理整个项目','btn-warning')) return;
    if(currentProject?.id!==project.id)return;
    let reason = '';
    if (type === 'liubiao' || type === 'feibiao') {
        const r = await reasonDialog(
            `标记${label}`,
            `请填写${label}原因（建议填写，便于后续统计）：`,
            type === 'liubiao' ? '例如：有效投标人不足3家 / 供应商弃标' : '例如：采购需求变更 / 预算取消',
            '确定标记',
            'btn-warning'
        );
        if (!r.ok) return;
        reason = r.value;
    } else if (!await confirmDialog('操作确认', `确定将项目标记为「${label}」？`, '确定', 'btn-warning')) {
        return;
    }
    try {
        if(currentProject?.id!==project.id)return;
        await api('PUT', `/api/projects/${project.id}`, {is_terminated: true, terminated_type: type, terminated_reason: reason});
        toast(`已标记为${label}`, 'info');
        await refreshProject();
    } catch(e) {
        toast('❌ ' + e.message, 'error');
    }
}

// ── Edit 流标/废标原因 ──
async function editCloseReason() {
    if (!currentProject) return;
    const t = currentProject.terminated_type;
    const label = t === 'liubiao' ? '流标' : '废标';
    const r = await reasonDialog(`修改${label}原因`, `修改${label}原因：`, '请输入原因', '保存', 'btn-primary', currentProject.terminated_reason || '');
    if (!r.ok) return;
    try {
        await api('PUT', `/api/projects/${currentProject.id}`, {terminated_reason: r.value});
        toast('✅ 原因已更新', 'success');
        await refreshProject();
    } catch(e) {
        toast('❌ ' + e.message, 'error');
    }
}

// ── Reopen Project ──
async function reopenProject() {
    if (!await confirmDialog('恢复项目', '确定恢复为进行中？恢复后流标/废标原因将被清空。', '恢复', 'btn-success')) return;
    try {
        await api('PUT', `/api/projects/${currentProject.id}`, {is_terminated: false});
        toast('♻️ 已恢复为进行中', 'success');
        await refreshProject();
    } catch(e) {
        toast('❌ ' + e.message, 'error');
    }
}

// ── Jump to linked second-tender / source project ──
function goToSecondTender(pid) {
    if (!pid) return;
    selectProject(pid);
}

// ── Toggle Stage (Quick Complete) ──
const stageMutationsInFlight = new Set();
async function toggleStage(key) {
    const p = currentProject;
    const s = p.stages.find(st => st.key === key);
    if (!s) return;
    const mutationKey = `${p.id}:${key}`;
    if (stageMutationsInFlight.has(mutationKey)) return;
    stageMutationsInFlight.add(mutationKey);
    const controls = [...document.querySelectorAll(`[data-stage-toggle="${stageKeyToken(key)}"]`)];
    controls.forEach(button => button.setAttribute('aria-busy', 'true'));
    try {
        const newVal = !s.completed;
        if (newVal) {
            completeStage(key);
        } else {
            if (!await confirmDialog('撤销阶段完成', `确定撤销“${projectStageDefinition(s, p).name}”的完成状态？该阶段将恢复为待处理。`, '撤销完成', 'btn-secondary')) return;
            controls.forEach(button => button.disabled = true);
            await api('PUT', `/api/projects/${p.id}/stages/${stageApiSegment(key)}`, {completed: false});
            toast(`↩ ${projectStageDefinition(s, p).name} 已撤销`, 'info');
            await refreshProject();
        }
    } catch(e) {
        toast('❌ ' + e.message, 'error');
    } finally {
        stageMutationsInFlight.delete(mutationKey);
        controls.forEach(button => {button.disabled = false;button.removeAttribute('aria-busy');});
    }
}

function completeStage(key) {
    const p = currentProject;
    const s = p.stages.find(st => st.key === key);
    if (!s || s.completed) return;
    if (typeof onlineBiddingStageKind === 'function' && onlineBiddingStageKind(s,p)) {
        openStageSlide(key);
        return;
    }
    const sd = projectStageDefinition(s, p);
    const now = stageTimestampParts(stageLocalMinuteNow());
    const html = `
        <section class="stage-completion-dialog">
        <div class="stage-completion-heading">
            <span class="stage-completion-icon" data-ui-icon="${escHtml(sd.icon)}" aria-hidden="true"></span>
            <div><h2>${escHtml(sd.name)}</h2><p>记录该阶段的完成时间</p></div>
        </div>
        <div class="modal-date-wrap">
            <label for="completeDate">完成时间</label>
            <div class="stage-minute-pair"><input type="date" id="completeDate" value="${now.date}"><input type="time" id="completeTime" step="60" aria-label="完成时分" value="${now.time}"></div>
        </div>
        <div class="stage-completion-actions">
            <button class="btn btn-secondary" onclick="closeModal()">取消</button>
            <button class="btn btn-primary" data-dialog-submit onclick="doCompleteStage(stageKeyFromToken('${stageKeyToken(key)}'))">确认完成</button>
        </div>
        </section>
    `;
    showModal('完成阶段', html);
}

async function doCompleteStage(key) {
    if (!currentProject) return;
    try {
        const completedAt = stageDateTimePairValue('completeDate','completeTime','完成时间',true);
        await api('PUT', `/api/projects/${currentProject.id}/stages/${stageApiSegment(key)}`, {
            completed: true,
            completed_date: completedAt.slice(0,10),
            completed_at: completedAt
        });
        toast(`✅ ${projectStageDefinition(key, currentProject).name} 已完成`, 'success');
        closeModal();
        await refreshProject();
    } catch(e) {
        toast('❌ ' + e.message, 'error');
    }
}

function getRequiredStageChecklistItems(project) {
    const stages = project && Array.isArray(project.stages) ? project.stages : [];
    return stages.flatMap(stage => Array.isArray(stage.checklist) ? stage.checklist : [])
        .filter(item => item && item.required === true);
}

async function setProjectStageChecklistOptional(project) {
    const items = getRequiredStageChecklistItems(project);
    for (const item of items) {
        await api('PUT', `/api/projects/${project.id}/stage-checklist/${item.id}`, {required:false});
    }
    return items.length;
}

async function initializeProjectChecklistDefaults(projectId) {
    const project = await api('GET', `/api/projects/${projectId}`);
    return setProjectStageChecklistOptional(project);
}

async function migrateAllStageChecklistDefaults(projects = allProjects) {
    const result = {projects_scanned:0, items_updated:0, failures:[]};
    for (const summary of projects) {
        result.projects_scanned += 1;
        try {
            const project = await api('GET', `/api/projects/${summary.id}`);
            result.items_updated += await setProjectStageChecklistOptional(project);
        } catch (error) {
            result.failures.push({project_id:summary.id, error:error.message});
        }
    }
    return result;
}
window.migrateAllStageChecklistDefaults = migrateAllStageChecklistDefaults;

function stageChecklistSummary(items) {
    const done = items.filter(x=>x.completed).length;
    const requiredPending = items.filter(x=>x.required && !x.completed).length;
    return `${done}/${items.length}${requiredPending ? ` · ${requiredPending}项必检未完成` : ''}`;
}
function renderStageChecklist(stage) {
    const items = stage.checklist || [];
    if(!items.length)return `<div class="stage-checklist-empty"><button type="button" class="btn btn-sm" onclick="addChecklistItem()">+ 添加阶段检查项</button></div>`;
    const rows = items.map(item=>`<div class="checklist-row ${item.completed?'done':''}"><label><input type="checkbox" ${item.completed?'checked':''} onchange="toggleStageChecklist(${item.id},this.checked,this)"><span>${escHtml(item.title)}</span>${item.required?'<b title="完成阶段前必须勾选">必检</b>':'<small>可选</small>'}</label><div><button class="icon-text-btn" onclick="editChecklistItem(${item.id})" title="设置">设置</button>${item.is_custom?`<button class="icon-text-btn danger" onclick="deleteChecklistItem(${item.id})" title="删除">删除</button>`:''}</div></div>`).join('');
    return `<div class="stage-checklist"><div class="form-subhead"><span>阶段检查清单 <small data-checklist-summary>${stageChecklistSummary(items)}</small></span><button type="button" class="btn btn-xs" onclick="addChecklistItem()">+ 添加</button></div>${rows}</div>`;
}
async function toggleStageChecklist(id, completed, control) {
    const project = currentProject, key = editingStageKey;
    const item = project?.stages?.find(stage => stage.key === key)?.checklist?.find(row => row.id === id);
    if (control?.disabled) return;
    if (control) control.disabled = true;
    const editor = control?.closest('.stage-editor');
    const request = api('PUT', `/api/projects/${project.id}/stage-checklist/${id}`, {completed});
    if (editor) (editor.checklistWrites ??= new Set()).add(request);
    try {
        const saved = await request;
        if (currentProject?.id !== project.id) return;
        const items = currentProject.stages.find(stage => stage.key === key)?.checklist || [];
        const target = items.find(row => row.id === id);
        if (target) Object.assign(target, {completed}, saved);
        if (control?.isConnected && editingStageKey === key) {
            control.closest('.checklist-row')?.classList.toggle('done', completed);
            const summary = editor?.querySelector('[data-checklist-summary]');
            if (summary) summary.textContent = stageChecklistSummary(items);
        }
    } catch (error) {
        if (control?.isConnected) control.checked = !!item?.completed;
        toast('检查项未保存：' + error.message, 'error');
    } finally {
        editor?.checklistWrites?.delete(request);
        if (control?.isConnected) control.disabled = false;
    }
}
function addChecklistItem(){showModal('添加检查项',`<div class="modal-form"><div class="form-group"><label>检查内容</label><input id="checkTitle"></div><label class="inline-check"><input type="checkbox" id="checkRequired"> 设为必检项</label></div>`,async()=>{const title=document.getElementById('checkTitle').value.trim();if(!title){toast('请填写检查内容','warning');return false;}await api('POST',`/api/projects/${currentProject.id}/stage-checklist`,{stage_key:editingStageKey,title,required:document.getElementById('checkRequired').checked});closeModal();await refreshProject();openStageSlide(editingStageKey);});}
function editChecklistItem(id){const s=currentProject.stages.find(x=>x.key===editingStageKey);const item=(s.checklist||[]).find(x=>x.id===id);if(!item)return;showModal('检查项设置',`<div class="modal-form">${item.is_custom?`<div class="form-group"><label>检查内容</label><input id="checkEditTitle" value="${escHtml(item.title)}"></div>`:`<p>${escHtml(item.title)}</p>`}<label class="inline-check"><input type="checkbox" id="checkEditRequired" ${item.required?'checked':''}> 阶段完成前必须检查</label><div class="form-group"><label>备注</label><textarea id="checkEditNotes" rows="2">${escHtml(item.notes||'')}</textarea></div></div>`,async()=>{const data={required:document.getElementById('checkEditRequired').checked,notes:document.getElementById('checkEditNotes').value.trim()};if(item.is_custom)data.title=document.getElementById('checkEditTitle').value.trim();await api('PUT',`/api/projects/${currentProject.id}/stage-checklist/${id}`,data);closeModal();await refreshProject();openStageSlide(editingStageKey);});}
async function deleteChecklistItem(id){if(!await confirmDialog('删除检查项','确定删除这个自定义检查项？','删除','btn-danger'))return;await api('DELETE',`/api/projects/${currentProject.id}/stage-checklist/${id}`);await refreshProject();openStageSlide(editingStageKey);}

function stageKeyForModule(moduleId, project = currentProject) {
    const stages = project && Array.isArray(project.stages) ? project.stages : [];
    const active = stages.filter(stage => !stage.template_removed && stageHasModule(stage, moduleId, project));
    const editing = active.find(stage => stage.key === editingStageKey);
    return (editing || active[0])?.key || null;
}

function reopenStageModule(moduleId) {
    if(moduleId==='registration'&&typeof isElectronicTender==='function'&&isElectronicTender(currentProject))moduleId='bid_opening';
    const key = stageKeyForModule(moduleId);
    if (key) openStageSlide(key);
    return key;
}

function reopenBidResultStage() {
    const stages = (currentProject?.stages || []).filter(stage => !stage.template_removed);
    const hasResults = stage => stageHasModule(stage, 'bid_results', currentProject) || stageHasModule(stage, 'result_publication', currentProject);
    const editing = stages.find(stage => stage.key === editingStageKey && hasResults(stage));
    const key = editing?.key || stageKeyForModule('bid_results') || stageKeyForModule('result_publication');
    if (key) openStageSlide(key);
    return key;
}

function renderLotResponseSection(p) {
    if (!(p.lots||[]).length) return `<div class="biz-sec"><div class="biz-bar"><span>投标响应处理</span><button type="button" class="btn btn-xs btn-warning" onclick="setCloseType('liubiao')">投标响应不足，标记项目流标</button></div></div>`;
    if (typeof lotDispositionRow==='function') return `<section class="biz-sec"><div class="biz-bar"><span>采购包投标响应处理</span></div><div class="biz-body">${p.lots.map(l=>lotDispositionRow(p,l,true)).join('')}</div></section>`;
    return `<div class="biz-sec"><div class="biz-bar"><span>采购包投标响应处理</span><button class="btn btn-xs btn-warning" onclick="showManualLotFlowForm()">投标响应不足，标记包流标</button></div><div class="biz-body">${(p.lot_supplier_state?.items||[]).filter(item=>item.lot_id!=null).map(item=>`<div class="biz-row"><span>${escHtml(`${item.lot_number||''} ${item.lot_name||'未命名包'}`.trim())}　${item.rule_source==='electronic_registration'?(item.meets_minimum==null?'待确认':item.meets_minimum?'达到最低参与要求':'未达到最低参与要求'):`${item.registration_count==null?'待登记':Number(item.registration_count)}/${Number(item.required_count||0)}家`}　${item.status==='liubiao'?'已流标':item.status==='warning'?'流标预警':'正常'}</span>${item.status!=='liubiao'?`<a href="javascript:void(0)" onclick="showManualLotFlowForm(${item.lot_id})">标记流标</a>`:''}</div>`).join('')||'<div class="biz-none">暂无采购包</div>'}</div></div>`;
}

// ── Open Stage Slide ──
function openStageSlide(key) {
    if(typeof captureElectronicDrafts==='function')captureElectronicDrafts();
function renderStageBidResults(p) {
    const online=typeof hasInlineOnlineBidding==='function' && hasInlineOnlineBidding(p);
    const packages=online && !(p.lots || []).length?'':`<section class="biz-sec"><div class="biz-bar"><span>项目包/标段</span><button class="btn btn-xs btn-primary" aria-label="新增项目包或标段" onclick="showLotForm()">新增采购包</button></div><div class="biz-body">${(p.lots || []).map(l=>`<div class="biz-row"><span>${escHtml(l.lot_number)} ${escHtml(l.lot_name)} ${l.budget?'¥'+l.budget.toLocaleString():''}</span>${typeof lotEnded==='function' && lotEnded(p,l.id) ? '<strong>'+(lotState(p,l.id).status==='liubiao'?'已流标':'已废标')+'</strong>':`<a href="javascript:void(0)" onclick="showLotForm(${l.id})">编辑</a>`}</div>`).join('') || '<div class="biz-none">暂无包/标段</div>'}</div></section>`;
    const label=isOnlineProcurementProject(p)?'成交':'中标';
    const specialRows=typeof specialResultStageRows==='function' && !online ? specialResultStageRows(p) : '';
    const specialAction=online?'':'<button type="button" class="btn btn-xs btn-secondary" onclick="showSpecialResultForm()">特殊结果登记</button>';
    return packages+`<section class="biz-sec"><div class="biz-bar"><span>${label}结果</span>${specialAction}${online?'':`<button class="btn btn-xs btn-primary" onclick="showBidResultForm()">登记${label}结果</button>`}</div><div class="biz-body">${(p.bid_results || []).map(b=>`<div class="biz-row"><span>${escHtml(winningSupplierLabel(p,b))} ${b.lot_number?'['+escHtml(b.lot_number)+']':''} ${b.winning_amount!==null&&b.winning_amount!==undefined&&b.winning_amount!==''?'¥'+b.winning_amount.toLocaleString():escHtml(b.discount_rate || '')} ${b.is_shortlisted?'[入围]':''}</span><a href="javascript:void(0)" onclick="showBidResultForm(${b.id})">编辑</a></div>`).join('') + specialRows || `<div class="biz-none">${online?'请先核对平台结果并完成竞价，成交记录会同时登记。':'暂无'+label+'结果'}</div>`}</div></section>`;
}

function renderStagePublicationLink(stage, project) {
    const kind=typeof onlineBiddingStageKind==='function'?onlineBiddingStageKind(stage,project):'';
    if(['announcement','publication'].includes(kind))return '';
    const applies=stage.key==='announcement' || stage.key==='result_announced' || stageHasModule(stage,'result_publication',project) || /公示|公告/.test(stage.name || '') || stage.publication_url;
    if(!applies)return '';
    return `<section class="stage-business-card"><h3>公告与公示</h3><div class="form-group"><label for="stagePublicationUrl">公告 / 公示链接</label><input type="url" id="stagePublicationUrl" onchange="saveStageFromSlide()" maxlength="2000" value="${escHtml(stage.publication_url || '')}" placeholder="https://…"><p class="stage-field-hint">登记外部平台发布地址，随本阶段一同保存。</p></div></section>`;
}


    const p = currentProject;
    if (p.is_terminated) {
        const label = p.terminated_type === 'liubiao' ? '流标' : p.terminated_type === 'feibiao' ? '废标' : '终止';
        toast(`项目已${label}，无法编辑阶段（如需继续，请先「恢复进行中」）`, 'error');
        return;
    }
    const s = p.stages.find(st => st.key === key);
    if (!s) return;
    const refund = stageHasModule(s,'deposit_refund',p);
    if (!refund && !p.tender_guarantee && typeof loadTenderGuarantee === 'function' &&
        ['bid_opening','evaluation','online_bidding','deposit_refund','bid_results','result_publication','archive'].some(module=>stageHasModule(s,module,p))) {
        return loadTenderGuarantee(p).then(()=>{if(currentProject?.id===p.id)openStageSlide(key);}).catch(error=>toast(error.message,'error'));
    }
    if(typeof electronicStageKind==='function' && electronicStageKind(s,p) && !p.electronic_tender){
        return loadElectronicTender(p).then(()=>{if(currentProject?.id===p.id)openStageSlide(key);}).catch(error=>toast(error.message,'error'));
    }
    const sd = projectStageDefinition(s, p);
    editingStageKey = key;
    const displayName = escHtml(sd.name);
    const completion = stageTimestampParts(s.completed_at || s.completed_date);
    const planning = stageTimestampParts(s.planned_at);
    const quotation=typeof onlineBiddingStageKind==='function' && onlineBiddingStageKind(s,p)==='quotation';
    const html = `
        ${refund && typeof renderGuaranteeSection==='function' ? `<div data-refund-feedback role="status">${p.tender_guarantee ? '' : '正在读取保证金台账…'}</div><div data-refund-ledger>${p.tender_guarantee ? renderGuaranteeSection(p) : ''}</div>` : ''}
        ${refund?'<details class="online-stage-general refund-stage-general"><summary>阶段状态、计划与备注</summary>':''}
        ${quotation?`<details class="online-stage-general"><summary>${s.completed?'阶段记录与更正（撤销核对）':'阶段计划、时间与备注'}</summary>${s.completed?'<p class="settings-note">更正报价前请填写更正原因，再取消下方完成状态以撤销核对。原成交记录会保留；如公示或后续阶段已确认，请先处理后续确认。</p>':''}`:''}
        <div class="form-group" ${quotation && !s.completed?'hidden':''}>
            <label>状态</label>
            <div>
                <div class="toggle-row" onclick="toggleStageCompleted()">
                    <div class="toggle-switch">
                        <input type="checkbox" id="stageCompleted" onclick="event.stopPropagation(); syncStageCompleted()" ${s.completed && !s.skipped ? 'checked' : ''} ${s.skipped ? 'disabled' : ''}>
                        <span class="toggle-slider toggle-success"></span>
                    </div>
                    <span class="toggle-label" id="stageCompletedLabel">${s.completed && !s.skipped ? '<span data-ui-icon="✅"></span> 已完成' : '<span data-ui-icon="⏳"></span> 待办'}</span>
                </div>
            </div>
            <div style="margin-top:8px" ${quotation?'hidden':''}>
                <div class="toggle-row" style="margin-top:8px" onclick="toggleSkipFromRow()">
                    <div class="toggle-switch">
                        <input type="checkbox" id="stageSkipped" onclick="event.stopPropagation(); syncSkipStage()" ${s.skipped ? 'checked' : ''}>
                        <span class="toggle-slider toggle-warning"></span>
                    </div>
                    <span class="toggle-label" id="stageSkippedLabel">${s.skipped ? '<span data-ui-icon="⚠️"></span> 已跳过' : '不适用此阶段'}</span>
                    <span class="toggle-desc">${stageHasModule(s, 'deposit_refund', p) ? '无需保证金时可跳过' : ''}</span>
                </div>
            </div>
        </div>
        <div class="stage-date-grid"><div class="form-group">
            <label for="stageCompletedDate">完成时间</label>
            <div class="stage-minute-pair"><input type="date" id="stageCompletedDate" value="${completion.date}" onchange="saveStageFromSlide()" ${s.skipped ? 'disabled' : ''}><input type="time" id="stageCompletedTime" step="60" aria-label="完成时分" value="${completion.time}" onchange="saveStageFromSlide()" ${s.skipped ? 'disabled' : ''}></div>
            ${s.completed && !completion.time ? '<p class="stage-field-hint">原记录仅有日期，时分可留空。</p>' : ''}
        </div>
        <div class="form-group">
            <label for="stagePlannedAt">${typeof electronicStageKind==='function' && electronicStageKind(s,p)==='registration' ? '报名截止时间（截止后确认报名有效性）' : `计划时间${stageHasModule(s, 'auto_completion', p) ? '（到时自动完成）' : ''}`}</label>
            <div class="stage-minute-pair"><input type="date" id="stagePlannedAt" value="${planning.date}" onchange="saveStageFromSlide()"><input type="time" id="stagePlannedTime" step="60" aria-label="计划时分" value="${planning.time}" onchange="saveStageFromSlide()"></div>
        </div>
        </div>
        ${stageHasModule(s, 'bid_opening', p) ? `<div class="form-group"><label for="stageOpeningLocation">开标地点</label><input id="stageOpeningLocation" maxlength="500" value="${escHtml(s.opening_location || '')}" placeholder="请输入开标地点" onchange="saveStageFromSlide()"></div>` : ''}
        ${stageHasModule(s, 'evaluation', p) ? `<div class="form-group"><label for="stageEvaluationLocation">评标地点</label><input id="stageEvaluationLocation" maxlength="500" value="${escHtml(s.evaluation_location || '')}" placeholder="请输入评标地点" onchange="saveStageFromSlide()"></div>` : ''}
        <details class="stage-optional-notes" ${s.notes?'open':''}><summary>${s.notes?'阶段备注':'添加备注（选填）'}</summary><div class="form-group">
            <label for="stageNotes" class="sr-only">阶段备注</label>
            <textarea id="stageNotes" rows="2" onchange="saveStageFromSlide()">${escHtml(s.notes)}</textarea>
        </div></details>
        ${stageHasModule(s, 'responsible_person', p) ? `<div class="form-group"><label>${key==='doc_prepare'?'文件编制负责人':key==='doc_review'?'文件审核负责人':'负责人'}</label><input id="stageResponsiblePerson" value="${escHtml(s.responsible_person || '')}" placeholder="负责人姓名" onchange="saveStageFromSlide()"></div>` : ''}
        ${quotation || refund?'</details>':''}
        ${typeof electronicStageKind==='function' && electronicStageKind(s,p)==='registration' ? renderElectronicRegistration(p) : ''}
        ${stageHasModule(s, 'checklist', p) ? renderStageChecklist(s) : ''}
        ${renderStagePublicationLink(s,p)}
        ${typeof engineeringStageEntry === 'function' && (stageHasModule(s,'bid_opening',p) || stageHasModule(s,'evaluation',p)) ? engineeringStageEntry(p) : ''}
        ${typeof electronicStageKind==='function' && electronicStageKind(s,p)==='opening' ? renderElectronicOpening(p) : ''}
        ${!refund && (stageHasModule(s,'bid_opening',p)||stageHasModule(s,'evaluation',p)||stageHasModule(s,'online_bidding',p)||stageHasModule(s,'result_publication',p)||stageHasModule(s,'bid_results',p)) && typeof renderParticipationSection==='function' ? renderParticipationSection(p,s) : ''}
        ${refund && typeof renderParticipationSection==='function' ? `<div data-refund-roster>${p.tender_guarantee ? renderParticipationSection(p,s) : ''}</div>` : ''}
        ${isOnlineProcurementProject(p) && typeof renderOnlineBiddingInline === 'function' ? renderOnlineBiddingInline(s, p) : ''}
        ${(()=>{
            var h="";
            if(stageHasModule(s,"clarification",p))h+=renderClarificationSection(p);
            if(stageHasModule(s,"bid_opening",p))h+=renderLotResponseSection(p);
            if(stageHasModule(s,"registration",p) && !(typeof isElectronicTender==='function'&&isElectronicTender(p)))h+=`<div class="biz-sec"><div class="biz-bar"><span>供应商报名</span><span style="display:inline-flex;gap:6px;align-items:center"><select id="regExportScope" aria-label="报名表导出范围" class="mini-select" style="width:110px;height:24px;font-size:12px"><option value="current">当前项目</option><option value="all">全部项目</option></select><button class="btn btn-xs" onclick="exportRegistrations()">导出</button><button class="btn btn-xs" onclick="showRegistrationImportDialog()">导入</button></span><button class="btn btn-xs btn-primary" aria-label="新增供应商报名" onclick="showRegistrationForm()">新增报名</button></div><div class="biz-body">${(p.registrations||[]).length?p.registrations.map(r=>{const m=r.registration_method||'线上报名';const isOnline=m==='线上报名';const mTag=`<span style="font-size:11px;padding:1px 6px;border-radius:8px;margin-right:4px;${isOnline?'background:#e6f4ea;color:#1a7f37':'background:#e8f0fe;color:#1a56c4'}">${isOnline?'线上报名':'现场报名/线下报名'}</span>`;const atts=(r.attachments||[]);const attHtml=atts.length?`<div class="biz-attach">${atts.map(a=>`<span class="att-chip"><span data-ui-icon='📎'></span> ${escHtml(a.filename)} <a href="javascript:void(0)" onclick="downloadAttachment(${a.id})" title="下载"><span data-ui-icon="⬇"></span></a>${(a.is_image||a.is_pdf||['doc','docx','xls','xlsx'].includes(a.extension||''))?`<a href="javascript:void(0)" onclick="viewAttachment(${a.id})" title="预览"><span data-ui-icon='👁'></span></a>`:''}<a href="javascript:void(0)" onclick="deleteAttachment(${a.id})" title="删除" style="color:var(--danger)"><span data-ui-icon='🗑'></span></a></span>`).join('')}</div>`:'';return `<div class="biz-row"><span>${mTag}${escHtml(r.company_name)} ${r.lot_number?"["+escHtml(r.lot_number)+"]":""}</span><a href="javascript:void(0)" onclick="showRegistrationForm(${r.id})">编辑</a> <a href="javascript:void(0)" onclick="deleteRegistration(${r.id})" style="color:var(--danger)">删除</a></div>${registrationMemberSummaryHtml(r)}${attHtml}${typeof renderOnlineRegistrationSlot === 'function' ? renderOnlineRegistrationSlot(r,p) : ''}`;}).join(""):"<div class=\"biz-none\">暂无报名记录</div>"}</div></div>`;
            if(stageHasModule(s,"bid_results",p)||stageHasModule(s,"result_publication",p))h+=renderStageBidResults(p);
            if(stageHasModule(s,"winning_notice",p))h+=`<div class="biz-sec"><div class="biz-bar"><span>${isOnlineProcurementProject(p)?'成交通知书领取':'中标通知书领取'}</span><button class="btn btn-xs btn-primary" aria-label="新增通知书领取记录" onclick="showNoticeForm()">+</button></div><div class="biz-body">${(p.notice_deliveries||[]).length?p.notice_deliveries.map(n=>`<div class="biz-row"><span>${escHtml(n.supplier_name)} ${n.lot_number?"["+escHtml(n.lot_number)+"]":""} <b>${escHtml(n.delivery_method || '')}</b></span><a href="javascript:void(0)" onclick="showNoticeForm(${n.id})">编辑</a></div>`).join(""):`<div class="biz-none">暂无${isOnlineProcurementProject(p)?'成交通知书':'中标通知书'}</div>`}</div></div>`;
            if(stageHasModule(s,"service_fee",p))h+=`<div class="biz-sec"><div class="biz-bar"><span>服务费发票</span><button class="btn btn-xs btn-primary" aria-label="新增服务费发票" onclick="showInvoiceForm()">+</button></div><div class="biz-body">${(p.service_fee_invoices||[]).length?p.service_fee_invoices.map(i=>`<div class="biz-row"><span>${escHtml(i.invoice_number||"发票")} ${i.lot_number?"["+escHtml(i.lot_number)+"]":""} ${i.amount?"¥"+i.amount.toLocaleString():""}</span><a href="javascript:void(0)" onclick="showInvoiceForm(${i.id})">编辑</a></div>`).join(""):"<div class=\"biz-none\">暂无发票</div>"}</div></div>`;
            if(stageHasModule(s,"archive",p))h+=(typeof guaranteeReviewNotice === 'function' ? guaranteeReviewNotice(p,true) : '')+renderArchiveCatalogSection(p);
            if(stageHasModule(s,"result_publication",p))h+=renderComplaintSection(p);
            return h?`<div style="margin-top:12px;padding-top:8px;border-top:1px solid var(--border-light)">${h}</div>`:"";
        })()}
    `;
    const content=quotation?html.replace(/onchange="saveStageFromSlide\(\)"/g,''):html;
    const actions=quotation?`<button class="btn btn-secondary" data-account-permission="edit_projects" onclick="saveOnlineBiddingStageDraft()">保存草稿</button><button class="btn btn-primary" data-account-permission="edit_projects" onclick="confirmOnlineBiddingStage()">核对平台结果并完成竞价</button>`:'<button class="btn btn-primary btn-block" onclick="saveStageAndClose()">保存并关闭</button>';
    openSlide(`${sd.icon} 编辑阶段 - ${sd.name}`, `<div class="stage-editor ${quotation?'online-quotation-editor':''}">${typeof renderDeadlineEntry==='function'?renderDeadlineEntry(p,s):''}${content}<div id="stageQuantityCard" aria-live="polite"></div><div class="stage-editor-actions">${actions}</div></div>`);
    const editor = document.querySelector?.('#slideBody .stage-editor');
    if (editor) editor.recordVersion = s.record_version;
    if (refund && typeof refreshRefundStageLedger === 'function') void refreshRefundStageLedger(p, s, editor);
    if (isOnlineProcurementProject(p) && typeof loadOnlineBiddingInline === 'function') loadOnlineBiddingInline(s,p);
    if(typeof loadStageQuantityCard==='function')loadStageQuantityCard(p,s);
    if(typeof initElectronicCutoff==='function')initElectronicCutoff();
}

async function saveStageFromSlide({onlineDraft=false}={}) {
    if (!currentProject || !editingStageKey) return false;
    const editor = document.querySelector?.('#slideBody .stage-editor');
    const pid = currentProject.id, key = editingStageKey;
    if (editor?.checklistWrites?.size) await Promise.allSettled(editor.checklistWrites);
    if(typeof saveElectronicQuotes==='function' && !await saveElectronicQuotes({silent:true}))return false;
    if (currentProject?.id !== pid || editingStageKey !== key || editor !== document.querySelector?.('#slideBody .stage-editor')) return false;
    if (currentProject.is_terminated) { toast('项目已关闭，无法保存阶段', 'error'); return false; }
    const isSkipped = document.getElementById('stageSkipped').checked;
    const completed = onlineDraft ? !!currentProject.stages.find(stage=>stage.key===editingStageKey)?.completed : isSkipped ? true : document.getElementById('stageCompleted').checked;
    let completedValue, plannedValue;
    try {
        const previous = currentProject.stages.find(stage=>stage.key===editingStageKey);
        completedValue = !isSkipped && completed ? stageDateTimePairValue('stageCompletedDate','stageCompletedTime','完成时间',!previous?.completed) : null;
        plannedValue = stagePlanValue(stageDateTimePairValue('stagePlannedAt','stagePlannedTime','计划时间'),previous);
    } catch(error) {
        toast(error.message,'warning');
        return false;
    }
    const data = {
        completed,
        planned_at: plannedValue,
        skipped: isSkipped,
        notes: document.getElementById('stageNotes').value,
    };
    if (editor?.recordVersion !== undefined) data.record_version = editor.recordVersion;
    if (!isSkipped) {
        data.completed_date = completedValue?.slice(0,10) || null;
        data.completed_at = completedValue?.includes('T') ? completedValue : null;
    }
    if (stageHasModule(editingStageKey, 'responsible_person', currentProject)) {
        const el = document.getElementById('stageResponsiblePerson');
        if (el) data.responsible_person = el.value;
    }
    for (const [id, field] of [['stageOpeningLocation', 'opening_location'], ['stageEvaluationLocation', 'evaluation_location'], ['stagePublicationUrl', 'publication_url']]) {
        const el = document.getElementById(id);
        if (el) data[field] = el.value.trim();
    }
    const fields=[...(document.querySelectorAll?.('#onlineBiddingInline input,#onlineBiddingInline select,[data-online-review] input,[data-online-review] select') || [])].map(el=>[el.id,el.value]);
    const signature=JSON.stringify([pid,key,onlineDraft,data,fields]);
    const active=saveStageFromSlide.active;
    if(active) {
        if(active.editor===editor && active.signature===signature)return active.promise;
        const saved = await active.promise;
        if((active.editor===editor && !saved) || currentProject?.id!==pid || editingStageKey!==key || editor!==document.querySelector?.('#slideBody .stage-editor'))return false;
        return saveStageFromSlide({onlineDraft});
    }
    const job={signature,editor};
    saveStageFromSlide.active=job;
    job.promise=(async()=>{
        try {
            const stage=currentProject.stages.find(stage=>stage.key===key);
            if(!onlineDraft && stage.completed && !data.completed && !data.skipped && typeof onlineBiddingStageKind==='function' && onlineBiddingStageKind(stage,currentProject)==='quotation') {
                return await reopenOnlineBiddingInline(data);
            }
            if(!onlineDraft && data.completed && !data.skipped && typeof onlineBiddingStageKind==='function' && onlineBiddingStageKind(stage,currentProject)==='quotation') {
                const confirmed=await confirmOnlineBiddingInline(data);
                if(!confirmed){const toggle=document.getElementById('stageCompleted');if(toggle && currentProject?.id===pid && editingStageKey===key)toggle.checked=!!stage.completed;}
                return confirmed;
            }
            if(typeof saveOnlineBiddingInline === 'function') await saveOnlineBiddingInline(data,{draft:onlineDraft});
            const result = await api('PUT', `/api/projects/${pid}/stages/${stageApiSegment(key)}`, data);
            const saved = result?.stages?.find(row => row.key === key);
            const target = currentProject?.id === pid ? currentProject.stages.find(row => row.key === key) : null;
            if (saved && target) {
                if (editingStageKey === key) Object.assign(target, saved);
                // api() may have already merged the saved value into the model.
                if ('opening_location' in data && typeof saved.opening_location === 'string') {
                    refreshBoardStageSummary(target, currentProject);
                }
            }
            if (currentProject?.id===pid && editingStageKey===key) {
                if(currentProject.electronic_tender && result?.record_version)currentProject.electronic_tender.record_version=result.record_version;
                if(typeof adoptElectronicOwnStageVersion==='function')adoptElectronicOwnStageVersion(pid,result?.record_version);
                if (saved?.record_version !== undefined && editor && editor === document.querySelector?.('#slideBody .stage-editor')) editor.recordVersion = saved.record_version;
                if(typeof refreshElectronicCutoffAfterStageSave==='function')await refreshElectronicCutoffAfterStageSave(currentProject,key);
            }
            return true;
        } catch(e) {
            if (currentProject?.id === pid && editingStageKey === key) {
                const saved = currentProject.stages.find(stage => stage.key === key);
                const completion = stageTimestampParts(saved?.completed_at || saved?.completed_date || '');
                const toggle = document.getElementById('stageCompleted');
                if (toggle) toggle.checked = !!saved?.completed;
                const skipped = document.getElementById('stageSkipped');
                if (skipped) skipped.checked = !!saved?.skipped;
                const date = document.getElementById('stageCompletedDate'), time = document.getElementById('stageCompletedTime');
                if (date) date.value = completion.date;
                if (time) time.value = completion.time;
                const label = document.getElementById('stageCompletedLabel');
                if (label && window.PMIcons?.label) window.PMIcons.label(label, saved?.completed ? '✅ 已完成' : '⏳ 待办');
                showStageSaveError(e, pid, key);
            } else toast('❌ ' + e.message, 'error');
            return false;
        }
    })();
    try{return await job.promise;}finally{if(saveStageFromSlide.active===job)saveStageFromSlide.active=null;}
}

function showStageSaveError(error, pid, key) {
    const editor = document.querySelector('#slideBody .stage-editor');
    if (!editor) return;
    let host = document.getElementById('stageSaveError');
    if (!host) {host = document.createElement('div');host.id = 'stageSaveError';editor.prepend(host);}
    host.setAttribute('role', 'alert');
    host.tabIndex = -1;
    host.focus({preventScroll:true});
    host.scrollIntoView?.({block:'nearest',behavior:'auto'});
    const pending = error.details?.pending_checklist;
    host.innerHTML = `<strong>阶段未确认保存</strong><p>${escHtml(error.message)}</p>${Array.isArray(pending) ? `<ul>${pending.map(title => `<li>${escHtml(title)}</li>`).join('')}</ul>` : ''}<p>备注和计划草稿保留在表单中；完成状态已恢复至上次读取值。</p><button type="button" class="btn btn-secondary btn-sm">重新加载最新</button>`;
    host.querySelector('button').onclick = async () => {
        if (!await confirmDialog('重新加载阶段', '将载入最新状态。当前表单草稿会保留为可复制文本，供核对后继续编辑。')) return;
        if (currentProject?.id !== pid || editingStageKey !== key) return;
        const draft = [...editor.querySelectorAll('input,textarea,select')].filter(el => el.id)
            .map(el => `${el.closest('label')?.textContent.trim() || el.id}：${el.type === 'checkbox' ? el.checked : el.value}`).join('\n');
        try {
            const latest = await api('GET', `/api/projects/${pid}`);
            if (currentProject?.id !== pid || editingStageKey !== key) return;
            currentProject = storeProjectDetail(latest);
            openStageSlide(key);
            const details = document.createElement('details');
            details.className = 'stage-preserved-draft';
            details.innerHTML = '<summary>查看重新加载前的未保存草稿（可复制）</summary><textarea readonly aria-label="重新加载前的未保存草稿" rows="6"></textarea>';
            details.querySelector('textarea').value = draft;
            document.querySelector('#slideBody .stage-editor')?.prepend(details);
        } catch (failure) {toast('最新状态未能载入，草稿继续保留：' + failure.message, 'warning');}
    };
}

// 先确保备注保存完成，再关闭并刷新，避免 GET 与 PUT 竞态导致备注“消失”
async function saveStageAndClose() {
    if(typeof electronicStageKind==='function' && electronicStageKind(currentProject?.stages?.find(s=>s.key===editingStageKey))==='registration' && document.querySelector('[data-electronic-count-save]:not([hidden])'))return saveElectronicRegistration();
    const pid=currentProject?.id, key=editingStageKey;
    if (!await saveStageFromSlide()) return;
    if(currentProject?.id!==pid || editingStageKey!==key)return;
    closeSlide();
    await refreshProject();
}

function toggleSkipStage() {
    const skipped = document.getElementById('stageSkipped').checked;
    document.getElementById('stageCompleted').disabled = skipped;
    document.getElementById('stageCompletedDate').disabled = skipped;
    const completionTime = document.getElementById('stageCompletedTime');
    if (completionTime) completionTime.disabled = skipped;
    const cl = document.getElementById('stageCompletedLabel');
    const sl = document.getElementById('stageSkippedLabel');
    if (cl) window.PMIcons.label(cl, skipped ? '⏳ 待办' : (document.getElementById('stageCompleted').checked ? '✅ 已完成' : '⏳ 待办'));
    if (sl) window.PMIcons.label(sl, skipped ? '⚠️ 已跳过' : '不适用此阶段');
    saveStageFromSlide();
}
function toggleStageCompleted() {
    const cb = document.getElementById('stageCompleted');
    if (cb.disabled) return;
    cb.checked = !cb.checked;
    syncStageCompleted();
}
async function syncStageCompleted() {
    const cb = document.getElementById('stageCompleted');
    const project = currentProject, key = editingStageKey;
    const stage = project?.stages?.find(item => item.key === key);
    if (!cb.checked && stage?.completed && !stage.skipped) {
        cb.disabled = true;
        const accepted = await confirmDialog('撤销阶段完成', `确定撤销“${projectStageDefinition(stage, project).name}”的完成状态？该阶段将恢复为待处理。`, '撤销完成', 'btn-secondary');
        // A different stage may have opened while the confirmation was visible.
        if (document.getElementById('stageCompleted') !== cb || currentProject !== project || editingStageKey !== key) return;
        cb.disabled = false;
        if (!accepted) { cb.checked = true; return; }
    }
    const cl = document.getElementById('stageCompletedLabel');
    if (cl) window.PMIcons.label(cl, cb.checked ? '✅ 已完成' : '⏳ 待办');
    const dateInput = document.getElementById('stageCompletedDate');
    const timeInput = document.getElementById('stageCompletedTime');
    if (cb.checked && !dateInput.value) {
        const now = stageTimestampParts(stageLocalMinuteNow());
        dateInput.value = now.date;
        if (timeInput) timeInput.value = now.time;
    } else if (!cb.checked) {
        dateInput.value = '';
        if (timeInput) timeInput.value = '';
    }
    return saveStageFromSlide();
}
function toggleSkipFromRow() {
    const cb = document.getElementById('stageSkipped');
    cb.checked = !cb.checked;
    syncSkipStage();
}
function syncSkipStage() {
    toggleSkipStage();
}

// ── Save No Deposit toggle ──
function toggleDepositRow() {
    const cb = document.getElementById('infoNoDeposit');
    cb.checked = !cb.checked;
    saveNoDeposit();
}
async function saveNoDeposit() {
    if (!currentProject || saveNoDeposit.busy) return;
    const project = currentProject, control = document.getElementById('infoNoDeposit'), val = control.checked;
    if (val === !!project.no_deposit) return;
    saveNoDeposit.busy = true;
    try {
        const message = val ? '将自动跳过尚未办理的保证金退还阶段，已办理记录保留。' : '仅将系统自动跳过且未被人工改动的退还阶段恢复为待办。已实际完成、人工调整及历史来源不明的阶段保留，请按需核对。';
        if (!await confirmDialog(val ? '设为无需投标保证金' : '恢复保证金模式', message)) {control.checked = !!project.no_deposit;return;}
        control.disabled = true;
        const result = await api('PUT', '/api/projects/' + project.id, {no_deposit: val});
        project.no_deposit = val;
        const transition = result.no_deposit_transition || {};
        toast(val ? '已设为无需保证金' : `已恢复保证金模式，${(transition.restored || []).length} 个自动跳过阶段恢复待办${transition.preserved?.length ? '；人工调整阶段已保留' : ''}`, 'info');
        try {if (currentProject?.id === project.id) await refreshProject();}
        catch (error) {toast('设置已保存，页面刷新失败，请重新读取核对：' + error.message, 'warning');}
    } catch(e) {
        if (control.isConnected) control.checked = !!project.no_deposit;
        toast('❌ ' + e.message, 'error');
    } finally {saveNoDeposit.busy = false;if (control.isConnected) control.disabled = false;}
}

// ── Refresh Project ──
// 安全渲染：单个视图渲染失败不影响其他视图（避免一个 render 抛错中断进度/看板刷新）
function safeRender(name, fn) {
    try { fn(); }
    catch (e) { console.error('[render] ' + name + ' 失败:', e); }
}

async function refreshProject() {
    if (currentProject) {
        const projectId = Number(currentProject.id);
        const navigationVersion = projectNavigationVersion;
        const editVersion = projectEditVersion;
        const result = await requestProjectDetail(projectId);
        if (!result.accepted) return;
        if (Number(currentProject?.id) === projectId
            && navigationVersion === projectNavigationVersion) {
            currentProject = result.project;
            const preserveForm = editVersion !== projectEditVersion || isEditingApplicationForm();
            invalidateProjectTabRenders(preserveForm ? activeProjectTabName() : undefined);
            if (!preserveForm) {
                safeRender('侧边栏', renderSidebar);
                safeRender('顶部进度条', renderProjectTopbar);
                safeRender('当前详情', () => ensureProjectTabRendered(activeProjectTabName()));
            }
        }
    }
    if (typeof invalidateProjectViews === 'function') invalidateProjectViews();
    const dash = document.getElementById('view-dashboard');
    if (dash && dash.classList.contains('active')) {
        loadDashboard({force: true});
    }
}
