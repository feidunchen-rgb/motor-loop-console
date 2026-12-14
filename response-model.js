'use strict';
const ResponseModel = (() => {
  const loops = {
    speed: {step:700,unit:'RPM',fields:['target_rpm','actual_rpm']},
    id: {step:1,unit:'A',fields:['target_id_a','actual_id_a']},
    iq: {step:1,unit:'A',fields:['target_iq_a','actual_iq_a']},
    armature: {step:1.2,unit:'A',fields:['target_armature_a','actual_armature_a']},
    position: {step:60,unit:'°',fields:['target_deg','encoder_deg']}
  };
  const limit=(value,maximum)=>Math.max(-maximum,Math.min(maximum,value));
  const initial = Object.freeze({kp:0,ki:0.5,kd:0});

  // Independent, normalized teaching loops. Compare the same command and initial state.
  function step(state, gains, target) {
    const dt=0.01;
    const error=target-state.y;
    state.integral=limit(state.integral+error*dt,1.5);
    const drive=limit(gains.kp*error+gains.ki*state.integral-(gains.kd||0)*state.velocity,2);
    state.velocity+=(36*(drive-state.y)-8*state.velocity)*dt;
    state.y+=state.velocity*dt;
  }

  const commands={
    speed:[0.25,1,0.52,0.86], id:[0.15,-0.38,0.32,-0.12],
    armature:[0.1,0.8,0.25,-0.35],
    iq:[0.64,0.25,0.92,0.45], position:[0,1,0.4,-0.45]
  };
  class Simulation {
    constructor(keys) {
      this.time=0;
      this.axes=keys.map(key=>({key,gains:initial,state:{y:0,velocity:0,integral:0}}));
    }
    update(key,gains){
      const axis=this.axes.find(axis=>axis.key===key);
      if(Object.keys(gains).every(k=>axis.gains[k]===gains[k])) return false;
      axis.old={state:{...axis.state},gains:axis.gains};
      axis.gains={...gains};
      return true;
    }
    next(){
      const row={t_ms:this.time};
      for(const axis of this.axes){
        const {key,state,gains,old}=axis;
        const {step:scale,fields:[target,feedback]}=loops[key];
        const command=commands[key][Math.floor(this.time/1500)%4];
        row[target]=command*scale;
        row[feedback]=state.y*scale;
        if(old) row['previous_'+key]=old.state.y*scale;
        for(let i=0;i<4;i++){
          step(state,gains,command);
          if(old) step(old.state,old.gains,command);
        }
      }
      this.time+=20;
      return row;
    }
  }
  return {Simulation,loops};
})();
if(typeof module==='object') module.exports=ResponseModel;
