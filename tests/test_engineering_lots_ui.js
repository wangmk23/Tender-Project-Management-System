'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const setup = require('./procurement_ui_harness.cjs');

function fixture(key, revision=0) {
    return {
        lot_id:key || null, lot_name: key ? `测试标段${key}` : '整体项目', project_name:'合成工程项目', project_number:'XZ-01',
        revision, roster_token:`scope-${key}-r${revision}`, read_only:false, electronic:false, opening_locked:false,
        settings:{location:'',scope:'',quality:'',days:'',ceiling:'',document_ref:'',pricing:key===2?'rate':'amount',ranked:true},
        bidders:['valid','pending','invalid'].map((eligibility,i)=>({
            registration_id:key*10+i+1,name:`测试投标人 ${key}-${i+1}`,quote:'',offered_days:'',offered_quality:'',
            manager:'',certificate:'',source:'',rank:null,candidate:false,eligibility,
        })),
    };
}

function editor(project = {}) {
    const w=setup(), ctx=vm.createContext(w);
    for(const file of ['20-form-accessibility.js','26-electronic-tender.js','33-engineering-lots.js'])
        vm.runInContext(fs.readFileSync(`source/frontend/${file}`,'utf8'),ctx);
    w.currentProject={id:9,name:'合成项目',number:'XZ-01',lots:[{id:1,lot_number:'01',lot_name:'道路'},{id:2,lot_number:'02',lot_name:'桥梁'}],...project};
    w.showModal=(title,html,save,opts)=>{w.document.querySelector('#modalBody').innerHTML=html;w.requestClose=opts.beforeClose;};
    w.closeModal=()=>{};
    w.isDesktopApp=()=>true;
    w.hasAccountPermission=()=>true;
    const saved = new Map([0,1,2].map(i=>[i,fixture(i)]));
    const writes=[];
    w.api=async (method,url,payload)=>{
        if (url.endsWith('/export?save=1')) {writes.push({method,url,payload});return {path:'测试导出/标段.xlsx'};}
        const key=Number(url.split('/').at(-1)),record=saved.get(key);
        if(method==='PUT'){
            writes.push({method,url,payload});
            const next={...record,revision:record.revision+1,roster_token:`scope-${key}-saved`,
                settings:{...payload.settings},bidders:record.bidders.map((b,i)=>({...b,...payload.bidders[i]}))};
            saved.set(key,next);
        }
        return saved.get(key);
    };
    const el=selector=>w.document.querySelector(selector);
    const field=(selector,value)=>{
        const node=el(selector);
        if(node.type==='checkbox')node.checked=value;
        else node.value=value;
        node.dispatchEvent(new w.Event('input',{bubbles:true}));
        node.dispatchEvent(new w.Event('change',{bubbles:true}));
        return node;
    };
    return {w,saved,writes,el,field,ctx};
}

test('project entry exposes individual packages and an existing original overall record',()=>{
    const {w}=editor({engineering_lots:[{lot_id:null,pricing:'rate'}]});
    assert.deepEqual(Array.from(w.engineeringScopes(w.currentProject),s=>s.key),[1,2,0]);
    assert.deepEqual(Array.from(w.engineeringScopes(w.currentProject,true),s=>s.key),[0]);
    assert.equal(w.engineeringScopes(w.currentProject)[2].name,'原整体项目');
    assert.match(w.engineeringStageEntry(w.currentProject),/data-engineering-open="0"/);
    assert.equal(w.engineeringStageEntry({lots:[]}), '');
    assert.equal(w.engineeringScopes({lots:[]})[0].name,'整体项目');
    w.close();
});

test('pending edits, errors and independent rankings stay bound to the selected package',async()=>{
    const {w,el,field,writes}=editor();
    await w.showEngineeringLot(1);
    const scope=el('#engineeringLotScope'), save=el('#engineeringLotSave'), exp=el('#engineeringLotExport');
    field('[data-eng-setting="scope"]','桥面与排水施工');
    field('[data-eng-setting="pricing"]','reduction');
    assert.equal(exp.disabled,true);
    w.confirmDialog=async()=>false;
    scope.value='2';await scope.onchange();
    assert.equal(scope.value,'1');assert.equal(await w.requestClose(),false);
    el('#eng-tab-bidders').click();
    field('[data-eng-row="11"] [data-eng-bid="quote"]','10.345678');
    field('[data-eng-row="11"] [data-eng-bid="candidate"]',true);
    field('[data-eng-row="11"] [data-eng-bid="rank"]','1');
    field('[data-eng-row="12"] [data-eng-bid="candidate"]',true);
    field('[data-eng-row="12"] [data-eng-bid="rank"]','1');
    assert.equal(el('[data-eng-row="13"] [data-eng-bid="candidate"]').disabled,true);
    await save.onclick();
    assert.equal(writes.length,0);
    assert.equal(el('#eng-11-rank').getAttribute('aria-invalid'),'true');
    field('#eng-12-rank','2');
    await save.onclick();
    assert.equal(writes.length,1);
    const {url,payload}=writes[0];
    assert.equal(url,'/api/projects/9/engineering-lots/1');
    assert.equal(payload.revision,0);assert.equal(payload.roster_token,'scope-1-r0');
    assert.equal(payload.bidders[0].quote,'10.345678');
    assert.deepEqual(Array.from(payload.bidders,b=>b.rank),[1,2,null]);
    assert.equal(el('#eng-pricing').disabled,true);
    assert.equal(exp.disabled,false);
    await exp.onclick();
    assert.equal(writes[1].method,'POST');
    assert.equal(writes[1].url,'/api/projects/9/engineering-lots/1/export?save=1');
    assert.equal(writes[1].payload.roster_token,'scope-1-saved');
    assert.match(el('#engineeringLotStatus').textContent,/标段\.xlsx/);
    scope.value='2';await scope.onchange();
    assert.equal(el('#eng-pricing').value,'rate');
    assert.equal(el('[data-eng-row="11"]'),null);assert.ok(el('[data-eng-row="21"]'));
    scope.value='1';await scope.onchange();
    assert.equal(el('#eng-11-quote').value,'10.345678');assert.equal(el('#eng-12-rank').value,'2');
    w.close();
});

test('readonly, locked electronic opening, stale replies and unchanged default configuration',async()=>{
    const {w,el,field,saved}=editor();
    w.hasAccountPermission=p=>p==='export_data';
    Object.assign(saved.get(1),{read_only:true,read_only_reason:'本标段已流标',revision:2});
    Object.assign(saved.get(1).bidders[0],{candidate:true,rank:1});
    await w.showEngineeringLot(1);
    assert.ok(el('#eng-location').matches(':disabled'));assert.equal(el('#engineeringLotSave').hidden,true);
    assert.equal(el('#engineeringLotExport').disabled,false);
    assert.match(el('#engineeringReadOnly').textContent,/本标段已流标/);
    await el('#engineeringLotExport').onclick();assert.match(el('#engineeringLotStatus').textContent,/已保存至/);
    w.hasAccountPermission=p=>p==='edit_projects';saved.get(2).opening_locked=true;saved.get(2).electronic=true;
    const scope=el('#engineeringLotScope');
    scope.value='2';await scope.onchange();
    assert.equal(el('#eng-location').matches(':disabled'),false);
    assert.equal(el('#eng-21-quote').matches(':disabled'),true);
    assert.equal(el('#engineeringLotExport').disabled,true);
    const original=w.api;
    w.api=async(method,url,payload)=>{
        if(method==='PUT')throw Object.assign(new Error('投标名单已更改'),{status:409});
        return original(method,url,payload);
    };
    field('#eng-location','测试所在地');
    await el('#engineeringLotSave').onclick();
    assert.equal(el('#eng-location').value,'测试所在地');assert.equal(el('#engineeringLotReload').hidden,false);
    w.confirmDialog=async()=>false;await el('#engineeringLotReload').onclick();assert.equal(el('#eng-location').value,'测试所在地');
    w.confirmDialog=async()=>true;await el('#engineeringLotReload').onclick();assert.equal(el('#eng-location').value,'');
    w.api=async()=>saved.get(2);await el('#engineeringLotSave').onclick();
    assert.deepEqual(Array.from(w.currentProject.engineering_lots||[]),[]);
    w.close();
});

test('original quote edits and stale participation are visible and allow explicit confirmation of unchanged values',async()=>{
    const {w,el,saved,writes}=editor(), record=saved.get(1);
    Object.assign(record,{revision:4,needs_review:true});
    Object.assign(record.bidders[0],{candidate:true,rank:1});
    await w.showEngineeringLot(1,'bidders');
    assert.equal(el('#engineeringLotSave').disabled,false);
    assert.equal(el('#engineeringLotSave').textContent,'核对并保存');
    assert.equal(el('#engineeringLotExport').disabled,true);
    assert.match(el('#engineeringCheckNotice').textContent,/核对后保存/);
    const api=w.api;
    w.api=async(m,url,payload)=>{
        const next=await api(m,url,payload);
        if(m==='PUT')Object.assign(next,{needs_review:false,stale_validity:true});
        return next;
    };
    await el('#engineeringLotSave').onclick();
    assert.equal(writes[0].payload.revision,4);
    assert.equal(el('#engineeringLotExport').disabled,true);
    assert.match(el('#engineeringCheckNotice').textContent,/重新确认名单/);
    const scope=el('#engineeringLotScope');
    scope.value='2';await scope.onchange();
    assert.equal(el('#engineeringLotExport').disabled,true);
    assert.match(el('#engineeringCheckNotice').textContent,/没有已保存的候选人/);
    w.close();
});

test('browser download uses the saved roster and scope revision, including server-generated filename',async()=>{
    const {w,el,saved}=editor();
    Object.assign(saved.get(1),{revision:6,roster_token:'signed token/6'});
    Object.assign(saved.get(1).bidders[0],{candidate:true,rank:1});
    w.isDesktopApp=()=>false;
    let requested, filename;
    w.localFetch=async url=>{
        requested=url;
        return {ok:true,headers:{get:()=>"attachment; filename*=UTF-8''"+encodeURIComponent('道路-候选人公示核对表.xlsx')},blob:async()=>new w.Blob(['file'])};
    };
    w.URL.createObjectURL=()=> 'blob:mock';
    w.URL.revokeObjectURL=()=>{};
    w.HTMLAnchorElement.prototype.click=function(){filename=this.download;};
    await w.showEngineeringLot(1);
    await el('#engineeringLotExport').onclick();
    const url=new URL(requested,'https://example.invalid');
    assert.equal(url.pathname,'/api/projects/9/engineering-lots/1/export');
    assert.equal(url.searchParams.get('revision'),'6');
    assert.equal(url.searchParams.get('roster_token'),'signed token/6');
    assert.equal(filename,'道路-候选人公示核对表.xlsx');
    assert.match(el('#engineeringLotStatus').textContent,/浏览器下载/);
    w.close();
});

test('a legacy opening draft cannot silently resubmit another field or reinterpret an old unit',async()=>{
    const {w,el}=editor();
    const p=w.currentProject;
    p.registrations=[{id:11,lot_id:1,company_name:'甲'},{id:21,lot_id:2,company_name:'乙'}];
    const latest={enabled:true,revision:4,record_version:'new',pricing_by_lot:{1:'amount',2:'reduction'},quotes:{11:'8.00',21:'0'}};
    p.electronic_tender={...latest,revision:3,record_version:'old',pricing_by_lot:{1:'amount',2:'rate'}};
    w.document.body.insertAdjacentHTML('beforeend',`<section id="slidePanel" class="open"><div id="slideBody">${w.renderElectronicOpening(p)}</div></section>`);
    w.initElectronicDrafts();w.editingStageKey='open';
    const second=el('[data-electronic-quote="21"]');
    assert.match(second.labels[0].textContent,/投标费率（%）/);
    second.value='5';second.dispatchEvent(new w.Event('input',{bubbles:true}));
    let body,review='';
    w.api=async(method,path,data)=>{if(method==='PUT')body=data;return latest;};
    await w.syncEngineeringOpening(p);
    assert.equal(await w.saveElectronicQuotes(),false);
    assert.equal(body,undefined);assert.equal(second.value,'5');
    w.confirmDialog=async(title,message)=>{review=message;return true;};
    w.openStageSlide=()=>{
        el('#slideBody').innerHTML=w.renderElectronicOpening(p);w.initElectronicDrafts();
    };
    await w.reviewElectronicDraft(p.id,'opening');
    assert.match(review,/最新投标下浮率 0%/);assert.match(review,/草稿投标费率 5%/);
    const fresh=el('[data-electronic-quote="21"]');
    assert.equal(fresh.value,'0');assert.match(fresh.labels[0].textContent,/投标下浮率/);
    fresh.value='0.123456';fresh.dispatchEvent(new w.Event('input',{bubbles:true}));
    assert.equal(await w.saveElectronicQuotes(),true);assert.deepEqual(Array.from(body.quotes,q=>q.registration_id),[21]);
    assert.equal(body.pricing_by_lot['2'],'reduction');assert.equal(body.quotes[0].pricing,'reduction');
    const history=w.renderElectronicOpening({...p,electronic_tender:{...latest,closed_lot_ids:[2]}});
    assert.match(history,/原投标下浮率：0%/);
    w.close();
});
