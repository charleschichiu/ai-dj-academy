# AI DJ & Music Production Academy — Phase 03 (v0.3.0)

零基础交互式 DJ 双轨混音与音乐制作实战工坊（纯静态 Local-First Web Audio PWA）。

## 核心特性（Phase 03 · 零基础 DJ 课程 MVP）
- **100% 本地优先、零数据上传**：全部 Web Audio 音频合成、毫秒级评估与学习档案均在用户本机浏览器（`IndexedDB`）执行，代码仓不含任何个人数据或私有录音。
- **双场景声学与统一课程导航**：
  - **居家深度模式（30 min · 监听音箱 / 有线耳机）**：10 秒 Rimshot 延迟校准（零 `getUserMedia` 麦克风调用，保护 macOS 蓝牙 Beats A2DP 音质）+ 三章节导航：**Level 1**（`DJ-1.1`~`1.5` 稳拍/放 Drop/BPM 盲听/32 小节乐句段落/四频段实时分轨台）、**Level 2 Tier 2 双轨混音台**（`DJ-2.1`~`2.5`，纯手动无 Sync/EQ/Filter/FX）、**制作彩蛋**（`MP-1.1` 16-Step 鼓机）。
  - **午休轻练模式（5–10 min · 100% 蓝牙延迟免疫）**：耳朵裁判、`DJ-1.3` BPM 盲听、`DJ-1.4` 乐句与段落、`DJ-1.5` 频段与冲突、`MP-1.1` 16-Step 鼓机。
- **离线 PWA 支持**：推荐在 macOS / Windows 上使用 **Microsoft Edge** 打开并一键安装为独立应用，支持一键导出 Markdown 复盘摘要与多端幂等合并 JSON 备份（向后兼容 Schema 1.0/1.1）。

## 本地开发与验证
```bash
npm install
npm test        # Vitest 确定性评分、PCM 合成与幂等合并测试
npm run lint    # Oxlint 静态检查
npm run build   # TypeScript 编译与 Vite 静态构建
```
