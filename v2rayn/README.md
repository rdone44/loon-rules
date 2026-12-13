# v2rayN 远程分流规则（Xray）

`routing.json` 是面向 **v2rayN（Xray 内核）** 的跨设备云端分流规则集，按固定**地区策略组名**分流，不绑定带随机后缀的单节点名，换电脑或更新订阅后无需重改规则。

- **Raw 地址**：`https://raw.githubusercontent.com/rdone44/loon-rules/main/v2rayn/routing.json`
- **推荐域名策略（DomainStrategy）**：`IPIfNonMatch`

## 新电脑两步上手

### 1. 建立 3 个同名地区策略组

在 v2rayN 主界面点击「服务器」→「添加策略组」（`PolicyGroup`），分别新建以下 3 个策略组（**别名必须与下方完全一致**）：

| 策略组名称 | 承接服务 | 推荐策略 | 推荐正则（按订阅内节点命名调整） |
|---|---|---|---|
| `美国自动` | Gemini / Google AI Studio / Grok / Cursor / Meta AI / Labs | `最低延迟 (LeastPing)` 或 `故障转移 (Fallback)` | 匹配美国节点，排除 `tu5\|anytls` |
| `日本自动` | OpenAI / Trae / Bybit / Binance / AnyRouter | `最低延迟 (LeastPing)` 或 `故障转移 (Fallback)` | 匹配日本节点，排除 `tu5\|anytls` |
| `德国自动` | YouTube | `最低延迟 (LeastPing)` 或 `故障转移 (Fallback)` | 匹配德国节点，排除 `tu5\|anytls` |

> **注意（v2rayN 7.x + Xray）**：
> - 策略组须选择具体的子订阅（留空子订阅不会跨订阅匹配）或手动加入子节点。
> - Xray 内核不支持 `TUIC`（`tu5`）与 `AnyTLS`（`anytls`）协议，正则建议加上负向前瞻 `^(?!.*(?:tu5|anytls))` 避免启动产生协议不兼容告警。
> - 策略组建议保留在「全部」分组下（不归属单个订阅），更新订阅时不会被清理。

### 2. 导入云端路由规则集

1. 打开「设置」→「路由设置」，点击「添加」。
2. **别名**：任意（如 `GitHub云端分流 (loon-rules)`）。
3. **域名策略**：选择 `IPIfNonMatch`。
4. **URL**：填入 `https://raw.githubusercontent.com/rdone44/loon-rules/main/v2rayn/routing.json`。
5. 点击「从 URL 导入规则」→「确定」保存，并将该规则集设为**活动路由规则**。

后续规则更新时，只需打开该规则集再点一次「从 URL 导入规则」覆盖即可。

## 规则分层说明

规则自上而下匹配：

1. `01-阻断QUIC (UDP 443)` → `block`：避免浏览器 HTTP/3 绕过代理或连接不稳定。
2. `02-常用直连 (PayPal/AppleID/自选直连)` → `direct`：PayPal、AppleID 与公开自选直连域名。
3. `03-美国自动 (Gemini/Grok/Meta/Labs)` → `美国自动`：Gemini、AI Studio、Grok/xAI、Cursor、Meta AI、Google Labs/Flow/Veo 等。
4. `04-日本自动 (OpenAI/Trae/加密货币)` → `日本自动`：OpenAI、Trae、Bybit、Binance、MuseWallet/MusePay、AnyRouter 等。
5. `05-德国自动 (YouTube)` → `德国自动`：`geosite:youtube`。
6. `06-Google与默认代理保护` → `proxy`：`geosite:google` 等需要走当前默认代理的站点（测速站点亦跟随默认代理，不单独分流）。
7. `07-局域网与大陆域名直连` → `direct`：`geosite:private`、国内公共 DNS 域名、`geosite:cn`。
8. `08-局域网与大陆IP直连` → `direct`：`geoip:private`、国内公共 DNS IP、`geoip:cn`（与域名规则分离，避免 Xray 同条规则交集匹配）。

## 生成与脱敏约定

- `v2rayn/routing.json` 由 `scripts/build-rule-tables.mjs` 统一生成，自动同步 `rules/exceptions.csv` 与 `rules/personal.csv` 中的公开域名。
- 生成脚本会自动过滤所有私有节点子域名；请勿向本仓库提交任何真实订阅地址、节点 IP、凭据或私有域名。
