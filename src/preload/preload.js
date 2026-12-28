'use strict';
// The renderer's only door to the main process. Each call maps to one IPC
// channel; the main side validates every argument.

const { contextBridge, ipcRenderer } = require('electron');

const EVENTS = new Set(['app:error', 'library:changed', 'library:progress', 'podcasts:changed', 'podcast:progress', 'libraries:changed', 'device:progress', 'device:scan', 'device:synced', 'device:asking', 'win:state', 'win:compact', 'wireless:changed', 'wireless:pairing', 'wireless:progress', 'update:changed']);
const call = (ch) => (...args) => ipcRenderer.invoke(ch, ...args);

contextBridge.exposeInMainWorld('metro', {
    boot: call('boot'),
    setState: call('state:set'),
    setSettings: call('settings:set'),
    rescan: call('library:rescan'),
    libraryFull: call('library:full'),
    chooseLibrary: call('libraries:choose'),
    removeLibraryFolder: call('libraries:remove'),
    setLibrariesSeparate: call('libraries:separate'),
    version: call('app:version'),
    updateInfo: call('update:info'),
    checkForUpdate: call('update:check'),
    downloadUpdate: call('update:download'),
    restartToUpdate: call('update:restart'),
    videoInfo: call('video:info'),
    subscribe: call('podcast:subscribe'),
    refreshPodcasts: call('podcast:refresh'),
    removePodcast: call('podcast:remove'),
    setPlayed: call('podcast:played'),
    downloadEpisode: call('podcast:download'),
    stopDownload: call('podcast:stop'),
    deleteDownload: call('podcast:delete'),
    deviceInfo: call('device:info'),
    chooseDevice: call('device:choose'),
    forgetDevice: call('device:forget'),
    scanDevice: call('device:scan'),
    linkDevice: call('device:link'),
    sync: call('device:sync'),
    devicePlaylists: call('device:playlists'),
    deleteFromDevice: call('device:delete'),
    wirelessInfo: call('wireless:info'),
    setWireless: call('wireless:enable'),
    pairPhone: call('wireless:pair'),
    stopPairing: call('wireless:unpair'),
    forgetPhone: call('wireless:forget'),
    queueToPhone: call('wireless:queue'),
    scanPhone: call('wireless:scan'),
    savePlaylist: call('playlist:save'),
    showFile: call('file:show'),
    win: (action, arg) => ipcRenderer.send('win', action, arg),
    on(channel, cb) {
        if (!EVENTS.has(channel)) return () => {};
        const handler = (_e, data) => cb(data);
        ipcRenderer.on(channel, handler);
        return () => ipcRenderer.removeListener(channel, handler);
    },
});
