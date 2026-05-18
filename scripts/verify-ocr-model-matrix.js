const fs = require('node:fs');
const path = require('node:path');
const capabilities = require('../out/main/ocr-capabilities.json');

const expectedIds = ['paddle-ppocrv5', 'kraken-htr', 'cnocr-doc', 'tesseract5'];
const legacyIds = ['umi-paddle', 'paddle-suite', 'rapidocr-onnx', 'paddleocr-vl'];
const manifestScript = fs.readFileSync(path.join(__dirname, 'write-update-manifest.js'), 'utf8');
const rendererSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'renderer.ts'), 'utf8');
const packageJson = require('../package.json');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function allUrls(value, output = []) {
  if (!value) return output;
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value)) output.push(value);
    return output;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => allUrls(item, output));
    return output;
  }
  if (typeof value === 'object') {
    Object.values(value).forEach((item) => allUrls(item, output));
  }
  return output;
}

const ids = capabilities.map((item) => item.id);
assert(ids.length === expectedIds.length, 'OCR capability count changed');
assert(expectedIds.every((id) => ids.includes(id)), 'OCR capability ids do not match the selected four-model set');
assert(legacyIds.every((id) => !ids.includes(id)), 'legacy OCR model id leaked into capability list');

for (const capability of capabilities) {
  assert(capability.engine === 'python', `${capability.id} must use the managed Python/archive runtime`);
  assert(capability.installMode === 'python', `${capability.id} must be installable without a GUI installer`);
  assert(capability.trainable === true, `${capability.id} must be selectable as a training base`);
  assert(capability.version === packageJson.version, `${capability.id} version must match app version`);
  assert(Array.isArray(capability.pythonPackages) && capability.pythonPackages.length > 0, `${capability.id} must declare Python packages`);
  assert(Array.isArray(capability.profiles) && capability.profiles.length >= 3, `${capability.id} must expose three run profiles`);

  const modes = new Set(capability.profiles.map((profile) => profile.mode));
  assert(modes.has('efficiency'), `${capability.id} missing efficiency profile`);
  assert(modes.has('balanced'), `${capability.id} missing balanced profile`);
  assert(modes.has('precision'), `${capability.id} missing precision profile`);

  for (const profile of capability.profiles) {
    assert(profile.id && profile.name, `${capability.id} profile missing id/name`);
    assert(typeof profile.dpi === 'number' && profile.dpi >= 180, `${capability.id} ${profile.id} has invalid dpi`);
  }

  const urls = allUrls(capability);
  assert(urls.every((url) => !/\.exe(?:$|[?#])/i.test(url)), `${capability.id} uses a GUI installer style .exe download`);
  assert(manifestScript.includes(`id: '${capability.id}'`) || manifestScript.includes(`id: "${capability.id}"`), `${capability.id} missing update manifest asset`);
}

const tesseract = capabilities.find((item) => item.id === 'tesseract5');
assert(tesseract, 'tesseract5 missing');
assert(Array.isArray(tesseract.msysPackages) && tesseract.msysPackages.length >= 40, 'tesseract5 must use archived MSYS2 runtime packages');
assert(Array.isArray(tesseract.msysMirrorBases) && tesseract.msysMirrorBases.some((url) => url.includes('tuna.tsinghua.edu.cn')), 'tesseract5 missing domestic mirror fallback');
assert((tesseract.requiredFiles || []).includes('mingw64/bin/tesseract.exe'), 'tesseract5 required executable missing');
assert(!/short:\s*'\?{2,}/.test(rendererSource), 'renderer OCR model short descriptions are corrupted');
assert(!/best:\s*'\?{2,}/.test(rendererSource), 'renderer OCR model best-fit descriptions are corrupted');
assert(!rendererSource.includes('避免：'), 'OCR model introductions must not use avoid-style copy');

console.log(JSON.stringify({ ok: true, ids }));
