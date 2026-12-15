// ── 工程招标标段登记与评审表 ──
function engineeringScopes(project, configuredOnly = false) {
    const configured = new Set((project.engineering_lots || []).map(item=>Number(item.lot_id)||0));
    const lots = (project.lots || []).map(lot => ({
        key: Number(lot.id),
        name: [lot.lot_number, lot.lot_name].filter(Boolean).join(' · ') || `标段 ${lot.id}`,
    }));
    if (!lots.length) lots.push({key: 0, name: '整体项目'});
    else if (configured.has(0)) lots.push({key: 0, name: '原整体项目'});
    return configuredOnly ? lots.filter(scope=>configured.has(scope.key)) : lots;
}

function engineeringLotEntry(key, page = 'settings', configuredOnly = false) {
    return `<button type="button" class="btn btn-sm btn-secondary" data-engineering-open="${Number(key)||0}" onclick="showEngineeringLot(${Number(key)||0}, '${page}', ${configuredOnly})">工程招标</button>`;
}

function engineeringStageEntry(project) {
    const scopes = engineeringScopes(project,true);
    if (!scopes.length) return '';
    const scope = scopes[0], label = scopes.length === 1 ? scope.name : `${scopes.length} 个标段已登记`;
    return `<div class="engineering-stage-entry"><span>${escHtml(label)}</span>${engineeringLotEntry(scope.key, 'bidders', true)}</div>`;
}

const engEligibility = {valid:'有效投标', invalid:'无效投标', pending:'有效性待核'};
function engText(value) { return escHtml(String(value ?? '')); }

function engField(key, label, value, options = {}) {
    const {row, unit, limit, wide, numeric, area} = options;
    const bidder = row !== undefined;
    const id = `eng-${bidder ? Number(row)+'-' : ''}${key}`;
    const attrs = `id="${id}" data-eng-${bidder ? 'bid' : 'setting'}="${key}"${limit ? ` maxlength="${limit}"` : ''}${numeric ? ` inputmode="${numeric}"` : ''}`;
    const labelContent = key === 'quote' && bidder ? `<span data-eng-quote-label>${label}</span>` : label;
    const control = area
        ? `<textarea ${attrs} rows="2">${engText(value)}</textarea>`
        : `<input type="text" ${attrs} value="${engText(value)}" autocomplete="off">`;
    return `<div class="eng-field${wide?' eng-wide':''}"><label for="${id}">${labelContent}</label>${unit ? `<div class="eng-unit">${control}<span aria-hidden="true"${key==='quote'?' data-eng-quote-unit':''}>${unit}</span></div>` : control}</div>`;
}

function engineeringSettingsHtml(state) {
    const s = state.settings;
    const pricingOptions = [['amount','金额（元）'],['reduction','下浮率（%）'],['rate','费率（%）']].map(([value,label]) =>
        `<option value="${value}"${s.pricing===value?' selected':''}>${label}</option>`).join('');
    const hasQuotes = state.bidders.some(b => b.quote != null && b.quote !== '');
    return `<fieldset class="eng-fields" data-eng-settings><legend class="sr-only">标段要求</legend>
        <div class="eng-section-heading"><h4>招标要求</h4></div>
        <div class="eng-grid">
            ${engField('location','建设地点',s.location,{limit:500})}
            ${engField('days','计划工期（天）',s.days,{unit:'天',numeric:'numeric',limit:5})}
            ${engField('scope','招标范围',s.scope,{limit:4000,wide:true,area:true})}
            ${engField('quality','质量要求',s.quality,{limit:1000})}
            ${engField('document_ref','招标文件依据',s.document_ref,{limit:1000})}
        </div>
        <div class="eng-section-heading eng-subsection"><h4>报价与推荐方式</h4></div>
        <div class="eng-grid">
            ${engField('ceiling','最高投标限价（元）',s.ceiling,{unit:'元',numeric:'decimal'})}
            <div class="eng-field"><label for="eng-pricing">计价方式</label><select id="eng-pricing" data-eng-setting="pricing" ${hasQuotes?'disabled aria-describedby="engPricingHint"':''}>${pricingOptions}</select>
                ${hasQuotes?'<small id="engPricingHint">更改单位前，须先按原单位清空投标报价并保存。</small>':''}</div>
        </div>
        <label class="eng-check" for="eng-ranked"><input type="checkbox" id="eng-ranked" data-eng-setting="ranked" ${s.ranked?'checked':''}><span>公示候选人排名</span></label>
        <p class="eng-hint">勾选后需逐一填写推荐名次。取消勾选后，保存时将按不排序公示。</p>
    </fieldset>`;
}

function engineeringBidderHtml(b, state, open) {
    const id = Number(b.registration_id), terms = tenderPriceTerms(state.settings.pricing);
    const eligibility = engEligibility[b.eligibility] || engEligibility.pending;
    const row = {row:id}, hasRank = state.settings.ranked && b.candidate;
    return `<details class="eng-bidder" data-eng-row="${id}"${open?' open':''}>
        <summary><span class="eng-bid-name">${engText(b.name)}</span><span class="eng-eligibility" data-validity="${engText(b.eligibility)}">${eligibility}</span>
            <span class="eng-bid-summary" data-eng-bid-summary></span></summary>
        <fieldset class="eng-fields eng-response"><legend class="sr-only">${engText(b.name)}投标响应</legend>
            <div class="eng-grid">
                ${engField('quote',`${terms.label}（${terms.unit}）`,b.quote,{...row,unit:terms.unit,numeric:'decimal'})}
                ${engField('offered_days','承诺工期（天）',b.offered_days,{...row,unit:'天',numeric:'numeric',limit:5})}
                ${engField('manager','项目负责人',b.manager,{...row,limit:120})}
                ${engField('certificate','负责人证书及编号',b.certificate,{...row,limit:160})}
                ${engField('offered_quality','承诺质量',b.offered_quality,{...row,limit:1000})}
                ${engField('source','核对依据或资料来源',b.source,{...row,limit:1000})}
            </div>
            <div class="eng-recommend">
                <label class="eng-check" for="eng-${id}-candidate"><input id="eng-${id}-candidate" type="checkbox" data-eng-bid="candidate"${b.candidate?' checked':''}${b.eligibility==='invalid'&&!b.candidate?' disabled':''}><span>推荐为中标候选人</span></label>
                <div class="eng-field eng-rank"${hasRank?'':' hidden'}><label for="eng-${id}-rank">推荐名次</label><input id="eng-${id}-rank" data-eng-bid="rank" type="text" inputmode="numeric" maxlength="5" value="${engText(b.rank)}"${hasRank?'':' disabled'}></div>
            </div>
        </fieldset>
    </details>`;
}

function engineeringBiddersHtml(state, openRows) {
    const rows = state.bidders.map((b,i) => engineeringBidderHtml(b,state,openRows ? openRows.has(String(b.registration_id)) : i===0)).join('');
    const waiting = state.electronic ? '请在开标阶段登记解密后的投标人。' : '请先在供应商报名中登记本标段投标人。';
    return `<div class="eng-section-heading"><h4>投标人与候选人</h4><span data-eng-roster-count></span></div>
        ${state.opening_locked?'<p class="eng-notice">电子标报名有效性确认后，可登记投标响应及候选人。</p>':''}
        ${rows ? `<p class="eng-hint">有效性取自实际参与名单。待核投标人进入候选名单时，导出表会标明待核。</p>${rows}` : `<p class="eng-empty">本标段暂无投标人。${waiting}</p>`}`;
}

function engBrowserFilename(response, fallback) {
    const encoded = (response.headers.get('Content-Disposition') || '').match(/filename\*=UTF-8''([^;]+)/i);
    let name = fallback;
    if (encoded) { try { name = decodeURIComponent(encoded[1]); } catch (_) { /* Use the scope label. */ } }
    const stem = name.replace(/\.xlsx$/i,'').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/^[.\s]+|[.\s]+$/g,'').slice(0,175);
    return `${stem || '工程招标公示核对表'}.xlsx`;
}

async function exportEngineeringLot(url, state) {
    const version = {revision:state.revision, roster_token:state.roster_token};
    if (isDesktopApp() && !(typeof applicationAccessMode !== 'undefined' && applicationAccessMode === 'read_only')) {
        const saved = await api('POST',`${url}/export?save=1`,version);
        if (!saved?.path) throw new Error('未收到保存路径，请核对文件保存位置。');
        return `已保存至 ${saved.path}`;
    }
    const response = await localFetch(`${url}/export?${new URLSearchParams(version)}`);
    if (!response.ok) {
        const info = await response.json().catch(()=>({}));
        const error = new Error(info.error || '下载失败，请重试。');
        error.status = response.status;
        throw error;
    }
    const file = await response.blob(), objectUrl = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = engBrowserFilename(response,`${state.project_number || state.project_name || ''}-${state.lot_name || '整体项目'}-工程招标公示核对表.xlsx`);
    document.body.append(link);
    try { link.click(); } finally { link.remove(); setTimeout(()=>URL.revokeObjectURL(objectUrl),1500); }
    return '已交给浏览器下载。';
}

function engineeringValidation(fields, bidders, ranked) {
    const errors = {}, ranks = new Map();
    function check(field, condition, message) {
        if (field && !condition) errors[field.id] = message;
    }
    function days(field) {
        const value = field.value.trim();
        check(field, !value || (/^\d+$/.test(value) && Number(value)>=1 && Number(value)<=99999), '工期请填 1 至 99999 的整天数。');
    }
    function price(field, percentage) {
        const value = field.value.trim();
        const valid = percentage ? /^\d+(?:\.\d{1,6})?$/.test(value) && Number(value)<=100 : /^\d+(?:\.\d{1,2})?$/.test(value) && Number(value)<=999999999999.99;
        check(field, !value || valid, percentage ? '百分比请填 0 至 100，最多六位小数。' : '金额请填 0 至 999999999999.99 元，最多两位小数。');
    }
    days(fields.days);
    price(fields.ceiling,false);
    for (const row of bidders) {
        days(row.offered_days);
        price(row.quote,fields.pricing.value!=='amount');
        if (row.candidate.checked && row.eligibility==='invalid') check(row.candidate,false,'无效投标人不能推荐为候选人。');
        if (!ranked || !row.candidate.checked) continue;
        const number = Number(row.rank.value.trim());
        check(row.rank, /^\d+$/.test(row.rank.value.trim()) && number>=1 && number<=99999, '请为候选人填写 1 至 99999 的整数名次。');
        if (errors[row.rank.id]) continue;
        if (ranks.has(number)) {
            check(ranks.get(number),false,`第 ${number} 名重复，请核对候选人排名。`);
            check(row.rank,false,`第 ${number} 名重复，请核对候选人排名。`);
        } else ranks.set(number,row.rank);
    }
    return errors;
}

async function showEngineeringLot(initialKey = 0, initialPage = 'settings', configuredOnly = false) {
    const project = currentProject;
    if (!project) return;
    const scopes = engineeringScopes(project,configuredOnly);
    if (!scopes.length) return;
    let key = scopes.some(s=>s.key===Number(initialKey)) ? Number(initialKey) : scopes[0].key;
    let page = initialPage==='bidders'?'bidders':'settings', state = null, busy = '', conflict = false;
    let fields = {}, bidders = [];
    const changed = new Set();
    const scopeName = id => scopes.find(s=>s.key===id)?.name || '整体项目';
    const url = id => `/api/projects/${Number(project.id)}/engineering-lots/${id}`;
    const permit = permission => typeof hasAccountPermission !== 'function' || hasAccountPermission(permission);
    const restricted = () => typeof applicationAccessMode !== 'undefined' && ['read_only','blocked'].includes(applicationAccessMode);
    const readOnly = () => state?.read_only || project.is_terminated || !permit('edit_projects') || restricted();
    const options = scopes.map(scope=>`<option value="${scope.key}"${scope.key===key?' selected':''}>${engText(scope.name)}</option>`).join('');
    const title = [project.number,project.name].filter(Boolean).join(' · ');
    const html = `<div id="engineeringLotDialog">
        <div class="eng-context"><div class="eng-project">${engText(title)}</div>
            <div class="eng-field"><label for="engineeringLotScope">当前办理范围</label><select id="engineeringLotScope">${options}</select></div></div>
        <p id="engineeringReadOnly" class="eng-notice" hidden></p>
        <p id="engineeringCheckNotice" class="eng-hint" hidden></p>
        <div class="eng-tabs" role="tablist" aria-label="工程招标资料">
            <button type="button" id="eng-tab-settings" role="tab" aria-controls="eng-panel-settings" data-eng-page="settings">标段要求</button>
            <button type="button" id="eng-tab-bidders" role="tab" aria-controls="eng-panel-bidders" data-eng-page="bidders">投标与评审</button>
        </div>
        <div id="eng-panel-settings" role="tabpanel" aria-labelledby="eng-tab-settings"></div>
        <div id="eng-panel-bidders" role="tabpanel" aria-labelledby="eng-tab-bidders" hidden></div>
    </div>`;
    function discard(title) {
        return !changed.size || confirmDialog(title,`${scopeName(key)}有未保存的修改。放弃后将以已保存记录为准。`,'放弃修改','btn-danger');
    }
    showModal('工程招标',html,null,{wide:true,beforeClose:()=>!['save','export'].includes(busy) && discard('离开工程招标')});
    const root = document.getElementById('engineeringLotDialog'), footer = document.getElementById('modalFooter');
    const live = () => root.isConnected && Number(currentProject?.id)===Number(project.id);
    const scopeSelect = root.querySelector('#engineeringLotScope');
    footer.style.display='flex';
    footer.innerHTML=`<div class="eng-footer">
        <p id="engineeringLotStatus" role="status" aria-live="polite"></p><div class="eng-actions">
        <button type="button" class="btn btn-secondary btn-sm" id="engineeringLotReload" hidden>重新读取</button>
        <button type="button" class="btn btn-secondary" id="engineeringLotExport" data-account-permission="export_data">导出公示核对表</button>
        <button type="button" class="btn btn-secondary" id="engineeringLotClose">关闭</button>
        <button type="button" class="btn btn-primary" id="engineeringLotSave" data-account-permission="edit_projects">保存标段</button>
        </div></div>`;
    const saveButton = footer.querySelector('#engineeringLotSave'), exportButton = footer.querySelector('#engineeringLotExport');
    const reload = footer.querySelector('#engineeringLotReload'), feedback = footer.querySelector('#engineeringLotStatus');
    const tabs = [...root.querySelectorAll('[data-eng-page]')];
    function status(value, error = false) {
        feedback.classList.toggle('eng-error',error);
        if (feedback.textContent!==value) feedback.textContent=value;
    }
    function exportRestriction() {
        if (!permit('export_data')) return '当前账号没有导出权限';
        if (changed.size) return '请先保存修改，再导出当前标段公示核对表';
        if (state?.stale_validity) return '请先在开标或评标阶段重新确认实际参与名单';
        if (state?.needs_review || conflict) return '需要重新核对当前名单、有效性和报价';
        return state?.bidders?.some(b=>b.candidate)?'':'请先在投标与评审中推荐候选人并保存';
    }
    function syncControls() {
        const locked = Boolean(busy), exportReason = exportRestriction();
        scopeSelect.disabled=locked;
        root.querySelectorAll('[role="tabpanel"]').forEach(panel=>panel.inert=locked);
        root.setAttribute('aria-busy',String(locked));
        tabs.forEach(tab=>tab.disabled=locked || !state);
        saveButton.hidden=Boolean(state && readOnly());
        saveButton.disabled=locked || !state || readOnly() || (!changed.size && !state.needs_review && Number(state.revision)>0);
        const saveLabel=busy==='save'?'保存中…':state?.needs_review?'核对并保存':'保存标段';
        if (saveButton.textContent!==saveLabel) saveButton.textContent=saveLabel;
        exportButton.disabled=locked || !state || Boolean(exportReason);
        exportButton.title=exportReason || '导出当前标段的 Excel 公示核对表';
        footer.querySelector('#engineeringLotClose').disabled=['save','export'].includes(busy);
        reload.hidden=!conflict;
        reload.disabled=locked;
    }
    function setPage(next, focus = false) {
        page=next;
        for (const tab of tabs) {
            const active=tab.dataset.engPage===page;
            tab.setAttribute('aria-selected',String(active));
            tab.tabIndex=active?0:-1;
            root.querySelector('#'+tab.getAttribute('aria-controls')).hidden=!active;
            if (active && focus) tab.focus({preventScroll:true});
        }
    }
    function updateSummary(row) {
        const selected=row.candidate.checked, ranked=fields.ranked.checked && selected;
        row.rank.closest('.eng-rank').hidden=!ranked;
        row.rank.disabled=!ranked;
        row.candidate.disabled=row.eligibility==='invalid' && !selected;
        const terms=tenderPriceTerms(fields.pricing.value), value=row.quote.value.trim();
        row.node.querySelector('[data-eng-quote-label]').textContent=`${terms.label}（${terms.unit}）`;
        row.node.querySelector('[data-eng-quote-unit]').textContent=terms.unit;
        const recommendation=selected ? (ranked && row.rank.value.trim() ? `候选第 ${row.rank.value.trim()} 名` : '已推荐') : '';
        row.node.querySelector('[data-eng-bid-summary]').textContent=[value ? value+terms.unit : '报价待填',recommendation].filter(Boolean).join(' · ');
    }
    function updateCount() {
        root.querySelector('[data-eng-roster-count]').textContent=`${bidders.length} 家投标 · 已推荐 ${bidders.filter(row=>row.candidate.checked).length} 家`;
    }
    const valueOf = el => el.type==='checkbox'?el.checked:el.value.trim();
    function render(next, openRows) {
        window.PMForms?.clearErrors(root);
        state=next;
        changed.clear();
        conflict=false;
        const notice=root.querySelector('#engineeringReadOnly');
        notice.hidden=!readOnly();
        notice.textContent=state.read_only_reason || (project.is_terminated?'项目已关闭，工程登记只读。':'当前为只读查看。');
        const review=root.querySelector('#engineeringCheckNotice');
        review.textContent=state.stale_validity?'实际参与名单已有变动。请在开标或评标阶段重新确认名单，再核对本标段。'
            :state.needs_review?'投标名单、有效性或报价已有更新。请在“投标与评审”核对后保存，再导出公示核对表。'
            :!state.bidders.some(b=>b.candidate)?'当前标段还没有已保存的候选人。推荐候选人并保存后可导出公示核对表。':'';
        review.hidden=!review.textContent;
        root.querySelector('#eng-panel-settings').innerHTML=engineeringSettingsHtml(state);
        root.querySelector('#eng-panel-bidders').innerHTML=engineeringBiddersHtml(state,openRows);
        const controls=(host,selector,attr)=>Object.fromEntries([...host.querySelectorAll(selector)].map(el=>[el.dataset[attr],el]));
        fields=controls(root,'[data-eng-setting]','engSetting');
        const rows = new Map(state.bidders.map(b=>[String(b.registration_id),b]));
        bidders=[...root.querySelectorAll('[data-eng-row]')].map(node=>({
            node, id:Number(node.dataset.engRow),eligibility:rows.get(node.dataset.engRow).eligibility,
            ...controls(node,'[data-eng-bid]','engBid'),
        }));
        for(const field of root.querySelectorAll('[data-eng-setting],[data-eng-bid]')) field.engSaved=valueOf(field);
        root.querySelector('[data-eng-settings]').disabled=Boolean(readOnly());
        for(const row of bidders) {
            row.node.querySelector('fieldset').disabled=Boolean(readOnly() || state.opening_locked);
            updateSummary(row);
        }
        updateCount();
        setPage(page);
    }
    async function load(id) {
        if (busy) return;
        busy='load';syncControls();status(`正在读取${scopeName(id)}…`);
        try {
            const next=await api('GET',url(id));
            if (!live()) return;
            key=id;scopeSelect.value=String(key);
            render(next);
            document.getElementById('modalBody').scrollTop=0;
            status('');
        } catch(error) {
            if (live()) {scopeSelect.value=String(key);conflict=true;status(`读取失败。${error.message}`,true);}
        } finally {
            busy='';if(live())syncControls();
        }
    }
    function changedField(event) {
        const el=event.target;
        if (!state || busy || readOnly() || !el.matches('[data-eng-setting],[data-eng-bid]')) return;
        const wasDirty=changed.size>0;
        if (valueOf(el)===el.engSaved) changed.delete(el); else changed.add(el);
        if (el===fields.pricing || el===fields.ranked) bidders.forEach(updateSummary);
        if (el.matches('[data-eng-bid="candidate"],[data-eng-bid="quote"],[data-eng-bid="rank"]')) {
            const row=bidders.find(row=>row.node===el.closest('[data-eng-row]'));
            if(row)updateSummary(row);
            if(el.dataset.engBid==='candidate')updateCount();
        }
        if (!conflict) status(changed.size?'有未保存的修改':'');
        if (wasDirty!==Boolean(changed.size)) syncControls();
    }
    function payload() {
        const settings=Object.fromEntries(Object.entries(fields).map(([key,el])=>[key,valueOf(el)]));
        const entries=bidders.map(row=>({
            registration_id:row.id,quote:valueOf(row.quote),manager:valueOf(row.manager),certificate:valueOf(row.certificate),
            offered_days:valueOf(row.offered_days),offered_quality:valueOf(row.offered_quality),source:valueOf(row.source),
            candidate:row.candidate.checked,rank:settings.ranked && row.candidate.checked ? Number(row.rank.value) : null,
        }));
        return {revision:state.revision,roster_token:state.roster_token,settings,bidders:entries};
    }
    async function save() {
        if (!live() || busy || !state || readOnly() || saveButton.disabled) return;
        const errors=engineeringValidation(fields,bidders,fields.ranked.checked);
        const first=root.ownerDocument.getElementById(Object.keys(errors)[0] || '');
        window.PMForms?.clearErrors(root);
        if (first) {
            setPage(first.closest('[data-eng-row]')?'bidders':'settings');
            window.PMForms?.showErrors(root,errors);
            status(errors[first.id],true);
            return;
        }
        busy='save';syncControls();status('正在保存标段…');
        try {
            const next=await api('PUT',url(key),payload());
            if (!live()) return;
            const openRows=new Set([...root.querySelectorAll('[data-eng-row][open]')].map(node=>node.dataset.engRow));
            render(next,openRows);
            const p=currentProject;
            if (Number(next.revision)>0) {
                p.engineering_lots=[...(p.engineering_lots||[]).filter(item=>(Number(item.lot_id)||0)!==key),{lot_id:next.lot_id,pricing:next.settings.pricing}];
            }
            if (next.electronic && Number(next.revision)>0 && typeof syncEngineeringOpening === 'function') await syncEngineeringOpening(p);
            if(live())status(Number(next.revision)>0?`${scopeName(key)}已保存。`:'尚无登记内容。');
        } catch(error) {
            if (live()) {conflict=error.status===409;status(`保存失败，修改已保留。${error.message}`,true);}
        } finally {
            busy='';if(live())syncControls();
        }
    }
    async function exportLot() {
        if (!live() || busy || !state || exportButton.disabled || exportRestriction()) return;
        busy='export';syncControls();status('正在生成公示核对表…');
        try {const message=await exportEngineeringLot(url(key),state);if(live())status(message);}
        catch(error) {if(live()){conflict=error.status===409;status(`导出失败。${error.message}`,true);}}
        finally {busy='';if(live())syncControls();}
    }
    tabs.forEach((tab,index)=>{
        tab.onclick=()=>setPage(tab.dataset.engPage);
        tab.onkeydown=event=>{
            if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
            event.preventDefault();
            const next=event.key==='Home'?0:event.key==='End'?tabs.length-1:1-index;
            setPage(tabs[next].dataset.engPage,true);
        };
    });
    scopeSelect.onchange=async()=>{
        const id=Number(scopeSelect.value);
        scopeSelect.value=String(key);
        if (id===key || busy || !scopes.some(s=>s.key===id)) return;
        if (await discard('切换办理范围') && live()) await load(id);
    };
    reload.onclick=async()=>{if (!busy && await discard('重新读取当前标段') && live()) await load(key);};
    saveButton.onclick=save;
    exportButton.onclick=exportLot;
    footer.querySelector('#engineeringLotClose').onclick=closeModal;
    root.addEventListener('input',changedField);
    root.addEventListener('change',changedField);
    setPage(page);
    await load(key);
    if (live() && document.activeElement===document.body) scopeSelect.focus({preventScroll:true});
}
