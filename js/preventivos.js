import {DB} from './storage.js?v=16';
import {preventiveWorkbook} from './preventive-excel.js';
import {$,$$,esc,fmtDate,uid} from './utils.js';
import {signature} from './signature.js';
import {compress} from './camera.js?v=2';

const INVENTORY_URL='/api/disponibilidades';
const INVENTORY_FALLBACK='data/disponibilidades-inventory.json';
const VERIFIED_CREW_LEADERS={MALTA:'Alejandro'};
const SERVICE_RESPONSIBLE='Arq. Cristina Sosa';
const OFFICIAL_PREVENTIVE_PROPERTIES=['ACEITES','ALCE PARK','ARTECOLA','AUDI','AV TORRES','BUENAVISTA PARK','CAME','CEVA','CLAVEL','COACALCO PARK','CORONA','CUAUTITLAN MASTER PARK','DIESEL PARK','DOCTOR VALENZUELA','GUADALUPANA PARK','ENDERA','HOLOPHANE','HORACIO','INDEPENDENCIA 1','INDEPENDENCIA 2','IPM','IPM NUEVO VALLE','IZTAPALAPA','KIWI','MALTA','MARLUX','MASARYK','MOLINA PARK','MOLINA PARK 2','MONTEVIDEO 181','MONTEVIDEO 213','MONTEVIDEO 636','MORESA 1','MORESA 2','MYLSA','NICOLAS SAN JUAN','NIZA','NORTE 45','PARQUES PLAZA NUEVO POLANCO','PASAJE FERRERIA','PEASA','PIK QUERETARO','PLAZA DEL CATALOGO','PLAZA DEL MOLINO','PLAZA TLALNEPANTLA','POCHTECA','POTOSINOS','PROARCE','QUIMIR PARK','RIO LERMA','SANTA LUCIA','STANHOME','TRANSPORTES MONTERREY','UTP TEXTIL'];
const localDay=date=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
const today=()=>localDay(new Date());
const normalize=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/\s+/g,' ').trim().toUpperCase();
const statusClass=value=>`status-${normalize(value).toLowerCase().replace(/\s+/g,'-')}`;
const statusLabel=value=>value==='Realizado'?'Validado por Arq.':value;
const isDone=task=>['Realizado','No aplica'].includes(task.status);
let session,inventory=[],template={activities:[]},selectedProperty='',editingTask=null,currentTask=null,view='properties',previewMode=false,folderIdentity=null;
const canAssign=()=>{const user=folderIdentity||session;return Boolean(user&&(user.rol==='admin'||normalize(user.nombre).includes('CRISTINA')))};
const currentUser=()=>DB.users().find(user=>user.id===session?.id)||session||{};
function preventiveAccess(){const configured=currentUser().preventiveAccess;if(configured)return configured;return{enabled:previewMode,allProperties:previewMode,properties:[],password:''}}
function userCanAccessProperty(user,name){if(!user?.activo)return false;if(user.rol==='admin'&&!user.preventiveAccess)return true;const access=user.preventiveAccess;return Boolean(access?.enabled&&(access.allProperties||(access.properties||[]).some(property=>normalize(property)===normalize(name))))}

function notify(message,type='ok'){
  const node=$('#toast');node.textContent=message;node.className=`toast show ${type}`;
  clearTimeout(notify.timer);notify.timer=setTimeout(()=>node.className='toast',4500);
}
const confirmAdvance=message=>notify(`Se avanzó correctamente. ${message}`);

async function loadInventory(){
  try{
    const response=await fetch(INVENTORY_URL,{cache:'no-store',signal:AbortSignal.timeout(12000)});
    if(!response.ok)throw new Error('Catálogo no disponible');
    inventory=await response.json();localStorage.setItem('vp_availability_inventory',JSON.stringify(inventory));
  }catch(error){try{const fallback=await fetch(INVENTORY_FALLBACK,{cache:'no-store'});if(!fallback.ok)throw new Error('Respaldo no disponible');inventory=await fallback.json()}catch{inventory=DB.read('vp_availability_inventory',[])}console.warn('Usando respaldo local de Disponibilidades.',error)}
  if(inventory.length)localStorage.setItem('vp_availability_inventory',JSON.stringify(inventory));
  const known=new Map(inventory.map(property=>[normalize(property.name),property]));
  OFFICIAL_PREVENTIVE_PROPERTIES.forEach((name,index)=>{if(!known.has(normalize(name))){const property={id:`preventive-${index}`,name,address:'',spaces:[],source:'VP_CHECKLIST'};inventory.push(property);known.set(normalize(name),property)}});
  DB.properties().forEach((name,index)=>{if(!known.has(normalize(name)))inventory.push({id:`local-${index}`,name,address:'',spaces:[]})});
  inventory.sort((a,b)=>a.name.localeCompare(b.name,'es'));
}

function assignees(){
  const settings=DB.settings(),names=[...(settings.responsibles||[]),...DB.users().filter(user=>user.activo&&user.rol==='encargado').map(user=>user.nombre),...(settings.crews||[]).map(crew=>crew.leader),...(settings.crewWorkers||[]).map(worker=>worker.name)];
  return [...new Set(names.map(name=>String(name||'').trim()).filter(name=>name&&name!=='Contratista'&&!/^sharon$/i.test(name)&&normalize(name)!=='VERONICA'))].sort((a,b)=>a.localeCompare(b,'es'));
}
function crewForProperty(name){const crew=(DB.settings().crews||[]).find(item=>normalize(item.property)===normalize(name)&&item.active!==false);if(crew)return crew;const leader=VERIFIED_CREW_LEADERS[normalize(name)];return leader?{property:name,leader,workerIds:[],active:true}:null}
function assigneesForProperty(name){
  const settings=DB.settings(),crew=crewForProperty(name);if(!crew)return assignees();
  const workers=(crew.workerIds||[]).map(id=>(settings.crewWorkers||[]).find(worker=>worker.id===id)?.name).filter(Boolean);
  return [...new Set([crew.leader,...workers].filter(Boolean))];
}
function tasks(){return folderIdentity&&selectedProperty?DB.preventiveTasks().filter(task=>normalize(task.property)===normalize(selectedProperty)):[]}
function pendingOrigin(task){
  if(task.pendingFromStatus)return task.pendingFromStatus;
  const historyText=(task.history||[]).map(item=>item.action||'').join(' ');
  return task.startedAt||/tarea iniciada|en proceso/i.test(historyText)?'En proceso':'Programado';
}
function moveExpiredTasksToPending(){
  const now=today(),current=tasks();let changed=false;
  const updated=current.map(task=>{if(task.status==='Pendiente'&&!task.pendingFromStatus){changed=true;return{...task,pendingFromStatus:pendingOrigin(task)}}if(!['Programado','En proceso'].includes(task.status)||!task.dueDate||task.dueDate>=now)return task;const pendingFromStatus=task.status;changed=true;return{...task,status:'Pendiente',pendingFromStatus,overdue:true,history:[...(task.history||[]),{action:`Tarea vencida en ${pendingFromStatus}; movida automáticamente a Pendiente`,at:new Date().toISOString(),by:'Sistema'}]}});
  if(changed){DB.write(DB.keys.preventives,updated,{sync:false});DB.syncState(DB.keys.preventives,updated).catch(error=>DB.setOffline(error))}
}
async function syncOpenTaskAssignees({cloud=false}={}){
  const openStatuses=new Set(['Programado','Pendiente','En proceso']),current=tasks();let changed=false;
  const updated=current.map(task=>{if(!openStatuses.has(task.status))return task;const leader=crewForProperty(task.property)?.leader?.trim();if(!leader||(normalize(leader)===normalize(task.assignee)&&task.serviceResponsible===SERVICE_RESPONSIBLE))return task;changed=true;return{...task,assignee:leader,serviceResponsible:SERVICE_RESPONSIBLE,updatedAt:new Date().toISOString(),history:[...(task.history||[]),{action:`Encargado actualizado desde Cuadrillas: ${leader}`,at:new Date().toISOString(),by:'Sincronización de Cuadrillas'}]}});
  if(!changed)return false;DB.write(DB.keys.preventives,updated,{sync:false});if(cloud)DB.syncState(DB.keys.preventives,updated).catch(error=>DB.setOffline(error));return true;
}
function propertyFor(name){return inventory.find(item=>normalize(item.name)===normalize(name))||{name,spaces:[]}}
function spacesForProperty(name){return (propertyFor(name).spaces||[]).map((space,index)=>{const spaceName=String(space.name||`${space.type||'Bodega'} ${index+1}`).trim(),client=String(space.client||'').trim(),available=space.status==='available'||!client||normalize(client)==='DISPONIBLE';return{...space,spaceName,client:available?'':client,label:`${spaceName} · ${available?'Disponible':client}`}})}
function taskActivities(task){return task.activities||[]}
function percentForProperty(name){const list=tasks().filter(task=>normalize(task.property)===normalize(name));return list.length?Math.round(list.filter(isDone).length/list.length*100):0}
function notificationTasks(){
  const now=today(),soon=new Date(Date.now()+2*86400000).toISOString().slice(0,10);
  if(!selectedProperty)return [];
  return tasks().filter(task=>{if(normalize(task.property)!==normalize(selectedProperty)||isDone(task))return false;if(canAssign())return task.status==='Terminado'||task.dueDate<now||task.dueDate<=soon;return normalize(task.assignee)===normalize((folderIdentity||session)?.nombre)}).sort((a,b)=>String(a.dueDate).localeCompare(String(b.dueDate)));
}

function filteredTasks(){
  const query=normalize($('#searchPreventive').value),status=$('#statusFilter').value,assignee=$('#assigneeFilter').value,period=$('#periodFilter').value,periodValue=$('#monthFilter').value;
  const matchesPeriod=task=>{if(period==='all'||!periodValue)return true;const dates=[task.scheduledDate,task.dueDate].filter(Boolean);if(period==='day')return dates.includes(periodValue);return dates.some(date=>String(date).startsWith(periodValue))};
  return tasks().filter(task=>(!selectedProperty||normalize(task.property)===normalize(selectedProperty))&&(!query||normalize([task.property,task.client,task.space,task.description,...taskActivities(task).map(item=>item.label)].join(' ')).includes(query))&&(!status||task.status===status)&&(!assignee||normalize(task.assignee)===normalize(assignee))&&matchesPeriod(task));
}

function render(){
  moveExpiredTasksToPending();
  const all=filteredTasks();
  $('#countScheduled').textContent=all.filter(task=>task.status==='Programado').length;
  $('#countPending').textContent=all.filter(task=>task.status==='Pendiente').length;
  $('#countProgress').textContent=all.filter(task=>task.status==='En proceso'||task.status==='Terminado').length;
  $('#countDone').textContent=all.filter(isDone).length;
  const alerts=notificationTasks();$('#notificationCount').textContent=alerts.length;renderNotifications(alerts);
  renderProperties();renderBoard();renderCalendar();renderReports();
}

function renderProperties(){
  const list=filteredTasks(),query=normalize($('#propertySearch')?.value||'');
  const properties=inventory.filter(property=>(OFFICIAL_PREVENTIVE_PROPERTIES.includes(property.name)||property.source==='Configuración')&&(!query||normalize(property.name).includes(query)||list.some(task=>normalize(task.property)===normalize(property.name))));
  $('#propertyCount').textContent=`${properties.length} ${properties.length===1?'propiedad registrada':'propiedades registradas'}`;
  $('#propertyGrid').innerHTML=properties.map(property=>{
    const propertyTasks=list.filter(task=>normalize(task.property)===normalize(property.name)),allPropertyTasks=tasks().filter(task=>normalize(task.property)===normalize(property.name)),progress=percentForProperty(property.name),pending=allPropertyTasks.filter(task=>!isDone(task)).length;
    return `<button class="property-card" data-property="${esc(property.name)}"><span class="folder-icon" aria-hidden="true"></span><h3>${esc(property.name)}</h3><p>Mantenimiento 2027</p>${pending?`<small>${pending} pendiente${pending===1?'':'s'}</small>`:''}</button>`;
  }).join('')||'<div class="empty-state">No hay predios que coincidan con la búsqueda.</div>';
  $$('.property-card').forEach(card=>card.onclick=()=>openProperty(card.dataset.property));
}

function renderBoard(){
  const columns=['Programado','Pendiente','En proceso','Terminado','Realizado'];
  const now=today();
  $('#preventiveBoard').innerHTML=columns.map(status=>{const list=filteredTasks().filter(task=>task.status===status);return `<section class="board-column"><h3>${statusLabel(status)}<span>${list.length}</span></h3>${list.map(task=>{const evidence=task.photos?.length||task.evidenceCount||0,materialsPending=task.materialsRequestedAt&&!task.materialsReceived,needsValidation=task.status==='Terminado'&&task.dueDate&&task.dueDate<now;return `<article class="board-card" data-task="${task.id}"><span class="status ${statusClass(task.status)}">${statusLabel(task.status)}</span>${evidence?`<span class="evidence-chip">📷 ${evidence}</span>`:''}<strong>${esc(task.description)}</strong><small>${esc(task.property)} · ${fmtDate(task.dueDate)}</small>${task.status==='Pendiente'?`<span class="board-origin">↪ Viene de: ${esc(pendingOrigin(task))}</span>`:''}${needsValidation?'<span class="board-validation">⚠ Falta validar por la arquitecta</span>':''}${materialsPending?`<span class="board-materials">📦 Materiales solicitados<small>${esc(task.missingMaterials||'')}</small></span>`:''}${task.needsRevision?`<span class="board-observation">⚠ Tuviste una observación de la Arq.</span>`:''}</article>`}).join('')||'<p class="empty-state">Sin tareas</p>'}</section>`}).join('');
  $$('.board-card').forEach(card=>card.onclick=()=>openExecute(card.dataset.task));
}

function renderCalendar(){
  const raw=$('#monthFilter').value||today(),monthValue=raw.length>=7?raw.slice(0,7):`${raw.slice(0,4)}-${today().slice(5,7)}`,[year,month]=monthValue.split('-').map(Number),first=new Date(year,month-1,1),start=new Date(first);start.setDate(first.getDate()-((first.getDay()+6)%7));
  $('#calendarTitle').textContent=new Intl.DateTimeFormat('es-MX',{month:'long',year:'numeric'}).format(first);
  const currentDay=today(),calendarTasks=filteredTasks();
  const folderTasks=selectedProperty?tasks().filter(task=>normalize(task.property)===normalize(selectedProperty)&&['Programado','Pendiente','En proceso'].includes(task.status)):[];
  const forToday=task=>task.scheduledDate===currentDay||task.dueDate===currentDay;
  const backlog=task=>!forToday(task)&&(task.status==='Pendiente'||(task.scheduledDate&&task.scheduledDate<currentDay)||(task.dueDate&&task.dueDate<currentDay));
  const activityRows=(list,urgent)=>list.flatMap(task=>{
    const activities=taskActivities(task),completed=new Set(task.completedActivities||[]);
    return (activities.length?activities.filter(activity=>!completed.has(activity.id)):[{label:task.description}]).map(activity=>`<li${urgent?' class="calendar-urgent-row"':''}><button type="button" class="btn" ${urgent?'style="color:#991b1b;background:#fff1f2;border-color:#eaa3aa;padding:5px 10px;text-align:left"':''} data-calendar-task="${esc(task.id)}">${urgent?'<b>Urge ejecutar</b> · ':''}${esc(activity.label)}</button><small>${esc(task.assignee||'Sin responsable')}${task.dueDate?' · Vence '+esc(fmtDate(task.dueDate)):''}</small></li>`);
  });
  const agenda=(title,items,empty,urgent=false)=>{const rows=activityRows(items,urgent);return `<section><header><div><h3 ${urgent?'style="color:#991b1b"':''}>${title}</h3>${rows.length?'':`<p>${empty}</p>`}</div><span>${rows.length}</span></header>${rows.length?`<ul>${rows.join('')}</ul>`:''}</section>`};
  $('#todayActivities').innerHTML=agenda('Hoy tienes estas actividades por hacer',folderTasks.filter(forToday),'No hay actividades por hacer para hoy.')+agenda('Pendientes por realizar',folderTasks.filter(backlog),'No hay actividades pendientes de días anteriores.',true);
  const weekdays=['Lun','Mar','Mié','Jue','Vie','Sáb','Dom'],cells=[];for(let index=0;index<42;index++){const date=new Date(start);date.setDate(start.getDate()+index);const key=localDay(date),dayTasks=calendarTasks.filter(task=>task.scheduledDate===key||task.dueDate===key);cells.push(`<div class="calendar-day ${date.getMonth()!==month-1?'other':''} ${key===currentDay?'today':''}"><strong>${date.getDate()}</strong>${dayTasks.map(task=>`<button class="calendar-task ${isDone(task)?'done':''}" data-calendar-task="${task.id}" title="${esc(task.description)}">${esc(task.property)} · ${esc(task.description)}</button>`).join('')}</div>`)}
  $('#preventiveCalendar').innerHTML=weekdays.map(day=>`<div class="calendar-weekday">${day}</div>`).join('')+cells.join('');$$('[data-calendar-task]').forEach(button=>button.onclick=()=>openExecute(button.dataset.calendarTask));
}

function renderReports(){
  const list=filteredTasks(),completed=list.filter(task=>task.status==='Realizado').length,withEvidence=list.filter(task=>task.photos?.length||task.evidenceCount).length,compliance=list.length?Math.round(completed/list.length*100):0;
  $('#preventiveReportSummary').innerHTML=[['Tareas del periodo',list.length],['Validadas por Arq.',completed],['Con evidencia',withEvidence],['Cumplimiento',`${compliance}%`]].map(([label,value])=>`<article><small>${label}</small><strong>${value}</strong></article>`).join('');
  const groups=list.reduce((map,task)=>{const key=String(task.scheduledDate||task.createdAt||'Sin fecha').slice(0,7);(map[key]??=[]).push(task);return map},{});
  $('#preventiveReportRows').innerHTML=Object.entries(groups).sort(([a],[b])=>a.localeCompare(b)).map(([period,items])=>{const count=status=>items.filter(task=>task.status===status).length,done=count('Realizado'),pct=items.length?Math.round(done/items.length*100):0;return `<tr><td>${esc(period)}</td><td>${items.length}</td><td>${count('Pendiente')+count('Programado')}</td><td>${count('En proceso')}</td><td>${count('Terminado')}</td><td>${done}</td><td>${items.filter(task=>task.photos?.length||task.evidenceCount).length}</td><td>${pct}%</td></tr>`}).join('')||'<tr><td colspan="8">No existen tareas en el periodo seleccionado.</td></tr>';
  const reports=list.filter(task=>task.status==='Realizado'&&task.approvalSignature).sort((a,b)=>String(b.finishedAt||b.dueDate).localeCompare(String(a.finishedAt||a.dueDate)));$('#deliveryReportCount').textContent=`${reports.length} reporte${reports.length===1?'':'s'}`;$('#deliveryReportList').innerHTML=reports.map(task=>{const evidence=task.photos?.length||task.evidenceCount||0;return `<article class="delivery-preview-card"><div class="delivery-preview-paper"><span>🔨 PREVENTIVO</span><strong>${esc(task.property)}</strong><small>${esc(task.description)}</small><div><b>${taskActivities(task).length}</b> actividades · <b>${evidence}</b> evidencias</div></div><div class="delivery-preview-info"><span class="status ${statusClass(task.status)}">${esc(statusLabel(task.status))}</span><h3>${esc(task.description)}</h3><p>${esc(task.property)}${task.space?` · ${esc(task.space)}`:''}</p><small>${fmtDate(task.scheduledDate)} — ${fmtDate(task.finishedAt||task.dueDate)} · ${esc(task.assignee)}</small><button class="btn primary" data-preview-delivery="${task.id}">Ver reporte de entrega</button></div></article>`}).join('')||'<div class="empty-state">Los reportes aparecerán después de la firma y validación de la arquitecta.</div>';$$('[data-preview-delivery]').forEach(button=>button.onclick=()=>{const task=tasks().find(item=>item.id===button.dataset.previewDelivery);if(task)openDeliveryReport(task)});
}

function renderNotifications(items=notificationTasks()){
  const now=today();$('#notificationList').innerHTML=items.map(task=>{const overdue=task.dueDate<now&&task.status!=='Terminado',approval=task.status==='Terminado',kind=approval?'approval':overdue?'overdue':'',icon=approval?'✓':overdue?'!':'●',message=approval?'Terminada · requiere autorización':overdue?'Tarea vencida':`Vence ${fmtDate(task.dueDate)}`;return `<button class="notification-item ${kind}" data-notification-task="${task.id}"><span>${icon}</span><span><strong>${esc(task.description)}</strong><small>${esc(task.property)} · ${esc(task.assignee)} · ${message}</small></span><span>›</span></button>`}).join('')||'<div class="notification-empty"><strong>Sin avisos pendientes</strong><p>Las nuevas tareas y vencimientos aparecerán aquí.</p></div>';
  $$('[data-notification-task]').forEach(button=>button.onclick=()=>{$('#notificationDialog').close();openExecute(button.dataset.notificationTask)});
  const supported='Notification'in window,permission=supported?Notification.permission:'unsupported';$('#notificationPermissionText').textContent=permission==='granted'?'Avisos del dispositivo activados.':permission==='denied'?'Los avisos están bloqueados en el navegador.':supported?'Activa los avisos para recibir recordatorios.':'Este navegador no admite avisos.';$('#enableDeviceNotifications').classList.toggle('hidden',!supported||permission==='granted');
}

function setView(next){
  view=next;$$('.view-toggle button').forEach(item=>item.classList.toggle('active',item.dataset.view===next));
  $('#propertyView').classList.toggle('hidden',next!=='properties');$('#boardView').classList.toggle('hidden',next!=='board');$('#calendarView').classList.toggle('hidden',next!=='calendar');$('#reportsView').classList.toggle('hidden',next!=='reports');
  document.querySelector(`#${next==='properties'?'property':next}View`)?.scrollIntoView({behavior:'smooth',block:'start'});
}

function requestPropertyAccess(name){
  $('#preventiveAccessTitle').textContent=`Ingresar a ${name}`;$('#preventiveAccessUser').value='';$('#preventiveAccessPassword').value='';$('#preventiveAccessError').classList.add('hidden');$('#preventivePasswordDialog').showModal();setTimeout(()=>$('#preventiveAccessUser').focus(),60);
  return new Promise(resolve=>{const finish=value=>{if($('#preventivePasswordDialog').open)$('#preventivePasswordDialog').close();$('#preventivePasswordForm').onsubmit=null;$('#cancelPreventiveAccess').onclick=null;$('#closePreventiveAccess').onclick=null;resolve(value)};$('#preventivePasswordForm').onsubmit=async event=>{event.preventDefault();const username=$('#preventiveAccessUser').value.trim().toLowerCase(),password=$('#preventiveAccessPassword').value;if(!username||!password){$('#preventiveAccessError').classList.remove('hidden');return}if(!previewMode){try{await DB.seed({waitForCloud:true})}catch{notify('No se pudo verificar el acceso al predio.','error');return}}if(!$('#preventivePasswordDialog').open)return;const authorized=previewMode&&username&&password?{id:'preview-folder',nombre:username,usuario:username,activo:true,rol:username==='admin'?'admin':'encargado',preventiveAccess:{enabled:true,allProperties:true}}:DB.users().find(user=>{const passwordMatches=user.rol==='admin'?user.password===password:user.preventiveAccess?.password===password;return user.usuario?.toLowerCase()===username&&passwordMatches&&userCanAccessProperty(user,name)});if(!authorized){$('#preventiveAccessError').classList.remove('hidden');return}folderIdentity=authorized;finish(true)};$('#cancelPreventiveAccess').onclick=()=>finish(false);$('#closePreventiveAccess').onclick=()=>finish(false)});
}

async function openProperty(name){
  if(!await requestPropertyAccess(name))return;
  try{const response=await fetch('data/pam-template.json');if(!response.ok)throw new Error('PAM');template=await response.json()}catch{notify('No se pudo cargar el catálogo de actividades.','error')}
  $('#newTask').classList.toggle('hidden',!canAssign());
  $('#newTaskInProperty').classList.toggle('hidden',!canAssign());
  selectedProperty=name;document.body.classList.remove('folder-index');document.body.classList.add('property-active');$('#preventiveHeroTitle').textContent=`Preventivos · ${name}`;$('#preventiveHeroCopy').textContent=`Acceso: ${folderIdentity?.nombre||folderIdentity?.usuario||'usuario autorizado'} · Programa, ejecuta y consulta únicamente las tareas de este predio.`;$('#searchPreventive').value=name;render();setView('board');window.scrollTo({top:0,behavior:'smooth'});
}

function returnToProperties(){selectedProperty='';folderIdentity=null;document.body.classList.add('folder-index');document.body.classList.remove('property-active');$('#preventiveHeroTitle').textContent='Preventivos';$('#preventiveHeroCopy').textContent='Selecciona una carpeta para consultar su programa de mantenimiento.';$('#searchPreventive').value='';$('#propertySearch').value='';render();setView('properties');window.scrollTo({top:0,behavior:'smooth'})}

function populateAssignment(propertyName=''){
  const property=propertyName||selectedProperty;$('#taskProperty').value=property;updateSpaces(property);updateAssignees(property);
}

function updateAssignees(propertyName,current=''){
  const leader=crewForProperty(propertyName)?.leader||current||'';$('#taskAssignee').value=leader;$('#taskAssignee').placeholder='Sin asignar en Cuadrillas';$('#taskServiceResponsible').value=SERVICE_RESPONSIBLE;
}

function updateSpaces(propertyName,current=''){const spaces=spacesForProperty(propertyName);$('#taskSpace').innerHTML='<option value="Mantenimiento del predio (general)" data-client="">Mantenimiento del predio (general)</option>'+spaces.map(space=>`<option value="${esc(space.spaceName)}" data-client="${esc(space.client)}">${esc(space.label)}</option>`).join('');if(current&&spaces.some(space=>space.spaceName===current))$('#taskSpace').value=current}

function renderActivityOptions(query=''){
  const chosen=new Set(editingTask?.activities?.map(item=>item.id)||[]),groups=Object.groupBy?Object.groupBy(template.activities,item=>item.category):template.activities.reduce((map,item)=>((map[item.category]??=[]).push(item),map),{}),needle=normalize(query);
  $('#activityOptions').className='activity-options';
  $('#activityOptions').innerHTML=Object.entries(groups).map(([category,items])=>{const visible=items.filter(item=>!needle||normalize(`${item.label} ${item.system} ${item.frequency} ${item.guidance||''}`).includes(needle));if(!visible.length)return'';return `<h3 class="activity-category">${esc(category)}</h3>${visible.map(item=>`<label class="activity-check"><input type="checkbox" name="activity" value="${item.id}" ${chosen.has(item.id)?'checked':''}><span><strong>${esc(item.label)}</strong><small>${esc(item.system)}</small>${item.guidance?`<small>${esc(item.guidance)}</small>`:''}</span><small>${esc(item.frequency)}</small></label>`).join('')}`}).join('');
}

function openAssignment(propertyName='',task=null){
  editingTask=task;$('#taskForm').reset();populateAssignment(task?.property||propertyName);renderActivityOptions();
  $('#assignmentStatus').className='assignment-status hidden';$('#assignmentStatus').textContent='';
  $('#taskDialogTitle').textContent=task?'Editar tarea':'Nueva tarea';
  const form=$('#taskForm');form.elements.scheduledDate.value=task?.scheduledDate||today();form.elements.dueDate.value=task?.dueDate||today();
  if(task){['property','scheduledDate','dueDate','description','assignmentNotes'].forEach(key=>{if(form.elements[key])form.elements[key].value=task[key]||''});updateSpaces(task.property,task.space);updateAssignees(task.property,task.assignee);renderActivityOptions()}
  $('#taskDialog').showModal();
}

async function saveAssignment(event){
  if($('#saveAssignmentButton').disabled){event.preventDefault();return}
  event.preventDefault();const form=new FormData(event.currentTarget),ids=[...event.currentTarget.querySelectorAll('[name=activity]:checked')].map(input=>input.value),custom=(editingTask?.activities||[]).filter(item=>item.custom),activities=[...template.activities.filter(item=>ids.includes(item.id)),...custom.filter(item=>ids.includes(item.id))];
  const showError=message=>{const node=$('#assignmentStatus');node.textContent=message;node.className='assignment-status error';node.scrollIntoView({behavior:'smooth',block:'nearest'});notify(message,'error')};
  if(!form.get('property'))return showError('No se identificó el predio. Regresa a la carpeta e inténtalo nuevamente.');
  if(!form.get('scheduledDate')||!form.get('dueDate'))return showError('Selecciona la fecha programada y la fecha límite.');
  if(form.get('dueDate')<form.get('scheduledDate'))return showError('La fecha límite no puede ser anterior a la fecha programada.');
  if(!form.get('description')?.trim())return showError('Escribe la descripción general del servicio.');
  if(!activities.length)return showError('Selecciona al menos una actividad.');
  const selectedSpace=$('#taskSpace').selectedOptions[0],space=form.get('space')||'',client=selectedSpace?.dataset.client||'',assignee=form.get('assignee')||'Sin asignar en Cuadrillas',serviceResponsible=SERVICE_RESPONSIBLE;
  const button=$('#saveAssignmentButton'),now=new Date().toISOString(),task={...(editingTask||{}),id:editingTask?.id||uid(),property:form.get('property'),space,client,assignee,serviceResponsible,maintenanceType:'Preventivo',scheduledDate:form.get('scheduledDate'),dueDate:form.get('dueDate'),description:form.get('description').trim(),assignmentNotes:form.get('assignmentNotes').trim(),activities,status:editingTask?.status||'Programado',completedActivities:editingTask?.completedActivities||[],photos:editingTask?.photos||[],createdAt:editingTask?.createdAt||now,createdBy:editingTask?.createdBy||(folderIdentity||session)?.nombre,history:[...(editingTask?.history||[]),{action:editingTask?'Asignación actualizada':'Tarea asignada',at:now,by:(folderIdentity||session)?.nombre}]};
  button.disabled=true;button.textContent='Guardando…';
  try{
    const saved=await DB.savePreventiveTask(task);$('#taskDialog').close();confirmAdvance(saved._pendingSync?'La tarea se guardó y asignó correctamente; se sincronizará al recuperar conexión.':'La tarea se guardó y asignó correctamente.');render();if(selectedProperty===task.property&&$('#propertyDialog').open)openProperty(task.property);
  }catch(error){console.error(error);showError('No fue posible guardar la tarea. Inténtalo nuevamente.')}
  finally{button.disabled=false;button.textContent='Guardar y asignar'}
}

function canvasBlock(id,title,value='',fields=''){
  return `<div class="execution-card"><h3><span class="step-number">✓</span>${title}</h3>${fields}<canvas id="${id}" class="signature-canvas" width="720" height="180"></canvas><button type="button" class="btn" data-clear="${id}">Limpiar firma</button><input type="hidden" data-signature-value="${id}" value="${esc(value)}"></div>`;
}

function deliveryReportMarkup(task){
  const revision=task.deliveryReport||{};
  task={...task,missingMaterials:revision.materials??task.missingMaterials,scheduledDate:revision.start||task.scheduledDate,finishedAt:revision.end||task.finishedAt,workerSignature:revision.workerSignature??task.workerSignature,authorizationSigner:revision.authorizationSigner??task.authorizationSigner,approvalSignature:revision.authorizationSignature??task.approvalSignature};
  const evidence=[...(task.photos||[])],evidenceTotal=Math.max(evidence.length,Number(task.evidenceCount||0)),activities=taskActivities(task),completed=new Set(task.completedActivities||[]),reportId=task.reportId||`PREV-${String(task.id||'VISTA').replace(/[^a-z0-9]/gi,'').slice(-8).toUpperCase()}`;
  const materials=String(task.missingMaterials||'').split(/\n|,/).map(item=>item.trim()).filter(Boolean);
  const photos=Array.from({length:evidenceTotal},(_,index)=>evidence[index]?`<figure><img src="${evidence[index]}" alt="Evidencia fotográfica ${index+1}"><figcaption>Evidencia ${index+1}</figcaption></figure>`:`<figure class="report-photo-placeholder"><span>📷</span><strong>Evidencia ${index+1}</strong><small>Fotografía protegida en el registro</small></figure>`).join('')||'<div class="report-empty-evidence">Sin evidencia fotográfica adjunta.</div>';
  const signatureBlock=(image,name,role)=>`<div class="report-signature">${image?`<img src="${image}" alt="Firma de ${esc(name)}">`:'<span class="report-signature-space"></span>'}<strong>${esc(name||'Pendiente de firma')}</strong><small>${esc(role)}</small></div>`;
  return `<header class="delivery-report-head"><img src="assets/logo/vallejo-properties.png" alt="Vallejo Properties"><h2>REPORTE DE ENTREGA DE TRABAJO DE MANTENIMIENTO</h2></header><section class="delivery-report-info"><div><b>Ubicación / Predio:</b><span>${esc(task.property)}</span></div><div><b>Fecha:</b><span>${fmtDate(task.finishedAt||task.dueDate)}</span></div><div><b>Responsable del Servicio:</b><span>${esc('Arq. Cristina Sosa Hernández')}</span></div><div><b>Folio preventivo:</b><span>${esc(reportId)}</span></div></section><section class="delivery-maintenance-type"><strong>Tipo de mantenimiento:</strong><span><b>Preventivo</b> X</span><span><b>Correctivo</b></span><span><b>Programado</b></span></section><section class="delivery-report-section"><h3>1. Descripción General del Servicio</h3><p>${esc(task.deliveryReport?.description??task.description??'')}</p></section><section class="delivery-report-section"><h3>2. Actividades Realizadas</h3><ul>${activities.map(item=>`<li>${completed.has(item.id)?'✓':'○'} ${esc(task.deliveryReport?.activityLabels?.[item.id]??item.label)}</li>`).join('')}</ul></section><section class="delivery-report-section"><h3>3. Materiales solicitados</h3>${materials.length?`<ul>${materials.map(item=>`<li>${esc(item)}</li>`).join('')}</ul>`:'<p>No se solicitaron materiales para esta tarea.</p>'}</section><section class="delivery-report-dates"><h3>4. Fecha del Servicio</h3><div><b>Inicio:</b><span>${fmtDate(task.scheduledDate)}</span><b>Término:</b><span>${fmtDate(task.finishedAt||task.dueDate)}</span></div></section><section class="delivery-report-section"><h3>5. Evidencia Fotográfica</h3><div class="delivery-report-photos">${photos}</div></section><section class="delivery-report-note"><strong>Nota:</strong><p>Este reporte respalda la ejecución y entrega del servicio conforme a los lineamientos establecidos y podrá usarse como evidencia documental.</p></section><section class="delivery-report-signatures">${signatureBlock(task.workerSignature,task.assignee,'REALIZÓ')}${signatureBlock(task.authorizationSigner?'':task.approvalSignature,'Arq. Cristina Sosa Hernández','RESPONSABLE DEL SERVICIO')}${signatureBlock(task.authorizationSigner?task.approvalSignature:task.authorizationSignature,authorizationNames[task.authorizationSigner],'AUTORIZÓ')}</section>`;
}

const authorizationNames={cristina:'Arq. Cristina Sosa Hernández',andres:'Arq. Andrés José Rubio'};

const reportEditor=()=>DB.users().find(user=>user.activo&&user.id===folderIdentity?.id&&['andres','cristina','jorge','mantenimiento','admin'].includes(String(user.usuario).toLowerCase()));
function openDeliveryReport(task,editing=false){
  const edit=$('#editDeliveryReport');
  const editor=reportEditor;
  edit.hidden=!(editor()&&task.status==='Realizado'&&task.approvalSignature);
  edit.onclick=()=>{
    const form=$('#editDeliveryReportForm'),dialog=$('#editDeliveryReportDialog');
    form.elements.description.value=task.deliveryReport?.description??task.description??'';
    const fields=form.querySelector('[data-report-fields]'),overrides=task.deliveryReport||{};
    fields.innerHTML=`<label>Materiales solicitados<textarea name="materials">${esc(overrides.materials??task.missingMaterials??'')}</textarea></label><label>Inicio<input type="date" name="start" value="${esc(overrides.start??task.scheduledDate??'')}"></label><label>Término<input type="date" name="end" value="${esc(overrides.end??String(task.finishedAt||task.dueDate||'').slice(0,10))}"></label>${taskActivities(task).map((item,i)=>`<label>Actividad ${i+1}<input name="activity" required value="${esc(overrides.activityLabels?.[item.id]??item.label)}"></label>`).join('')}<label>Quién autoriza<select name="signer"><option value="">Conservar</option><option value="cristina">Arq. Cristina</option><option value="andres">Arq. Andrés</option></select></label><p>Deja en blanco las firmas que no quieras reemplazar. Cada persona debe trazar su propia firma.</p>${canvasBlock('reportWorkerSignature','Nueva firma de quien realizó')}${canvasBlock('reportApprovalSignature','Nueva firma de autorización')}`;
    dialog.showModal();
    const pads={};
    for(const id of ['reportWorkerSignature','reportApprovalSignature']){
      pads[id]=signature(fields.querySelector('#'+id));
      fields.querySelector('[data-clear="'+id+'"]').onclick=()=>pads[id].clear();
    }
    form.onsubmit=async event=>{
      event.preventDefault();
      const user=editor(),latest=tasks().find(item=>item.id===task.id);
      const description=form.elements.description.value.trim();
      if(!user||latest?.status!=='Realizado'||!latest.approvalSignature||!description)return;
      const data=new FormData(form),start=data.get('start'),end=data.get('end'),signer=data.get('signer');
      const approval=pads.reportApprovalSignature,worker=pads.reportWorkerSignature;
      if(start&&end&&start>end)return notify('La fecha de término no puede ser anterior al inicio.','error');
      if(Boolean(signer)===approval.isEmpty())return notify('Para reemplazar la autorización, selecciona quién firma y captura su firma.','error');
      const activityLabels=Object.fromEntries(taskActivities(task).map((item,i)=>[item.id,data.getAll('activity')[i]]));
      const revision={...latest.deliveryReport,description,activityLabels,materials:data.get('materials'),start,end};
      if(!worker.isEmpty())revision.workerSignature=worker.data();
      if(!approval.isEmpty()){revision.authorizationSigner=signer;revision.authorizationSignature=approval.data()}
      const button=form.querySelector('[type=submit]');
      if(button.disabled)return;
      button.disabled=true;
      try{
        const saved=await DB.savePreventiveTask({...latest,deliveryReport:revision,history:[...(latest.history||[]),{action:'Reporte de entrega editado',at:new Date().toISOString(),by:user.usuario}]});
        dialog.close();
        $('#deliveryReportBody').innerHTML=deliveryReportMarkup(saved);
        const inline=$('.inline-delivery-report');if(inline&&currentTask?.id===saved.id){currentTask=saved;inline.innerHTML=deliveryReportMarkup(saved)}
        render();
        notify(saved._pendingSync?'Reporte guardado en este dispositivo. Pendiente de sincronizar.':'Reporte actualizado correctamente.');
      }catch(error){console.error(error);notify('No se pudo guardar el reporte.','error')}finally{button.disabled=false}
    };
  };
  $('#deliveryReportBody').innerHTML=deliveryReportMarkup(task);
  $('#deliveryReportDialog').showModal();
  if(editing&&!edit.hidden)edit.click();
}

async function openExecute(id){
  currentTask=tasks().find(task=>task.id===id);if(!currentTask)return;
  $('#executeTitle').textContent=currentTask.description;$('#executeMeta').textContent=`${currentTask.property} · ${currentTask.assignee} · vence ${fmtDate(currentTask.dueDate)}`;
  const readOnly=isDone(currentTask),waiting=['Programado','Pendiente'].includes(currentTask.status),inProgress=currentTask.status==='En proceso',canApprove=(canAssign()||String(folderIdentity?.usuario).toLowerCase()==='andres')&&currentTask.status==='Terminado';
  const revisionNotice=currentTask.needsRevision?`<div class="architect-alert"><strong>Tuviste una observación de la Arq.</strong><p>${esc(currentTask.architectObservation||'Revisa las indicaciones y realiza las modificaciones solicitadas.')}</p></div>`:'';
  const materialRequestNotice=currentTask.materialsRequestedAt?'<p class="material-requested-notice">✓ Solicitud de materiales guardada. La tarea no cambiará a En proceso hasta confirmar que se recibió el material.</p>':'';
  const waitingBlock=`<section class="execution-card"><h3><span class="step-number">1</span>Actividades programadas</h3>${taskActivities(currentTask).map(item=>`<label class="execution-check"><input type="checkbox" data-wait-complete="${item.id}" ${(currentTask.completedActivities||[]).includes(item.id)?'checked':''}><span><strong>${esc(item.label)}</strong><small>${esc(item.frequency||'')}</small></span></label>`).join('')||'<p class="empty-state">No se registraron actividades en esta tarea.</p>'}</section><section class="execution-card"><h3><span class="step-number">2</span>Observaciones de programación</h3><textarea rows="4" readonly placeholder="Sin observaciones de programación">${esc(currentTask.assignmentNotes||currentTask.description||'')}</textarea></section><section class="execution-card materials-card"><h3><span class="step-number">3</span>¿Necesitas materiales?</h3><div class="material-choice"><label><input type="radio" name="needsMaterials" value="yes" ${currentTask.needsMaterials===true?'checked':''}> Sí</label><label><input type="radio" name="needsMaterials" value="no" ${currentTask.needsMaterials===false?'checked':''}> No</label></div><label id="missingMaterialsWrap" class="${currentTask.needsMaterials===true?'':'hidden'}"><span>Materiales faltantes</span><textarea id="missingMaterials" rows="4" placeholder="Escribe los materiales que te hacen falta para realizar el trabajo">${esc(currentTask.missingMaterials||'')}</textarea>${materialRequestNotice}</label></section>`;
  const workBlock=`${revisionNotice}<section class="execution-card"><h3><span class="step-number">1</span>Actividades</h3>${taskActivities(currentTask).map(item=>`<label class="execution-check"><input type="checkbox" data-complete="${item.id}" ${(currentTask.completedActivities||[]).includes(item.id)?'checked':''} ${readOnly||canApprove?'disabled':''}><span><strong>${esc(item.label)}</strong><small>${esc(item.frequency||'')}</small></span></label>`).join('')}</section><section class="execution-card"><h3><span class="step-number">2</span>Observaciones generales</h3><textarea id="executionNotes" rows="4" ${readOnly||canApprove?'readonly':''} placeholder="Escribe hallazgos, trabajos realizados o pendientes">${esc(currentTask.executionNotes||'')}</textarea></section><section class="execution-card"><h3><span class="step-number">3</span>Evidencia fotográfica</h3><label class="photo-drop">📷 <strong>Tomar o adjuntar fotografías</strong><span>Máximo 6; se optimizan para usar poco espacio.</span><input id="executionPhotos" type="file" accept="image/*" multiple ${readOnly||canApprove?'disabled':''}></label><div id="executionPhotoPreview" class="photo-preview"></div></section>${canvasBlock('workerSignature','Firma de quien realizó el trabajo',currentTask.workerSignature)}${canApprove||currentTask.approvalSignature?`${canvasBlock('approvalSignature','Firma de autorización',currentTask.approvalSignature,canApprove?'<div class="authorization-field"><label for="authorizationSigner">Quién autoriza</label><select id="authorizationSigner"><option value="">Selecciona quién firma</option><option value="cristina">Arq. Cristina</option><option value="andres">Arq. Andrés</option></select></div>':'')}<section class="execution-card"><h3><span class="step-number">✎</span>Observación de la arquitecta</h3><textarea id="architectObservation" rows="4" placeholder="Escribe la observación o modificación solicitada">${esc(currentTask.architectObservation||'')}</textarea></section>`:''}`;
  const waitingAction=`<button class="btn big ${currentTask.needsMaterials===true?'':'hidden'}" id="requestMaterials">Solicitar materiales</button><button class="btn primary big" id="startTask" ${currentTask.needsMaterials===true&&!currentTask.materialsRequestedAt?'disabled':''}>${currentTask.needsMaterials===true?'Recibí materiales e iniciar tarea':'Enterado e iniciar tarea'}</button>`;
  $('#executeContent').innerHTML=`<div class="execution-summary"><div><small>Predio</small><strong>${esc(currentTask.property)}</strong></div><div><small>Cliente / espacio</small><strong>${esc(currentTask.client||'Área común')}${currentTask.space?` · ${esc(currentTask.space)}`:''}</strong></div><div><small>Estado</small><strong><span class="status ${statusClass(currentTask.status)}">${statusLabel(currentTask.status)}</span></strong>${currentTask.status==='Pendiente'?`<span class="execution-origin">Viene de: ${esc(pendingOrigin(currentTask))}</span>`:''}</div></div><div class="execution-steps">${waiting?waitingBlock:workBlock}</div><div class="execution-actions">${currentTask.status==='Realizado'&&currentTask.approvalSignature?'<button class="btn" id="previewDeliveryReport">Ver reporte de entrega</button>':''}${waiting?waitingAction:''}${inProgress?'<button class="btn big" id="activitiesPending">Faltan actividades</button><button class="btn primary big" id="finishTask">Dar por terminada la tarea</button>':''}${canApprove?'<button class="btn" id="requestChanges">Realizar modificaciones</button><button class="btn primary big" id="approveTask">Manto. validado</button>':''}</div>`;
  const statusNode=$('#executeContent .execution-summary .status');if(statusNode)statusNode.textContent=statusLabel(currentTask.status);if(currentTask.status==='Realizado')$('#executeContent').insertAdjacentHTML('beforeend',`<section class="validated-report-section"><div class="validated-report-heading"><div><span>🔨 PREVENTIVO VALIDADO</span><h2>Reporte completo del servicio</h2><p>Validado por ${esc(currentTask.approvedBy||'Arq. Cristina')}.</p></div><div>${reportEditor()&&currentTask.approvalSignature?'<button class="btn" id="editValidatedReport">Editar reporte</button>':'' }<button class="btn primary" id="openValidatedReport">Abrir / guardar PDF</button></div></div><article class="delivery-report-sheet inline-delivery-report">${deliveryReportMarkup(currentTask)}</article></section>`);
  let photos=[...(currentTask.photos||[])];const drawPhotos=()=>{if($('#executionPhotoPreview'))$('#executionPhotoPreview').innerHTML=photos.map((src,index)=>`<figure><img src="${src}" alt="Evidencia ${index+1}"><button type="button" data-remove-photo="${index}">×</button></figure>`).join('')};drawPhotos();
  if($('#executionPhotoPreview'))$('#executionPhotoPreview').onclick=event=>{const button=event.target.closest('[data-remove-photo]');if(!button||readOnly||canApprove)return;photos.splice(Number(button.dataset.removePhoto),1);drawPhotos()};
  $('#executionPhotos')?.addEventListener('change',async event=>{for(const file of [...event.target.files].slice(0,6-photos.length)){if(file.type.startsWith('image/'))photos.push(await compress(file))}drawPhotos()});
  const signatures={};for(const id of ['workerSignature','approvalSignature']){const canvas=$(`#${id}`);if(!canvas)continue;signatures[id]=signature(canvas);await signatures[id].load(currentTask[id]);$(`[data-clear="${id}"]`).onclick=()=>signatures[id].clear()}
  const collect=()=>({...currentTask,completedActivities:$$('[data-complete]:checked').map(input=>input.dataset.complete),executionNotes:$('#executionNotes')?.value.trim()||currentTask.executionNotes||'',photos,workerSignature:signatures.workerSignature?.isEmpty()?'':signatures.workerSignature?.data()||currentTask.workerSignature||'',approvalSignature:signatures.approvalSignature?.isEmpty()?'':signatures.approvalSignature?.data()||currentTask.approvalSignature||'',architectObservation:$('#architectObservation')?.value.trim()||currentTask.architectObservation||''});
  if($('#previewDeliveryReport'))$('#previewDeliveryReport').onclick=()=>openDeliveryReport(collect());
  if($('#openValidatedReport'))$('#openValidatedReport').onclick=()=>openDeliveryReport(collect());
  if($('#editValidatedReport'))$('#editValidatedReport').onclick=()=>openDeliveryReport(currentTask,true);
  const refreshMaterialButton=()=>{const yes=$('[name="needsMaterials"]:checked')?.value==='yes';$('#missingMaterialsWrap')?.classList.toggle('hidden',!yes);$('#requestMaterials')?.classList.toggle('hidden',!yes);if($('#startTask')){$('#startTask').textContent=yes?'Recibí materiales e iniciar tarea':'Enterado e iniciar tarea';$('#startTask').disabled=yes&&!currentTask.materialsRequestedAt}};
  $$('[name="needsMaterials"]').forEach(input=>input.onchange=refreshMaterialButton);
  $$('[data-wait-complete]').forEach(input=>input.onchange=async()=>{const completedActivities=$$('[data-wait-complete]:checked').map(item=>item.dataset.waitComplete);currentTask={...currentTask,completedActivities,history:[...(currentTask.history||[]),{action:'Avance del checklist guardado',at:new Date().toISOString(),by:(folderIdentity||session)?.nombre}]};await DB.savePreventiveTask(currentTask);confirmAdvance('El avance del checklist quedó guardado.');render()});
  if($('#requestMaterials'))$('#requestMaterials').onclick=async()=>{const missingMaterials=$('#missingMaterials')?.value.trim()||'';if(!missingMaterials)return notify('Escribe los materiales faltantes.','error');const now=new Date().toISOString();currentTask={...currentTask,needsMaterials:true,missingMaterials,materialsRequestedAt:currentTask.materialsRequestedAt||now,materialsReceived:false,history:[...(currentTask.history||[]),{action:`Materiales solicitados: ${missingMaterials}`,at:now,by:(folderIdentity||session)?.nombre}]};await DB.savePreventiveTask(currentTask);confirmAdvance('La solicitud y la lista de materiales se guardaron. La tarea no cambiará a En proceso hasta recibirlos.');openExecute(currentTask.id);render()};
  if($('#startTask'))$('#startTask').onclick=async()=>{const choice=$('[name="needsMaterials"]:checked');if(!choice)return notify('Indica si necesitas materiales.','error');const needsMaterials=choice.value==='yes',missingMaterials=$('#missingMaterials')?.value.trim()||'';if(needsMaterials&&!currentTask.materialsRequestedAt)return notify('Primero guarda la solicitud de materiales.','error');const now=new Date().toISOString();currentTask={...currentTask,needsMaterials,missingMaterials,status:'En proceso',startedAt:now,materialsReceived:needsMaterials,materialsReceivedAt:needsMaterials?now:'',history:[...(currentTask.history||[]),{action:needsMaterials?'Material recibido; tarea iniciada':'Enterado; tarea iniciada',at:now,by:(folderIdentity||session)?.nombre}]};await DB.savePreventiveTask(currentTask);confirmAdvance(needsMaterials?'Se registró la recepción del material y la tarea pasó a En proceso.':'Se confirmó de enterado y la tarea pasó a En proceso.');openExecute(currentTask.id);render()};
  if($('#activitiesPending'))$('#activitiesPending').onclick=async()=>{const value=collect(),now=new Date().toISOString();currentTask={...value,status:'En proceso',activitiesPending:true,progressSavedAt:now,history:[...(value.history||[]),{action:'Avance guardado; faltan actividades por realizar',at:now,by:(folderIdentity||session)?.nombre}]};await DB.savePreventiveTask(currentTask);confirmAdvance('El checklist, las observaciones y las fotografías quedaron guardados. La tarea continúa En proceso.');$('#executeDialog').close();render()};
  if($('#finishTask'))$('#finishTask').onclick=async()=>{const value=collect();if(value.completedActivities.length!==value.activities.length)return notify('Marca todas las actividades realizadas.','error');if(!value.photos.length)return notify('Adjunta al menos una evidencia fotográfica.','error');if(!value.workerSignature)return notify('Solicita la firma de quien realizó el trabajo.','error');currentTask={...value,status:'Terminado',finishedAt:new Date().toISOString(),history:[...(value.history||[]),{action:'Tarea terminada y enviada a autorización',at:new Date().toISOString(),by:(folderIdentity||session)?.nombre}]};await DB.savePreventiveTask(currentTask);confirmAdvance('La tarea terminó y se envió a validación de la arquitecta.');$('#executeDialog').close();render()};
  if($('#requestChanges'))$('#requestChanges').onclick=async()=>{const value=collect();if(!value.architectObservation)return notify('Escribe la observación de la arquitecta.','error');currentTask={...value,status:'En proceso',needsRevision:true,approvalSignature:'',history:[...(value.history||[]),{action:`La Arq. solicitó modificaciones: ${value.architectObservation}`,at:new Date().toISOString(),by:(folderIdentity||session)?.nombre}]};await DB.savePreventiveTask(currentTask);confirmAdvance('La observación de la arquitecta se envió al encargado y la tarea volvió a En proceso.');$('#executeDialog').close();render()};
  if($('#approveTask'))$('#approveTask').onclick=async()=>{const value=collect();if(!value.approvalSignature)return notify('Firma la autorización antes de finalizar.','error');const signer=$('#authorizationSigner')?.value;if(!['cristina','andres'].includes(signer))return notify('Selecciona quién firma la autorización.','error');await approveTask({...value,authorizationSigner:signer})};
  $('#executeDialog').showModal();
}

async function approveTask(task){
  const now=new Date().toISOString(),completed={...task,status:'Realizado',needsRevision:false,approvedAt:now,approvedBy:(folderIdentity||session)?.nombre,readyForBitacora:true,history:[...(task.history||[]),{action:'Preventivo autorizado; integración a Bitácoras pendiente de recibir carpetas definitivas',at:now,by:(folderIdentity||session)?.nombre}]};
  const saved=await DB.savePreventiveTask(completed);currentTask=completed;$('#executeDialog').close();confirmAdvance(saved._pendingSync?'El mantenimiento quedó validado y protegido en este dispositivo; se sincronizará al recuperar conexión.':'El mantenimiento quedó validado por la arquitecta. Ya aparece en los expedientes de Administración como Preventivos al sincronizarse.');render();if(selectedProperty&&$('#propertyDialog').open)openProperty(selectedProperty);
}

function bind(){
  let refreshing=false;
  const refreshFolder=async()=>{
    if(!folderIdentity||previewMode||refreshing||$('#saveAssignmentButton').disabled)return;
    refreshing=true;
    try{await DB.flushPendingStates();await DB.refreshSharedState();render()}catch(error){console.warn('Sin conexión para actualizar Preventivos.',error)}finally{refreshing=false}
  };
  window.addEventListener('online',refreshFolder);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshFolder()});
  $('#newTask').onclick=()=>openAssignment(selectedProperty);$('#newTaskInProperty').onclick=()=>{$('#propertyDialog').close();openAssignment(selectedProperty)};$('#backToProperties').onclick=returnToProperties;$('#propertySearch').oninput=renderProperties;$('#newPreventiveProperty').onclick=async()=>{if(!canAssign())return notify('Sólo Configuración puede crear predios.','error');const name=prompt('Nombre del nuevo predio');if(!name?.trim())return;const normalized=name.trim().toUpperCase();if(inventory.some(property=>normalize(property.name)===normalize(normalized)))return notify('Este predio ya existe.','error');inventory.push({id:`manual-${uid()}`,name:normalized,address:'',spaces:[],source:'Configuración'});const properties=DB.properties();if(!properties.includes(normalized)){properties.push(normalized);properties.sort((a,b)=>a.localeCompare(b,'es'));await DB.saveShared(DB.keys.properties,properties)}renderProperties();notify('Predio agregado correctamente.')};
  $('#taskForm').onsubmit=saveAssignment;$$('[data-close-task]').forEach(button=>button.onclick=()=>$('#taskDialog').close());$$('[data-close-execute]').forEach(button=>button.onclick=()=>$('#executeDialog').close());
  $('#activitySearch').oninput=event=>renderActivityOptions(event.target.value);$('#customActivity').onclick=()=>{const label=prompt('Escribe la actividad preventiva');if(!label)return;const item={id:`custom-${uid()}`,category:'Otra actividad',system:'Personalizada',label:label.trim(),frequency:'Según programación',custom:true};template.activities.push(item);editingTask={...(editingTask||{}),activities:[...(editingTask?.activities||[]),item]};renderActivityOptions($('#activitySearch').value)};
  const updatePeriod=()=>{const type=$('#periodFilter').value,input=$('#monthFilter'),labels={month:'Mes',day:'Día',year:'Año',all:'Periodo'};$('#periodValueLabel').textContent=labels[type];input.disabled=type==='all';input.type=type==='day'?'date':type==='year'?'number':'month';input.placeholder=type==='year'?'Ej. 2027':'';if(type==='year'){input.min='2020';input.max='2100';input.value=input.value.slice(0,4)||String(new Date().getFullYear())}else if(type==='month'&&input.value.length!==7)input.value=today().slice(0,7);else if(type==='day'&&input.value.length!==10)input.value=today();render()};
  ['searchPreventive','statusFilter','assigneeFilter','monthFilter'].forEach(id=>$(`#${id}`).addEventListener(id==='searchPreventive'?'input':'change',render));$('#periodFilter').onchange=updatePeriod;$('#clearPreventiveFilters').onclick=()=>{$('#searchPreventive').value='';$('#statusFilter').value='';$('#assigneeFilter').value='';$('#periodFilter').value='month';$('#monthFilter').value=today().slice(0,7);updatePeriod()};
  $('#notificationButton').onclick=()=>{renderNotifications();$('#notificationDialog').showModal()};$('#closeNotifications').onclick=()=>$('#notificationDialog').close();$('#enableDeviceNotifications').onclick=async()=>{const permission=await Notification.requestPermission();renderNotifications();if(permission==='granted'){new Notification('Preventivos · Vallejo Properties',{body:'Los avisos de tareas quedaron activados.'});notify('Avisos activados en este dispositivo.')}else notify('No se activaron los avisos del navegador.','error')};
  $$('.view-toggle button').forEach(button=>button.onclick=()=>setView(button.dataset.view));
  $$('[data-property-action]').forEach(button=>button.onclick=()=>{const action=button.dataset.propertyAction;$('#propertyDialog').close();if(action==='assign')openAssignment(selectedProperty);else{$('#searchPreventive').value=selectedProperty;render();setView(action)}});
  $$('[data-module-action]').forEach(button=>button.onclick=()=>{const action=button.dataset.moduleAction;if(action==='assign')openAssignment(selectedProperty);else setView(action)});
  const downloadReport=$('#printPreventiveReport');
  downloadReport.textContent='Descargar Excel';
  downloadReport.onclick=()=>{
    if(!selectedProperty||!folderIdentity)return;
    try{
      const property=selectedProperty;
      const list=filteredTasks().filter(task=>normalize(task.property)===normalize(property));
      const url=URL.createObjectURL(preventiveWorkbook(property,list,statusLabel,today()));
      const link=document.createElement('a');
      link.href=url;link.download=`Preventivos-${property.replace(/[^\p{L}\p{N}-]+/gu,'-')}-${today()}.xlsx`;
      document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
    }catch(error){console.error(error);notify('No se pudo generar el Excel.','error')}
  };
  $('#closeDeliveryReport').onclick=()=>$('#deliveryReportDialog').close();
  $('#printDeliveryReport').onclick=async()=>{
    const button=$('#printDeliveryReport');
    if(button.disabled)return;
    button.disabled=true;
    const copy=$('#deliveryReportBody').cloneNode(true);
    copy.id='deliveryReportPrint';
    document.body.append(copy);
    try{
      await Promise.allSettled(Array.from(copy.querySelectorAll('img'),img=>img.decode()));
      document.body.classList.add('printing-delivery-report');
      window.print();
    }finally{
      copy.remove();
      document.body.classList.remove('printing-delivery-report');
      button.disabled=false;
    }
  };
  $('[data-logout]').onclick=()=>{localStorage.removeItem(DB.keys.session);location.href='login'};
  window.addEventListener('vp:sync-requested',async()=>{if(!folderIdentity)return;await DB.flushPending();await DB.refreshSharedState();await syncOpenTaskAssignees({cloud:true});if($('#taskDialog').open)updateAssignees($('#taskProperty').value);render()});
  window.addEventListener('storage',async event=>{if(!folderIdentity)return;if(event.key!==DB.keys.settings)return;await syncOpenTaskAssignees({cloud:true});if($('#taskDialog').open)updateAssignees($('#taskProperty').value);render()});
}

function seedPreviewTasks(){
  const date=offset=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10),createdAt=new Date().toISOString(),pick=(...ids)=>template.activities.filter(item=>ids.includes(item.id));
  const examples=[
    {id:'demo-programado',property:'CAMPIRANO',space:'ÁREAS COMUNES',client:'Vallejo Properties',assignee:'RAÚL',scheduledDate:date(2),dueDate:date(5),description:'Revisión preventiva de señalización y rutas de evacuación',activities:pick('pintura-reunion','pintura-ruta'),status:'Programado',completedActivities:[],photos:[]},
    {id:'demo-pendiente',property:'HORACIO',space:'AZOTEA',client:'Áreas comunes',assignee:'Isaac',scheduledDate:date(-1),dueDate:date(1),description:'Limpieza de azotea y bajadas pluviales',activities:pick('azotea-limpieza','azotea-impermeable'),status:'Pendiente',completedActivities:[],photos:[]},
    {id:'demo-proceso',property:'MORESA 2',space:'BODEGA 1',client:'ETRUSCA COMERCIAL',assignee:'RAÚL',scheduledDate:date(0),dueDate:date(4),description:'Revisión de bombas de agua y sistema hidroneumático',activities:pick('agua-bombas','agua-hidroneumatico','agua-cisterna'),status:'En proceso',completedActivities:['agua-bombas'],photos:[]},
    {id:'demo-terminado',property:'MALTA',space:'BAÑOS',client:'Henkel',assignee:'GUSTAVO',scheduledDate:date(-4),dueDate:date(-1),description:'Revisión preventiva de sanitarios y detección de fugas',activities:pick('infra-sanitarios','infra-puertas'),status:'Terminado',completedActivities:['infra-sanitarios','infra-puertas'],photos:[],evidenceCount:2,workerSignature:'',executionNotes:'Se revisaron muebles sanitarios y conexiones visibles. Sin fugas activas.'},
    {id:'demo-realizado',property:'PROARCE',space:'DULCE',client:'PROARCE',assignee:'PEDRO',scheduledDate:date(-12),dueDate:date(-10),description:'Revisión y mantenimiento de alumbrado general',activities:pick('elec-alumbrado','elec-tableros'),status:'Realizado',completedActivities:['elec-alumbrado','elec-tableros'],photos:[],evidenceCount:2,workerSignature:'',approvalSignature:'',executionNotes:'Servicio realizado conforme a programa.',approvedAt:createdAt,approvedBy:'Cristina'}
  ].map(task=>({...task,serviceResponsible:'Arq. Cristina',maintenanceType:'Preventivo',assignmentNotes:'Tarea demostrativa.',createdAt,createdBy:'Cristina',history:[{action:'Tarea de simulación creada',at:createdAt,by:'Cristina'}]}));
  const current=DB.preventiveTasks().filter(task=>!String(task.id).startsWith('demo-')&&task.id!=='preview-task');DB.write(DB.keys.preventives,[...current,...examples],{sync:false});
}

async function init(){
  const localPreview=['127.0.0.1','localhost'].includes(location.hostname)&&new URLSearchParams(location.search).has('preview');
  previewMode=localPreview;session=localPreview?{id:'preview',nombre:'Cristina',rol:'admin',permisos:{trabajos:true,administracion:true,configuracion:true}}:(DB.users().find(user=>user.activo&&user.id===DB.read(DB.keys.session,null)?.id)||null);
  if(localPreview)await DB.seed({waitForCloud:false});
  await loadInventory();
  if(localPreview){seedPreviewTasks();$('#previewBanner').classList.remove('hidden')}
  document.body.classList.add('folder-index');$('#monthFilter').value=today().slice(0,7);bind();if(!canAssign()){$('#newTask').classList.add('hidden');$('#newTaskInProperty').classList.add('hidden');$('#newPreventiveProperty').classList.add('hidden')}$('#assigneeFilter').innerHTML='<option value="">Todos</option>'+(session?assignees():[]).map(name=>`<option>${esc(name)}</option>`).join('');if(session?.rol==='encargado'&&assignees().some(name=>normalize(name)===normalize((folderIdentity||session)?.nombre)))$('#assigneeFilter').value=assignees().find(name=>normalize(name)===normalize((folderIdentity||session)?.nombre));render();
}
init();
