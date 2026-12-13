import { readFileSync } from "node:fs";
import { parse, stringify } from "yaml";
import worker from "./src/index.js";

const b64 = (text) => Buffer.from(text, "utf8").toString("base64");

// 夹具直接用仓库里的真实模板。以前这里自己手搓了一份带「🚀 节点选择」的最小模板，
// 模板改名后测试照样绿，线上地区组却全成了没人引用的死配置。
const CLASH_TEMPLATE = parse(readFileSync(new URL("../clash/clash-remote.yaml", import.meta.url), "utf8"));

let currentConfig = stringify(CLASH_TEMPLATE);

const SINGBOX_TEMPLATE = {
  log: { level: "info", timestamp: true },
  dns: {
    servers: [
      { tag: "dns-remote", type: "https", server: "doh.pub", detour: "节点选择" },
      { tag: "dns-direct", type: "local" },
    ],
    final: "dns-remote",
  },
  inbounds: [
    { type: "tun", tag: "tun-in", address: ["172.19.0.1/30"], auto_route: true },
  ],
  outbounds: [
    { type: "selector", tag: "节点选择", outbounds: ["自动选择", "direct"] },
    { type: "urltest", tag: "自动选择", outbounds: [], url: "https://www.gstatic.com/generate_204" },
    { type: "selector", tag: "🤖 AI 服务", outbounds: ["自动选择", "direct"] },
    { type: "direct", tag: "direct" },
  ],
  route: {
    auto_detect_interface: true,
    default_domain_resolver: "dns-direct",
    final: "节点选择",
    rules: [
      { inbound: "tun-in", action: "sniff" },
      { rule_set: "ai", outbound: "🤖 AI 服务" },
    ],
  },
  experimental: { cache_file: { enabled: true } },
};

const SUBSCRIPTION = [
  `ss://${b64("aes-256-gcm:pw")}@203.0.113.10:8388#Test-A`,
  "trojan://pw@203.0.113.11:443#Test-B",
  `ss://${b64("aes-256-gcm:pw")}@203.0.113.12:8388#${encodeURIComponent("🇭🇰 香港 01")}`,
  `ss://${b64("aes-256-gcm:pw")}@203.0.113.13:8388#${encodeURIComponent("🇯🇵 日本 01")}`,
].join("\n");

// 带地区名的节点，用于验证 sing-box 侧地区组

const store = new Map();
const env = {
  ACCESS_TOKEN: "test-token",
  SUBSCRIPTION_URL: "",
  CONFIG_URL: "https://example.com/config-a.yaml",
  CONFIG_SINGBOX_URL: "https://example.com/singbox-a.json",
  CACHE_TTL: "0",
  PROFILES: {
    async get(key) {
      return store.get(key) ?? null;
    },
    async put(key, value) {
      store.set(key, String(value));
    },
    async delete(key) {
      store.delete(key);
    },
  },
};

// sing-box 夹具可替换，用来测「同名 outbound 类型不对」等回归
let singboxFixture = SINGBOX_TEMPLATE;

const ctx = { waitUntil() {}, passThroughOnException() {} };

let singboxTemplateFetches = 0;
globalThis.fetch = async (input) => {
  const url = String(input);
  if (url.includes("config-a.yaml")) {
    return new Response(currentConfig, { status: 200, headers: { "content-type": "text/yaml" } });
  }
  if (url.includes("singbox-a.json")) {
    singboxTemplateFetches += 1;
    return new Response(JSON.stringify(singboxFixture), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (url.includes("provider.example.com")) {
    return new Response(b64(SUBSCRIPTION), { status: 200 });
  }
  return new Response("unexpected " + url, { status: 500 });
};

const base = "https://gateway.example.com";
const headers = { authorization: "Bearer test-token", "content-type": "application/json" };

let response = await worker.fetch(
  new Request(`${base}/api/settings`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      config: "https://example.com/config-a.yaml",
      url: "https://provider.example.com/sub",
    }),
  }),
  env,
  ctx,
);
console.log("save settings:", response.status, await response.text());

response = await worker.fetch(new Request(`${base}/api/settings`, { headers }), env, ctx);
console.log("get settings:", response.status, await response.text());

// 断言容器放在最前面，Clash 和 sing-box 两段共用
const assetProblems = [];
const check = (condition, label) => { if (!condition) assetProblems.push(label); };

response = await worker.fetch(new Request(`${base}/sub?token=test-token`), env, ctx);
let config = parse(await response.text());
const groups = config["proxy-groups"] || [];
const mainGroup = groups.find((g) => g.name === "节点选择");
const clashRegion = groups.filter((g) => /^🇭🇰|^🇯🇵/.test(g.name));
console.log(
  "sub:",
  response.status,
  "| proxies:",
  config.proxies?.length,
  "| groups:",
  groups.length,
  "| 地区组:",
  clashRegion.map((g) => g.name).join(" "),
  "| 节点选择:",
  JSON.stringify(mainGroup?.proxies),
  "| personal 下载出口:",
  config["rule-providers"]["personal-direct"]?.proxy,
  "| rules[0]:",
  config.rules?.[0],
);
check(response.status === 200, `sub 返回 ${response.status}`);
check(config.proxies?.length === 4, `sub 节点数不是 4：${config.proxies?.length}`);
check(!config["proxy-providers"], "sub 应内联节点并移除 proxy-providers");
check(groups.every((g) => !g.use), "sub 仍残留 use: [remote] 的组");
check(groups.some((g) => g.name === "Meta"), "sub 丢了真实模板里的 Meta 组（夹具没走真实模板）");
check(clashRegion.length === 2, `sub 没有按节点名生成地区组：${clashRegion.length}`);
check(
  clashRegion.length > 0 && clashRegion.every((g) => mainGroup?.proxies?.includes(g.name)),
  "地区组未挂进节点选择",
);
check(config["rule-providers"]["personal-direct"]?.proxy === "节点选择", "personal 规则表下载出口不是节点选择");
check(
  String(config.rules?.[0] || "").startsWith("RULE-SET,personal-direct,"),
  "personal 规则没有置顶",
);

response = await worker.fetch(new Request(`${base}/provider?token=test-token`), env, ctx);
console.log("provider:", response.status, "| nodes:", parse(await response.text()).proxies.map((p) => p.name).join(", "));

/* ---- sing-box 订阅 ---- */
response = await worker.fetch(new Request(`${base}/singbox?token=test-token`), env, ctx);
const sbConfig = JSON.parse(await response.text());
const sbUrltest = sbConfig.outbounds.find((o) => o.type === "urltest");
const sbRegion = sbConfig.outbounds.filter((o) => o.type === "urltest" && o.tag !== sbUrltest.tag);
console.log(
  "singbox:",
  response.status,
  "| content-type:",
  response.headers.get("content-type"),
  "| nodes:",
  sbConfig.outbounds.filter((o) => !["selector", "urltest", "direct", "block"].includes(o.type)).length,
  "| inbounds:",
  sbConfig.inbounds === undefined ? "removed" : "present",
  "| 自动选择 members:",
  sbUrltest.outbounds.length,
  "| 地区组:",
  sbRegion.length,
  "| 绑定 inbound 的规则:",
  (sbConfig.route.rules || []).filter((r) => r.inbound).length,
);

check(response.status === 200, "singbox 状态码非 200");
check(response.headers.get("content-type").includes("json"), "singbox content-type 不是 json");
check(sbConfig.inbounds === undefined, "singbox 配置没有去掉 inbounds");
check(sbUrltest.outbounds.length > 0, "singbox 自动选择没有成员");
check(sbRegion.length > 0, "singbox 没有生成地区组（节点名含 🇭🇰/🇯🇵）");
check(
  sbConfig.outbounds.some((o) => o.tag === "🇭🇰 香港") && sbConfig.outbounds.some((o) => o.tag === "🇯🇵 日本"),
  "地区组未按节点名生成",
);
const sbMain = sbConfig.outbounds.find((o) => o.tag === "节点选择");
for (const group of sbRegion) {
  check(sbMain.outbounds.includes(group.tag), `地区组 ${group.tag} 未挂进 节点选择`);
}
check((sbUrltest.outbounds || []).every((tag) => sbConfig.outbounds.some((o) => o.tag === tag)), "自动选择引用了不存在的 tag");
check((sbConfig.route.rules || []).every((r) => !r.inbound), "singbox 规则仍限定 inbound");
check((sbConfig.route.rules || []).some((r) => r.action === "sniff"), "singbox 缺少 sniff 规则");
for (const group of sbRegion) {
  check(group.outbounds.length > 0, `地区组 ${group.tag} 没有成员`);
  check(group.outbounds.every((tag) => sbConfig.outbounds.some((o) => o.tag === tag)), `地区组 ${group.tag} 引用了不存在的 tag`);
}

// Satelite 的订阅解析只需要真实出站节点，不能包含策略组或内置出口。
const templateFetchesBeforeNodes = singboxTemplateFetches;
response = await worker.fetch(new Request(`${base}/singbox?token=test-token&format=nodes`), env, ctx);
const sateliteConfig = await response.json();
const expectedNodes = sbConfig.outbounds.filter((outbound) => typeof outbound.server === "string");
check(response.status === 200, `sing-box 节点订阅返回 ${response.status}`);
check(response.headers.get("content-type")?.includes("application/json"), "节点订阅不是 JSON");
check(response.headers.get("cache-control") === "no-store", "节点订阅应禁止缓存");
check(Object.keys(sateliteConfig).length === 1 && Array.isArray(sateliteConfig.outbounds), "节点订阅应只包含 outbounds 数组");
check(JSON.stringify(sateliteConfig.outbounds) === JSON.stringify(expectedNodes), "节点订阅与完整配置中的实际节点不一致");
check(sateliteConfig.outbounds.every((outbound) => typeof outbound.server === "string"), "节点订阅包含策略组或内置出口");
check(Number(response.headers.get("x-node-count")) === expectedNodes.length, "节点订阅数量头不正确");
check(singboxTemplateFetches === templateFetchesBeforeNodes, "节点订阅不应依赖完整配置模板");

// 无 token 必须 401，节点订阅同样需要认证。
response = await worker.fetch(new Request(`${base}/singbox`), env, ctx);
check(response.status === 401, `singbox 无 token 返回 ${response.status}，应为 401`);
response = await worker.fetch(new Request(`${base}/singbox?format=nodes`), env, ctx);
check(response.status === 401, `singbox 节点订阅无 token 返回 ${response.status}，应为 401`);

// 热更新：在真实模板上追加一个组，验证 /sub 每次都回源、不吃旧缓存
const hotDoc = structuredClone(CLASH_TEMPLATE);
hotDoc["proxy-groups"].push({ name: "🆕 新分组", type: "select", proxies: ["DIRECT"] });
currentConfig = stringify(hotDoc);
response = await worker.fetch(new Request(`${base}/sub?token=test-token`), env, ctx);
config = parse(await response.text());
console.log("hot update:", response.status, "| new group:", config["proxy-groups"].some((g) => g.name === "🆕 新分组"));
check(config["proxy-groups"].some((g) => g.name === "🆕 新分组"), "sub 没有热更新到新模板");

/* ---- 主组校验：名字对但类型不对必须 502；自定义模板可用 MAIN_GROUP 覆盖 ---- */
const subOnce = async () => {
  const res = await worker.fetch(new Request(`${base}/sub?token=test-token`), env, ctx);
  return { status: res.status, body: await res.text() };
};
const withClash = (mutate) => {
  const doc = structuredClone(CLASH_TEMPLATE);
  mutate(doc);
  return stringify(doc);
};

// (1) 同名组是 url-test → 502（不能把地区组挂进测速组）
currentConfig = withClash((doc) => {
  doc["proxy-groups"].find((g) => g.name === "节点选择").type = "url-test";
});
let mainRes = await subOnce();
console.log("clash 同名 urltest 组:", mainRes.status, "|", mainRes.body.trim().slice(0, 70));
check(mainRes.status === 502, `同名 urltest 组应 502，实得 ${mainRes.status}`);
check(mainRes.body.includes("url-test") || mainRes.body.includes("类型"), "502 文案没说明类型原因");

// (2) 没有主组、未设 MAIN_GROUP → 502
currentConfig = withClash((doc) => {
  doc["proxy-groups"] = doc["proxy-groups"].filter((g) => g.name !== "节点选择");
});
mainRes = await subOnce();
console.log("clash 缺主组:", mainRes.status, "|", mainRes.body.trim().slice(0, 60));
check(mainRes.status === 502, `缺主组应 502，实得 ${mainRes.status}`);

// (3) 没有主组、MAIN_GROUP 指向存在的 select 组 → 200，地区组挂进该组
env.MAIN_GROUP = "个人";
mainRes = await subOnce();
const customCfg = parse(mainRes.body);
const customMain = (customCfg["proxy-groups"] || []).find((g) => g.name === "个人");
const customRegion = (customCfg["proxy-groups"] || []).filter((g) => /^🇭🇰|^🇯🇵/.test(g.name));
console.log(
  "clash MAIN_GROUP=个人:",
  mainRes.status,
  "| 地区组:",
  customRegion.map((g) => g.name).join(" "),
  "| 个人:",
  JSON.stringify(customMain?.proxies),
);
check(mainRes.status === 200, `MAIN_GROUP 覆盖后应 200，实得 ${mainRes.status}`);
check(
  customRegion.length === 2 && customRegion.every((g) => customMain?.proxies?.includes(g.name)),
  "MAIN_GROUP 覆盖后地区组没挂进该组",
);
delete env.MAIN_GROUP;

// (4) sing-box：同名 outbound 是 urltest → 502
const badSingbox = structuredClone(SINGBOX_TEMPLATE);
badSingbox.outbounds.find((o) => o.tag === "节点选择").type = "urltest";
singboxFixture = badSingbox;
let sbBad = await worker.fetch(new Request(`${base}/singbox?token=test-token`), env, ctx);
const sbBadBody = await sbBad.text();
console.log("singbox 同名 urltest outbound:", sbBad.status, "|", sbBadBody.trim().slice(0, 70));
check(sbBad.status === 502, `sing-box 同名 urltest 应 502，实得 ${sbBad.status}`);
check(sbBadBody.includes("url-test") || sbBadBody.includes("selector"), "sing-box 502 文案没说明类型原因");

// (5) sing-box：自定义模板改名后 set MAIN_GROUP → 200，地区组挂进该 outbound
const renamedSingbox = structuredClone(SINGBOX_TEMPLATE);
const renamed = renamedSingbox.outbounds.find((o) => o.tag === "节点选择");
renamed.tag = "我的代理";
renamedSingbox.route.final = "我的代理";
singboxFixture = renamedSingbox;
env.MAIN_GROUP = "我的代理";
sbBad = await worker.fetch(new Request(`${base}/singbox?token=test-token`), env, ctx);
const sbCustom = await sbBad.json().catch(() => null);
const sbCustomMain = sbCustom?.outbounds?.find((o) => o.tag === "我的代理");
const sbCustomRegion = (sbCustom?.outbounds || []).filter((o) => /^🇭🇰|^🇯🇵/.test(o.tag) && o.type === "urltest");
console.log(
  "singbox MAIN_GROUP=我的代理:",
  sbBad.status,
  "| 我的代理:",
  JSON.stringify(sbCustomMain?.outbounds),
);
check(sbBad.status === 200, `sing-box MAIN_GROUP 覆盖后应 200，实得 ${sbBad.status}`);
check(
  sbCustomRegion.length > 0 && sbCustomRegion.every((g) => sbCustomMain?.outbounds?.includes(g.tag)),
  "sing-box MAIN_GROUP 覆盖后地区组没挂进该 outbound",
);
delete env.MAIN_GROUP;
singboxFixture = SINGBOX_TEMPLATE;
currentConfig = stringify(CLASH_TEMPLATE);

/* ---- 重复组名 / 自引用：模板已有同名地区组时不得重复注入 ---- */
const dupNames = (list) => [...new Set(list.filter((name, i) => list.indexOf(name) !== i))];
const clashSelfRefs = (cfg) =>
  (cfg["proxy-groups"] || [])
    .filter((g) => Array.isArray(g.proxies) && g.proxies.includes(g.name))
    .map((g) => g.name);
const sbSelfRefs = (cfg) =>
  (cfg.outbounds || [])
    .filter((o) => Array.isArray(o.outbounds) && o.outbounds.includes(o.tag))
    .map((o) => o.tag);

// 真实模板生成结果本来就不该有重名或自引用（两种格式各查一遍）
currentConfig = stringify(CLASH_TEMPLATE);
const freshSub = await subOnce();
const freshCfg = parse(freshSub.body);
const freshClashNames = (freshCfg["proxy-groups"] || []).map((g) => g.name);
check(freshSub.status === 200, `真实模板 /sub 返回 ${freshSub.status}`);
check(dupNames(freshClashNames).length === 0, `真实模板 Clash 出现重名组：${dupNames(freshClashNames)}`);
check(clashSelfRefs(freshCfg).length === 0, `真实模板 Clash 出现自引用组：${clashSelfRefs(freshCfg)}`);
const freshSb = await worker.fetch(new Request(`${base}/singbox?token=test-token`), env, ctx);
const freshSbCfg = await freshSb.json();
const freshSbTags = (freshSbCfg.outbounds || []).map((o) => o.tag);
check(dupNames(freshSbTags).length === 0, `真实模板 sing-box 出现重名 outbound：${dupNames(freshSbTags)}`);
check(sbSelfRefs(freshSbCfg).length === 0, `真实模板 sing-box 出现自引用：${sbSelfRefs(freshSbCfg)}`);

// (6) 模板已有同名地区组，MAIN_GROUP 指向它 → 200、无重复、无自引用
currentConfig = withClash((doc) => {
  doc["proxy-groups"].push({ name: "🇭🇰 香港", type: "select", proxies: ["DIRECT"] });
});
env.MAIN_GROUP = "🇭🇰 香港";
mainRes = await subOnce();
const dupCfg = parse(mainRes.body);
const dupClashNames = (dupCfg["proxy-groups"] || []).map((g) => g.name);
console.log(
  "clash MAIN_GROUP=已有香港组:",
  mainRes.status,
  "| 香港组出现",
  dupClashNames.filter((n) => n === "🇭🇰 香港").length,
  "次 | 自引用:",
  clashSelfRefs(dupCfg).length,
  "| 香港组:",
  JSON.stringify((dupCfg["proxy-groups"] || []).find((g) => g.name === "🇭🇰 香港")?.proxies),
);
check(mainRes.status === 200, `MAIN_GROUP 命中已有地区组应 200，实得 ${mainRes.status}`);
check(dupClashNames.filter((n) => n === "🇭🇰 香港").length === 1, "地区组被重复注入");
check(dupNames(dupClashNames).length === 0, `出现重名组：${dupNames(dupClashNames)}`);
check(clashSelfRefs(dupCfg).length === 0, `主组引用了自身：${clashSelfRefs(dupCfg)}`);

// (7) 模板已有同名地区组、未设 MAIN_GROUP → 不产生重名
delete env.MAIN_GROUP;
currentConfig = withClash((doc) => {
  doc["proxy-groups"].push({ name: "🇭🇰 香港", type: "select", proxies: ["DIRECT"] });
});
mainRes = await subOnce();
const keepCfg = parse(mainRes.body);
const keepNames = (keepCfg["proxy-groups"] || []).map((g) => g.name);
console.log(
  "clash 已有香港组/未设 MAIN_GROUP:",
  mainRes.status,
  "| 香港组出现",
  keepNames.filter((n) => n === "🇭🇰 香港").length,
  "次",
);
check(mainRes.status === 200, `未设 MAIN_GROUP 时应 200，实得 ${mainRes.status}`);
check(keepNames.filter((n) => n === "🇭🇰 香港").length === 1, "未设 MAIN_GROUP 时地区组被重复注入");
check(dupNames(keepNames).length === 0, `未设 MAIN_GROUP 出现重名组：${dupNames(keepNames)}`);
check(clashSelfRefs(keepCfg).length === 0, `未设 MAIN_GROUP 出现自引用：${clashSelfRefs(keepCfg)}`);

// (8) sing-box：模板已有同名出站 + MAIN_GROUP 指向它 → 200、无重复、无自引用
const dupSb = structuredClone(SINGBOX_TEMPLATE);
dupSb.outbounds.push({ type: "selector", tag: "🇭🇰 香港", outbounds: ["direct"] });
singboxFixture = dupSb;
env.MAIN_GROUP = "🇭🇰 香港";
const sbDupRes = await worker.fetch(new Request(`${base}/singbox?token=test-token`), env, ctx);
const sbDupCfg = await sbDupRes.json();
const sbDupTags = (sbDupCfg.outbounds || []).map((o) => o.tag);
console.log(
  "singbox MAIN_GROUP=已有香港出站:",
  sbDupRes.status,
  "| 香港出站出现",
  sbDupTags.filter((t) => t === "🇭🇰 香港").length,
  "次 | 自引用:",
  sbSelfRefs(sbDupCfg).length,
);
check(sbDupRes.status === 200, `sing-box MAIN_GROUP 命中已有地区出站应 200，实得 ${sbDupRes.status}`);
check(sbDupTags.filter((t) => t === "🇭🇰 香港").length === 1, "sing-box 地区出站被重复注入");
check(dupNames(sbDupTags).length === 0, `sing-box 出现重名出站：${dupNames(sbDupTags)}`);
check(sbSelfRefs(sbDupCfg).length === 0, `sing-box 主 selector 引用了自身：${sbSelfRefs(sbDupCfg)}`);
delete env.MAIN_GROUP;

// (9) sing-box：模板已有同名出站、未设 MAIN_GROUP → 不重复，且挂进节点选择
const sbKeepDoc = structuredClone(SINGBOX_TEMPLATE);
sbKeepDoc.outbounds.push({ type: "selector", tag: "🇭🇰 香港", outbounds: ["direct"] });
singboxFixture = sbKeepDoc;
const sbKeepRes = await worker.fetch(new Request(`${base}/singbox?token=test-token`), env, ctx);
const sbKeepCfg = await sbKeepRes.json();
const sbKeepTags = (sbKeepCfg.outbounds || []).map((o) => o.tag);
const sbKeepMain = (sbKeepCfg.outbounds || []).find((o) => o.tag === "节点选择");
console.log(
  "singbox 已有香港出站/未设 MAIN_GROUP:",
  sbKeepRes.status,
  "| 香港出站出现",
  sbKeepTags.filter((t) => t === "🇭🇰 香港").length,
  "次 | 节点选择:",
  JSON.stringify(sbKeepMain?.outbounds),
);
check(sbKeepRes.status === 200, `sing-box 未设 MAIN_GROUP 时应 200，实得 ${sbKeepRes.status}`);
check(sbKeepTags.filter((t) => t === "🇭🇰 香港").length === 1, "sing-box 未设 MAIN_GROUP 时地区出站被重复注入");
check(sbKeepMain?.outbounds?.includes("🇭🇰 香港"), "模板已有的地区出站没挂进节点选择");
check(dupNames(sbKeepTags).length === 0, `sing-box 未设 MAIN_GROUP 出现重名出站：${dupNames(sbKeepTags)}`);
check(sbSelfRefs(sbKeepCfg).length === 0, `sing-box 未设 MAIN_GROUP 出现自引用：${sbSelfRefs(sbKeepCfg)}`);
singboxFixture = SINGBOX_TEMPLATE;
currentConfig = stringify(CLASH_TEMPLATE);

response = await worker.fetch(
  new Request(`${base}/api/settings`, {
    method: "POST",
    headers,
    body: JSON.stringify({ config: "https://example.com/config-a.yaml", url: "http://127.0.0.1/sub" }),
  }),
  env,
  ctx,
);
console.log("private url:", response.status, await response.text());

response = await worker.fetch(
  new Request(`${base}/api/settings`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ config: "https://example.com/config-a.yaml", url: "https://provider.example.com/sub" }),
  }),
  env,
  ctx,
);
console.log("no token:", response.status);

response = await worker.fetch(
  new Request(`${base}/api/settings`, { method: "DELETE", headers }),
  env,
  ctx,
);
console.log("clear:", response.status);

response = await worker.fetch(new Request(`${base}/provider?token=test-token`), env, ctx);
console.log("provider after clear:", response.status);

const page = await worker.fetch(new Request(`${base}/`), env, ctx);
const html = await page.text();
console.log("page:", page.status, "| form:", html.includes('id="token"'), "| csp script:", (page.headers.get("content-security-policy") || "").includes("script-src"));

/* ---- 汇总 ---- */
console.log("\n== 结果 ==");
if (assetProblems.length === 0) {
  console.log("PASS");
} else {
  console.log("FAIL");
  for (const problem of assetProblems) console.log("  - " + problem);
  process.exitCode = 1;
}
