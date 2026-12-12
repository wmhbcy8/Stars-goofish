#!/usr/bin/env node
'use strict';
/**
 * 闲鱼客服台 MCP server（stdio）
 *
 * AI8 Work / Claude Code / Codex 均可直接挂载。零依赖，走本地桥 HTTP。
 * 配置：读取 ~/XianyuDesk/config/bridge.json（token/port），
 *       或环境变量 XIANYU_BRIDGE_URL / XIANYU_BRIDGE_TOKEN。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const CFG = path.join(os.homedir(), 'XianyuDesk', 'config', 'bridge.json');

function loadCfg() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(CFG, 'utf8')); } catch (e) {}
  return {
    base: process.env.XIANYU_BRIDGE_URL || `http://127.0.0.1:${cfg.port || 17890}`,
    token: process.env.XIANYU_BRIDGE_TOKEN || cfg.token || '',
  };
}

async function call(method, urlPath, body) {
  const { base, token } = loadCfg();
  const res = await fetch(base + urlPath, {
    method,
    headers: { 'content-type': 'application/json', 'x-bridge-token': token },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  try { return JSON.parse(text); } catch (e) { return { ok: false, raw: text }; }
}

const TOOLS = [
  {
    name: 'xianyu_health',
    description: '闲鱼客服台健康检查：账号数、已打开窗口、当前单写者(owner)。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'xianyu_accounts',
    description: '列出所有闲鱼客服账号及其登录/运行状态。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'xianyu_inbox',
    description: '读取收件箱（全部账号或指定账号）。unread=1 只看未读。',
    inputSchema: {
      type: 'object',
      properties: {
        unread: { type: 'boolean', description: '只看未读' },
        account: { type: 'string', description: '账号 id，如 acc_001' },
        limit: { type: 'number', description: '最多返回条数，默认 100' },
      },
    },
  },
  {
    name: 'xianyu_thread',
    description: '读取某个买家会话的最近消息（需要该账号窗口已打开）。',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string' },
        nick: { type: 'string', description: '买家昵称/会话 key' },
      },
      required: ['accountId', 'nick'],
    },
  },
  {
    name: 'xianyu_send',
    description: '向指定买家会话发送一条消息。会走客服台的发送通道。',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string' },
        nick: { type: 'string' },
        text: { type: 'string' },
        key: { type: 'string', description: '可选：会话 key，用于去重/回声抑制' },
      },
      required: ['accountId', 'nick', 'text'],
    },
  },
  {
    name: 'xianyu_draft',
    description: '为某条买家消息生成 AI 回复草稿（复用客服台已配置的模型与话术/底价规则），只返回草稿，不发送。',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string' },
        key: { type: 'string', description: '会话 key（收件箱里给的那个）' },
        nick: { type: 'string', description: '买家昵称；给了会自动抓最近对话当上下文' },
        text: { type: 'string', description: '买家最新消息；缺省时用收件箱预览' },
        history: { type: 'array', items: { type: 'string' }, description: '可选上下文（一般不用传）' },
      },
      required: ['accountId'],
    },
  },
  {
    name: 'xianyu_set_owner',
    description: '切换单写者：desk=客服台自己自动回复，ai8=由 AI8 接管（客服台停止自动回复，避免双发）。',
    inputSchema: {
      type: 'object',
      properties: { owner: { type: 'string', enum: ['desk', 'ai8'] } },
      required: ['owner'],
    },
  },
  {
    name: 'xianyu_stats',
    description: '客服台统计：会话总数、未读数、分账号分布、最近自动回复日志。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'xianyu_catalog_list',
    description: '资料库总览：每个商品链接挂了哪些票档、库存、最近确认价格的时间、是否已过期（过期则 AI 不会自动报价）。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'xianyu_catalog_get',
    description: '查某个链接的票档明细（面值/成本/报价/底线/库存/口径）。',
    inputSchema: {
      type: 'object',
      properties: { itemId: { type: 'string', description: '商品ID，例如 1104574934618' } },
      required: ['itemId'],
    },
  },
  {
    name: 'xianyu_catalog_import',
    description: 'CSV 一键导入资料库。传文件路径（桌面/下载目录）或直接传 CSV 文本。表头：itemId,演出名,城市,场馆,场次,日期,票档,面值,成本折扣,售价,最低价,库存,备注',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'CSV 文件绝对路径' },
        csv: { type: 'string', description: 'CSV 文本（与 file 二选一）' },
      },
    },
  },
  {
    name: 'xianyu_catalog_rule',
    description: '主办方调价时一键改某个链接的价格口径：按票面比例重算所有档位的报价和底线（例如 quoteRate=0.6, margin=20）。',
    inputSchema: {
      type: 'object',
      properties: {
        itemId: { type: 'string' },
        quoteRate: { type: 'number', description: '报价 = 面值×quoteRate + margin' },
        floorRate: { type: 'number', description: '底线 = 面值×floorRate + margin' },
        margin: { type: 'number', description: '加价，默认 15' },
        feeRate: { type: 'number', description: '手续费率，默认 0.016' },
      },
      required: ['itemId'],
    },
  },
  {
    name: 'xianyu_catalog_stock',
    description: '改某个票档的库存（id 从 xianyu_catalog_get 里拿）。库存 0 时 AI 会直接回没票。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, stock: { type: 'number' } },
      required: ['id', 'stock'],
    },
  },
  {
    name: 'xianyu_auto',
    description: '自动发送开关：不带参数=看状态；传 autoSend=true/false 切换。开启后 AI 直接回客户（低于底线/资料缺失/投诉会转人工）。',
    inputSchema: {
      type: 'object',
      properties: {
        autoSend: { type: 'boolean' },
        autoBargain: { type: 'boolean' },
        quoteMaxAgeHours: { type: 'number' },
      },
    },
  },
  {
    name: 'xianyu_escalations',
    description: '最近需要人工接手的会话（资料缺失、价格口径过期、风险话术）。',
    inputSchema: { type: 'object', properties: {} },
  },
];

async function runTool(name, args) {
  switch (name) {
    case 'xianyu_health': return call('GET', '/health');
    case 'xianyu_accounts': return call('GET', '/accounts');
    case 'xianyu_inbox': {
      const q = new URLSearchParams();
      if (args && args.unread) q.set('unread', '1');
      if (args && args.account) q.set('account', args.account);
      q.set('limit', String((args && args.limit) || 100));
      return call('GET', '/inbox?' + q.toString());
    }
    case 'xianyu_thread': return call('GET', `/thread?accountId=${encodeURIComponent(args.accountId)}&nick=${encodeURIComponent(args.nick)}`);
    case 'xianyu_send': return call('POST', '/send', args);
    case 'xianyu_draft': return call('POST', '/draft', args);
    case 'xianyu_set_owner': return call('POST', '/owner', { owner: args.owner });
    case 'xianyu_stats': return call('GET', '/stats');
    case 'xianyu_catalog_list': return call('GET', '/catalog');
    case 'xianyu_catalog_get': return call('GET', `/catalog?itemId=${encodeURIComponent(args.itemId)}`);
    case 'xianyu_catalog_import': {
      let csv = args && args.csv;
      if (!csv && args && args.file) {
        const fs = require('fs');
        csv = fs.readFileSync(args.file.replace(/^~(?=\/)/, require('os').homedir()), 'utf8');
      }
      if (!csv) throw new Error('需要 file 或 csv');
      return call('POST', '/catalog/import', { csv });
    }
    case 'xianyu_catalog_rule': return call('POST', '/catalog/rule', args);
    case 'xianyu_catalog_stock': return call('POST', '/catalog/stock', args);
    case 'xianyu_auto': {
      if (!args || (args.autoSend === undefined && args.autoBargain === undefined && args.quoteMaxAgeHours === undefined)) {
        return call('GET', '/auto');
      }
      return call('POST', '/auto', args);
    }
    case 'xianyu_escalations': return call('GET', '/escalations');
    default: throw new Error('unknown tool: ' + name);
  }
}

// ---------- 最小 MCP / JSON-RPC over stdio ----------
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch (e) { continue; }
    handle(msg);
  }
});

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

async function handle(msg) {
  const { id, method, params } = msg;
  try {
    if (method === 'initialize') {
      return send({
        jsonrpc: '2.0', id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'xianyu-desk', version: '1.0.0' },
        },
      });
    }
    if (method === 'notifications/initialized') return;
    if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    if (method === 'tools/call') {
      const out = await runTool(params.name, params.arguments || {});
      return send({
        jsonrpc: '2.0', id,
        result: { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] },
      });
    }
    if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found: ' + method } });
  } catch (e) {
    send({ jsonrpc: '2.0', id, error: { code: -32000, message: String((e && e.message) || e) } });
  }
}
