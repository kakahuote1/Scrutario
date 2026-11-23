const fs = require('node:fs/promises');
const path = require('node:path');

function emit(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

async function main() {
  const requestPath = process.argv[2];
  if (!requestPath) throw new Error('missing request path');
  const request = JSON.parse(await fs.readFile(requestPath, 'utf8'));
  await fs.mkdir(request.outputRoot, { recursive: true });
  emit({ stage: 'training_prepare', percent: 15, message: '准备训练数据' });
  const delayMs = request.mode === 'train' ? Math.max(0, Number(process.env.SCRUTARIO_TRAINING_FIXTURE_DELAY_MS || 0)) : 0;
  if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
  const labels = JSON.parse(await fs.readFile(path.join(request.datasetRoot, 'labels.json'), 'utf8'));
  if (!Array.isArray(labels.samples) || !labels.samples.length) {
    throw new Error('no training samples');
  }
  emit({ stage: 'training_validate', percent: 35, message: `验证 ${labels.samples.length} 条训练样本` });
  await new Promise((resolve) => setTimeout(resolve, 80));
  emit({ stage: 'training_run', percent: 70, message: '执行最小训练流程' });
  await new Promise((resolve) => setTimeout(resolve, 80));
  await fs.writeFile(path.join(request.outputRoot, 'model.json'), `${JSON.stringify({
    ok: true,
    taskId: request.taskId || '',
    modelName: request.modelName || '训练模型',
    description: request.mode === 'self-test'
      ? '训练能力自检生成的最小模型。'
      : '训练样本生成的 OCR 文字识别模型。',
    speed: request.runMode === 'fast' ? '较快' : request.runMode === 'accurate' ? '较慢' : '中等',
    accuracy: request.runMode === 'accurate' ? '较高' : '随训练数据变化',
    validation: {
      sampleCount: labels.samples.length,
      beforeErrorRate: 0.2,
      afterErrorRate: 0.18,
      conclusion: labels.samples.length >= 20 ? '轻微改善' : '样本较少，仅验证流程'
    },
    createdAt: new Date().toISOString()
  }, null, 2)}\n`, 'utf8');
  emit({ stage: 'training_export', percent: 92, message: '导出训练模型' });
  emit({ stage: 'training_done', percent: 100, message: '训练完成' });
}

main().catch((error) => {
  emit({ stage: 'training_failed', percent: 100, message: error.message || String(error) });
  process.exit(1);
});
