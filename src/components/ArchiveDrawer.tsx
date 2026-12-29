import { useEffect, useRef, useState } from 'react';
import { computeStablePassCount } from '../engine/scoring';
import { formatAttemptMetrics, formatMarkdownSummary } from '../storage/db';
import type { ExportArchiveV1 } from '../types';

interface ArchiveDrawerProps {
  archive: ExportArchiveV1;
  onClose: () => void;
  onImportMerge: (incoming: ExportArchiveV1) => Promise<void>;
}

export function ArchiveDrawer({ archive, onClose, onImportMerge }: ArchiveDrawerProps) {
  const [copyStatus, setCopyStatus] = useState<string>('');
  const [importStatus, setImportStatus] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleCopyMarkdown = async () => {
    const md = formatMarkdownSummary(archive);
    try {
      await navigator.clipboard.writeText(md);
      setCopyStatus('已复制 Markdown 复盘摘要！直接粘贴回对话即可同步更新你的 LEARNER_PROFILE.md。');
    } catch {
      setCopyStatus('浏览器限制了剪贴板自动复制，请使用下方 JSON 导出。');
    }
  };

  const handleDownloadJson = () => {
    const blob = new Blob([JSON.stringify(archive, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ai-dj-academy-profile-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as ExportArchiveV1;
      if (parsed.schemaVersion !== '1.1' || !Array.isArray(parsed.attempts)) {
        setImportStatus('文件格式不匹配（需要 Schema 1.1 JSON 备份）。');
        return;
      }
      await onImportMerge(parsed);
      setImportStatus(`已幂等合并导入 ${parsed.attempts.length} 条记录（自动去重、永不覆盖历史失败记录）。`);
    } catch {
      setImportStatus('解析 JSON 备份失败，请确认文件完整。');
    } finally {
      e.target.value = '';
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="能力档案与本地备份"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="drawer-sheet">
        <div className="panel-header" style={{ marginBottom: 0 }}>
          <div>
            <h2>能力档案与本地备份</h2>
            <p>100% 存储在你本机浏览器 IndexedDB，所有练习记录只增不删。</p>
          </div>
          <button id="btn-close-archive" type="button" className="btn btn-ghost" onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="row-actions">
          <button id="btn-copy-md" type="button" className="btn btn-primary" onClick={() => void handleCopyMarkdown()}>
            复制 Markdown 复盘摘要
          </button>
          <button id="btn-export-json" type="button" className="btn" onClick={handleDownloadJson}>
            导出 JSON 备份
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => fileInputRef.current?.click()}>
            合并导入多端 JSON
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json"
            style={{ display: 'none' }}
            onChange={(e) => void handleFileChange(e)}
          />
        </div>

        <div className="notice-strip" style={{ fontSize: 12 }}>
          <span>
            <strong>双电脑同步提示：</strong>居家 MacBook 与午休电脑本地档案互相独立。
            在主力电脑点「导出 JSON 备份」，发到另一台电脑点「合并导入多端 JSON」，即可无损合并历史记录，并自动追认你在午休端完成的蓝牙安全 B 档通关（如 DJ-1.4 / 1.5）。
          </span>
        </div>

        {copyStatus && <div className="notice-strip emerald">{copyStatus}</div>}
        {importStatus && <div className="notice-strip amber">{importStatus}</div>}

        <div>
          <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>技能掌握档案</h3>
          <table className="data-table">
            <thead>
              <tr>
                <th>技能</th>
                <th>状态</th>
                <th>稳固度</th>
                <th>次数</th>
                <th>下次复测</th>
              </tr>
            </thead>
            <tbody>
              {archive.skills.map((s) => {
                const stableCount = computeStablePassCount(archive.attempts, s.skillId);
                return (
                  <tr key={s.skillId}>
                    <td>
                      <span className="mono" style={{ color: 'var(--amber)' }}>
                        {s.skillId}
                      </span>{' '}
                      {s.name.split(' (')[0]}
                    </td>
                    <td>
                      <span className={`status-tag ${s.status}`}>{s.status}</span>
                    </td>
                    <td className="mono" style={{ color: stableCount >= 3 ? 'var(--emerald)' : 'var(--ink-secondary)' }}>
                      {Math.min(stableCount, 3)}/3
                    </td>
                    <td className="mono">{s.attemptIds.length}</td>
                    <td className="mono">{s.nextReviewAt ? s.nextReviewAt.slice(0, 10) : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div>
          <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>
            历史实操流水（共 {archive.attempts.length} 条，按时间倒序）
          </h3>
          {archive.attempts.length === 0 ? (
            <p style={{ fontSize: 13, color: 'var(--ink-muted)' }}>完成首次训练后将在这里自动留痕。</p>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>技能 / 环节</th>
                  <th>指标</th>
                  <th>结论</th>
                </tr>
              </thead>
              <tbody>
                {[...archive.attempts].reverse().slice(0, 20).map((a) => (
                  <tr key={a.attemptId}>
                    <td className="mono">{a.startedAt.slice(5, 16).replace('T', ' ')}</td>
                    <td>
                      <span className="mono">{a.skillId}</span> · {a.lessonStep}
                      {!a.countedForMastery && (
                        <div style={{ fontSize: 11, color: 'var(--amber)' }}>蓝牙热身（不计档）</div>
                      )}
                    </td>
                    <td className="mono">{formatAttemptMetrics(a)}</td>
                    <td>
                      <span className={`status-tag ${a.passed ? 'mastered' : 'corrective'}`}>
                        {a.passed ? '通过' : '纠错'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
