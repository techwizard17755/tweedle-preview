const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('brome', {
  getState: () => ipcRenderer.invoke('browser:get-state'),
  navigate: input => ipcRenderer.invoke('browser:navigate', input),
  newTab: input => ipcRenderer.invoke('browser:new-tab', input),
  reopenLastTab: () => ipcRenderer.invoke('browser:reopen-last-tab'),
  selectTab: id => ipcRenderer.invoke('browser:select-tab', id),
  closeTab: id => ipcRenderer.invoke('browser:close-tab', id),
  back: () => ipcRenderer.invoke('browser:back'),
  forward: () => ipcRenderer.invoke('browser:forward'),
  reload: () => ipcRenderer.invoke('browser:reload'),
  home: () => ipcRenderer.invoke('browser:home'),
  addBookmark: () => ipcRenderer.invoke('browser:add-bookmark'),
  removeBookmark: url => ipcRenderer.invoke('browser:remove-bookmark', url),
  openUrl: url => ipcRenderer.invoke('browser:open-url', url),
  clearHistory: () => ipcRenderer.invoke('browser:clear-history'),
  openDownloadsFolder: () => ipcRenderer.invoke('browser:open-downloads-folder'),
  checkUpdates: () => ipcRenderer.invoke('browser:check-updates'),
  restartToUpdate: () => ipcRenderer.invoke('browser:restart-to-update'),
  quit: () => ipcRenderer.invoke('browser:quit'),
  onState: callback => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('browser:state', listener);
    return () => ipcRenderer.removeListener('browser:state', listener);
  },
  onError: callback => {
    const listener = (_event, message) => callback(message);
    ipcRenderer.on('browser:error', listener);
    return () => ipcRenderer.removeListener('browser:error', listener);
  },
  onCommand: callback => {
    const listener = (_event, command) => callback(command);
    ipcRenderer.on('browser:command', listener);
    return () => ipcRenderer.removeListener('browser:command', listener);
  }
});
