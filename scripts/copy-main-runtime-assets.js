const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const sourceMainDir = path.join(root, 'src', 'main');
const outputMainDir = path.join(root, 'out', 'main');

fs.mkdirSync(outputMainDir, { recursive: true });

for (const fileName of fs.readdirSync(sourceMainDir)) {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.json' || ext === '.py') {
    fs.copyFileSync(path.join(sourceMainDir, fileName), path.join(outputMainDir, fileName));
  }
}
