'use strict';
/**
 * package.json's settings, commands and menus are written from src/platform/settings.js and commands.js - the one list each. With --check, nothing is written: it fails
 * when package.json and the list differ, so CI catches a setting added in one place only.
 *   node scripts/manifest.js [--check]
 */
const fs = require('fs'), path = require('path');
const root = path.resolve(__dirname, '..');
const file = path.join(root, 'package.json');
const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
const want = require(path.join(root, 'src', 'platform', 'settings.js')).manifest();
const { COMMANDS, MENUS } = require(path.join(root, 'src', 'platform', 'commands.js'));
const same = JSON.stringify(pkg.contributes.configuration) === JSON.stringify(want) &&
  JSON.stringify(pkg.contributes.commands) === JSON.stringify(COMMANDS) && JSON.stringify(pkg.contributes.menus) === JSON.stringify(MENUS);
if (process.argv.includes('--check')) {
  if (!same) { console.error('package.json\u2019s settings, commands or menus differ from src/platform/ - run npm run manifest'); process.exit(1); }
  console.log('manifest: package.json matches src/platform/ - ' + want.reduce((n, g) => n + Object.keys(g.properties).length, 0) + ' settings, ' + COMMANDS.length + ' commands');
} else {
  pkg.contributes.configuration = want;
  pkg.contributes.commands = COMMANDS;
  pkg.contributes.menus = MENUS;
  fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
  console.log('package.json settings, commands and menus written from src/platform/');
}
