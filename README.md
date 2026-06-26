# Roblox测试1.0

一个面向 Roblox 游戏调研场景的自动化报告工具。

输入方式有两种：

1. 给定游戏名称，工具自动去 YouTube 搜索相关视频、抓字幕、筛选候选并生成报告。
2. 直接给定一个或多个 YouTube 视频链接，工具抓字幕后生成报告。

输出内容聚焦在这些字段：

- 游戏名称
- 游戏状态：已发布 / 内测中 / 待确认
- 上线时间：如字幕中有明确信息
- 游戏玩法
- 在线 AFK 收益
- UgPhone 挂机方式

## 适用场景

- 快速做 Roblox 新游调研
- 对同一款游戏的多个视频口播做汇总
- 为后续网站、表格、运营看板准备结构化报告

## 目录结构

```text
Roblox测试1.0/
├─ config/
│  └─ example.config.json
├─ docs/
│  ├─ 使用手册.md
│  └─ 发布前检查清单.md
├─ examples/
│  ├─ urls.example.txt
│  └─ sample-output/
├─ lib/
├─ tools/
├─ .env.example
├─ .gitignore
├─ LICENSE
└─ package.json
```

## 环境要求

- Node.js `18+`
- 可访问 YouTube
- 可选：`DOWNSUB_SECRET`

说明：

- 公开版已经去掉硬编码的 DownSub 密钥。
- 如果没有配置 `DOWNSUB_SECRET`，工具会优先走 YouTube 直连字幕方案。
- 如果配置了 `DOWNSUB_SECRET`，则会优先尝试 DownSub，再回退到 YouTube 方案。

## 快速开始

这套仓库的推荐入口是通过 Codex 对话驱动，而不是你自己手动逐条执行脚本。

标准流程：

1. 下载代码包
2. 接入 Codex
3. 在 Codex 中指定当前项目文件夹
4. 在对话框中直接输入任务指令

推荐指令：

```text
请测试 Anime Expeditions 并输出报告。请先在 YouTube 搜索高相关视频，自动抓取可用字幕并完成分析。最终输出结果放在当前文件夹中以游戏名命名的同名路径下；如果该路径不存在，请自动创建。
```

更完整的推荐指令模板见：

- [使用手册](/D:/Documents/游戏测试/Roblox测试1.0/docs/使用手册.md)

如果你确实需要直接运行脚本，也可以使用：

```powershell
node .\tools\game-search-report.js --config .\config\example.config.json --game-name "Anime Expeditions"
node .\tools\downsub-report.js --config .\config\example.config.json --file .\examples\urls.example.txt
```

## 主要输出

按游戏名搜索时，结果默认写入 `game/<游戏名>/batch-时间戳/`：

- `report.md`
- `report.json`
- `all-transcripts.txt`
- `search-results.json`
- `ranked-videos.json`
- `selected-videos.txt`
- `transcripts/*.txt`

按 URL 直接生成时，结果默认写入 `output/batch-时间戳/`：

- `report.md`
- `report.json`
- `all-transcripts.txt`
- `transcripts/*.txt`

## 示例输出

已附一份 `Anime Expeditions` 样例：

- [report.md](/D:/Documents/游戏测试/Roblox测试1.0/examples/sample-output/anime-expeditions/report.md)
- [report.json](/D:/Documents/游戏测试/Roblox测试1.0/examples/sample-output/anime-expeditions/report.json)
- [selected-videos.txt](/D:/Documents/游戏测试/Roblox测试1.0/examples/sample-output/anime-expeditions/selected-videos.txt)

## 当前限制

- 报告依赖字幕文本质量，强画面弱口播的视频会降低结论可靠度。
- 游戏状态、上线时间、UgPhone 适配判断仍属于启发式结论，不是官方数据。
- `UgPhone` 场景里，抽卡界面和挂机界面的自动操作语义仍建议继续收紧。
- 如果目标视频没有可用字幕，相关候选会被淘汰。

## 发布建议

公开到 GitHub 前，先看：

- [使用手册](/D:/Documents/游戏测试/Roblox测试1.0/docs/使用手册.md)
- [发布前检查清单](/D:/Documents/游戏测试/Roblox测试1.0/docs/发布前检查清单.md)
