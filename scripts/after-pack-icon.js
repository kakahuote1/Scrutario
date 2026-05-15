const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

exports.default = async function afterPackIcon(context) {
  if (context.electronPlatformName !== 'win32') return;

  const projectDir = context.packager.projectDir;
  const iconPath = path.join(projectDir, 'build', 'icon.ico');
  const rceditPath = path.join(projectDir, 'build', 'rcedit-x64.exe');
  if (!fs.existsSync(iconPath)) {
    throw new Error(`Scrutario icon not found: ${iconPath}`);
  }
  if (!fs.existsSync(rceditPath)) {
    throw new Error(`rcedit build helper not found: ${rceditPath}`);
  }

  const productFilename = context.packager.appInfo.productFilename || context.packager.appInfo.productName || 'Scrutario';
  const exePath = path.join(context.appOutDir, `${productFilename}.exe`);
  if (!fs.existsSync(exePath)) {
    throw new Error(`Packed Scrutario executable not found: ${exePath}`);
  }

  execFileSync(rceditPath, [
    exePath,
    '--set-icon',
    iconPath,
    '--set-version-string',
    'ProductName',
    'Scrutario',
    '--set-version-string',
    'FileDescription',
    'Scrutario'
  ], { stdio: 'inherit' });
};
