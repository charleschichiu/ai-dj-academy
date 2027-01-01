import type {
  BpmCompareQuestion,
  DualDeckTrackId,
  DualDeckTrackSpec,
  EarJudgeQuestion,
  FreqClashQuestion,
  SectionClassifyQuestion,
  SequencerChallenge,
  SingleTrackCompletionChallenge,
  StemDetectQuestion,
  TrackId,
  TrackSpec,
} from '../types';

export const TRACK_CATALOG: Record<TrackId, TrackSpec> = {
  'pulse-124': {
    id: 'pulse-124',
    title: 'Clear Pulse 124',
    genre: 'Deep 4/4 Foundation',
    bpm: 124,
    style: 'four_on_floor',
    isUnseenTransfer: false,
    description: '124 BPM 清晰四拍底鼓骨架，瞬态锐利、低频干净，适合零基础建立第一拍与稳拍直觉。',
  },
  'techno-134': {
    id: 'techno-134',
    title: 'Subterranean 134',
    genre: 'Hypnotic Driving Techno',
    bpm: 134,
    style: 'techno',
    isUnseenTransfer: true,
    description: '134 BPM 陌生迁移曲：饱和 909 底鼓 + 16 分滚动 Sub Bass + 暗调小三和弦 Stab。',
  },
  'dnb-172': {
    id: 'dnb-172',
    title: 'Pressure 172',
    genre: '2-Step Drum & Bass',
    bpm: 172,
    style: 'dnb_2step',
    isUnseenTransfer: true,
    description: '172 BPM 陌生迁移曲：经典 2-Step 碎拍骨架 + 重型 Reese Sub Bass Drop，专注数清 4 拍小节而非追碎拍。',
  },
  'minimal-110': {
    id: 'minimal-110',
    title: 'Anchor 110 (纠错专练)',
    genre: 'Corrective Slow Anchor',
    bpm: 110,
    style: 'minimal_corrective',
    isUnseenTransfer: false,
    description: '110 BPM 降速纠错音轨，支持纯底鼓 Solo 与第 1 拍重音口令锚点，专治半速/倍速误锁与 1/3 拍混淆。',
  },
};

export const EAR_JUDGE_BANK: EarJudgeQuestion[] = [
  {
    id: 'ej-01',
    category: 'pulse_stability',
    trackId: 'pulse-124',
    bpm: 124,
    variant: 'on_beat',
    prompt: '听一段 4 小节鼓组与合奏 Rimshot 敲击，判断敲击者的节奏表现：',
    options: [
      { value: 'on_beat', label: '严丝合缝（稳定咬合在拍点上）' },
      { value: 'rushing', label: '越来越快（明显抢拍）' },
      { value: 'dragging', label: '明显拖慢（落在拍子后面）' },
    ],
    correctValue: 'on_beat',
    explanation: '合奏 Rimshot 与底鼓瞬态完全融合，没有出现“哒-哒”双影马蹄声。',
  },
  {
    id: 'ej-02',
    category: 'pulse_stability',
    trackId: 'techno-134',
    bpm: 134,
    variant: 'rushing',
    prompt: '在 134 BPM Techno 中听辨合奏 Rimshot 的走向：',
    options: [
      { value: 'on_beat', label: '严丝合缝（稳在拍点）' },
      { value: 'rushing', label: '越敲越快（持续抢拍）' },
      { value: 'dragging', label: '明显拖后（越敲越慢）' },
    ],
    correctValue: 'rushing',
    explanation: '敲击音每过两拍就比底鼓提前一点，逐渐跑到底鼓前面——这是新手最常见的“抢拍”倾向。',
  },
  {
    id: 'ej-03',
    category: 'downbeat_drop',
    trackId: 'techno-134',
    bpm: 134,
    variant: 'beat3_wrong',
    prompt: '听这段 134 BPM Techno 的 Bass Drop 进场时机，它踩准了吗？',
    options: [
      { value: 'on_beat', label: '踩准了第 1 拍（小节开头爆发）' },
      { value: 'beat3_wrong', label: '错踩到了第 3 拍（半小节错位）' },
      { value: 'early_drop', label: '只差一点点（轻微抢拍双影）' },
    ],
    correctValue: 'beat3_wrong',
    explanation: 'Bass Drop 在小节正中间（第 3 拍）才进场，导致整个乐句的重心与鼓组小节错开半个身位。',
  },
  {
    id: 'ej-04',
    category: 'downbeat_drop',
    trackId: 'dnb-172',
    bpm: 172,
    variant: 'on_beat',
    prompt: '在 172 BPM Drum & Bass 中判断重低音 Drop 是否精准落在第 1 拍：',
    options: [
      { value: 'on_beat', label: '精准落在第 1 拍（与 2-Step 底鼓严丝合缝）' },
      { value: 'beat3_wrong', label: '错踩到第 3 拍（乐句颠倒）' },
      { value: 'early_drop', label: '提前抢拍导致低音撞车' },
    ],
    correctValue: 'on_beat',
    explanation: '在高速 DnB 中不需要数清每一个碎拍，只要咬死小节第 1 拍的 Kick 强拍，Drop 就会浑然一体。',
  },
  {
    id: 'ej-05',
    category: 'downbeat_drop',
    trackId: 'pulse-124',
    bpm: 124,
    variant: 'early_drop',
    prompt: '听辨这段 124 BPM 的 Drop 进场有什么听觉瑕疵？',
    options: [
      { value: 'on_beat', label: '完全对齐，无瑕疵' },
      { value: 'beat3_wrong', label: '整整错开两拍（踩在第 3 拍）' },
      { value: 'early_drop', label: '轻微抢拍（约提前 110 ms，产生明显撞车双影）' },
    ],
    correctValue: 'early_drop',
    explanation: 'Drop 比真实第 1 拍早了约 110 ms，耳朵能明显听到低音先响、底鼓紧随其后的“马蹄声”错位。',
  },
];

export const BPM_COMPARE_BANK: BpmCompareQuestion[] = [
  {
    id: 'bpm-01',
    bpmA: 124,
    bpmB: 132,
    style: 'four_on_floor',
    hiHatTrap: false,
    correctAnswer: 'faster',
    explanation: 'B 轨（132 BPM）比 A 轨（124 BPM）快 8 BPM，底鼓间隔明显更紧凑。',
  },
  {
    id: 'bpm-02',
    bpmA: 136,
    bpmB: 128,
    style: 'techno',
    hiHatTrap: false,
    correctAnswer: 'slower',
    explanation: 'B 轨（128 BPM）比 A 轨（136 BPM）慢 8 BPM，推进感明显放缓。',
  },
  {
    id: 'bpm-03',
    bpmA: 130,
    bpmB: 130,
    style: 'techno',
    hiHatTrap: true,
    correctAnswer: 'same',
    explanation: '【高频陷阱题】两轨都是 130 BPM！B 轨只是加入了密集 16 分 Hi-Hat，但底鼓脉冲速度完全一致。',
  },
  {
    id: 'bpm-04',
    bpmA: 132,
    bpmB: 136,
    style: 'techno',
    hiHatTrap: false,
    correctAnswer: 'faster',
    explanation: 'B 轨（136 BPM）比 A 轨（132 BPM）快 4 BPM，属于实战中常见的小幅调速差值。',
  },
  {
    id: 'bpm-05',
    bpmA: 174,
    bpmB: 168,
    style: 'dnb_2step',
    hiHatTrap: false,
    correctAnswer: 'slower',
    explanation: '在 Drum & Bass 风格中，锚定“咚-哒”两拍一组的 Snare 骨架，可以听出 B 轨（168 BPM）比 A 轨（174 BPM）更慢。',
  },
  {
    id: 'bpm-06',
    bpmA: 126,
    bpmB: 126,
    style: 'four_on_floor',
    hiHatTrap: true,
    correctAnswer: 'same',
    explanation: '【高频陷阱题】两轨同为 126 BPM，不要被更密集的高频切分误导，始终以低频 Kick 为速度基准。',
  },
  {
    id: 'bpm-07',
    bpmA: 134,
    bpmB: 131,
    style: 'techno',
    hiHatTrap: false,
    correctAnswer: 'slower',
    explanation: '进阶小差值（-3 BPM）：B 轨 131 BPM 略慢于 A 轨 134 BPM。',
  },
  {
    id: 'bpm-08',
    bpmA: 170,
    bpmB: 174,
    style: 'dnb_2step',
    hiHatTrap: false,
    correctAnswer: 'faster',
    explanation: 'B 轨（174 BPM）比 A 轨（170 BPM）快 4 BPM，2-Step 律动明显更急促。',
  },
  {
    id: 'bpm-09',
    bpmA: 128,
    bpmB: 130,
    style: 'techno',
    hiHatTrap: false,
    correctAnswer: 'faster',
    explanation: '精细差值挑战（+2 BPM）：B 轨 130 BPM 比 A 轨 128 BPM 略快，这是真实混音调速最常遇到的微差。',
  },
  {
    id: 'bpm-10',
    bpmA: 174,
    bpmB: 172,
    style: 'dnb_2step',
    hiHatTrap: false,
    correctAnswer: 'slower',
    explanation: '精细差值挑战（-2 BPM）：高速 DnB 中 B 轨 172 BPM 略慢于 A 轨 174 BPM，数清 2/4 拍 Snare 就能稳稳分辨。',
  },
];

/**
 * DJ-1.3 Step 2: Progressive L2 Guided Ramp (±10 -> ±8 -> Trap -> ±6 -> ±4 -> DnB Trap)
 * Implements S-SCI-03 Mastery Scaffolding + S-SCI-12 contiguous comparison ramp before the 10-item blind exam.
 */
export const BPM_RAMP_BANK: BpmCompareQuestion[] = [
  {
    id: 'ramp-01',
    bpmA: 120,
    bpmB: 130,
    style: 'four_on_floor',
    hiHatTrap: false,
    correctAnswer: 'faster',
    explanation: '大差值热身（+10 BPM）：切入 B 轨瞬间底鼓明显加速，先建立“加快推背感”的听觉记忆。',
  },
  {
    id: 'ramp-02',
    bpmA: 136,
    bpmB: 126,
    style: 'techno',
    hiHatTrap: false,
    correctAnswer: 'slower',
    explanation: '大差值热身（-10 BPM）：切入 B 轨瞬间底鼓明显拉宽，感受“瞬间松下来”的减速感。',
  },
  {
    id: 'ramp-03',
    bpmA: 128,
    bpmB: 128,
    style: 'four_on_floor',
    hiHatTrap: true,
    correctAnswer: 'same',
    explanation: '【热身陷阱题】B 轨虽然加了 16 分高频踩镲，但点一下“静音 Hi-Hat 只听底鼓”就会发现两轨完全同速！',
  },
  {
    id: 'ramp-04',
    bpmA: 128,
    bpmB: 134,
    style: 'techno',
    hiHatTrap: false,
    correctAnswer: 'faster',
    explanation: '中等差值（+6 BPM）：A→B 无缝切换时，跟着点头会发现 B 轨的头点得更急促。',
  },
  {
    id: 'ramp-05',
    bpmA: 134,
    bpmB: 130,
    style: 'techno',
    hiHatTrap: false,
    correctAnswer: 'slower',
    explanation: '实战常见差值（-4 BPM）：不要靠猜，用 A 轨结束时嘴里的节奏惯性直接套进 B 轨第 1 拍！',
  },
  {
    id: 'ramp-06',
    bpmA: 172,
    bpmB: 172,
    style: 'dnb_2step',
    hiHatTrap: true,
    correctAnswer: 'same',
    explanation: '【DnB 高频陷阱】高速 DnB 中只要死死咬住第 2/4 拍 Snare 骨架，高频再碎也能听出速度纹丝不动。',
  },
];

/**
 * DJ-1.3 Targeted Corrective: Hi-Hat Density Illusion Breaker (4 focused A/B items)
 * Mixes 2 true-same traps with 2 real speed changes so learners cannot game it by always picking "same".
 */
export const BPM_TRAP_CORRECTIVE_BANK: BpmCompareQuestion[] = [
  {
    id: 'trap-01',
    bpmA: 130,
    bpmB: 130,
    style: 'techno',
    hiHatTrap: true,
    correctAnswer: 'same',
    explanation: '同速 130 BPM！B 轨高频踩镲更密，但底鼓间隔一毫秒都没变。点“静音 Hi-Hat”核对一次。',
  },
  {
    id: 'trap-02',
    bpmA: 132,
    bpmB: 126,
    style: 'techno',
    hiHatTrap: true,
    correctAnswer: 'slower',
    explanation: '反向破冰题！B 轨虽然加了密集 Hi-Hat，但真实底鼓其实从 132 降到了 126 BPM（更慢）——证明高频密度与速度毫无关系！',
  },
  {
    id: 'trap-03',
    bpmA: 126,
    bpmB: 126,
    style: 'four_on_floor',
    hiHatTrap: true,
    correctAnswer: 'same',
    explanation: '同速 126 BPM！忽略上方“嘶嘶”的高频层，只跟着胸口感受到的低频底鼓点头。',
  },
  {
    id: 'trap-04',
    bpmA: 128,
    bpmB: 134,
    style: 'four_on_floor',
    hiHatTrap: false,
    correctAnswer: 'faster',
    explanation: '这次没有高频陷阱，B 轨实打实比 A 轨快 6 BPM——真加速与假密集的听感完全不同。',
  },
];

// ==================== Phase 03 Banks ====================

export const SECTION_CLASSIFY_BANK: SectionClassifyQuestion[] = [
  {
    id: 'sec-01',
    style: 'techno',
    bpm: 134,
    section: 'intro',
    prompt: '这段 4 小节 Techno 最可能位于整首歌的哪个段落？',
    explanation: '仅保留底鼓和轻踩镲、没有主贝斯和厚重和弦——典型的 DJ 友好 Intro，方便叠歌。',
  },
  {
    id: 'sec-02',
    style: 'techno',
    bpm: 134,
    section: 'breakdown',
    prompt: '听这段抽空了底鼓的能量变化，它属于哪个段落？',
    explanation: '抽走底鼓与 Sub Bass，只留和弦氛围营造悬念与呼吸感，这是典型的 Breakdown（抽空过渡段）。',
  },
  {
    id: 'sec-03',
    style: 'techno',
    bpm: 134,
    section: 'buildup',
    prompt: '听这段军鼓加密与噪声上扬，它正在做什么功能？',
    explanation: '军鼓从四分加速到十六分滚奏并叠加滤波扫频，正在蓄力拉高张力（Build-up）。',
  },
  {
    id: 'sec-04',
    style: 'techno',
    bpm: 134,
    section: 'drop',
    prompt: '这一段的能量特征属于哪个段落？',
    explanation: '第 1 拍 Crash 砸下，满能量底鼓、滚动 Sub Bass 与小三和弦同时回归——正宗 Drop。',
  },
  {
    id: 'sec-05',
    style: 'dnb_2step',
    bpm: 172,
    section: 'buildup',
    fakeout: true,
    prompt: '【留白陷阱题】结尾突然安静半小节，这一整段整体属于哪个段落？',
    explanation: '结尾 2 拍突然抽空是经典 Drop 前 Fakeout（假停顿），整段核心功能仍是推向爆发的 Build-up。',
  },
  {
    id: 'sec-06',
    style: 'dnb_2step',
    bpm: 172,
    section: 'drop',
    prompt: '在 172 BPM 碎拍中，这段重型 Reese Bass 与完整 2-Step 鼓组属于？',
    explanation: '低音、切分底鼓与清脆军鼓满编制轰鸣，属于 DnB 的主体 Drop 段落。',
  },
  {
    id: 'sec-07',
    style: 'techno',
    bpm: 134,
    section: 'outro',
    prompt: '这段逐步剥离旋律、只剩规律鼓点骨架的结尾段是？',
    explanation: '能量收敛、元素极简但保持规整底鼓——标准的 Outro，专供下一首歌平稳混入。',
  },
];

export const STEM_DETECT_BANK: StemDetectQuestion[] = [
  { id: 'st-01', style: 'four_on_floor', bpm: 124, action: 'mute', targetBand: 'kick', prompt: '后 2 小节中，哪一个声音元素突然消失了？', explanation: '消失的是最沉、每拍一锤的底鼓（Kick），持续低音仍在嗡鸣。' },
  { id: 'st-02', style: 'techno', bpm: 134, action: 'mute', targetBand: 'bass', prompt: '对比前 2 小节与后 2 小节：少了哪个元素？', explanation: '底鼓“咚”还在，但垫在底鼓缝隙里的滚动低音（Sub Bass）被切掉了。' },
  { id: 'st-03', style: 'techno', bpm: 134, action: 'mute', targetBand: 'high', prompt: '听辨后 2 小节少了哪一层声音？', explanation: '清脆的嘶嘶声高频踩镲（Hi-Hat）消失了，整体瞬间失去推进光泽。' },
  { id: 'st-04', style: 'techno', bpm: 134, action: 'mute', targetBand: 'mid', prompt: '后 2 小节中，哪一层声音被移除了？', explanation: '中频段的小三和弦 Stab 与军鼓主体消失，只剩底鼓低音与高频踩镲。' },
  { id: 'st-05', style: 'dnb_2step', bpm: 172, action: 'add', targetBand: 'bass', prompt: '后 2 小节突然加入了哪一层元素？', explanation: '厚重的 Reese Sub Bass 在后 2 小节突然垫入，瞬间填满低频厚度。' },
  { id: 'st-06', style: 'four_on_floor', bpm: 124, action: 'add', targetBand: 'high', prompt: '对比前后 2 小节：新增了哪一层？', explanation: '后 2 小节加入了高频 Hi-Hat 律动，空间明亮度和速度感立刻提升。' },
  { id: 'st-07', style: 'techno', bpm: 134, action: 'add', targetBand: 'mid', prompt: '后 2 小节突然出现的是哪个频段元素？', explanation: '暗调合成器 Stab 落在中频区，是电子乐最抓耳的记忆动机。' },
  { id: 'st-08', style: 'techno', bpm: 134, action: 'add', targetBand: 'kick', prompt: '听辨后 2 小节突然进场的是哪一个？', explanation: '清晰有力的底鼓 Kick 瞬间把飘浮的氛围重新钉回地面。' },
  { id: 'st-09', style: 'dnb_2step', bpm: 172, action: 'mute', targetBand: 'kick', prompt: '高速 DnB 中后 2 小节被抽掉了什么？', explanation: '军鼓“哒”和高频仍在跑，但 1 拍和 3 拍半的底鼓脉冲被抽空了。' },
  { id: 'st-10', style: 'techno', bpm: 134, action: 'mute', targetBand: 'bass', prompt: '注意区分底鼓与低音：后 2 小节切掉了什么？', explanation: '这是混音台最常用的动作——切掉低音线（Bass），为新歌让出低频空间。' },
];

export const FREQ_CLASH_BANK: FreqClashQuestion[] = [
  { id: 'cl-01', style: 'techno', bpm: 134, clashType: 'low_clash', prompt: '两轨正在同时播放，听听频谱哪里“打架”了？', explanation: '两条满额低音/Sub Bass 同时堆叠，低频浑浊发闷——这就是 DJ 最忌讳的“双低频轰鸣”。' },
  { id: 'cl-02', style: 'techno', bpm: 134, clashType: 'clean_blend', prompt: '这段双轨叠加听感如何？', explanation: '一轨已经让出了低频空间，两轨节奏与音色层次分明——干净漂亮的融合（Clean Blend）。' },
  { id: 'cl-03', style: 'techno', bpm: 134, clashType: 'mid_clash', prompt: '听辨这两轨叠加时最刺耳冲突的频段：', explanation: '两组不协和的中频合成器 Stab 同时抢戏，听感杂乱拥挤。' },
  { id: 'cl-04', style: 'dnb_2step', bpm: 172, clashType: 'high_clash', prompt: '这段叠加在哪个频段出现了明显毛刺感？', explanation: '两组过亮的 16 分高频踩镲与噪声同时叠满，高频刺耳发飘。' },
  { id: 'cl-05', style: 'dnb_2step', bpm: 172, clashType: 'low_clash', prompt: '高速 DnB 双轨叠加：最严重的听觉问题是？', explanation: '两条 Reese Sub Bass 同时轰响，底鼓完全被淹没在浑浊低频泥潭里。' },
  { id: 'cl-06', style: 'techno', bpm: 134, clashType: 'clean_blend', prompt: '判断这段双轨混音叠加的状态：', explanation: '低频清晰单一、中高频错落有致，无明显频段冲突。' },
  { id: 'cl-07', style: 'techno', bpm: 134, clashType: 'mid_clash', prompt: '听辨哪个频段在打架抢注意力？', explanation: '两个音高冲突的中频主题同时发声，需要拉低其中一轨 Mid EQ。' },
];

export const DUAL_DECK_TRACKS: Record<DualDeckTrackId, DualDeckTrackSpec> = {
  'deck-pulse-124': {
    id: 'deck-pulse-124',
    title: 'Grid Zero 124 (Deck A)',
    genre: 'Deep 4/4 Foundation',
    bpm: 124,
    style: 'four_on_floor',
    voicing: 'A',
    rootFreq: 43.65,
    description: '124 BPM 清晰四拍 A 组音色（低音 F1，方波脉冲）。',
  },
  'deck-pulse-126': {
    id: 'deck-pulse-126',
    title: 'Pulse Shift 126 (Deck B)',
    genre: 'Deep 4/4 Foundation',
    bpm: 126,
    style: 'four_on_floor',
    voicing: 'B',
    // Pre-compensated so at 124/126 matched rate: 44.354 * (124/126) = 43.65 Hz (exact F1, 0.0 cents detune!)
    rootFreq: 44.354,
    description: '126 BPM 清晰四拍 B 组音色（对速至 124 BPM 后与 A 轨严格同调 F minor，高八度互补和弦）。',
  },
  'deck-techno-132': {
    id: 'deck-techno-132',
    title: 'Iron Valve 132 (Deck A)',
    genre: 'Driving Techno',
    bpm: 132,
    style: 'techno',
    voicing: 'A',
    rootFreq: 43.65,
    description: '132 BPM 工业暗调 Techno（A 轨参考曲，F minor）。',
  },
  'deck-techno-136': {
    id: 'deck-techno-136',
    title: 'Concrete Tunnel 136 (Deck B)',
    genre: 'Driving Techno',
    bpm: 136,
    style: 'techno',
    voicing: 'B',
    // Pre-compensated so at 132/136 matched rate: 44.973 * (132/136) = 43.65 Hz (exact F1, 0.0 cents detune!)
    rootFreq: 44.973,
    description: '136 BPM 高推力 Techno（B 轨对拍/混音挑战曲，对速后同调 F minor）。',
  },
  'deck-dnb-170': {
    id: 'deck-dnb-170',
    title: 'Roller Signal 170 (Deck A)',
    genre: '2-Step Drum & Bass',
    bpm: 170,
    style: 'dnb_2step',
    voicing: 'A',
    rootFreq: 43.65,
    description: '170 BPM 2-Step DnB 骨架（A 轨）。',
  },
  'deck-dnb-174': {
    id: 'deck-dnb-174',
    title: 'Sub Pressure 174 (Deck B)',
    genre: '2-Step Drum & Bass',
    bpm: 174,
    style: 'dnb_2step',
    voicing: 'B',
    // Pre-compensated so at 170/174 matched rate: 44.677 * (170/174) = 43.65 Hz (exact F1!)
    rootFreq: 44.677,
    description: '174 BPM 2-Step DnB（B 轨进阶挑战，对速后同调 F minor）。',
  },
};

export const SEQUENCER_CHALLENGES: SequencerChallenge[] = [
  {
    id: 'seq-techno-1',
    title: '还原挑战 1 · 经典 4/4 Techno 骨架',
    style: 'techno',
    bpm: 134,
    swingPct: 0,
    prompt: '先播放示范鼓组，听出底鼓、反拍军鼓和踩镲落点，在空白网格中还原它！',
    reference: [
      [3, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0], // Kick: 1,5,9,13
      [0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0], // Snare: 5,13
      [0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1], // Closed Hat: 16th off
      [0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0], // Open Hat: upbeat
    ],
    explanation: 'Techno 的催眠推进感来自 4/4 稳底鼓 + 反拍 Open Hat（第 3/7/11/15 格）+ 轻踩镲填缝。',
  },
  {
    id: 'seq-dnb-1',
    title: '还原挑战 2 · 经典 2-Step Drum & Bass',
    style: 'dnb_2step',
    bpm: 172,
    swingPct: 0,
    prompt: '听辨经典 2-Step DnB：抓住“第 1 格 + 第 11 格切分底鼓”与“5/13 格清脆军鼓 + 幽灵轻军鼓”。',
    reference: [
      [3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0], // Kick: 1 & 11
      [0, 0, 0, 0, 3, 0, 0, 1, 0, 1, 0, 0, 3, 0, 0, 1], // Snare: 5,13 + ghosts 8,10,16
      [2, 0, 1, 0, 2, 0, 1, 0, 2, 0, 1, 0, 2, 0, 1, 0], // Closed Hat: 8ths
      [0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 2, 0], // Open Hat accents
    ],
    explanation: 'DnB 绝对不是 4/4 底鼓：第 2 下底鼓挪到第 11 格形成跳跃切分，加上力度极轻的 Ghost Snare 瞬间滚起来。',
  },
];

/**
 * MP-1.1a Single-Track Completion Challenges (ADR-012, Worked-Example Fading):
 * 8-step pure binary On/Off grid (columns 0,2,4,6,8,10,12,14 = "1 & 2 & 3 & 4 &").
 * The 3 non-target rows are pre-filled and locked so beginners focus on 1 drum voice at a time.
 */
export const SEQUENCER_COMPLETION_CHALLENGES: SingleTrackCompletionChallenge[] = [
  {
    id: 'comp-kick',
    title: '单轨填空 1/3 · 补齐 4 拍底鼓 (Kick)',
    targetRow: 0,
    stepCount: 8,
    bpm: 128,
    prompt: '军鼓和踩镲已经铺好并锁定。先点「听目标示范」，再在最上面 Kick 那一行补齐每拍 1 下的底鼓心跳！',
    hint: '提示：4/4 电子乐底鼓正好落在 1、2、3、4 四个整拍起点（不落在 "&" 半拍上）。',
    explanation: '底鼓稳稳踩住 1、2、3、4 四个主拍，这就是舞池最基础的四拍引擎（Four-on-the-Floor）。',
    reference: [
      [2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0], // Kick: 1, 2, 3, 4
      [0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0], // Snare: 2, 4 (locked)
      [2, 0, 2, 0, 2, 0, 2, 0, 2, 0, 2, 0, 2, 0, 2, 0], // Closed Hat: all 8 (locked)
      [0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0], // Open Hat: & (locked)
    ],
  },
  {
    id: 'comp-snare',
    title: '单轨填空 2/3 · 补齐反拍军鼓 (Snare)',
    targetRow: 1,
    stepCount: 8,
    bpm: 130,
    prompt: '底鼓和踩镲已锁定。听示范里清脆的“哒”声落在哪两拍，在第二行 Snare 补齐它！',
    hint: '提示：电子乐和流行乐的经典 Backbeat 军鼓落在第 2 拍和第 4 拍（跟点头时的拍手位置一模一样）。',
    explanation: '2、4 拍军鼓（Backbeat）与 1、3 拍底鼓形成“咚-哒-咚-哒”的对话张力，一听就想点头。',
    reference: [
      [2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0], // Kick: locked
      [0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0], // Snare: 2, 4
      [2, 0, 2, 0, 2, 0, 2, 0, 2, 0, 2, 0, 2, 0, 2, 0], // Closed Hat: locked
      [0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0], // Open Hat: locked
    ],
  },
  {
    id: 'comp-openhat',
    title: '单轨填空 3/3 · 补齐反拍开镲 (Open Hat)',
    targetRow: 3,
    stepCount: 8,
    bpm: 134,
    prompt: '底鼓、军鼓和闭镲已锁定。听示范里躲在底鼓缝隙中的“嘶——”声，在最下面 Open Hat 行点亮它！',
    hint: '提示：Techno 最迷人的推力来自“咚-嘶-咚-嘶”——Open Hat 全部落在 4 个 "&"（半拍）格子上！',
    explanation: '每拍之间的 "&" 反拍点亮 Open Hat，瞬间把死板的四拍敲击变成不断向前滚动的 Techno 律动。',
    reference: [
      [2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0], // Kick: locked
      [0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0], // Snare: locked
      [2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0], // Closed Hat: beats (locked)
      [0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 0], // Open Hat: all 4 "&" offbeats
    ],
  },
];


