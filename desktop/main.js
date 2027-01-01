// Rahini Student Portal and Rahini Admin for Windows (package.json "rahiniApp" says which).
// A secure window around the college's own website (the same server as the
// phone app). It holds no data or credentials of its own; sign-in sessions live
// in an HttpOnly cookie in this app's private storage, so users stay signed in
// until they log out. Every request is checked by the server as usual.
const { app, BrowserWindow, Menu, dialog, session, shell } = require('electron');
const path = require('node:path');

const IS_ADMIN = (process.env.RAHINI_APP || require('./package.json').rahiniApp) === 'admin';
const TITLE = IS_ADMIN ? 'Rahini Admin' : 'Rahini Student Portal';
const ICON = path.join(__dirname, 'build', IS_ADMIN ? 'icon-admin.png' : 'icon.png');
const START_URL = new URL(IS_ADMIN ? '/manage' : '/', process.env.RAHINI_URL || 'https://rahini-api.onrender.com/').toString();
const ORIGIN = new URL(START_URL).origin;
const PARTITION = 'persist:rahini';
let win = null;

const sameOrigin = (url) => { try { return new URL(url).origin === ORIGIN; } catch { return false; } };

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 420,
    minHeight: 600,
    title: TITLE,
    icon: ICON,
    backgroundColor: '#F6F8F7',
    autoHideMenuBar: true,
    show: false,
    webPreferences: { partition: PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true }
  });
  win.once('ready-to-show', () => win.show());

  // Stay on the college's site; anything else opens in the normal browser.
  win.webContents.on('will-navigate', (e, url) => {
    if (!sameOrigin(url) && !url.startsWith('file://')) { e.preventDefault(); shell.openExternal(url); }
  });
  // Exports and the print view open in their own window (downloads go to a Save dialog).
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (sameOrigin(url)) {
      return { action: 'allow', overrideBrowserWindowOptions: { width: 1000, height: 800, autoHideMenuBar: true, icon: ICON,
        webPreferences: { partition: PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true } } };
    }
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // The free server can take up to a minute to wake; show a friendly page if it cannot be reached.
  win.webContents.on('did-fail-load', (e, code, desc, url, isMainFrame) => {
    if (isMainFrame && code !== -3) win.loadFile(path.join(__dirname, 'offline.html'), { query: { url: START_URL } });
  });
  win.loadURL(START_URL);
}

app.setAppUserModelId(IS_ADMIN ? 'com.rahiniedu.desktop.admin' : 'com.rahiniedu.desktop');
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

app.whenReady().then(() => {
  const ses = session.fromPartition(PARTITION);
  // No camera, microphone, location or notifications are needed.
  ses.setPermissionRequestHandler((wc, permission, cb) => cb(permission === 'clipboard-sanitized-write'));
  ses.on('will-download', (event, item, wc) => {
    const file = dialog.showSaveDialogSync(win, { defaultPath: path.join(app.getPath('downloads'), item.getFilename()) });
    if (!file) { item.cancel(); } else item.setSavePath(file);
    item.once('done', (e, state) => {
      const owner = BrowserWindow.fromWebContents(wc);
      if (owner && owner !== win && !owner.isDestroyed()) owner.close();
      if (state === 'completed' && file) shell.showItemInFolder(file);
    });
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Portal', submenu: [
      { label: 'Home', accelerator: 'Alt+Home', click: () => win && win.loadURL(START_URL) },
      { role: 'reload' }, { type: 'separator' },
      { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { role: 'togglefullscreen' }, { type: 'separator' },
      { role: 'quit' }
    ] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] }
  ]));
  createWindow();
});
app.on('window-all-closed', () => app.quit());
