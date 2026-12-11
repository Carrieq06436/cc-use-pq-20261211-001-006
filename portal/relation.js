import { el, field, form, input, panel, select, minute } from "./ui.js";

export const KIND_META = {
  "cycle-late": { short: "周期遗留", cls: "rel-cycle", title: "原周期遗留（发现早于验收、登记较晚）" },
  "post-verify": { short: "验收后复发", cls: "rel-recur", title: "验收后发现的疑似复发" },
  "open-cycle": { short: "周期进行中", cls: "rel-open", title: "原整改尚未通过验收" },
};
export const STATUS_META = {
  pending: { text: "待核查", cls: "st-pending" },
  confirmed: { text: "已确认", cls: "st-confirmed" },
  refuted: { text: "已排除", cls: "st-refuted" },
};
export const VERDICT_OPTIONS = {
  "cycle-late": [
    ["same-cycle", "确认属原周期同一问题，按原周期核查并随访"],
    ["independent", "核查后按独立线索受理"],
  ],
  "open-cycle": [
    ["same-cycle", "并入在办原处置周期"],
    ["independent", "按独立线索受理"],
  ],
  "post-verify": [
    ["recurrence", "确认验收后复发，另案独立办理"],
    ["not-recurrence", "排除复发相似，按一般线索处理"],
  ],
};
export const VERDICT_TEXT = {
  "same-cycle": "确认属原周期同一问题",
  recurrence: "确认验收后复发",
  independent: "核查后作为独立线索",
  "not-recurrence": "排除复发相似",
};

export function relationBadge(link) {
  const meta = KIND_META[link.kind] ?? { short: link.kind, cls: "" };
  return el("span", { class: "tag " + meta.cls, title: link.kindLabel ?? meta.title }, meta.short);
}
export function statusBadge(status) {
  const meta = STATUS_META[status] ?? { text: status, cls: "" };
  return el("span", { class: "tag " + meta.cls }, meta.text);
}

export function relationFacts(link) {
  const rows = [
    ["本线索发现", minute(link.observed)],
    ["本线索登记", minute(link.created)],
    ["旧整改验收", link.verifiedMinute == null ? "尚未验收" : minute(link.verifiedMinute)],
    ["关联原案卷", link.predecessorId],
  ];
  return el(
    "dl",
    { class: "rel-facts" },
    ...rows.flatMap(([term, value]) => [el("dt", {}, term), el("dd", {}, value)]),
  );
}

// 调查页 / 点位时间线共用的关联核查表单。结论一旦提交即固化，服务端拒绝重复覆盖。
export function reviewLinkForm(record, revision, now, send) {
  const link = record.recurrence;
  if (!link || link.status !== "pending") return null;
  const verdict = select(
    "verdict",
    (VERDICT_OPTIONS[link.kind] ?? [["same-cycle", "确认关联"]]).map(([value, title]) => [value, title]),
  );
  return panel(
    el("h4", {}, "复发关联核查 · " + link.linkId),
    el("p", { class: "muted" }, link.basis),
    relationFacts(link),
    form(
      [
        field("核查结论", verdict),
        field("核查说明", el("textarea", { name: "summary", required: true, maxlength: 300 }, "核对时点事实与现场材料后填写")),
      ],
      "核查关联并记录结论",
      (values) =>
        send({
          action: "reviewLink",
          actor: "county",
          revision,
          minute: now,
          id: record.id,
          verdict: values.verdict,
          summary: values.summary,
        }),
    ),
  );
}

export function reviewedLinkBlock(record) {
  const link = record.recurrence;
  if (!link || link.status === "pending") return null;
  return panel(
    el("h4", {}, "关联核查结论 · " + link.linkId),
    el("p", {}, VERDICT_TEXT[link.verdict] ?? link.verdict),
    el("p", { class: "muted" }, link.review ? link.review.department + " · " + minute(link.review.minute) + " · " + link.review.summary : ""),
  );
}

// 为尚未关联的案卷补建关联；候选来自同一点位的其它案卷，服务端再做权威校验。
export function associateForm(candidates, record, revision, now, send, actor = "ranger") {
  const options = [["", "不关联（作为独立线索受理）"]].concat(
    candidates
      .filter((row) => row.id !== record.id && row.point === record.point)
      .map((row) => [row.id, row.id + " · " + row.point + " · " + row.status]),
  );
  if (options.length === 1) return null;
  const linkTo = select("linkTo", options);
  return panel(
    el("h4", {}, "关联同点位原处置周期"),
    form(
      [field("选择原案卷（按时点事实自动判定形态）", linkTo)],
      "建立复发关联",
      (values) =>
        send({
          action: "associate",
          actor,
          revision,
          minute: now,
          id: record.id,
          linkTo: values.linkTo,
        }),
    ),
  );
}

// 点位时间线上的随访判定：只向原周期追加说明，不改写已确认的验收与闭环结论。
export function followUpForm(predecessor, revision, now, send, linkId = "") {
  const note = el("textarea", { name: "note", required: true, maxlength: 300 }, "说明该原点位是否需要继续随访及安排");
  const needed = input("needed", "yes", { type: "checkbox", value: "yes" });
  const linkInput = input("linkId", linkId, { maxlength: 40 });
  return panel(
    el("h4", {}, "点位随访判定 · " + predecessor.id),
    form(
      [
        field("是否影响后续随访（勾选表示需要随访）", needed),
        field("随访说明", note),
        field("关联编号（可留空，表示点位级判定）", linkInput),
      ],
      "记录随访判定",
      (values) =>
        send({
          action: "followUp",
          actor: "oversight",
          revision,
          minute: now,
          id: predecessor.id,
          linkId: values.linkId || null,
          needed: values.needed === "yes",
          note: values.note,
        }),
    ),
  );
}

export function followUpList(predecessor) {
  const rows = predecessor.followUps ?? [];
  if (!rows.length) return el("p", { class: "muted" }, "尚未记录随访判定。");
  return el(
    "ul",
    { class: "followups" },
    ...rows.map((row) =>
      el(
        "li",
        {},
        el("span", { class: "tag " + (row.needed ? "st-pending" : "st-confirmed") }, row.needed ? "需要随访" : "无需随访"),
        " " + row.department + " · " + minute(row.minute) + " · " + row.note + (row.linkId ? "（" + row.linkId + "）" : ""),
      ),
    ),
  );
}

// 轻量内联提示：与服务端 classifyRelation 使用同一条验收时点边界规则。
export function classifyHint(observed, created, predecessor) {
  const verified = predecessor?.remedy?.verified;
  if (!verified || verified.passed !== true)
    return { kind: "open-cycle", text: "原整改尚未复查通过：将按在办原周期关联核查。" };
  const boundary = verified.minute;
  if (Number(observed) < boundary)
    return {
      kind: "cycle-late",
      text: "发现 " + minute(Number(observed)) + " 早于旧整改验收 " + minute(boundary) + "：登记后判定为「原周期遗留」，走原周期核查并提示随访。",
    };
  return {
    kind: "post-verify",
    text: "发现 " + minute(Number(observed)) + " 不早于验收 " + minute(boundary) + "：判定为「验收后复发」，保留独立证据与责任办理。",
  };
}
