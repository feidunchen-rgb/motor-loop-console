'use strict';
(()=>{
const $=id=>document.getElementById(id), say=(id,t)=>$(id).textContent=t;
const names=['已停机','运行中','减速停机中','脉冲发送完成','已断开','故障'];
let k,exchange,id,epoch=0,rows=[],hold=null,draft=null,current=null,waiting=false,play=null,index=0;
function active(){return !play&&current&&[1,2].includes(current[4])}
function invalidate(){draft=null;$('review').hidden=true;$('preview').hidden=false}
function values(){return [+ $('dir').value,k===1?$('steps').valueAsNumber:0,$('freq').valueAsNumber,$('acc').valueAsNumber]}
function legal([d,n,f,a]){
 return [d,n,f,a].every(Number.isInteger)&&[0,1].includes(d)&&(k===1?n>=1&&n<=100000:n===0)&&f>=1&&f<=(k===1?800:100)&&a>=1&&a<=(k===1?5000:500)
}
function init(kind){
 epoch++;k=kind;exchange=window.makeOpenBoard(k);id=index=0;rows=[];play=current=hold=null;waiting=false;invalidate();
 const step=k===1;
 for(const name of ['step','bldc'])$(name).setAttribute('aria-pressed',String((name==='step')===step));
 say('device',step?'步进 · H743ZIT6 / A4988':'三相无刷 · G431 / DRV8316R');
 say('source','本地模拟 · 无硬件');
 say('lt',step?'设定上限 Hz':'电气指令上限 Hz');say('lp',step?'模拟已发 Hz':'电气指令 Hz');say('lm',step?'已发 / 目标脉冲':'指令方向');
 say('example',step?'回放 H743 + A4988 合成示例':'回放无刷开环合成示例');
 $('pulse').hidden=!step;$('stepsLabel').hidden=!step;
 $('steps').value=2400;$('freq').max=step?800:100;$('acc').max=step?5000:500;
 $('freq').value=step?400:20;$('acc').value=step?500:8;$('dir').value=0;
 say('freqLabel',step?'目标脉冲频率 · Hz':'目标电气频率 · Hz');
 say('accLabel','加速 / 减速斜率 · Hz/s');
 say('limits',step?'模拟整数范围 · 1–100000 脉冲，1–800 Hz，1–5000 Hz/s。换向前先停机。':'模拟整数范围 · 1–100 Hz，1–500 Hz/s。只演示电气指令，不输出 PWM。');
 say('board',step?'STEP、DIR、EN 引脚与极性，定时器与时钟、上位机 UART、细分、每圈整步数、减速比、SLEEP / RESET 接法及唤醒时序均未确认。':'驱动状态、时基、MT6701 有效位与方向待核。旧 SPIN 的 Spd / Mod 是原始字段。Angle OFFLINE 缺测。');
 say('feedback',step?'实际位置 / 转速　—　未接反馈，脉冲数不能证明到位或丢步。':'MT6701 角度 / 机械转速　—　未接反馈，不作稳定判断。');
 say('notice','请设置指令并预览，确认后才开始模拟。');render();
}
function render(){
 const locked=!!(play||active()||waiting);
 for(const node of $('controls').elements)node.disabled=locked;
 $('stop').disabled=!active()||current[4]!==1||!!play;
 $('drop').disabled=!active()||!!play;
 $('example').disabled=$('load').disabled=!!active()||waiting;$('exit').hidden=!play;
 $('freeze').disabled=!rows.length;$('save').disabled=!rows.length;
 say('freeze',hold?'继续图形':'暂停图形');
 const r=current;
 say('state',r?(play?'回放 · ':'模拟 · ')+names[r[4]]:'默认禁用');
 say('target',r?r[8]:'—');say('planned',r?k===1?r[12]:(r[10]/1000).toFixed(2):'—');
 say('count',r?k===1?r[11]+' / '+r[7]:r[6]?'反向':'正向':'—');
 say('reply',r?'回读 #'+r[2]+' · '+(r[6]?'反向':'正向')+' · '+r[5]+' ms · 斜坡 '+(r[10]/1000).toFixed(2)+' Hz':'尚无状态回读。');
 draw();
}
function draw(){
 const c=$('plot'),ctx=c.getContext('2d'),w=c.clientWidth,h=c.clientHeight,s=devicePixelRatio||1;
 c.width=w*s;c.height=h*s;ctx.scale(s,s);
 const data=(hold||rows).slice(-240),last=data.at(-1),end=Math.max(last?.[5]||0,6000),start=end-6000;
 const top=Math.max(10,...data.map(r=>Math.max(r[8],r[12])))*1.12;
 const X=t=>48+(w-66)*(t-start)/6000,Y=y=>h-34-(h-55)*y/top;
 ctx.font='12px Consolas,monospace';ctx.fillStyle='#9fbbcf';ctx.strokeStyle='#203141';
 ctx.beginPath();
 for(let i=0;i<=6;i++){
   const t=start+1000*i,x=X(t),y=Y(i*top/6);
   ctx.moveTo(x,21);ctx.lineTo(x,h-34);ctx.moveTo(48,y);ctx.lineTo(w-18,y);
   ctx.fillText((t/1000).toFixed(1),x-12,h-15);
   ctx.fillText((i*top/6).toFixed(0),7,y+4);
 }
 ctx.stroke();ctx.fillText('Hz',6,13);ctx.fillText('s',w-9,h-15);
 ctx.beginPath();ctx.rect(47,18,w-62,h-46);ctx.clip();
 for(const [i,color] of [[8,'#efbf66'],[10,'#53ddff'],[12,'#76e1a2']]){
   if(i===12&&k===2)continue;
   ctx.beginPath();ctx.strokeStyle=color;ctx.lineWidth=i===10?2.5:1.5;ctx.setLineDash(i===8?[6,5]:[]);
   for(const r of data)ctx.lineTo(X(r[5]),Y(i===10?r[i]/1000:r[i]));
   ctx.stroke();
 }
}
function valid(r){
 return Array.isArray(r)&&r.length===13&&r.every(v=>Number.isInteger(v)&&v>=0&&v<=0xffffffff)&&r[0]===89&&r[1]===k&&r[2]>0&&!r[3]&&r[4]<=4&&legal(r.slice(6,10))&&r[10]<=r[8]*1000&&r[11]<=r[7]&&r[12]<=(k===1?800:0)
}
let pending=0;
async function send(op,dt=0,args=[0,0,0,0]){
 if(waiting){if(op===4||op===2&&!pending)pending=op;return}
 const session=epoch,q=[89,k,++id,op,...args];waiting=true;
 try{
   const r=await exchange(q,dt);
   if(session!==epoch)return;
   if(!valid(r)||r[2]!==id||(op===1&&(r[4]!==1||args.some((v,i)=>v!==r[6+i]))))throw Error();
   if(op===1){rows=[];hold=null}
   current=r;rows.push(r);if(rows.length>2400)rows.shift();
   say('notice',r[4]===4?'模拟链路断开，输出已清。需重新确认才能运行。':r[4]===3?'已发完模拟脉冲，机械位置未知。':'模拟状态来自回读。暂停图形不影响模拟调度。');
 }catch{
   if(session!==epoch)return;
   current=null;pending=0;exchange=window.makeOpenBoard(k);id=0;
   say('notice','模拟回读异常，状态未确认。已重置本地替身。');
 }finally{
   if(session===epoch){waiting=false;render();if(pending){const next=pending;pending=0;send(next)}}
 }
}
$('controls').oninput=invalidate;
$('controls').onsubmit=e=>{
 e.preventDefault();if(active()||play||waiting||!legal(values()))return;
 draft=values();const [d,n,f,a]=draft;
 say('summary',(d?'反向':'正向')+(k===1?' · '+n+' 脉冲':' · 电气指令')+' · '+f+' Hz · '+a+' Hz/s');
 $('review').hidden=false;$('preview').hidden=true;
};
$('confirm').onclick=()=>{
 const v=values();if(!draft||active()||play||waiting||!legal(v)||draft.some((x,i)=>x!==v[i]))return invalidate();
 invalidate();send(1,0,v);
};
$('cancel').onclick=invalidate;
$('stop').onclick=()=>send(2);$('drop').onclick=()=>send(4);
$('freeze').onclick=()=>{hold=hold?null:rows.slice();render()};
$('save').onclick=()=>{
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify({schema:'open89/sim',kind:k,rows})],{type:'application/json'}));
 a.download='open89-'+(k===1?'step':'bldc')+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)
};
$('load').onclick=()=>$('file').click();
$('file').onchange=async()=>{
 const file=$('file').files[0];$('file').value='';if(!file)return;
 const token=epoch,seq=id;
 try{
   if(file.size>500000)throw Error();
   const p=JSON.parse(await file.text());
   if(token!==epoch||seq!==id||waiting||active())return;
   if(p.schema!=='open89/sim'||p.kind!==k||!Array.isArray(p.rows)||!p.rows.length||p.rows.length>2400||!p.rows.every((r,i)=>valid(r)&&(!i||r[2]>p.rows[i-1][2]&&r[5]>=p.rows[i-1][5]&&r[6]===p.rows[0][6]&&r[7]===p.rows[0][7]&&r[8]===p.rows[0][8]&&r[9]===p.rows[0][9])))throw Error();
   replay(p.rows,false);
 }catch{if(token===epoch)say('notice','记录格式或电机类型不符，未载入。')}
};
function replay(record,example){
 init(k);play=record;current=play[0];index=1;rows=[current];
 $('dir').value=String(current[6]);
 if(k===1)$('steps').value=current[7];
 $('freq').value=current[8];$('acc').value=current[9];
 say('source',example?'合成示例回放 · 无硬件':'模拟记录回放 · 未验证来源');
 say('notice',example?'只读示例 · 未采集机械位置或转速。':'只读回放，不执行记录中的指令。');
 render();
}
// Build the recording with a separate instance of the existing local fixture.
// Only its recorded replies enter playback. No serial transport is involved.
$('example').onclick=async()=>{
 if(active()||waiting)return;
 const token=++epoch,step=k===1,fixture=window.makeOpenBoard(k),record=[];
 const args=step?[0,1200,400,500]:[0,0,20,8];
 for(let seq=1;seq<=160;seq++){
   const op=seq===1?1:!step&&seq===71?2:3;
   const row=await fixture([89,k,seq,op,...(op===1?args:[0,0,0,0])],seq===1?0:50);
   if(token!==epoch)return;
   if(!valid(row)){say('notice','合成示例记录无效，未载入。');return;}
   record.push(row);
   if(row[4]===3||row[4]===0)break;
 }
 replay(record,true);
};
$('exit').onclick=()=>init(k);
function switchTo(next){if(next!==k&&!active()&&!waiting)init(next);else if(active())say('notice','请先模拟停机或断开，再切换电机。')}
$('step').onclick=()=>switchTo(1);$('bldc').onclick=()=>switchTo(2);
init(location.hash==='#bldc'?2:1);
addEventListener('resize',draw);
setInterval(()=>{
 if(play){if(!hold&&index<play.length){current=play[index++];rows.push(current);render();if(index===play.length)say('notice','记录回放完毕。')}return}
 if(active()&&!waiting)send(3,50)
},50);
})();
