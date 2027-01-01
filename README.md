# Miai Riichi 复盘分析增强

为 [riichi.miai.moe](https://riichi.miai.moe/) 提供基于期望价值损失（EV Loss / `pt`）的单局复盘分析与多局统计。

## 安装

需要 Tampermonkey、Violentmonkey 等用户脚本管理器：

- [安装 miai-rating.user.js](https://raw.githubusercontent.com/windsnn/miai-rating/main/miai-rating.user.js)

## 界面预览

<p>
  <img src="https://raw.githubusercontent.com/windsnn/miai-rating/main/screenshots/current-analysis.png" alt="本局分析" width="420" />
</p>
<p>
  <img src="https://raw.githubusercontent.com/windsnn/miai-rating/main/screenshots/multi-game-stats.png" alt="多局统计" width="420" />
</p>
<p>
  <img src="https://raw.githubusercontent.com/windsnn/miai-rating/main/screenshots/random-quiz.png" alt="随机何切" width="560" />
</p>

## 功能

### 单局分析
- **失分统计**：汇总手均损失、总损失、严重/致命失误数及五档失分分布。
- **失分清单**：按失分排序列出差异手，支持阈值与恶手筛选；点击条目跳转至所选模型的对应局面，并记录「上次」与「已看」复盘进度。
- **分项与模型对比**：支持按「全部决策」「仅打牌」「副露 / 立直」筛选；同局加载过多个模型时可在面板内切换。
- **参考评分**：附 NAGA 差值相似度、概率相似度评分、传统 NAGA 相似度与 Mortal 风格 Rating。

### 多局统计
- **自动记录**：打开复盘页自动记入本地，首页可直接打开面板查看。
- **分规则汇总**：四麻与三麻独立统计，支持按玩家、模型与时间段筛选，提供长期手均损失、场均损失、场均失误及跨规则归一化评级。

### 随机何切
- 从已保存的失误、严重与致命失误（≥0.3pt）中随机出题，点选后列出该局所有已分析 AI 的选择；题面快照存于浏览器 `IndexedDB`，随 JSON 备份一并导出恢复。

## 说明

- 悬浮按钮与桌面端面板标题栏可拖拽调整位置。
- 历史记录与何切题库分别保存在浏览器本地 `localStorage` 与 `IndexedDB`，可在多局统计面板中按当前玩家通过 JSON 一并备份与恢复。

## License

[MIT](https://github.com/windsnn/miai-rating/blob/main/LICENSE)
