# 站外反查 0.3.0 · 双模式试用版

首次安装只下载这一个完整包，已包含扩展、源码和可选后端。不需要再下载第二个扩展包。

## 基础模式：不需要 Python、服务或令牌

1. 解压到固定文件夹。
2. Chrome 打开 chrome://extensions，开启开发者模式，加载包内 extension 文件夹。
3. 刷新 Amazon US 商品页，打开站外反查，点击读取当前商品。
4. 保持基础模式，开始反查。首次按 Chrome 提示授予 Google、Bing 和 Slickdeals 的访问权限。
5. 点渠道卡片查看结果，需要时点击核验此链接，单独授权该候选网站。

已有开发版：在 Chrome 扩展管理页刷新 .output/chrome-mv3，再刷新 Amazon 页面。如果之前加载的是另一份解压目录，请加载本包 extension。

默认标准模式，最多 8 条网页查询，深度最多 18 条；Deal 范围另有 RSS 查询。基础模式标准约 60 秒上限、深度约 90 秒上限，正在收尾的请求可能增加等待时间。查询时请保留工作台；关闭会中止基础任务。

免费网页来源可能受限。普通 HTML 不可识别时，会临时打开搜索标签页读取已加载结果，随后关闭；验证码和同意页不自动处理。Google/Bing 定向查询不等于各社交平台专用 API。

提供 24 小时缓存、强制刷新、取消、已完成查询恢复、渠道汇总与筛选导出。转载与商品/品牌线索分开。促销词本身不能证明商品相关。

核验按钮读取候选 HTML 正文与出站 Amazon 链接。读过正文不等于确认付费推广。动态内容、登录、跳转和短链接仍可能无法核验，请打开原文确认。

## 可选增强模式

只有需要后端的 API 与缓存功能时，才安装完整版 Python 3.12+，运行安装运行环境.cmd 和启动服务.cmd，把当前服务窗口的令牌粘贴到插件连接设置，并切换到增强模式。本地服务只监听 127.0.0.1:8765。

原有 DDG、Slickdeals、Brave 保留，新增 Serper Google 搜索适配器。密钥仅保存在后端，不填进扩展。未配置密钥与确认额度的 API 不会请求。

Serper 配置：在启动服务的同一 PowerShell 窗口设置 SERPER_API_KEY、SERPER_FREE_CONFIRMED=1、SERPER_FREE_REQUESTS=0。最后运行 scripts/start.ps1。上限 0 禁止请求；只有自行核实剩余试用额度后才改成正整数。本地累计试用上限不会按月重置，也不知道同一账户在其他工具的用量，不能代替账单。当前没有配置或消耗付费 API。界面 ¥100 是规划预算，不是余额。

## 实测限制

功能测试通过，但搜索质量未通过正式验收。当前隔离网络下 Google 要求验证、RSS 403、Bing 返回候选；三个业务 ASIN 暂无确认相关结果。已知灯串对照帖未找回。不能把未找到当作没有推广，也不能宣称召回率已提升。

详见 reports/v0.3.0/VALIDATION.md 和 browser-smoke.json。功能自动化使用隔离、预授权的测试副本；正式扩展首次权限弹窗需要用户手动接受。

## 开发与源码

开发构建需要 Node.js 22.12+：npm ci、npm run typecheck、npm run zip。
后端测试：.venv/Scripts/python.exe -m pytest tests -q。
前端测试：node --test tests/*.test.mjs。

基础引擎 utils/browser-search.ts；搜索标签页 entrypoints/background.ts；界面 entrypoints/sidepanel/App.tsx；增强服务 backend/。包内含可读源码及 THIRD_PARTY_LICENSES.txt，不含用户数据和凭据。未复制第三方脚本代码。
