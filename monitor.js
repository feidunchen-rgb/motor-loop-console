'use strict';
(() => {
  const el=id=>document.getElementById(id);
  const text=(id,value)=>{el(id).textContent=value;};
  const model=DriveModel;
  const kind=el('kind'), baud=el('baud'), protocol=el('protocol'), seek=el('seek'), loop=el('loop'), dialog=el('confirm');
  const sourceButtons=[...document.querySelectorAll('[data-source]')];
  const validBaud=new Set([...baud.options].map(option=>Number(option.value)));
  const settingsKey='p81-drive-profiles-v1';
  const tune=new PidSimulation.TuneSession();
  let mode='simulation', phase='idle', generation=0;
  let samples=[], raw='', events=[], valid=0, invalid=0, bytes=0, lastTime=-1;
  let decoder=new TextDecoder(), lines=new model.Lines(), plots=[], visible=[], frozen=null;
  let renderTimer=null, replayTimer=null, mocks=null, plan=null, shownCap=null, lastMessage='';
  const channels=ChannelStream;
  const crcOrder=el('crc-order');
  const mappings={};
  let profiles=[], channelReplay=null, channelViewKey='', responseLoop=null;
  let atk=new channels.AtkFrames(crcOrder.value), receiveStart=performance.now();
  const channelFormat=()=>mode==='live' && Object.hasOwn(channels.formats,protocol.value) ? protocol.value : channelReplay?.format;
  const mapping=format=>mode==='replay'?channelReplay.mapping:mappings[format];
  const channelName=(format,index)=>mapping(format).names[index]
    ? channels.formats[format].name(index)+' · '+mapping(format).names[index] : channels.formats[format].name(index);
  const valueAt=(row,key)=>typeof key==='number'?row.values[key]:row[key];

  for(const format of Object.keys(channels.formats)){
    try{mappings[format]=channels.settings(JSON.parse(localStorage.getItem('p82-channels-'+format)),format);}
    catch{mappings[format]=channels.settings(null,format);}
  }

  let simulation=null,simTimer=null,channelCount=0,staleTimer=null;
  const changes=new Map();
  let replayIndex=null,cursorIndex=null,channelSignature='',plotSignature='';
  const hidden=new Set(),lockedRanges=new Map();
  const windowSize=el('window'), range=el('range');
  const running=()=>mode==='replay'?replayTimer!==null:!frozen;

  const signalColors={
    target_rpm:0,actual_rpm:1,response_error:2,target_id_a:3,actual_id_a:4,target_iq_a:5,
    actual_iq_a:6,command_rate:3,feedback_rate:4,rate_error:5,before_feedback:7,target_deg:0,encoder_deg:1,error_deg:2
  };

  const brushedColors={
    target_deg:0,encoder_deg:1,response_error:2,target_rpm:3,actual_rpm:4,
    target_armature_a:5,actual_armature_a:6,before_feedback:7
  };

  function graphGroups(){
    const format=channelFormat();
    if(format==='spin') return [0,1].map(i=>({name:channels.formats.spin.name(i),unit:'单位待核',fields:[[i,channels.formats.spin.name(i)]]}));
    if(format) return [{name:channels.formats[format].label,unit:'原始值',
      fields:Array.from({length:channelCount},(_,index)=>[index,channelName(format,index)])}];
    if(mode==='live'&&protocol.value==='text') return [];
    const groups=model.kinds[kind.value].groups.filter(g=>g.fields[0][0]!=='mechanical_deg'||visible.some(r=>r.mechanical_deg!=null)).map(group=>({...group,fields:[...group.fields]}));
    if(responseLoop){
      if(kind.value==='position'){
        groups.pop();
        if(visible.some(row=>row.feedback_rate!=null || row.command_rate!=null)){
          groups.push({name:'模拟位置差分',unit:'RPM',fields:[
            ['command_rate','目标变化率'],['feedback_rate','反馈变化率'],['rate_error','速度差'] ]});
        }
      }
      const group=groups.find(group=>group.unit===ResponseModel.loops[responseLoop].unit);
      group.fields.push(['response_error',model.kinds[kind.value].loops[responseLoop]+'误差']);
      if(visible.some(row=>row.before_feedback!=null)) group.fields.push(['before_feedback','调前反馈']);
    }
    return groups;
  }

  function isSelected(key){
    return channelFormat()?mapping(channelFormat()).selected.includes(key):!hidden.has(key);
  }

  function selectChannels(keys,checked){
    const format=channelFormat();
    if(format){
      const settings=mapping(format);
      const next=new Set(settings.selected);
      for(const key of keys) checked?next.add(key):next.delete(key);
      settings.selected=[...next].sort((a,b)=>a-b);
      saveMapping(format);
    }else{
      for(const key of keys) checked?hidden.delete(key):hidden.add(key);
    }
    channelSignature='';
    draw();
  }

  function updateTraces(fields){
    const key=JSON.stringify(fields.map(field=>[field.key,field.label,field.index]));
    if(channelSignature===key) return;
    channelSignature=key;
    const strip=el('traces');
    strip.replaceChildren();
    for(const field of fields){
      const row=document.createElement('label');
      const check=document.createElement('input');
      check.type='checkbox';
      check.checked=isSelected(field.key);
      check.addEventListener('change',()=>selectChannels([field.key],check.checked));
      row.style.color=SerialChart.color(field.index);
      row.append(check,field.label);
      strip.append(row);
    }
    for(const [index,check] of [...el('channel-rows').querySelectorAll('input[type=checkbox]')].entries()){
      check.checked=isSelected(index);
    }
  }

  for(const id of ['all','none']) el(id).addEventListener('click',()=>{
    if(channelFormat()) mapping(channelFormat()).selected=[];
    selectChannels(graphGroups().flatMap(group=>group.fields.map(([key])=>key)),id==='all');
  });
  windowSize.addEventListener('change',()=>{cursorIndex=null;draw();});
  range.addEventListener('change',()=>{lockedRanges.clear();draw();});
  window.addEventListener('resize',()=>draw());

  function channelControls(){
    const format=channelFormat(), host=el('channel-rows');
    el('channel-controls').hidden=!format||format==='spin';
    if(!format){if(host.childElementCount) host.replaceChildren();channelViewKey='';return;}
    const meta=channels.formats[format];
    const settings=mapping(format);
    const count=channelCount;
    const key=mode+'|'+format+'|'+count;
    if(channelViewKey===key) return;
    channelViewKey=key;
    host.replaceChildren();
    text('channel-note',count?'可多选。保留原列号，别名不改变数据或单位。':'收到首个有效帧后，可预览和勾选列。');
    for(let index=0;index<count;index++){
      const row=document.createElement('div'), label=document.createElement('label');
      const checkbox=document.createElement('input'), out=document.createElement('output');
      const alias=document.createElement('input');
      row.className='channel-row';
      checkbox.type='checkbox';
      checkbox.checked=settings.selected.includes(index);
      checkbox.addEventListener('change',()=>selectChannels([index],checkbox.checked));
      label.append(checkbox,meta.name(index));
      out.dataset.column=index;
      alias.type='text';
      alias.placeholder='显示名（可选）';
      alias.maxLength=24;
      alias.value=settings.names[index]||'';
      alias.setAttribute('aria-label',meta.name(index)+' 显示名');
      alias.addEventListener('change',()=>{
        settings.names[index]=alias.value.trim();
        alias.value=settings.names[index];
        saveMapping(format);
        draw();
      });
      row.append(label,out,alias);
      host.append(row);
    }
  }

  function saveMapping(format){
    if(mode!=='live') return;
    try{localStorage.setItem('p82-channels-'+format,JSON.stringify(mappings[format]));}
    catch{text('channel-note','浏览器无法保存列设置，本次选择仍有效。');}
  }

  function storageError() {text('profile-note','此浏览器无法保存配置。本页仍可手动设置。');}
  function choices(){
    const select=el('profiles');
    const value=select.value;
    select.replaceChildren(new Option('请选择',''),...profiles.map(item=>new Option(item.name,item.name)));
    select.value=profiles.some(item=>item.name===value)?value:'';
    el('load-profile').disabled=!select.value;
  }

  function log(message){
    events.push(new Date().toLocaleTimeString('zh-CN',{hour12:false})+' · '+message);
    if (events.length>model.eventLimit) events.shift();
    paintLog();
  }

  function paintLog(){ encStatus(); diagnose();
    const entries=events.slice(-14).map(message=>{
      const item=document.createElement('li');
      item.textContent=message;
      return item;
    });
    el('events').replaceChildren(...entries);
    const rawElement=el('raw');
    const follow=rawElement.scrollHeight-rawElement.scrollTop-rawElement.clientHeight<25;
    rawElement.hidden=mode!=='live' && !raw;
    rawElement.textContent=raw;
    rawElement.setAttribute('aria-label',channelFormat()==='atk'?'原始串口十六进制':'原始串口文本');
    if (follow) rawElement.scrollTop=rawElement.scrollHeight;
    text('receive-status',mode==='live'
      ? '本次收到 '+bytes+' 字节 · 有效帧 '+valid+' · 忽略／无效 '+invalid
        +(protocol.value==='text'?' · 文本模式关闭波形解析。':bytes && !valid?' · 已收到字节，尚无有效帧。':' · 缺字段留空。')
      : '当前 '+samples.length+' 个样本，保留最近 '+model.eventLimit+' 条事件。');
    el('clip').hidden=mode!=='live'||!(protocol.value==='spin'||(protocol.value==='json'&&kind.value==='foc'));
    el('clip').disabled=!samples.length; el('keep-raw-label').hidden=el('clip').hidden;
    el('export').disabled=!(raw || samples.length || events.length);
  }

  function pauseReplay(){
    if(replayTimer!==null) clearInterval(replayTimer);
    replayTimer=null;
  }

  function controls(){
    const live=mode==='live';
    if(mode==='simulation' && mocks && !tune.connected){
      text('play','模拟已断开');
      el('play').disabled=true;
      return;
    }
    el('play').disabled=live ? !samples.length : samples.length<2;
    text('play',mode==='replay'?(running()?'暂停':'播放'):(running()?'暂停波形':'继续波形'));
    seek.disabled=visible.length<2;
  }

  function point(index){
    if(!visible.length) return;
    seek.value=index;
    const row=visible[index];
    for(const plot of plots){
      plot.cursor.setAttribute('x1',plot.x(row.t_ms));
      plot.cursor.setAttribute('x2',plot.x(row.t_ms));
    }
    for(const out of el('channel-rows').querySelectorAll('output')){
      out.textContent=row.values?.[Number(out.dataset.column)]??'NA';
    }
    const format=channelFormat();
    const parts=graphGroups().flatMap(group=>group.fields.filter(([key])=>isSelected(key)).map(([key,label])=>{
      const value=valueAt(row,key);
      return label+' '+(value==null?'缺测':format?value:value.toFixed(group.unit==='A'?3:1)+' '+group.unit);
    }));
    text('readout',(format==='spin'?'板端日志 · 非实测反馈 · Angle OFFLINE 缺测 · ':'')+row.t_ms.toFixed(3)+' ms'+(parts.length?' · '+parts.join(' · '):''));
  }

  function inspect(index){
    if(!visible.length) return;
    if(mode==='replay') pauseReplay();
    else if(!frozen) frozen=samples.slice();
    cursorIndex=index;
    point(index);
    controls();
  }

  function plotClick(event,plot){
    const offset=event.clientX-plot.svg.getBoundingClientRect().left;
    let nearest=0;
    for(let i=1;i<visible.length;i++){
      if(Math.abs(plot.x(visible[i].t_ms)-offset)<Math.abs(plot.x(visible[nearest].t_ms)-offset)) nearest=i;
    }
    inspect(nearest);
  }

  function draw(){
    const rows=frozen||samples;
    const last=replayIndex??rows.length-1;
    const end=rows[last]?.t_ms??0;
    const extent=Number(windowSize.value);
    const start=extent?end-extent:Math.min(rows[0]?.t_ms??0,end-1);
    let first=last;
    while(first>0 && rows[first-1].t_ms>=start) first--;
    visible=last<0?[]:rows.slice(first,last+1);
    if(mode==='simulation' && responseLoop) visible=visible.map(projectSample);
    const host=el('charts'),format=channelFormat();
    host.dataset.latest=end; encStatus();
    if(format) channelCount=format==='atk'?16:Math.max(channelCount,...visible.map(row=>row.values.length));
    channelControls();
    const groups=graphGroups();
    const fields=groups.flatMap(group=>group.fields.map(([key,label])=>({key,label,group})));
    fields.forEach((field,index)=>{
      field.index=kind.value==='brushed' && !format ? brushedColors[field.key] : signalColors[field.key]??index;
      field.dashed=field.key==='command_rate'||String(field.key).startsWith('target_')||field.key==='before_feedback';
    });
    updateTraces(fields);
    const selected=fields.filter(field=>isSelected(field.key));
    for(const field of selected) field.values=visible.map(row=>valueAt(row,field.key));
    const panes=groups.map(group=>({group,lines:selected.filter(field=>field.group===group &&
      field.values.some(value=>value!=null))})).filter(pane=>pane.lines.length);
    const signature=JSON.stringify(panes.map(pane=>pane.group.name));
    if(signature!==plotSignature){
      plotSignature=signature;
      host.replaceChildren();
      plots=panes.map(({group})=>{
        const plot=SerialChart.create(host,group);
        plot.svg.addEventListener('click',event=>plotClick(event,plot));
        return plot;
      });
    }
    panes.forEach(({group,lines},index)=>{
      const plot=plots[index];
      SerialChart.render(plot,visible,lines,start,end,lockedRanges.get(group.name),index);
      if(range.value==='hold') lockedRanges.set(group.name,[plot.lo,plot.hi]);
    });
    const waiting=mode==='live'&&protocol.value==='text'?'原始文本 · 在日志中查看接收内容':
      mode==='live'&&bytes?'已收数据，等待有效帧':mode==='replay'?'打开日志或载入合成示例':'等待有效样本';
    host.dataset.empty=!visible.length?waiting:!selected.length?'已隐藏全部通道':'所选通道在当前窗口内缺测';
    text('signals',visible.length?(format?'浏览器接收时间 · ':'')+
      (start/1000).toFixed(3)+' – '+(end/1000).toFixed(3)+' s · '+(format==='enc4'?visible.length+' 帧 · '+visible.filter((_,i)=>selected.some(f=>f.values[i]!=null)).length+' 帧有值 · '+panes.reduce((n,p)=>n+p.lines.length,0)+' 条曲线':visible.length+' 点'):waiting);
    seek.max=Math.max(0,visible.length-1);
    if(visible.length) point(Math.min(cursorIndex??visible.length-1,visible.length-1));
    else {seek.value=0;text('readout','');}
    controls();
  }

  function refreshLive(){
    if(renderTimer!==null) return;
    renderTimer=setTimeout(()=>{
      renderTimer=null;
      if(mode!=='live') return;
      if(!frozen) draw();
      else controls();
      paintLog();
    },50);
  }

  // Receive-side observations only. The clock measures freshness, never RPM.
  let feedbackAt=null, hint='', expiry=null;
  function detectLine(line){
    try{channels.parseSpin(line);hint='旧 SPIN · Spd / Mod 为原始量，Angle 离线，无测速反馈。选「关节 G431 开环日志」看原值。';return;}
    catch{}
    try{
      model.parseFrame(line,'foc');
      hint='识别到新版数据。请选择三相 FOC 和「通用 JSON 遥测 v1」，再手动选口。';
    }catch{hint='';}
  }
  function diagnose(){
    const p=protocol.value;
    const active=mode==='live' && phase==='reading';
    const node=el('joint-health');
    node.hidden=!active;
    if(!active){node.textContent='';return;}
    const expired=feedbackAt!==null && performance.now()-feedbackAt>=2000;
    const last=samples.at(-1);
    let note;
    if(!bytes) note='无字节 · 等待串口输出，请核对端口和波特率。';
    else if(timedOut) note='接收超时 · 2 秒无有效帧，图中为历史样本。';
    else if(hint) note=hint;
    else if(!valid) note='已收字节，未识别完整帧 · 核对协议、波特率和帧边界。';
    else if(p==='spin') note='旧 SPIN · Spd / Mod 为原始量，Angle 离线，无测速反馈。';
    else if(p==='enc4'||p==='atk') note=p.toUpperCase()+' 原始通道 · 未核实物理含义。';
    else if(kind.value==='position') note=last.encoder_deg==null?'位置反馈缺测':'有效反馈 · 编码器 '+last.encoder_deg+' °';
    else if(kind.value==='brushed'){
      const values=[['位置',last.encoder_deg,'°'],['转速',last.actual_rpm,'RPM'],['电流',last.actual_armature_a,'A']]
        .filter(([,v])=>Number.isFinite(v)).map(([name,v,unit])=>name+' '+v+' '+unit);
      note=values.length?'有效反馈 · '+values.join(' / '):'反馈缺测 · 目标不代表实测。';
    }else if(last.actual_rpm==null) note='新版帧 · 速度反馈缺测，目标或角度不能代替测速。';
    else note='新版有效反馈 · '+last.actual_rpm+' RPM（板端上报）';
    // Valid command-only frames may still be arriving after RPM has gone stale.
    if(expired)note='反馈过期 · '+(timedOut||hint?note:'超过 2 秒无速度反馈，图中为历史样本。');
    if(node.textContent!==note)node.textContent=note;
    if(feedbackAt!==null && !expired && expiry===null){
      expiry=setTimeout(()=>{expiry=null;diagnose();},Math.max(1,2001-(performance.now()-feedbackAt)));
    }
  }

  function resetStream(discardPartial=false){
    el('keep-raw').checked=false;clearTimeout(expiry);expiry=null;feedbackAt=null;hint='';timedOut=false;
    const old=lines;
    clearInterval(simTimer);
    clearTimeout(staleTimer);
    el('waiting').hidden=true;
    simulation=null;
    replayIndex=cursorIndex=null;
    channelCount=0;
    channelSignature='';
    hidden.clear();
    lockedRanges.clear();
    range.value='auto';
    if(renderTimer!==null) clearTimeout(renderTimer);
    renderTimer=null;
    pauseReplay();
    samples=[];raw='';events=[];frozen=null;valid=invalid=bytes=0;lastTime=-1;
    decoder=new TextDecoder();
    lines=new model.Lines();
    atk=new channels.AtkFrames(crcOrder.value);
    receiveStart=performance.now();
    channelReplay=null;channelViewKey='';responseLoop=null;
    lines.dropping=discardPartial && Boolean(old.tail || old.dropping);
    seek.value=0;
    draw();
    paintLog();
  }

  function receive(buffer){
    if(mode!=='live'||phase!=='reading') return;
    const countBefore=valid;
    const rejectFrame=()=>{
      invalid++;
      hint=protocol.value==='atk'?'未识别 ATK 帧 · 核对协议和 CRC 顺序。':'未识别当前行 · 核对协议、类别及数据格式。';
    };
    bytes+=buffer.byteLength;
    const time=performance.now()-receiveStart;
    const record=(values)=>{
      hint='';
      samples.push({t_ms:time,values});
      if(samples.length>800) samples.shift();
      valid++;
    };
    if(protocol.value==='atk'){
      const retained=buffer.subarray(Math.max(0,buffer.length-Math.floor(model.rawLimit/3)));
      raw=(raw+Array.from(retained,byte=>byte.toString(16).toUpperCase().padStart(2,'0')+' ').join('')).slice(-model.rawLimit+model.rawLimit%3);
      atk.push(buffer,record,rejectFrame);
      if(valid>countBefore) markFresh();
      refreshLive();
      return;
    }
    const chunk=decoder.decode(buffer,{stream:true});
    raw=(raw+chunk).slice(-model.rawLimit);
    if(protocol.value==='text')lines.push(chunk,detectLine,()=>{hint='';});
    if(protocol.value==='spin') lines.push(chunk,line=>{
      try{record(channels.parseSpin(line));hint='';}catch{rejectFrame();detectLine(line);if(!hint)hint='未识别当前行 · 检查 SPIN 日志格式。';}
    },rejectFrame);
    if(protocol.value==='enc4') lines.push(chunk,line=>{
      try{record(channels.parseEnc4(line));}
      catch{rejectFrame();}
    },rejectFrame);
    if(protocol.value==='json') lines.push(chunk,line=>{
      try{
        const sample=model.parseFrame(line,kind.value);
        if(sample.t_ms<=lastTime) throw new Error('时间未递增');
        lastTime=sample.t_ms;
        hint='';
        if(kind.value==='foc' && Number.isFinite(sample.actual_rpm)){
          feedbackAt=performance.now();
        }
        samples.push(sample);
        if(samples.length>800) samples.shift();
        valid++;
      }catch(error){
        rejectFrame();
        if(error.message==='时间未递增') hint='时间戳未递增 · 若板端已重启，请先保存再清空。';
        else {
          const reason=hint;
          detectLine(line);
          hint=hint||reason;
        }
      }
    },rejectFrame);
    if(valid>countBefore) markFresh();
    refreshLive();
  }

  let timedOut=false;
  function encStatus(){
    if(mode!=='live'||!['enc4','spin'].includes(protocol.value)||phase!=='reading') return;
    const last=samples.at(-1);
    const selected=mapping(protocol.value).selected;
    const message=!last ? (bytes?'已收字节，等待有效首帧':'等待首帧') :
      timedOut?'接收超时 · 超过 2 秒无有效帧':
      !selected.length?'未选择通道':
      selected.some(i=>Number.isFinite(last.values[i]))?'':'已收帧 · 最新帧所选通道缺测';
    text('waiting',message);
    el('waiting').hidden=!message;
  }
  function markFresh(){
    timedOut=false;
    clearTimeout(staleTimer);
    el('waiting').hidden=true;
    staleTimer=setTimeout(()=>{
      if(mode==='live' && phase==='reading'){ timedOut=true; diagnose(); if(['enc4','spin'].includes(protocol.value)) encStatus(); else { text('waiting','已超过 2 秒没有新样本，等待有效帧'); el('waiting').hidden=false; } }
    },2000);
  }

  const api=window.isSecureContext ? navigator.serial : undefined;
  const receiver=new ReceiveOnlySerial(api,receive,(next,message)=>{
    const was=phase;
    phase=next; encStatus(); diagnose();
    if (mode==='live' && next==='idle' && ['reading','closing','close-failed'].includes(was)) resetStream();
    text('port-note',message);
    renderConnection();
  });

  function renderConnection(){
    el('connect').disabled=!api || phase!=='idle';
    el('disconnect').disabled=phase==='idle'||phase==='closing';
    el('replace').disabled=phase!=='reading'&&phase!=='close-failed';
    if(!api) text('port-note','此浏览器或打开方式不支持 Web Serial。可直接使用本地回放和模拟。');
  }

  function renderTune(){
    const enabled=mode==='simulation';
    el('tune-card').hidden=el('tune-controls').hidden=!enabled;
    const {cap,current,draft,pending,connected,message}=tune;
    if(shownCap!==cap){
      shownCap=cap;
      const host=el('gains');
      host.replaceChildren();
      for(const key of cap?.keys || []){
        const row=document.createElement('div');
        row.className='gain';
        const title=document.createElement('b');
        title.textContent='K'+key[1];
        const out=document.createElement('output');
        out.dataset.gain=key;
        const entry=document.createElement('input');
        entry.inputMode='decimal';
        entry.setAttribute('aria-label','待应用 K'+key[1]);
        entry.addEventListener('input',()=>tune.setDraft(key,entry.value));
        const detail=document.createElement('small'), spec=cap.parameters[key];
        detail.textContent='模拟范围 '+spec.min+' – '+spec.max;
        row.append(title,out,entry,detail);
        host.append(row);
      }
    }
    for(const row of el('gains').children){
      const out=row.querySelector('output');
      const key=out.dataset.gain, entry=row.querySelector('input');
      out.textContent='当前 '+(current?current[key]:'未确认');
      if(entry.value!==(draft[key]||'')) entry.value=draft[key]||'';
      entry.disabled=!enabled||!connected||Boolean(pending);
      entry.setAttribute('aria-invalid',String(entry.value!=='' && tune.draftValue(key)===null));
    }
    const {reason}=tune.eligibility();
    el('apply').disabled=!enabled||Boolean(reason);
    el('read').disabled=!enabled||!connected||Boolean(pending);
    el('mock-reset').disabled=!enabled||Boolean(pending);
    text('tune-state',enabled?(cap?'模拟 '+cap.type+' · ':'')+message:'参数写入仅在离线模拟中提供。');
    text('tune-hint',enabled?reason||'可预览待应用值。':'');
    if(enabled && message!==lastMessage){
      lastMessage=message;
      if(mocks && !connected){
        frozen=samples.slice();
        draw();
        el('play').disabled=true;
        text('play','模拟已断开');
      }
      if(current && !pending && simulation){
        if(simulation.update(loop.value,current)){
          changes.set(loop.value,simulation.time);
          log(loop.selectedOptions[0].textContent+' · '+cap.keys.map(key=>key+'='+current[key]).join(' '));
        }
      }
      log('模拟 · '+(loop.selectedOptions[0]?.textContent||'')+' · '+message);
    }
  }

  function projectSample(row){
    const [target,actual]=ResponseModel.loops[responseLoop].fields;
    return {...row,response_error:row[target]===null?null:row[target]-row[actual],
      before_feedback:row.t_ms>=changes.get(responseLoop)?row['previous_'+responseLoop]??null:null};
  }

  const motionByKind=new Map();
  const motionLabels={run:'运行中',stop:'停机',brake:'刹车'};
  function showMotion(){
    const current=simulation.motion;
    el('quick').dataset.motion=current;
    for(const button of el('quick').querySelectorAll('button')){
      button.setAttribute('aria-pressed',String(current===button.dataset.motion));
    }
    text('motion',motionLabels[current]);
    text('motion-note',current==='run'?'简化模型 · 暂停波形只冻结画面。':
      (current==='brake'?'模拟刹车，速度更快衰减':'已撤指令，自由衰减')+'。点运行恢复。');
  }
  el('quick').addEventListener('click',event=>{
    const next=event.target.closest('button[data-motion]')?.dataset.motion;
    if(mode!=='simulation'||!simulation||!next||next===simulation.motion) return;
    simulation.setMotion(next);
    motionByKind.set(kind.value,next);
    showMotion();
    log('模拟 '+simulation.time+' ms · '+motionLabels[next]+'（仅合成模型）');
  });

  function appendModelSample(){
    const row=simulation.next();
    if(kind.value==='position'){
      const prev=samples.at(-1);
      const dt=row.t_ms-prev?.t_ms;
      // Simulated continuous angles only. Never differentiate wrapped device telemetry.
      const rate=key=>dt>0 && Number.isFinite(row[key]) && Number.isFinite(prev[key])
        ? (row[key]-prev[key])*1000/(6*dt) : null;
      row.command_rate=rate('target_deg');
      row.feedback_rate=rate('encoder_deg');
      row.rate_error=row.command_rate==null||row.feedback_rate==null?null:row.command_rate-row.feedback_rate;
    }
    samples.push(row);
  }

  function startSimulation(){
    simulation=new ResponseModel.Simulation(Object.keys(mocks));
    simulation.setMotion(motionByKind.get(kind.value)||'run');
    showMotion();
    changes.clear();
    for(let i=0;i<=300;i++) appendModelSample();
    let due=performance.now()+20;
    simTimer=setInterval(()=>{
      if(!simulation || mode!=='simulation' || !tune.connected) return;
      const now=performance.now();
      due=Math.max(due,now-200);
      while(due<=now){
        appendModelSample();
        due+=20;
      }
      if(samples.length>800) samples.splice(0,samples.length-800);
      if(!frozen) draw();
      if(simulation.time%500<40) paintLog();
    },40);
  }

  function switchLoop(){
    plan=null;
    if(dialog.open) dialog.close();
    lastMessage='';
    if(mode==='simulation' && mocks && !tune.connected) frozen=null;
    tune.select(mode==='simulation'?mocks?.[loop.value]||null:null);
    if(mode==='simulation' && mocks){
      responseLoop=loop.value;
      hidden.delete('response_error');
      hidden.delete('before_feedback');
      draw();
      tune.read();
    }
  }

  function setExample(){
    generation++;
    resetStream();
    if(mode==='simulation'){
      mocks=model.simulator(kind.value);
      startSimulation();
      switchLoop();
      log('载入合成模型 · '+motionLabels[simulation.motion]+'。增益与实机无关。');
    } else {
      samples=model.example(kind.value);
      text('source-note','本地回放 · 合成示例。');
      showSourceLabel();
      log('载入合成本地回放。');
    }
    draw();
    paintLog();
  }

  function showSourceLabel(){
    el('step-guide').hidden=kind.value!=='position';
    text('wave-source',mode==='simulation'?'合成示例 · 非实机':mode==='live'?'实时串口 · 只读':'本地回放');
    el('wave-source').dataset.source=mode;
  }

  function configure(next, stop=true){
    if(mode!==next) windowSize.value=next==='replay'?'0':'6000';
    mode=next;
    generation++;
    if(stop && receiver.job) receiver.stop('旧连接已结束。请手动选择串口。');
    mocks=null;
    loop.replaceChildren(...Object.entries(model.kinds[kind.value].loops).map(([key,label])=>new Option(label,key)));
    resetStream();
    switchLoop();
    if(mode==='simulation') setExample();
    for(const button of sourceButtons) button.setAttribute('aria-pressed',String(button.dataset.source===mode));
    el('log-details').open=mode==='live'&&protocol.value==='text';
    document.body.classList.toggle('raw-mode',el('log-details').open);
    el('device-status').hidden=el('live-controls').hidden=el('port-note').hidden=mode!=='live';
    el('baud-label').hidden=el('protocol-label').hidden=mode!=='live';
    el('crc-label').hidden=mode!=='live'||protocol.value!=='atk';
    showSourceLabel();
    el('model-note').textContent=kind.value==='brushed'
      ?'三环独立模拟，未建模真实电机。确认增益后可比较调前反馈。'
      :'归一化模拟系数 · 简化模型。确认后对比同一目标下的调前反馈。';
    el('file-controls').hidden=mode!=='replay';
    el('cpu-example').hidden=kind.value==='brushed';
    text('cpu-example',kind.value==='foc'?'G431 编码器 · C 回放':'H743 位置环 · C 回放');
    text('source-note',mode==='live'?protocol.value==='text'?'原始文本 · 仅本地查看。切换解析将断开，请先保存。':
        protocol.value==='spin'?'板端日志 · Spd / Mod 含义及单位待核，非实测反馈。仅识别 Angle OFFLINE 行。':
        protocol.value==='enc4'?'实时串口 · ENC4 只读。有效行到达后可按列查看。':
        protocol.value==='atk'?'实时串口 · ATK PID 0x30 只读。CRC 按所选字节顺序校验。':
        '只读 JSON · 原文默认不随日志保存。':
      mode==='replay'?'本地回放 · 日志内的来源声明未经验证。':kind.value==='position'?'模拟位置 PID · 速度由位置差分得到，无独立速度环。':'D7/v1 · 内存模拟器 · 仅模拟 RAM，不连接设备。');
    renderConnection();
  }

  for(const button of sourceButtons) button.addEventListener('click',()=>{
    if(mode!==button.dataset.source) configure(button.dataset.source);
  });
  for(const field of [kind,baud,protocol,crcOrder]) field.addEventListener('change',()=>configure(mode));
  el('connect').addEventListener('click',()=>{
    if(mode!=='live'||!api||receiver.job||!validBaud.has(Number(baud.value))) return;
    resetStream();
    void receiver.choose(Number(baud.value));
  });
  el('disconnect').addEventListener('click',()=>receiver.stop());
  el('replace').addEventListener('click',()=>receiver.stop('已释放旧口。点击「选择串口」选择新口。'));
  el('example').addEventListener('click',()=>{if(mode==='replay') setExample();});
  el('mock-reset').addEventListener('click',()=>{if(mode==='simulation') setExample();});
  el('clear').addEventListener('click',()=>{
    generation++;
    resetStream(mode==='live'&&phase==='reading');
    if(mode==='simulation') setExample();
  });
  el('play').addEventListener('click',()=>{
    if(!samples.length) return;
    if(mode!=='replay'){
      frozen=frozen?null:samples.slice();
      cursorIndex=null;
      draw();
      return;
    }
    if(running()){pauseReplay();controls();return;}
    if(cursorIndex!==null) replayIndex=samples.indexOf(visible[cursorIndex]);
    cursorIndex=null;
    if(replayIndex===null || replayIndex>=samples.length-1) replayIndex=0;
    const start=performance.now()-samples[replayIndex].t_ms;
    replayTimer=setInterval(()=>{
      const target=performance.now()-start;
      while(replayIndex<samples.length-1 && samples[replayIndex+1].t_ms<=target) replayIndex++;
      if(replayIndex===samples.length-1) pauseReplay();
      draw();
    },40);
    draw();
  });
  seek.addEventListener('input',()=>inspect(Number(seek.value)));

  el('cpu-example').addEventListener('click',()=>{
    if(mode!=='replay'||!Object.hasOwn(armExamples,kind.value))return;
    const rows=armExamples[kind.value].map(r=>model.parseFrame(JSON.stringify(r),kind.value));
    generation++;resetStream();
    samples=rows;
    text('source-note','合成夹具 · Arm CPU 模拟 · '+(kind.value==='foc'?'指令与编码器差分分列，缺测不判稳定':'独立模拟编码器反馈，非实机'));
    log('C 模块合成夹具回放 · '+kind.value);
    draw();paintLog();
  });
  el('open-file').addEventListener('click',()=>{if(mode==='replay') el('file').click();});
  el('file').addEventListener('change',async()=>{
    const file=el('file').files[0];
    el('file').value='';
    if(!file||mode!=='replay') return;
    const token=++generation;
    try{
      if(file.size>4*1024*1024) throw new Error('超过 4 MiB');
      const input=JSON.parse(await file.text());
      const isChannels=input?.schema===channels.schema;
      const data=isChannels?channels.readLog(input,model):model.readLog(input,kind.value);
      if(token!==generation) return;
      resetStream();
      samples=data.samples;raw=data.rawText;events=data.events;
      if(isChannels) channelReplay=data;
      else responseLoop=data.responseLoop;
      text('source-note',(isChannels?'本地通道回放 · '+channels.formats[data.format].label:data.origin)+' · '+file.name);
      draw();
      paintLog();
    }catch(error){
      if(token===generation) text('source-note','载入失败，保留当前回放。'+error.message);
    }
  });
  el('clip').addEventListener('click',()=>saveLog(true));
  el('export').addEventListener('click',()=>saveLog(false));
  function saveLog(clip){
    if(clip && (mode!=='live'||!samples.length))return;
    if(!(raw || samples.length || events.length)) return;
    const format=channelFormat();
    const exportRows=mode==='simulation'?samples.map(row=>{
      const record=projectSample(row);
      for(const key of Object.keys(mocks)) delete record['previous_'+key];
      return record;
    }):samples;
    const contents=format?{schema:channels.schema,protocol:format,timeBase:'browser-receive-ms',
      crcOrder:format==='atk'?(channelReplay?.crcOrder||crcOrder.value):null,
      mapping:mapping(format),rawText:raw,samples,events}
      :{schema:model.logSchema,kind:kind.value,source:mode,responseLoop,rawText:raw,samples:exportRows,events};
    if(mode==='live'&&!el('clip').hidden&&!el('keep-raw').checked)contents.rawText=''; if(clip){
      contents.samples=samples.filter(r=>r.t_ms>=samples.at(-1).t_ms-10000);
      contents.events=[];
      contents.rawText='';
      if(format)contents.mapping={names:[],selected:[0,1]};
    }
    const href=URL.createObjectURL(new Blob([JSON.stringify(contents,null,2)],{type:'application/json;charset=utf-8'}));
    const a=document.createElement('a');
    a.href=href;a.download=(clip?'drive-clip-':'drive-monitor-')+(format||kind.value)+'.json';a.click();
    setTimeout(()=>URL.revokeObjectURL(href),1000);
  }

  loop.addEventListener('change',switchLoop);
  el('read').addEventListener('click',()=>{if(mode==='simulation') tune.read();});
  el('apply').addEventListener('click',()=>{
    if(mode!=='simulation') return;
    const review=tune.prepare();
    if(!review) return;
    plan={review,loop:loop.value,scenario:el('scenario').value};
    const messages=tune.cap.keys.filter(key=>review.current[key]!==review.values[key]).map(key=>{
      const item=document.createElement('li');
      item.textContent='K'+key[1]+' '+review.current[key]+' → '+review.values[key]+'（模拟）';
      return item;
    });
    el('confirm-values').replaceChildren(...messages);
    text('write-context',kind.selectedOptions[0].text+' · '+loop.selectedOptions[0].text+' · '+tune.cap.type+'。仅模拟范围，不连接硬件。');
    dialog.showModal();
  });
  dialog.addEventListener('close',()=>{if(!dialog.open) plan=null;});
  el('submit').addEventListener('click',()=>{
    const current=plan;
    plan=null;
    if(!dialog.open) return;
    dialog.close();
    if(mode==='simulation' && current?.loop===loop.value) tune.confirm(current.review,current.scenario);
  });

  function validProfile(item){
    return item && typeof item.name==='string' && item.name.length>0 && item.name.length<=32 &&
      model.hasKind(item.kind) && validBaud.has(item.baud) && ['text','json','enc4','atk','spin'].includes(item.protocol) &&
      (item.crcOrder===undefined || ['high','low'].includes(item.crcOrder));
  }
  el('profiles').addEventListener('change',()=>{el('load-profile').disabled=!el('profiles').value;});
  el('save-profile').addEventListener('click',()=>{
    const item={name:el('profile-name').value.trim(),kind:kind.value,baud:Number(baud.value),protocol:protocol.value,crcOrder:crcOrder.value};
    if(!validProfile(item)){text('profile-note','请填写有效配置名。');return;}
    const next=[...profiles.filter(profile=>profile.name!==item.name),item];
    if(next.length>12){text('profile-note','最多 12 份配置，可使用相同名称更新。');return;}
    try{
      localStorage.setItem(settingsKey,JSON.stringify(next));
      profiles=next;
      choices();
      el('profiles').value=item.name;
      el('load-profile').disabled=false;
      text('profile-note','配置已保存在当前浏览器，端口仍需手动选择。');
    }catch{storageError();}
  });
  el('load-profile').addEventListener('click',()=>{
    const item=profiles.find(profile=>profile.name===el('profiles').value);
    if(!item) return;
    kind.value=item.kind;
    baud.value=String(item.baud);
    protocol.value=item.protocol;
    crcOrder.value=item.crcOrder||'high';
    configure(mode);
    text('profile-note','配置已应用，上一份数据和连接已作废。');
  });
  try{
    const stored=JSON.parse(localStorage.getItem(settingsKey)||'[]');
    if(Array.isArray(stored)) profiles=stored.slice(0,12).filter(validProfile);
  }catch{storageError();}
  choices();
  tune.update=renderTune;
  configure('simulation',false);
})();
