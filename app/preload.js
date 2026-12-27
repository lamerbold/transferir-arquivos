'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('desktopApp', {
  start: () => ipcRenderer.invoke('start'),
  stop: () => ipcRenderer.invoke('stop'),
  call: (method, path, body) => ipcRenderer.invoke('call', method, path, body),
  share: (files) => ipcRenderer.invoke('share', files.map((f) => webUtils.getPathForFile(f)).filter(Boolean)),
  chooseFolder: () => ipcRenderer.invoke('chooseFolder'),
});
