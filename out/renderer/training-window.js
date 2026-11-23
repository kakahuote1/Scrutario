"use strict";
const initialTheme = localStorage.getItem('scrutario.theme') === 'dark' ? 'dark' : 'light';
document.documentElement.classList.toggle('theme-dark', initialTheme === 'dark');
document.body.classList.toggle('theme-dark', initialTheme === 'dark');
window.scrutario?.app?.setTheme?.(initialTheme).catch(() => { });
const els = {
    workspace: document.querySelector('#workspace'),
    compactButton: document.querySelector('#compactButton'),
    refreshButton: document.querySelector('#refreshButton'),
    progressPopup: document.querySelector('#progressPopup'),
    progressTitle: document.querySelector('#progressTitle'),
    progressText: document.querySelector('#progressText'),
    progressPercent: document.querySelector('#progressPercent'),
    progressBar: document.querySelector('#progressBar'),
    environmentNotice: document.querySelector('#environmentNotice'),
    installTrainingPackageButton: document.querySelector('#installTrainingPackageButton'),
    importTrainingPackageButton: document.querySelector('#importTrainingPackageButton'),
    selfTestTrainingPackageButton: document.querySelector('#selfTestTrainingPackageButton'),
    sidePanelButtons: [...document.querySelectorAll('[data-side-panel]')],
    submitPages: [...document.querySelectorAll('[data-submit-page]')],
    trainingKindButtons: [...document.querySelectorAll('[data-training-kind]')],
    datasetSelect: document.querySelector('#datasetSelect'),
    datasetName: document.querySelector('#datasetName'),
    newDatasetButton: document.querySelector('#newDatasetButton'),
    saveDatasetButton: document.querySelector('#saveDatasetButton'),
    importDatasetButton: document.querySelector('#importDatasetButton'),
    exportDatasetButton: document.querySelector('#exportDatasetButton'),
    openTrainingFolderButton: document.querySelector('#openTrainingFolderButton'),
    taskStatus: document.querySelector('#taskStatus'),
    sampleCount: document.querySelector('#sampleCount'),
    addSampleButton: document.querySelector('#addSampleButton'),
    sampleList: document.querySelector('#sampleList'),
    modelName: document.querySelector('#modelName'),
    baseModelSelect: document.querySelector('#baseModelSelect'),
    baseModelHint: document.querySelector('#baseModelHint'),
    backupSelectedModelButton: document.querySelector('#backupSelectedModelButton'),
    modelDescription: document.querySelector('#modelDescription'),
    modelApplicableTo: document.querySelector('#modelApplicableTo'),
    modelNotes: document.querySelector('#modelNotes'),
    resultAction: document.querySelector('#resultAction'),
    taskMessage: document.querySelector('#taskMessage'),
    taskPercent: document.querySelector('#taskPercent'),
    taskBar: document.querySelector('#taskBar'),
    submitTrainingButton: document.querySelector('#submitTrainingButton'),
    cancelTrainingButton: document.querySelector('#cancelTrainingButton'),
    importModelButton: document.querySelector('#importModelButton'),
    modelList: document.querySelector('#modelList'),
    backupList: document.querySelector('#backupList'),
    imageMenu: document.querySelector('#imageMenu'),
    toast: document.querySelector('#toast')
};
const state = {
    datasets: [],
    dataset: null,
    packages: [],
    tasks: [],
    models: [],
    backups: [],
    baseModels: [],
    selectedSampleId: null,
    sampleDrafts: new Map(),
    runningTask: null,
    taskProgress: null,
    saveTimers: new Map(),
    menuSampleId: null,
    compact: false,
    trainingKind: localStorage.getItem('scrutario.trainingKind') || 'correction-layer',
    dirty: false,
    allowClose: false
};
function showToast(message) {
    els.toast.textContent = message || '';
    els.toast.hidden = false;
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => {
        els.toast.hidden = true;
    }, 2600);
}
function friendlyError(error, fallback = '操作失败') {
    const raw = String(error?.message || error || '').replace(/^Error invoking remote method '[^']+':\s*/i, '').replace(/^Error:\s*/i, '').trim();
    if (/fetch failed|network|ECONNRESET|ETIMEDOUT|ENOTFOUND/i.test(raw))
        return '网络连接失败，请检查网络后重试';
    if (/ENOENT|no such file/i.test(raw))
        return '缺少必要文件，请使用最新版本或重新导入能力包';
    if (/EACCES|EPERM|Access is denied/i.test(raw))
        return '没有访问权限，请关闭占用文件的程序后重试';
    return raw || fallback;
}
function showError(error, fallback) {
    showToast(friendlyError(error, fallback));
}
async function showAppDialog(options = {}) {
    if (!window.scrutario?.dialogs?.show)
        return { id: options.defaultId || 'ok' };
    try {
        return await window.scrutario.dialogs.show(options);
    }
    catch (error) {
        showError(error, '弹窗打开失败');
        return { id: options.cancelId || 'cancel' };
    }
}
async function confirmAppDialog(message, options = {}) {
    const smokeAutoResolveId = window.__scrutarioSmokeDialogResult || 'ok';
    const result = await showAppDialog({
        title: options.title || '请确认',
        message,
        detail: options.detail || '',
        width: options.width || 520,
        height: options.height || 280,
        cancelId: 'cancel',
        defaultId: 'ok',
        smokeAutoResolveId,
        buttons: [
            { id: 'cancel', label: options.cancelLabel || '取消', role: 'secondary' },
            { id: 'ok', label: options.okLabel || '确定', role: options.danger ? 'danger' : 'primary' }
        ]
    });
    return result?.id === 'ok';
}
function progressPercent(payload = {}) {
    const explicit = Number(payload.percent);
    if (Number.isFinite(explicit))
        return Math.max(0, Math.min(100, Math.round(explicit)));
    const downloaded = Number(payload.downloaded || 0);
    const total = Number(payload.total || 0);
    if (total > 0)
        return Math.max(0, Math.min(100, Math.round((downloaded / total) * 100)));
    if (/done|complete|self_test_done/i.test(String(payload.stage || '')))
        return 100;
    return null;
}
function setProgress(title, message, payload = {}) {
    const percent = progressPercent(payload);
    els.progressTitle.textContent = title || '正在处理';
    els.progressText.textContent = message || payload.message || '请稍候';
    els.progressPercent.textContent = percent === null ? '处理中' : `${percent}%`;
    els.progressBar.style.width = `${percent === null ? 35 : percent}%`;
    els.progressPopup.hidden = false;
    clearTimeout(setProgress.timer);
    if (percent === 100 || payload.done) {
        setProgress.timer = setTimeout(() => {
            els.progressPopup.hidden = true;
        }, 1200);
    }
}
function trainingReady() {
    return (state.packages || []).some((item) => item.installed && item.verified && item.supportsTraining);
}
function normalizeTrainingKind(value) {
    const raw = String(value || '').toLowerCase();
    return ['fine-tune', 'finetune', 'kraken-finetune', 'tesseract-finetune'].includes(raw) ? 'fine-tune' : 'correction-layer';
}
function isFineTuneMode() {
    return normalizeTrainingKind(state.trainingKind) === 'fine-tune';
}
function sampleEligibleForFineTune(sample = {}) {
    if (sample.useForTraining === false)
        return false;
    if (!sample.imageFile || !String(sample.text || '').trim())
        return false;
    const hint = `${sample.layoutHint || ''} ${sample.direction || ''}`.toLowerCase();
    return !/(multi|mixed|page|paragraph|block|多行|多列|混排|整页|段落)/i.test(hint);
}
function setTrainingKind(kind) {
    state.trainingKind = normalizeTrainingKind(kind);
    localStorage.setItem('scrutario.trainingKind', state.trainingKind);
    updateTrainingKindButtons();
    renderBaseModels();
    renderSamples();
    renderModels();
}
function updateTrainingKindButtons() {
    for (const button of els.trainingKindButtons || []) {
        const active = button.dataset.trainingKind === state.trainingKind;
        button.classList.toggle('active', active);
        button.setAttribute('aria-selected', active ? 'true' : 'false');
    }
}
function selectedDatasetId() {
    return state.dataset?.id || els.datasetSelect.value || state.datasets[0]?.id || 'default';
}
function imageSrc(sample) {
    return state.sampleDrafts.get(sample.id)?.imageDataUrl || sample.imageUrl || '';
}
async function refreshAll() {
    const [datasets, packages, tasks, models, backups, baseModels] = await Promise.all([
        window.scrutario.training.datasets.list(),
        window.scrutario.training.packages.list(),
        window.scrutario.training.tasks.list(),
        window.scrutario.training.models.list(),
        window.scrutario.training.backups.list(),
        window.scrutario.ocr.packages.list()
    ]);
    state.datasets = datasets || [];
    state.packages = packages || [];
    state.tasks = tasks || [];
    state.models = models || [];
    state.backups = backups || [];
    state.baseModels = baseModels || [];
    state.runningTask = state.tasks.find((task) => task.status === 'running') || null;
    const datasetId = selectedDatasetId();
    state.dataset = await window.scrutario.training.datasets.get(datasetId);
    if (!state.selectedSampleId)
        state.selectedSampleId = state.dataset.samples?.[0]?.id || null;
    renderAll();
}
function renderAll() {
    updateTrainingKindButtons();
    renderDatasetSelect();
    renderDatasetMeta();
    renderEnvironment();
    renderBaseModels();
    renderSamples();
    renderTask();
    renderModels();
    renderBackups();
    updateDirtyUi();
}
function updateDirtyUi() {
    if (!els.saveDatasetButton)
        return;
    els.saveDatasetButton.classList.toggle('unsaved', state.dirty);
    els.saveDatasetButton.textContent = state.dirty ? '保存训练集 *' : '保存训练集';
}
function renderDatasetSelect() {
    const current = state.dataset?.id || els.datasetSelect.value || state.datasets[0]?.id || 'default';
    els.datasetSelect.replaceChildren();
    for (const dataset of state.datasets) {
        const option = document.createElement('option');
        option.value = dataset.id;
        option.textContent = `${dataset.name || dataset.id}（${dataset.sampleCount || 0} 条）`;
        els.datasetSelect.append(option);
    }
    if ([...els.datasetSelect.options].some((item) => item.value === current)) {
        els.datasetSelect.value = current;
    }
    else if (state.datasets[0]) {
        els.datasetSelect.value = state.datasets[0].id;
    }
}
function renderDatasetMeta() {
    const dataset = state.dataset;
    if (!dataset)
        return;
    els.datasetName.value = dataset.name || '';
    const count = dataset.samples?.length || 0;
    const active = (dataset.samples || []).filter((sample) => sample.useForTraining !== false).length;
    els.sampleCount.textContent = `${count} 条样本 · ${active} 条参与训练`;
    if (!els.modelName.value)
        els.modelName.value = `${dataset.name || '训练'}识别模型`;
    if (!els.modelDescription.value)
        els.modelDescription.value = `${dataset.name || '训练集'}生成的 OCR 文字识别模型`;
    if (!els.modelApplicableTo.value)
        els.modelApplicableTo.value = '同一刻本、同一字体或相似扫描来源';
}
function renderEnvironment() {
    const ready = trainingReady();
    els.environmentNotice.hidden = ready;
    const running = Boolean(state.runningTask);
    els.submitTrainingButton.disabled = running || !ready;
    els.submitTrainingButton.textContent = running ? '训练进行中' : ready ? '提交并后台训练' : '需先准备训练环境';
}
function renderBaseModels() {
    const current = els.baseModelSelect.value || (isFineTuneMode() ? 'kraken-htr' : 'paddle-ppocrv5');
    els.baseModelSelect.replaceChildren();
    const storedModels = isFineTuneMode() ? [] : (state.models || []).map((model) => ({
        id: `trained_${model.id}`,
        name: `${model.name || model.id}（本地训练模型）`
    }));
    const baseModels = (state.baseModels.length
        ? state.baseModels
        : [{ id: isFineTuneMode() ? 'kraken-htr' : 'paddle-ppocrv5', name: isFineTuneMode() ? 'Kraken' : 'PaddleOCR PP-OCRv5' }])
        .filter((model) => model.engine !== 'trained')
        .filter((model) => !isFineTuneMode() || ['kraken-htr', 'tesseract5'].includes(model.id));
    const models = [...baseModels, ...storedModels];
    for (const model of models) {
        const option = document.createElement('option');
        option.value = model.id || model.packageId || 'paddle-ppocrv5';
        option.textContent = isFineTuneMode() && option.value === 'kraken-htr'
            ? 'Kraken'
            : isFineTuneMode() && option.value === 'tesseract5'
                ? 'Tesseract'
                : model.name || model.packageName || option.value;
        els.baseModelSelect.append(option);
    }
    if ([...els.baseModelSelect.options].some((item) => item.value === current))
        els.baseModelSelect.value = current;
    else if (els.baseModelSelect.options[0])
        els.baseModelSelect.value = els.baseModelSelect.options[0].value;
    els.baseModelHint.textContent = isFineTuneMode()
        ? '微调会训练所选模型权重'
        : '校正层会绑定所选 OCR 模型';
}
function renderSamples() {
    const samples = state.dataset?.samples || [];
    els.sampleList.replaceChildren();
    if (!samples.length) {
        const empty = document.createElement('div');
        empty.className = 'operation-log';
        empty.textContent = '还没有训练样本?可新增条目，或在校对页按住截图键框选后在这里按 Ctrl+V';
        els.sampleList.append(empty);
        return;
    }
    const fragment = document.createDocumentFragment();
    samples.forEach((sample, index) => {
        const item = document.createElement('article');
        item.className = `sample-item${state.selectedSampleId === sample.id ? ' active' : ''}`;
        item.dataset.sampleId = sample.id;
        const src = imageSrc(sample);
        item.innerHTML = `
      <div class="sample-image${src ? ' has-image' : ''}" data-role="image"></div>
      <div class="sample-fields">
        <div class="sample-head">
          <strong>样本 ${index + 1}</strong>
          <span class="sample-kind-badge"></span>
          <label class="use-toggle"><input type="checkbox"> 参与训练</label>
        </div>
        <textarea rows="3" placeholder="输入这张截图对应的正确文字，顺序必须和原图一致"></textarea>
        <div class="sample-actions">
          <button type="button" data-action="paste">粘贴截图</button>
          <button type="button" data-action="save">保存</button>
          <button type="button" data-action="delete" class="danger-button">删除</button>
        </div>
      </div>
    `;
        const imageBox = item.querySelector('[data-role="image"]');
        if (src) {
            const img = document.createElement('img');
            img.src = src;
            img.loading = 'lazy';
            img.alt = '训练截图';
            imageBox.append(img);
            imageBox.addEventListener('click', () => previewImage(src));
            imageBox.addEventListener('contextmenu', (event) => openImageMenu(event, sample.id));
        }
        else {
            imageBox.textContent = '选中条目后按 Ctrl+V 粘贴截图';
        }
        item.addEventListener('click', () => selectSample(sample.id));
        const badge = item.querySelector('.sample-kind-badge');
        const fineTuneEligible = sampleEligibleForFineTune(sample);
        badge.className = `sample-kind-badge ${isFineTuneMode() ? (fineTuneEligible ? 'ready' : 'blocked') : ''}`;
        badge.textContent = isFineTuneMode()
            ? (fineTuneEligible ? '可用于微调' : '仅用于校正层')
            : '用于校正层';
        const checkbox = item.querySelector('input[type="checkbox"]');
        checkbox.checked = sample.useForTraining !== false;
        checkbox.addEventListener('change', (event) => {
            event.stopPropagation();
            queueSampleSave(sample.id, { useForTraining: checkbox.checked });
        });
        const textarea = item.querySelector('textarea');
        textarea.value = state.sampleDrafts.get(sample.id)?.text ?? sample.text ?? '';
        textarea.addEventListener('input', () => queueSampleSave(sample.id, { text: textarea.value }));
        item.querySelector('[data-action="paste"]').addEventListener('click', (event) => {
            event.stopPropagation();
            pasteImageToSample(sample.id).catch((error) => showError(error, '粘贴截图失败'));
        });
        item.querySelector('[data-action="save"]').addEventListener('click', (event) => {
            event.stopPropagation();
            saveSample(sample.id).catch((error) => showError(error, '保存样本失败'));
        });
        item.querySelector('[data-action="delete"]').addEventListener('click', (event) => {
            event.stopPropagation();
            deleteSample(sample.id).catch((error) => showError(error, '删除样本失败'));
        });
        fragment.append(item);
    });
    els.sampleList.append(fragment);
}
function formatDuration(seconds) {
    const value = Math.max(0, Math.round(Number(seconds || 0)));
    if (!value)
        return '0 秒';
    const minutes = Math.floor(value / 60);
    const secs = value % 60;
    return minutes ? `${minutes} 分钟 ${secs} 秒` : `${secs} 秒`;
}
function renderTask() {
    const running = state.runningTask;
    const progress = state.taskProgress || running?.progress || {};
    const percent = Number.isFinite(Number(progress.percent)) ? Math.round(progress.percent) : 0;
    const eta = Number(progress.etaSeconds || progress.estimatedSeconds || running?.estimatedSeconds || 0);
    const etaText = running && eta ? ` · 预计剩余 ${formatDuration(eta)}` : '';
    els.taskStatus.textContent = running ? `训练中：${progress.message || running.modelName || running.id}${etaText}` : '训练任务空闲';
    els.taskMessage.textContent = `${progress.message || (running ? '训练进行中' : '等待提交')}${etaText}`;
    els.taskPercent.textContent = `${percent}%`;
    els.taskBar.style.width = `${percent}%`;
    els.cancelTrainingButton.disabled = !running;
}
function formatModelDate(value) {
    if (!value)
        return '未记录';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}
function modelStatusText(model = {}) {
    if (model.availableInOcr === false)
        return '未加入 OCR';
    return model.loadedInOcr ? '已加载到 OCR' : '可加入 OCR';
}
function modelDependencyText(model = {}) {
    const base = model.basePackageId || model.baseModelId || '未记录';
    return model.validation?.conclusion ? `${base}；${model.validation.conclusion}` : base;
}
function modelAction(label, handler, className = '') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = label;
    button.addEventListener('click', handler);
    return button;
}
function renderModels() {
    els.modelList.replaceChildren();
    const visibleModels = (state.models || []).filter((model) => {
        const fineTune = model.modelKind === 'fine-tune' || model.trainingKind === 'kraken-finetune';
        return isFineTuneMode() ? fineTune : !fineTune;
    });
    if (!visibleModels.length) {
        const empty = document.createElement('div');
        empty.className = 'operation-log';
        empty.textContent = isFineTuneMode() ? '暂无微调模型' : '暂无校正层模型';
        els.modelList.append(empty);
        return;
    }
    for (const model of visibleModels) {
        const row = document.createElement('article');
        row.className = 'model-row local-model-card';
        const title = document.createElement('strong');
        title.textContent = model.name || model.id;
        const meta = document.createElement('span');
        meta.textContent = `${model.sampleCount || 0} 条样本 · ${modelStatusText(model)}`;
        const fields = document.createElement('dl');
        fields.className = 'model-fields';
        const items = [
            ['类型', model.modelKind === 'fine-tune' || model.trainingKind === 'kraken-finetune' ? '微调模型' : '校正层模型'],
            ['基底', model.basePackageId || model.baseModelId || '未记录'],
            ['适用', model.applicableTo || '未填写'],
            ['能力', model.description || '未填写'],
            ['来源', model.datasetName || model.datasetId || model.copiedFromModelId || '未记录'],
            ['创建', formatModelDate(model.createdAt)],
            ['状态', modelStatusText(model)],
            ['依赖', modelDependencyText(model)],
            ['备注', model.notes || '未填写']
        ];
        for (const [key, value] of items) {
            const dt = document.createElement('dt');
            dt.textContent = key;
            const dd = document.createElement('dd');
            dd.textContent = value;
            fields.append(dt, dd);
        }
        const actions = document.createElement('div');
        actions.className = 'model-actions';
        actions.append(modelAction('编辑', () => editModel(model.id)), modelAction('加载', () => enableModelForOcr(model.id), 'primary-button'), modelAction('复制', () => duplicateModel(model.id)), modelAction('导出', () => exportModel(model.id)), modelAction('删除', () => removeModel(model.id), 'danger-button'));
        row.append(title, meta, fields, actions);
        els.modelList.append(row);
    }
}
function renderBackups() {
    els.backupList.replaceChildren();
    if (!state.backups.length) {
        const empty = document.createElement('div');
        empty.className = 'operation-log';
        empty.textContent = '暂无模型备份';
        els.backupList.append(empty);
        return;
    }
    for (const backup of state.backups.slice(0, 6)) {
        const row = document.createElement('div');
        row.className = 'model-row';
        row.innerHTML = `<strong></strong><span></span><div class="model-actions"><button type="button">恢复</button></div>`;
        row.querySelector('strong').textContent = backup.modelName || backup.baseModelId || backup.id;
        row.querySelector('span').textContent = backup.createdAt ? new Date(backup.createdAt).toLocaleString() : '';
        row.querySelector('button').addEventListener('click', () => restoreBackup(backup.id));
        els.backupList.append(row);
    }
}
function selectSample(sampleId) {
    state.selectedSampleId = sampleId;
    document.querySelectorAll('.sample-item').forEach((item) => {
        item.classList.toggle('active', item.dataset.sampleId === sampleId);
    });
}
function queueSampleSave(sampleId, patch) {
    state.sampleDrafts.set(sampleId, {
        ...(state.sampleDrafts.get(sampleId) || {}),
        ...patch
    });
    state.dirty = true;
    updateDirtyUi();
    return;
    clearTimeout(state.saveTimers.get(sampleId));
    state.saveTimers.set(sampleId, setTimeout(() => {
        saveSample(sampleId).catch((error) => showError(error, '样本自动保存失败'));
    }, 650));
}
async function saveSample(sampleId) {
    const sample = (state.dataset?.samples || []).find((item) => item.id === sampleId);
    if (!sample)
        return;
    const draft = state.sampleDrafts.get(sampleId) || {};
    state.dataset = await window.scrutario.training.samples.upsert({
        datasetId: selectedDatasetId(),
        sample: { ...sample, ...draft, id: sampleId }
    });
    state.sampleDrafts.delete(sampleId);
    state.dirty = state.sampleDrafts.size > 0;
    showToast('训练样本已保存');
    renderAll();
}
async function saveAllDatasetDrafts() {
    for (const sampleId of [...state.sampleDrafts.keys()]) {
        await saveSample(sampleId);
    }
    state.dataset = await window.scrutario.training.datasets.updateMeta({
        datasetId: selectedDatasetId(),
        name: els.datasetName.value || state.dataset?.name
    });
    state.datasets = await window.scrutario.training.datasets.list();
    state.dirty = false;
    updateDirtyUi();
}
async function deleteSample(sampleId) {
    if (!await confirmAppDialog('确定删除这条训练样本吗？'))
        return;
    state.dataset = await window.scrutario.training.samples.delete({ datasetId: selectedDatasetId(), sampleId });
    state.sampleDrafts.delete(sampleId);
    if (state.selectedSampleId === sampleId)
        state.selectedSampleId = state.dataset.samples?.[0]?.id || null;
    renderAll();
}
async function clearSampleImage(sampleId) {
    state.dataset = await window.scrutario.training.samples.clearImage({ datasetId: selectedDatasetId(), sampleId });
    const draft = state.sampleDrafts.get(sampleId);
    if (draft) {
        delete draft.imageDataUrl;
        state.sampleDrafts.set(sampleId, draft);
    }
    closeImageMenu();
    renderAll();
    showToast('截图已删除');
}
async function addSample(initial = {}) {
    const sample = {
        id: `sample-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
        text: '',
        layoutHint: 'single-line',
        useForTraining: true,
        ...initial
    };
    state.dataset = await window.scrutario.training.samples.upsert({ datasetId: selectedDatasetId(), sample });
    state.selectedSampleId = sample.id;
    renderAll();
    return sample.id;
}
function readClipboardImage(event) {
    const imageItem = [...(event.clipboardData?.items || [])].find((item) => item.type?.startsWith('image/'));
    if (!imageItem)
        return Promise.resolve(null);
    const file = imageItem.getAsFile();
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}
async function pasteImageToSample(sampleId = state.selectedSampleId, explicitImageDataUrl = '', explicitMeta = null) {
    let pending = explicitMeta;
    if (!pending) {
        try {
            pending = await window.scrutario.training.capture.consume();
        }
        catch {
            pending = null;
        }
    }
    const imageDataUrl = explicitImageDataUrl || pending?.imageDataUrl || '';
    if (!imageDataUrl) {
        showToast('剪贴板里没有可粘贴的截图');
        return;
    }
    const targetId = sampleId || await addSample();
    const sample = (state.dataset?.samples || []).find((item) => item.id === targetId);
    if ((sample?.imageUrl || sample?.imageFile) && !await confirmAppDialog('这个条目已有截图，是否覆盖？'))
        return;
    state.sampleDrafts.set(targetId, {
        ...(state.sampleDrafts.get(targetId) || {}),
        imageDataUrl,
        ...(pending || {})
    });
    delete state.sampleDrafts.get(targetId).createdAt;
    await saveSample(targetId);
}
async function handlePaste(event) {
    const imageDataUrl = await readClipboardImage(event);
    if (!imageDataUrl) {
        const pending = await window.scrutario.training.capture.consume().catch(() => null);
        if (!pending?.imageDataUrl)
            return;
        event.preventDefault();
        await pasteImageToSample(state.selectedSampleId, pending.imageDataUrl, pending);
        return;
    }
    event.preventDefault();
    await pasteImageToSample(state.selectedSampleId, imageDataUrl);
}
function previewImage(src) {
    const viewer = window.open('', '_blank', 'width=760,height=560');
    if (!viewer)
        return;
    viewer.document.write(`<!doctype html><title>训练截图</title><style>body{margin:0;background:#111;display:grid;place-items:center;height:100vh}img{max-width:96vw;max-height:96vh}</style><img src="${src}">`);
}
function openImageMenu(event, sampleId) {
    event.preventDefault();
    event.stopPropagation();
    state.menuSampleId = sampleId;
    els.imageMenu.hidden = false;
    const width = els.imageMenu.offsetWidth || 168;
    const height = els.imageMenu.offsetHeight || 80;
    els.imageMenu.style.left = `${Math.min(event.clientX, window.innerWidth - width - 8)}px`;
    els.imageMenu.style.top = `${Math.min(event.clientY, window.innerHeight - height - 8)}px`;
}
function closeImageMenu() {
    els.imageMenu.hidden = true;
    state.menuSampleId = null;
}
async function createDataset() {
    const name = window.prompt('请输入训练集名称', '新训练集');
    if (name === null)
        return;
    state.dataset = await window.scrutario.training.datasets.create(name || '新训练集');
    state.datasets = await window.scrutario.training.datasets.list();
    state.selectedSampleId = state.dataset.samples?.[0]?.id || null;
    renderAll();
}
async function saveDatasetMeta() {
    if (!state.dataset)
        return;
    await saveAllDatasetDrafts();
    renderAll();
    showToast('训练集已保存');
    return;
    state.dataset = await window.scrutario.training.datasets.updateMeta({
        datasetId: state.dataset.id,
        name: els.datasetName.value || state.dataset.name
    });
    state.datasets = await window.scrutario.training.datasets.list();
    renderAll();
    showToast('训练集已保存');
}
async function selectDataset(datasetId) {
    if (state.dirty && !await confirmAppDialog('当前训练集有未保存修改，切换会放弃这些修改?是否继续？'))
        return;
    state.sampleDrafts.clear();
    state.dirty = false;
    state.dataset = await window.scrutario.training.datasets.get(datasetId);
    state.selectedSampleId = state.dataset.samples?.[0]?.id || null;
    renderAll();
}
async function importDataset() {
    setProgress('导入训练集', '正在导入训练集', { percent: 0 });
    const dataset = await window.scrutario.training.datasets.import();
    if (!dataset) {
        setProgress('导入训练集', '已取消导入', { percent: 100, done: true });
        return;
    }
    state.datasets = await window.scrutario.training.datasets.list();
    state.dataset = dataset;
    state.selectedSampleId = dataset.samples?.[0]?.id || null;
    setProgress('导入训练集', '训练集已导入', { percent: 100, done: true });
    renderAll();
}
async function exportDataset() {
    setProgress('导出训练集', '正在导出训练集', { percent: 0 });
    const result = await window.scrutario.training.datasets.export(selectedDatasetId());
    setProgress('导出训练集', result ? '训练集已导出' : '已取消导出', { percent: 100, done: true });
}
async function installPackage() {
    setProgress('训练能力包', '正在下载训练能力包', { percent: 0 });
    state.packages = await window.scrutario.training.packages.install();
    setProgress('训练能力包', '训练能力包已安装', { percent: 100, done: true });
    renderAll();
}
async function importPackage() {
    setProgress('训练能力包', '请选择离线训练能力包', { percent: 0 });
    const result = await window.scrutario.training.packages.importOffline();
    if (result)
        state.packages = result;
    setProgress('训练能力包', result ? '训练能力包已导入' : '已取消导入', { percent: 100, done: true });
    renderAll();
}
async function selfTestPackage() {
    setProgress('训练能力验证', '正在运行本地验证', { percent: 0 });
    state.packages = await window.scrutario.training.packages.selfTest();
    setProgress('训练能力验证', '训练能力验证通过', { percent: 100, done: true });
    renderAll();
}
async function submitTraining() {
    if (!trainingReady()) {
        showToast('请先准备训练能力包');
        return;
    }
    if (state.dirty)
        await saveAllDatasetDrafts();
    const trainingKind = normalizeTrainingKind(state.trainingKind);
    const samples = (state.dataset?.samples || []).filter((sample) => sample.useForTraining !== false);
    if (!samples.length) {
        showToast('训练集中没有可训练样本');
        return;
    }
    const invalid = samples.find((sample) => !sample.imageFile || !String(sample.text || '').trim());
    if (invalid) {
        showToast('存在缺少截图或正确文字的样本');
        return;
    }
    const effectiveSamples = trainingKind === 'fine-tune' ? samples.filter(sampleEligibleForFineTune) : samples;
    if (trainingKind === 'fine-tune' && effectiveSamples.length < 4) {
        showToast('模型微调至少需要 4 条单行或单列样本');
        return;
    }
    if (trainingKind === 'correction-layer' && samples.length < 20 && !await confirmAppDialog('当前样本较少，适合验证流程但不一定改善效果?是否继续？'))
        return;
    const task = await window.scrutario.training.tasks.start({
        datasetId: selectedDatasetId(),
        modelName: els.modelName.value || `${state.dataset?.name || '训练'}识别模型`,
        trainingKind: trainingKind === 'fine-tune'
            ? (els.baseModelSelect.value === 'tesseract5' ? 'tesseract-finetune' : 'kraken-finetune')
            : trainingKind,
        baseModelId: els.baseModelSelect.value || (trainingKind === 'fine-tune' ? 'kraken-htr' : 'paddle-ppocrv5'),
        description: els.modelDescription.value || '',
        applicableTo: els.modelApplicableTo.value || '',
        notes: els.modelNotes.value || '',
        action: els.resultAction.value || 'save-as'
    });
    if (!task) {
        showToast('已取消训练提交');
        return;
    }
    state.runningTask = task;
    state.taskProgress = task.progress || { percent: 0, message: '训练任务已启动' };
    renderTask();
    renderEnvironment();
}
async function cancelTraining() {
    const task = await window.scrutario.training.tasks.cancel();
    state.runningTask = task?.status === 'running' ? task : null;
    renderTask();
}
async function refreshModels() {
    state.models = await window.scrutario.training.models.list();
    state.baseModels = await window.scrutario.ocr.packages.list();
    renderModels();
    renderBaseModels();
}
async function editModel(modelId) {
    const model = state.models.find((item) => item.id === modelId);
    if (!model)
        return;
    const name = window.prompt('模型名称', model.name || model.id);
    if (name === null)
        return;
    const description = window.prompt('能力说明', model.description || '');
    if (description === null)
        return;
    const applicableTo = window.prompt('适用资料', model.applicableTo || '');
    if (applicableTo === null)
        return;
    const notes = window.prompt('备注', model.notes || '');
    if (notes === null)
        return;
    setProgress('保存模型属性', '正在保存', { percent: 0 });
    await window.scrutario.training.models.update(modelId, { name, description, applicableTo, notes });
    await refreshModels();
    setProgress('保存模型属性', '已保存', { percent: 100, done: true });
}
async function duplicateModel(modelId) {
    setProgress('复制模型', '正在复制到本地模型库', { percent: 0 });
    await window.scrutario.training.models.duplicate(modelId, 'backup');
    await refreshModels();
    setProgress('复制模型', '模型副本已保存', { percent: 100, done: true });
}
async function exportModel(modelId) {
    setProgress('导出训练模型', '正在导出训练模型能力包', { percent: 0 });
    const result = await window.scrutario.training.models.export(modelId);
    setProgress('导出训练模型', result ? '训练模型已导出' : '已取消导出', { percent: 100, done: true });
}
async function backupModel(modelId = '') {
    const selected = modelId || els.baseModelSelect.value || 'paddle-ppocrv5';
    setProgress('备份模型', '正在写入本地模型备份', { percent: 0 });
    const result = await window.scrutario.training.models.backup(selected);
    state.backups = result?.backups || await window.scrutario.training.backups.list();
    renderBackups();
    setProgress('备份模型', '模型备份已保存', { percent: 100, done: true });
    showToast('模型备份已保存到本地备份库');
}
async function enableModelForOcr(modelId) {
    await window.scrutario.training.models.enableForOcr(modelId);
    await refreshModels();
    showToast('本地模型已加载到 OCR 选择列表');
}
async function importModel() {
    setProgress('导入训练模型', '正在导入训练模型能力包', { percent: 0 });
    const model = await window.scrutario.training.models.import();
    if (model)
        await refreshModels();
    setProgress('导入训练模型', model ? '训练模型已导入' : '已取消导入', { percent: 100, done: true });
}
async function removeModel(modelId) {
    if (!await confirmAppDialog('确定删除这个训练模型吗？'))
        return;
    state.models = await window.scrutario.training.models.remove(modelId);
    state.baseModels = await window.scrutario.ocr.packages.list();
    renderModels();
    renderBaseModels();
}
async function restoreBackup(backupId) {
    if (!await confirmAppDialog('确定恢复这个模型备份吗？'))
        return;
    await window.scrutario.training.backups.restore(backupId);
    state.backups = await window.scrutario.training.backups.list();
    state.models = await window.scrutario.training.models.list();
    renderModels();
    renderBaseModels();
    renderBackups();
}
function scheduleProgressRefresh(payload) {
    if (payload.taskId || String(payload.stage || '').startsWith('training_')) {
        state.taskProgress = { ...(state.taskProgress || {}), ...payload };
        if (payload.stage === 'training_done' || payload.stage === 'training_failed' || payload.stage === 'training_cancelled') {
            clearTimeout(scheduleProgressRefresh.timer);
            scheduleProgressRefresh.timer = setTimeout(() => refreshAll().catch((error) => showError(error, '刷新训练状态失败')), 250);
        }
        else {
            renderTask();
        }
    }
    setProgress('训练处理', payload.message || '训练处理中', payload);
}
function bindEvents() {
    els.refreshButton.addEventListener('click', () => refreshAll().catch((error) => showError(error, '刷新失败')));
    els.compactButton.addEventListener('click', () => {
        state.compact = !state.compact;
        els.workspace.classList.toggle('compact', state.compact);
        els.compactButton.textContent = state.compact ? '显示全部' : '只看样本';
    });
    els.sidePanelButtons.forEach((button) => {
        button.addEventListener('click', () => {
            const target = button.dataset.sidePanel || 'train';
            els.sidePanelButtons.forEach((item) => {
                const active = item === button;
                item.classList.toggle('active', active);
                item.setAttribute('aria-selected', active ? 'true' : 'false');
            });
            els.submitPages.forEach((page) => {
                page.classList.toggle('active', page.dataset.submitPage === target);
            });
        });
    });
    els.trainingKindButtons.forEach((button) => {
        button.addEventListener('click', () => setTrainingKind(button.dataset.trainingKind));
    });
    els.datasetSelect.addEventListener('change', () => selectDataset(els.datasetSelect.value).catch((error) => showError(error, '训练集切换失败')));
    els.newDatasetButton.addEventListener('click', () => createDataset().catch((error) => showError(error, '新建训练集失败')));
    els.saveDatasetButton.addEventListener('click', () => saveDatasetMeta().catch((error) => showError(error, '保存训练集失败')));
    els.importDatasetButton.addEventListener('click', () => importDataset().catch((error) => showError(error, '导入训练集失败')));
    els.exportDatasetButton.addEventListener('click', () => exportDataset().catch((error) => showError(error, '导出训练集失败')));
    els.openTrainingFolderButton.addEventListener('click', async () => {
        const paths = await window.scrutario.training.paths();
        await window.scrutario.app.openPath(paths.root);
    });
    els.addSampleButton.addEventListener('click', () => addSample().catch((error) => showError(error, '新增样本失败')));
    els.installTrainingPackageButton.addEventListener('click', () => installPackage().catch((error) => showError(error, '下载训练包失败')));
    els.importTrainingPackageButton.addEventListener('click', () => importPackage().catch((error) => showError(error, '导入训练包失败')));
    els.selfTestTrainingPackageButton.addEventListener('click', () => selfTestPackage().catch((error) => showError(error, '训练能力验证失败')));
    els.submitTrainingButton.addEventListener('click', () => submitTraining().catch((error) => showError(error, '训练提交失败')));
    els.cancelTrainingButton.addEventListener('click', () => cancelTraining().catch((error) => showError(error, '取消训练失败')));
    els.importModelButton.addEventListener('click', () => importModel().catch((error) => showError(error, '导入模型失败')));
    els.backupSelectedModelButton?.addEventListener('click', () => backupModel().catch((error) => showError(error, '模型备份失败')));
    document.addEventListener('paste', (event) => handlePaste(event).catch((error) => showError(error, '粘贴截图失败')));
    document.addEventListener('click', (event) => {
        if (!event.target.closest('#imageMenu'))
            closeImageMenu();
    });
    els.imageMenu.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        const action = event.target.closest('button')?.dataset.action;
        const sampleId = state.menuSampleId;
        if (!action || !sampleId)
            return;
        try {
            if (action === 'clear')
                await clearSampleImage(sampleId);
            if (action === 'delete')
                await deleteSample(sampleId);
        }
        catch (error) {
            showError(error, action === 'clear' ? '删除截图失败' : '删除样本失败');
        }
    });
    window.scrutario.training.onProgress((payload) => scheduleProgressRefresh(payload));
    els.datasetName.addEventListener('input', () => {
        state.dirty = true;
        updateDirtyUi();
    });
}
bindEvents();
window.addEventListener('beforeunload', (event) => {
    if (!state.dirty || state.allowClose)
        return;
    event.preventDefault();
    event.returnValue = '';
    setTimeout(async () => {
        const saveFirst = await confirmAppDialog('训练集有未保存修改，是否保存后关闭？\n\n确定：保存并关闭\n取消：继续选择是否直接关闭');
        if (saveFirst) {
            try {
                await saveAllDatasetDrafts();
            }
            catch (error) {
                showError(error, '保存训练集失败');
                return;
            }
            state.allowClose = true;
            window.close();
            return;
        }
        if (await confirmAppDialog('不保存并关闭训练集窗口？')) {
            state.allowClose = true;
            window.close();
        }
    }, 0);
});
refreshAll().catch((error) => showError(error, '训练窗口初始化失败'));
