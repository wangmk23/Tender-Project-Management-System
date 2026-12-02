const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const setup=require('./procurement_ui_harness.cjs');
const {chromium}=require(process.env.PM_PLAYWRIGHT_MODULE || 'playwright');
test('settings preference/filter and editor fields receive shared themed control dimensions',async t=>{
 const w=setup();t.after(()=>w.close());
 const edge=process.env.PM_EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
 const browser=await chromium.launch(fs.existsSync(edge)?{executablePath:edge}:{});
 t.after(()=>browser.close());
 const page=await browser.newPage();
 await page.setContent(w.renderProcurementMethodManager()+'<div class="procurement-filter"><label>范围<select><option>全部</option></select></label></div><section class="appearance-preferences"><label class="ui-preference-field">字号<select><option>标准</option></select></label></section><div class="shared-stage-fields"><label>名称<input></label></div>');
 await page.addStyleTag({path:'src/static/style.css'});
 for(const selector of ['.procurement-filter select','.appearance-preferences select','.shared-stage-fields input']){
  const controls=page.locator(selector);
  assert.ok(await controls.count(),selector);
  for(const control of await controls.all()){
   const [height,radius]=await control.evaluate(el=>[getComputedStyle(el).minHeight,getComputedStyle(el).borderRadius]);
   assert.ok(parseFloat(height)>=40,selector);
   assert.ok(parseFloat(radius)>0,selector);
  }
 }
});
test('national preset provenance is visible without renaming historical methods',()=>{
 const w=setup();w.systemSettings.procurement_catalog.methods[0].reference_preset={kind:'national_reference',checked_on:'2026-10-18',scope:'适用于政府采购货物服务',sources:[{title:'官方依据',url:'https://www.mof.gov.cn/'}]};
 const html=w.renderProcurementMethodManager();assert.doesNotMatch(html,/国家参考预设|适用于政府采购货物服务/);assert.equal(w.systemSettings.procurement_catalog.methods[0].name,'同名');w.close();
});
test('all-regimes view groups ready methods first and keeps historical pending configs last',()=>{
 const w=setup();const cat=w.systemSettings.procurement_catalog;
 cat.methods.unshift({id:'pending-first',name:'保留原配置',regime:null,enabled:true,quantity_rule:{mode:'fixed',minimum:3},template_mode:'common'});
 cat.methods.push({id:'gov-last',name:'公开招标',regime:'government_procurement',enabled:true,quantity_rule:{mode:'fixed',minimum:3},template_mode:'common'});
 const host=w.document.getElementById('catalogManagerHost');host.innerHTML=w.renderProcurementMethodManager();
 assert.equal(host.querySelector('[data-method-id]').dataset.methodId,'pending-first');
 assert.equal(host.querySelectorAll('.procurement-regime-heading').length,0);
 w.close();
});
