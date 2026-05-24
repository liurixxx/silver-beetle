# 银甲虫

银甲虫是一个 Windows 本地个人上下文助理。它在本机采集窗口、应用、文档、剪贴板摘要和屏幕摘要，把一天的工作整理成日报、项目档案和可问答的本地记忆。

## 功能

- 本地记录当前应用、窗口标题、活跃状态和浏览器域名
- 读取 Word/WPS 当前文档正文，用于本地总结
- 使用本地 Ollama 模型总结屏幕和剪贴板内容
- 生成每日 Markdown 简报
- 按项目自动归档，生成项目 `index.md`、`memory.json` 和每日档案
- 提供本地网页面板：`http://localhost:4788`
- 数据默认保存到当前用户的 `Documents\DailyAgent`

## 运行

```powershell
npm install
npm start
```

## 检查

```powershell
npm run check
npm run smoke
npm run electron:sqlite-check
```

## 本地数据目录

运行时数据会写入：

```text
%USERPROFILE%\Documents\DailyAgent
```

主要子目录：

```text
data      SQLite 数据库
reports   每日简报
memory    每日长期记忆
projects  项目档案
```

这些目录不应该上传到 GitHub。

## 隐私说明

银甲虫默认只在本机运行，不上传数据。截图只用于发送给本地 Ollama 视觉模型分析，不长期保存截图。剪贴板正文只用于本地总结，不保存原文。

上传公开仓库前，请确认没有提交 `Documents\DailyAgent` 运行数据、数据库、日志、个人项目档案或 `node_modules`。
