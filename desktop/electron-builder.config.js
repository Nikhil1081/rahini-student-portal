// APP_VARIANT=admin builds "Rahini Admin"; otherwise "Rahini Student Portal".
// Different app ids and names, so both can be installed side by side.
const admin = process.env.APP_VARIANT === 'admin';
const name = admin ? 'Rahini Admin' : 'Rahini Student Portal';
const file = admin ? 'Rahini-Admin' : 'Rahini-Student-Portal';
module.exports = {
  appId: admin ? 'com.rahiniedu.desktop.admin' : 'com.rahiniedu.desktop',
  productName: name,
  copyright: 'Rahini Paramedical College',
  extraMetadata: { name: admin ? 'rahini-admin-desktop' : 'rahini-portal-desktop', productName: name, rahiniApp: admin ? 'admin' : 'student' },
  files: ['main.js', 'offline.html', 'package.json', admin ? 'build/icon-admin.png' : 'build/icon.png'],
  directories: { output: 'dist', buildResources: 'build' },
  win: { icon: admin ? 'build/icon-admin.ico' : 'build/icon.ico' },
  portable: { artifactName: `${file}-portable.exe` },
  nsis: {
    artifactName: `${file}-setup.exe`,
    oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true, shortcutName: name
  }
};
