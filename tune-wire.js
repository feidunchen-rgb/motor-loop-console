// D7/v1. Only an in-memory endpoint is provided. No device or port APIs.
const TuneWire=(()=>{
  const modes={foc:1,position:2,brushed:3};
  const loops={speed:1,id:2,iq:3,position:4,armature:5};
  const fields=['kp','ki','kd'];
  function crc(bytes){
    let value=65535;
    for(const b of bytes.slice(0,30)){
      value^=b;
      for(let i=0;i<8;i++) value=value&1?(value>>>1)^0xa001:value>>>1;
    }
    return value;
  }
  function encode({op,mode,loop,status=0,session,id,token=0,values={}}){
    const b=new Uint8Array(32),d=new DataView(b.buffer);
    b.set([215,1,op,mode,loop,status]);
    [session,id,token,...fields.map(k=>{
      const x=values[k]??0,u=Math.round(x*1e6);
      if(!Number.isFinite(x)||u/1e6!==x) throw Error('精度超限');
      return u;
    })].forEach((x,i)=>{
      if(!Number.isInteger(x)||x<0||x>4294967295)throw Error('帧字段越界');
      d.setUint32(6+4*i,x,true);
    });
    d.setUint16(30,crc(b),true);
    return Array.from(b);
  }
  function decode(bytes){
    if(!Array.isArray(bytes)||bytes.length!==32||bytes.some(x=>!Number.isInteger(x)||x<0||x>255)) return null;
    const d=new DataView(Uint8Array.from(bytes).buffer);
    if(bytes[0]!==215||bytes[1]!==1||d.getUint16(30,true)!==crc(bytes))return null;
    const [session,id,token,kp,ki,kd]=[6,10,14,18,22,26].map(i=>d.getUint32(i,true));
    return {op:bytes[2],mode:bytes[3],loop:bytes[4],status:bytes[5],session,id,token,values:{kp:kp/1e6,ki:ki/1e6,kd:kd/1e6}};
  }
  function inMemory(mode,loop){
    let current={kp:0,ki:.5,kd:0},last=0,lease=0,issued=0,ack=0,session=0;
    return (bytes,scenario)=>{
      const r=decode(bytes),now=performance.now();
      if(!r||r.mode!==mode||r.loop!==loop||!r.session||!r.id||r.status)return;
      if(r.session!==session){
        if(r.op!==1||r.session<=session)return;
        session=r.session;last=lease=ack=0;
      }
      let ok=true;
      if(r.op===3){
        if(r.id!==ack||r.token!==ack||now-issued>=1100)return;
        ack=0;
      }else{
        if(r.id<=last)return;
        last=r.id;ack=0;
        if(r.op===2){
          const {kp,ki,kd}=r.values;
          ok=scenario!=='reject'&&lease!==0&&r.token===lease&&now-issued<30000&&
             kp<=2&&ki<=4&&kd<=(loop===4||(mode===3&&loop===1)?1:0);
          if(ok){
            if(scenario!=='mismatch')current=r.values;
            ack=r.id;
          }
        }else if(r.op!==1||r.token)return;
      }
      issued=now;lease=r.op===2?0:r.id;
      return encode({...r,op:r.op|128,status:ok?0:1,token:ok?r.id:0,values:r.op===2?{}:current});
    };
  }
  function endpoint(kind,key,cap){
    const mode=modes[kind],loop=loops[key],exchange=TuneWire.create(mode,loop);
    let token=0,receipt=null;
    function submit(r,op,scenario,receive){
      const {session,id,operation}=r;
      const packet={session,id,operation};
      if(scenario==='disconnect'){setTimeout(()=>receive({...packet,kind:'disconnect'}),150);return;}
      if(scenario==='timeout'||(op===3&&scenario==='ack-only'))return;
      const request=encode({op,mode,loop,session,id,token:op===1?0:op===2?token:id,values:op===2?r.values:{}});
      const delay=scenario==='late'?1400:op===3?270:150;
      Promise.resolve(exchange(request,scenario)).then(bytes=>{
        let reply=decode(bytes);
        if(!reply)return;
        if(scenario==='wrong-id')reply=decode(encode({...reply,id:id+1}));
        if(reply.mode!==mode||reply.loop!==loop||reply.session!==session||reply.id!==id||
           reply.op!==(op|128)||reply.status>1||(!reply.status&&reply.token!==id))return;
        const values={...reply.values};
        if(cap.type==='PI'){if(values.kd!==0)return;delete values.kd;}
        setTimeout(()=>{
          if(op===2){
            receive({...packet,kind:'ack',ok:reply.status===0});
          }else if(!reply.status){
            if(receipt===r)token=reply.token;
            receive({...packet,kind:op===1?'state':'readback',capabilities:cap,values});
          }
        },delay);
      }).catch(()=>{}); // malformed or lost response: session timeout, never retry
    }
    let behavior;
    return {
      send(r,receive,scenario='success'){
        receipt=r;behavior=scenario;
        submit(r,r.operation==='read'?1:2,scenario,receive);
      },
      readApplied(r,receive){if(r===receipt)submit(r,3,behavior,receive);}
    };
  }
  return {create:inMemory,endpoint,encode,decode};
})();
