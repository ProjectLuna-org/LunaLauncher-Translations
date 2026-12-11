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

也可以在 Luna 翻译工作台搜索词条、保存草稿并用 GitHub 账户提交 PR。工作台会在投稿人自己的公开 fork 创建分支，并向本仓库提交 PR。登录后的草稿同步到 Cloudflare D1。浏览者可以看到草稿标记和待合入 PR，草稿正文对作者可见。每次最多提交同一语言文件的 100 条译文。PR 合入后主页读取主分支译文并更新状态。[打开工作台](https://i18n.sirrus.cc/)

PR 清单向访客开放，可按状态浏览或按编号打开。详情页默认按词条对照原文、旧译文和新译文，也提供 GitHub 讨论、审核记录和文件差异。登录后使用当前用户的 GitHub 授权。作者和拥有投稿分支写权限的维护者可编辑这个 PR 中已有的译文，修改提交到原分支。有翻译仓库写权限的维护者可批准其他人的 PR、请求修改或按分支规则合并自己的 PR。[查看翻译 PR](https://i18n.sirrus.cc/pulls/)

Classic 和 NeoUI 翻译采用 [Apache 2.0](LICENSE)。工作台与 OAuth 代码采用 [MPL 2.0](LICENSE-MPL-2.0)。详细来源见 [NOTICE.md](NOTICE.md)。

## 浏览器 Agent

支持 WebMCP 的浏览器打开工作台后，可以发现 `luna_list_locales`、`luna_search_strings` 和 `luna_save_drafts`。Agent 可以分批读取指定语言的未翻译词条，并把译文写入当前浏览器的草稿。你可以用「有草稿」筛选集中审阅，然后通过站点自己的 GitHub 登录和投稿流程提交 PR。

浏览器脚本也可以使用 `window.lunaTranslations.listLocales({ project })`、`searchStrings({ project, locale, filter, offset, limit })` 和 `saveDrafts({ project, locale, entries })`。搜索结果中的 `id` 和 `forms` 分别标识词条及译文数量，每个草稿条目需要 `{ id, values }`。这些方法只会操作浏览器中的草稿。

Classic 的模板来自主项目，新增或修改源字符串时先从主项目更新模板，再用 `scripts/merge-classic.py TEMPLATE LOCALE --language LOCALE_CODE` 将现有译文合并到新模板。NeoUI 的英文 JSON 用作已有键的占位符校验基准，简体中文独有的键也保留在资源中。同步来源和许可见 [NOTICE.md](NOTICE.md)。

Luna 独有组件直接使用同一套资源，例如 Classic 的 YukariConnect、Terracotta、authlib-injector 和统一通行证都在 `classic/zh.ts`。迁移旧中文 PO 时，在合并命令里传入 `--po PO_FILE` 及使用 `lupdate -locations absolute` 提取的 `--po-locations QT_TEMPLATE`，可以按源码位置匹配重复原文。PO 导入需要 Python 的 `polib`。

## 同步 Prism 翻译

[Sync Prism translations](https://github.com/ProjectLuna-org/LunaLauncher-Translations/actions/workflows/sync-prism.yml) 每月 1 日约北京时间 10:23 运行，也支持从 `main` 手动触发。它读取 [PrismLauncher/Translations](https://github.com/PrismLauncher/Translations) 的 `master`，按上下文、源文本、消歧义注释和复数标记匹配 Classic 词条，补齐空白条目，并更新仍与上次上游版本一致的译文。上游版本记录在 [classic/prism-revision.txt](classic/prism-revision.txt)。

变更通过语言包构建后推到 `automation/prism-translations`，工作流摘要提供 PR 链接。已有打开的 PR 会随该分支更新，合并后译文才进入 `main` 的发布流程。要修改同步结果，请在贡献分支提交，自动生成的分支会在下次同步时重建。

## 构建和发布

运行 `python scripts/build.py --lrelease /path/to/lrelease`，需要 Python 3 和 Qt 6 的 `lrelease`。输出位于 `dist/`。仓库的 [GitHub Actions](https://github.com/ProjectLuna-org/LunaLauncher-Translations/actions) 会上传 `translation-packs` 产物。

Cloudflare Pages 使用 Direct Upload，项目生产分支为 `main`。从仓库根目录运行 `npm ci` 和 `npm run deploy -- --branch main` 可以一并上传 `dist/` 和 Pages Functions。在 GitHub 仓库设置 Actions 变量 `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_PAGES_PROJECT`，并设置具有 Pages 编辑权限的 `CLOUDFLARE_API_TOKEN` secret，可启用 `main` 自动发布。站点的 `/index_v2.json` 提供 Classic 索引，`/neo/index.json` 提供 NeoUI 索引。

在 Cloudflare Pages 绑定 `i18n.sirrus.cc`，并在 `sirrus.cc` 的 DNS 中把 `i18n` 的 CNAME 指向 `luna-launcher-translations.pages.dev`。在 GitHub OAuth App 设置中将 Authorization callback URL 设为 `https://i18n.sirrus.cc/api/auth/callback`。

`wrangler.toml` 中的 `SITE_ORIGIN` 和 `GITHUB_CLIENT_ID` 指定生产域名和 OAuth 应用。通过 Pages 生产环境的 secret 设置 `GITHUB_CLIENT_SECRET` 和 `SESSION_KEY`。会话密钥可用 `node -p "require('node:crypto').randomBytes(32).toString('hex')"` 生成。四项都配置后站点会开放登录。OAuth token 由 Pages Functions 使用，存放在服务器密钥加密的 HttpOnly 会话 cookie 中。

本地开发可复制 `.dev.vars.example` 到 `.dev.vars` 后运行 `npm run dev`。构建 `dist/` 后可以浏览和编辑草稿。若需测试真实登录，使用回调指向本地开发源的独立 OAuth App。启动器仍需接入新的语言包地址。

云端草稿使用 `wrangler.toml` 中的 `DRAFTS` D1 绑定。首次配置时运行 `npx wrangler d1 migrations apply luna-translation-drafts --remote`，本地测试使用 `--local`。
