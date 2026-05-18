const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { TrainingManager } = require('../out/main/training');

const root = path.resolve('tmp', 'kraken-finetune-smoke');
const reportPath = path.join(root, 'report.json');
const krakenPackageDir = path.resolve('tmp', 'default_package_export_user_data', 'pkg', 'ocr', 'kraken-htr');
const pythonPath = path.join(krakenPackageDir, '.venv', 'Scripts', 'python.exe');
const ketosPath = path.join(krakenPackageDir, '.venv', 'Scripts', 'ketos.exe');
const baseModelPath = path.join(krakenPackageDir, 'models', 'catmus-medieval.mlmodel');

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      ...options,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error((stderr || stdout || `exit ${code}`).slice(0, 4000)));
    });
  });
}

async function waitForTask(manager, taskId, timeoutMs = 240000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const task = (await manager.listTasks()).find((item) => item.id === taskId);
    if (task && !['running', 'cancel_requested'].includes(task.status)) return task;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('kraken fine-tune task timed out');
}

async function createImages(targetDir) {
  await fs.mkdir(targetDir, { recursive: true });
  const code = `
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
out = Path(r"${targetDir.replace(/\\/g, '\\\\')}")
out.mkdir(parents=True, exist_ok=True)
font = ImageFont.load_default()
for idx in range(6):
    im = Image.new("RGB", (220, 48), "white")
    draw = ImageDraw.Draw(im)
    draw.text((16, 15), f"kraken {idx}", fill="black", font=font)
    im.save(out / f"sample_{idx}.png")
`;
  await run(pythonPath, ['-c', code], { timeoutMs: 30000 });
}

async function main() {
  for (const required of [krakenPackageDir, pythonPath, ketosPath, baseModelPath]) {
    if (!fsSync.existsSync(required)) {
      throw new Error(`missing Kraken smoke dependency: ${required}`);
    }
  }
  await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  await fs.mkdir(root, { recursive: true });
  const manager = new TrainingManager(path.join(root, 'userData'), {
    bundledPackageDir: path.resolve('assets', 'default-training-package'),
    installBundledPackage: true
  });
  await manager.init();
  await manager.selfTest(() => {});
  const dataset = await manager.createDataset('Kraken fine-tune smoke');
  const imageDir = path.join(root, 'images');
  await createImages(imageDir);
  let current = dataset;
  for (let index = 0; index < 6; index += 1) {
    const imagePath = path.join(imageDir, `sample_${index}.png`);
    const imageDataUrl = `data:image/png;base64,${(await fs.readFile(imagePath)).toString('base64')}`;
    current = await manager.upsertSample(current.id, {
      imageDataUrl,
      text: `kraken ${index}`,
      layoutHint: 'single-line',
      direction: 'horizontal-ltr'
    });
  }
  const progress = [];
  const task = await manager.startTraining({
    datasetId: current.id,
    trainingKind: 'kraken-finetune',
    modelName: 'Kraken fine-tune smoke model',
    baseModelId: 'kraken-htr',
    action: 'replace',
    krakenPackageDir,
    krakenPythonPath: pythonPath,
    krakenKetosPath: ketosPath,
    krakenBaseModelPath: baseModelPath,
    krakenEpochs: 1
  }, (payload) => progress.push(payload));
  const completed = await waitForTask(manager, task.id);
  const models = await manager.listModels();
  const model = models.find((item) => item.trainingKind === 'kraken-finetune' || item.modelKind === 'fine-tune');
  const modelFile = model ? path.join(manager.modelDir, model.id, 'payload', 'model.mlmodel') : '';
  const modelStat = modelFile ? await fs.stat(modelFile).catch(() => null) : null;
  const output = {
    ok: Boolean(completed.status === 'succeeded' && model && modelStat?.size > 1024),
    taskStatus: completed.status,
    modelId: model?.id || '',
    modelKind: model?.modelKind || '',
    trainingKind: model?.trainingKind || '',
    modelFileSize: modelStat?.size || 0,
    progressStages: [...new Set(progress.map((item) => item.stage).filter(Boolean))]
  };
  await fs.writeFile(reportPath, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
  if (!output.ok) {
    console.error(JSON.stringify(output, null, 2));
    process.exit(1);
  }
  console.log(JSON.stringify(output, null, 2));
}

main().catch(async (error) => {
  await fs.mkdir(root, { recursive: true }).catch(() => {});
  await fs.writeFile(reportPath, `${JSON.stringify({ ok: false, error: error.message }, null, 2)}\n`, 'utf8').catch(() => {});
  console.error(error);
  process.exit(1);
});
