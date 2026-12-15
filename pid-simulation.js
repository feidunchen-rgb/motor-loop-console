(function (global) {
  'use strict';

  const keysFor = type => type === 'PID' ? ['kp', 'ki', 'kd'] : ['kp', 'ki'];
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
  const complete = (value, keys) => object(value) && Object.keys(value).length === keys.length
    && keys.every(key => Object.hasOwn(value, key));
  const same = (a, b, keys) => keys.every(key => a[key] === b[key]);

  function capabilities(raw) {
    if (!object(raw) || raw.version !== 1 || !['PI', 'PID'].includes(raw.type)) { return null; }
    const keys = keysFor(raw.type);
    if (!complete(raw.parameters, keys)) { return null; }
    const parameters = {};
    for (const key of keys) {
      const spec = raw.parameters[key];
      if (!object(spec) || !Number.isFinite(spec.min) || !Number.isFinite(spec.max)
        || spec.min > spec.max || typeof spec.unit !== 'string' || !spec.unit.trim()) { return null; }
      parameters[key] = { min: spec.min, max: spec.max, unit: spec.unit };
    }
    return { type: raw.type, parameters, keys };
  }

  function validValues(values, cap) {
    return cap && complete(values, cap.keys) && cap.keys.every(key => Number.isFinite(values[key])
      && cap.parameters[key].min <= values[key] && values[key] <= cap.parameters[key].max);
  }

  class TuneSession {
    constructor(update, { timeoutMs = 1100, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = id => clearTimeout(id) } = {}) {
      this.update = update;
      this.timeoutMs = timeoutMs;
      this.setTimer = setTimer;
      this.clearTimer = clearTimer;
      this.epoch = 0;
      this.sequence = 0;
      this.select(null);
    }

    select(device) {
      this.stopPending();
      this.epoch++;
      this.device = device;
      this.connected = Boolean(device);
      this.cap = null;
      this.current = null;
      this.draft = {};
      this.status(device ? '请先手动读取模拟设备当前值。' : '请选择模拟设备。');
    }

    status(message) {
      this.message = message;
      this.update?.();
    }

    stopPending() {
      if (this.pending) {
        this.clearTimer(this.pending.timer);
        this.pending = null;
      }
    }

    uncertain(message, disconnected = false) {
      this.stopPending();
      if (disconnected) { this.connected = false; }
      this.current = null;
      this.status(message + ' 当前值未确认。' + (disconnected ? '重新选择模拟设备后再读取。' : '请重新读取后再应用。'));
    }

    setDraft(key, value) {
      if (!this.cap?.keys.includes(key) || this.pending) { return; }
      this.draft[key] = value;
      this.update?.();
    }

    draftValue(key) {
      const text = (this.draft[key] ?? '').trim();
      const spec = this.cap?.parameters[key];
      const number = Number(text);
      return spec && decimal.test(text) && Number.isFinite(number)
        && number >= spec.min && number <= spec.max ? number : null;
    }

    eligibility() {
      if (!this.connected) { return { reason: '请选择已连接的模拟设备。' }; }
      if (this.pending) { return { reason: '正在等待模拟设备。' }; }
      if (!this.cap || !this.current) { return { reason: '需要有效能力声明和已读取的设备当前值。' }; }
      const values = Object.fromEntries(this.cap.keys.map(key => [key, this.draftValue(key)]));
      if (!validValues(values, this.cap)) { return { reason: '待应用值必须为合法数值，且在各自范围内。' }; }
      if (same(values, this.current, this.cap.keys)) { return { reason: '待应用值与设备当前值相同。' }; }
      return { values };
    }

    prepare() {
      const { values } = this.eligibility();
      if (!values) { return null; }
      return { epoch: this.epoch, current: this.current, values };
    }

    confirm(plan, behavior) {
      const { values } = this.eligibility();
      if (!plan || !values || plan.epoch !== this.epoch || plan.current !== this.current
        || !same(plan.values, values, this.cap.keys)) { return false; }
      this.start('apply', values, behavior);
      return true;
    }

    read() {
      if (!this.connected || this.pending) { return false; }
      this.start('read');
      return true;
    }

    start(operation, values, behavior) {
      const request = { session: this.epoch, id: ++this.sequence, operation, ...(values ? { values: { ...values } } : {}) };
      const pending = { request, expected: values, ack: false, readback: null, deadline: performance.now()+this.timeoutMs };
      this.current = null;
      this.pending = pending;
      pending.timer = this.setTimer(() => {
        if (this.pending === pending) { this.uncertain(operation === 'read' ? '读取超时。' : '提交超时。'); }
      }, this.timeoutMs);
      this.status(operation === 'read' ? '正在读取模拟设备…' : '已提交一次，等待 ACK 和参数读回…');
      try { this.device.send(request, packet => this.receive(packet), behavior); }
      catch { if (this.pending === pending) { this.uncertain('模拟收发失败。'); } }
    }

    receive(packet) {
      if (!packet || packet.session !== this.epoch || !this.connected) { return; }
      const pending = this.pending;
      if (!pending || packet.id !== pending.request.id || packet.operation !== pending.request.operation) { return; }
      if (performance.now() >= pending.deadline) {
        this.uncertain(packet.operation === 'read' ? '读取超时。' : '提交超时。');
        return;
      }
      if (packet.kind === 'disconnect') { this.uncertain('模拟设备已断开。', true); return; }

      if (packet.operation === 'read' && packet.kind === 'state') {
        const prior = this.cap;
        this.cap = capabilities(packet.capabilities);
        if (!validValues(packet.values, this.cap)) { this.uncertain('能力声明或设备当前值无效。'); return; }
        const compatible = prior?.type === this.cap.type && complete(this.draft, this.cap.keys);
        this.current = { ...packet.values };
        if (!compatible) { this.draft = Object.fromEntries(this.cap.keys.map(key => [key, String(this.current[key])])); }
        this.stopPending();
        this.status('已读取模拟设备当前值。');
        return;
      }
      if (packet.operation !== 'apply') { return; }
      if (packet.kind === 'ack') {
        if (packet.ok !== true) { this.uncertain('模拟设备拒绝提交。'); return; }
        if (pending.ack) return;
        pending.ack = true;
        this.status('已收到 ACK，等待参数读回…');
        this.device.readApplied(pending.request, reply => this.receive(reply));
        return;
      } else if (packet.kind === 'readback') {
        if (!pending.ack) return;
        if (!validValues(packet.values, this.cap) || !same(packet.values, pending.expected, this.cap.keys)) {
          this.uncertain('参数读回与提交值不符。');
          return;
        }
        pending.readback = { ...packet.values };
      } else { return; }

      if (pending.ack && pending.readback) {
        this.current = pending.readback;
        this.stopPending();
        this.status('模拟写入成功 · ACK 与已应用值读回匹配。');
      } else {
        this.status(pending.ack ? '已收到 ACK，等待参数读回…' : '已收到参数读回，等待 ACK…');
      }
    }
  }

  function simulatedDevice(type, scale = 'speed') {
    const position = scale === 'position';
    const currentLoop = scale === 'current';
    const parameters = { kp: { min: 0, max: 2, unit: currentLoop ? 'V/A' : position ? '模拟输出/°' : 'duty/rpm' },
      ki: { min: 0, max: 4, unit: currentLoop ? 'V/(A·s)' : position ? '模拟输出/(°·s)' : 'duty/(rpm*s)' } };
    const cap = { version: 1, type, parameters };
    let values = { kp: 0, ki: 0.5 };
    if (type === 'PID') {
      parameters.kd = { min: 0, max: 1, unit: position ? '模拟输出·s/°' : 'duty*s/rpm' };
      values.kd = 0;
    }
    const validated = capabilities(cap);
    let receipt=null;
    return {
      readApplied({session,id,operation}, receive) {
        const token=receipt;
        if (!token || token.session!==session || token.id!==id || operation!=='apply') return;
        setTimeout(()=>{
          if (receipt===token) receive({session,id,operation,kind:'readback',values:{...values}});
        },270);
      },
      send(request, receive, scenario = 'success') {
        const { session, id, operation } = request;
        const emit = (kind, fields, delay) => setTimeout(() => receive({ session, id, operation, kind, ...fields }), delay);
        if (operation === 'read') { emit('state', { capabilities: cap, values: { ...values } }, 150); return; }
        if (scenario === 'late') {
          emit('ack', { ok: true }, 1400);
          emit('readback', { values: { ...request.values } }, 1550);
          return;
        }
        if (scenario === 'disconnect') { emit('disconnect', {}, 150); return; }
        if (scenario === 'timeout') { return; }
        if (scenario === 'wrong-id') {
          emit('ack', { ok: true, id: id + 1 }, 150);
          emit('readback', { values: { ...request.values }, id: id + 1 }, 260);
          return;
        }
        if (scenario === 'reject' || !validValues(request.values, validated)) { emit('ack', { ok: false }, 150); return; }
        if (scenario !== 'mismatch') { values = { ...request.values }; }
        emit('ack', { ok: true }, 150);
        receipt=scenario==='ack-only'?null:{session,id};
      }
    };
  }

  const api = { TuneSession, simulatedDevice };
  if (typeof module === 'object') { module.exports = api; }
  else { global.PidSimulation = api; }
})(globalThis);
