const mime='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const xml=value=>String(value??'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

// ZIP with stored entries; XLSX does not require compression.
function pack(files){
  const encoder=new TextEncoder(),chunks=[],directory=[];let offset=0,size=0;
  const block=(length,fields)=>{const data=new Uint8Array(length),view=new DataView(data.buffer);for(const [at,value,width] of fields)view[width===2?'setUint16':'setUint32'](at,value,true);return data};
  for(const [path,content] of Object.entries(files)){
    const name=encoder.encode(path),data=encoder.encode(content);let crc=-1;
    for(const byte of data){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0)}
    const local=block(30,[[0,0x04034b50],[4,20,2],[12,33,2],[14,~crc],[18,data.length],[22,data.length],[26,name.length,2]]);
    directory.push(block(46,[[0,0x02014b50],[4,20,2],[6,20,2],[14,33,2],[16,~crc],[20,data.length],[24,data.length],[28,name.length,2],[42,offset]]),name);
    size+=46+name.length;chunks.push(local,name,data);offset+=30+name.length+data.length;
  }
  const count=directory.length/2;
  return new Blob([...chunks,...directory,block(22,[[0,0x06054b50],[8,count,2],[10,count,2],[12,size],[16,offset]])],{type:mime});
}

export function preventiveWorkbook(property,tasks,label,today){
  const activities=tasks.flatMap(t=>(t.activities||[]).map(a=>[t.reportId||t.id,a.label,a.frequency||'',(t.completedActivities||[]).includes(a.id)?'Sí':'No']));
  const sheets=[
    ['Resumen',[['Predio',property],['Tareas',tasks.length],...['Programado','Pendiente','En proceso','Terminado','Realizado'].map(status=>[label(status),tasks.filter(t=>t.status===status).length])]],
    ['Programa Anual',[['Folio','Espacio','Cliente','Descripción','Encargado','Responsable del servicio','Programada','Vence','Terminada','Estado','Observaciones de programación','Observaciones del trabajo','Materiales solicitados','Evidencias'],...tasks.map(t=>[t.reportId||t.id,t.space,t.client,t.description,t.assignee,t.serviceResponsible,t.scheduledDate,t.dueDate,t.finishedAt?.slice(0,10),label(t.status),t.assignmentNotes,t.executionNotes,t.missingMaterials,Math.max(t.photos?.length||0,t.evidenceCount||0)])]],
    ['Catálogo Checklist',[['Folio','Actividad','Frecuencia','Realizada'],...activities]],
    ['Agenda diaria',[['Fecha','Tarea','Encargado','Estado'],...tasks.filter(t=>t.scheduledDate).sort((a,b)=>a.scheduledDate.localeCompare(b.scheduledDate)).map(t=>[t.scheduledDate,t.description,t.assignee,label(t.status)])]],
    ['Centro de alertas',[['Vencimiento','Tarea','Aviso'],...tasks.filter(t=>t.dueDate&&t.dueDate<today&&t.status!=='Realizado').map(t=>[t.dueDate,t.description,t.status==='Terminado'?'Falta validar':'Vencida'])]],
    ['Control por predio',[['Predio','Folio','Estado','Actividades realizadas','Actividades totales'],...tasks.map(t=>[property,t.reportId||t.id,label(t.status),(t.activities||[]).filter(a=>(t.completedActivities||[]).includes(a.id)).length,t.activities?.length||0])]]
  ];
  const files={
    '[Content_Types].xml':`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((_,i)=>`<Override PartName="/xl/worksheets/sheet${i+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels':`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml':`<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets>${sheets.map(([name],i)=>`<sheet name="${xml(name)}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels':`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_,i)=>`<Relationship Id="rId${i+1}" Type="${rel}/worksheet" Target="worksheets/sheet${i+1}.xml"/>`).join('')}</Relationships>`
  };
  sheets.forEach(([,rows],i)=>{
    files[`xl/worksheets/sheet${i+1}.xml`]=`<worksheet xmlns="${ns}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="${rows[0].length}" width="26" customWidth="1"/></cols><sheetData>${rows.map((row,r)=>`<row r="${r+1}">${row.map((value,c)=>{const ref=String.fromCharCode(65+c)+(r+1);return typeof value==='number'?`<c r="${ref}"><v>${value}</v></c>`:`<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`}).join('')}</row>`).join('')}</sheetData></worksheet>`;
  });
  return pack(files);
}
