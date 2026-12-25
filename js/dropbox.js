// js/dropbox.js
import { state } from './state.js';
import { getFormattedDate } from './utils.js';
import { getCurrentSection } from './sections.js';

// 日本語曜日
const WEEKDAYS_JA = ['日', '月', '火', '水', '木', '金', '土'];

// 読み込みで画面に影響する状態が変わったかを比べるための安定文字列化。
// キーの順序差で「変わった」と誤判定しないよう、キーをソートして直列化する
function stableStringify(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
    const keys = Object.keys(value).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}

function snapshotRenderState() {
    return stableStringify({
        dailyTasks: state.dailyTasks,
        archivedTasks: state.archivedTasks,
        projects: state.projects,
        repeatTasks: state.repeatTasks,
        sections: state.sections,
        viewDate: state.viewDate,
        focusedTaskId: state.focusedTaskId,
        activeTaskId: state.activeTaskId,
    });
}

// 秒数を "Xm" 形式に変換
function secondsToMinStr(seconds) {
    const m = Math.round(seconds / 60);
    return `${m}m`;
}

// 秒数を "Xh Ym" 形式に変換
function secondsToHourMin(seconds) {
    const totalMin = Math.round(seconds / 60);
    if (totalMin < 60) return `${totalMin}m`;
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

// ISO文字列を "HH:MM" に変換
function isoToHHMM(isoStr) {
    if (!isoStr) return '--:--';
    const d = new Date(isoStr);
    return d.getHours().toString().padStart(2, '0') + ':' + d.getMinutes().toString().padStart(2, '0');
}

// タスクの実績時間（秒）を計算
function calcActualSeconds(task) {
    if (task.startTime && task.endTime) {
        return Math.round(Math.max(0, new Date(task.endTime) - new Date(task.startTime)) / 1000);
    }
    return task.actualTime || 0;
}

// マークダウンのリンク記法を除去してプレーンテキストに
function stripMarkdownLinks(text) {
    if (!text) return '';
    return text.replace(/\[(.*?)\]\(.*?\)/g, '$1');
}

// 指定月のプロジェクト別実績セクションを生成
function buildProjectStats(yearMonth) {
    const projectMap = new Map(state.projects.map(p => [p.id, p.name]));
    const totals = {};

    for (const [dateStr, tasks] of Object.entries(state.archivedTasks)) {
        if (!dateStr.startsWith(yearMonth)) continue;
        for (const task of tasks) {
            if (!task.startTime || !task.endTime) continue;
            const projectName = task.projectId
                ? (projectMap.get(task.projectId) || 'その他')
                : 'その他';
            totals[projectName] = (totals[projectName] || 0) + calcActualSeconds(task);
        }
    }

    const totalSeconds = Object.values(totals).reduce((a, b) => a + b, 0);
    if (totalSeconds === 0) return '';

    const sorted = Object.entries(totals).sort(([, a], [, b]) => b - a);

    const lines = ['## プロジェクト別実績'];
    for (const [name, seconds] of sorted) {
        const pct = Math.round((seconds / totalSeconds) * 100);
        lines.push(`- ${name}: ${secondsToHourMin(seconds)} (${pct}%)`);
    }
    lines.push(`- 合計: ${secondsToHourMin(totalSeconds)}`);
    lines.push('');

    return lines.join('\n');
}

// 1日分のアーカイブタスクをマークダウン文字列に変換
// ※ サブタスクはログに含めない
function buildDayMarkdown(dateStr, tasks) {
    const dateObj = new Date(dateStr + 'T12:00:00');
    const weekday = WEEKDAYS_JA[dateObj.getDay()];
    const totalMin = Math.round(tasks.reduce((s, t) => s + calcActualSeconds(t), 0) / 60);
    const totalStr = totalMin >= 60 ? `${Math.floor(totalMin/60)}h ${totalMin%60}m` : `${totalMin}m`;
    const lines = [`## ${dateStr} (${weekday}) — ${tasks.length}件 / ${totalStr}`, ''];

    const projectMap = new Map(state.projects.map(p => [p.id, p.name]));

    tasks.forEach(task => {
        const projectName = task.projectId ? (projectMap.get(task.projectId) || '') : '';
        const projectTag = projectName ? ` @${projectName}` : '';
        const estimated = task.estimatedTime ? ` :${task.estimatedTime}m` : '';
        const start = isoToHHMM(task.startTime);
        const end = isoToHHMM(task.endTime);
        const actualSec = calcActualSeconds(task);
        const actual = actualSec > 0 ? ` (${secondsToMinStr(actualSec)})` : '';
        const taskName = stripMarkdownLinks(task.name || '');

        lines.push(`- ${taskName}${projectTag}${estimated} ${start}-${end}${actual}`);

        // メモのみ記録（サブタスクは含めない）
        if (task.memo && task.memo.trim()) {
            task.memo.trim().split('\n').forEach(memoLine => {
                if (memoLine.trim()) lines.push(`  - ${memoLine.trim()}`);
            });
        }
    });

    lines.push('');
    lines.push('---');
    lines.push('');
    return lines.join('\n');
}

export function parseInboxContent(content) {
    return content.split(/\r?\n/)
        .filter(line => line.trim())
        .map((line, index) => {
            const match = line.trim().match(/^(?:-\s*\[\s*\]\s*)?(.*)$/);

            if (!match) return null;

            let rest = match[1];

            const projectMatch = rest.match(/(?:^|\s)@([^\s]+)/);
            const dateMatch = rest.match(/(?:^|\s)(\d{4}-\d{2}-\d{2})(?=\s|$)/);
            const timeMatch = rest.match(/(?:^|\s):(\d+)(?=\s|$)/);

            const project = projectMatch ? projectMatch[1] : '';
            const dueDate = dateMatch ? dateMatch[1] : '';
            const estimatedTime = timeMatch ? parseInt(timeMatch[1], 10) : '';

            if (projectMatch) rest = rest.replace(projectMatch[0], ' ');
            if (dateMatch) rest = rest.replace(dateMatch[0], ' ');
            if (timeMatch) rest = rest.replace(timeMatch[0], ' ');

            return {
                index,
                name: rest.trim(),
                project,
                dueDate,
                estimatedTime
            };
        })
        .filter(task => task && task.name);
}

export function serializeInboxTasks(tasks) {
    return tasks.map(task => {
        const parts = ['- [ ]', task.name.trim()];

        if (task.project) parts.push(`@${task.project}`);
        if (task.dueDate) parts.push(task.dueDate);

        if (task.estimatedTime !== '' && task.estimatedTime !== null) {
            parts.push(`:${task.estimatedTime}`);
        }

        return parts.join(' ');
    }).join('\n');
}

export const dailyTaskListApp = {
    dropboxFilePath: '/DailyTaskListData.json',
    inboxFilePath: '/inbox.txt',
    archiveFilePath: '/ArchiveData.json',
    commandsFilePath: '/commands.json',
    logsDirPath: '/logs',
    dbx: null,
    saveTimeout: null,
    lastSyncTime: 0,
    defaultFavicon: './taskrono.ico',
    runningFavicon: './taskrono_running.ico',
    isSyncingFromDropbox: false,  // Dropboxからのロード中はtrue（この間はsaveState()がDropbox保存をスキップ）
    isSaving: false,              // Dropboxへの保存中はtrue（同時実行を防ぐ）
    callbacks: {
        getTaskStatus: null,
        showToast: null,
        stopActiveTimer: null,
        getTasksForViewDate: null,
        updateTaskStatus: null,
        saveState: null,
        render: null,
        restoreRunningTaskState: null,
    },
    // DOM Elements
    authorizeButton: null,
    signoutButton: null,
    authContainer: null,
    signoutContainer: null,
    authStatusEl: null,
    driveStatusEl: null,
    syncDataFab: null,
    reauthNotification: null,
    reauthButton: null,

    initDomElements: function() {
        this.authorizeButton = document.getElementById('authorize_button');
        this.signoutButton = document.getElementById('signout_button');
        this.authContainer = document.getElementById('auth-container');
        this.signoutContainer = document.getElementById('signout_container');
        this.authStatusEl = document.getElementById('auth-status');
        this.driveStatusEl = document.getElementById('drive-status');
        this.syncDataFab = document.getElementById('sync-button-floating-container');
        this.reauthNotification = document.getElementById('reauth-notification');
        this.reauthButton = document.getElementById('reauth-button');
    },

    updateReauthUi: function(show) {
        if (show) {
            this.reauthNotification.classList.remove('hidden');
        } else {
            this.reauthNotification.classList.add('hidden');
        }
    },

    updateAuthUi: function(isAuthenticated) {
        const dataTabLinks = document.querySelectorAll('.tab-link[data-tab="data"]');
        const syncFab = document.getElementById('sync-button-floating-container');
        const inboxBtn = document.getElementById('inbox-btn');
        const bottomNavInbox = document.getElementById('bottom-nav-inbox');
        const bottomNavDropboxImport = document.getElementById('bottom-nav-dropbox-import');

        if (isAuthenticated) {
            this.authContainer?.classList.add('hidden');
            this.signoutContainer?.classList.remove('hidden');
            this.authStatusEl.textContent = 'Dropboxにログイン済みです。';
            syncFab?.classList.remove('hidden');
            inboxBtn?.classList.remove('hidden');
            bottomNavDropboxImport?.classList.remove('hidden');
            bottomNavInbox?.classList.remove('hidden');
        } else {
            this.authContainer?.classList.remove('hidden');
            this.signoutContainer?.classList.add('hidden');
            this.authStatusEl.textContent = 'Dropboxにログインしていません。';
            dataTabLinks.forEach(el => {
                el.textContent = 'データ管理';
            });
            syncFab?.classList.add('hidden');
            inboxBtn?.classList.add('hidden');
            bottomNavDropboxImport?.classList.add('hidden');
            bottomNavInbox?.classList.add('hidden');
        }
    },

    updateSyncUi: function(status) {
        const iconContainerMobile = document.getElementById('mobile-sync-icon');
        const iconContainerPc = document.getElementById('pc-sync-icon');
        const containers = [iconContainerMobile, iconContainerPc];

        const syncIconSvgMobile = `<svg xmlns="http://www.w3.org/2000/svg" class="h-7 w-7" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>`;
        const syncIconSvgPc = `<svg xmlns="http://www.w3.org/2000/svg" class="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>`;
        const checkIconSvg = `<svg xmlns="http://www.w3.org/2000/svg" class="h-6 w-6 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" /></svg>`;
        const errorIconSvg = `<svg xmlns="http://www.w3.org/2000/svg" class="h-6 w-6 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.876c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>`;

        containers.forEach(container => {
            if (!container) return;
            const defaultSvg = (container.id === 'mobile-sync-icon') ? syncIconSvgMobile : syncIconSvgPc;

            if (status === 'loading') {
                container.innerHTML = defaultSvg;
                container.classList.add('animate-spin');
                container.style.animation = "spin 1s linear infinite";
            } else if (status === 'success') {
                this.syncErrorShown = false;
                container.classList.remove('animate-spin');
                container.style.animation = "";
                container.innerHTML = checkIconSvg;
                setTimeout(() => {
                    container.innerHTML = defaultSvg;
                }, 2000);
            } else if (status === 'error') {
                // エラーアイコンは次の成功まで残す
                container.classList.remove('animate-spin');
                container.style.animation = "";
                container.innerHTML = errorIconSvg;
            } else {
                container.classList.remove('animate-spin');
                container.style.animation = "";
                container.innerHTML = defaultSvg;
            }
        });
    },

    fetchInboxContent: async function() {
        if (!this.dbx) return '';
        try {
            const response = await this.dbx.filesDownload({ path: this.inboxFilePath });
            return await response.result.fileBlob.text();
        } catch (error) {
            if (error.status === 409) return '';
            console.error('Error fetching inbox content:', error);
            alert('Inboxの読み込みに失敗しました。');
            return null;
        }
    },

    saveInboxContent: async function(content) {
        if (!this.dbx) return false;
        try {
            await this.dbx.filesUpload({
                path: this.inboxFilePath,
                contents: content,
                mode: 'overwrite'
            });
            return true;
        } catch (error) {
            console.error('Error saving inbox content:', error);
            alert('Inboxの保存に失敗しました。');
            return false;
        }
    },

    // Shortcutから送られたコマンドを処理する（JSONL形式）
    processCommands: async function(prefetchedContent = null) {
        if (!this.dbx) return;

        let lines = [];
        try {
            let content;
            if (prefetchedContent !== null) {
                // 事前取得済みコンテンツを利用（ダウンロードをスキップ）
                content = prefetchedContent;
            } else {
                // 単独呼び出し時は従来通りダウンロード
                const response = await this.dbx.filesDownload({ path: this.commandsFilePath });
                content = await response.result.fileBlob.text();
            }
            lines = content.split('\n').filter(l => l.trim().length > 0);
            if (lines.length === 0) return;
        } catch (error) {
            if (error.status === 409) return;
            console.error('Error reading commands:', error);
            return;
        }

        const commands = [];
        for (const line of lines) {
            try {
                commands.push(JSON.parse(line));
            } catch (e) {
                console.warn('Invalid command line, skipping:', line);
            }
        }
        if (commands.length === 0) return;

        const todayStr = getFormattedDate(new Date());
        if (!state.dailyTasks[todayStr]) state.dailyTasks[todayStr] = [];
        const todayTasks = state.dailyTasks[todayStr];

        for (const cmd of commands) {
            const timestamp = cmd.timestamp || new Date().toISOString();

            switch (cmd.type) {

                case 'memo': {
                    // taskId指定があればそのタスクへ（未反映の追加タスクへのメモ等）。
                    // なければ従来通り実行中タスクへ。
                    const runningTask = cmd.taskId
                        ? todayTasks.find(t => t.id === cmd.taskId && !t.isDeleted)
                        : todayTasks.find(t => t.startTime && !t.endTime && !t.isDeleted);
                    if (runningTask) {
                        runningTask.memo = runningTask.memo
                            ? `${runningTask.memo}\n${cmd.text}`
                            : cmd.text;
                        runningTask.updatedAt = new Date().toISOString();
                    } else {
                        const currentContent = await this.fetchInboxContent() || '';
                        const newContent = currentContent.trim()
                            ? `${currentContent.trim()}\n${cmd.text}`
                            : cmd.text;
                        await this.saveInboxContent(newContent);
                    }
                    break;
                }

                case 'set_memo': {
                    // taskId指定でメモを丸ごと置き換える（ダッシュボードのメモ編集用）。
                    const target = todayTasks.find(t => t.id === cmd.taskId && !t.isDeleted);
                    if (target) {
                        target.memo = cmd.text || '';
                        target.updatedAt = new Date().toISOString();
                    }
                    break;
                }

                case 'complete_current': {
                    const runningTask = todayTasks.find(t => t.startTime && !t.endTime && !t.isDeleted);
                    if (runningTask) {
                        runningTask.endTime = timestamp;
                        runningTask.actualTime = Math.round(
                            Math.max(0, new Date(timestamp) - new Date(runningTask.startTime)) / 1000
                        );
                        runningTask.updatedAt = new Date().toISOString();
                    }
                    break;
                }

                case 'start_next': {
                    const runningTask = todayTasks.find(t => t.startTime && !t.endTime && !t.isDeleted);
                    if (runningTask) {
                        runningTask.endTime = timestamp;
                        runningTask.actualTime = Math.round(
                            Math.max(0, new Date(timestamp) - new Date(runningTask.startTime)) / 1000
                        );
                        runningTask.updatedAt = new Date().toISOString();
                    }

                    const pendingTask = todayTasks.find(t => !t.startTime && !t.endTime && !t.isDeleted);
                    if (pendingTask) {
                        const section = getCurrentSection(new Date(timestamp));
                        pendingTask.startTime = timestamp;
                        pendingTask.sectionId = section ? section.id : null;
                        pendingTask.updatedAt = new Date().toISOString();
                    }
                    break;
                }

                case 'start_task': {
                    // ダッシュボード等からタスクID指定で開始する。
                    // 対象が未開始のときだけ有効。実行中タスクがあれば
                    // その時刻で完了させてから開始する（start_nextと同じ規則）。
                    const target = todayTasks.find(t => t.id === cmd.taskId && !t.isDeleted);
                    if (target && !target.startTime && !target.endTime) {
                        const runningTask = todayTasks.find(t => t.startTime && !t.endTime && !t.isDeleted);
                        if (runningTask) {
                            runningTask.endTime = timestamp;
                            runningTask.actualTime = Math.round(
                                Math.max(0, new Date(timestamp) - new Date(runningTask.startTime)) / 1000
                            );
                            runningTask.updatedAt = new Date().toISOString();
                        }
                        const section = getCurrentSection(new Date(timestamp));
                        target.startTime = timestamp;
                        target.sectionId = section ? section.id : null;
                        target.updatedAt = new Date().toISOString();
                    }
                    break;
                }

                case 'complete_task': {
                    // ダッシュボード等からタスクID指定で完了する。
                    // 対象が実行中のときだけ有効。
                    const target = todayTasks.find(t => t.id === cmd.taskId && !t.isDeleted);
                    if (target && target.startTime && !target.endTime) {
                        target.endTime = timestamp;
                        target.actualTime = Math.round(
                            Math.max(0, new Date(timestamp) - new Date(target.startTime)) / 1000
                        );
                        target.updatedAt = new Date().toISOString();
                    }
                    break;
                }

                case 'add_and_start': {
                    // 送信側がtaskIdを指定した場合はそのIDで登録する
                    // （ダッシュボードの未反映表示から完了/メモを宛てられるように）。
                    // 同じIDが既にあれば二重処理として何もしない。
                    if (cmd.taskId && todayTasks.some(t => t.id === cmd.taskId && !t.isDeleted)) {
                        break;
                    }
                    const runningTask = todayTasks.find(t => t.startTime && !t.endTime && !t.isDeleted);
                    if (runningTask) {
                        runningTask.endTime = timestamp;
                        runningTask.actualTime = Math.round(
                            Math.max(0, new Date(timestamp) - new Date(runningTask.startTime)) / 1000
                        );
                        runningTask.updatedAt = new Date().toISOString();
                    }

                    const section = getCurrentSection(new Date(timestamp));
                    const targetSectionId = section ? section.id : null;
                    const targetSectionNullId = targetSectionId || 'null';

                    const newTask = {
                        id: cmd.taskId || 't' + Date.now() + Math.random(),
                        name: cmd.name,
                        estimatedTime: cmd.estimatedTime || 20,
                        projectId: null,
                        sectionId: targetSectionId,
                        status: 'pending',
                        startTime: timestamp,
                        endTime: null,
                        actualTime: 0,
                        memo: '',
                        subtasks: [],
                        createdDate: todayStr,
                        updatedAt: new Date().toISOString(),
                    };

                    const sortedSections = [...state.sections].sort((a, b) => a.startTime.localeCompare(b.startTime));
                    const sectionOrder = ['null', ...sortedSections.map(s => s.id)];
                    const targetSectionOrderIndex = sectionOrder.indexOf(targetSectionNullId);

                    let insertIndex = todayTasks.length;
                    let lastTaskInTargetSectionIndex = -1;
                    for (let i = todayTasks.length - 1; i >= 0; i--) {
                        if ((todayTasks[i].sectionId || 'null') === targetSectionNullId && !todayTasks[i].isDeleted) {
                            lastTaskInTargetSectionIndex = i;
                            break;
                        }
                    }
                    if (lastTaskInTargetSectionIndex !== -1) {
                        insertIndex = lastTaskInTargetSectionIndex + 1;
                    } else {
                        for (let i = 0; i < todayTasks.length; i++) {
                            const taskSectionOrderIndex = sectionOrder.indexOf(todayTasks[i].sectionId || 'null');
                            if (taskSectionOrderIndex > targetSectionOrderIndex && !todayTasks[i].isDeleted) {
                                insertIndex = i;
                                break;
                            }
                        }
                    }
                    todayTasks.splice(insertIndex, 0, newTask);
                    break;
                }
            }
        }

        // 処理済みコマンドをクリア
        try {
            await this.dbx.filesUpload({
                path: this.commandsFilePath,
                contents: '',
                mode: 'overwrite',
            });
        } catch (error) {
            console.error('Error clearing commands:', error);
        }
    },

    // 月次マークダウンログを保存する
    saveMonthlyLog: async function(dateStr) {
        if (!this.dbx) return;

        const tasks = (state.archivedTasks[dateStr] || []).filter(t => t.startTime && t.endTime);
        if (tasks.length === 0) return;

        tasks.sort((a, b) => new Date(a.startTime) - new Date(b.startTime));

        const yearMonth = dateStr.slice(0, 7);
        const logPath = `${this.logsDirPath}/${yearMonth}.md`;
        const newSection = buildDayMarkdown(dateStr, tasks);

        try {
            let existingContent = '';
            let isNewFile = false;
            try {
                const response = await this.dbx.filesDownload({ path: logPath });
                existingContent = await response.result.fileBlob.text();
            } catch (e) {
                if (e.status !== 409) {
                    console.warn('Monthly log fetch error (will create new):', e);
                }
                isNewFile = true;
            }

            if (isNewFile) {
                const [year, month] = yearMonth.split('-');
                existingContent = [
                    `# Taskrono タスクログ ${year}-${month}`,
                    '',
                    `このファイルはTaskronoで記録した${year}年${parseInt(month, 10)}月の完了タスクのログです。`,
                    '',
                    '## 記法',
                    '',
                    '- `@プロジェクト名` : タスクが属するプロジェクト',
                    '- `:Xm` : 見積時間',
                    '- `HH:MM-HH:MM` : 開始時刻-終了時刻',
                    '- `(Xm)` : 実績時間',
                    '',
                    buildProjectStats(yearMonth),
                    '---',
                    '',
                ].join('\n');
            }

            if (existingContent.includes(`## ${dateStr}`)) {
                const escapedDate = dateStr.replace(/-/g, '\\-');
                const sectionRegex = new RegExp(
                  `## ${escapedDate} \\([^)]+\\)[^\\n]*\\n[\\s\\S]*?(?=\\n## |\\s*$)`,
                  'g'
                );
                existingContent = existingContent.replace(sectionRegex, newSection.trimEnd());
            } else {
                const trimmed = existingContent.trimEnd();
                existingContent = trimmed ? trimmed + '\n\n' + newSection : newSection;
            }

            // プロジェクト別実績セクションを更新
            const statsSection = buildProjectStats(yearMonth);
            if (statsSection) {
                if (existingContent.includes('## プロジェクト別実績')) {
                    existingContent = existingContent.replace(
                        /## プロジェクト別実績[\s\S]*?\n---/,
                        statsSection + '---'
                    );
                } else {
                    existingContent = existingContent.replace(
                        /(\- `\(Xm\)` : 実績時間\n)\n/,
                        `$1\n${statsSection}`
                    );
                }
            }

            await this.dbx.filesUpload({
                path: logPath,
                contents: existingContent.trimEnd() + '\n',
                mode: 'overwrite'
            });

            console.log(`Monthly log saved: ${logPath}`);
        } catch (error) {
            console.error('Error saving monthly log:', error);
        }
    },

    // 同一月の複数日付を1回のread/writeでまとめて保存
    saveMonthlyLogBatch: async function(dates) {
        if (!this.dbx || !dates || dates.length === 0) return;

        const sortedDates = [...dates].sort();
        const yearMonth = sortedDates[0].slice(0, 7);
        const logPath = `${this.logsDirPath}/${yearMonth}.md`;

        // 保存するタスクが存在するか確認
        const hasAnyTasks = sortedDates.some(dateStr =>
            (state.archivedTasks[dateStr] || []).some(t => t.startTime && t.endTime)
        );
        if (!hasAnyTasks) return;

        // ファイルを1回だけ読み込む
        let existingContent = '';
        let isNewFile = false;
        try {
            const response = await this.dbx.filesDownload({ path: logPath });
            existingContent = await response.result.fileBlob.text();
        } catch (e) {
            if (e.status !== 409) {
                console.warn('Monthly log fetch error (will create new):', e);
            }
            isNewFile = true;
        }

        if (isNewFile) {
            const [year, month] = yearMonth.split('-');
            existingContent = [
                `# Taskrono タスクログ ${year}-${month}`,
                '',
                `このファイルはTaskronoで記録した${year}年${parseInt(month, 10)}月の完了タスクのログです。`,
                '',
                '## 記法',
                '',
                '- `@プロジェクト名` : タスクが属するプロジェクト',
                '- `:Xm` : 見積時間',
                '- `HH:MM-HH:MM` : 開始時刻-終了時刻',
                '- `(Xm)` : 実績時間',
                '',
                buildProjectStats(yearMonth),
                '---',
                '',
            ].join('\n');
        }

        // 全日付のセクションを1つのコンテンツにまとめてから書き込む
        for (const dateStr of sortedDates) {
            const tasks = (state.archivedTasks[dateStr] || []).filter(t => t.startTime && t.endTime);
            if (tasks.length === 0) continue;

            tasks.sort((a, b) => new Date(a.startTime) - new Date(b.startTime));
            const newSection = buildDayMarkdown(dateStr, tasks);

            if (existingContent.includes(`## ${dateStr}`)) {
                const escapedDate = dateStr.replace(/-/g, '\\-');
                const sectionRegex = new RegExp(
                  `## ${escapedDate} \\([^)]+\\)[^\\n]*\\n[\\s\\S]*?(?=\\n## |\\s*$)`,
                  'g'
                );
                existingContent = existingContent.replace(sectionRegex, newSection.trimEnd());
            } else {
                const trimmed = existingContent.trimEnd();
                existingContent = trimmed ? trimmed + '\n\n' + newSection : newSection;
            }
        }

        // プロジェクト別実績セクションを更新
        const statsSection = buildProjectStats(yearMonth);
        if (statsSection) {
            if (existingContent.includes('## プロジェクト別実績')) {
                existingContent = existingContent.replace(
                    /## プロジェクト別実績[\s\S]*?\n---/,
                    statsSection + '---'
                );
            } else {
                existingContent = existingContent.replace(
                    /(\- `\(Xm\)` : 実績時間\n)\n/,
                    `$1\n${statsSection}`
                );
            }
        }

        // ファイルを1回だけ書き込む
        try {
            await this.dbx.filesUpload({
                path: logPath,
                contents: existingContent.trimEnd() + '\n',
                mode: 'overwrite'
            });
            console.log(`Monthly log batch saved: ${logPath} (${sortedDates.length} dates)`);
        } catch (error) {
            console.error('Error saving monthly log batch:', error);
        }
    },

    importTasksFromInbox: async function(prefetchedContent = null) {
        if (!this.dbx) return;

        try {
            let fileContent;

            if (prefetchedContent !== null) {
                fileContent = prefetchedContent;
                if (!fileContent) return;
            } else {
                const response = await this.dbx.filesDownload({
                    path: this.inboxFilePath
                });
                fileContent = await response.result.fileBlob.text();
            }

            const todayStr = getFormattedDate(new Date());
            const lines = fileContent.split(/\r?\n/);
            const remainingLines = [];
            const newTasks = [];

            for (const line of lines) {
                const trimmed = line.trim();

                if (!trimmed) continue;

                // チェックボックス付き、または通常のテキスト行をタスクとして扱う
                let taskName = trimmed.replace(/^-\s*\[\s*\]\s*/, '');

                // 期日を取得
                const dateMatch = taskName.match(
                    /(?:^|\s)(\d{4}-\d{2}-\d{2})(?=\s|$)/
                );

                // 期日がないタスクは自動取り込みしない
                if (!dateMatch) {
                    remainingLines.push(line);
                    continue;
                }

                const dueDate = dateMatch[1];

                // 日付として正しいか確認
                const [year, month, day] = dueDate.split('-').map(Number);
                const parsedDate = new Date(year, month - 1, day);

                if (
                    parsedDate.getFullYear() !== year ||
                    parsedDate.getMonth() !== month - 1 ||
                    parsedDate.getDate() !== day
                ) {
                    remainingLines.push(line);
                    continue;
                }

                // 期日がまだ先ならInboxに残す
                if (dueDate > todayStr) {
                    remainingLines.push(line);
                    continue;
                }

                // プロジェクトを取得
                const projectMatch = taskName.match(
                    /(?:^|\s)@([^\s]+)/
                );
                const projectName = projectMatch ? projectMatch[1] : '';
                const project = state.projects.find(
                    p => p.name === projectName && !p.isArchived
                );

                // 見積もり時間を取得（未指定なら5分）
                const timeMatch = taskName.match(
                    /(?:^|\s):(\d+)(?=\s|$)/
                );
                const estimatedTime = timeMatch
                    ? parseInt(timeMatch[1], 10)
                    : 5;

                // タスク名から管理用の記法を取り除く
                taskName = taskName
                    .replace(dateMatch[0], ' ')
                    .replace(projectMatch ? projectMatch[0] : '', ' ')
                    .replace(timeMatch ? timeMatch[0] : '', ' ')
                    .trim();

                if (!taskName) {
                    remainingLines.push(line);
                    continue;
                }

                // 期日到来済みのタスクを今日のリストに追加
                newTasks.push({
                    id: 't' + Date.now() + Math.random(),
                    name: taskName,
                    estimatedTime,
                    actualTime: 0,
                    projectId: project ? project.id : null,
                    sectionId: null,
                    status: 'pending',
                    isInterrupt: false,
                    createdDate: todayStr,
                    startTime: null,
                    endTime: null,
                    memo: '',
                    subtasks: [],
                    updatedAt: new Date().toISOString()
                });
            }

            if (newTasks.length === 0) return;

            // 取り込んだタスクをInboxから削除
            await this.dbx.filesUpload({
                path: this.inboxFilePath,
                contents: remainingLines.join('\n'),
                mode: 'overwrite'
            });

            if (!state.dailyTasks[todayStr]) {
                state.dailyTasks[todayStr] = [];
            }

            state.dailyTasks[todayStr] = [
                ...newTasks,
                ...state.dailyTasks[todayStr]
            ];

            this.callbacks.showToast(
                `${newTasks.length}件のタスクをInboxからインポートしました。`
            );

        } catch (error) {
            if (error.status === 409) {
                console.log('inbox.txt not found, skipping import.');
            } else {
                console.error('Error importing from inbox.txt:', error);
                this.driveStatusEl.textContent += ' (Inboxの読込エラー)';
            }
        }
    },

loadStateFromDropbox: async function(showNotification = true) {
        if (!this.dbx) {
            alert('Dropboxにログインしてください。');
            return;
        }

        if (this.saveTimeout) {
            clearTimeout(this.saveTimeout);
            this.saveTimeout = null;
        }
        this.isSyncingFromDropbox = true;

        const preSyncRunningTaskId = state.activeTaskId;

        this.updateSyncUi('loading');
        this.driveStatusEl.textContent = 'Dropboxからデータを読み込み中...';
        try {
            const [mainDataResponse, inboxResponse, commandsResponse] = await Promise.all([
                this.dbx.filesDownload({ path: this.dropboxFilePath }),
                this.dbx.filesDownload({ path: this.inboxFilePath })
                    .catch(e => e.status === 409 ? null : Promise.reject(e)),
                this.dbx.filesDownload({ path: this.commandsFilePath })
                    .catch(e => e.status === 409 ? null : Promise.reject(e))
            ]);

            const fileContent = await mainDataResponse.result.fileBlob.text();
            const importedData = JSON.parse(fileContent);

            // 統合前の表示状態。統合後に変わっていなければ描き直しを省略する
            const renderStateBefore = snapshotRenderState();

            if (importedData.sections && Array.isArray(importedData.sections)) {
                state.sections = importedData.sections;
                state.sections.sort((a, b) => a.startTime.localeCompare(b.startTime));
            }

            const driveDailyTasks = importedData.dailyTasks || {};

            const localDailyTasks = state.dailyTasks;
            const allDailyDates = new Set([
                ...Object.keys(localDailyTasks),
                ...Object.keys(driveDailyTasks)
            ]);

            allDailyDates.forEach(date => {
                const localTasksForDate = localDailyTasks[date] || [];
                const driveTasksForDate = driveDailyTasks[date] || [];

                // マージの同一判定はタスクIDを基本とする。
                // 同じIDのタスクは、状態（未開始・実行中・完了）が違っても同じタスクなので
                // 必ず1件にまとめる。状態によってキーが変わる方式だと、片側の未開始版と
                // もう片側の完了版が別タスクとして両方残ってしまう。
                // リピート由来の重複とみなすのは「別ID同士の、未開始の自動生成タスク」だけ
                // （複数端末で同じリピートタスクが別々に生成された場合の重複排除）。
                // 中断の続きタスクは元タスクとIDが別で、元タスクは開始済みのため競合しない。
                const repeatKeyFor = (t) => {
                    const isUnstartedAutoRepeat = t.originRepeatId
                        && !t.isManuallyAddedRepeat
                        && this.callbacks.getTaskStatus(t) === 'pending';
                    return isUnstartedAutoRepeat
                        ? `repeat-${t.originRepeatId}-${t.createdDate || date}`
                        : null;
                };

                const statusRank = (t) => {
                    const s = this.callbacks.getTaskStatus(t);
                    return s === 'completed' ? 2 : s === 'running' ? 1 : 0;
                };

                // 同じタスクの2つの版から採用する方を選ぶ。
                // 最優先: 未開始（pending）のコピーは、開始済み・完了済みのコピーに
                // updatedAt に関係なく必ず負ける。保存時に並び順が変わると
                // updateSortOrderAndTimestamps が未開始コピーの updatedAt を現在時刻に
                // 書き換えてしまうため、updatedAt の新しさだけで比べると
                // 完了記録が古い未開始コピーに上書きされて消えてしまう。
                // 完了→再開（runningに戻す）フローは pending を経由しないので影響しない。
                // それ以外は従来ルール:
                // incomingIsLocal=true（Dropbox×ローカル）のときは、ローカルがrunningで
                // 相手がcompletedでなければ計測中を保護し、それ以外は updatedAt が新しい方。
                // 同じ側に重複がある場合は進んでいる状態
                // （completed > running > pending）を優先し、同点なら新しい方。
                const pickTaskVersion = (current, incoming, incomingIsLocal) => {
                    const currentStatus = this.callbacks.getTaskStatus(current);
                    const incomingStatus = this.callbacks.getTaskStatus(incoming);
                    if ((currentStatus === 'pending') !== (incomingStatus === 'pending')) {
                        return currentStatus === 'pending' ? incoming : current;
                    }
                    if (incomingIsLocal) {
                        if (incomingStatus === 'running' && currentStatus !== 'completed') {
                            // ローカルの実行状態は維持する。
                            // ただしDropbox側の更新日時が新しければメモを取り込む。
                            if ((current.updatedAt || '') > (incoming.updatedAt || '')) {
                                return {
                                    ...incoming,
                                    memo: current.memo ?? incoming.memo,
                                    updatedAt: current.updatedAt
                                };
                            }
                            return incoming;
                        }
                        return (incoming.updatedAt || '') > (current.updatedAt || '') ? incoming : current;
                    }
                    if (statusRank(incoming) !== statusRank(current)) {
                        return statusRank(incoming) > statusRank(current) ? incoming : current;
                    }
                    return (incoming.updatedAt || '') >= (current.updatedAt || '') ? incoming : current;
                };

                const mergedById = new Map();
                const idByRepeatKey = new Map();

                const addMergedTask = (task, isLocal) => {
                    const existing = mergedById.get(task.id);
                    if (existing) {
                        mergedById.set(task.id, pickTaskVersion(existing, task, isLocal));
                        return;
                    }
                    const repeatKey = repeatKeyFor(task);
                    if (repeatKey && idByRepeatKey.has(repeatKey)) {
                        const dup = mergedById.get(idByRepeatKey.get(repeatKey));
                        // 相手も未開始の自動生成タスクのときだけ重複として扱う
                        if (dup && repeatKeyFor(dup) === repeatKey) {
                            if (pickTaskVersion(dup, task, isLocal) === task) {
                                mergedById.delete(dup.id);
                                mergedById.set(task.id, task);
                                idByRepeatKey.set(repeatKey, task.id);
                            }
                            return;
                        }
                    }
                    mergedById.set(task.id, task);
                    if (repeatKey) {
                        idByRepeatKey.set(repeatKey, task.id);
                    }
                };

                // Dropboxのタスクを基本として採用
                for (const task of driveTasksForDate) {
                    addMergedTask(task, false);
                }

                // ローカルにしか存在しないタスク（Dropbox未保存の新規タスク）と
                // running中タスクをDropboxのデータに追加・上書き
                for (const localTask of localTasksForDate) {
                    addMergedTask(localTask, true);
                }

                let mergedTasks = Array.from(mergedById.values());

                const sortedSections = [...state.sections].sort((a, b) => a.startTime.localeCompare(b.startTime));
                const sectionOrder = ['null', ...sortedSections.map(s => s.id)];

                mergedTasks.sort((a, b) => {
                    const sectionIndexA = sectionOrder.indexOf(a.sectionId || 'null');
                    const sectionIndexB = sectionOrder.indexOf(b.sectionId || 'null');
                    if (sectionIndexA !== sectionIndexB) return sectionIndexA - sectionIndexB;
                    return (a.sortOrder || 0) - (b.sortOrder || 0);
                });

                state.dailyTasks[date] = mergedTasks;
            });

            let restoredActiveDate = null;
            if (preSyncRunningTaskId) {
                for (const dateKey in state.dailyTasks) {
                    const foundTask = state.dailyTasks[dateKey].find(t => t.id === preSyncRunningTaskId);
                    if (foundTask) {
                        if (this.callbacks.getTaskStatus(foundTask) !== 'completed') {
                            state.activeTaskId = preSyncRunningTaskId;
                            restoredActiveDate = dateKey;
                        }
                        break;
                    }
                }
            }

            const sortedDates = Array.from(new Set([
                ...Object.keys(state.dailyTasks),
                ...Object.keys(state.archivedTasks)
            ])).sort();
            const repeatTaskCompletionMap = new Map();

            sortedDates.forEach(date => {
                const allTasksForDate = [
                    ...(state.dailyTasks[date] || []),
                    ...(state.archivedTasks[date] || [])
                ];
                allTasksForDate.forEach(task => {
                    if (task.originRepeatId && this.callbacks.getTaskStatus(task) === 'completed') {
                        const existing = repeatTaskCompletionMap.get(task.originRepeatId);
                        if (!existing || date > existing) {
                            repeatTaskCompletionMap.set(task.originRepeatId, date);
                        }
                    }
                });
            });

            sortedDates.forEach(date => {
                const tasks = state.dailyTasks[date] || [];
                state.dailyTasks[date] = tasks.filter(task => {
                    if (!task.originRepeatId) return true;
                    if (task.status === 'running') return true;

                    const completedDate = repeatTaskCompletionMap.get(task.originRepeatId);
                    if (!completedDate) return true;

                    const taskCreatedDate = task.createdDate || date;
                    if (taskCreatedDate >= completedDate) return true;
                    if (this.callbacks.getTaskStatus(task) === 'completed') return true;
                    return false;
                });
            });

            if (importedData.projects) state.projects = importedData.projects;
            if (importedData.repeatTasks) state.repeatTasks = importedData.repeatTasks;
            state.lastDate = importedData.lastDate || state.lastDate;

            const inboxContent = inboxResponse ? await inboxResponse.result.fileBlob.text() : '';
            await this.importTasksFromInbox(inboxContent);

            const commandsContent = commandsResponse ? await commandsResponse.result.fileBlob.text() : '';
            await this.processCommands(commandsContent);

            this.callbacks.stopActiveTimer();

            if (restoredActiveDate) {
                state.viewDate = restoredActiveDate;
            } else {
                state.viewDate = getFormattedDate(new Date());
            }

            const tasksToday = this.callbacks.getTasksForViewDate();
            // 進行中のタスクがあればそれを最優先で選択する
            const runningTask = tasksToday.find(t => this.callbacks.getTaskStatus(t) === 'running');
            const firstUncompletedTask = tasksToday.find(t => this.callbacks.getTaskStatus(t) !== 'completed');
            if (runningTask) {
                state.focusedTaskId = runningTask.id;
            } else if (firstUncompletedTask) {
                state.focusedTaskId = firstUncompletedTask.id;
            } else if (tasksToday.length > 0) {
                state.focusedTaskId = tasksToday[tasksToday.length - 1].id;
            } else {
                state.focusedTaskId = null;
            }

            Object.values(state.dailyTasks).flat().forEach(task => this.callbacks.updateTaskStatus(task));
            this.isSyncingFromDropbox = false;
            this.callbacks.saveState();
            // 読み込みで画面に影響する状態が変わっていなければ描き直さない。
            // 起動直後のタップと描き直しが重なると、タップ対象の要素が
            // 差し替わってクリックが消えるため
            if (snapshotRenderState() !== renderStateBefore) {
                this.callbacks.render({ scroll: true });
            }
            await this.callbacks.checkDayChange();
            this.callbacks.restoreRunningTaskState();

            if (showNotification) {
                // 統合結果の保存まで終わってから知らせる。
                // saveState() が予約した保存は取り消して、ここで直接保存する
                if (this.saveTimeout) {
                    clearTimeout(this.saveTimeout);
                    this.saveTimeout = null;
                }
                let waitedMs = 0;
                while (this.isSaving && waitedMs < 10000) {
                    await new Promise(resolve => setTimeout(resolve, 200));
                    waitedMs += 200;
                }
                const saved = await this.saveStateToDropbox();
                if (saved) {
                    this.driveStatusEl.textContent = `Dropboxと同期しました (${new Date().toLocaleTimeString()})。`;
                    this.updateSyncUi('success');
                    this.lastSyncTime = Date.now();
                    this.callbacks.showToast('Dropboxと同期しました。');
                }
            } else {
                this.driveStatusEl.textContent = `Dropboxと同期しました (${new Date().toLocaleTimeString()})。`;
                this.updateSyncUi('success');
                this.lastSyncTime = Date.now();
            }

        } catch (error) {
            this.isSyncingFromDropbox = false;
            if (error.status === 409) {
                this.updateSyncUi('idle');
                this.driveStatusEl.textContent = 'データファイルが見つかりません。初回同期を開始します...';
                await this.saveStateToDropbox();
            } else {
                console.error('Error loading state from Dropbox:', error);
                this.updateSyncUi('error');
                if (!this.syncErrorShown) {
                    this.syncErrorShown = true;
                    this.callbacks.showToast('Dropboxからの読み込みに失敗しました。', 5000);
                }
                this.driveStatusEl.textContent = `読み込みエラー: ${error.error?.error_summary || error.message || error.name || 'Unknown error'}`;
                const errorSummary = error.error?.error_summary || '';
                if (error.status === 401 || errorSummary.includes('expired_access_token')) {
                    this.updateReauthUi(true);
                    this.driveStatusEl.textContent = '認証が切れました。再ログインしてください。';
                }
            }
        }
    },

    // 保存できたら true、スキップ・失敗なら false を返す
    saveStateToDropbox: async function() {
        const accessToken = localStorage.getItem('dropbox_access_token');
        if (!this.dbx || !accessToken) {
            console.log('Dropbox not authenticated, skipping cloud save');
            return false;
        }

        if (this.isSaving) {
            console.log('Taskrono: saveStateToDropbox skipped (already saving).');
            return false;
        }
        this.isSaving = true;

        this.driveStatusEl.textContent = 'Dropboxへ保存準備中...';
        const cleanedDailyTasks = {};
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

        for (const dateKey in state.dailyTasks) {
            const filteredTasks = state.dailyTasks[dateKey].filter(task => {
                return !task.isDeleted || (task.updatedAt && task.updatedAt > thirtyDaysAgo);
            });
            if (filteredTasks.length > 0) {
                cleanedDailyTasks[dateKey] = filteredTasks;
            }
        }

        const mainDataToSave = {
            dailyTasks: cleanedDailyTasks,
            projects: state.projects,
            repeatTasks: state.repeatTasks,
            sections: state.sections,
            lastDate: state.lastDate,
            updatedAt: new Date().toISOString()
        };

        const archiveDataToSave = {
            archivedTasks: state.archivedTasks,
            updatedAt: new Date().toISOString()
        };

        this.driveStatusEl.textContent = 'Dropboxへ保存中...';
        try {
            const saveMainData = this.dbx.filesUpload({
                path: this.dropboxFilePath,
                contents: JSON.stringify(mainDataToSave, null, 2),
                mode: 'overwrite'
            });

            const saveArchiveData = this.dbx.filesUpload({
                path: this.archiveFilePath,
                contents: JSON.stringify(archiveDataToSave, null, 2),
                mode: 'overwrite'
            });

            await Promise.all([saveMainData, saveArchiveData]);

            this.driveStatusEl.textContent = `Dropboxに保存しました (${new Date().toLocaleTimeString()})。`;
            this.lastSyncTime = Date.now();
            if (this.syncErrorShown) {
                this.syncErrorShown = false;
                this.updateSyncUi('idle');
            }
            return true;

        } catch (error) {
            console.error('Error saving state to Dropbox:', error);
            this.updateSyncUi('error');
            if (!this.syncErrorShown) {
                this.syncErrorShown = true;
                this.callbacks.showToast('Dropboxへの保存に失敗しました。', 5000);
            }
            this.driveStatusEl.textContent = `保存エラー: ${error.error?.error_summary || error.message || error.name || 'Unknown error'}`;
            if (error.status === 401) {
                this.updateAuthUi(false);
                this.driveStatusEl.textContent = '認証が切れました。再ログインしてください。';
                this.updateReauthUi(true);
            }
        } finally {
            this.isSaving = false;
        }
        return false;
    }
};