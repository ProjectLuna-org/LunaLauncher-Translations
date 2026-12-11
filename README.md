# Luna Launcher 翻译

Luna Launcher 的 Classic UI 和 NeoUI 翻译资源。翻译通过 GitHub pull request 审阅，合并后由 GitHub Actions 构建语言包。

| 界面 | 源文件 | 语言包 |
| --- | --- | --- |
| Classic UI | `classic/template.ts` 与各语言的 Qt Linguist `.ts` | `index_v2.json` 与索引指向的 `.class`（Qt `.qm`） |
| NeoUI | `neo/` 下的嵌套 JSON，目前收录简体中文和英语 | `neo/index.json` 与各语言 JSON |

## 贡献翻译

1. Fork 本仓库，在自己的分支编辑对应语言文件。
2. Classic UI 使用 Qt Linguist，保留 `context`、`source`、`comment` 和复数标记，确认完成的译文可去掉 `type="unfinished"`。NeoUI 保留 JSON 键及嵌套结构，新增语言以 `en-US.json` 为参考。两个界面均需保留源文的占位符，例如 `%1`、`%n` 和 `{name}`。
3. 运行 `python scripts/build.py --check`，然后向本仓库的 `main` 提交 PR。PR 会自动校验并构建语言包。使用 LLM 起草时，请在提交前审阅术语、上下文和变量。

Classic 的模板来自主项目，新增或修改源字符串时先从主项目更新模板，再用 `scripts/merge-classic.py TEMPLATE LOCALE --language LOCALE_CODE` 将现有译文合并到新模板。NeoUI 的英文 JSON 用作已有键的占位符校验基准，简体中文独有的键也保留在资源中。同步来源和许可见 [NOTICE.md](NOTICE.md)。

Luna 独有组件直接使用同一套资源，例如 Classic 的 YukariConnect、Terracotta、authlib-injector 和统一通行证都在 `classic/zh.ts`。迁移旧中文 PO 时，在合并命令里传入 `--po PO_FILE` 及使用 `lupdate -locations absolute` 提取的 `--po-locations QT_TEMPLATE`，可以按源码位置匹配重复原文。PO 导入需要 Python 的 `polib`。

## 同步 Prism 翻译

[Sync Prism translations](https://github.com/ProjectLuna-org/LunaLauncher-Translations/actions/workflows/sync-prism.yml) 每月 1 日约北京时间 10:23 运行，也支持从 `main` 手动触发。它读取 [PrismLauncher/Translations](https://github.com/PrismLauncher/Translations) 的 `master`，按上下文、源文本、消歧义注释和复数标记匹配 Classic 词条，补齐空白条目，并更新仍与上次上游版本一致的译文。上游版本记录在 [classic/prism-revision.txt](classic/prism-revision.txt)。

变更通过语言包构建后推到 `automation/prism-translations`，工作流摘要提供 PR 链接。已有打开的 PR 会随该分支更新，合并后译文才进入 `main` 的发布流程。要修改同步结果，请在贡献分支提交，自动生成的分支会在下次同步时重建。

## 构建和发布

运行 `python scripts/build.py --lrelease /path/to/lrelease`，需要 Python 3 和 Qt 6 的 `lrelease`。输出位于 `dist/`。仓库的 [GitHub Actions](https://github.com/ProjectLuna-org/LunaLauncher-Translations/actions) 会上传 `translation-packs` 产物。

Cloudflare Pages 使用 Direct Upload。创建生产分支为 `main` 的项目后，在 GitHub 仓库设置 Actions 变量 `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_PAGES_PROJECT`，并设置有该账户 Pages 编辑权限的 `CLOUDFLARE_API_TOKEN` secret。之后每次 `main` 构建通过都会发布到该项目，站点根路径提供 Classic 索引，`/neo/index.json` 提供 NeoUI 索引。

当前通过 GitHub fork 和 PR 贡献译文。启动器接入站点资源和站内 GitHub OAuth 编辑入口需要后续接入。
