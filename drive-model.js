'use strict';
const DriveModel = (() => {
  const schema = 'drive-telemetry/v1';
  const logSchema = 'workbench-drive-log/v2';
  const rawLimit = 32768;
  const sampleLimit = 4096;
  const eventLimit = 120;
  const kinds = {
    foc: {name:'三相 FOC',loops:{speed:'转速环',id:'Id 电流环',iq:'Iq 电流环'}, groups:[
      {name:'转速',unit:'RPM',fields:[['target_rpm','目标转速'],['actual_rpm','实际转速']]},
      {name:'编码器机械角',unit:'°',fields:[['mechanical_deg','机械角']]},
      {name:'d/q 电流',unit:'A',fields:[['target_id_a','目标 Id'],['actual_id_a','反馈 Id'],['target_iq_a','目标 Iq'],['actual_iq_a','反馈 Iq']]}
    ]},
    brushed:{name:'有刷直流／闭环',loops:{position:'位置环',speed:'速度环',armature:'电枢电流环'},groups:[
      {name:'位置',unit:'°',fields:[['target_deg','目标位置'],['encoder_deg','反馈位置']]},
      {name:'转速',unit:'RPM',fields:[['target_rpm','目标转速'],['actual_rpm','反馈转速']]},
      {name:'电枢电流',unit:'A',fields:[['target_armature_a','目标电流'],['actual_armature_a','反馈电流']]}
    ]},
    position:{name:'闭环步进／位置环',loops:{position:'位置环'},groups:[
      {name:'位置',unit:'°',fields:[['target_deg','目标位置'],['encoder_deg','编码器实际位置']]},
      {name:'跟随误差',unit:'°',fields:[['error_deg','跟随误差']]}
    ]}
  };
  const keys = kind=>kinds[kind].groups.flatMap(group=>group.fields.map(([key])=>key));
  const hasKind = name=>typeof name==='string' && Object.hasOwn(kinds,name);
  const object = value=>value && typeof value==='object' && !Array.isArray(value);
  const validValue = value=>Number.isFinite(value) && Math.abs(value)<=1e9;
  const validTime = time=>Number.isFinite(time) && time>=0 && time<=1e12;

  function parseFrame(line,kind) {
    const row = JSON.parse(line);
    if (!object(row) || row.schema!==schema || row.kind!==kind || !validTime(row.t_ms)) throw new Error('帧标记、类别或时间无效');
    const fields = keys(kind);
    if (Object.keys(row).some(key=>!fields.includes(key) && !['schema','kind','t_ms'].includes(key))) throw new Error('帧含未定义字段');
    if(kind==='foc' && row.mechanical_deg!=null && !(row.mechanical_deg>=0 && row.mechanical_deg<360)) throw new Error('机械角超界');
    const sample = {t_ms:row.t_ms};
    for (const key of fields) {
      const value = row[key] ?? null;
      if (value!==null && !validValue(value)) throw new Error('遥测值不是有效数字');
      sample[key] = value;
    }
    if (fields.every(key=>sample[key]===null)) throw new Error('没有有效遥测值');
    return sample;
  }

  // Accepts complete text chunks, preserves partial CR/LF lines, and drops one overlong line at a time.
  class Lines {
    constructor() {this.tail='';this.dropping=false;}
    push(text,onLine,onLong) {
      let index = 0;
      while (index<text.length) {
        const end = text.indexOf('\n',index);
        const partial = end<0;
        const part = text.slice(index,partial ? text.length : end);
        if (!this.dropping) {
          if (this.tail.length+part.length>2048) {
            this.tail = '';
            this.dropping = true;
            onLong();
          } else {
            this.tail += part;
          }
        }
        if (partial) return;
        if (!this.dropping && this.tail.trim()) onLine(this.tail.replace(/\r$/,''));
        this.tail='';
        this.dropping=false;
        index=end+1;
      }
    }
  }

  function example(kind) {
    if(kind==='brushed'){
      const positions=[0,3,14,28,39,44,45,46,45,45,45,45];
      const rates=[0,30,72,69,35,16,4,0,-2,0,0,0];
      const currents=[0,0.8,0.72,null,0.32,0.12,0,-0.1,-0.02,0,0,0];
      return positions.map((angle,i)=>({
        t_ms:i*100,target_deg:i?45:0,encoder_deg:angle,
        target_rpm:[0,75,75,75,30,15,0,0,0,0,0,0][i],actual_rpm:rates[i],
        target_armature_a:[0,0.8,0.7,0.6,0.3,0.1,0,-0.1,0,0,0,0][i],actual_armature_a:currents[i]
      }));
    }
    if(kind==='position'){
      const targets=[0,15,30,45,60,60,45,30,20,10,0,0];
      const positions=[0,9,24,38,54,61,51,null,23,14,4,1];
      const errors=[0,6,6,7,6,-1,-6,null,-3,-4,-4,-1];
      return targets.map((target,i)=>({t_ms:i*120,target_deg:target,encoder_deg:positions[i],error_deg:errors[i]}));
    }
    const rates=[0,700,700,700,700,700,450,450,450,450,0,0];
    const actual=[0,220,480,630,690,710,670,540,460,440,280,20];
    const q=[0,0.2,0.7,1.1,1,1.02,0.9,0.72,0.64,0.58,0.34,0.03];
    return rates.map((rate,i)=>({t_ms:i*120,target_rpm:rate,actual_rpm:actual[i],target_id_a:0,
      actual_id_a:i===5?null:[0,0.03,-0.03][i%3],target_iq_a:i===0||i===11?0:i<6?1:0.6,actual_iq_a:q[i]}));
  }

  function simulator(kind) {
    return Object.fromEntries(Object.keys(kinds[kind].loops).map(loop=>[loop,
      PidSimulation.simulatedDevice(kind==='foc'||loop==='armature'?'PI':'PID',loop==='speed'?'speed':loop==='position'?'position':'current',kind,loop)]));
  }

  function readLog(raw,kind) {
    let data = raw, origin='本地日志 · 来源未验证';
    if(raw?.schema==='p31-foc-trace/v1' && kind==='foc'){
      if(raw.source!=='synthetic-arm-emulation' || !Array.isArray(raw.samples) || raw.samples.length>sampleLimit || !raw.samples.length) {
        throw new Error('P31 合成日志格式有误');
      }
      data={samples:raw.samples.map(row=>{
        const validPair = value=>Array.isArray(value) && value.length===2 && value.every(validValue);
        if (!Number.isSafeInteger(row?.t_us) || !validPair(row.target_a) || !validPair(row.actual_a)) throw new Error('P31 样本有误');
        return {t_ms:row.t_us/1000,target_id_a:row.target_a[0],target_iq_a:row.target_a[1],
          actual_id_a:row.actual_a[0],actual_iq_a:row.actual_a[1]};
      }),events:[],kind};
      origin='P31 合成 FOC 日志';
    } else if(raw?.schema==='workbench-drive-log/v1' && kind==='foc'){
      if(!Array.isArray(raw.samples) || raw.samples.length>sampleLimit) throw new Error('P80 日志格式有误');
      data={kind,events:raw.events,samples:raw.samples.map(row=>({t_ms:row?.timeMs,target_rpm:row?.targetRpm,
        actual_rpm:row?.actualRpm,target_id_a:row?.targetId,actual_id_a:row?.actualId,target_iq_a:row?.targetIq,actual_iq_a:row?.actualIq}))};
    } else if(raw?.schema!==logSchema || raw.kind!==kind){
      throw new Error('日志版本或电机类别不匹配');
    }
    if(!Array.isArray(data.samples) || data.samples.length>sampleLimit || !Array.isArray(data.events) ||
      data.events.length>eventLimit || data.events.some(e=>typeof e!=='string' || e.length>320) ||
      (data.rawText!==undefined && (typeof data.rawText!=='string' || data.rawText.length>rawLimit))) throw new Error('日志大小或记录格式有误');
    const responseLoop=data.responseLoop??null;
    const fields=keys(kind);
    if(responseLoop!==null){
      if(raw.schema!==logSchema || typeof responseLoop!=='string' || !Object.hasOwn(kinds[kind].loops,responseLoop)) throw new Error('合成响应的环路不匹配');
      fields.push('response_error','before_feedback'); if(kind==='position') fields.push('command_rate','feedback_rate','rate_error');
      origin='本地回放 · 合成响应记录';
    }
    let previous=-1;
    const samples=data.samples.map(row=>{
      if (!object(row) || !validTime(row.t_ms) || row.t_ms<=previous) throw new Error('样本时间无效或未严格递增');
      previous=row.t_ms;
      if(kind==='brushed' && (Object.keys(row).some(key=>key!=='t_ms'&&!fields.includes(key)) ||
        keys(kind).every(key=>row[key]==null))) throw new Error('有刷日志含未知字段或缺少有效信号');
      const sample={t_ms:previous};
      for(const key of fields){
        const value=row[key]??null;
        if(value!==null && !validValue(value)) throw new Error('样本含无效数值');
        sample[key]=value;
      }
      return sample;
    });
    return {samples,events:data.events.slice(),rawText:data.rawText||'',origin,responseLoop};
  }

  return {schema,logSchema,rawLimit,sampleLimit,eventLimit,kinds,hasKind,parseFrame,Lines,example,simulator,readLog};
})();
if (typeof module==='object') module.exports=DriveModel;
