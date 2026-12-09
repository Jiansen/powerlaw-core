import path from "node:path";
import { bindingKey } from "./adapters/common.mjs";
import { orderedEvents } from "./scoring.mjs";
import { dayKey, weekStart } from "./time.mjs";
import { digest, readJson, writeJson } from "./watermark.mjs";

const TARGET = 3;
const DAILY_WINS = 2;
const DAY_MS = 86_400_000;

const contexts = (recent, mini, current) => [
  { label: "近期做过的活", hint: recent },
  { label: "3 分钟现成小例", hint: mini },
  { label: "手边正在做的事", hint: current },
];

const primary = [
  {
    id: "attachment_turn", stage: 1, recipe: "attachment_turn", stageName: "上手破冰", pace: "先熟悉手感",
    name: "丢材料，抓住重点", title: "让 AI 先帮你读一份手边材料",
    example: "活动通知常把报名、地点和准备事项混在一起。把通知作为附件交给 AI，先找截止时间，再找今天该做的一件事。",
    prompt: "请阅读我附上的材料，用大白话列出三条重点。最后单列一件我今天需要做的事，引用对应原句。材料没写的请标为待确认。",
    contexts: contexts("找一份刚读过的通知，核对截止时间。", "把这三行做成附件：周五 18 点前报名。周六 10 点签到。请带证件。", "附上手边一份文档、图片或代码文件，只问一个小问题。"),
  },
  {
    id: "opportunity_window", stage: 2, recipe: "opportunity_window", stageName: "一次说清", pace: "把下一步说清",
    name: "会后先问两句", title: "开完会，先让 AI 问清最容易写偏的两点",
    example: "讨论结束时，大家都说要发新版，却没有确认负责人。打开同一个练习会话，把自己的三行要点发给 AI，请它先问清负责人和截止时间。",
    prompt: "我要根据下面的会议要点写一份跟进。请先问我两个最容易导致误解的问题。等我回答后，再按已确定、待确认、下一步三栏整理。会议要点：[贴在这里]",
    contexts: contexts("从刚结束的讨论里挑一条容易误解的决定。", "会议结束后，用这三条练习：需要发新版、周五前评审、负责人待定。", "下一场会议结束后，在 15 分钟内向绑定的会话发送你自己记下的要点。"),
  },
  {
    id: "asset_reuse", stage: 3, recipe: "asset_reuse", stageName: "攒招数本", pace: "让好用的做法留下来",
    name: "存下好用的开场白", title: "把熟悉的输出要求存成一招，下次主动再用",
    example: "每周整理反馈时，把「问题、原话、下一步」三列存为本地模板。下一份新反馈来了，在新的任务中主动调用它。",
    prompt: "请把下面这段输出要求缩成五行以内的可复用模板，说明输入、输出列和缺信息时的写法。输出要求：[贴在这里]",
    contexts: contexts("挑一段你上次反复输入的格式要求。", "保存「问题、原话、下一步」模板，在另一份小材料上主动调用。", "把当前用顺手的规则存到本地，并在下一件任务中显式调用。"),
  },
  {
    id: "sample_first", stage: 4, recipe: "attachment_turn", stageName: "先样后干", pace: "选修 · 先看一条",
    name: "看一条样本再展开", title: "批量任务先拿一条样本确认口径",
    example: "要整理一整张表时，把表格作为附件。请 AI 只做第一行，并指出一个容易混淆的字段，再由你确认是否继续。",
    prompt: "请用我附上的材料只做一条最小样本，列出采用的规则和一个仍需我确认的问题。先把样本给我看，等我确认后再继续。",
    contexts: contexts("选一次最近返工过的表格或文档。", "附上两行任务清单，只请 AI 改写第一行。", "附上正在处理的材料，圈定一个能独立验收的小样。"),
  },
  {
    id: "handoff_checklist", stage: 5, recipe: "asset_reuse", stageName: "长程委托", pace: "选修 · 边界和验收",
    name: "复用委托验收清单", title: "把验收边界整理成下一次也能用的清单",
    example: "交接一份长报告前，把输入、交付物、核对项和需要停下来问的情况存成模板。下次接到独立任务时主动调用这份清单。",
    prompt: "请基于下面提供的任务、材料和验收条件，列出独立执行步骤、交付时要附上的证据，以及需要我明确决定的停点。任务和验收条件：[贴在这里]",
    contexts: contexts("找一次近期交付中最有用的验收条件。", "用三条检查项写一张交接卡，再在另一份小任务中复用。", "把当前工作已确认的交付条件存为模板，在后续任务中主动调用。"),
  },
];

const rescue = [
  ["attachment_summary", "只找一个日期", "把要读的文件作为附件，只问一个明确的问题。", "请在我附上的材料中找出最近的一个截止时间和对应事项。请引用原句。"],
  ["meeting_decisions", "只记一条决定", "开完会后，在绑定会话里放入一条你记下来的决定。", "请把下面一条会议决定写成行动项。负责人或时间不清楚时标为待确认：[贴在这里]"],
  ["template_reuse", "存一个两行模板", "把两个固定列名存为模板，在下一件小活里显式调用。", "请把这两个输出列名写成可复用的简短要求：[贴在这里]"],
  ["small_review", "只核对一个字段", "附上一份小材料，先看第一个字段的处理方式。", "请检查我附上的材料的第一个字段，只给一条样本和你的判断依据。"],
  ["handoff_template", "先复用一张交接卡", "用一张只写交付物和验收项的小卡练习。", "请把这份任务的交付物与验收项整理成一张两行交接卡：[贴在这里]"],
];

export const MOVES = Object.freeze(primary.flatMap((move, i) => {
  const [id, name, example, prompt] = rescue[i];
  return [move, { ...move, id, name, title: name, example, prompt }];
}).map((move) => ({ ...move, version: "1" })));

export function getMove(id) {
  return MOVES.find((move) => move.id === id) ?? null;
}

function emptyState() {
  return { stage: 1, active: null, credits: [], cards: [], research: [], reuse: null, reuses: [], reflections: [] };
}

function publicCard(card) {
  const move = getMove(card.moveId);
  return { move_id: move.id, stage: move.stage, name: move.name, starter_prompt: move.prompt,
    consolidated_at: card.at, verified_reuses: card.reuses };
}

function status(state, now, ready) {
  const active = state.active;
  if (active?.reps >= TARGET) return "consolidated";
  if (active?.snoozedUntil > now) return "snoozed";
  if (active && active.expiresAt <= now) return "expired";
  if (!ready) return "probe_required";
  return active ? "active" : "ready";
}

function isBound(event, binding) {
  return Boolean(event.binding && (binding ? event.binding === binding : event.practiceBound));
}

export class Missions {
  constructor(home, { now, timezone, ready }) {
    this.file = path.join(home, "state", "mission.json");
    this.playbookFile = path.join(home, "state", "playbook.json");
    this.state = { ...emptyState(), ...readJson(this.file) };
    this.saved = JSON.stringify(this.state);
    this.now = now;
    this.timezone = timezone;
    this.ready = ready;
  }

  get snapshot() {
    const { active, stage, cards } = this.state;
    const move = getMove(active?.moveId);
    const currentStatus = status(this.state, this.now, this.ready);
    const reps = active?.reps ?? 0;
    return {
      stage, move_id: move?.id ?? null, recipe_version: move?.version ?? null, status: currentStatus,
      consolidation_reps: reps, consolidation_target: TARGET, daily_wins_today: this.wins(dayKey(this.now, this.timezone)),
      issued_at: active?.issuedAt ?? null, expires_at: active?.expiresAt ?? null,
      evidence_status: reps >= TARGET ? "verified" : !this.ready ? "insufficient_source" : reps ? "partial" : "waiting_first",
      playbook_count: cards.length,
    };
  }

  get playbook() {
    return this.state.cards.map(publicCard);
  }

  get firstGraduation() {
    return this.state.cards[0]?.at ?? null;
  }

  get scoringEvents() {
    return [...this.state.credits, ...this.state.reuses, ...this.state.reflections];
  }

  wins(day) {
    return this.state.credits.filter((credit) => dayKey(credit.at, this.timezone) === day).length;
  }

  apply(action, { moveId, session } = {}) {
    const active = this.state.active;
    const now = this.now;
    if (action === "advance-stage") {
      if (this.state.stage >= 5 || active?.reps !== TARGET) return false;
      this.state.stage++;
      this.state.active = null;
      return true;
    }
    if (action === "reflect") {
      const week = weekStart(dayKey(now, this.timezone));
      const id = digest("reflection", week);
      if (!this.state.reflections.some((event) => event.id === id)) {
        this.state.reflections.push({ id, kind: "reflection", at: now, scope: null, explicit: true });
      }
      return true;
    }
    if (action === "snooze") {
      if (!active || active.reps >= TARGET || active.expiresAt <= now) return false;
      active.snoozedUntil = new Date(+new Date(now) + DAY_MS).toISOString();
      active.eligibleAfter = active.snoozedUntil;
      return true;
    }
    if (action === "reuse") {
      if (!this.state.cards.some((card) => card.moveId === moveId)) return false;
      this.state.reuse = { moveId, requestedAt: now, binding: bindingKey(session) };
      return true;
    }
    const move = getMove(moveId);
    if (!["start", "switch"].includes(action) || !move || move.stage !== this.state.stage) return false;
    if (action === "switch" && (!active || active.reps === TARGET || active.moveId === moveId)) return false;
    if (this.state.cards.some((card) => card.moveId === moveId)) return false;

    const binding = bindingKey(session);
    const ongoing = active && active.expiresAt > now && active.reps < TARGET;
    if (action === "start" && ongoing) {
      if (active.moveId !== moveId) return false;
      if (active.snoozedUntil > now || binding && binding !== active.binding) active.eligibleAfter = now;
      active.snoozedUntil = null;
      active.binding = binding ?? active.binding;
      return true;
    }
    let trial = this.state.research.length - 1;
    let rescueIndex = null;
    if (action === "switch") {
      trial = active.trial;
      const rescue = this.state.research[trial].rescues;
      rescueIndex = rescue.length;
      rescue.push({ moveId, beganAt: now, completedAt: null });
    } else {
      trial++;
      this.state.research.push({ moveId, beganAt: now, completedAt: null, rescues: [] });
    }
    this.state.active = {
      moveId, binding: binding ?? (action === "switch" ? active.binding : null), trial, rescueIndex,
      issuedAt: now, eligibleAfter: now, expiresAt: new Date(+new Date(now) + 14 * DAY_MS).toISOString(),
      reps: 0, snoozedUntil: null,
    };
    return true;
  }

  observe(events, meetingWindows = [], probeId) {
    if (!this.ready) return;
    const all = orderedEvents(events.filter((event) => event.at <= this.now && event.id !== probeId));
    const active = this.state.active;
    const move = getMove(active?.moveId);
    const currentStatus = status(this.state, this.now, this.ready);
    if (move && currentStatus === "active") {
      const used = new Set(this.state.credits.flatMap(({ evidence, window }) => window ? [evidence, window] : [evidence]));
      const created = new Map();
      for (const event of all) {
        if (event.kind === "asset_created" && event.verified && event.asset && !created.has(event.asset)) {
          created.set(event.asset, event);
        }
        if (event.at <= active.eligibleAfter || event.at >= active.expiresAt || event.bucket !== "human_direct" ||
            !isBound(event, active.binding)) continue;
        const credit = this.evidence(move, event, created, meetingWindows);
        if (!credit || used.has(credit.evidence) || credit.window && used.has(credit.window) ||
            this.wins(dayKey(event.at, this.timezone)) >= DAILY_WINS) continue;
        used.add(credit.evidence);
        if (credit.window) used.add(credit.window);
        this.state.credits.push(credit);
        active.reps++;
        if (active.reps === TARGET) {
          const trial = this.state.research[active.trial];
          const record = active.rescueIndex === null ? trial : trial.rescues[active.rescueIndex];
          record.completedAt = event.at;
          this.state.cards.push({ moveId: move.id, at: event.at, session: event.session, reuses: 0 });
          break;
        }
      }
    }
    this.observeReuse(all);
  }

  evidence(move, event, created, windows) {
    let window = null;
    if (move.recipe === "attachment_turn") {
      if (event.kind !== "turn" || !event.attachment) return null;
    } else if (move.recipe === "opportunity_window") {
      if (event.kind !== "turn") return null;
      const match = windows.findLast(({ end }) => end <= event.at && +new Date(event.at) - +new Date(end) <= 900_000);
      if (!match) return null;
      window = match.id;
    } else {
      const asset = created.get(event.asset);
      if (!asset || event.kind !== "asset_reused" || !event.explicit || asset.at >= event.at ||
          asset.intent && asset.intent === event.intent || asset.session && asset.session === event.session && !asset.intent) return null;
    }
    const evidence = event.evidence ?? event.id;
    return { id: digest("move", evidence), kind: "move_rep", at: event.at, scope: event.scope, evidence, window };
  }

  observeReuse(events) {
    const pending = this.state.reuse;
    if (!pending) return;
    const card = this.state.cards.find((item) => item.moveId === pending.moveId);
    const alreadyUsed = new Set(this.state.reuses.map((item) => item.evidence));
    const turn = events.find((event) => event.kind === "turn" && event.bucket === "human_direct" &&
      event.at > pending.requestedAt && +new Date(event.at) - +new Date(pending.requestedAt) <= DAY_MS &&
      event.session !== card.session && isBound(event, pending.binding) && !alreadyUsed.has(event.evidence ?? event.id));
    if (!turn) return;
    const evidence = turn.evidence ?? turn.id;
    this.state.reuses.push({
      id: digest("playbook", evidence), kind: "asset_reused", at: turn.at, scope: turn.scope,
      bucket: "human_direct", evidence, explicit: true,
    });
    card.reuses++;
    this.state.reuse = null;
  }

  save() {
    if (JSON.stringify(this.state) !== this.saved) {
      writeJson(this.file, this.state);
      this.saved = JSON.stringify(this.state);
    }
    const cards = this.playbook;
    if (cards.length && JSON.stringify(cards) !== JSON.stringify(readJson(this.playbookFile))) {
      writeJson(this.playbookFile, cards);
    }
  }
}
