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
  let traces=new Map();
  const channelFormat=()=>mode==='live' && Object.hasOwn(channels.formats,protocol.value) ? protocol.value : channelReplay?.format;
  const mapping=format=>mode==='replay'?channelReplay.mapping:mappings[format];
  const channelName=(format,index)=>mapping(format).names[index]
    ? channels.formats[format].name(index)+' · '+mapping(format).names[index] : channels.formats[format].name(index);
  const valueAt=(row,key)=>typeof key==='number'?row.values[key]:row[key];
  const color=index=>'line-'+index;

  for(const format of Object.keys(channels.formats)){
    try{mappings[format]=channels.settings(JSON.parse(localStorage.getItem('p82-channels-'+format)),format);}
    catch{mappings[format]=channels.settings(null,format);}
  }

  function graphGroups(){
    const format=channelFormat();
    if(format) return [{name:channels.formats[format].label,unit:'原始值',
      fields:mapping(format).selected.map(index=>[index,channelName(format,index)])}];
    if(responseLoop) return [ResponseModel.group(responseLoop)];
    return model.kinds[kind.value].groups;
  }

  function channelControls(){
    const format=channelFormat(), host=el('channel-rows');
    el('channel-controls').hidden=!format;
    if(!format){channelViewKey='';host.replaceChildren();return;}
    const meta=channels.formats[format];
    const settings=mapping(format);
    const count=format==='atk'?meta.limit:Math.max(0,...samples.map(row=>row.values.length));
    const key=mode+'|'+format+'|'+count;
    if(channelViewKey===key) return;
    channelViewKey=key;
    host.replaceChildren();
    text('channel-note',count?'最多同时画四列。保留原列号，别名不改变数据或单位。':'收到首个有效帧后，可预览和勾选列。');
    for(let index=0;index<count;index++){
      const row=document.createElement('div'), label=document.createElement('label');
      const checkbox=document.createElement('input'), out=document.createElement('output');
      const alias=document.createElement('input');
      row.className='channel-row';
      checkbox.type='checkbox';
      checkbox.checked=settings.selected.includes(index);
      checkbox.addEventListener('change',()=>{
        if(checkbox.checked && settings.selected.length===4){
          checkbox.checked=false;
          text('channel-note','已选四列，取消一列后再试。');
          return;
        }
        settings.selected=checkbox.checked?[...settings.selected,index]:settings.selected.filter(value=>value!==index);
        text('channel-note','最多同时画四列。');
        saveMapping(format);
        draw();
      });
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

  function paintLog(){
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
    el('export').disabled=!(raw || samples.length || events.length);
  }

  function pauseReplay(){
    if(replayTimer!==null) clearInterval(replayTimer);
    replayTimer=null;
  }

  function controls(){
    const live=mode==='live';
    el('play').disabled=live ? !samples.length : visible.length<2;
    text('play',live?(frozen?'继续波形':'暂停波形'):(replayTimer===null?'播放':'暂停'));
    seek.disabled=visible.length<2 || (live && !frozen);
  }

  function point(index){
    if(!visible.length) return;
    seek.value=index;
    const row=visible[index];
    for(const {chart,cursor} of plots){
      cursor.setAttribute('x1',chart.x(row.t_ms));
      cursor.setAttribute('x2',chart.x(row.t_ms));
    }
    const format=channelFormat();
    for(const out of el('channel-rows').querySelectorAll('output')){
      out.textContent=row.values?.[Number(out.dataset.column)]??'NA';
    }
    const parts=graphGroups().flatMap(group=>group.fields.map(([key,label])=>{
      const value=valueAt(row,key);
      return label+' '+(value==null?'缺测':format?value:value.toFixed(group.unit==='A'?3:1)+' '+group.unit);
    }));
    text('readout',row.t_ms.toFixed(3)+' ms'+(parts.length?' · '+parts.join(' · '):''));
  }

  function draw(){
    visible=frozen || samples;
    const host=el('charts'), fragment=document.createDocumentFragment();
    plots=[];
    const format=channelFormat();
    channelControls();
    for(const group of graphGroups()){
      const present=group.fields.filter(([key])=>visible.some(row=>valueAt(row,key)!=null));
      if(!present.length) continue;
      const figure=document.createElement('figure'), caption=document.createElement('figcaption');
      caption.textContent=group.name+'（'+group.unit+'）';
      const legend=document.createElement('div');
      legend.className='legend';
      const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
      svg.setAttribute('viewBox','0 0 760 310');
      svg.setAttribute('role','img');
      svg.setAttribute('aria-label',caption.textContent);
      figure.append(caption,legend,svg);
      fragment.append(figure);
      const values=present.flatMap(([key])=>visible.map(row=>valueAt(row,key)).filter(value=>value!=null));
      const ymin=Math.min(0,...values), ymax=Math.max(0,...values);
      const chart=SerialChart.create(svg,{xmin:visible[0].t_ms,xmax:visible.at(-1).t_ms,
        ymin,ymax:ymax===ymin?ymin+1:ymax,xLabel:format?'浏览器接收时间 (ms)':'时间 (ms)',yLabel:''});
      for(const [i,[key,label]] of group.fields.entries()){
        if(!present.some(([known])=>known===key)) continue;
        SerialChart.series(chart,visible.map(row=>({time:row.t_ms,value:valueAt(row,key)??null,segment:0})),color(i));
        const name=document.createElement('span');
        name.className=color(i);
        name.textContent=label+(i%2===0?'（虚线）':'');
        legend.append(name);
      }
      const cursor=chart.plot('line',{y1:chart.top,y2:chart.bottom,class:'replay-cursor'});
      plots.push({chart,cursor});
    }
    host.replaceChildren(fragment);
    text('signals',visible.length
      ? format ? '浏览器接收时间。同批可能同刻。数值未换算，NA 留空。'
        : responseLoop ? '简化闭环阶跃模型。调前线保留上一次已确认反馈。'
        : '时间以设备或日志毫秒显示，缺测保留断点。'
      : mode==='live' && protocol.value==='text'?'文本接收，未启用波形解释。':'等待有效样本。');
    seek.max=Math.max(0,visible.length-1);
    if(visible.length) point(mode==='live'&&!frozen?visible.length-1:Math.min(Number(seek.value),visible.length-1));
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
    },125);
  }

  function resetStream(discardPartial=false){
    const old=lines;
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
    bytes+=buffer.byteLength;
    const time=performance.now()-receiveStart;
    const record=(values)=>{
      samples.push({t_ms:time,values});
      if(samples.length>800) samples.shift();
      valid++;
    };
    if(protocol.value==='atk'){
      const retained=buffer.subarray(Math.max(0,buffer.length-Math.floor(model.rawLimit/3)));
      raw=(raw+Array.from(retained,byte=>byte.toString(16).toUpperCase().padStart(2,'0')+' ').join('')).slice(-model.rawLimit+model.rawLimit%3);
      atk.push(buffer,record,()=>invalid++);
      refreshLive();
      return;
    }
    const chunk=decoder.decode(buffer,{stream:true});
    raw=(raw+chunk).slice(-model.rawLimit);
    if(protocol.value==='enc4') lines.push(chunk,line=>{
      try{record(channels.parseEnc4(line));}
      catch{invalid++;}
    },()=>invalid++);
    if(protocol.value==='json') lines.push(chunk,line=>{
      try{
        const sample=model.parseFrame(line,kind.value);
        if(sample.t_ms<=lastTime) throw new Error('时间未递增');
        lastTime=sample.t_ms;
        samples.push(sample);
        if(samples.length>800) samples.shift();
        valid++;
      }catch{invalid++;}
    },()=>invalid++);
    refreshLive();
  }

  const api=window.isSecureContext ? navigator.serial : undefined;
  const receiver=new ReceiveOnlySerial(api,receive,(next,message)=>{
    const was=phase;
    phase=next;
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
        detail.textContent=spec.min+'–'+spec.max+'（归一化模拟系数）';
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
      if(current && (message.startsWith('模拟应用成功') || message.startsWith('已读取模拟'))){
        const previous=traces.get(loop.value);
        if(previous && cap.keys.some(key=>current[key]!==previous.gains[key])){
          traces.set(loop.value,{after:ResponseModel.trace(loop.value,current,previous.after),gains:current});
          showTrace();
        }
      }
      log('模拟 · '+(loop.selectedOptions[0]?.textContent||'')+' · '+message);
    }
  }

  function showTrace(){
    responseLoop=loop.value;
    if(!traces.has(responseLoop)){
      const gains=ResponseModel.initial;
      traces.set(responseLoop,{after:ResponseModel.trace(responseLoop,gains),gains});
    }
    samples=traces.get(responseLoop).after;
    pauseReplay();
    draw();
    paintLog();
  }

  function switchLoop(){
    plan=null;
    if(dialog.open) dialog.close();
    lastMessage='';
    tune.select(mode==='simulation'?mocks?.[loop.value]||null:null);
    if(mode==='simulation' && mocks){
      showTrace();
      tune.read();
    }
  }

  function setExample(){
    generation++;
    resetStream();
    if(mode==='simulation'){
      traces=new Map();
      mocks=model.simulator(kind.value);
      switchLoop();
      log('载入合成阶跃响应。增益与实机无关。');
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
    text('wave-source',mode==='simulation'?'合成示例 · 非实机':mode==='live'?'实时串口 · 只读':'本地回放');
    el('wave-source').dataset.source=mode;
  }

  function configure(next, stop=true){
    mode=next;
    generation++;
    if(stop && receiver.job) receiver.stop('旧连接已结束。请手动选择串口。');
    mocks=null;
    loop.replaceChildren(...Object.entries(model.kinds[kind.value].loops).map(([key,label])=>new Option(label,key)));
    resetStream();
    switchLoop();
    if(mode==='simulation') setExample();
    for(const button of sourceButtons) button.setAttribute('aria-pressed',String(button.dataset.source===mode));
    el('live-controls').hidden=el('port-note').hidden=mode!=='live';
    el('baud-label').hidden=el('protocol-label').hidden=mode!=='live';
    el('crc-label').hidden=mode!=='live'||protocol.value!=='atk';
    showSourceLabel();
    el('file-controls').hidden=mode!=='replay';
    text('source-note',mode==='live'?protocol.value==='text'?'实时串口 · 原始文本。要看 ENC4 波形，请先切换解析方式。':
        protocol.value==='enc4'?'实时串口 · ENC4 只读。有效行到达后可按列查看。':
        protocol.value==='atk'?'实时串口 · ATK PID 0x30 只读。CRC 按所选字节顺序校验。':
        '实时串口 · 通用 JSON 遥测只读。':
      mode==='replay'?'本地回放 · 日志内的来源声明未经验证。':'离线模拟 · 按已确认的模拟增益计算阶跃响应。');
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
    if(mode==='live'){
      if(!samples.length) return;
      frozen=frozen?null:samples.slice();
      draw();
      if(frozen) point(frozen.length-1);
      return;
    }
    if(replayTimer!==null){pauseReplay();controls();return;}
    if(visible.length<2) return;
    if(seek.value===seek.max) point(0);
    replayTimer=setInterval(()=>{
      point(Math.min(Number(seek.value)+1,Number(seek.max)));
      if(seek.value===seek.max){pauseReplay();controls();}
    },100);
    controls();
  });
  seek.addEventListener('input',()=>{pauseReplay();point(Number(seek.value));controls();});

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
  el('export').addEventListener('click',()=>{
    if(!(raw || samples.length || events.length)) return;
    const format=channelFormat();
    const contents=format?{schema:channels.schema,protocol:format,timeBase:'browser-receive-ms',
      crcOrder:format==='atk'?(channelReplay?.crcOrder||crcOrder.value):null,
      mapping:mapping(format),rawText:raw,samples,events}
      :{schema:model.logSchema,kind:kind.value,source:mode,responseLoop,rawText:raw,samples,events};
    const href=URL.createObjectURL(new Blob([JSON.stringify(contents,null,2)],{type:'application/json;charset=utf-8'}));
    const a=document.createElement('a');
    a.href=href;a.download='drive-monitor-'+(format||kind.value)+'.json';a.click();
    setTimeout(()=>URL.revokeObjectURL(href),1000);
  });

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
      model.hasKind(item.kind) && validBaud.has(item.baud) && ['text','json','enc4','atk'].includes(item.protocol) &&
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
