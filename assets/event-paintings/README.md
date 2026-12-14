# 历史事件配图目录

存放每日自动生成的 1840–1920 全球历史事件写实油画风配图，随站点仓库同步到 GitHub 与 Gitee 两个远端。

## 目录结构

```
assets/event-paintings/
├── prompt-history-oilpainting.md   # 通用风格基底提示词（中文 / 英文）与禁忌项
├── events.json                     # 事件池：年份、地区、标题、画面场景短句
├── used.json                       # 已使用事件 id 与最近生成日期，避免重复选题
├── README.md
└── YYYY-MM-DD/
    ├── 01.png … 10.png             # 当日 10 张配图，16:9，1920 × 1080
    └── manifest.json               # 当日清单：事件 id、年份、地区、标题、场景、提示词、图片来源链接
```

## 命名与生成规则

- 每日轮换 10 个未使用事件；事件用尽后清空 `used_ids` 重新开始。
- 单幅只表现一个事件场景；画面内不出现标题文字、编号与水印。
- 风格以 `prompt-history-oilpainting.md` 基底为准；禁忌项包括现代物件、鲜艳纯色、卡通二次元、血腥特写、暖黄滤镜。
- `index.html.bak*` 备份文件不入库；提交只暂存本目录内容。

## 远端

- GitHub：`wanzuan6767878/ai-nav`，远端分支 `main`。
- Gitee：`wanzuan1533430299/ai-nav`，远端分支 `master`。
- 推送凭据保存在仓库之外的本机私有配置中，不写入本目录、提交信息或页面文件。
