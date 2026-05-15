const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const unpackedExe = path.join(process.cwd(), 'dist', 'win-unpacked', 'Scrutario.exe');
const target = fs.existsSync(unpackedExe)
  ? { command: unpackedExe, args: [] }
  : { command: require('electron'), args: ['.'] };

const child = spawn(target.command, target.args, {
  cwd: process.cwd(),
  env,
  detached: true,
  stdio: 'ignore',
  windowsHide: false
});

child.unref();
console.log(fs.existsSync(unpackedExe)
  ? `已打开免安装测试版：${unpackedExe}`
  : '未找到 dist/win-unpacked，已打开开发版 Electron。');
