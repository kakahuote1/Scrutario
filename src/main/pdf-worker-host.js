"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const path = require('node:path');
const { fork } = require('node:child_process');
function runPdfWorker(task, payload = {}, options = {}) {
    return new Promise((resolve, reject) => {
        const workerPath = path.join(__dirname, 'pdf-worker.js');
        const child = fork(workerPath, [], {
            env: {
                ...process.env,
                ELECTRON_RUN_AS_NODE: '1',
                SCRUTARIO_PDF_WORKER_CHILD: '1'
            },
            execArgv: [],
            windowsHide: true,
            stdio: ['ignore', 'ignore', 'pipe', 'ipc']
        });
        let settled = false;
        let stderr = '';
        let timeoutTimer = null;
        let cancelTimer = null;
        const cleanup = () => {
            if (timeoutTimer)
                clearTimeout(timeoutTimer);
            if (cancelTimer)
                clearInterval(cancelTimer);
            timeoutTimer = null;
            cancelTimer = null;
        };
        const finish = (callback, value, killChild = false) => {
            if (settled)
                return;
            settled = true;
            cleanup();
            if (killChild && !child.killed)
                child.kill();
            callback(value);
        };
        child.stderr?.on('data', (chunk) => {
            stderr += chunk.toString('utf8');
        });
        child.on('message', (message) => {
            if (!message || typeof message !== 'object')
                return;
            if (message.type === 'progress') {
                options.progress?.((message.payload || {}));
                return;
            }
            if (message.type === 'result') {
                finish(resolve, message.payload);
                return;
            }
            if (message.type === 'error') {
                const error = new Error(message.message || 'PDF 后台任务失败?');
                error.stack = message.stack || error.stack;
                finish(reject, error);
            }
        });
        child.on('error', (error) => {
            finish(reject, error);
        });
        child.on('exit', (code, signal) => {
            if (settled)
                return;
            const suffix = stderr.trim() ? `\n${stderr.trim().slice(0, 1200)}` : '';
            finish(reject, new Error(`PDF 后台任务异常退出：${signal || code}${suffix}`));
        });
        if (options.timeoutMs) {
            timeoutTimer = setTimeout(() => {
                finish(reject, new Error('PDF 后台任务超时，已停止?'), true);
            }, options.timeoutMs);
            timeoutTimer.unref?.();
        }
        if (typeof options.shouldCancel === 'function') {
            const shouldCancel = options.shouldCancel;
            cancelTimer = setInterval(() => {
                if (shouldCancel()) {
                    finish(reject, new Error('PDF 后台任务已取消?'), true);
                }
            }, 300);
            cancelTimer.unref?.();
        }
        child.send({ task, payload });
    });
}
module.exports = {
    runPdfWorker
};
