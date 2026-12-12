'use strict';

/**
 * 新运营台 preload
 *
 * 分两个命名空间：
 *   desk.*    原有能力（账号、收发、话术）
 *   ticket.*  票务中台（演出/场次/票档/挂单/待办/大盘/设置）
 */

const { contextBridge, ipcRenderer } = require('electron');

const call = (ch, arg) => ipcRenderer.invoke(ch, arg);

contextBridge.exposeInMainWorld('desk', {
  accounts: () => call('app:accounts'),
  open: id => call('acc:open', { id }),
  activate: id => call('acc:activate', { id }),
  openAll: (ids, staggerMs) => call('acc:openAll', { ids, staggerMs }),
  close: id => call('acc:close', { id }),
  reload: id => call('acc:reload', { id }),
  focus: id => call('acc:focus', { id }),
  detach: id => call('acc:detach', { id }),
  saveAccount: (id, patch) => call('acc:save', { id, patch }),
  addAccount: input => call('acc:add', input),
  deleteAccount: id => call('acc:delete', { id }),
  openRoot: () => call('app:openRoot'),
  // 主题：界面自己改 CSS 就行，顺手通知主进程把标题栏/原生控件也切过去
  themeGet: () => call('ui:themeGet'),
  themeSave: theme => call('ui:themeSave', { theme }),
  onGoto: fn => ipcRenderer.on('ui:goto', (_e, tab) => fn(tab)),
  onAiAuto: fn => ipcRenderer.on('ui:ai-auto', (_e, data) => fn(data || {})),
  onState: fn => ipcRenderer.on('ui:state', (_e, data) => fn(data || {})),

  // 聊天台：把聊天区矩形告诉主进程，闲鱼视图就贴在那一块里
  layout: rect => call('layout:chat', rect),
  // 闲鱼聊天页最小 1040px 宽，聊天区窄了就按比例缩放；拖分栏时先把视图挪开
  chatZoom: (accountId, factor) => call('chat:zoom', { accountId, factor }),
  chatGhost: on => call('chat:ghost', { on: !!on }),
  scriptsForAccount: id => call('scripts:forAccount', { accountId: id }),
  debugViews: () => call('debug:views'),

  scripts: () => call('scripts:list'),
  saveScript: input => call('scripts:save', input),
  deleteScript: id => call('scripts:delete', id),
  matchScripts: opt => call('scripts:match', opt),

  inboxRefresh: () => call('inbox:refresh'),
  markAllRead: accId => call('inbox:markRead', { accId }),
  readOne: (key, accId) => call('inbox:read', { key, accId }),
  clearInbox: accId => call('inbox:clear', { accId }),
  ensureChat: accountId => call('chat:ensure', { accountId }),
  peek: accountId => call('msg:peek', { accountId }),
  thread: (accountId, nick, hint) => call('msg:thread', { accountId, nick, hint: hint || '' }),
  send: (accountId, nick, text, key, auto) => call('msg:send', { accountId, nick, text, key, auto }),
  fill: (accountId, text) => call('msg:fill', { accountId, text }),

  aiSuggest: (key, text, accountId, history) => call('ai:suggest', { key, text, accountId, history }),
  styleGet: () => call('style:get'),
});

contextBridge.exposeInMainWorld('ticket', {
  // 概览
  pulse: () => call('ticket:pulse'),

  // 演出 / 场次 / 票档
  events: () => call('ticket:events'),
  saveEvent: input => call('ticket:eventSave', input),
  deleteEvent: id => call('ticket:eventDelete', id),

  sessions: opt => call('ticket:sessions', opt),
  saveSession: input => call('ticket:sessionSave', input),
  deleteSession: id => call('ticket:sessionDelete', id),

  saveTier: input => call('ticket:tierSave', input),
  deleteTier: id => call('ticket:tierDelete', id),

  // 挂单
  listings: opt => call('ticket:listings', opt),
  saveListing: input => call('ticket:listingSave', input),
  deleteListing: id => call('ticket:listingDelete', id),

  // 待办
  todo: opt => call('ticket:todo', opt),
  closeTodo: (id, status) => call('ticket:todoClose', { id, status }),

  // 网页版（工作台搬到浏览器）
  webStatus: () => call('web:status'),
  webApply: (patch) => call('web:apply', patch),
  webOpen: () => call('web:open'),

  sales: opt => call('ticket:sales', opt),
  saveSale: input => call('ticket:saleSave', input),
  deleteSale: id => call('ticket:saleDelete', { id }),
  saleSummary: () => call('ticket:saleSummary'),

  // AI 客服总闸
  aiAuto: on => call('ai:auto', on),

  // 大盘
  marketKeywords: () => call('ticket:marketKeywords'),
  marketKeywordAdd: keyword => call('ticket:marketKeywordAdd', { keyword }),
  marketKeywordDelete: (keyword, purge = true) => call('ticket:marketKeywordDelete', { keyword, purge }),
  marketTrend: (keyword, days) => call('ticket:marketTrend', { keyword, days }),
  marketScan: keyword => call('ticket:marketScan', { keyword }),

  // 外部链接（同行宝贝）用系统浏览器打开
  openExternal: url => call('app:openExternal', url),

  // 大盘调度
  rotatorStatus: () => call('ticket:rotatorStatus'),
  rotatorToggle: enabled => call('ticket:rotatorToggle', { enabled }),
  rotatorRunNow: () => call('ticket:rotatorRunNow'),

  // 更新
  updateState: () => call('update:state'),
  updateCheck: () => call('update:check'),
  updateDownload: url => call('update:download', { url }),
  updateApply: () => call('update:apply'),

  // 中继 / 推送
  relayStatus: () => call('relay:status'),
  relayStart: () => call('relay:start'),
  relayStop: () => call('relay:stop'),
  relayPush: () => call('relay:push'),
  pushTest: key => call('push:test', { key }),

  // 识别 / 预览
  preview: (text, itemId) => call('ticket:preview', { text, itemId }),
  candidates: () => call('ticket:candidates'),

  // 设置
  settings: () => call('ticket:settings'),
  saveSettings: patch => call('ticket:settingsSave', patch),

  // 账号列表（挂单页要用）
  accounts: () => call('app:accounts'),
});
