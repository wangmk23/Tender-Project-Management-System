'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {chromium} = require(process.env.PM_PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname,'..');
const read = file => fs.readFileSync(path.join(root,file),'utf8').replace(/^\uFEFF/,'');

async function openFixture(page) {
    const template=read('src/templates/workspace.html').replace(/<script\b[\s\S]*?<\/script>/g,'');
    const style=read('src/static/style.css')+'\n'+read('src/project_manager/static/css/engineering-lots.css');
    await page.route('http://127.0.0.1/**',route=>{
        const url=new URL(route.request().url());
        if(url.pathname.endsWith('.css'))return route.fulfill({contentType:'text/css',body:style});
        return route.fulfill({contentType:'text/html; charset=utf-8',body:url.pathname==='/fixture'?template:''});
    });
    await page.goto('http://127.0.0.1/fixture');
    for (const file of ['01-core.js','00-icons.js','09-command-center.js','15-select-popup.js','20-form-accessibility.js','26-electronic-tender.js','33-engineering-lots.js'])
        await page.addScriptTag({content:read('source/frontend/'+file)});
    await page.evaluate(()=>{
        window.CURRENT_USER={role:'admin',is_admin:true};
        currentProject={id:8,number:'GC-2026-012',name:'滨河道路与桥梁改造工程',lots:[{id:1,lot_number:'01',lot_name:'道路整治'},{id:2,lot_number:'02',lot_name:'桥梁改造'}]};
        document.querySelector('.view.active').classList.remove('active');
        document.getElementById('view-project').classList.add('active');
        document.getElementById('tab-board').classList.remove('active');
        document.getElementById('tab-info').classList.add('active');
        document.getElementById('infoContent').innerHTML=`<div class="info-form"><div class="info-lot-row"><strong>01 · 道路整治</strong>${engineeringLotEntry(1)}</div></div>`;
        window.api=async(method,url)=>{
            const key=Number(url.split('/').at(-1));
            return {
                lot_id:key,revision:2,roster_token:'demo-token',settings:{pricing:key===1?'amount':'reduction',location:'滨河大道',scope:'道路路面及附属排水设施改造',document_ref:'招标文件第二章',days:'90',quality:'合格',ceiling:'3500000.00',ranked:true},
                bidders:[1,2].map(i=>({registration_id:key*10+i,name:i===1?'海川市政工程有限公司':'华联基础设施建设有限公司',eligibility:i===1?'valid':'pending',quote:i===1?(key===1?'3280000.00':'12.543210'):'',manager:i===1?'陈明':'',certificate:'',offered_quality:'合格',offered_days:'90',source:'开标记录',candidate:i===1,rank:i===1?1:null})),
            };
        };
    });
    await page.locator('[data-engineering-open]').click();
    await page.locator('#eng-location').waitFor({state:'visible'});
}

test('engineering modal supports keyboard, scope switching and bounded layouts across the available workspace themes',async()=>{
    const edge=process.env.PM_EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
    const browser=await chromium.launch({headless:true,...(fs.existsSync(edge)?{executablePath:edge}:{})});
    try {
        const page=await browser.newPage({viewport:{width:1366,height:768},reducedMotion:'reduce'});
        page.setDefaultTimeout(6000);
        const errors=[];
        page.on('pageerror',error=>errors.push(error.message));
        await openFixture(page);
        await page.locator('#eng-tab-settings').focus();await page.keyboard.press('ArrowRight');
        assert.equal(await page.locator('#eng-tab-bidders').getAttribute('aria-selected'),'true');
        const bidder=page.locator('[data-eng-row="12"]');
        await bidder.locator('summary').focus();await page.keyboard.press('Enter');assert.equal(await bidder.getAttribute('open'),'');
        await bidder.locator('[data-eng-bid="manager"]').fill('测试草稿');
        assert.equal(await page.locator('#engineeringLotExport').isDisabled(),true);
        await page.keyboard.press('Escape');
        await page.locator('#confirmCancel').click();
        assert.equal(await bidder.locator('[data-eng-bid="manager"]').inputValue(),'测试草稿');
        await bidder.locator('[data-eng-bid="manager"]').fill('');
        await page.locator('#engineeringLotScope').focus();
        await page.keyboard.press('ArrowDown');await page.keyboard.press('End');await page.keyboard.press('Enter');
        await page.locator('[data-eng-row="21"] summary').waitFor({state:'visible'});
        assert.match(await page.locator('[data-eng-row="21"] summary').innerText(),/12\.543210%/);
        for (const [width,height] of [[1366,768],[375,667],[667,375]]) {
            await page.setViewportSize({width,height});
            for (const theme of ['default','blue','green','dark','enterprise','cobalt','teal','obsidian']) {
                await page.evaluate(t=>document.documentElement.dataset.theme=t,theme);
                const fit=await page.waitForFunction(()=>{
                    const body=document.getElementById('modalBody'), bounds=document.getElementById('modal').getBoundingClientRect();
                    const actions=document.getElementById('engineeringLotExport').getBoundingClientRect();
                    return body.scrollWidth<=body.clientWidth+1 && bounds.left>=0 && bounds.right<=innerWidth+1 &&
                        actions.left>=0 && actions.right<=innerWidth+1 && actions.bottom<=innerHeight+1;
                },null,{timeout:2500});
                assert.equal(await fit.jsonValue(),true,`${theme} / ${width}x${height}`);
            }
        }
        await page.keyboard.press('Escape');
        await page.locator('#engineeringLotDialog').waitFor({state:'detached'});
        assert.equal(await page.locator('[data-engineering-open]').evaluate(el=>el===document.activeElement),true);
        assert.deepEqual(errors,[]);
    } finally {await browser.close();}
});
