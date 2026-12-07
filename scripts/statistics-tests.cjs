const trackerTest=require('node:child_process').spawnSync(process.execPath,['scripts/check-statistics-tracker.mjs'],{stdio:'inherit'});if(trackerTest.status!==0)process.exit(trackerTest.status??1);
const assert=require('node:assert/strict'),{chromium}=require('playwright'),{startBackend}=require('./backend-fixture.cjs');
(async()=>{const f=await startBackend(),b=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,args:['--no-sandbox']});try{
 const context=await b.newContext(),p=await context.newPage(),errors=[];p.on('pageerror',e=>errors.push(e.message));await context.request.post(f.origin+'/api/panel/login',{data:{username:f.username,password:f.password}});const stats=async()=>(await (await context.request.get(f.origin+'/api/panel/results')).json()).statistics;
 const visitCounts=async()=>{
  const {visits,mobileVisits,desktopVisits}=await stats();
  return {visits,mobileVisits,desktopVisits};
 };
 const sessionResponse=page=>page.waitForResponse(response=>new URL(response.url()).pathname==='/api/session'&&response.ok());
 assert.deepEqual(await visitCounts(),{visits:0,mobileVisits:0,desktopVisits:0});
 await Promise.all([sessionResponse(p),p.goto(f.origin)]);
 assert.deepEqual(await visitCounts(),{visits:1,mobileVisits:0,desktopVisits:1});
 await Promise.all([sessionResponse(p),p.reload()]);
 assert.deepEqual(await visitCounts(),{visits:2,mobileVisits:0,desktopVisits:2},'A desktop reload increments both counters');

 const phone=await b.newContext({isMobile:true,hasTouch:true,userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'});
 const phonePage=await phone.newPage();
 await Promise.all([sessionResponse(phonePage),phonePage.goto(f.origin)]);
 assert.deepEqual(await visitCounts(),{visits:3,mobileVisits:1,desktopVisits:2});
 const [phoneReload]=await Promise.all([sessionResponse(phonePage),phonePage.reload()]);
 const reloadBody=phoneReload.request().postDataJSON();
 assert.match(reloadBody.pageViewId,/^[0-9a-f]{32}$/);
 assert.deepEqual(await visitCounts(),{visits:4,mobileVisits:2,desktopVisits:2},'A phone reload increments both counters');
 assert.equal((await phone.request.post(f.origin+'/api/session',{data:reloadBody})).status(),200);
 assert.equal((await phone.request.post(f.origin+'/api/session',{data:{}})).status(),200);
 await phone.clearCookies();
 assert.equal((await phone.request.post(f.origin+'/api/session',{data:reloadBody})).status(),200);
 assert.deepEqual(await visitCounts(),{visits:4,mobileVisits:2,desktopVisits:2},'Retries with or without the visit cookie leave both counters unchanged');
 await phone.close();

 const unknown=await fetch(f.origin+'/api/session',{method:'POST',headers:{'Content-Type':'application/json','User-Agent':'Statistics fixture'},body:JSON.stringify({pageViewId:'a'.repeat(32)})});
 assert.equal(unknown.status,200);
 assert.deepEqual(await visitCounts(),{visits:5,mobileVisits:2,desktopVisits:2});
 assert.equal((await context.request.post(f.origin+'/api/statistics',{data:{id:'forged',playMs:99999999}})).status(),400);
 const before=await stats();
 await context.request.post(f.origin+'/api/statistics',{data:{visible:false}});
 assert.equal((await stats()).playMs,before.playMs,'Idle client cannot invent game time');
 assert.deepEqual(await visitCounts(),{visits:5,mobileVisits:2,desktopVisits:2},'Heartbeats do not increment page views');
 await p.evaluate(async()=>{window.qa=(await import('./game.js?v=87')).manager;qa.playerName='Statistics QA';qa.playerEmail='stats@example.com';qa.playerDepartment='IVC';await qa.prepare();});await p.waitForFunction(()=>qa.stageReady);assert.equal((await stats()).playMs,0,'Briefings do not count as play time');await p.evaluate(()=>{qa.state='countdown';void qa.startGame();});await p.waitForFunction(()=>qa.state==='playing');await p.waitForTimeout(450);await p.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});await p.waitForTimeout(150);const hidden=await stats();assert(hidden.playMs>=250&&hidden.playMs<1500,'Play time is bounded by observed server time');await p.waitForTimeout(250);assert.equal((await stats()).playMs,hidden.playMs,'Hidden time is excluded');
 for(const [width,height]of [[1920,1080],[1366,768],[1280,600],[390,844]]){await p.setViewportSize({width,height});await p.goto(f.origin+'/panel');await p.waitForFunction(()=>!document.getElementById('panel-screen').hidden);assert.equal(await p.locator('.stat-card').count(),6);await p.locator('#open-statistics').click();assert.deepEqual(await p.locator('#stat-visits,#stat-mobile-visits,#stat-desktop-visits').allTextContents(),['5','2','2']);assert.equal(await p.locator('#stat-unclassified-visits').textContent(),'1 without device information');assert(await p.locator('.statistics-tools button').evaluateAll(bs=>bs.every(b=>b.querySelector('svg'))),'Every statistics action has a visible icon');assert(await p.locator('.statistics').evaluate(n=>{const r=n.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight;}));await p.screenshot({path:`/tmp/ceva-secure-statistics-${width}.png`});await p.keyboard.press('Escape');assert(await p.locator('#statistics-dialog').isHidden());}
 await p.route('**/api/panel/results',async route=>{
  const response=await route.fetch(),data=await response.json();
  delete data.statistics.mobileVisits;
  delete data.statistics.desktopVisits;
  await route.fulfill({response,json:data});
 });
 await p.goto(f.origin+'/panel');await p.locator('#open-statistics').click();
 assert.deepEqual(await p.locator('#stat-mobile-visits,#stat-desktop-visits').allTextContents(),['—','—']);
 assert.equal(await p.locator('#stat-unclassified-visits').textContent(),'Device breakdown unavailable from the server');
 const offline=await b.newContext();await offline.addInitScript(()=>sessionStorage.setItem('ceva-panel-offline-v1','signed-in'));await offline.route('**/api/**',r=>r.abort());const q=await offline.newPage();await q.goto(f.origin+'/panel');await q.locator('#username').fill(f.username);await q.locator('#password').fill(f.password);await q.locator('#sign-in').click();await q.waitForFunction(()=>document.getElementById('login-error').textContent.length>0);assert(await q.locator('#panel-screen').isHidden());await offline.close();assert.deepEqual(errors,[]);
 console.log('PASS: desktop/mobile reload counts and view deduplication, rejected client IDs/time, observed active time, hidden/idle exclusion, protected statistics, panel layouts and offline access denial');
}finally{await b.close();await f.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
