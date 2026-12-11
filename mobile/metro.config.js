const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const prepSrc = path.resolve(projectRoot, '../tools/prep/src');

const config = getDefaultConfig(projectRoot);

config.watchFolders = [prepSrc];
config.resolver.nodeModulesPaths = [path.resolve(projectRoot, 'node_modules')];

module.exports = config;
