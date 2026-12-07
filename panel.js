import {installEditingCursor} from './editing-cursor.js?v=74';
installEditingCursor();
import {LeaderboardManager} from './storage.js?v=64';
const $=id=>document.getElementById(id),api=new URL('api/panel/',new URL('./',import.meta.url)),PAGE_SIZE=10;
let rows=[],page=0,refreshSequence=0,statistics=null,departmentStatistics=null,showDepartments=false,pendingImport=null,archiveKind='leaderboard',archivePreview=null;
const number=new Intl.NumberFormat('en-GB');
const iconPaths={chart:'M4 20V10m8 10V4m8 16v-7M2 20h20',download:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',upload:'M12 16V4m-5 5 5-5 5 5M4 16v5h16v-5',archive:'M3 4h18v5H3zM5 9v12h14V9M9 13h6',trash:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',reset:'M4 10a8 8 0 1 1 0 6M4 3v7h7',check:'m5 12 4 4L19 6',close:'m6 6 12 12M6 18 18 6',back:'m10 5-7 7 7 7M3 12h18',open:'M3 7V4h7l2 3h9v13H3zM3 11h18',login:'M14 3h7v18h-7M3 12h13m-5-5 5 5-5 5',logout:'M10 3H3v18h7m3-14 5 5-5 5M8 12h13',test:'M9 3h6m-5 0v7l-6 9q-1 2 2 2h12q3 0 2-2l-6-9V3M8 15h8'};
const actionIcon=name=>`<svg class="action-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${iconPaths[name]}"/></svg>`;
const buttonIcons={'sign-in':'login','open-tests':'test',logout:'logout','open-statistics':'chart','switch-leaderboard':'chart',export:'download','upload-leaderboard':'upload','open-backups':'archive',delete:'trash','export-statistics':'download','upload-statistics':'upload','statistics-backups':'archive','reset-statistics':'reset','confirm-delete':'trash','archive-back':'back','archive-download':'download','cancel-import':'close','confirm-import':'upload','cancel-statistics-reset':'close','confirm-statistics-reset':'reset'};
for(const [id,name]of Object.entries(buttonIcons)){const b=$(id);if(b&&!b.querySelector('svg')){b.insertAdjacentHTML('afterbegin',actionIcon(name));b.title=b.textContent.trim();}}
for(const id of ['close-statistics','close-archives'])$(id).innerHTML=actionIcon('close');
const cancel=document.querySelector('#confirm button[value="cancel"]');cancel.insertAdjacentHTML('afterbegin',actionIcon('close'));

function showLogin(message=''){refreshSequence++;rows=[];page=0;departmentStatistics=null;setDepartmentView(false);$('department-results').replaceChildren();pendingImport=null;for(const d of document.querySelectorAll('dialog[open]'))d.close();$('results').replaceChildren();$('result-count').textContent='0';$('panel-screen').hidden=true;$('login-screen').hidden=false;$('login-error').textContent=message;}
async function request(path,{body,blob=false}={}){const response=await fetch(new URL(path,api),{cache:'no-store',...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(20000)});if(response.status===401){showLogin('Your session has expired. Please sign in again.');throw Error('Sign in required.');}if(!response.ok){let message='The server could not complete this request.';try{message=(await response.json()).error||message;}catch{}throw Error(message);}return blob?response.blob():response.json();}
function renderStatistics(){
  const s=statistics;
  const mobile=s?.mobileVisits,desktop=s?.desktopVisits;
  const hasDeviceCounts=Number.isInteger(mobile)&&Number.isInteger(desktop);
  $('stat-visits').textContent=s?number.format(s.visits):'—';
  $('stat-mobile-visits').textContent=hasDeviceCounts?number.format(mobile):'—';
  $('stat-desktop-visits').textContent=hasDeviceCounts?number.format(desktop):'—';
  const unclassified=hasDeviceCounts?s.visits-mobile-desktop:0;
  const deviceNote=s&&!hasDeviceCounts?'Device breakdown unavailable from the server':
    unclassified>0?`${number.format(unclassified)} without device information`:'';
  $('stat-unclassified-visits').hidden=!deviceNote;
  $('stat-unclassified-visits').textContent=deviceNote;
  $('stat-games').textContent=s?number.format(s.games):'—';
  const seconds=Math.floor((s?.playMs||0)/1000);
  $('stat-time').textContent=s?`${Math.floor(seconds/3600)}h ${Math.floor(seconds%3600/60)}m ${seconds%60}s`:'—';
  $('stat-player').textContent=s?.topPlayer?.name||'No games yet';
  $('stat-player-detail').textContent=s?.topPlayer?`${number.format(s.topPlayer.count)} completed ${s.topPlayer.count===1?'game':'games'}${s.topPlayer.email?' · '+s.topPlayer.email:''}`:'Complete a game to appear here';
}
const eye=hidden=>`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>${hidden?'<path d="m3 3 18 18"/>':''}</svg>`;
function render(){renderStatistics();const pages=Math.max(1,Math.ceil(rows.length/PAGE_SIZE));page=Math.max(0,Math.min(page,pages-1));const start=page*PAGE_SIZE;$('page-info').textContent=`Page ${page+1} of ${pages}`;$('result-range').textContent=rows.length?`${start+1}–${Math.min(start+PAGE_SIZE,rows.length)} of ${rows.length} results`:'0 results';$('previous-page').disabled=page===0;$('next-page').disabled=page===pages-1;$('results').replaceChildren();for(const run of rows.slice(start,start+PAGE_SIZE)){const tr=document.createElement('tr');tr.dataset.runId=run.id;if(run.hidden)tr.classList.add('record-hidden');for(const value of [run.name,run.email||'—',run.score,run.department||'—']){const td=document.createElement('td');td.textContent=String(value??'');tr.append(td);}const td=document.createElement('td'),button=document.createElement('button');button.type='button';button.className='visibility-toggle';button.innerHTML=eye(run.hidden);button.setAttribute('aria-label',`${run.hidden?'Show':'Hide'} ${run.name} ${run.hidden?'in':'from'} public leaderboard`);button.setAttribute('aria-pressed',String(!!run.hidden));button.title=run.hidden?'Hidden from public leaderboard · click to show':'Visible in public leaderboard · click to hide';button.onclick=async()=>{button.disabled=true;try{await request('visibility',{body:{id:run.id,hidden:!run.hidden}});await refresh();}catch(e){$('status').textContent=e.message;}finally{button.disabled=false;}};td.append(button);tr.append(td);if(run.hidden){const badge=document.createElement('small');badge.className='hidden-badge';badge.textContent='Hidden';tr.firstChild.append(badge);}$('results').append(tr);}if(!rows.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=5;td.className='empty-state';td.textContent='No completed runs yet.';tr.append(td);$('results').append(tr);}$('result-count').textContent=rows.length;$('delete').disabled=!rows.length;$('export').disabled=!rows.length;}
function setDepartmentView(active){
  showDepartments=active;
  $('participant-results-view').hidden=active;
  $('participant-pagination').hidden=active;
  $('participant-actions').hidden=active;
  $('department-results-view').hidden=!active;
  $('results-heading').closest('.results-card').classList.toggle('show-departments',active);
  $('results-heading').textContent=active?'Department leaderboard':'Participant results';
  const button=$('switch-leaderboard');
  const label=active?'Player leaderboard':'Department leaderboard';
  button.replaceChildren();
  button.insertAdjacentHTML('afterbegin',actionIcon('chart'));
  button.append(label);
  button.title=label;
}

function renderLeaderboard(){
  render();
  if(!showDepartments){
    $('status').textContent=`Shared competition results · ${rows.length} runs · ${rows.filter(run=>run.hidden).length} hidden`;
    return;
  }
  const {departments=[],unassignedRuns=0}=departmentStatistics??{};
  $('status').textContent='Completed runs by department'+(unassignedRuns?` · ${number.format(unassignedRuns)} without a department`:'');
  const body=$('department-results');
  body.replaceChildren();
  for(const entry of departments){
    const row=document.createElement('tr');
    const heading=document.createElement('th');
    heading.scope='row';
    heading.textContent=entry.department;
    row.append(heading);
    for(const value of [entry.points,entry.games,entry.players,entry.averageScore,entry.bestScore]){
      const cell=document.createElement('td');
      cell.textContent=value==null?'—':number.format(value);
      row.append(cell);
    }
    body.append(row);
  }
}

$('switch-leaderboard').onclick=()=>{
  setDepartmentView(!showDepartments);
  renderLeaderboard();
  void refresh();
};
async function refresh(){
  const sequence=++refreshSequence;
  try{
    const data=await request('results');
    if(sequence!==refreshSequence)return;
    if(!Array.isArray(data.runs))throw Error('Invalid server response.');
    rows=data.runs;
    statistics=data.statistics;
    departmentStatistics=data.departmentStatistics;
    rows.sort(LeaderboardManager.compareRuns);
    $('login-screen').hidden=true;
    $('panel-screen').hidden=false;
    renderLeaderboard();
  }catch(error){
    if(sequence!==refreshSequence)return;
    if(!$('panel-screen').hidden)showLogin('Server connection required. Offline sign-in is disabled.');
    else $('login-error').textContent=error.message;
  }
}
async function download(path,name){const blob=await request(path,{blob:true}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
const fileName=kind=>`${kind==='leaderboard'?'Leaderboard':'Statistics'} - ${new Date().toISOString().slice(0,10)}.xlsx`;
$('export').onclick=()=>void download('export?kind=leaderboard',fileName('leaderboard')).catch(e=>$('status').textContent=e.message);
$('export-statistics').onclick=()=>void download('export?kind=statistics',fileName('statistics')).catch(e=>$('statistics-status').textContent=e.message);
let statisticsRefreshing=false;
async function refreshStatistics(){if(statisticsRefreshing||!$('statistics-dialog').open||document.hidden||$('panel-screen').hidden)return;statisticsRefreshing=true;try{const data=await request('results');if($('statistics-dialog').open){statistics=data.statistics;renderStatistics();}}catch{/* Preserve the last confirmed statistics during transient failures. */}finally{statisticsRefreshing=false;}}
setInterval(()=>void refreshStatistics(),5000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refreshStatistics();});
$('open-statistics').onclick=()=>{renderStatistics();$('statistics-dialog').showModal();void refreshStatistics();};$('close-statistics').onclick=()=>$('statistics-dialog').close();
function preview(container,kind,data){container.replaceChildren();if(kind==='statistics'){const dl=document.createElement('dl');dl.className='preview-metrics';for(const [label,value]of [['Visits',data.visits],['Mobile visits',data.mobileVisits??0],['Computer visits',data.desktopVisits??0],['Play time (ms)',data.playMs],['Completed games',data.games],['Since',data.since]]){const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=String(value??'');dl.append(dt,dd);}container.append(dl);data=(data.players||[]).map(p=>({name:p.name,email:p.email,score:p.count}));}const note=document.createElement('p');note.className='preview-note';note.textContent=`${data.length} ${kind==='statistics'?'players':'results'}${data.length>100?' · preview shows the first 100':''}`;container.append(note);if(!data.length)return;const table=document.createElement('table'),head=document.createElement('thead'),hr=document.createElement('tr');for(const label of ['Name','Email',kind==='statistics'?'Completed games':'Points',...(kind==='leaderboard'?['Department','Visibility']:[])]){const th=document.createElement('th');th.textContent=label;hr.append(th);}head.append(hr);table.append(head);const body=document.createElement('tbody');for(const r of data.slice(0,100)){const tr=document.createElement('tr');for(const value of [r.name,r.email||'—',r.score,...(kind==='leaderboard'?[r.department||'—',r.hidden?'Hidden':'Public']:[])]){const td=document.createElement('td');td.textContent=String(value);tr.append(td);}body.append(tr);}table.append(body);container.append(table);}
for(const kind of ['leaderboard','statistics']){const input=$(`upload-${kind}-file`);$(kind==='leaderboard'?'upload-leaderboard':'upload-statistics').onclick=()=>input.click();input.onchange=async()=>{const file=input.files[0];input.value='';if(!file)return;const status=$(kind==='leaderboard'?'status':'statistics-status');try{if(!/\.xlsx$/i.test(file.name)||file.size>5000000)throw Error('Choose an .xlsx file smaller than 5 MB.');status.textContent='Reading and validating workbook…';const bytes=new Uint8Array(await file.arrayBuffer());let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));const body={kind,file:btoa(binary)},result=await request('import-preview',{body});pendingImport=body;$('import-title').textContent=`Replace ${kind}?`;$('import-description').textContent=`${file.name} will replace the current ${kind}. A complete server backup is saved first. Other data is kept.`;$('import-error').textContent='';preview($('import-preview'),kind,result.data);$('import-confirm').showModal();status.textContent='Workbook validated. Review the preview before replacing data.';}catch(e){status.textContent=e.message;}};}
$('cancel-import').onclick=()=>{$('import-confirm').close();pendingImport=null;};$('import-confirm').addEventListener('close',()=>{if(!$('import-confirm').open)pendingImport=null;});$('confirm-import').onclick=async()=>{if(!pendingImport)return;$('confirm-import').disabled=true;try{const result=await request('import',{body:{...pendingImport,confirmation:'REPLACE'}});$('import-confirm').close();await refresh();$('status').textContent=`Import complete. Previous data saved as ${result.backup}.`;$('statistics-status').textContent=`Import complete. Previous data saved as ${result.backup}.`;}catch(e){$('import-error').textContent=e.message;}finally{$('confirm-import').disabled=false;}};
async function showArchives(kind){archiveKind=kind;archivePreview=null;$('archive-title').textContent=`${kind==='leaderboard'?'Leaderboard':'Statistics'} BackUps`;$('archive-content').replaceChildren();$('archive-status').textContent='Loading server backups…';$('archive-back').hidden=true;$('archive-download').hidden=true;if(!$('archive-dialog').open)$('archive-dialog').showModal();try{const {files,timezone}=await request(`backups?kind=${kind}`);$('archive-status').textContent=files.length?`${files.length} saved backups · automatic copies at midnight (${timezone})`:'No backups yet. The server saves a daily copy and a copy before replacement or reset.';for(const file of files){const article=document.createElement('article');article.className='archive-entry';const info=document.createElement('div'),title=document.createElement('strong'),small=document.createElement('small');title.textContent=file.name;small.textContent=`${new Date(file.created).toLocaleString('en-GB')} · ${number.format(Math.ceil(file.size/1024))} KB`;info.append(title,small);const actions=document.createElement('div');actions.className='toolbar';for(const [label,action]of [['Open',()=>openArchive(kind,file.name)],['Download',()=>download(`backup/download?kind=${kind}&name=${encodeURIComponent(file.name)}`,file.name)]]){const b=document.createElement('button');b.type='button';b.textContent=label;b.insertAdjacentHTML('afterbegin',actionIcon(label==='Open'?'open':'download'));b.onclick=()=>void action().catch(e=>$('archive-status').textContent=e.message);actions.append(b);}article.append(info,actions);$('archive-content').append(article);}}catch(e){$('archive-status').textContent=e.message;}}
async function openArchive(kind,name){const result=await request(`backup?kind=${kind}&name=${encodeURIComponent(name)}`);archivePreview={kind,name};$('archive-title').textContent=name;$('archive-status').textContent='Read-only backup preview. Download the workbook to keep a copy or upload it to restore.';$('archive-back').hidden=false;$('archive-download').hidden=false;preview($('archive-content'),kind,result.data);}
$('open-backups').onclick=()=>void showArchives('leaderboard');$('statistics-backups').onclick=()=>void showArchives('statistics');$('close-archives').onclick=()=>$('archive-dialog').close();$('archive-back').onclick=()=>void showArchives(archiveKind);$('archive-download').onclick=()=>{const f=archivePreview;if(f)void download(`backup/download?kind=${f.kind}&name=${encodeURIComponent(f.name)}`,f.name).catch(e=>$('archive-status').textContent=e.message);};
$('reset-statistics').onclick=()=>{$('reset-error').textContent='';$('reset-confirm').showModal();};$('cancel-statistics-reset').onclick=()=>$('reset-confirm').close();$('confirm-statistics-reset').onclick=async()=>{const b=$('confirm-statistics-reset');b.disabled=true;try{const result=await request('statistics/reset',{body:{confirmation:'RESET'}});$('reset-confirm').close();await refresh();$('statistics-status').textContent=`Statistics reset. Backup saved as ${result.backup}.`;}catch(e){$('reset-error').textContent=e.message;}finally{b.disabled=false;}};
$('delete').onclick=()=>{$('delete-error').textContent='';$('confirm').showModal();};$('confirm-delete').onclick=async()=>{const b=$('confirm-delete');if(b.disabled)return;b.disabled=true;try{await request('delete',{body:{confirmation:'DELETE',ids:rows.map(r=>r.id)}});$('confirm').close();await refresh();}catch(e){$('delete-error').textContent=e.message;}finally{b.disabled=false;}};
$('previous-page').onclick=()=>{page--;render();};$('next-page').onclick=()=>{page++;render();};
$('login-form').onsubmit=async event=>{event.preventDefault();$('sign-in').disabled=true;$('login-error').textContent='';try{const data=await request('login',{body:{username:$('username').value,password:$('password').value}});if(data.authenticated!==true)throw Error('Server session could not be verified.');$('password').value='';await refresh();}catch(e){showLogin(e.message);}finally{$('sign-in').disabled=false;}};
$('logout').onclick=async()=>{try{await request('logout',{body:{}});showLogin();}catch(e){$('status').textContent=e.message;}};
void refresh();
