# AI DJ & Music Production Academy — Phase 02 Prototype

零基础交互式 DJ 听觉与节奏实战工坊（纯静态 Local-First Web Audio PWA）。

## 核心特性（Phase 02 · 方案 A+）
- **100% 本地优先、零数据上传**：全部 Web Audio 音频合成、毫秒级评估与学习档案均在用户本机浏览器（`IndexedDB`）执行，代码仓不含任何个人数据或私有录音。
- **双场景声学设计**：
  - **居家深度模式（30 min · 监听音箱 / 有线耳机）**：10 秒 Rimshot 延迟校准（零 `getUserMedia` 麦克风调用，保护 macOS 蓝牙 Beats A2DP 音质）+ `DJ-1.1` 稳定跟拍（909 合奏反馈 + 陌生 Techno 盲测）+ `DJ-1.2` 单键踩第 1 拍真实放 Drop（严格关闭 Quantize 自动吸附，支持 172 BPM 2-Step DnB 迁移考）。
  - **午休轻练模式（5–10 min · 100% 蓝牙延迟免疫）**：纯鼠标轻点「耳朵裁判」与 10 题 `DJ-1.3` BPM 快慢盲听（含 ±2 BPM 微差与高频 Hi-Hat 密度陷阱题）。
- **离线 PWA 支持**：推荐在 macOS / Windows 上使用 **Microsoft Edge** 打开并一键安装为独立应用，支持一键导出 Markdown 复盘摘要与多端幂等合并 JSON 备份。

## 本地开发与验证
```bash
npm install
npm test        # Vitest 确定性评分与幂等合并测试
npm run lint    # Oxlint 静态检查
npm run build   # TypeScript 编译与 Vite 静态构建
```
