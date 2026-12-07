import {artUrl} from "./art-url.js?v=82";
import {createGameProtocol} from './game-protocol.js?v=83';
import {createGameAnalytics} from './analytics.js?v=83';
import {startDailyBackups} from "./backup-store.js?v=43";
import {installEditingCursor} from "./editing-cursor.js?v=74";
import { CompetitionSettings, LeaderboardManager, SqlLeaderboardStore, leaderboardCsv, normalizeName } from "./storage.js?v=64";
import { ArcadeEffects, animateNumber } from "./effects.js?v=58";
import { SeededRandom, createRunId, createRunSeed } from "./rng.js?v=20";
import { GAME_CONFIGS, TRANSITION_SECONDS, buildCompetition, buildGameOrder } from "./tasks.js?v=80";
import { MINIGAME_CLASSES } from "./minigames.js?v=82";
import { sumScores } from "./scoring.js?v=81";
import { StageGuard } from "./lifecycle.js?v=23";
import { assetLoader, ASSET_PRIORITY } from "./asset-loader.js?v=82";
import { COMMON_ASSETS, GAME_ASSETS, COMPETITION_ASSETS, GAMEPLAY_BACKGROUNDS } from "./asset-manifest.js?v=82";

const DEPARTMENTS = Object.freeze([
  "Essity Outbound", "Essity Inbound", "Essity VAS",
  "ResMed Outbound", "ResMed Inbound", "ResMed VAS",
  "IVC", "Office"
]);

const $=(selector,root=document)=>root.querySelector(selector);
const esc=value=>String(value).replace(/[&<>'"]/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;","'":"&#39;",'"':"&quot;"}[char]));
function bindDepartmentPicker(trigger, input, list, error) {
  const options = [...list.querySelectorAll('button')];
  let activeIndex = 0;

  const highlight = index => {
    options[activeIndex].removeAttribute('data-active');
    activeIndex = Math.max(0, Math.min(options.length - 1, index));
    const option = options[activeIndex];
    option.setAttribute('data-active', '');
    trigger.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({block: 'nearest'});
  };

  const open = fallbackIndex => {
    list.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    const selected = options.findIndex(option => option.value === input.value);
    highlight(selected < 0 ? fallbackIndex : selected);
  };

  const close = () => {
    list.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    trigger.removeAttribute('aria-activedescendant');
  };

  const choose = option => {
    input.value = option.value;
    trigger.textContent = option.textContent;
    trigger.removeAttribute('data-placeholder');
    if(trigger.hasAttribute('aria-invalid'))error.textContent = '';
    trigger.removeAttribute('aria-invalid');
    options.forEach(item => item.setAttribute('aria-selected', String(item === option)));
    close();
    trigger.focus({preventScroll: true});
  };

  trigger.onclick = () => {
    if(list.hidden){
      trigger.focus({preventScroll: true});
      open(0);
    }else close();
  };
  trigger.onblur = close;
  // Keep keyboard focus on the combobox while clicking an option.
  list.onmousedown = event => {
    if(event.target.closest('button'))event.preventDefault();
  };
  list.onclick = event => {
    const option = event.target.closest('button');
    if(option)choose(option);
  };
  trigger.onkeydown = event => {
    const {key} = event;
    if(key === 'ArrowDown' || key === 'ArrowUp'){
      event.preventDefault();
      const direction = key === 'ArrowDown' ? 1 : -1;
      if(list.hidden)open(direction === 1 ? 0 : options.length - 1);
      else highlight(activeIndex + direction);
    }else if(!list.hidden && (key === 'Home' || key === 'End')){
      event.preventDefault();
      highlight(key === 'Home' ? 0 : options.length - 1);
    }else if(!list.hidden && (key === 'Enter' || key === ' ')){
      event.preventDefault();
      choose(options[activeIndex]);
    }else if(!list.hidden && key === 'Escape'){
      event.preventDefault();
      close();
    }
  };
}

// Only native image drags are cancelled; inputs and custom pointer gestures stay native.
document.addEventListener("dragstart",event=>{
  if(event.target.closest?.("#app img,#modal img,.drag-ghost")&&!event.target.closest('[contenteditable]:not([contenteditable="false"])'))event.preventDefault();
});
document.addEventListener("contextmenu",event=>event.preventDefault());
for(const type of ["pointerdown","pointerup","mousedown","mouseup","auxclick"]){
  document.addEventListener(type,event=>{if(event.button===2){event.preventDefault();event.stopImmediatePropagation();}},true);
}

// Fit a complete design canvas to the browser content area (excluding browser chrome).
function fitViewport(){
  const viewport=window.visualViewport;
  const width=Math.min(window.innerWidth,viewport?.width||window.innerWidth);
  const height=Math.min(window.innerHeight,viewport?.height||window.innerHeight);
  const phone=matchMedia("(max-width:600px), (max-width:950px) and (pointer:coarse) and (max-height:500px)").matches;
  const scale=phone?1:Math.min(1,width/1100,height/820);
  app.style.setProperty("--screen-scale",scale);
  app.style.setProperty("--screen-width",`${width/scale}px`);
  app.style.setProperty("--screen-height",`${height/scale}px`);
}

document.addEventListener("visibilitychange",()=>document.documentElement.classList.toggle("motion-suspended",document.hidden));
const TEST_MODE=/\/tests?(?:\/index\.html|\/)?$/.test(location.pathname);
const protocol=TEST_MODE?null:await createGameProtocol();

const settings=new CompetitionSettings();
const analytics=TEST_MODE?{setPlaying(){},completed(){}}:createGameAnalytics();
const app=$("#app"),modal=$("#modal"),modalContent=$("#modal-content"),leaderboard=new LeaderboardManager(new SqlLeaderboardStore());
window.addEventListener("resize",fitViewport);
window.visualViewport?.addEventListener("resize",fitViewport);
leaderboard.store.onchange=()=>{if(modal.open&&modal.classList.contains("leaderboard-modal"))showLeaderboard(modal.dataset.currentRun||"",false);};
if(!TEST_MODE){void leaderboard.store.sync();window.addEventListener("online",()=>void leaderboard.store.sync());}
fitViewport();
const RESULT_ICONS={
  picking:"speed-picking",
  conveyor:"conveyor-rush",
  barcode:"pallet-sealing",
  packing:"packing-tetris",
  detective:"wms-detective",
  loading:"truck-loading",
  memory:"memory-challenge",
  quality:"quality-control",
  final:"final-dispatch"
};

export class CompetitionManager {
  constructor({root=app,seed=null,loader=assetLoader}={}){this.root=root;this.debugSeed=seed;this.loader=loader;this.flowSerial=0;this.guard=new StageGuard(()=>this.now());this.interfaceEffects=new ArcadeEffects();this.interfaceEffects.bindPress(root);this.interfaceEffects.bindPress(modal);this.reset();}
  now(){return this.testMode?.clock.deadlineNow()??performance.now();}
  cancelFlashFrame(){if(this.testMode)this.testMode.clock.cancel(this.flashFrame);else cancelAnimationFrame(this.flashFrame);}
  clearReturnTimer(){clearTimeout(this.returnTimer);this.returnTimer=null;this.returnDeadline=null;}
  armReturnTimer(milliseconds){this.clearReturnTimer();this.returnDeadline=Date.now()+milliseconds;this.returnState=this.state;this.returnTimer=setTimeout(()=>this.checkReturnTimer(),milliseconds);}
  checkReturnTimer(){if(!this.returnDeadline||Date.now()<this.returnDeadline)return;if(this.state!==this.returnState){this.clearReturnTimer();return;}if(modal.open)modal.close();this.reset();this.landing();}
  reset(){this.retryingSave=false;protocol?.abandon();this.testMode?.resetPause();this.clearReturnTimer();this.flowSerial++;this.briefingVersion=(this.briefingVersion||0)+1;this.preparedStage?.wrapper.remove();this.preparedStage=null;this.stageReady=false;this.state="menu";this.runId=null;this.cancelScoreAnimation?.();this.cancelScoreAnimation=null;this.stopTimer();this.active?.cleanup();this.effects?.destroy();this.active=null;this.playerName="";this.playerEmail="";this.playerDepartment="";this.index=-1;this.scores={};this.results=[];this.totalCorrect=0;this.totalAttempts=0;this.totalMistakes=0;this.transitioning=false;}
  landing(prefill="") {
    if(this.testMode)return this.testMode.exit();
    this.clearReturnTimer();
    this.state="menu";
    this.stopTimer();
    this.active?.cleanup();
    document.body.classList.remove("results-active");
    document.body.classList.add("menu-active");
    this.root.innerHTML=`
      <section class="menu-screen" aria-labelledby="menu-title">
        <div class="menu-content">
          <h1 id="menu-title"><span>CHRISTMAS</span><strong>LOGISTICS CHALLENGE</strong></h1>
          <p class="menu-details">9 GAMES <i>•</i> 3 MINUTES <i>•</i> 1,000 POINTS</p>
          <form class="menu-form" id="start-form" autocomplete="off" novalidate>
            <label class="visually-hidden" for="player-name">Participant name</label>
            <div class="menu-input-wrap">
              <span aria-hidden="true"></span>
              <input id="player-name" name="competition-participant" maxlength="24" value="${esc(prefill)}" placeholder="Enter your name..." autocomplete="one-time-code" data-lpignore="true" data-form-type="other" spellcheck="false">
            </div>
            <label class="visually-hidden" for="player-email">Participant email</label>
            <div class="menu-input-wrap menu-email-wrap">
              <svg class="menu-email-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m3 6 9 7 9-7"/></svg>
              <input id="player-email" name="competition-contact" type="email" maxlength="254" placeholder="Enter your email..." autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" data-lpignore="true" data-1p-ignore data-form-type="other" required aria-describedby="name-error">
            </div>
            <div class="menu-input-wrap menu-department-wrap">
              <label id="department-label" class="visually-hidden" for="player-department">Department</label>
              <button id="player-department" class="menu-department-trigger" type="button" role="combobox" aria-labelledby="department-label" aria-controls="department-options" aria-expanded="false" aria-required="true" aria-describedby="name-error" data-placeholder>Select department (required)</button>
              <input id="department-value" type="hidden" name="department">
              <div id="department-options" class="menu-department-options" role="listbox" aria-labelledby="department-label" hidden>
                ${DEPARTMENTS.map((department,index)=>`<button id="department-option-${index}" type="button" role="option" aria-selected="false" tabindex="-1" value="${department}">${department}</button>`).join("")}
              </div>
            </div>
            <div class="menu-error" id="name-error" aria-live="polite"></div>
            <button class="menu-start" type="submit"><i aria-hidden="true"></i><span>START GAME</span></button>
            <button class="menu-leaderboard" type="button" id="leaderboard-button"><span aria-hidden="true">🏆</span> VIEW LEADERBOARD</button>
          </form>
        </div>
      </section>`;
    if(protocol?.available===false)this.root.querySelector('.menu-details').textContent='PRACTICE MODE · LOCAL RESULTS ONLY';

    const departmentTrigger=$("#player-department"), departmentValue=$("#department-value");
    bindDepartmentPicker(departmentTrigger,departmentValue,$("#department-options"),$("#name-error"));

    $("#start-form").onsubmit=event=>{
      event.preventDefault();
      if(this.state!=="menu")return;
      const nameInput=$("#player-name"),emailInput=$("#player-email"),error=$("#name-error");
      const name=nameInput.value.trim().replace(/\s+/g," ");
      const email=emailInput.value.trim();
      const department=departmentValue.value;
      emailInput.value=email;
      if(!name){
        error.textContent="Enter a participant name to begin.";
        return nameInput.focus();
      }
      if(!email||!emailInput.validity.valid){
        error.textContent="Enter a valid email address to begin.";
        return emailInput.focus();
      }
      if(!DEPARTMENTS.includes(department)){
        error.textContent="Select a department to begin.";
        departmentTrigger.setAttribute("aria-invalid","true");
        return departmentTrigger.focus();
      }
      error.textContent="";
      this.playerName=name;
      this.playerEmail=email;
      this.playerDepartment=department;
      this.prepare();
    };
    $("#leaderboard-button").onclick=()=>showLeaderboard();
    this.preloadInBackground();
  }
  preloadInBackground(){
    this.loader.preload([...COMMON_ASSETS.filter(path=>path.includes("/menu/")),...COMMON_ASSETS.filter(path=>path.includes("/cursor/"))],()=>{},{priority:ASSET_PRIORITY.HIGH}).catch(()=>{});
    if(this.backgroundScheduled)return;this.backgroundScheduled=true;
    const run=()=>{this.backgroundPreload=this.loader.preload(COMPETITION_ASSETS,()=>{},{priority:ASSET_PRIORITY.LOW}).catch(()=>{});};
    if(globalThis.requestIdleCallback)requestIdleCallback(run,{timeout:500});else setTimeout(run,0);
  }
  prepare(){
    if(protocol&&protocol.available!==false)return this.prepareVerified();
    if(this.state!=="menu")return;
    this.stopTimer();this.active?.cleanup();this.effects?.destroy();this.active=null;
    document.body.classList.remove("menu-active");this.scores={};this.results=[];this.totalCorrect=0;this.totalAttempts=0;this.totalMistakes=0;this.index=-1;
    this.runId=createRunId();this.runSeed=this.debugSeed||createRunSeed();this.eventId=settings.getEventId();this.startedAt=new Date().toISOString();
    const rng=new SeededRandom(this.runSeed);this.gameConfigs=buildGameOrder(rng.fork("game-order"));this.tasks=buildCompetition(this.runSeed,rng);
    ++this.flowSerial;this.state="between";this.next();
  }
  async prepareVerified(){
    if(this.state!=='menu')return;this.state='connecting';const serial=++this.flowSerial;
    try{const plan=await protocol.start(this.playerName,this.playerEmail,this.playerDepartment);if(serial!==this.flowSerial)return;
      this.stopTimer();this.scores={};this.results=[];this.totalCorrect=0;this.totalAttempts=0;this.totalMistakes=0;this.index=-1;
      this.runId=plan.id;this.runSeed=plan.seed;this.eventId=settings.getEventId();this.startedAt=new Date().toISOString();this.gameConfigs=plan.configs;this.tasks=plan.tasks;document.body.classList.remove('menu-active');this.state='between';this.next();
    }catch{if(serial!==this.flowSerial)return;this.state='menu';const message=this.root.querySelector('#name-error');if(message)message.textContent='The game server is unavailable. Please reconnect and try again.';}
  }
  next(){
    if(this.state!=="between")return;this.index++;
    if(this.index>=this.gameConfigs.length)return this.finish();this.briefing();
  }
  briefing(){
    this.interfaceEffects.clearPress();this.preparedStage?.wrapper.remove();this.active?.cleanup();this.effects?.destroy();this.preparedStage=null;this.stageReady=false;this.deadline=null;this.state="briefing";this.armReturnTimer(180000);this.transitioning=false;const config=this.gameConfigs[this.index];
    const words=config.name.split(" "),last=words.pop(),progress=Array.from({length:9},(_,i)=>`<li class="${i<this.index?"completed":i===this.index?"current":"upcoming"}" ${i===this.index?'aria-current="step"':""}><span class="visually-hidden">Challenge ${i+1}: ${i<this.index?"completed":i===this.index?"current":"upcoming"}</span></li>`).join("");
    this.root.innerHTML=`<section class="warehouse-gate" style="--gate-background:url('${artUrl(GAMEPLAY_BACKGROUNDS[config.id])}')" aria-labelledby="mission-title"><div class="gate-panel briefing-panel">
      <svg class="mission-frame" viewBox="0 0 760 900" preserveAspectRatio="none" aria-hidden="true"><path d="M20 55 L48 24 H300 L330 52 H738 M738 52 H752 M20 55 V275 L34 291 V784 L52 805 H145 L160 825 H710"/><path class="frame-gold" d="M29 130 V232 M29 692 V769"/><path class="frame-detail" d="M328 72 H435 M58 844 H153"/></svg>
      <div class="mission-identification"><p class="mission-kicker"><i aria-hidden="true"></i> MISSION BRIEFING</p><div class="eyebrow">CHALLENGE ${this.index+1} / 9</div><ol class="mission-progress" aria-label="Challenge progress">${progress}</ol></div>
      <div class="mission-heading"><div class="mission-icon-frame"><img draggable="false" class="briefing-icon" src="assets/results/icons/${RESULT_ICONS[config.id]}.svg" alt=""></div><h1 id="mission-title"><span>${esc(words.join(" "))}</span><em>${esc(last)}</em></h1></div>
      <div class="mission-copy"><p class="briefing-objective">${config.instruction}</p><p class="briefing-hint">${config.hint}</p></div>
      <div class="briefing-facts"><span class="mission-clock" aria-hidden="true">◷</span><span>${config.action}</span><strong>${config.time} SECONDS</strong></div>
      <div class="mission-action"><button class="primary industrial-primary" id="ready-button" disabled><span>I'M READY</span><b aria-hidden="true">›</b></button><div class="challenge-readiness" id="challenge-readiness" role="status" aria-live="polite">Preparing challenge...</div></div>
      <p class="mission-paused"><span aria-hidden="true">ⓘ</span> The clock is paused until you begin.</p>
    </div><figure class="briefing-demo" aria-label="How to play ${esc(config.name)}"><figcaption>HOW TO PLAY</figcaption><img src="${artUrl(`assets/tutorials/gameplay/${config.id}.gif`)}" alt="Animated example: ${esc(config.instruction)}" draggable="false" decoding="async"></figure></section>`;
    $("#ready-button",this.root).onclick=()=>{if(this.state!=="briefing"||!this.stageReady)return;this.state="countdown";this.countdown(3,this.flowSerial);};this.testMode?.decorate(this.root,"briefing");this.prepareBriefing();
  }
  async prepareBriefing(){
    const serial=this.flowSerial,index=this.index,version=++this.briefingVersion,config=this.gameConfigs[index];
    const valid=()=>serial===this.flowSerial&&index===this.index&&version===this.briefingVersion&&this.state==="briefing";
    this.stageReady=false;$("#ready-button",this.root).disabled=true;$("#challenge-readiness",this.root).textContent="Preparing challenge...";
    const next=this.gameConfigs[index+1];
    try{
      const preparing=this.loadStage(config,valid);
      if(next)this.loader.preload(GAME_ASSETS[next.id],()=>{},{priority:ASSET_PRIORITY.MEDIUM}).catch(()=>{});
      const stage=await preparing;if(!valid()||!stage)return;
      this.stageReady=true;$("#ready-button",this.root).disabled=false;$("#challenge-readiness",this.root).textContent="";
    }catch{
      if(!valid())return;this.active?.cleanup();this.effects?.destroy();this.preparedStage?.wrapper.remove();this.preparedStage=null;
      $("#challenge-readiness",this.root).innerHTML='<span>Challenge images could not be prepared. The clock is paused.</span><button class="secondary" id="retry-challenge">RETRY CHALLENGE</button>';
      $("#retry-challenge",this.root).onclick=()=>{if(valid())this.prepareBriefing();};
    }
  }
  async loadStage(config,valid=()=>true){
    await this.loader.preload([...GAME_ASSETS[config.id],`assets/results/icons/${RESULT_ICONS[config.id]}.svg`],()=>{},{priority:ASSET_PRIORITY.HIGH});
    if(!valid())return null;
    const stage=this.preparedStage=this.buildStage(config);stage.active.prepare?.();
    await this.loader.decodeDom(stage.shell);
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    if(!valid()){stage.active.cleanup();stage.effects.destroy();stage.wrapper.remove();return null;}
    stage.active.syncGeometry?.();return stage;
  }
  countdown(value,serial=this.flowSerial){
    if(serial!==this.flowSerial||this.state!=="countdown")return;this.clearReturnTimer();
    this.interfaceEffects.clearPress();this.root.innerHTML=value===0?'<div class="countdown go">GO!</div>':`<div class="countdown">${value}</div>`;
    if(this.preparedStage)this.root.append(this.preparedStage.wrapper);
    this.testMode?.decorate(this.root,"countdown");
    this.transitionHandle=setTimeout(()=>value===0?this.startGame():this.countdown(value-1,serial),value===0?350:850);
  }
  buildStage(config){
    const GameClass=MINIGAME_CLASSES[config.id],container=document.createElement("div");let token;
    container.innerHTML=`<section class="competition-shell stage-preparing" data-game="${config.id}" style="--game-background:url('${artUrl(GAMEPLAY_BACKGROUNDS[config.id])}')"><div class="competition-hud"><div><small>PLAYER</small><strong>${esc(this.playerName)}</strong></div><div><small>MINIGAME</small><strong>${this.index+1} / 9 · ${config.name}</strong></div><div><small>SCORE</small><strong id="score-value">${sumScores(this.scores)} / ${this.testMode?config.max:1000}</strong></div><div class="clock"><small>TIME</small><strong id="stage-time">${config.time.toFixed(1)}</strong></div></div><header class="minigame-head"><div><div class="eyebrow">CHALLENGE ${String(this.index+1).padStart(2,"0")}</div><h1>${config.name}</h1></div><div class="instruction-card"><strong>${config.action}</strong><span>${config.instruction}</span><small>${config.hint}</small></div></header><div class="minigame-root" id="minigame-root"></div><div class="score-flash" id="score-flash" aria-live="polite"></div></section>`;
    const shell=container.firstElementChild,wrapper=document.createElement("div");wrapper.className="stage-preparation";wrapper.setAttribute("aria-hidden","true");wrapper.inert=true;wrapper.append(shell);this.root.append(wrapper);
    this.effects=new ArcadeEffects($("#minigame-root",shell),this.testMode?.clock);const context={trace:!this.testMode&&protocol?.game?event=>protocol.record(event):null,clock:this.testMode?.clock,isActive:()=>!this.testMode?.clock.paused&&this.state==="playing"&&this.guard.allows(token),root:$("#minigame-root",shell),data:this.tasks[config.id],config,remaining:()=>this.deadline===null?config.time:Math.max(0,(this.deadline-this.now())/1000),flash:(symbol,text)=>this.flash(symbol,text),feedback:(kind,text,anchor)=>this.effects.feedback(kind,text,anchor),selection:text=>this.effects.selection(text),motion:(node,kind,duration)=>this.effects.pulse(node,kind,duration),transfer:(source,target)=>this.effects.transfer(source,target),update:()=>this.updateHud(),finish:()=>this.completeGame(token)};
    const active=this.active=new GameClass().init(context);active.render();
    this.testMode?.decorate(shell,"playing");
    return {wrapper,shell,active,effects:this.effects,activate:newToken=>{token=newToken;}};
  }
  async startGame(){
    if(this.state!=="countdown")return;this.clearReturnTimer();this.interfaceEffects.clearPress();const serial=this.flowSerial,config=this.gameConfigs[this.index];this.state="building";this.pendingResult=null;
    try{
      const stage=this.preparedStage||await this.loadStage(config,()=>serial===this.flowSerial&&this.state==="building");
      if(serial!==this.flowSerial||!stage)return;
      this.root.replaceChildren(stage.shell);this.preparedStage=null;
      stage.active.syncGeometry?.();stage.active.measureTrack?.(true);
      stage.shell.classList.remove("stage-preparing");
      if(!this.testMode&&protocol?.game){await protocol.begin(config.id);if(serial!==this.flowSerial)return;}
      const token=this.guard.begin(config.time);this.deadline=this.guard.deadline;this.stageToken=token;stage.activate(token);this.state="playing";
      stage.active.start();analytics.setPlaying(true);
      this.timer=setInterval(()=>{if(this.stageToken!==token||this.state!=="playing"||this.testMode?.clock.paused)return;this.updateHud();if(this.now()>=this.deadline)this.completeGame(token);},50);this.updateHud();
    }catch{
      if(serial!==this.flowSerial)return;this.briefing();
    }
  }
  updateHud(finalScore){
    if(!this.active||this.state!=="playing"||this.testMode?.clock.paused)return;
    const remaining=Math.max(0,(this.deadline-this.now())/1000);
    const stage=$("#stage-time"),scoreNode=$("#score-value"),liveScore=Math.min(this.gameConfigs[this.index].max,finalScore??this.pendingResult?.score??this.active.liveScore??this.active.score()),displayScore=Math.min(1000,sumScores(this.scores)+liveScore);
    if(scoreNode&&scoreNode.dataset.score!==String(displayScore)){const previous=Number(scoreNode.dataset.score);scoreNode.dataset.score=String(displayScore);scoreNode.textContent=`${displayScore} / ${this.testMode?this.gameConfigs[this.index].max:1000}`;if(displayScore>previous)this.effects.pulse(scoreNode,"score-changed",250);}
    if(stage){stage.textContent=remaining.toFixed(1);stage.classList.toggle("critical",remaining<5);}
  }

  flash(symbol,text){const node=$("#score-flash");if(!node)return;node.textContent=`${symbol} ${text}`;node.classList.remove("show");this.cancelFlashFrame();const reveal=()=>{if(this.state==="playing")node.classList.add("show");};this.flashFrame=this.testMode?this.testMode.clock.frame(reveal):requestAnimationFrame(reveal);}

  completeGame(token=this.stageToken){if(this.state!=="playing"||this.testMode?.clock.paused||this.transitioning||!this.guard.complete(token))return;this.transitioning=true;const config=this.gameConfigs[this.index],result=this.pendingResult||this.active.complete();this.updateHud(result.score);this.state="transition";this.stopTimer();this.active.cleanup();this.effects?.destroy();this.scores[config.id]=Math.min(config.max,result.score);this.results.push({...result,id:config.id,name:config.name,max:config.max});if(!this.testMode&&protocol?.game){const resultIndex=this.results.length-1,resultSerial=this.flowSerial;void protocol.end().then(verified=>{if(verified&&resultSerial===this.flowSerial&&this.results[resultIndex]?.id===config.id){this.results[resultIndex]=verified;this.scores[config.id]=verified.score;}});}this.totalCorrect+=result.correct;this.totalAttempts+=result.attempts;this.totalMistakes+=result.mistakes;if(this.testMode){this.testMode.complete(config,result);return;}if(config.id==="barcode"&&this.active.sim?.sealed){this.transitioning=false;this.state="between";this.next();return;}if(this.index===this.gameConfigs.length-1)return this.finish();const total=sumScores(this.scores);this.root.innerHTML=`<section class="stage-transition" style="--transition-background:url('${artUrl(GAMEPLAY_BACKGROUNDS[config.id])}')"><div class="eyebrow">MISSION COMPLETE</div><h1>${config.name}</h1><p class="completion-note">${({barcode:"PALLET SEALED",detective:"REPORT SUBMITTED",quality:"REPORT SUBMITTED",memory:"MANIFEST LOCKED",loading:"LOAD CONFIRMED",packing:"PALLET COMPLETE"})[config.id]||"TASK CONFIRMED"}</p><strong>+<b id="earned-points">0</b></strong><span>/ ${config.max} POINTS</span><div class="transition-track"><i></i></div><small>${this.index===this.gameConfigs.length-1?"CALCULATING FINAL RESULT":"NEXT: "+this.gameConfigs[this.index+1].name}</small><b>TOTAL ${total} / 1000</b></section>`;this.cancelTransitionScore=animateNumber($("#earned-points"),this.scores[config.id],450);const serial=this.flowSerial;this.transitionHandle=setTimeout(()=>{if(serial!==this.flowSerial)return;this.transitioning=false;this.state="between";this.next();},TRANSITION_SECONDS*1000);}
  stopTimer(){analytics.setPlaying(false);this.interfaceEffects?.clearPress();this.cancelTransitionScore?.();this.cancelTransitionScore=null;this.cancelFlashFrame();this.flashFrame=null;if(this.timer)clearInterval(this.timer);this.timer=null;if(this.transitionHandle)clearTimeout(this.transitionHandle);this.transitionHandle=null;this.stageToken=null;this.guard?.cancel();}
  async finish(){
    if(this.testMode)return this.testMode.exit();
    if(this.state==="results"&&!this.retryingSave)return;this.retryingSave=false;this.state="results";this.stopTimer();this.clearReturnTimer();this.cancelScoreAnimation?.();this.effects?.destroy();
    let score=sumScores(this.scores);const previousRecord=leaderboard.getHighScore();let accuracy=this.totalAttempts?Math.round(this.totalCorrect/this.totalAttempts*100):0;const timestamp=new Date().toISOString();let run={id:this.runId,name:this.playerName,email:this.playerEmail,department:this.playerDepartment,normalizedName:normalizeName(this.playerName),score,accuracy,mistakes:this.totalMistakes,averageResponseTime:0,minigameScores:this.scores,timestamp,competitionSeed:this.runSeed,runSeed:this.runSeed,eventId:this.eventId,startedAt:this.startedAt,debugSeed:!!this.debugSeed};
    let ranked=false,saveError=null;const finishSerial=this.flowSerial;
    if(protocol?.game){try{run=await protocol.finish();score=run.score;accuracy=run.accuracy;this.totalMistakes=run.mistakes;this.scores=run.minigameScores;leaderboard.store.remote=[...leaderboard.store.remote.filter(r=>r.id!==run.id),run];leaderboard.store.online=true;ranked=true;}catch(error){saveError=error;}}
    if(finishSerial!==this.flowSerial)return;
    analytics.completed(run);
    const failedRanked=!!protocol?.game&&!ranked,canRetry=failedRanked&&!protocol.failed&&saveError?.retryable;
    const board=ranked?leaderboard.getLeaderboard():failedRanked?[]:leaderboard.saveRun(run),rank=board.findIndex(row=>row.id===run.id)+1,isRecord=!failedRanked&&score>previousRecord;
    document.body.classList.remove("menu-active");
    document.body.classList.add("results-active");
    const gameCards=this.results.map(result=>{
      const percent=Math.max(0,Math.min(100,result.max?result.score/result.max*100:0));
      const icon=RESULT_ICONS[result.id];
      return `<article class="results-game-card"><img draggable="false" src="assets/results/icons/${icon}.svg" alt=""><div class="results-game-copy"><div><h3>${esc(result.name)}</h3><strong>${result.score} <small>/ ${result.max}</small></strong></div><div class="results-progress" role="progressbar" aria-label="${esc(result.name)} score" aria-valuemin="0" aria-valuemax="${result.max}" aria-valuenow="${result.score}"><i style="width:${percent}%"></i></div></div></article>`;
    }).join("");
    this.root.innerHTML=`<section class="results-screen ${isRecord?"new-record":""} ${failedRanked||!leaderboard.lastSaveSucceeded?"storage-failed":""}" aria-labelledby="results-title">
      <header class="results-header"><div><p class="mission-kicker" id="result-save-status" data-save-state="${ranked?'saved':failedRanked?'unconfirmed':'practice'}">${ranked?'SAVED TO LEADERBOARD':failedRanked?'LEADERBOARD SAVE NOT CONFIRMED':'LOCAL PRACTICE · NOT IN COMPETITION'}</p><h1 id="results-title">${failedRanked?'SAVE NOT CONFIRMED':'CHRISTMAS RUN COMPLETE'}</h1></div>${isRecord?`<span class="results-record-badge">${ranked?'NEW COMPETITION RECORD':'LOCAL PRACTICE RECORD'}</span>`:""}</header>
      <section class="results-summary" aria-label="Run summary"><div class="results-player hud-card"><span>PLAYER</span><strong>${esc(this.playerName)}</strong></div>
      <section class="results-final-score hud-card"><img draggable="false" src="assets/results/icons/score-star.svg" alt=""><div><span>FINAL SCORE</span><strong><b id="final-score">0</b><small>/ 1000</small></strong></div></section>
      <section class="results-rank hud-card"><img draggable="false" src="assets/results/icons/rank-trophy.svg" alt=""><div><span>${ranked?'RANK':failedRanked?'NOT CONFIRMED':'LOCAL RANK'}</span><strong>${rank>0?'#'+rank:'—'}</strong><small>COMPETITION RECORD <b>${failedRanked?'—':board[0]?.score??score}</b></small></div></section>
      <section class="results-stats" aria-label="Run statistics"><div class="hud-card"><img draggable="false" src="assets/results/icons/accuracy.svg" alt=""><span>ACCURACY</span><strong>${accuracy}%</strong></div><div class="hud-card"><img draggable="false" src="assets/results/icons/mistakes.svg" alt=""><span>MISTAKES</span><strong>${this.totalMistakes}</strong></div><div class="hud-card"><img draggable="false" src="assets/results/icons/challenges.svg" alt=""><span>CHALLENGES</span><strong>${this.results.length} / 9</strong></div></section></section>
      <section class="results-games" aria-label="Challenge results">${gameCards}</section>
      ${failedRanked?`<div class="storage-warning" role="alert"><span>${canRetry?"Server save is not confirmed. Keep this page open and retry.":"Save could not be confirmed. Please contact the organizer before leaving this page."}</span>${canRetry?'<button class="industrial-secondary" id="retry-save">RETRY SAVE</button>':""}</div>`:leaderboard.lastSaveSucceeded?"":'<div class="storage-warning" role="alert"><span>This result could not be saved permanently. Export your results before closing this page.</span><button class="secondary" id="export-unsaved">EXPORT CSV</button></div>'}<div class="results-actions"><button class="industrial-primary" id="return-start" aria-label="Return to Start"><span>RETURN TO START</span></button><button class="industrial-secondary" id="view-board" aria-label="Leaderboard"><span>LEADERBOARD</span></button></div>
    </section>`;
    $("#return-start").onclick=()=>{this.reset();this.landing();};
    $("#view-board").onclick=()=>showLeaderboard(run.id);if($("#export-unsaved"))$("#export-unsaved").onclick=downloadCsv;
    if(!ranked&&!failedRanked){const notice=document.createElement('p');notice.className='local-note';notice.setAttribute('role','status');notice.textContent=protocol?.game?'Server confirmation unavailable · local result shown. Check the leaderboard after reconnecting.':'Local practice result · not entered into the shared ranking.';this.root.querySelector('.results-header').after(notice);}
    if(canRetry)$("#retry-save").onclick=()=>{const button=$("#retry-save");button.disabled=true;button.textContent="SAVING…";this.retryingSave=true;void this.finish();};
    if(!failedRanked)this.armReturnTimer(120000);
    this.cancelScoreAnimation=animateNumber($("#final-score"),score,900);
    this.effects=new ArcadeEffects(this.root);
    if(isRecord)this.effects.burst($(".results-final-score"));
    if(!failedRanked&&this.active?.action)this.effects.acknowledge(this.active.action==="RELEASE"?"SHIPMENT RELEASED":"SHIPMENT ON HOLD",this.active.action==="RELEASE"?"release":"hold");
  }
}

export const manager=new CompetitionManager();
for(const type of ["focus","pageshow"])window.addEventListener(type,()=>manager.checkReturnTimer());
document.addEventListener("visibilitychange",()=>{if(!document.hidden)manager.checkReturnTimer();});
// Align the resting table viewport to whole natural-height rows, including its sticky header.
function fitLeaderboardRows(){
  if(!modal.open||!modal.classList.contains("leaderboard-modal"))return;
  const scroll=$(".leaderboard-scroll",modal),row=$("tbody tr",modal);if(!scroll||!row)return;
  scroll.style.flexBasis="auto";
  const header=$("thead",scroll).getBoundingClientRect().height,rowHeight=row.getBoundingClientRect().height;
  if(scroll.scrollHeight>scroll.clientHeight&&rowHeight){const rows=Math.max(1,Math.floor((scroll.clientHeight-header)/rowHeight)),style=getComputedStyle(scroll);scroll.style.flexBasis=`${header+rows*rowHeight+parseFloat(style.borderTopWidth)+parseFloat(style.borderBottomWidth)}px`;}
}
window.addEventListener("resize",()=>{if(modal.open&&modal.classList.contains("leaderboard-modal"))requestAnimationFrame(fitLeaderboardRows);});
function showLeaderboard(current="",refresh=true){
  if(refresh&&manager.state==="results")manager.armReturnTimer(120000);
  modal.dataset.currentRun=current;
  if(refresh)void leaderboard.store.sync();
  manager.loader.preload(COMMON_ASSETS.filter(path=>path.includes("/leaderboard/")),()=>{},{priority:ASSET_PRIORITY.HIGH}).catch(()=>{});
  const rows=leaderboard.getLeaderboard();
  const tableRows=rows.map((row,index)=>{
    const department=typeof row.department==="string"?row.department.trim():"";
    const rank=index<3?`<img draggable="false" src="assets/leaderboard/medal-${index+1}.webp" alt="${index+1}${index===0?"st":index===1?"nd":"rd"} place">`:index+1;
    const date=new Date(row.timestamp).toLocaleString("en-GB",{year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit"});
    return `<tr class="${index<3?`podium podium-${index+1}`:""} ${row.id===current?"current":""}">
      <td>${rank}</td>
      <td>${esc(row.name)}<small class="leaderboard-department-mobile">${department?`Dept. ${esc(department)}`:"Department unavailable"}</small></td>
      <td>${row.score}</td><td class="leaderboard-department">${esc(department||"—")}</td><td>${row.accuracy}%</td>
      <td><time datetime="${esc(row.timestamp)}">${date}</time></td>
    </tr>`;
  }).join("");
  modal.classList.add("leaderboard-modal");
  $("#modal-kicker").textContent="";
  modalContent.innerHTML=`
    <section class="leaderboard-panel">
      <header class="leaderboard-title"><h2 id="modal-title"><span>CHRISTMAS</span> ${leaderboard.store.online===true?'COMPETITION RESULTS':'LOCAL PRACTICE RESULTS'}</h2></header>
      <div class="record-banner"><img draggable="false" src="assets/leaderboard/trophy.webp" alt=""><div><strong>COMPETITION RECORD</strong></div><b>${rows[0]?.score??0}</b></div>
      ${rows.length?`<div class="leaderboard-scroll"><table class="leaderboard">
        <thead><tr><th>RANK</th><th>PLAYER</th><th>SCORE</th><th>DEPARTMENT</th><th>ACCURACY</th><th>DATE &amp; TIME</th></tr></thead>
        <tbody>${tableRows}</tbody>
      </table></div>`:'<div class="leaderboard-empty">NO COMPLETED RUNS</div>'}
    </section>`;
  modal.showModal();
  fitLeaderboardRows();
}
function downloadCsv(){const blob=new Blob([leaderboardCsv(leaderboard.getLeaderboard())],{type:"text/csv;charset=utf-8"}),url=URL.createObjectURL(blob),link=document.createElement("a");link.href=url;link.download="ceva-christmas-leaderboard.csv";link.click();URL.revokeObjectURL(url);}
$("#modal-close").onclick=()=>modal.close();
installEditingCursor();
if(TEST_MODE){const {mountTestPanel}=await import("./test-panel.js?v=82");mountTestPanel(manager,{GAME_CONFIGS,buildCompetition,SeededRandom,createRunSeed,RESULT_ICONS,GAMEPLAY_BACKGROUNDS});}else manager.landing();

// The server handles shared backups. Offline tabs preserve their local board daily.
if(!TEST_MODE)startDailyBackups(()=>leaderboard.store.online===false?leaderboard.getLeaderboard():null);
