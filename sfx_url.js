'use strict';
/* Optional URL import (advanced). yt-dlp lives in Pastecut's own venv; no shell strings are built from user text. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

module.exports = function initSfxUrl(ctx, { root, addMine }) {
  const {api,log,HttpError,readJson,media} = ctx;
  const urlImportDir = () => path.join(root(), 'incoming');
  const ytVenvBin = () => path.join(ctx.ROOT, 'venvs', 'core', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
  const pythonCandidates = () => process.platform === 'win32' ? ['py', 'python'] : ['python3', 'python'];
  const findYtDlp = () => {
    const local = ytVenvBin(); if (fs.existsSync(local)) return local;
    for (const candidate of ['yt-dlp', 'yt-dlp.exe']) {
      const r = spawnSync(candidate, ['--version'], {windowsHide:true, encoding:'utf8', timeout:5000});
      if (r.status === 0) return candidate;
    }
    return null;
  };
  const runCapture = (bin, args, timeout=120000) => new Promise((resolve,reject)=>{
    const child=spawn(bin,args,{windowsHide:true,shell:false,detached:process.platform!=='win32'}); let out='',err='',done=false;
    const timer=setTimeout(()=>{if(!done){if(ctx.killTree)ctx.killTree(child);else child.kill();reject(new Error('The operation timed out.'));}},timeout);
    child.stdout.on('data',d=>{out+=d.toString();if(out.length>2e6)out=out.slice(-1e6);});
    child.stderr.on('data',d=>{err+=d.toString();if(err.length>2e6)err=err.slice(-1e6);});
    child.on('error',e=>{if(!done){done=true;clearTimeout(timer);reject(e);}});
    child.on('close',code=>{if(done)return;done=true;clearTimeout(timer);if(code===0)resolve({out,err});else reject(new Error((err||out||`Process exited ${code}`).split(/\r?\n/).filter(Boolean).slice(-4).join(' ').slice(0,700)));});
  });
  api['GET /api/sfx/url-import/status']=()=>({available:!!findYtDlp(),managed:fs.existsSync(ytVenvBin()),ffmpeg:!!media.findBin('ffmpeg')});
  api['POST /api/sfx/url-import/install']=async()=>{
    if(findYtDlp()) return {ok:true,alreadyInstalled:true};
    const venv=path.join(ctx.ROOT,'venvs','core'); fs.mkdirSync(path.dirname(venv),{recursive:true});
    let python=null;
    for(const candidate of pythonCandidates()){const r=spawnSync(candidate,['--version'],{windowsHide:true,encoding:'utf8',timeout:8000});if(r.status===0){python=candidate;break;}}
    if(!python)throw new HttpError(400,'Python was not found. Install Python 3.10+ and enable it on PATH, then try again.');
    const py=process.platform==='win32'?path.join(venv,'Scripts','python.exe'):path.join(venv,'bin','python');
    if(!fs.existsSync(py)) await runCapture(python,['-m','venv',venv],180000);
    await runCapture(py,['-m','pip','install','--upgrade','yt-dlp[default]'],600000);
    if(!fs.existsSync(ytVenvBin()))throw new HttpError(500,'yt-dlp installation finished but its executable was not found.');
    log('sfx','Installed optional yt-dlp into Pastecut/venvs/core','ok'); return {ok:true,available:true};
  };
  api['POST /api/sfx/url-import']=async req=>{
    const b=await readJson(req); const raw=String(b.url||'').trim(); let parsed;
    try{parsed=new URL(raw);}catch{throw new HttpError(400,'Enter a valid video or audio URL.');}
    if(!['http:','https:'].includes(parsed.protocol)||!parsed.hostname||parsed.username||parsed.password)throw new HttpError(400,'Only public HTTP or HTTPS URLs are supported.');
    const yt=findYtDlp(); if(!yt)throw new HttpError(400,'yt-dlp is not installed. Use Install yt-dlp first.');
    if(!media.findBin('ffmpeg'))throw new HttpError(400,'ffmpeg is unavailable. Install Pastecut dependencies first.');
    const dir=urlImportDir();fs.mkdirSync(dir,{recursive:true});const token=crypto.randomBytes(8).toString('hex');
    const output=path.join(dir,token+'.%(ext)s');
    const args=['--no-warnings','--no-playlist','--no-part','--no-progress','--extract-audio','--audio-format','wav','--audio-quality','0','-o',output,'--print','%(title)s','--print','after_move:filepath'];
    const ff=media.findBin('ffmpeg'); if(path.isAbsolute(ff))args.push('--ffmpeg-location',path.dirname(ff));
    args.push('--',raw);
    const cleanup=()=>{for(const f of fs.readdirSync(dir).filter(n=>n.startsWith(token)))try{fs.unlinkSync(path.join(dir,f));}catch{}};
    let result;try{result=await runCapture(yt,args,600000);}catch(e){cleanup();throw new HttpError(400,'Download failed: '+e.message);}
    const printed=result.out.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);let downloaded=printed.length?printed[printed.length-1]:'';
    if(!downloaded||!fs.existsSync(downloaded)){const fallback=path.join(dir,token+'.wav');downloaded=fs.existsSync(fallback)?fallback:'';}
    if(!downloaded)throw new HttpError(500,'yt-dlp reported success but the WAV file could not be located.');
    const stat=fs.statSync(downloaded);if(!stat.size||stat.size>250*1024*1024){cleanup();throw new HttpError(413,'Downloaded audio is empty or exceeds 250 MB.');}
    const title=String(b.name||printed.slice(0,-1).join(' ').trim()||'url sound').slice(0,100);
    try{
      const r=await addMine(downloaded,{name:title,category:b.category,license:String(b.license||'unknown (personal use)'),source:'url',source_url:raw,maxSeconds:null});
      cleanup();log('sfx','Imported audio from URL: '+title,'ok');return {ok:true,...r};
    }catch(e){cleanup();throw new HttpError(400,e.message);}
  };
};
