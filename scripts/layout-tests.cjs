const assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,args:['--no-sandbox']});
 try{
  const page=await browser.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(process.env.TEST_ORIGIN||'http://127.0.0.1:8002/');
  await page.evaluate(async()=>{
   window.qa=(await import('./game.js?v=84')).manager;
   const tasks=await import('./tasks.js?v=80');window.configs=tasks.GAME_CONFIGS;window.make=tasks.buildCompetition;
   window.RNG=(await import('./rng.js?v=20')).SeededRandom;
  });
  await page.locator('#player-name').fill('Alex');
  await page.locator('#start-form').evaluate(n=>n.requestSubmit());
  assert.equal(await page.evaluate(()=>qa.state),'menu');
  await page.locator('#player-email').fill('invalid');
  await page.locator('#start-form').evaluate(n=>n.requestSubmit());
  assert.equal(await page.evaluate(()=>qa.state),'menu');
  assert(await page.evaluate(()=>{const e=new MouseEvent('contextmenu',{bubbles:true,cancelable:true});document.querySelector('#player-name').dispatchEvent(e);return e.defaultPrevented;}));
  await page.locator('#player-email').fill('alex@example.com');
  await page.locator('#start-form').evaluate(n=>n.requestSubmit());
  assert.equal(await page.evaluate(()=>qa.state),'menu');
  assert.equal(await page.locator('#name-error').textContent(),'Select a department to begin.');
  const department=page.getByRole('combobox',{name:'Department'});
  assert(await department.evaluate(node=>document.activeElement===node&&node.getAttribute('aria-required')==='true'));
  await department.press('ArrowDown');
  const choices=page.getByRole('listbox',{name:'Department'});
  assert.deepEqual(await choices.getByRole('option').allTextContents(),
    ['Essity Outbound','Essity Inbound','Essity VAS','ResMed Outbound','ResMed Inbound','ResMed VAS','IVC','Office']);
  await department.press('End');
  assert.equal(await department.getAttribute('aria-activedescendant'),await choices.getByRole('option',{name:'Office'}).getAttribute('id'));
  await department.press('Escape');
  assert.equal(await choices.isVisible(),false);
  assert.equal(await page.locator('#department-value').inputValue(),'');

  await department.hover();
  assert.match(await department.evaluate(node=>getComputedStyle(node).cursor),/clicker-hover[.]png/);
  await department.click();
  const choice=choices.getByRole('option',{name:'Essity VAS',exact:true});
  await choice.hover();
  assert.match(await choice.evaluate(node=>getComputedStyle(node).cursor),/clicker-hover[.]png/);
  await page.mouse.down();
  assert.match(await choice.evaluate(node=>getComputedStyle(node).cursor),/clicker-click[.]png/);
  await page.mouse.up();
  assert.equal(await department.textContent(),'Essity VAS');
  assert.equal(await choices.isVisible(),false);

  await department.press('ArrowDown');
  await department.press('ArrowDown');
  await department.press('Enter');
  assert.equal(await page.locator('#department-value').inputValue(),'ResMed Outbound');
  await department.press('ArrowUp');
  await department.press('ArrowUp');
  await department.press('Enter');
  await page.locator('#start-form').evaluate(n=>n.requestSubmit());
  assert.deepEqual(await page.evaluate(()=>[qa.playerName,qa.playerEmail,qa.playerDepartment,qa.state]),['Alex','alex@example.com','Essity VAS','briefing']);
  const fits=async label=>{
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   const bad=await page.evaluate(()=>[...document.querySelectorAll('#app button,#app input,#app select,#app h1,#app .instruction-card,#app .results-game-card')].filter(n=>{
    const r=n.getBoundingClientRect();return r.width&&r.height&&getComputedStyle(n).visibility!=='hidden'&&(r.top< -1||r.left< -1||r.right>innerWidth+1||r.bottom>innerHeight+1);
   }).map(n=>n.className||n.id));
   assert.deepEqual(bad,[],label);
   assert(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight+1&&document.documentElement.scrollWidth<=innerWidth+1),label+' document fits');
  };
  for(const [width,height] of [[1920,1080],[1366,650],[1280,600],[1024,576],[800,500]]){
   await page.setViewportSize({width,height});await page.evaluate(()=>qa.landing());await fits('menu');
   await page.locator('#player-name').fill('Alex');await page.locator('#player-email').fill('alex@example.com');
   const fields=await page.locator('.menu-input-wrap input').evaluateAll(nodes=>nodes.map(n=>{const s=getComputedStyle(n);return {background:s.backgroundColor,color:s.color,fill:s.webkitTextFillColor};}));
   assert.deepEqual(fields[0],fields[1],'filled name and email use the same colors');
   assert(await page.locator('.menu-input-wrap').first().evaluate(wrap=>{
    const icon=wrap.querySelector('span'),input=wrap.querySelector('input'),s=getComputedStyle(icon),body=getComputedStyle(icon,'::after'),padding=parseFloat(getComputedStyle(input).paddingLeft);
    return parseFloat(s.left)+parseFloat(body.width)/2+6<padding&&parseFloat(s.top)>=0&&parseFloat(s.top)+parseFloat(s.height)+parseFloat(body.height)+6<=wrap.clientHeight;
   }),'name icon fits inside the input and leaves space before text');
   for(const id of await page.evaluate(()=>configs.map(c=>c.id))){
    await page.evaluate(id=>{qa.reset();document.body.classList.remove('menu-active','results-active');qa.gameConfigs=configs;qa.tasks=make('LAYOUT',new RNG('LAYOUT'));qa.index=configs.findIndex(c=>c.id===id);qa.playerName='Alex';qa.playerEmail='alex@example.com';qa.briefing();},id);
    await fits(id+' briefing');await page.evaluate(async()=>{qa.state='countdown';await qa.startGame();qa.stopTimer();});await fits(id+' gameplay');
    assert.equal(await page.locator('.overall,.terminal-status,.loading-guide,.quality-legend,.final-inspect,.final-footer p').count(),0,'redundant panels are removed');
    if(id==='barcode')assert(await page.locator('.seal-roll').isVisible(),'Film roll is visible');
    const hud=await page.locator('.competition-hud>div').evaluateAll(nodes=>nodes.map(n=>({column:getComputedStyle(n).gridColumn,image:getComputedStyle(n).backgroundImage})));
    assert(hud.every(n=>n.column==='auto'&&n.image==='none'),'all games use the shared HUD without baked-in labels');
    if(id==='loading'){
     const readable=await page.locator('.pallet-yard .load-pallet').evaluateAll(nodes=>nodes.every(n=>{
      const scale=Number(document.querySelector('#app').style.getPropertyValue('--screen-scale')),label=n.querySelector('.pallet-copy b');
      return parseFloat(getComputedStyle(label).fontSize)*scale>=12&&label.scrollWidth<=label.clientWidth+1&&!/LOAD (FIRST|LAST)/.test(n.textContent);
     }));
     assert(readable,'waiting pallet cities stay readable without LOAD FIRST/LAST');
     assert(await page.locator('.truck-cab>img,.rear-door>img').evaluateAll(ns=>ns.every(n=>getComputedStyle(n).objectFit==='contain')),'complete truck markers are shown');
    }
    if(id==='conveyor'){
     assert.equal(await page.locator('.parcel-copy span,.parcel-copy small').count(),0,'Conveyor omits gift ID and product name');
     assert.equal(await page.locator('.parcel-label>img').count(),1,'original label artwork retains header, barcode and QR');
     for(const variant of [0,1,2]){
      const visible=await page.evaluate(variant=>{
       const a=qa.active;cancelAnimationFrame(a.raf);a.data.parcels[a.index].variant=variant;a.spawn();a.x=a.trackStart+100;a.position();
       const box=a.box.getBoundingClientRect(),belt=document.querySelector('.conveyor').getBoundingClientRect(),label=a.box.querySelector('.parcel-copy b').getBoundingClientRect();
       const hit=document.elementFromPoint(label.left+label.width/2,label.top+label.height/2);
       return box.top>=belt.top-1&&box.bottom<=belt.bottom+1&&!!hit?.closest('[data-moving-box]');
      },variant);
      assert(visible,'all parcel variants fit the belt and their labels are not covered by trim');
     }
    }
    if(id==='picking'){
     assert(await page.locator('.picking-card-footer strong').evaluateAll(nodes=>nodes.every(n=>{
      const scale=Number(document.querySelector('#app').style.getPropertyValue('--screen-scale'));return parseFloat(getComputedStyle(n).fontSize)*scale>=18&&n.scrollWidth<=n.clientWidth+1;
     })),'picking SKUs stay at least 18 screen pixels');
     const boxes=[];
     for(let i=0;i<10;i++){await page.evaluate(i=>{qa.active.index=i;qa.active.draw();},i);assert.equal(await page.locator('.picking-card').count(),6);boxes.push(await page.locator('.picking-locations').boundingBox());}
     assert(boxes.every(b=>Math.abs(b.height-boxes[0].height)<1),'pallet grid keeps its height');
    }
   }
   await page.evaluate(()=>{qa.results=configs.map(c=>({id:c.id,name:c.name,score:100,max:c.max}));qa.finish();});await fits('results');
   const run=await page.evaluate(()=>JSON.parse(localStorage.getItem('christmas-logistics-leaderboard-v1')).runs.at(-1));assert.equal(run.email,'alex@example.com');
   await page.locator('#view-board').click();
   assert(!(await page.locator('.leaderboard').innerText()).includes('alex@example.com'));
   await page.locator('#modal-close').click();console.log(`${width}x${height}: all screens fit; six stable pallets; email saved and hidden from ranking`);
  }
  // Every allowed city must fit both waiting and loaded pallets, including phones.
  const cityCount=await page.evaluate(async()=>{window.cityLabels=(await import('./tasks.js?v=80')).LOADING_CITIES;return cityLabels.length;});
  for(const [width,height] of [[1920,1080],[1366,768],[1024,768],[390,844],[320,568]]){
   await page.setViewportSize({width,height});
   await page.evaluate(async()=>{qa.reset();document.body.classList.remove('menu-active','results-active');qa.gameConfigs=configs;qa.tasks=make('CITY-LABELS',new RNG('CITY-LABELS'));qa.index=configs.findIndex(c=>c.id==='loading');qa.playerName='CITY LABEL QA';qa.state='countdown';await qa.startGame();qa.stopTimer();});
   await page.waitForTimeout(100);
   for(const loaded of [false,true]){
    if(loaded)await page.evaluate(()=>qa.active.data.pallets.forEach((p,i)=>qa.active.place(p.id,i)));
    for(let offset=0;offset<cityCount;offset+=7){
     const clipped=await page.evaluate(offset=>{const cards=qa.active.data.pallets.map(p=>qa.active.cards.get(p.id));cards.forEach((c,i)=>{c.querySelector('.pallet-copy b').textContent=cityLabels[(offset+i)%cityLabels.length];});return cards.map(c=>{const label=c.querySelector('.pallet-copy b'),copy=c.querySelector('.pallet-copy'),a=label.getBoundingClientRect(),r=copy.getBoundingClientRect();return {city:label.textContent,clipped:label.scrollWidth>label.clientWidth+1||a.right>r.right+1||a.bottom>r.bottom+1};}).filter(x=>x.clipped);},offset);
     assert.deepEqual(clipped,[],`${width}x${height}: all European names fit ${loaded?'truck':'yard'} labels`);
    }
    await page.screenshot({path:`/tmp/ceva-european-cities-${width}-${loaded?'truck':'yard'}.png`});
   }
  }
  console.log('All 48 European city names fit waiting and loaded pallet labels on five desktop/tablet/phone viewports.');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
