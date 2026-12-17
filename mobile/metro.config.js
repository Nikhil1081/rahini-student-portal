// Metro bundler settings. inlineRequires delays running a module's code until it
// is first used, which shortens app start-up on low-end Android phones.
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
config.transformer.getTransformOptions = async () => ({
  transform: { experimentalImportSupport: false, inlineRequires: true }
});
module.exports = config;
