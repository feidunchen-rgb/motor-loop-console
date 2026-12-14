'use strict';
const ResponseModel = (() => {
  const loops = {
    speed: {step:700,unit:'RPM',fields:['target_rpm','actual_rpm']},
    id: {step:1,unit:'A',fields:['target_id_a','actual_id_a']},
    iq: {step:1,unit:'A',fields:['target_iq_a','actual_iq_a']},
    position: {step:60,unit:'°',fields:['target_deg','encoder_deg']}
  };
  const limit=(value,maximum)=>Math.max(-maximum,Math.min(maximum,value));
  const initial = Object.freeze({kp:0,ki:0.5,kd:0});

  // Normalized second-order teaching plant. The derivative acts on feedback.
  function trace(loop, {kp,ki,kd=0}, before) {
    const {step,fields:[goal,actual]}=loops[loop];
    const rows=[];
    const dt=0.01;
    let y=0,velocity=0,integral=0;
    for (let index=0;index<=320;index++) {
      const target=index>=20?1:0;
      const error=target-y;
      if (index%2===0) rows.push({t_ms:index*10,[goal]:target*step,[actual]:y*step,
        response_error:error*step,before_feedback:before?.[index/2]?.[actual]??null});
      integral=limit(integral+error*dt,1.5);
      const command=limit(kp*error+ki*integral-kd*velocity,2);
      velocity+=(36*(command-y)-8*velocity)*dt;
      y+=velocity*dt;
    }
    return rows;
  }

  function group(loop) {
    const {unit,fields:[target,actual]}=loops[loop];
    return {name:'闭环阶跃响应',unit,fields:[[target,'目标'],[actual,'当前反馈'],
      ['response_error','当前误差'],['before_feedback','调前反馈']]};
  }
  return {trace,group,initial,loops};
})();
if (typeof module==='object') module.exports=ResponseModel;
