# 本地接口与数据流

基地址 `http://127.0.0.1:8765`；单进程、单 worker。所有业务接口均需要 `Authorization: Bearer <本机配对令牌>`。Host 限制到回环地址，浏览器 Origin 仅允许 Chrome 扩展。无 Origin 的本地 CLI 可配对调用。OpenAPI 可在本地 `/docs` 阅读。

## 创建任务

`POST /tasks` → HTTP 202 `{"id":"任务标识"}`

```json
{
  "target": {
    "mode": "product",
    "asin": "B0HC7GD2X9",
    "brand": "",
    "model": "",
    "title": "",
    "domain": ""
  },
  "providers": ["duckduckgo", "slickdeals"],
  "force_refresh": false
}
```

`mode` 为 product/brand；品牌模式必须提供 brand/domain。ASIN 为十位大写字母或数字。最多两个活动任务，超出返回 429。字段限制及校验规则由 OpenAPI Schema 给出。

## 进度与取消

- `GET /tasks/{id}`：返回 target、queries、provider_runs、results、completed、total、status 和时间信息。
- `DELETE /tasks/{id}`：取消尚在进行的工作并保留已发现结果。已结束任务不会改写状态。未知任务返回 404。
- `GET /health`：配对检查、版本、实验状态、来源配置及付费请求禁用状态。

任务状态：queued / running / completed / partial / failed / cancelled。
来源状态：not_executed / running / success / no_results / timeout / rate_limited / access_failed。跳过扩展、取消、无凭据分别保留原因；来源请求失败不存缓存。

## 结果与证据

每条结果包含 title、snippet、url、canonical_url、provider、providers、query、queries、retrieved_at、published_at、score、level、reasons、content_types、is_mirror、page_status、evidence_scope、relation_scope、platform。RSS 还保留摘要中最多 20 个公开 outbound_links，供商品链接匹配，不自动访问。

`level` 为 high / possible / low；`evidence_scope` 为 search_snippet / rss_excerpt。分值与内容类型彼此独立，促销词不能单独令结果高相关。相同 URL 合并来源与查询；保留商品身份参数，仅移除明确追踪参数和 fragment。

`relation_scope` 为 product / brand / unrelated，表示目标关联层级；转载标记仍独立存在。`platform` 来自结果URL的真实域名，不由检索入口数量推断。

Provider 输入为 query，固定地区 US、英文、10 秒超时和每次最多 10 条。网页来源最多8条查询，Slickdeals使用1至3条专用查询，不接收site:等网页语法。0.2的时间范围为结果端按来源明确提供的published_at筛选；不是对搜索源历史索引完整性的承诺。未知时间可由用户选择包含或排除，统计与导出同步筛选。

JSON 缓存由 provider/query/locale 键隔离，SQLite 24 小时有效。强制刷新跳过读缓存，结果仍更新缓存。导出在扩展本机生成，不上传服务端；CSV 为 UTF-8 BOM，危险公式起始字符加单引号。


## 0.2.1扩展

`POST /products/resolve` 接收 `{ "asin": "B0F4QFJC3D" }`，需配对鉴权；返回商品身份或明确unavailable，受限时不绕过验证。任务创建可加 `channels`（deals/reddit/youtube/tiktok/media/social）与 `depth`（standard/deep）。查询前补全身份，任务返回identity_status、identity_source及必要提示，target为补全后的实际目标。深度网页查询最多18组，Brave仍最多8组；社区检索独立最多3条。只有裸ASIN且识别失败时不进行通用词扩展。
