// app.json describes the student app. APP_VARIANT=admin turns it into the
// separate management app: own name, icon and package, so both can be installed
// on one phone. Set EXPO_PUBLIC_APP_VARIANT to the same value for the bundle.
module.exports = ({ config }) => {
  if (process.env.APP_VARIANT !== 'admin') return config;
  return {
    ...config,
    name: 'Rahini Admin',
    scheme: 'rahiniadmin',
    icon: './assets/icon-admin.png',
    ios: { ...config.ios, bundleIdentifier: 'com.rahiniedu.admin' },
    android: {
      ...config.android,
      package: 'com.rahiniedu.admin',
      adaptiveIcon: { foregroundImage: './assets/adaptive-icon-admin.png', backgroundColor: '#0F5C63' }
    }
  };
};
