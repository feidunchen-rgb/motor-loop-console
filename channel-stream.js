'use strict';
const ChannelStream = (() => {
  const schema = 'workbench-channel-log/v1';
  const formats = {
    enc4: {label:'ENC4', limit:32, name:index=>'第 '+(index+1)+' 列'},
    atk: {label:'ATK PID 0x30', limit:16, name:index=>'CH'+(index+1)}
  };
  const number = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
  const bounded = value=>Number.isFinite(value) && Math.abs(value)<=Number.MAX_SAFE_INTEGER;
  const orders = ['high','low'];

  function parseEnc4(line) {
    const [tag,...cells]=line.split(',').map(cell=>cell.trim());
    if (tag!=='ENC4' || !cells.length || cells.length>formats.enc4.limit) throw new Error('ENC4 前缀或列数无效');
    return cells.map(cell=>{
      if (cell==='NA') return null;
      if (!number.test(cell) || !bounded(Number(cell))) throw new Error('ENC4 列值无效');
      return Number(cell);
    });
  }

  function crc16Modbus(bytes) {
    let crc=0xffff;
    for (const byte of bytes) {
      crc^=byte;
      for (let bit=0;bit<8;bit++) crc=(crc>>>1)^((crc&1)?0xa001:0);
    }
    return crc;
  }

  class AtkFrames {
    constructor(order) {
      if (!orders.includes(order)) throw new Error('未选择有效的 CRC 字节顺序');
      this.highFirst=order==='high';
      this.maxFrame=37;
      this.tail=new Uint8Array();
    }
    push(bytes,onFrame,onInvalid) {
      const data=new Uint8Array(this.tail.length+bytes.length);
      data.set(this.tail);
      data.set(bytes,this.tail.length);
      let offset=0;
      while (offset<data.length) {
        const start=data.indexOf(0xc5,offset);
        if (start<0) {offset=data.length;break;}
        offset=start;
        if (data.length-offset<2) break;
        if (data[offset+1]!==0x30) {offset++;continue;}
        if (data.length-offset<this.maxFrame) break;
        const checksum=this.highFirst
          ? data[offset+34]*256+data[offset+35] : data[offset+35]*256+data[offset+34];
        if (data[offset+36]!==0x5c || checksum!==crc16Modbus(data.subarray(offset,offset+34))) {
          onInvalid();
          offset++;
          continue;
        }
        const payload=new DataView(data.buffer,offset+2,32);
        onFrame(Array.from({length:16},(_,i)=>payload.getInt16(i*2,false)));
        offset+=this.maxFrame;
      }
      this.tail=data.slice(offset);
    }
  }

  function settings(raw,format) {
    const limit=formats[format].limit;
    const names=Array.isArray(raw?.names) ? Array.from(raw.names.slice(0,limit),name=>
      typeof name==='string'?name.trim().slice(0,24):'') : [];
    const selected=Array.isArray(raw?.selected)
      ? [...new Set(raw.selected.filter(n=>Number.isInteger(n)&&n>=0&&n<limit))].slice(0,limit) : [0,1,2];
    return {names,selected};
  }

  function readLog(raw,limits) {
    if (raw?.schema!==schema || !Object.hasOwn(formats,raw.protocol) || raw.timeBase!=='browser-receive-ms') throw new Error('通道日志格式或时间轴不符');
    const {limit}=formats[raw.protocol];
    if (!Array.isArray(raw.samples) || raw.samples.length>limits.sampleLimit ||
        !Array.isArray(raw.events) || raw.events.length>limits.eventLimit ||
        raw.events.some(event=>typeof event!=='string'||event.length>320) ||
        typeof raw.rawText!=='string' || raw.rawText.length>limits.rawLimit) throw new Error('通道日志超限或记录格式有误');
    const isAtk=raw.protocol==='atk';
    if (isAtk && !orders.includes(raw.crcOrder)) throw new Error('通道日志缺 CRC 字节顺序');
    let previous=-1;
    const samples=raw.samples.map(row=>{
      if (!row || !Number.isFinite(row.t_ms) || row.t_ms<0 || row.t_ms<previous || row.t_ms>1e12 ||
          !Array.isArray(row.values) || !row.values.length || row.values.length>limit ||
          (isAtk ? row.values.length!==limit || row.values.some(value=>!Number.isInteger(value)||value< -32768||value>32767)
            : row.values.some(value=>value!==null&&!bounded(value)))) throw new Error('通道样本的时间、列数或数值无效');
      previous=row.t_ms;
      return {t_ms:previous,values:row.values.slice()};
    });
    return {samples,rawText:raw.rawText,events:raw.events.slice(),format:raw.protocol,
      crcOrder:isAtk?raw.crcOrder:null,mapping:settings(raw.mapping,raw.protocol)};
  }

  return {schema,formats,parseEnc4,crc16Modbus,AtkFrames,settings,readLog};
})();
if (typeof module==='object') module.exports=ChannelStream;
