// 由 rules/*.csv 生成各客户端所需的规则表。
// 只做格式转换，不判断业务；策略组名取自 CSV 第三列，无策略列的源表输出为固定文件名。
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "rules", "generated");
const v2raynOutPath = join(root, "v2rayn", "routing.json");

// v2rayN 公开规则集禁止包含任何个人私有节点子域名
const PRIVATE_DOMAIN_RE = /(?:^|\.)rdone[^.]*\.|\.hidns\.co$|^hermes\./i;

// v2rayN 内置中国公共 DNS IP（对齐 v2rayN 官方 custom_routing_white）
const CN_PUBLIC_DNS_IPS = [
  "223.5.5.5", "223.6.6.6", "2400:3200::1", "2400:3200:baba::1",
  "119.29.29.29", "1.12.12.12", "120.53.53.53", "2402:4e00::", "2402:4e00:1::",
  "180.76.76.76", "2400:da00::6666",
  "114.114.114.114", "114.114.115.115", "114.114.114.119", "114.114.115.119",
  "114.114.114.110", "114.114.115.110",
  "180.184.1.1", "180.184.2.2",
  "101.226.4.6", "218.30.118.6", "123.125.81.6", "140.207.198.6",
  "1.2.4.8", "210.2.4.8",
  "52.80.66.66", "117.50.22.22", "2400:7fc0:849e:200::4", "2404:c2c0:85d8:901::4",
  "117.50.10.10", "52.80.52.52", "2400:7fc0:849e:200::8", "2404:c2c0:85d8:901::8",
  "117.50.60.30", "52.80.60.30",
];

const ALLOWED = new Set(["DOMAIN", "DOMAIN-SUFFIX", "DOMAIN-KEYWORD"]);
// 策略组名用于文件名，只保留 ASCII 安全字符
const SLUGS = { AppleID: "appleid", MissAV: "missav", AI: "ai", 全球拦截: "adblock", 节点选择: "node-select", 加密货币: "crypto", Hermes: "hermes" };

// policyColumn=false 的源表不带策略列，输出固定 slug
const SOURCES = [
  { file: "exceptions.csv", policyColumn: true },
  { file: "personal.csv", policyColumn: false, slug: "personal" },
];

const errors = [];

/** 读一张源表，返回条目；列数问题写入 errors */
function readSource(spec) {
  const rows = [];
  const source = join(root, "rules", spec.file);
  for (const line of readFileSync(source, "utf8").split(/\r?\n/)) {
    const text = line.trim();
    if (!text || text.startsWith("#")) continue;
    const parts = text.split(",").map((item) => item.trim());
    const expected = spec.policyColumn ? 3 : 2;
    if (parts.length !== expected) {
      errors.push(`${spec.file} 列数应为 ${expected}：${text}`);
      continue;
    }
    const [type, value, policy] = parts;
    if (!ALLOWED.has(type)) {
      errors.push(`${spec.file} 不支持的规则类型 ${type}：${text}`);
      continue;
    }
    if (!value) {
      errors.push(`${spec.file} 规则值为空：${text}`);
      continue;
    }
    if (spec.policyColumn && !SLUGS[policy]) {
      errors.push(`${spec.file} 未登记的策略组 ${policy}：${text}`);
      continue;
    }
    rows.push(spec.policyColumn ? { type, value, policy } : { type, value, slug: spec.slug });
  }
  return rows;
}

/** Loon / Shadowrocket / mihomo 共用的文本格式 */
function toText(entries) {
  return entries.map((row) => `${row.type},${row.value}`).join("\n") + "\n";
}

/** sing-box source 格式；按类型合并同组条目 */
function toSingbox(entries) {
  const domains = [];
  const suffixes = [];
  const keywords = [];
  for (const row of entries) {
    if (row.type === "DOMAIN") domains.push(row.value);
    else if (row.type === "DOMAIN-SUFFIX") suffixes.push(row.value);
    else keywords.push(row.value);
  }
  const rule = {};
  if (domains.length > 0) rule.domain = domains;
  if (suffixes.length > 0) rule.domain_suffix = suffixes;
  if (keywords.length > 0) rule.domain_keyword = keywords;
  return JSON.stringify({ version: 3, rules: [rule] }, null, 2) + "\n";
}

// 先读全部源表，有任何问题就不写任何文件，避免半个状态
const all = new Map();
for (const spec of SOURCES) {
  for (const row of readSource(spec)) {
    const slug = spec.policyColumn ? SLUGS[row.policy] : row.slug;
    if (!all.has(slug)) all.set(slug, []);
    all.get(slug).push(row);
  }
}

if (errors.length > 0) {
  console.error(`源表有问题，未生成任何文件：\n${errors.join("\n")}`);
  process.exit(1);
}

// 同一规则出现在多个策略组时，先出现者生效；后续客户端匹配顺序与此一致
const seen = new Map();
for (const rows of all.values()) {
  for (const row of rows) {
    const key = `${row.type}|${row.value}`;
    const first = seen.get(key);
    const slug = row.slug ?? SLUGS[row.policy];
    if (first && first !== slug) {
      console.error(`同一规则被分到不同策略组：${key}（${first} / ${slug}）`);
      process.exit(1);
    }
    seen.set(key, slug);
  }
}

/** 把 CSV 条目转为 Xray 域名规则语法（过滤私有域名） */
function toXrayDomains(entries = [], excludeValues = new Set()) {
  const result = [];
  for (const row of entries) {
    if (PRIVATE_DOMAIN_RE.test(row.value)) continue;
    if (excludeValues.has(row.value)) continue;
    if (row.type === "DOMAIN") result.push(`full:${row.value}`);
    else if (row.type === "DOMAIN-SUFFIX") result.push(`domain:${row.value}`);
    else result.push(`keyword:${row.value}`);
  }
  return result;
}

function dedupe(items) {
  return [...new Set(items)];
}

/** 生成 v2rayN 远程导入用路由规则数组（按固定地区策略组名分流） */
function toV2rayNRouting(tables) {
  const rules = [
    {
      remarks: "01-阻断QUIC (UDP 443)",
      outboundTag: "block",
      port: "443",
      network: "udp",
      enabled: true,
    },
    {
      remarks: "02-常用直连 (PayPal/AppleID/自选直连)",
      outboundTag: "direct",
      domain: dedupe([
        "geosite:paypal",
        "domain:paypal.com",
        "domain:paypalobjects.com",
        ...toXrayDomains(tables.get("appleid")),
        ...toXrayDomains(tables.get("personal")),
      ]),
      enabled: true,
    },
    {
      remarks: "03-美国自动 (Gemini/Grok/Meta/Labs)",
      outboundTag: "美国自动",
      domain: dedupe([
        "geosite:google-gemini",
        "domain:gemini.google.com",
        "domain:aistudio.google.com",
        "domain:makersuite.google.com",
        "domain:generativelanguage.googleapis.com",
        "domain:ai.google.dev",
        "domain:gemini.googleapis.com",
        "domain:alkalimakersuite-pa.clients6.google.com",
        "domain:proactivebackend-pa.googleapis.com",
        "domain:contribservice-pa.googleapis.com",
        "geosite:xai",
        "geosite:cursor",
        "domain:grokusercontent.com",
        "domain:meta.ai",
        "domain:ai.meta.com",
        "domain:llama.com",
        "domain:llama-api.com",
        "domain:flow.google.com",
        "domain:labs.google",
        "domain:aisandbox-pa.googleapis.com",
        "domain:veo.googleapis.com",
        "domain:muse.ai",
        "domain:hatch.metaaivm.com",
        "domain:agentrouter.org",
        "domain:api.apinex.bond",
        ...toXrayDomains(tables.get("ai"), new Set(["anyrouter.top"])),
      ]),
      enabled: true,
    },
    {
      remarks: "04-日本自动 (OpenAI/Trae/加密货币)",
      outboundTag: "日本自动",
      domain: dedupe([
        "geosite:openai",
        "geosite:bytedance-ai-!cn",
        "geosite:bybit",
        "geosite:binance",
        "domain:anyrouter.top",
        ...toXrayDomains(tables.get("crypto")),
      ]),
      enabled: true,
    },
    {
      remarks: "05-德国自动 (YouTube)",
      outboundTag: "德国自动",
      domain: [
        "geosite:youtube",
      ],
      enabled: true,
    },
    {
      remarks: "06-Google与默认代理保护",
      outboundTag: "proxy",
      domain: dedupe([
        "geosite:google",
        "domain:linux.sb",
        ...toXrayDomains(tables.get("node-select")),
      ]),
      enabled: true,
    },
    {
      remarks: "07-局域网与大陆域名直连",
      outboundTag: "direct",
      domain: [
        "geosite:private",
        "domain:alidns.com",
        "domain:doh.pub",
        "domain:dot.pub",
        "domain:360.cn",
        "domain:onedns.net",
        "geosite:cn",
      ],
      enabled: true,
    },
    {
      remarks: "08-局域网与大陆IP直连",
      outboundTag: "direct",
      ip: [
        "geoip:private",
        ...CN_PUBLIC_DNS_IPS,
        "geoip:cn",
      ],
      enabled: true,
    },
  ];
  return JSON.stringify(rules, null, 2) + "\n";
}

mkdirSync(outDir, { recursive: true });
const written = [];
for (const [slug, rows] of all) {
  writeFileSync(join(outDir, `${slug}.list`), toText(rows));
  writeFileSync(join(outDir, `${slug}.json`), toSingbox(rows));
  written.push(`${slug}: ${rows.length} 条`);
}
mkdirSync(dirname(v2raynOutPath), { recursive: true });
writeFileSync(v2raynOutPath, toV2rayNRouting(all));
console.log(`由 ${[...all.values()].reduce((sum, rows) => sum + rows.length, 0)} 条源规则生成 ${all.size} 张表 + v2rayn/routing.json：\n${written.join("\n")}`);
