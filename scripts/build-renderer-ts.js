const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const sourceRendererDir = path.join(root, 'src', 'renderer');
const outputRendererDir = path.join(root, 'out', 'renderer');
const files = [
  path.join(sourceRendererDir, 'renderer.ts'),
  path.join(sourceRendererDir, 'training-window.ts')
];

fs.mkdirSync(outputRendererDir, { recursive: true });

for (const fileName of fs.readdirSync(sourceRendererDir)) {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.html' || ext === '.css') {
    fs.copyFileSync(path.join(sourceRendererDir, fileName), path.join(outputRendererDir, fileName));
  }
}

for (const filePath of files) {
  const source = fs.readFileSync(filePath, 'utf8');
  const result = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.None,
      ignoreDeprecations: '6.0',
      removeComments: false
    },
    fileName: filePath,
    reportDiagnostics: true
  });
  const diagnostics = result.diagnostics || [];
  const blocking = diagnostics.filter((item) => item.category === ts.DiagnosticCategory.Error);
  if (blocking.length) {
    const host = {
      getCanonicalFileName: (name) => name,
      getCurrentDirectory: () => root,
      getNewLine: () => '\n'
    };
    throw new Error(ts.formatDiagnosticsWithColorAndContext(blocking, host));
  }
  const outputPath = path.join(outputRendererDir, path.basename(filePath).replace(/\.ts$/, '.js'));
  fs.writeFileSync(outputPath, result.outputText, 'utf8');
}
