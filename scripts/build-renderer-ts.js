const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const files = [
  path.join(root, 'src', 'renderer', 'renderer.ts'),
  path.join(root, 'src', 'renderer', 'training-window.ts')
];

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
  fs.writeFileSync(filePath.replace(/\.ts$/, '.js'), result.outputText, 'utf8');
}
