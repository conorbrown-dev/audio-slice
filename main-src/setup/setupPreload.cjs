const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('setup', {
  onIntro: (callback) => ipcRenderer.on('setupIntro', (event, data) => callback(data)),
  onProgress: (callback) => ipcRenderer.on('setupProgress', (event, data) => callback(data)),
  onError: (callback) => ipcRenderer.on('setupError', (event, message) => callback(message)),
  retry: () => ipcRenderer.send('setupRetry'),
})
