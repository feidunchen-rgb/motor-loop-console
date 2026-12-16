'use strict';
// Local fixture only. Same word frames as drive_packet, no port or pin binding.
window.makeOpenBoard=function(k){
 let id=0,state=0,dir=0,total=0,hz=0,acc=0,rate=0,count=0,time=0,age=0,phase=0,edges=0,windowMs=0,measured=0;
 function halt(s){state=s;rate=phase=edges=windowMs=measured=0}
 function tick(){
   if(state!==1&&state!==2)return;
   if(++age>=500)return halt(4);
   time++;
   let goal=state===1?hz*1000:0;
   if(k===1&&goal&&Math.ceil(rate/1000)**2>=2*acc*(total-count-1))goal=Math.min(hz,10)*1000;
   rate+=Math.max(-acc,Math.min(acc,goal-rate));
   if(!rate)return halt(0);
   if(k===2)return;
   phase+=rate;
   if(phase>=1000000){
     phase-=1000000;edges++;
     if(++count===total)return halt(3);
   }
   if(++windowMs===100){measured=edges*10;edges=windowMs=0}
 }
 return async function exchange(q,dt){
   for(let i=0;i<dt;i++)tick();
   if(q.length!==8||q.some(v=>!Number.isInteger(v)||v<0||v>0xffffffff)||q[0]!==89||q[1]!==k||q[2]<=id||q[3]<1||q[3]>4){halt(5);return null}
   const [,,seq,op,d,n,f,a]=q;
   id=seq;
   let err=0;
   if(op===1){
     if(d>1||(k===1?n<1||n>100000:n!==0)||f<1||f>(k===1?800:100)||a<1||a>(k===1?5000:500)){halt(5);err=1}
     else if(state===1||state===2)err=2;
     else{halt(1);dir=d;total=n;hz=f;acc=a;count=time=0}
   }else if(d||n||f||a){halt(5);err=1}
   else if(op===4)halt(4);
   else if(op===2&&state===1)state=2;
   age=0;
   return [89,k,id,err,state,time,dir,total,hz,acc,rate,count,measured];
 }
}
