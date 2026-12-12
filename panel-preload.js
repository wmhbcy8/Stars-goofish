'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desk', {
  accounts: () => ipcRenderer.invoke('app:accounts'),
  open: (id) => ipcRenderer.invoke('acc:open', { id }),
  activate: (id) => ipcRenderer.invoke('acc:activate', { id }),
  layout: (rect) => ipcRenderer.invoke('layout:chat', rect),
  openAll: (ids, staggerMs) => ipcRenderer.invoke('acc:openAll', { ids, staggerMs }),
  close: (id) => ipcRenderer.invoke('acc:close', { id }),
  reload: (id) => ipcRenderer.invoke('acc:reload', { id }),
  focus: (id) => ipcRenderer.invoke('acc:focus', { id }),
  debug: (id) => ipcRenderer.invoke('acc:debug', { id }),
  saveAccount: (id, patch) => ipcRenderer.invoke('acc:save', { id, patch }),
  openRoot: () => ipcRenderer.invoke('app:openRoot'),
  console: (tab) => ipcRenderer.invoke('app:console', { tab }),

  scripts: () => ipcRenderer.invoke('scripts:list'),
  pricing: () => ipcRenderer.invoke('pricing:list'),
  savePricing: (input) => ipcRenderer.invoke('pricing:save', input),
  deletePricing: (id) => ipcRenderer.invoke('pricing:delete', id),
  matchPricing: (text) => ipcRenderer.invoke('pricing:match', text),
  saveScript: (input) => ipcRenderer.invoke('scripts:save', input),
  deleteScript: (id) => ipcRenderer.invoke('scripts:delete', id),
  matchScripts: (accountId, group, text) => ipcRenderer.invoke('scripts:match', { accountId, group, text }),

  aiGet: () => ipcRenderer.invoke('ai:get'),
  styleGet: () => ipcRenderer.invoke('style:get'),
  styleLearn: (recent) => ipcRenderer.invoke('style:learn', { recent }),
  aiSet: (patch) => ipcRenderer.invoke('ai:set', patch),
  aiSuggest: (key, text, accountId, history) => ipcRenderer.invoke('ai:suggest', { key, text, accountId, history }),
  scriptsForAccount: (accountId) => ipcRenderer.invoke('scripts:forAccount', { accountId }),
  inboxRefresh: () => ipcRenderer.invoke('inbox:refresh'),
  markAllRead: (accId) => ipcRenderer.invoke('inbox:markRead', { accId }),
  clearInbox: (accId) => ipcRenderer.invoke('inbox:clear', { accId }),
  fill: (accountId, text) => ipcRenderer.invoke('msg:fill', { accountId, text }),
  onFilled: (cb) => ipcRenderer.on('ui:filled', (_e, d) => cb(d)),

  send: (accountId, nick, text, key, auto) => ipcRenderer.invoke('msg:send', { accountId, nick, text, key, auto }),
  thread: (accountId, nick) => ipcRenderer.invoke('msg:thread', { accountId, nick }),

  marketList: () => ipcRenderer.invoke('market:list'),
  marketAdd: (q) => ipcRenderer.invoke('market:add', { q }),
  marketRemove: (q) => ipcRenderer.invoke('market:remove', { q }),
  marketDetail: (q) => ipcRenderer.invoke('market:detail', { q }),
  marketScan: (q) => ipcRenderer.invoke('market:scan', { q }),
  marketReport: (q) => ipcRenderer.invoke('market:report', { q }),

  onState: (cb) => ipcRenderer.on('ui:state', (_e, data) => cb(data)),
  onActive: (cb) => ipcRenderer.on('ui:active', (_e, id) => cb(id)),
  onSent: (cb) => ipcRenderer.on('ui:sent', (_e, data) => cb(data)),
  onDebug: (cb) => ipcRenderer.on('ui:debug', (_e, data) => cb(data))
});
