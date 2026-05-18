const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { TrainingManager } = require('../out/main/training');

const root = path.resolve('tmp', 'tesseract-finetune-smoke');
const reportPath = path.join(root, 'report.json');
const tesseractPackageDir = path.resolve('tmp', 'default_package_export_user_data', 'pkg', 'ocr', 'tesseract5');
const pythonPath = path.join(tesseractPackageDir, '.venv', 'Scripts', 'python.exe');
const tesseractPath = path.join(tesseractPackageDir, 'mingw64', 'bin', 'tesseract.exe');
const lstmtrainingPath = path.join(tesseractPackageDir, 'mingw64', 'bin', 'lstmtraining.exe');
const combinePath = path.join(tesseractPackageDir, 'mingw64', 'bin', 'combine_tessdata.exe');
const engTrainedData = path.join(tesseractPackageDir, 'mingw64', 'share', 'tessdata', 'eng.traineddata');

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
  throw new Error('tesseract fine-tune task timed out');
}

async function hashFile(filePath) {
  const hash = crypto.createHash('sha256');
  const handle = await fs.open(filePath, 'r');
  try {
    for await (const chunk of handle.createReadStream()) hash.update(chunk);
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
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
    im = Image.new("RGB", (260, 54), "white")
    draw = ImageDraw.Draw(im)
    draw.text((18, 18), f"sample {idx}", fill="black", font=font)
    im.save(out / f"sample_{idx}.png")
`;
  await run(pythonPath, ['-c', code], { timeoutMs: 30000 });
}

async function main() {
  for (const required of [tesseractPackageDir, pythonPath, tesseractPath, lstmtrainingPath, combinePath, engTrainedData]) {
    if (!fsSync.existsSync(required)) {
      throw new Error(`missing Tesseract smoke dependency: ${required}`);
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
  const dataset = await manager.createDataset('Tesseract fine-tune smoke');
  const imageDir = path.join(root, 'images');
  await createImages(imageDir);
  let current = dataset;
  for (let index = 0; index < 6; index += 1) {
    const imagePath = path.join(imageDir, `sample_${index}.png`);
    const imageDataUrl = `data:image/png;base64,${(await fs.readFile(imagePath)).toString('base64')}`;
    current = await manager.upsertSample(current.id, {
      imageDataUrl,
      text: `sample ${index}`,
      layoutHint: 'single-line',
      direction: 'horizontal-ltr'
    });
  }
  const progress = [];
  const task = await manager.startTraining({
    datasetId: current.id,
    trainingKind: 'tesseract-finetune',
    modelName: 'Tesseract fine-tune smoke model',
    baseModelId: 'tesseract5',
    action: 'replace',
    tesseractPackageDir,
    tesseractPythonPath: pythonPath,
    tesseractPath,
    tesseractLstmtrainingPath: lstmtrainingPath,
    tesseractCombinePath: combinePath,
    tesseractBaseLang: 'eng',
    tesseractMaxIterations: 3
  }, (payload) => progress.push(payload));
  const completed = await waitForTask(manager, task.id);
  const models = await manager.listModels();
  const model = models.find((item) => item.trainingKind === 'tesseract-finetune' || item.profilePatch?.trainedModelType === 'tesseract-finetune');
  const lang = model?.profilePatch?.languages || '';
  const trainedData = model ? path.join(manager.modelDir, model.id, 'payload', 'tessdata', `${lang}.traineddata`) : '';
  const trainedStat = trainedData ? await fs.stat(trainedData).catch(() => null) : null;
  const options = model
    ? await manager.resolveTrainedOcrProfileOptions(`trained_${model.id}`, '', 'balanced', {
      getInstalledInfo: async () => ({ installed: true, canActivate: true }),
      resolveProfileOptions: () => ({
        packageId: 'tesseract5',
        packageName: 'Tesseract 5',
        profileId: 'tesseract-balanced',
        profileName: 'Tesseract balanced',
        profile: { tessdataDir: 'mingw64/share/tessdata', languages: 'eng', psm: 7, oem: 1 }
      })
    })
    : null;
  const customTessdataDir = options?.profile?.tessdataDir || '';
  const ocrRun = trainedStat
    ? await run(tesseractPath, [
      path.join(imageDir, 'sample_0.png'),
      'stdout',
      '--tessdata-dir', customTessdataDir,
      '-l', lang,
      '--psm', '7'
    ], {
      timeoutMs: 30000,
      env: {
        ...process.env,
        PATH: [path.dirname(tesseractPath), process.env.PATH || ''].filter(Boolean).join(path.delimiter),
        TESSDATA_PREFIX: customTessdataDir
      }
    })
    : { stdout: '', stderr: '' };
  const trainedHash = trainedStat ? await hashFile(trainedData) : '';
  const baseHash = await hashFile(engTrainedData);
  const output = {
    ok: Boolean(
      completed.status === 'succeeded'
      && model
      && model.modelKind === 'fine-tune'
      && model.basePackageId === 'tesseract5'
      && trainedStat?.size > 1024
      && trainedHash !== baseHash
      && customTessdataDir
    ),
    taskStatus: completed.status,
    modelId: model?.id || '',
    modelKind: model?.modelKind || '',
    trainingKind: model?.trainingKind || '',
    language: lang,
    trainedDataSize: trainedStat?.size || 0,
    ocrStdoutPreview: ocrRun.stdout.trim().slice(0, 80),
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
