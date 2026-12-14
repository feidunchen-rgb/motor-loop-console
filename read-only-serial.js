'use strict';
class ReceiveOnlySerial {
  constructor(api, onData, onState) {
    this.api=api;
    this.onData=onData;
    this.onState=onState;
    this.job=null;
    api?.addEventListener('disconnect',event=>{
      if (this.job?.port && (event.target===this.job.port || event.port===this.job.port)) this.stop('设备已拔出。');
    });
  }

  async choose(baudRate){
    if(!this.api || this.job) return;
    const job={port:null,reader:null,opened:false,stopped:false,reason:''};
    this.job=job;
    this.onState('choosing','请选择串口。');
    let finish='串口读取已结束。';
    try {
      job.port=await this.api.requestPort();
      if(job.stopped) return;
      this.onState('opening','正在打开所选串口…');
      await job.port.open({baudRate,dataBits:8,stopBits:1,parity:'none',flowControl:'none'});
      job.opened=true;
      if(job.stopped) return;
      if (!job.port.readable) throw new Error('设备没有可读取的数据流');
      job.reader=job.port.readable.getReader();
      this.onState('reading','串口已打开，只读接收中。');
      while(!job.stopped){
        const {done,value}=await job.reader.read();
        if(done || job.stopped) break;
        if (value) this.onData(value);
      }
    }catch(error){
      if(error.name==='NotFoundError' || error.name==='AbortError') finish='未选择串口，已取消。';
      else if (error.name==='SecurityError' || error.name==='NotAllowedError') finish='串口授权被拒绝或被浏览器策略阻止。';
      else finish='无法打开或读取串口：'+error.message;
    }finally{
      job.reader?.releaseLock();
      job.reader=null;
      await this.release(job,job.reason||finish);
    }
  }

  async release(job,message){
    if(job.opened){
      try { await job.port.close(); }
      catch(error){
        if (job.port.connected!==false){
          job.closeFailed=true;
          this.onState('close-failed','旧串口未释放，点击断开重试。'+error.message);
          return;
        }
      }
    }
    this.job=null;
    this.onState('idle',message);
  }

  stop(message='已断开。再次连接须手动选口。'){
    const job=this.job;
    if(!job) return;
    if(job.closeFailed){
      job.closeFailed=false;
      this.onState('closing','正在重新释放旧串口…');
      void this.release(job,message);
      return;
    }
    if(job.stopped) return;
    job.stopped=true;
    job.reason=message;
    this.onState('closing','正在结束旧连接。若选口窗口仍在，请关闭它。');
    if(job.reader) void job.reader.cancel().catch(()=>{});
  }
}
if (typeof module==='object') module.exports=ReceiveOnlySerial;
