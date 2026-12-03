import { app,BrowserWindow,dialog } from 'electron'
import { mkdir,writeFile,mkdtemp,unlink,rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { members,type Message } from '../../src/shared/studio'
import { USER_LOGO_SVG } from '../../src/shared/brands'
const escape=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
function render(list:Message[],format:'pdf'|'md'|'txt'){
  return list.map(m=>{
    const member=members.find(x=>x.alias===m.speaker),label=member?.name||'User',color=member?.color||'#252a30'
    const time=new Date(m.at).toLocaleTimeString('en-GB')
    if(format==='txt')return label+' · '+time+'\n\n'+m.text
    const svg=member?.svg||USER_LOGO_SVG
    const logo='data:image/svg+xml;base64,'+Buffer.from(svg).toString('base64')
    const header='<img width="18" height="18" alt="" style="vertical-align:-3px;margin-right:7px" src="'+logo+'"><strong style="color:'+color+'">'+label+' · '+time+'</strong>'
    const body=escape(m.text).replace(/\n/g,'<br>')
    if(format==='md')return header+'\n\n<span style="color:'+color+'">'+body+'</span>'
    return '<section><header>'+header+'</header><p>'+body.replace(/`([^`]+)`/g,'<code>$1</code>').replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>')+'</p></section>'
  }).join('\n\n')+'\n'
}
export async function exportChat(parent:BrowserWindow,messages:Message[],topic:string,format:'pdf'|'md'|'txt'){
  const directory=join(app.getPath('desktop'),'对话');await mkdir(directory,{recursive:true})
  const d=new Date(),stamp=[String(d.getFullYear()).slice(-2),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('')
  const stem='对话'+stamp+'_'+topic
  if(format!=='pdf'){
    const save=await dialog.showSaveDialog(parent,{defaultPath:join(directory,stem+'.'+format),filters:[{name:format.toUpperCase(),extensions:[format]}]})
    if(save.canceled||!save.filePath)return ''
    await writeFile(save.filePath,render(messages,format));return save.filePath
  }
  const temp=await mkdtemp(join(app.getPath('temp'),'until23-print-'))
  const document=join(temp,'conversation.html')
  const printer=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,javascript:false,partition:'print-room'}})
  try{
    const html='<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'"><style>@page{size:A4;margin:16mm 18mm}body{font:10.5pt/1.72 "Microsoft YaHei UI",sans-serif;color:#303331;overflow-wrap:anywhere}header{break-after:avoid}section{margin-bottom:6mm}p{margin:1mm 0}code{background:#eee;padding:1px 4px}h1{font-size:19pt}</style><h1>'+escape(topic)+'</h1>'+render(messages,'pdf')
    await writeFile(document,html,'utf8')
    await printer.loadFile(document)
    const bytes=await printer.webContents.printToPDF({pageSize:'A4',printBackground:true,preferCSSPageSize:true})
    for(let i=1;;i++){
      const path=join(directory,stem+(i>1?'_'+i:'')+'.pdf')
      try{await writeFile(path,bytes,{flag:'wx'});return path}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}
    }
  }finally{
    if(!printer.isDestroyed())printer.destroy()
    await unlink(document).catch(()=>{});await rmdir(temp).catch(()=>{})
  }
}
