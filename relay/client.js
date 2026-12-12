'use strict';

/**
 * 中继客户端（桌面端）
 *
 * 关键设计：**出站连接**。
 * 客服的电脑通常在家里/办公室的宽带后面，没有公网 IP，也不能开端口。
 * 所以由桌面端主动连云端，云只下发指令。这样：
 *   · 不用买内网穿透、不用配路由器
 *   · 登录态永远留在本机（云端一行 cookie 都不存）
 *   · 换 IP、换宽带都不影响
 *
 * 协议极简：hello → state（全量快照）/ cmd → result
 */

const WebSocket = require('ws');

const HEARTBEAT_MS = 20000;
const PONG_TIMEOUT_MS = 60000;

function create({ getUrl, getToken, getSnapshot, handlers, log = () => {} }) {
  let ws = null;
  let stopped = true;
  let backoff = 2000;
  let heartbeat = null;
  let lastPong = 0;
  let reconnectTimer = null;

  const st = {
    connected: false,
    lastError: '',
    lastConnectedAt: 0,
    reconnects: 0,
    pending: 0,
  };

  function scheduleReconnect() {
    if (stopped) return;
    clearTimeout(reconnectTimer);
    const wait = Math.min(60000, backoff) * (0.7 + Math.random() * 0.6);
    st.pending = Math.round(wait);
    log(`[relay] ${Math.round(wait / 1000)}s 后重连`);
    reconnectTimer = setTimeout(connect, wait);
    if (reconnectTimer.unref) reconnectTimer.unref();
    backoff = Math.min(60000, backoff * 1.8);
  }

  function connect() {
    if (stopped) return;
    const url = String(getUrl() || '').trim();
    const token = String(getToken() || '').trim();
    if (!url) { st.lastError = '未配置中继地址'; scheduleReconnect(); return; }
    if (!token) { st.lastError = '未配置中继 token'; scheduleReconnect(); return; }

    try {
      ws = new WebSocket(url, { handshakeTimeout: 10000 });
    } catch (e) {
      st.lastError = e.message;
      scheduleReconnect();
      return;
    }

    ws.on('open', () => {
      st.connected = true;
      st.lastError = '';
      st.lastConnectedAt = Date.now();
      st.pending = 0;
      backoff = 2000;
      lastPong = Date.now();
      log('[relay] 已连接');
      send({ type: 'hello', token, device: { name: 'desk', version: getSnapshot().version || '' } });
      pushState();
      startHeartbeat();
    });

    ws.on('message', raw => {
      let msg;
      try { msg = JSON.parse(String(raw)); } catch (_) { return; }
      if (msg.type === 'pong') { lastPong = Date.now(); return; }
      if (msg.type === 'hello_ok') { log('[relay] 鉴权通过'); return; }
      if (msg.type === 'cmd') { handleCmd(msg); return; }
    });

    ws.on('close', () => {
      st.connected = false;
      stopHeartbeat();
      st.reconnects++;
      scheduleReconnect();
    });

    ws.on('error', e => {
      st.lastError = e.message;
    });
  }

  function startHeartbeat() {
    stopHeartbeat();
    heartbeat = setInterval(() => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastPong > PONG_TIMEOUT_MS) {
        log('[relay] 心跳超时，重连');
        try { ws.terminate(); } catch (_) {}
        return;
      }
      send({ type: 'ping', ts: Date.now() });
    }, HEARTBEAT_MS);
    if (heartbeat.unref) heartbeat.unref();
  }

  function stopHeartbeat() {
    clearInterval(heartbeat);
    heartbeat = null;
  }

  function send(obj) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try { ws.send(JSON.stringify(obj)); return true; } catch (_) { return false; }
  }

  async function handleCmd(msg) {
    const action = msg.action;
    const fn = handlers && handlers[action];
    if (typeof fn !== 'function') {
      send({ type: 'result', id: msg.id, ok: false, reason: `不支持的操作 ${action}` });
      return;
    }
    try {
      const data = await fn(msg.payload || {});
      send({ type: 'result', id: msg.id, ok: data?.ok !== false, data, reason: data?.reason || '' });
      // 指令通常改动了状态，回推一次最新快照
      if (action !== 'thread') pushState();
    } catch (e) {
      send({ type: 'result', id: msg.id, ok: false, reason: e.message });
    }
  }

  /** 推送全量快照（断线时丢弃，重连后自动补） */
  function pushState() {
    if (!st.connected) return false;
    let snap;
    try { snap = getSnapshot(); } catch (e) { return false; }
    return send({ type: 'state', payload: snap });
  }

  /** 推一条需要人动手的告警（同时会走企微） */
  function pushAlert(alert) {
    return send({ type: 'alert', payload: alert });
  }

  function start() {
    if (!stopped) return status();
    stopped = false;
    backoff = 2000;
    connect();
    return status();
  }

  function stop() {
    stopped = true;
    clearTimeout(reconnectTimer);
    stopHeartbeat();
    try { ws && ws.close(); } catch (_) {}
    ws = null;
    st.connected = false;
    return status();
  }

  function status() {
    return {
      ...st,
      url: String(getUrl() || '').replace(/token=[^&]+/, 'token=***'),
      running: !stopped,
    };
  }

  return { start, stop, status, pushState, pushAlert };
}

module.exports = { create };
