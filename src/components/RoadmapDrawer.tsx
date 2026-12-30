import { useEffect } from 'react';
import { computeStablePassCount } from '../engine/scoring';
import type { AttemptRecord, SkillId, SkillProfile } from '../types';

interface RoadmapDrawerProps {
  skills: SkillProfile[];
  attempts: AttemptRecord[];
  onClose: () => void;
  onJumpSkill?: (skillId: SkillId) => void;
}

export function RoadmapDrawer({ skills, attempts, onClose, onJumpSkill }: RoadmapDrawerProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const getSkill = (id: SkillId) => skills.find((s) => s.skillId === id);

  const renderSkillCard = (id: SkillId, title: string, sceneHint: string) => {
    const s = getSkill(id);
    const stable = computeStablePassCount(attempts, id);
    const statusLabel =
      stable >= 3
        ? '稳固掌握 · 3/3'
        : s?.status === 'mastered'
          ? `初步通关 · ${stable}/3`
          : s?.status === 'review_due'
            ? '待复测'
            : s?.status === 'locked'
              ? '待解锁前置'
              : '开放训练中';
    const tagClass = stable >= 3 || s?.status === 'mastered' ? 'mastered' : s?.status === 'review_due' ? 'corrective' : '';

    return (
      <button
        type="button"
        className={`roadmap-item active ${onJumpSkill ? 'clickable' : ''}`}
        key={id}
        onClick={() => {
          if (onJumpSkill) {
            onJumpSkill(id);
            onClose();
          }
        }}
      >
        <div className="roadmap-item-top">
          <span className="mono" style={{ color: 'var(--amber)', fontWeight: 600 }}>
            {id}
          </span>
          <span className={`status-tag ${tagClass}`}>{statusLabel}</span>
        </div>
        <strong>{title}</strong>
        <small>{sceneHint}</small>
      </button>
    );
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="全局课程路线图"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="drawer-sheet">
        <div className="panel-header" style={{ marginBottom: 0 }}>
          <div>
            <h2>全局课程路线图（Phase 03 已开放）</h2>
            <p>
              点击下方任意已开放卡片即可直达训练。你的全部历史记录与稳固度 100% 留存本机并自动推进解锁。
            </p>
          </div>
          <button id="btn-close-roadmap" type="button" className="btn btn-ghost" onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="roadmap-section">
          <div className="roadmap-phase-header">
            <span className="status-tag mastered">已完成 · Phase 02</span>
            <h3>Level 1 节奏地基（稳拍 · 抓第 1 拍放 Drop）</h3>
          </div>
          <div className="roadmap-grid">
            {renderSkillCard('DJ-1.1', '稳定节拍感知与跟拍', '居家低延迟主训 · Techno 盲测')}
            {renderSkillCard('DJ-1.2', '抓第 1 拍 · 单键放 Drop', '居家低延迟主训 · 172 DnB 盲测')}
          </div>
        </div>

        <div className="roadmap-section">
          <div className="roadmap-phase-header">
            <span className="status-tag mastered">当前已开放 · Phase 03</span>
            <h3>Level 1 完整收尾 + Level 2 第一次双轨真实混音 + 鼓机彩蛋</h3>
          </div>
          <div className="roadmap-grid">
            {renderSkillCard('DJ-1.3', 'BPM 快慢盲听（含 ±2）', '居家 / 午休蓝牙安全')}
            {renderSkillCard('DJ-1.4', '乐句与 5 段落结构', '居家 / 午休蓝牙安全 · 32小节抓边')}
            {renderSkillCard('DJ-1.5', '频段 Solo/Mute 与冲突', '居家 / 午休蓝牙安全')}
            {renderSkillCard('DJ-2.1', 'Cue 定位与第 1 拍起播', 'Tier 2 双轨台 · ±15ms Cue')}
            {renderSkillCard('DJ-2.2', '双轨 Tempo 对速', 'Tier 2 双轨台 · 纯耳二分法')}
            {renderSkillCard('DJ-2.3', '手动相位微调锁拍', 'Tier 2 双轨台 · Pitch Bend')}
            {renderSkillCard('DJ-2.4', '推子与 Crossfader 交接', 'Tier 2 双轨台 · 防削波平滑')}
            {renderSkillCard('DJ-2.5', '第一次完整双曲混音大考', 'Level 2 结业里程碑')}
            {renderSkillCard('MP-1.1', 'MP-1.1a 基础节奏网格与实时敲录', '8→16格 · 纯开关单轨填空 · 随时可玩')}
          </div>
        </div>

        <div className="roadmap-section">
          <div className="roadmap-phase-header">
            <span className="status-tag">后续蓝图 · Phase 04 – 06</span>
            <h3>完整控制器 → 30 分钟 DJ Set → 真实设备 → 原创电音作品</h3>
          </div>
          <div className="roadmap-list">
            <div className="roadmap-future-row">
              <span className="mono">Phase 04</span>
              <span>Level 3 入门控制器（映射 DDJ-FLX4：3-Band EQ / Filter / 耳机预听 / Hot Cue / Loop）+ 个人本地曲库 + 30 分钟 Set 录制复盘</span>
            </div>
            <div className="roadmap-future-row">
              <span className="mono">Phase 05</span>
              <span>Level 5 真实硬件控制器（Web MIDI 联调）、rekordbox 曲库准备、音频路由与真实聚会/现场演出迁移</span>
            </div>
            <div className="roadmap-future-row">
              <span className="mono">Phase 06</span>
              <span>电子音乐制作完整分支：MP-1.1b 进阶律动（力度分层 / Swing / 172 BPM 2-Step DnB）、Amen Break 碎拍切片、减法合成器 → 迁移 Ableton Live 完成首支原创曲</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
