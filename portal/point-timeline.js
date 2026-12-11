import { button, el, field, form, input, panel, select, status, table, minute, link } from "./ui.js";
import { get, query, submitter } from "./api.js";
import {
  relationBadge,
  statusBadge,
  relationFacts,
  reviewLinkForm,
  reviewedLinkBlock,
  associateForm,
  followUpList,
} from "./relation.js";

const ACTION_LABELS = {
  observe: "登记线索",
  evidence: "补充证据",
  investigate: "启动调查",
  assess: "确认调查",
  fine: "核定行政处理",
  cost: "核定救援费用",
  recommend: "发出整改要求",
  remedy: "登记整改进度",
  verify: "复查整改",
  close: "确认闭环",
  collectFine: "登记处罚到账",
  collectRescue: "登记救援到账",
  publish: "冻结批次",
  associate: "建立复发关联",
  reviewLink: "核查复发关联",
  followUp: "记录随访判定",
  tick: "时钟",
};

function followUpFormForCycle(cycle, revision, now, send) {
  const scope = select(
    "linkId",
    [["", "点位整体判定（不绑定具体关联）"]].concat(
      cycle.links.map((row) => [row.linkId, row.linkId + " · " + row.caseId + " · " + row.kindShort]),
    ),
  );
  const needed = input("needed", "yes", { type: "checkbox", value: "yes" });
  const note = el("textarea", { name: "note", required: true, maxlength: 300 }, "说明本次关联后该原点位是否仍需随访及安排");
  return form(
    [
      field("随访范围", scope),
      field("是否影响后续随访（勾选表示需要随访）", needed),
      field("随访说明", note),
    ],
    "记录随访判定",
    (values) =>
      send({
        action: "followUp",
        actor: "oversight",
        revision,
        minute: now,
        id: cycle.id,
        linkId: values.linkId || null,
        needed: values.needed === "yes",
        note: values.note,
      }),
  );
}

function linkCard(item, revision, now, send) {
  const pseudoRecord = { id: item.caseId, recurrence: item };
  return panel(
    el("h4", {}, item.caseId + " · " + item.kindShort),
    el("p", { class: "rel-head" }, relationBadge(item), " ", statusBadge(item.status), " ", item.kindLabel),
    relationFacts(item),
    el("p", { class: "muted rel-basis" }, item.basis),
    el(
      "p",
      {},
      "本案当前阶段：" + item.caseStatus + " · " + item.caseSummary + " ",
      link("打开案卷详情", "/case?id=" + item.caseId),
    ),
    item.status === "pending"
      ? reviewLinkForm(pseudoRecord, revision, now, send)
      : reviewedLinkBlock(pseudoRecord),
  );
}

export async function openPointTimeline(host, initialPoint, points, signal) {
  const feedback = el("div", { "aria-live": "polite" }),
    body = el("div");
  const pointSelect = select(
    "timelinePoint",
    (points ?? []).map((row) => [row.point, row.point + " · " + (row.name || row.point) + "（" + row.count + " 件）"]),
  );
  pointSelect.value = initialPoint;
  const reloadButton = button("重新读取该点位");
  let currentPoint = initialPoint;
  const writer = submitter({
    feedback,
    signal,
    onSuccess: () => load().catch((error) => feedback.replaceChildren(status(error.message, true))),
  });

  function render(data) {
    const todoBlock = data.todos.length
      ? panel(
          el("h3", {}, "点位当前待办（第 " + data.revision + " 版 · " + minute(data.minute) + "）"),
          el(
            "ul",
            { class: "todo-list" },
            ...data.todos.map((todo) =>
              el("li", {}, todo.text, " ", link("去办理", "/case?id=" + todo.caseId)),
            ),
          ),
        )
      : panel(el("h3", {}, "点位当前待办"), status("该点位当前没有待办事项。"));

    const cycleBlocks = data.cycles.map((cycle) =>
      el(
        "section",
        { "data-cycle-id": cycle.id },
        el("h3", {}, "原处置周期 · " + cycle.id + " · " + cycle.status),
        el("p", { class: "muted" }, cycle.summary),
        el(
          "dl",
          { class: "rel-facts" },
          el("dt", {}, "发现 / 登记"),
          el("dd", {}, minute(cycle.observed) + " / " + minute(cycle.created)),
          el("dt", {}, "旧整改验收"),
          el(
            "dd",
            {},
            cycle.remedy?.verified
              ? (cycle.remedy.verified.passed ? "通过 " : "未通过 ") + minute(cycle.remedy.verified.minute)
              : "无",
          ),
          el("dt", {}, "闭环时点"),
          el("dd", {}, cycle.review ? minute(cycle.review.minute) : "未闭环"),
        ),
        cycle.assessment
          ? el("p", {}, "原调查结论：" + cycle.assessment.outcome + " · " + cycle.assessment.summary)
          : null,
        cycle.remedy
          ? el(
              "p",
              {},
              "整改要求：" + cycle.remedy.requirements + "（截止 " + minute(cycle.remedy.deadline) + "）",
              cycle.remedy.verified
                ? "；复查" +
                  (cycle.remedy.verified.passed ? "通过" : "未通过") +
                  " · " +
                  cycle.remedy.verified.summary
                : "；尚未复查",
            )
          : null,
        cycle.review ? el("p", { class: "muted" }, "监督闭环：" + cycle.review.summary) : null,
        el("h4", {}, "原点位随访记录（追加说明，不改写原结论）"),
        followUpList(cycle),
        followUpFormForCycle(cycle, data.revision, data.minute, writer.send),
        el("h4", {}, "复发关联线索（" + cycle.links.length + " 件）"),
        ...cycle.links.map((item) => linkCard(item, data.revision, data.minute, writer.send)),
      ),
    );

    const cycleIds = new Set(data.cycles.map((cycle) => cycle.id));
    const loose = data.nodes.filter((node) => !node.recurrence && !cycleIds.has(node.id));
    const looseBlocks = loose.map((node) =>
      el(
        "section",
        { "data-case-id": node.id },
        el("h4", {}, "未关联案卷 · " + node.id + " · " + node.status),
        el("p", {}, node.summary),
        associateForm(data.nodes, node, data.revision, data.minute, writer.send, "ranger"),
        link("打开案卷详情", "/case?id=" + node.id),
      ),
    );

    const eventTable = table(
      "同一点位处置事件时间线",
      ["版次", "案号", "时点", "办理", "阶段", "部门", "关联"],
      data.events.map((event) => [
        event.sequence,
        link(event.id, "/case?id=" + event.id),
        minute(event.minute),
        ACTION_LABELS[event.action] ?? event.action,
        event.stage,
        event.actor,
        event.linkId || "—",
      ]),
    );

    body.replaceChildren(
      todoBlock,
      ...(cycleBlocks.length ? cycleBlocks : [panel(el("h3", {}, "原处置周期"), status("该点位还没有被关联的原处置周期。"))]),
      ...looseBlocks,
      panel(eventTable),
    );
  }

  async function load() {
    const data = await get("point?" + query({ point: currentPoint }), { signal });
    if (signal.aborted) return;
    render(data);
  }

  pointSelect.addEventListener("change", () => {
    currentPoint = pointSelect.value;
    load().catch((error) => feedback.replaceChildren(status(error.message, true)));
  });
  reloadButton.addEventListener("click", () => {
    load().catch((error) => feedback.replaceChildren(status(error.message, true)));
  });

  host.replaceChildren(
    panel(
      el("h2", {}, "点位处置时间线"),
      el(
        "div",
        { class: "toolbar" },
        field("切换点位（仅按需读取该点位历史）", pointSelect),
        reloadButton,
        feedback,
      ),
      body,
    ),
  );
  await load();
}
