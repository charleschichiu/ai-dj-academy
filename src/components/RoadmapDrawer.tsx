import { useEffect } from 'react';
import type { AttemptRecord, SkillProfile } from '../types';
import { computeStablePassCount } from '../engine/scoring';

interface RoadmapDrawerProps {
  skills: SkillProfile[];
  attempts: AttemptRecord[];
  onClose: () => void;
}

export function RoadmapDrawer({ skills, attempts, onClose }: RoadmapDrawerProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const getSkill = (id: 'DJ-1.1' | 'DJ-1.2' | 'DJ-1.3') => skills.find((s) => s.skillId === id);

  const renderPhase2Item = (id: 'DJ-1.1' | 'DJ-1.2' | 'DJ-1.3', title: string, sceneHint: string) => {
    const s = getSkill(id);
    const stable = computeStablePassCount(attempts, id);
    const statusLabel =
      stable >= 3
        ? '稳固掌握 · 3/3'
        : s?.status === 'mastered'
          ? `初步通关 · 稳固 ${stable}/3`
          : s?.status === 'locked'
            ? '待解锁'
            : '开放训练中';
    const tagClass = stable >= 3 || s?.status === 'mastered' ? 'mastered' : '';

    return (
      <div className="roadmap-item active" key={id}>
        <div className="roadmap-item-top">
          <span className="mono" style={{ color: 'var(--amber)', fontWeight: 600 }}>
            {id}
          </span>
          <span className={`status-tag ${tagClass}`}>{statusLabel}</span>
        </div>
        <strong>{title}</strong>
        <small>{sceneHint}</small>
      </div>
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
            <h2>全局课程路线图（迭代开发透明进度）</h2>
            <p>
              本学院采用「真练实测 → 收集反馈 → 迭代开放下一阶段」模式，不堆砌未验证的空壳页面。
              你现在体验的是 <strong>Phase 02 最小交互闭环（Level 1 核心地基）</strong>。
            </p>
          </div>
          <button id="btn-close-roadmap" type="button" className="btn btn-ghost" onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="roadmap-section">
          <div className="roadmap-phase-header">
            <span className="status-tag mastered">当前已开放 · Phase 02</span>
            <h3>Level 1 核心地基（稳拍 · 抓第 1 拍 · BPM 听辨）</h3>
          </div>
          <div className="roadmap-grid">
            {renderPhase2Item('DJ-1.1', '稳定节拍感知与跟拍', '居家低延迟主训 · 909 合奏 → Techno 盲测')}
            {renderPhase2Item('DJ-1.2', '抓第 1 拍 · 单键放 Drop', '居家低延迟主训 · 无吸附 Drop → 172 DnB 盲测')}
            {renderPhase2Item('DJ-1.3', 'BPM 快慢与 Hi-Hat 陷阱听辨', '午休蓝牙安全 · 10 题盲听考核')}
          </div>
        </div>

        <div className="roadmap-section">
          <div className="roadmap-phase-header">
            <span className="status-tag">下一阶段开发中 · Phase 03</span>
            <h3>Level 1 完整收尾 + Level 2 第一次双轨真实混音</h3>
          </div>
          <div className="roadmap-list">
            <div className="roadmap-future-row">
              <span className="mono">DJ-1.4 / 1.5</span>
              <span>8/16 小节乐句结构识别（Intro / Build / Drop）与低/中/高频段“打架”听辨</span>
            </div>
            <div className="roadmap-future-row">
              <span className="mono">DJ-2.1 ~ 2.5</span>
              <span>双播放器 + Tempo 滑块调速 + 手动相位对拍（Beatmatching）+ 推子交接，独立完成两首陌生曲混音</span>
            </div>
            <div className="roadmap-future-row">
              <span className="mono">MP-1.1</span>
              <span>音乐制作分支首课：16-Step 极简鼓机（亲手编出 Techno 4/4 与 DnB 2-Step，午休蓝牙可玩）</span>
            </div>
          </div>
        </div>

        <div className="roadmap-section">
          <div className="roadmap-phase-header">
            <span className="status-tag">长期蓝图 · Phase 04 – 06</span>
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
              <span>电子音乐制作完整分支：Amen Break 碎拍切片、减法合成器、贝斯/旋律编排 → 迁移 Ableton Live 完成第一首原创曲</span>
            </div>
          </div>
        </div>

        <div className="notice-strip emerald">
          <span>
            <strong>当前最佳策略：</strong>先用顶部「课前快速节奏热身」花 35 秒唤醒手感，把 DJ-1.1 / 1.2 冲到{' '}
            <strong>稳固度 3/3</strong>；你每次把档案摘要发回对话，都会直接驱动 Phase 03 双轨混音台的开发与校准！
          </span>
        </div>
      </div>
    </div>
  );
}
