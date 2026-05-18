const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { TrainingManager } = require('../out/main/training');
const { getSevenZipPath } = require('../out/main/ocr-packages');

const root = path.resolve('tmp', 'training-smoke');
const packagePath = path.join(root, 'fixture.strain');
const reportPath = path.join(root, 'report.json');

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(stderr || stdout || `exit ${code}`));
    });
  });
}

async function createOfflinePackage() {
  const staging = path.join(root, 'package-staging');
  const payload = path.join(staging, 'p');
  await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
  await fs.mkdir(payload, { recursive: true });
  await fs.copyFile(path.resolve('scripts', 'fixtures', 'training-package', 'train-runner.js'), path.join(payload, 'train-runner.js'));
  await fs.writeFile(path.join(payload, 'manifest.json'), `${JSON.stringify({
    id: 'scrutario-ocr-training',
    name: 'PaddleOCR 文字识别训练环境测试包',
    createdAt: new Date().toISOString()
  }, null, 2)}\n`, 'utf8');
  await fs.writeFile(path.join(staging, 'm.json'), `${JSON.stringify({
    format: 'scrutario.train',
    version: 1,
    packageId: 'scrutario-ocr-training',
    packageName: 'PaddleOCR 文字识别训练环境测试包',
    exportedAt: new Date().toISOString()
  }, null, 2)}\n`, 'utf8');
  const sevenZip = getSevenZipPath();
  await fs.rm(packagePath, { force: true }).catch(() => {});
  await run(sevenZip, ['a', '-t7z', '-mx=5', '-mmt=1', '-y', packagePath, 'm.json', 'p'], { cwd: staging });
  return packagePath;
}

async function waitForTask(manager, taskId, timeoutMs = 6000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const tasks = await manager.listTasks();
    const task = tasks.find((item) => item.id === taskId);
    if (task && !['running', 'cancel_requested'].includes(task.status)) return task;
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error('training task timed out');
}

async function main() {
  await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  await fs.mkdir(root, { recursive: true });
  const userData = path.join(root, 'userData');
  const manager = new TrainingManager(userData);
  await manager.init();
  await createOfflinePackage();

  const progress = [];
  process.env.SCRUTARIO_TRAINING_PACKAGE_CN_URL = packagePath;
  await manager.installTrainingPackage((payload) => progress.push(payload));
  await manager.selfTest((payload) => progress.push(payload));
  const packages = await manager.listTrainingPackages();
  const dataset = await manager.createDataset('烟测训练集');
  const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lZl2qQAAAABJRU5ErkJggg==';
  let current = dataset;
  for (let index = 0; index < 3; index += 1) {
    current = await manager.upsertSample(current.id, {
      imageDataUrl: dataUrl,
      text: `古${index}`,
      layoutHint: 'single-line',
      direction: 'horizontal-ltr-ttb',
      originalOcrText: `误${index}`,
      source: {
        title: '烟测',
        pageNumber: index + 1,
        zoom: 1.2,
        rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.08 },
        pixelRect: { x: 10, y: 20, width: 300, height: 80, source: 'test' }
      }
    });
  }
  const smallTask = await manager.startTraining({
    datasetId: current.id,
    modelName: '烟测小样本模型',
    baseModelId: 'paddle-ppocrv5',
    action: 'replace'
  }, (payload) => progress.push(payload));
  const completedSmall = await waitForTask(manager, smallTask.id);
  const smallCapabilities = await manager.listOcrCapabilities(async () => ({ installed: true, canActivate: true }));
  const afterSmallDataset = await manager.getDataset(current.id);

  for (let index = 3; index < 20; index += 1) {
    current = await manager.upsertSample(current.id, {
      imageDataUrl: dataUrl,
      text: `古${index}`,
      layoutHint: 'single-line',
      direction: 'horizontal-ltr-ttb',
      originalOcrText: `误${index}`,
      source: {
        title: '烟测',
        pageNumber: index + 1,
        zoom: 1,
        rect: { x: 0.12, y: 0.18, width: 0.28, height: 0.07 }
      }
    });
  }

  const task = await manager.startTraining({
    datasetId: current.id,
    modelName: '烟测训练模型',
    baseModelId: 'paddle-ppocrv5',
    action: 'replace'
  }, (payload) => progress.push(payload));
  const completed = await waitForTask(manager, task.id);
  const baseModelIds = ['paddle-ppocrv5', 'kraken-htr', 'cnocr-doc', 'tesseract5'];
  const baseTrainingResults = [];
  for (const baseModelId of baseModelIds) {
    const baseTask = await manager.startTraining({
      datasetId: current.id,
      modelName: `matrix-${baseModelId}`,
      baseModelId,
      action: 'new'
    }, (payload) => progress.push(payload));
    const baseResult = await waitForTask(manager, baseTask.id);
    baseTrainingResults.push({ baseModelId, status: baseResult.status });
  }
  const models = await manager.listModels();
  const backups = await manager.listBackups();
  const trainedCapabilities = await manager.listOcrCapabilities(async () => ({ installed: true, canActivate: true }));
  const usableModel = models.find((item) => item.availableInOcr !== false);
  const enabledModel = await manager.enableModelForOcr(usableModel.id);
  const updatedModel = await manager.updateModel(usableModel.id, {
    name: '烟测更新模型',
    description: '烟测能力说明',
    applicableTo: '烟测资料',
    notes: '烟测备注'
  });
  const duplicatedModel = await manager.duplicateModel(usableModel.id, 'backup');
  const modelsAfterDuplicate = await manager.listModels();
  const manualBackupId = await manager.backupModel(usableModel.id, 'manual');
  const manualBackups = await manager.listBackups();
  const replacement = await manager.resolveReplacementForBasePackage('paddle-ppocrv5', 'balanced', {
    getInstalledInfo: async () => ({ installed: true, canActivate: true }),
    resolveProfileOptions: () => ({
      packageId: 'paddle-ppocrv5',
      packageName: 'PaddleOCR 顶级套件',
      profileId: 'ppocrv5-server',
      profileName: 'PP-OCRv5 Server 高精度',
      maxSideLen: 1600,
      profile: {}
    })
  });
  await manager.restoreBackup(backups[0].id);
  const modelExportPath = path.join(root, 'trained-model.smodel');
  await manager.exportTrainedModel(usableModel.id, modelExportPath, (payload) => progress.push(payload));
  await manager.removeTrainedModel(usableModel.id);
  await manager.restoreBackup(manualBackupId);
  await manager.importTrainedModel(modelExportPath, (payload) => progress.push(payload));
  const importedModels = await manager.listModels();
  const importedCapabilities = await manager.listOcrCapabilities(async () => ({ installed: true, canActivate: true }));
  const resolvedTrained = await manager.resolveTrainedOcrProfileOptions(importedCapabilities[0].id, '', 'balanced', {
    getInstalledInfo: async () => ({ installed: true, canActivate: true }),
    resolveProfileOptions: () => ({
      packageId: 'paddle-ppocrv5',
      packageName: 'PaddleOCR 顶级套件',
      profileId: 'ppocrv5-server',
      profileName: 'PP-OCRv5 Server 高精度',
      maxSideLen: 1600,
      profile: {}
    })
  });

  process.env.SCRUTARIO_TRAINING_FIXTURE_DELAY_MS = '1200';
  const cancelTask = await manager.startTraining({
    datasetId: current.id,
    modelName: '烟测取消模型',
    baseModelId: 'paddle-ppocrv5',
    mode: 'fast',
    action: 'new'
  }, (payload) => progress.push(payload));
  await new Promise((resolve) => setTimeout(resolve, 120));
  await manager.cancelTraining();
  const cancelled = await waitForTask(manager, cancelTask.id, 5000);
  delete process.env.SCRUTARIO_TRAINING_FIXTURE_DELAY_MS;

  const output = {
    ok: Boolean(
      completedSmall.status === 'succeeded'
      && smallCapabilities.length === 0
      && afterSmallDataset.samples.every((sample) => sample.trainedTaskIds?.includes(smallTask.id))
      && completed.status === 'succeeded'
      && baseTrainingResults.every((item) => item.status === 'succeeded')
      && importedModels.length > 0
      && cancelled.status === 'cancelled'
      && backups.length > 0
      && enabledModel.loadedInOcr === true
      && updatedModel.name === '烟测更新模型'
      && duplicatedModel.copiedFromModelId === usableModel.id
      && modelsAfterDuplicate.some((item) => item.id === duplicatedModel.id)
      && manualBackups.some((item) => item.id === manualBackupId && item.backupType === 'trained-model')
      && replacement?.trainedModelId
      && importedCapabilities.length >= 1
    ),
    packageVerified: Boolean(packages[0]?.verified),
    datasetSamples: current.samples.length,
    smallTaskStatus: completedSmall.status,
    blockedSmallCapabilities: smallCapabilities.length,
    metadataRecorded: afterSmallDataset.samples.every((sample) => sample.source?.rect && sample.direction && sample.originalOcrText && sample.trainedTaskIds?.includes(smallTask.id)),
    taskStatus: completed.status,
    baseTrainingResults,
    cancelledStatus: cancelled.status,
    modelCount: importedModels.length,
    backupCount: backups.length,
    duplicateModelId: duplicatedModel.id,
    manualBackupCount: manualBackups.length,
    trainedCapabilityCount: importedCapabilities.length,
    resolvedTrainedPackageId: resolvedTrained.packageId,
    progressStages: progress.map((item) => item.stage).filter(Boolean)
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
