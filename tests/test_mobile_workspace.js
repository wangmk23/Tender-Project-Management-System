const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');

const controller = path.join(__dirname, '../source/frontend/32-mobile-workspace.js');
const action = (name, key, label = key) => `<button data-m-action="${name}" data-key="${key}" data-anchor="${name}-${key}">${label}</button>`;
const item = id => ({id, name:'采购项目' + id, attachments:[{id:41, filename:'采购需求.pdf'}]});
function deferred() {
    let resolve;
    const promise = new Promise(done => {resolve = done;});
    return {promise,resolve};
}
async function until(predicate) {
    const deadline = Date.now() + 2200;
    while (!predicate()) {
        if (Date.now() >= deadline) assert.fail('页面未进入预期状态');
        await new Promise(done => setTimeout(done, 8));
    }
}
function setup(t, mobile = true, overrides = {}) {
    const dom = new JSDOM('<a class="skip-link" href="#main"></a><div id="app"><main id="main"><button id="mobileWorkspaceReturn" hidden></button><div id="view-dashboard" class="view active"></div><div id="view-settings" class="view"></div></main><section id="mobileWorkspace" hidden></section></div><div id="docPreviewOverlay"></div>', {url:'https://example.test/',runScripts:'outside-only'});
    t.after(() => dom.window.close());
    const win = dom.window, doc = win.document, calls = [];
    const media = new win.EventTarget();
    media.matches = mobile; win.matchMedia = () => media;
    const list = async options => {
        calls.push({...options});
        return {items:[item(options.page === 2 ? 12 : 11)],page:options.page,pageSize:1,total:2,hasMore:options.page === 1};
    };
    const results = data => data.error ? action('retry','', '重试') : (data.items ?? []).map(p=>action('project',p.id,p.name)).join('') + action('page',2);
    win.MobileProjectViews = {
        shell:() => '<header><span data-mobile-brand></span><button data-mobile-back data-m-action="back">返回</button></header><div data-mobile-scroll></div><nav>' + ['projects','agenda','more'].map(tab=>action('tab',tab)).join('') + '</nav><div data-mobile-live></div>',
        projects:data => '<input data-mobile-search><button data-m-action="clear">清空</button>' + action('filter','all') + '<div data-mobile-results>' + results(data) + '</div>',
        results,
        detail:(p,section,key) => '<h1>' + p.name + '</h1><div data-stage="' + key + '" data-section="' + section + '"></div>' + action('section','files') + action('file',41) + action('legacy','project'),
        agenda:(date,days) => '<input type="date" data-mobile-date value="' + date + '">' + (days?.[date] ?? []).map((e,i)=>action('event',i,e.label)).join(''),
        more:() => action('legacy','settings')
    };
    win.MobileProjectData = {
        today:()=>'2026-12-04',list,detail:async id=>item(Number(id)),
        month:async date => ({[date]:[{projectId:17,stageKey:'second-opening',label:'第二次开标'}]}),
        describe:p=>({files:p.attachments,opening:null}), ...overrides
    };
    win.viewAttachment = async (id,att) => {
        assert.equal(+id,+att.id); doc.querySelector('#docPreviewOverlay').classList.add('open');
    };
    win.closeDocPreview = () => {doc.querySelector('#docPreviewOverlay').classList.remove('open'); win.MobileWorkspace.previewClosed();};
    win.switchView = key => {doc.querySelectorAll('.view').forEach(node=>node.classList.toggle('active',node.id === 'view-' + key));};
    win.toast = () => {};
    win.eval(fs.readFileSync(controller,'utf8'));
    const root = doc.querySelector('#mobileWorkspace');
    const find = (a,k) => root.querySelector('[data-m-action="' + a + '"]' + (k === undefined ? '' : '[data-key="' + k + '"]'));
    const click = (a,k) => { const b=find(a,k); assert.ok(b,a+' '+k);b.focus();b.click(); };
    return {win,doc,media,root,find,click,calls, start:()=>win.MobileWorkspace.start()};
}

test('768 窄屏入口按需启动，宽屏保留原工作区', async t => {
    const v=setup(t,false);
    assert.equal(v.start(),false); assert.equal(v.root.hidden,true);
    v.media.matches=true;v.media.dispatchEvent(new v.win.Event('change'));
    await until(()=>v.find('project',11));
    assert.equal(v.root.hidden,false);
    v.media.matches=false;v.media.dispatchEvent(new v.win.Event('change'));
    assert.equal(v.root.hidden,true);
});

test('窄屏直接读取查询结果，首次打开完整工作区才读取侧栏', async t => {
    const v = setup(t);
    let fullLoads = 0;
    v.win.loadAllProjects = async () => { fullLoads++; };
    assert.equal(v.win.MobileWorkspace.prefersMobile(),true);
    v.win.MobileWorkspace.start({deferSidebar:true});
    await until(() => v.find('project',11));
    assert.equal(fullLoads,0);
    v.click('tab','more'); v.click('legacy','settings');
    await until(() => v.doc.querySelector('#view-settings.active'));
    assert.equal(fullLoads,1);
    v.doc.querySelector('#mobileWorkspaceReturn').click();
    await until(() => !v.root.hidden);
    v.click('legacy','settings');
    assert.equal(fullLoads,1);
});

test('组合输入和已过时的项目查询不会重置输入框或覆盖新结果', async t => {
    const requests=[];
    const v=setup(t,true,{list:opts=>{const d=deferred();requests.push({...d,...opts});return d.promise;}});
    assert.equal(v.start(),true);await until(()=>requests.length===1);
    const input=v.root.querySelector('[data-mobile-search]');input.focus();
    input.dispatchEvent(new v.win.CompositionEvent('compositionstart',{bubbles:true}));
    input.value='项';input.dispatchEvent(new v.win.Event('input',{bubbles:true}));
    assert.equal(requests.length,1);
    input.value='项目乙';input.dispatchEvent(new v.win.CompositionEvent('compositionend',{bubbles:true}));
    await until(()=>requests.length===2);
    requests[1].resolve({items:[item(22)],page:1,pageSize:20,total:1,hasMore:false});
    await until(()=>v.find('project',22));
    requests[0].resolve({items:[item(11)],page:1,pageSize:20,total:1,hasMore:false});
    await new Promise(done=>setImmediate(done));
    assert.equal(v.find('project',11),null); assert.equal(v.doc.activeElement,input);
    assert.equal(input.value,'项目乙');assert.equal(requests[1].query,'项目乙');
});

test('从第二页进附件，浏览器后退和前进按层恢复页面与焦点', async t => {
    const v=setup(t);v.start();await until(()=>v.find('project',11));
    v.click('filter','all');await until(()=>v.calls.some(c=>c.filter==='all'));
    v.click('page',2);await until(()=>v.find('project',12));
    v.root.querySelector('[data-mobile-scroll]').scrollTop=145;
    v.click('project',12); await until(()=>v.find('section','files'));
    v.click('section','files');v.click('file',41);
    await until(()=>v.doc.querySelector('#docPreviewOverlay.open'));
    v.win.history.back();await until(()=>!v.doc.querySelector('#docPreviewOverlay.open'));
    assert.ok(v.root.querySelector('[data-section="files"]'));
    assert.equal(v.doc.activeElement.dataset.anchor,'file-41');
    v.win.history.forward();await until(()=>v.doc.querySelector('#docPreviewOverlay.open'));
    v.win.closeDocPreview();await until(()=>v.doc.activeElement.dataset.anchor==='file-41');
    v.click('back');await until(()=>v.find('project',12));
    assert.equal(v.root.querySelector('[data-mobile-scroll]').scrollTop,145);
    assert.equal(v.doc.activeElement.dataset.anchor,'project-12');
});

test('日程指定开标阶段，返回原来选择的跨月日期', async t => {
    const v=setup(t);v.start();v.click('tab','agenda');
    const picker=v.root.querySelector('[data-mobile-date]');
    picker.value='2027-02-01';picker.dispatchEvent(new v.win.Event('change',{bubbles:true}));
    await until(()=>v.find('event',0));
    v.click('event',0);await until(()=>v.root.querySelector('[data-stage="second-opening"]'));
    v.click('back');await until(()=>v.root.querySelector('[data-mobile-date]'));
    assert.equal(v.root.querySelector('[data-mobile-date]').value,'2027-02-01');
});

test('完整工作区的设置草稿受原守卫保护，保存后可返回手机',async t=>{
    const v=setup(t);v.start();v.click('tab','more');v.click('legacy','settings');
    await until(()=>!v.doc.querySelector('#mobileWorkspaceReturn').hidden);
    let dirty=true; v.win.hasUnsavedSettingsChanges=()=>dirty;
    v.doc.querySelector('#mobileWorkspaceReturn').click();
    assert.equal(v.root.hidden,true);
    dirty=false;v.doc.querySelector('#mobileWorkspaceReturn').click();
    await until(()=>!v.root.hidden && v.find('legacy','settings'));
});

test('退出账户后清除本轮列表和附件位置，晚到的查询不会重画', async t => {
    const slow = deferred();
    const v = setup(t,true,{list:() => slow.promise});
    v.start();
    v.win.MobileWorkspace.endSession();
    slow.resolve({items:[item(44)],page:1,pageSize:100,total:1,hasMore:false});
    await new Promise(done => setImmediate(done));
    assert.equal(v.find('project',44),null);
    assert.equal(v.root.textContent,'');
});

test('返回时重读结果并聚焦相邻项目，前进时重新检查已回收的项目', async t => {
    let removed = false;
    const v = setup(t,true,{
        list:async () => ({items:(removed ? [11,13] : [11,12,13]).map(item),page:1,pageSize:100,total:removed ? 2 : 3,hasMore:false}),
        detail:async id => { if (removed && id === 12) throw Error('项目已移入回收站'); return item(id); }
    });
    v.start(); await until(() => v.find('project',12));
    v.click('project',12); await until(() => v.find('section','files'));
    removed = true; v.click('back');
    await until(() => v.find('project',13));
    assert.equal(v.find('project',12),null);
    assert.equal(v.doc.activeElement.dataset.anchor,'project-13');
    v.win.history.forward();
    await until(() => v.root.textContent.includes('项目已移入回收站'));
    assert.equal(v.find('file',41),null);
});

test('横屏原日历选了另一天，转回手机后显示新的日期', async t => {
    const v=setup(t);
    const calendar=v.doc.createElement('div'); calendar.id='view-calendar'; calendar.className='view';
    v.doc.getElementById('main').append(calendar);
    v.win.calendarYear=2026; v.win.calendarMonth=12; v.win.calendarSelectedDate='';
    v.start(); v.click('tab','agenda');
    v.media.matches=false; v.media.dispatchEvent(new v.win.Event('change'));
    v.win.calendarSelectedDate='2027-02-22';
    v.media.matches=true; v.media.dispatchEvent(new v.win.Event('change'));
    await until(()=>v.root.querySelector('[data-mobile-date]'));
    assert.equal(v.root.querySelector('[data-mobile-date]').value,'2027-02-22');
});
