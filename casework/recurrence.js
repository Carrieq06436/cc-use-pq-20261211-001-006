import { assertThat, text } from "../intake/guards.js";

// 复发关联的三种时间形态。判定边界是旧整改“复查通过”的验收时点，
// 而不是旧案卷的登记时点或闭环时点。
export const RELATION_KINDS = {
  "cycle-late": {
    label: "原周期遗留：发现早于旧整改验收、登记较晚",
    short: "周期遗留",
    confirm: "same-cycle",
  },
  "post-verify": {
    label: "验收后复发：发现发生在旧整改验收之后",
    short: "验收后复发",
    confirm: "recurrence",
  },
  "open-cycle": {
    label: "原周期未验收：旧整改仍在跟踪",
    short: "周期进行中",
    confirm: "same-cycle",
  },
};

// 每种时间形态允许调查岗位作出的核查结论。结论必须与时间事实相容，
// 待核查（pending）的关联一律不计入已核实复发。
export const LINK_VERDICTS = {
  "cycle-late": [
    ["same-cycle", "确认属原周期同一问题，转入原周期核查与随访"],
    ["independent", "核查后认为应按独立线索受理"],
  ],
  "open-cycle": [
    ["same-cycle", "并入仍在进行的原处置周期"],
    ["independent", "核查后按独立线索受理"],
  ],
  "post-verify": [
    ["recurrence", "确认是验收之后的复发，另案独立办理"],
    ["not-recurrence", "排除复发相似，按一般线索处理"],
  ],
};

export function clock(minute) {
  return minute == null
    ? "—"
    : String(Math.floor(minute / 60)).padStart(2, "0") +
      ":" +
      String(minute % 60).padStart(2, "0");
}

export function passedVerification(record) {
  const verified = record?.remedy?.verified;
  return verified && verified.passed === true ? verified : null;
}

// 只依据两组时点事实分类，不读取任何办理结论，保证登记时的判定可复核。
export function classifyRelation(record, predecessor) {
  const verified = passedVerification(predecessor);
  if (!verified) {
    return { kind: "open-cycle", verifiedMinute: null, registeredAfterAcceptance: false };
  }
  const verifiedMinute = verified.minute;
  const registeredAfterAcceptance = record.created > verifiedMinute;
  if (record.observed < verifiedMinute) {
    return { kind: "cycle-late", verifiedMinute, registeredAfterAcceptance };
  }
  return { kind: "post-verify", verifiedMinute, registeredAfterAcceptance };
}

function basisText(record, predecessor, fact) {
  if (fact.kind === "open-cycle") {
    return (
      "本线索发现于 " +
      clock(record.observed) +
      "、登记于 " +
      clock(record.created) +
      "；原案卷 " +
      predecessor.id +
      " 的整改尚未复查通过，按在办原周期关联核查。"
    );
  }
  if (fact.kind === "cycle-late") {
    return (
      "本线索发现时点 " +
      clock(record.observed) +
      " 早于 " +
      predecessor.id +
      " 旧整改验收时点 " +
      clock(fact.verifiedMinute) +
      "，登记时点 " +
      clock(record.created) +
      (fact.registeredAfterAcceptance ? " 晚于验收" : " 不晚于验收") +
      "；属原周期内已发生但延迟登记的线索，应按原周期事实核查并判断旧整改随访。"
    );
  }
  return (
    "本线索发现时点 " +
    clock(record.observed) +
    " 不早于 " +
    predecessor.id +
    " 旧整改验收时点 " +
    clock(fact.verifiedMinute) +
    "，登记于 " +
    clock(record.created) +
    "；属验收之后出现的相似情况，保留独立证据与责任办理。"
  );
}

// 在新案卷上建立关联。关联是追加式事实：不修改原案卷的调查、整改验收或闭环结论。
export function attachRelation(state, record, predecessorId, minute) {
  assertThat(
    typeof predecessorId === "string" && Object.hasOwn(state.cases, predecessorId),
    "relation",
    "找不到要关联的原案卷",
    404,
  );
  const predecessor = state.cases[predecessorId];
  assertThat(predecessor.id !== record.id, "relation", "案卷不能与自身建立复发关联");
  assertThat(predecessor.point === record.point, "relation", "只能关联同一合成风险点的原处置周期");
  assertThat(!record.recurrence, "relation", "该案卷已经建立复发关联，不能重复关联", 409);
  const fact = classifyRelation(record, predecessor);
  state.nextLink = (state.nextLink ?? 0) + 1;
  const linkId = "R" + String(state.nextLink).padStart(4, "0");
  record.recurrence = {
    linkId,
    predecessorId: predecessor.id,
    kind: fact.kind,
    kindLabel: RELATION_KINDS[fact.kind].label,
    observed: record.observed,
    created: record.created,
    verifiedMinute: fact.verifiedMinute,
    closedMinute: predecessor.review?.minute ?? null,
    registeredAfterAcceptance: fact.registeredAfterAcceptance,
    basis: basisText(record, predecessor, fact),
    status: "pending", // pending | confirmed | refuted
    verdict: null, // same-cycle | independent | recurrence | not-recurrence
    review: null, // { department, minute, summary }
    createdAt: minute,
  };
  return record.recurrence;
}

export function linkVerdictAllowed(kind, verdict) {
  return (LINK_VERDICTS[kind] ?? []).some(([value]) => value === verdict);
}

// 点位当前待办：既包含各案卷按阶段产生的办理事项，也包含关联核查与随访判定。
// 待确认关联只生成“待核查”事项，不会出现在已核实复发计数里。
export function pointTodoItems(records, minute = 0) {
  const items = [];
  const push = (item) => items.push(item);
  for (const record of records) {
    if (record.stage === "signal")
      push({
        key: record.id + ":signal",
        caseId: record.id,
        kind: "accept",
        text: record.id + " 待核线索，等待启动调查",
      });
    if (record.stage === "investigating")
      push({
        key: record.id + ":investigating",
        caseId: record.id,
        kind: "investigate",
        text: record.id + " 调查中，等待调查结论",
      });
    if (record.stage === "dual") {
      const missing = [
        ...(!record.fine ? ["行政处理核定"] : []),
        ...(!record.rescue ? ["救援费用核定"] : []),
      ];
      push({
        key: record.id + ":dual",
        caseId: record.id,
        kind: "dual",
        text: record.id + " 双项责任待核（" + (missing.join("、") || "已齐全") + "）",
      });
    }
    if (record.stage === "remedy" && record.remedy) {
      const overdue = record.remedy.deadline < minute && !record.remedy.verified?.passed;
      push({
        key: record.id + ":remedy",
        caseId: record.id,
        kind: "remedy",
        text:
          record.id +
          " 整改跟踪" +
          (overdue ? "（已逾期）" : "") +
          "，最近进度 " +
          (record.remedy.progress.at(-1)?.percent ?? 0) +
          "%",
      });
    }
    if (record.stage === "review")
      push({
        key: record.id + ":review",
        caseId: record.id,
        kind: "close",
        text: record.id + " 复查已通过，等待监督闭环",
      });
    if (record.recurrence?.status === "pending")
      push({
        key: record.id + ":link-pending",
        caseId: record.id,
        kind: "relation",
        text:
          record.id +
          " 相似关联待核查（" +
          (RELATION_KINDS[record.recurrence.kind]?.short ?? "关联") +
          " → " +
          record.recurrence.predecessorId +
          "）",
      });
  }
  // 已确认属原周期的遗留线索，而原周期还没有任何随访判定时，提示需要随访。
  for (const record of records) {
    const link = record.recurrence;
    if (link && link.status === "confirmed" && link.verdict === "same-cycle") {
      const predecessor = records.find((row) => row.id === link.predecessorId);
      if (predecessor && (predecessor.followUps?.length ?? 0) === 0)
        push({
          key: link.predecessorId + ":followup:" + record.id,
          caseId: link.predecessorId,
          kind: "followup",
          text:
            link.predecessorId +
            " 原整改可能需要随访（" +
            record.id +
            " 确认属同一原周期）",
        });
    }
  }
  return items;
}

export function assertValidLinkId(value) {
  return text(value, "关联编号", 40);
}
