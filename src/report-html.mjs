import { MOVES } from "./missions.mjs";
import { redactSensitiveText, validateSnapshotV11 } from "./sanitizer.mjs";

const escape = (value) => redactSensitiveText(String(value ?? "")).replace(/[&<>"']/g,
  (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const states = { observed: "有协作记录", protected_rest: "安心休息", source_unobserved: "来源未观测" };
const sourceStates = { active: "有会话", idle: "在线 · 无会话", disconnected: "断联", unobserved: "未观测" };
const evidence = { verified_terminal: "已核实终态", multi_turn_only: "仅多轮记录", insufficient: "样本不足" };
const missionStates = {
  probe_required: "等待首轮连接", ready: "可开始练习", active: "练习中",
  consolidated: "已收进招数本", snoozed: "已延后", expired: "本轮已到期",
};
const ringLabels = ["驱动 · 日", "顺畅 · 日", "进化 · 周"];
const percent = (ratio) => Math.round(ratio * 100);
const duration = (minutes) => minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
const unknown = (value) => value === null ? "覆盖不足" : escape(value);
const multiplier = (value) => value == null ? "覆盖不足" : `${value.toFixed(2)}x`;

function copy(label, id, classes = "") {
  return `<button type="button" class="${classes}" data-copy="${id}">${label}</button>`;
}

function ringsMarkup(rings) {
  const values = [rings.drive, rings.flow, rings.compounding];
  const arcs = values.map(({ ratio }, index) => {
    const lap = Math.max(0, ratio - 1);
    const layer = lap ? Math.min(100, percent(lap)) : 0;
    return `<span class="arc arc-${index}" style="--sweep:${Math.min(100, percent(ratio))}%;--lap:${layer}%" data-lap="${lap ? "yes" : "no"}"></span>`;
  }).join("");
  return `<div class="ring-grid"><div class="dial" aria-hidden="true">${arcs}</div>
    <dl class="ring-legend">${values.map(({ points, completions, target, ratio }, index) => `<div>
      <dt><span class="dot hue-${index}"></span>${ringLabels[index]}</dt><dd>${points ?? completions} / ${target} <strong>${percent(ratio)}%</strong></dd></div>`).join("")}</dl></div>`;
}

function choicesMarkup(move) {
  return `<div class="context" role="group" aria-label="选一个场景试一次">${move.contexts.map(({ label, hint }, index) =>
    `<button type="button" data-choice aria-pressed="${index === 0}"><strong>${escape(label)}</strong><span>${escape(hint)}</span></button>`).join("")}</div>`;
}

function preview(move, stage) {
  return `<template id="preview-${move.stage}"><article class="well preview">
    <h3>第 ${move.stage} 阶 · ${escape(move.stageName)}</h3><p>${escape(move.example)}</p>
    <pre id="preview-starter">${escape(move.prompt)}</pre>
    ${copy("复制现成开场白", "#preview-starter")}
    <p>${move.stage > stage ? "完成当前阶后，可以由你开启下一阶。" : "可以按自己的节奏练这招。"}</p>
  </article></template>`;
}

function missionMarkup(snapshot, move, cards) {
  const state = snapshot.mission_state;
  const main = Array.from({ length: 5 }, (_, index) => MOVES.find(({ stage }) => stage === index + 1));
  const selected = move ?? main[state.stage - 1];
  const rescue = MOVES.find(({ stage, id }) => stage === state.stage && id !== selected.id);
  const act = state.status === "snoozed" ? "继续练习" : state.status === "active" ? "查看核验进度" : "开始这一招";
  const canStart = !["active", "consolidated"].includes(state.status);
  const reps = state.consolidation_reps;
  const feedback = reps === 1 ? "第一次练习已核实。下次遇到同类小活，再顺手试一次。"
    : reps === 2 ? "第二次练习已核实。这一招正在变熟。"
    : "三次练习已核实，已自动收进顺手招数本。";
  return {
    ladder: `<section class="panel"><div class="section-head"><h2>五阶成长路径</h2><span>点开看 30 秒小例子</span></div>
      <div class="ladder">${main.map((item) => {
        const passed = cards.some(({ stage }) => stage === item.stage);
        return `<button type="button" data-stage="${item.stage}" aria-expanded="false" ${item.stage === state.stage ? 'aria-current="step"' : ""}>
          <small>${passed ? "已巩固" : item.stage === state.stage ? `${reps}/3` : item.stage > 3 ? "选修" : "预览"}</small>
          <strong>第 ${item.stage} 阶 · ${escape(item.stageName)}</strong></button>`;
      }).join("")}</div><div id="preview"></div>${main.map((item) => preview(item, state.stage)).join("")}</section>`,
    active: `<details class="panel" id="mission" open><summary><h2>三拍任务</h2><span>${missionStates[state.status]}</span></summary>
      <div id="practice">
      <div class="move-head"><div><span class="pill">第 ${state.stage} 阶 · ${escape(selected.stageName)}</span>
        <span class="pace">${escape(selected.pace)}</span><h3>${escape(selected.title)}</h3></div>
        <div class="progress" aria-label="巩固进度 ${reps} / 3">当前巩固 <strong>${reps} / 3</strong>
          <div class="progress-dots">${[1, 2, 3].map((n) => `<i class="${n <= reps ? "done" : ""}"></i>`).join("")}</div></div>
      </div>
      <h4>选一个现在顺手的场景</h4>${choicesMarkup(selected)}
      <article class="well"><h4>第一拍 · 30 秒看例子</h4><p>${escape(selected.example)}</p>
        <div class="section-head"><span>现成开场白</span>${copy("复制这句话", "#starter", "quiet")}</div>
        <pre id="starter">${escape(selected.prompt)}</pre></article>
      <article class="well"><h4>第二拍 · 去你的 AI 试一次</h4>
        <p>${state.status === "probe_required" ? "第一次用浏览器扩展时，先发送一轮并运行 powerlaw probe。随后用当前会话练习。"
          : "在扩展开启「用当前会话练」，或用终端绑定一个本地会话。完成练习后重新运行扫描，更新核验进度。"}</p>
        ${canStart ? `<code id="mission-action">powerlaw mission --start ${escape(selected.id)}</code> ${copy(act, "#mission-action", "primary")}`
          : state.status === "active" ? `<code id="mission-action">powerlaw mission</code> ${copy(act, "#mission-action", "primary")}` : ""}
        ${state.status === "active" ? `<div class="actions"><code id="snooze-action" hidden>powerlaw mission --snooze</code>
          ${copy("延后练习", "#snooze-action")}${rescue ? `<code id="rescue-action" hidden>powerlaw mission --switch ${escape(rescue.id)}</code>
          ${copy("换一招试试", "#rescue-action")}` : ""}</div>
          <p class="fine">在终端运行复制的命令，更新本地任务。</p>` : ""}
        ${reps ? `<div class="feedback" role="status"><strong>${reps}/3 已核实 · 每次进化 +2</strong><p>${feedback}</p></div>` : ""}
      </article>
      <article class="well ${reps === 3 ? "graduated" : ""}"><h4>第三拍 · 巩固三次，收进招数本</h4>
        ${reps === 3 ? `<p>这招已经收好。可以继续用，想尝试更高一阶时自己开启。</p>
          <div class="actions"><a href="#playbook">先继续用这招</a>
          ${state.stage < 5 ? `<button type="button" data-stage="${state.stage + 1}" aria-expanded="false">看下一阶的例子</button>
            <code id="advance-action" hidden>powerlaw mission --advance-stage</code>${copy("复制开启下一阶命令", "#advance-action")}` : ""}</div>`
          : `<p>下一次碰到类似的小事，可以继续练同一招。</p>`}
      </article></div></details>`,
  };
}

function playbookMarkup(cards) {
  return `<details class="panel" id="playbook" open><summary><h2>我的顺手招数本</h2><span>${cards.length} 招</span></summary>
    ${cards.length ? cards.map((card, index) => `<article class="well">
    <div class="section-head"><strong>${escape(card.name)}</strong><small>核实复用 ${card.verified_reuses} 次</small></div>
    <pre id="card-${index}">${escape(card.starter_prompt)}</pre>
    <div class="actions">${copy("复制招数", `#card-${index}`, "quiet")}
    <code id="reuse-${index}" hidden>powerlaw mission --reuse ${escape(card.move_id)}</code>
    ${copy("复制复用命令", `#reuse-${index}`, "quiet")}</div>
    </article>`).join("") : "<p>巩固到 3/3 后，这里会出现可复用的开场白。</p>"}</details>`;
}

function details(title, content, id = "") {
  return `<details class="panel" ${id ? `id="${id}"` : ""}><summary><h2>${title}</h2></summary>${content}</details>`;
}

function secondary({ snapshot: s, candidates, trends90d }) {
  const activity = s.activity_context;
  const pb = s.personal_records;
  const tune = s.tuneup_candidates;
  const { action_leverage, leverage_ratio, delegation_ratio = leverage_ratio } = s.instruction_breakdown;
  const records = [
    ["最长核实活跃", duration(pb.longest_verified_active_minutes)],
    ["最长未核实跨度", duration(pb.longest_span_unverified_minutes)],
    ["单轮最多步骤", pb.max_single_turn_steps],
    ["单日最高驱动", pb.max_daily_drive_points],
    ["首招巩固日期", pb.first_move_consolidated_at?.slice(0, 10) ?? "待巩固"],
  ];
  const metrics = (entries) => `<dl class="metrics">${entries.map(([label, value]) =>
    `<div><dt>${escape(label)}</dt><dd>${escape(value)}</dd></div>`).join("")}</dl>`;
  return [
    details("调优与归档", metrics([
      ["30 天未用技能", unknown(tune.stale_skills_30d)], ["反复无效自动化", tune.zombie_automations],
      ["30 天未用工具", unknown(tune.idle_tools_30d)], ["21 天未读愿望项", unknown(tune.unread_wishlist_21d)],
    ]) + (candidates.length ? `<ul class="simple">${candidates.map((entry, i) =>
      `<li><code id="archive-${i}">powerlaw tuneup --archive ${escape(entry.id)}</code> ${copy("复制归档命令", `#archive-${i}`)}</li>`).join("")}</ul>
      <p>归档需在终端加上 --confirm。可以用归档编号恢复原文件。</p>` : "")),
    details("活动上下文", metrics([
      ["人手判断", duration(activity.human_judgment_minutes)], ["专业工具前台", duration(activity.tech_watch_minutes)],
    ]) + (activity.tech_watch_apps.length ? `<p>${activity.tech_watch_apps.map(escape).join(" · ")}</p>` : "") +
      activity.actionable_gap_signals.map((gap) =>
        `<p>会后可跟进 ${gap.occurrences} 次 · 已观测到前台活动 ${unknown(gap.observed_foreground_minutes)} 分钟</p>`).join("")),
    details("90 天趋势", (trends90d ? metrics([["前 45 天驱动", trends90d.earlier], ["近 45 天驱动", trends90d.recent]])
      : "<p>观测覆盖未满 90 天。</p>") +
      `<code id="weekly-reflection" hidden>powerlaw mission --reflect</code>${copy("复制本周回顾命令", "#weekly-reflection")}`),
    details("个人纪录", metrics(records) +
      "<p>核实活跃时长排除了休眠、等待授权和重试空转。人手接管会结束当前连续时段。</p>", "records"),
    details("来源与指令", `<ul class="simple">${s.sources.map(({ id, status, session_count }) =>
      `<li><strong>${escape(id)}</strong><span>${sourceStates[status]} · ${session_count} 个会话</span></li>`).join("")}</ul>` +
      metrics([
        ["人手直接", s.instruction_breakdown.human_direct], ["AI 委派", s.instruction_breakdown.ai_delegated],
        ["例行巡检", s.instruction_breakdown.bot_cron_or_interbot], ["自动测试", s.instruction_breakdown.auto_e2e_test],
        ["有效执行杠杆", multiplier(action_leverage)],
        ["委派倍率", multiplier(delegation_ratio)],
      ])),
  ].join("");
}

const CSS = `
:root{color-scheme:dark;--bg:#101418;--card:#181e24;--well:#12171c;--border:#323b44;--text:#eef3f5;--muted:#aebbc5;--primary:#a8d6ff;--ok:#a7ebae;--drive:#f8a65c;--flow:#a8d979;--comp:#86bdff;--warn:#ffc990}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.55 system-ui,sans-serif}main{max-width:1152px;margin:auto;padding:20px 16px;display:grid;gap:18px}
h1,h2,h3,h4,p,dl,dd,pre{margin:0}h1{font-size:22px}h2{font-size:15px}h3{font-size:19px;margin:7px 0}h4{font-size:14px}p,small,.pace,.fine{color:var(--muted)}p{margin:7px 0}small,.fine{font-size:12px}
a{color:var(--primary)}code,pre,.mono{font-family:ui-monospace,monospace}pre,code{overflow-wrap:anywhere;white-space:pre-wrap}pre{padding:10px 12px;margin:6px 0;border:1px solid var(--border);border-radius:9px;background:var(--card);color:var(--text)}
button{font:inherit;cursor:pointer;background:var(--well);color:var(--text);border:1px solid var(--border);border-radius:9px;padding:7px 10px}button:hover{border-color:var(--primary)}button:focus-visible,a:focus-visible,summary:focus-visible{outline:2px solid var(--primary);outline-offset:3px}
[hidden]{display:none!important}.panel{background:var(--card);border:1px solid var(--border);border-radius:16px;padding:16px;min-width:0}.well{background:var(--well);border:1px solid var(--border);border-radius:12px;padding:12px;margin-top:12px}.well h4{margin-bottom:4px}.section-head,.move-head,header,.actions{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.section-head span,.section-head small,summary span{color:var(--muted);font-size:12px}.pill,.progress{border:1px solid var(--border);border-radius:10px;padding:4px 8px;background:var(--well);color:var(--primary);font-size:12px}.pace{margin-left:6px;font-size:12px}
.l1{display:grid;gap:10px}.calendar,.ladder,.context{display:grid;gap:8px}.calendar{grid-template-columns:repeat(7,1fr);margin-top:4px}.day{border:1px solid var(--border);background:var(--well);padding:8px;border-radius:10px;font-size:12px}.day time,.day span{display:block}.day[data-state=observed]{border-color:#547455}.day[data-state=observed] span{color:var(--ok)}.day[data-state=source_unobserved] span{color:var(--warn)}.day[data-state=protected_rest] span{color:var(--muted)}
.ladder{grid-template-columns:repeat(5,1fr);margin-top:10px}.ladder button,.context button{text-align:left}.ladder small,.context span{display:block;color:var(--muted);font-size:12px}.ladder button[aria-current],.context button[aria-pressed=true]{border-color:var(--primary);background:#213343}.workspace{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr);gap:18px;align-items:start}.stack{display:grid;gap:14px}.context{grid-template-columns:repeat(3,1fr);margin:7px 0 10px}
.move-head{padding:4px 0 10px;border-bottom:1px solid var(--border);margin-bottom:12px}.progress strong{margin-left:8px}.progress-dots{display:flex;gap:4px;margin:5px 0 2px}.progress-dots i{width:25px;height:6px;border:1px solid var(--border);border-radius:999px}.progress-dots .done{background:var(--ok)}
.actions{justify-content:flex-start;margin-top:8px}.quiet{color:var(--primary);border-color:transparent;background:transparent}.primary{background:var(--primary);border-color:var(--primary);color:#112139;font-weight:700}.feedback,.graduated{border:1px solid #56885e;background:#1c3225;border-radius:10px;padding:10px;margin-top:10px}.feedback strong,.graduated h4{color:var(--ok)}
summary{cursor:pointer;color:var(--text)}summary h2{display:inline;margin-left:4px}summary span{float:right}details[open]>summary{margin-bottom:10px}.ring-grid{display:grid;grid-template-columns:104px 1fr;gap:10px;align-items:center}.dial{width:104px;height:104px;position:relative}.arc{position:absolute;inset:var(--inset);border-radius:50%;
background:conic-gradient(var(--color) var(--sweep),color-mix(in srgb,var(--color) 18%,transparent) 0);mask:radial-gradient(farthest-side,transparent calc(100% - 9px),#000 calc(100% - 8px))}.arc[data-lap=yes]::after{content:"";position:absolute;inset:0;border-radius:50%;background:conic-gradient(color-mix(in srgb,var(--color) 48%,white) var(--lap),transparent 0)}
.arc-0{--color:var(--drive);--inset:0}.arc-1{--color:var(--flow);--inset:12px}.arc-2{--color:var(--comp);--inset:24px}.dot{width:8px;height:8px;border-radius:50%;display:inline-block;margin-right:6px}.hue-0{background:var(--drive)}.hue-1{background:var(--flow)}.hue-2{background:var(--comp)}.ring-legend>div,.metrics>div{display:flex;justify-content:space-between;gap:8px;margin:4px 0}.ring-legend dd,.metrics dd{text-align:right}.ring-legend strong{display:block;font-size:12px;color:var(--muted)}.metrics dt{color:var(--muted)}
.drawers{display:grid;grid-template-columns:1fr 1fr;gap:10px;align-items:start}.simple{padding:0;list-style:none}.simple li{display:flex;justify-content:space-between;align-items:center;gap:6px;margin:6px 0;overflow-wrap:anywhere}.simple span{color:var(--muted)}.share dl{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:10px}.share dl div{border:1px solid var(--border);border-radius:10px;padding:11px;background:var(--well)}.share dt{color:var(--muted);font-size:12px}.share dd{font-weight:700;font-size:18px}.toast{position:fixed;bottom:16px;right:16px;max-width:min(380px,calc(100% - 32px));background:var(--card);border:1px solid var(--primary);border-radius:10px;padding:10px 12px;z-index:2}
@media(max-width:780px){.workspace,.drawers{grid-template-columns:1fr}.calendar{grid-template-columns:repeat(4,1fr)}.ladder{grid-template-columns:repeat(3,1fr)}}@media(max-width:480px){main{padding:12px 10px}.context,.share dl{grid-template-columns:1fr}.ladder{grid-template-columns:repeat(2,1fr)}}
`;

const CLIENT = `
const toast = document.getElementById("toast");
let timer;
function message(text) {
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => { toast.hidden = true; }, 3400);
}
async function clipboard(element) {
  const text = element.textContent.trim();
  try {
    if (!navigator.clipboard?.writeText) throw new Error();
    await navigator.clipboard.writeText(text);
    message("已复制");
    return;
  } catch {}
  const field = document.createElement("textarea");
  field.value = text;
  field.style.position = "fixed";
  field.style.left = "-1000px";
  document.body.append(field);
  field.select();
  let copied = false;
  try { copied = document.execCommand("copy"); } catch {}
  field.remove();
  if (copied) message("已复制");
  else {
    const range = document.createRange();
    element.hidden = false;
    range.selectNodeContents(element);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    message("浏览器未能写入剪贴板，内容已选中。");
  }
}
document.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.copy) {
    clipboard(document.querySelector(button.dataset.copy));
  }
  if (button.hasAttribute("data-choice")) {
    button.parentElement.querySelectorAll("button").forEach((option) =>
      option.setAttribute("aria-pressed", String(option === button)));
  }
  if (button.dataset.stage) {
    const preview = document.getElementById("preview");
    const reopen = button.getAttribute("aria-expanded") !== "true";
    document.querySelectorAll("[data-stage]").forEach((item) => item.setAttribute("aria-expanded", "false"));
    preview.replaceChildren();
    if (reopen) {
      preview.append(document.getElementById("preview-" + button.dataset.stage).content.cloneNode(true));
      button.setAttribute("aria-expanded", "true");
      preview.scrollIntoView({ block: "nearest" });
    }
  }
});
`;

export function renderReport(data) {
  const { snapshot: s, move, playbook } = data;
  if (!validateSnapshotV11(s).ok) throw new Error("Snapshot failed report validation.");
  const practice = missionMarkup(s, move, playbook);
  const wins = s.mission_state.daily_wins_today;
  const calm = wins >= 2 ? "今天已经练习两次，可以安心收工。" : wins === 1
    ? "今天已练过一次，有空再顺手巩固。" : "练 1–2 次就够，按自己的节奏来。";
  const share = [
    ["最长核实活跃", duration(s.personal_records.longest_verified_active_minutes)],
    ["单日最高驱动", String(s.personal_records.max_daily_drive_points)],
    ["已巩固招数", String(s.mission_state.playbook_count)],
  ];
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Powerlaw · 本地协作报告</title><style>${CSS}</style></head>
<body><main>
<header class="panel"><div><h1>Powerlaw · 顺手招数引擎</h1><p>看一个例子，试一次，巩固三次收进招数本。</p></div>
<span class="pill">今日小胜利 <strong>${wins} / 2</strong></span></header>
<section class="panel l1" aria-label="协作概览"><div class="section-head"><h2>${states[s.day_state]}</h2>
<span>${escape(s.generated_at.slice(0, 10))} · ${escape(s.timezone)} · ${{ all: "全部", work: "工作", personal: "个人" }[s.scope]} · 覆盖 ${s.observed_days}/${s.window_days} 天</span></div>
<div class="calendar">${s.calendar_7d.map(({ date, state, drive_points }) =>
  `<div class="day" data-state="${state}"><time datetime="${escape(date)}">${escape(date.slice(5))}</time>
  <span>${states[state]}</span><strong>${drive_points} 分</strong></div>`).join("")}</div></section>
${practice.ladder}
<div class="workspace">${practice.active}
<aside class="stack"><details class="panel" id="rings" open><summary><h2>今日轻节律</h2><span>三环</span></summary>
${ringsMarkup(s.rings)}<p class="fine">顺畅证据 · ${evidence[s.rings.flow.evidence_level]}${s.rings.flow.long_friction_sessions
    ? ` · ${s.rings.flow.long_friction_sessions} 次长程摩擦` : ""}</p><p class="well">${calm}</p></details>
${playbookMarkup(playbook)}</aside></div>
<section class="drawers" aria-label="按需展开">${secondary(data)}</section>
<section class="panel share" aria-label="个人分享卡"><div class="section-head"><h2>个人分享卡</h2>
${copy("复制分享卡", "#share-text", "quiet")}</div>
<dl>${share.map(([label, value]) => `<div><dt>${label}</dt><dd>${escape(value)}</dd></div>`).join("")}</dl>
<pre hidden id="share-text">${share.map(([label, value]) => `${label} · ${escape(value)}`).join("\n")}</pre></section>
<div id="toast" role="status" class="toast" hidden></div>
</main><script>${CLIENT}</script></body></html>`;
}
