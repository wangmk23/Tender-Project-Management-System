'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const root = path.join(__dirname, '..');

test('opening venues on the board and calendar follow the saved stage and preserve full text', async () => {
    const browser = await chromium.launch(fs.existsSync(chromium.executablePath()) ? {headless:true} : {headless:true, channel:'chrome'});
    try {
        const page = await browser.newPage({viewport:{width:1440, height:900}});
        await page.clock.setFixedTime(new Date(2026,11,2,12));
        await page.setContent('<div id="view-project"><div id="boardContent"></div></div><div id="calendarContent"></div>');
        for (const file of ['01-core.js','02-projects.js','04-project-workflow.js','05-views.js','11-stage-settings.js']) {
            await page.addScriptTag({path:path.join(root,'source','frontend',file)});
        }
        const fullAddress = '市公共资源交易中心二楼第三开标室 <A区>';
        await page.evaluate(address => {
            const opening = {key:'custom_open',name:'现场开标',modules:['bid_opening'],opening_location:'公司',planned_at:'2026-12-09T09:30'};
            const evaluation = {key:'evaluation',modules:['evaluation'],opening_location:'别的阶段',planned_at:'2026-12-09T10:30'};
            currentProject = {id:7,method:'公开招标',stages:[
                opening,{...opening,key:'empty',opening_location:''},
                {...opening,key:'closed',completed:true,completed_date:'2026-12-10'},
                {...opening,key:'later',planned_at:'2026-12-20T09:30'}, evaluation
            ]};
            renderBoard();
            const common = {project_id:7,stage_key:'custom_open',stage_name:'现场开标',planned_time:'09:30'};
            calendarYear = 2026;
            calendarMonth = 12;
            renderCalendar({weekday_names:['日','一','二','三','四','五','六'],cells:[
                {day:9,date_str:'2026-12-09',events:[{...common,opening_location:'公司'},
                    {...common,project_id:8,opening_location:address},
                    {...common,project_id:9,opening_location:''}]}
            ]},2026,12);
        }, fullAddress);
        const card = key => page.locator(`#boardContent .task-card[data-stage-key="${key}"]`);
        for (const key of ['custom_open','later']) {
            const text = await card(key).innerText();
            assert.match(text,/公司/);
            assert.equal(text.match(/09:30/g)?.length,1,key);
        }
        assert.match(await card('custom_open').innerText(),/7天后/);
        assert.equal(await card('empty').locator('.opening-location').count(),0);
        const completed = await card('closed').innerText();
        for (const value of ['09:30','2026-12-10','公司']) assert.ok(completed.includes(value));
        assert.doesNotMatch(await card('evaluation').innerText(),/别的阶段/);
        assert.match(await card('evaluation').innerText(),/10:30/);
        const rows = page.locator('.calendar-cell-event');
        assert.match(await rows.nth(0).textContent(),/现场开标\s*·\s*公司/);
        assert.ok((await rows.nth(1).getAttribute('title')).includes(fullAddress));
        assert.doesNotMatch(await rows.nth(2).textContent(),/·/);
        await page.locator('[data-calendar-date="2026-12-09"]').click();
        const details = page.locator('.calendar-agenda-item');
        assert.ok((await details.nth(1).textContent()).includes(fullAddress));
        assert.equal(await details.nth(1).locator('a区').count(),0);
        await page.evaluate(() => {
            editingStageKey = 'custom_open';
            document.body.insertAdjacentHTML('beforeend','<div id="slideBody"><div class="stage-editor"><input type="checkbox" id="stageSkipped"><input type="checkbox" id="stageCompleted"><input id="stagePlannedAt" value="2026-12-09"><input id="stagePlannedTime" value="09:30"><textarea id="stageNotes"></textarea><input id="stageOpeningLocation"></div></div>');
            currentProject.record_version = 4;
            currentProject.stages[0].record_version = 1;
            window.queueProjectDetailPrefetch = () => {};
            window.localFetch = async (_url, options) => {
                const data = JSON.parse(options.body);
                return {response:{ok:true}, result:{
                    id:currentProject.id, record_version_base:currentProject.record_version,
                    record_version:currentProject.record_version+1,
                    stages:[{key:editingStageKey, record_version:data.record_version+1, opening_location:data.opening_location}]
                }};
            };
        });
        const openingCard = card('custom_open');
        const opener = await openingCard.locator('.task-open-btn').elementHandle();
        for (const value of ['二楼会议室','','公司']) {
            await page.locator('#stageOpeningLocation').fill(value);
            assert.equal(await page.evaluate(() => saveStageFromSlide()),true);
            if (value) assert.equal((await openingCard.locator('.opening-location').textContent()).trim(),value);
            else assert.equal(await openingCard.locator('.opening-location').count(),0);
            assert.equal(await opener.evaluate(el => el.isConnected),true);
        }
    } finally {
        await browser.close();
    }
});
