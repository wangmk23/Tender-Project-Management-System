'use strict';
const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const {JSDOM}=require(process.env.PM_JSDOM_MODULE||'jsdom');

test('opening a cached refund stage refreshes the ledger without replacing a draft or another project',async()=>{
    const {c,dom}=setup();
    const doc=dom.window.document;
    doc.querySelector('main').innerHTML='<aside id="slidePanel" class="open"><div class="stage-editor"><textarea></textarea><div data-refund-feedback></div><div data-refund-ledger>旧台账</div><div data-refund-roster></div></div></aside>';
    const editor=doc.querySelector('.stage-editor'), draft=editor.querySelector('textarea');
    const old=c.currentProject;
    const fresh=JSON.parse(JSON.stringify(old.tender_guarantee));
    fresh.revision++;
    fresh.items[0].supplier_name='更新后可核对的供应商';
    let resolve;
    c.api=()=>new Promise(r=>{resolve=r;});
    const pending=c.refreshRefundStageLedger(old,old.stages[0],editor);
    draft.value='正在编辑的备注';
    c.currentProject={...old};
    resolve(fresh);
    await pending;
    assert.equal(c.currentProject.tender_guarantee.revision,fresh.revision);
    assert.match(editor.querySelector('[data-refund-ledger]').textContent,/更新后可核对的供应商/);
    assert.equal(editor.querySelector('textarea'),draft);
    assert.equal(draft.value,'正在编辑的备注');
    const second=c.refreshRefundStageLedger(c.currentProject,old.stages[0],editor);
    c.currentProject={id:99};
    resolve({...fresh,revision:fresh.revision+1,items:[]});
    await second;
    assert.equal(c.currentProject.tender_guarantee,undefined);
    assert.match(editor.querySelector('[data-refund-ledger]').textContent,/更新后可核对的供应商/);
    dom.window.close();
});
function setup(){const dom=new JSDOM('<main></main>'), calls=[];const ledger={revision:2,data:{confirmed:true,records:[{registration_id:1,participation:'submitted',validity:'valid',deposit_status:'paid',deposit_amount:'100',refunded_amount:'30',handling:'hold',handling_reason:'待核对',review_at:'2026-10-20'}],rules:[{id:'keep',enabled:false}]},policy:{strict_results:true},items:[{registration_id:1,supplier_name:'<img src=x>',balance:'70.00',deadline:'2026-10-21T17:00',status:'hold',basis:'待核对'}]};const c=vm.createContext({document:dom.window.document,currentProject:{id:9,registrations:[{id:1,company_name:'<img src=x>',lot_id:2},{id:3,company_name:'其他',lot_id:null}],lots:[{id:2,lot_name:'采购包二'}],stages:[{key:'contract',name:'委托协议'}],tender_guarantee:ledger},editingStageKey:'open',escHtml:x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;'),api:async(method,url,body)=>{calls.push({method,url,body});return ledger;},showModal:(title,html,save)=>{dom.window.document.querySelector('main').innerHTML=html;c.save=save;},toast:()=>{},closeModal:()=>{},refreshProject:async()=>{},openStageSlide:()=>{},confirmDialog:async()=>true});const file=__dirname+'/../source/frontend/18-tender-guarantee.js';if(fs.existsSync(file))vm.runInContext(fs.readFileSync(file,'utf8'),c);return {c,dom,calls};}
test('strict results require confirmed submitted valid exact same lot; history keeps choices',()=>{const {c}=setup();assert.equal(typeof c.tenderEligibleRegistration,'function');assert.equal(c.tenderEligibleRegistration(c.currentProject,c.currentProject.registrations[0],2),true);assert.equal(c.tenderEligibleRegistration(c.currentProject,c.currentProject.registrations[0],null),false);c.currentProject.tender_guarantee.data.stale=true;assert.equal(c.tenderEligibleRegistration(c.currentProject,c.currentProject.registrations[0],2),false);c.currentProject.tender_guarantee.policy.strict_results=false;assert.equal(c.tenderEligibleRegistration(c.currentProject,c.currentProject.registrations[0],2),true);});

test('nonwinner tab excludes winner cards and has independent count',()=>{const {c,dom}=setup();c.currentProject.tender_guarantee.items=[{registration_id:1,supplier_name:'Winner fixture',scope:'winner',balance:'100',status:'review'},{registration_id:3,supplier_name:'Nonwinner fixture',scope:'nonwinner',balance:'200',status:'review'}];c.tgGuaranteeScope='nonwinner';dom.window.document.querySelector('main').innerHTML=c.renderGuaranteeSection(c.currentProject);const cards=dom.window.document.querySelectorAll('.tg-deadline-card');assert.equal(cards.length,1);assert.match(cards[0].textContent,/Nonwinner fixture/);assert.doesNotMatch(cards[0].textContent,/Winner fixture/);});

test('payment prefills manual amount and full refund clears only remaining liability',async()=>{const {c,dom,calls}=setup();c.currentProject.tender_guarantee.data.amounts=[{lot_id:null,amount:'30000.00'}];await c.showGuaranteePaymentForm(3);assert.equal(dom.window.document.getElementById('tgDepositAmount').value,'30000.00');assert.equal(dom.window.document.getElementById('tgDepositAmount').type,'text');assert.equal(dom.window.document.getElementById('tgDepositStatus').value,'unknown');await c.showGuaranteeRefundForm(1);assert.equal(dom.window.document.querySelector('#tgRefundAmount'),null);assert.match(dom.window.document.body.textContent,/全额退还/);await c.save();const row=calls.find(x=>x.method==='PUT').body.data.records[0];assert.equal(row.refunded_amount,'100.00');assert.equal(row.handling,'hold');});

test('participation form keeps advanced refund fields out of normal flow',async()=>{const {c,dom}=setup();await c.showTenderSupplierForm(1);assert.ok(dom.window.document.getElementById('tgParticipation'));assert.equal(dom.window.document.getElementById('tgManualBasis'),null);assert.equal(dom.window.document.getElementById('tgAuditReason'),null);});

test('no submitted documents means validity is inapplicable, not an outstanding confirmation',async()=>{const {c,dom,calls}=setup();await c.showTenderSupplierForm(1);const d=dom.window.document,participation=d.getElementById('tgParticipation'),validity=d.getElementById('tgValidity');assert.equal(validity.closest('.form-group').hidden,false);participation.value='absent';participation.dispatchEvent(new dom.window.Event('change'));assert.equal(validity.closest('.form-group').hidden,true);assert.equal(validity.disabled,true);d.getElementById('tgReason').value='未到场且未递交文件';await c.save();const saved=calls.find(x=>x.method==='PUT').body.data.records[0];assert.equal(saved.validity,'pending');assert.equal(saved.participation,'absent');participation.value='submitted';participation.dispatchEvent(new dom.window.Event('change'));assert.equal(validity.disabled,false);assert.equal(validity.value,'pending');});

test('nonparticipating roster rows do not show validity waiting badges or alter saved records',()=>{const {c,dom}=setup();const row=c.currentProject.tender_guarantee.data.records[0];row.participation='absent';row.validity='pending';row.reason='未交文件';const before=JSON.stringify(row);dom.window.document.querySelector('main').innerHTML=c.renderParticipationSection(c.currentProject,{});const first=dom.window.document.querySelector('.tg-roster-row');assert.equal(first.querySelectorAll('.tg-status').length,1);assert.equal(JSON.stringify(row),before);});

test('no-deposit roster keeps participation only and preserves access to outstanding historic cash',()=>{const {c,dom}=setup();c.currentProject.no_deposit=true;dom.window.document.querySelector('main').innerHTML=c.renderParticipationSection(c.currentProject,{});const text=dom.window.document.querySelector('main').textContent;assert.doesNotMatch(text,/登记缴款|保证金金额|缴纳情况待确认/);assert.match(text,/核对参与/);assert.match(text,/历史缴款待退/);assert.ok(dom.window.document.querySelector('[onclick="showGuaranteeRefundForm(1)"]'));assert.ok(!dom.window.document.querySelector('[onclick="showGuaranteePaymentForm(3)"]'));});

test('embedded ledger opens forms without a duplicate GET',async()=>{const {c,calls}=setup();await c.showGuaranteeRefundForm(1);assert.equal(calls.filter(x=>x.method==='GET').length,0);});

test('calendar recognizes the real open overlay state and never revives a closed dialog',async()=>{const {c,dom}=setup();const overlay=dom.window.document.createElement('div');overlay.id='modalOverlay';overlay.className='open';dom.window.document.body.append(overlay);c.setInterval=()=>{};c.calendarYear=2026;c.renderProjectDetail=p=>{c.currentProject=p;};let finish;c.requestProjectDetail=()=>new Promise(resolve=>finish=resolve);vm.runInContext(fs.readFileSync(__dirname+'/../source/frontend/19-holiday-calendar.js','utf8'),c);let pending=c.openCalendarGuarantee(9,1,'review');finish({accepted:true,project:c.currentProject});await pending;assert.match(dom.window.document.querySelector('main').textContent,/待核对/);pending=c.openCalendarGuarantee(9,1,'review');overlay.classList.remove('open');finish({accepted:true,project:c.currentProject});await pending;assert.ok(dom.window.document.querySelector('[data-guarantee-request]'));});

test('calendar opens feedback immediately, uses one detail request and ignores dismissed responses',async()=>{const {c,dom,calls}=setup();let finish;c.setInterval=()=>{};c.calendarYear=2026;c.requestProjectDetail=()=>new Promise(resolve=>finish=resolve);c.renderProjectDetail=p=>{c.currentProject=p;};c.projectNavigationVersion=0;c.projectSelectionVersion=0;vm.runInContext(fs.readFileSync(__dirname+'/../source/frontend/19-holiday-calendar.js','utf8'),c);const pending=c.openCalendarGuarantee(9,1,'review');assert.ok(dom.window.document.querySelector('[data-guarantee-request]'));finish({accepted:true,project:c.currentProject});await pending;assert.match(dom.window.document.body.textContent,/待核对/);assert.equal(calls.filter(x=>x.method==='GET').length,0);const cancelled=c.openCalendarGuarantee(9,1,'review');dom.window.document.querySelector('main').innerHTML='';finish({accepted:true,project:c.currentProject});await cancelled;assert.equal(dom.window.document.querySelector('main').textContent,'');});

test('calendar review opens exact supplier even when selectProject returns no value',async()=>{const {c,dom}=setup();c.setInterval=()=>{};c.calendarYear=2026;c.selectProject=async()=>{};c.stageHasModule=()=>false;vm.runInContext(fs.readFileSync(__dirname+'/../source/frontend/19-holiday-calendar.js','utf8'),c);await c.openCalendarGuarantee(9,1,'review');assert.match(dom.window.document.body.textContent,/待核对/);assert.match(dom.window.document.body.textContent,/登记退款/);assert.match(dom.window.document.body.textContent,/暂缓|特殊处理/);assert.equal(dom.window.document.querySelectorAll('img').length,0);});

test('review resolution clears only review state and preserves actual cash',async()=>{const {c,calls}=setup();await c.showGuaranteeResumeForm(1);await c.save();const record=calls.find(x=>x.method==='PUT').body.data.records[0];assert.equal(record.handling,'rule');assert.equal(record.review_at,'');assert.equal(record.deposit_amount,'100');assert.equal(record.refunded_amount,'30');});
test('render cash liability escapes names and keeps held deadline and partial balance',()=>{const {c,dom}=setup();assert.equal(typeof c.renderGuaranteeSection,'function');dom.window.document.querySelector('main').innerHTML=c.renderGuaranteeSection(c.currentProject)+c.renderParticipationSection(c.currentProject,{});assert.equal(dom.window.document.querySelectorAll('img').length,0);assert.match(dom.window.document.body.textContent,/70.00/);assert.match(dom.window.document.body.textContent,/2026-10-21/);assert.match(dom.window.document.body.textContent,/暂缓/);assert.match(dom.window.document.body.textContent,/缴纳情况待确认/);});
test('full refund preserves cash and rules with an automatic reason',async()=>{const {c,calls}=setup();await c.showGuaranteeRefundForm(1);await c.save();const put=calls.find(x=>x.method==='PUT');assert.equal(put.body.revision,2);assert.equal(put.body.reason,'登记保证金全额退款');assert.equal(put.body.data.records[0].refunded_amount,'100.00');assert.equal(put.body.data.records[0].deposit_amount,'100');assert.equal(put.body.data.rules[0].id,'keep');});

test('new insufficient payment defaults to absent but keeps real money',async()=>{const {c,dom,calls}=setup();c.currentProject.tender_guarantee.data.amounts=[{lot_id:null,amount:'10000.00'}];await c.showGuaranteePaymentForm(3);dom.window.document.getElementById('tgDepositStatus').value='paid';dom.window.document.getElementById('tgDepositAmount').value='5000';await c.save();const data=calls.find(x=>x.method==='PUT').body.data,row=data.records.find(x=>x.registration_id===3);assert.equal(row.deposit_amount,'5000');assert.equal(row.participation,'absent');assert.equal(row.validity,'pending');assert.match(row.reason,/不足额/);assert.equal(data.confirmed,false);});

test('historical participation is not rewritten by recording payment',async()=>{const {c,dom,calls}=setup();c.currentProject.tender_guarantee.policy.strict_results=false;c.currentProject.tender_guarantee.data.amounts=[{lot_id:null,amount:'10000.00'}];await c.showGuaranteePaymentForm(3);dom.window.document.getElementById('tgDepositStatus').value='paid';dom.window.document.getElementById('tgDepositAmount').value='5000';await c.save();assert.equal(calls.find(x=>x.method==='PUT').body.data.records.find(x=>x.registration_id===3).participation,'pending');});

test('raising required amount filters eligibility without editing historical data; no-deposit is exempt',()=>{const {c}=setup();const p=c.currentProject;p.tender_guarantee.data.amounts=[{lot_id:2,amount:'200.00'}];assert.equal(c.tenderEligibleRegistration(p,p.registrations[0],2),false);p.no_deposit=true;assert.equal(c.tenderEligibleRegistration(p,p.registrations[0],2),true);});
test('rule modal starts disabled and keeps real stage key and manual alternative visible',async()=>{const {c,dom}=setup();assert.equal(typeof c.showGuaranteeRuleForm,'function');await c.showGuaranteeRuleForm();assert.equal(dom.window.document.getElementById('tgRuleEnabled').checked,false);assert.equal(dom.window.document.querySelector('#tgRuleStage option[value="contract"]').textContent,'委托协议');assert.ok(dom.window.document.getElementById('tgRuleManualStart'));assert.match(dom.window.document.body.textContent,/委托协议/);});

test('reopening a rule edits the same scope and retains other rules and cash',async()=>{
 const {c,dom,calls}=setup();c.currentProject.tender_guarantee.data.rules=[{id:'original',lot_id:null,scope:'nonwinner',enabled:false,start_stage_key:'contract',manual_start_at:'',days:7,day_kind:'calendar',cutoff:'17:00',remind_days:2},{id:'winner-rule',lot_id:null,scope:'winner',enabled:false,days:5}];
 await c.showGuaranteeRuleForm();assert.equal(dom.window.document.getElementById('tgRuleDays').value,'7');
 await c.save();const payload=calls.find(x=>x.method==='PUT').body.data;
 assert.equal(payload.rules.length,2);assert.equal(payload.rules.find(x=>x.scope==='nonwinner').id,'original');assert.equal(payload.records[0].deposit_amount,'100');
});
test('rule manager groups legacy duplicates without silently deleting them',async()=>{
 const {c,dom}=setup();c.currentProject.tender_guarantee.data.rules=[{id:'active',lot_id:null,scope:'nonwinner',enabled:true,days:5,day_kind:'workday'},{id:'old',lot_id:null,scope:'nonwinner',enabled:false,days:7,day_kind:'calendar'}];
 assert.equal(typeof c.showGuaranteeRules,'function');await c.showGuaranteeRules();
 assert.equal(dom.window.document.querySelectorAll('[data-rule-group="whole:nonwinner"]').length,1);
 assert.match(dom.window.document.body.textContent,/历史停用/);assert.equal(c.currentProject.tender_guarantee.data.rules.length,2);
});
test('supplier card explains disabled winner rule and offers its exact editor',()=>{
 const {c,dom}=setup();c.currentProject.tender_guarantee.items=[{registration_id:1,supplier_name:'中标单位',lot_id:2,scope:'winner',balance:'4000',status:'review',issue_code:'rule_disabled',status_detail:'中标供应商退还规则尚未启用',next_action:'rule'}];
 dom.window.document.querySelector('main').innerHTML=c.renderGuaranteeSection(c.currentProject);
 assert.match(dom.window.document.body.textContent,/中标供应商退还规则尚未启用/);
 const action=dom.window.document.querySelector('[data-guarantee-next="rule"]');assert.ok(action);assert.equal(action.dataset.scope,'winner');assert.equal(action.dataset.lot,'2');
});
test('planned deadline is explicitly estimated and never shows overdue countdown',()=>{
 const {c,dom}=setup();c.currentProject.tender_guarantee.items=[{registration_id:1,supplier_name:'模拟',scope:'nonwinner',balance:'4000',status:'estimated',estimated_deadline:'2026-10-13T17:00',estimated_start_at:'2026-10-08',status_detail:'按起算阶段计划日期预估',next_action:'stage',start_stage_key:'contract'}];
 dom.window.document.querySelector('main').innerHTML=c.renderGuaranteeSection(c.currentProject);
 assert.match(dom.window.document.body.textContent,/预计退还截止/);assert.match(dom.window.document.body.textContent,/2026-10-13 17:00/);assert.equal(dom.window.document.querySelector('[data-refund-deadline]'),null);
});
test('calendar estimate explains the plan once without missing-rule warning or redundant confirmation',()=>{
 const {c,dom}=setup();c.currentProject.tender_guarantee.data.records[0].handling='rule';
 c.currentProject.tender_guarantee.items=[{registration_id:1,balance:'4000',status:'estimated',estimated_deadline:'2026-10-13T17:00',basis:'按起算阶段计划预估',status_detail:'按起算阶段计划预估',next_action:'stage',start_stage_key:'contract'}];
 c.showGuaranteeCalendarTask(1,'review');const text=dom.window.document.body.textContent;
 assert.match(text,/计划预估/);assert.doesNotMatch(text,/尚未生成退还截止日/);
 assert.equal(dom.window.document.querySelector('[onclick="showGuaranteeRules()"]'),null);
 assert.equal(dom.window.document.querySelector('[onclick="showGuaranteeResumeForm(1)"]'),null);
 assert.equal(text.split('按起算阶段计划预估').length-1,1);
});
test('cash correction is explicit and deadline recalculation has its own reviewed save',async()=>{const {c,dom,calls}=setup();await c.showGuaranteeSpecialForm(1);assert.ok(dom.window.document.getElementById('tgCashCorrection'));dom.window.document.getElementById('tgCashCorrection').checked=true;dom.window.document.getElementById('tgCashBasis').value='原缴款金额误录';dom.window.document.getElementById('tgAuditReason').value='财务核对';await c.save();assert.equal(calls.find(x=>x.method==='PUT').body.confirm_cash_correction,true);assert.equal(calls.find(x=>x.method==='PUT').body.data.records[0].cash_correction_basis,'原缴款金额误录');assert.equal(typeof c.showGuaranteeRecalculation,'function');await c.showGuaranteeRecalculation();dom.window.document.getElementById('tgAuditReason').value='已核对实际日期';await c.save();assert.equal(calls.filter(x=>x.method==='PUT').at(-1).body.accept_recalculation,true);});
