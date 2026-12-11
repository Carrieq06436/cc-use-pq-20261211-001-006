import { button, el, field, form, input, metrics, panel, select, status, table, minute, link } from "./ui.js";
import { get, submitter } from "./api.js";
import { relationBadge, statusBadge, classifyHint } from "./relation.js";

const labels = {
  observe: "线索登记",
  evidence: "证据补充",
  assess: "调查结论",
  fine: "行政处理",
  cost: "救援核算",
  recommend: "整改要求",
  remedy: "整改进度",
  verify: "整改复查",
  close: "监督闭环",
  publish: "冻结批次",
  associate: "建立复发关联",
  reviewLink: "核查复发关联",
  followUp: "记录随访判定",
};
export { labels as actionLabels };

function newSignal(revision, now, send, cases) {
  const source = input("source", "现场巡护", { maxlength: 50, required: true });
  const point = input("point", "M-A", { maxlength: 30, required: true });
  const observed = input("observed", now, {
    type: "number",
    min: 0,
    max: 1440,
    required: true,
  });
  const registeredAt = input("registeredAt", now, {
    type: "number",
    min: now,
    max: 1440,
    required: true,
    title: "登记提交时点，随办案时钟只增不减",
  });
  const summary = el("textarea", { name: "summary", required: true, maxlength: 180 }, "合成风险观察");
  const evidenceName = input("name", "坡面步道边缘踩踏痕迹", {
    maxlength: 80,
    required: true,
  });
  const kind = document.createElement("select");
  kind.name = "kind";
  for (const [value, label] of [
    ["field-note", "现场记录"],
    ["photo-note", "照片说明"],
    ["witness-note", "目击摘要"],
    ["rescue-record", "救援记录"],
  ]) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    kind.append(option);
  }
  const evidenceBody = el("textarea", { name: "body", required: true, maxlength: 1500 }, "本地合成证据描述，不含真实坐标或个人资料。");
  const linkTo = select(
    "linkTo",
    [["", "不关联 · 作为独立线索受理"]].concat(
      cases.map((row) => [row.id, row.id + " · " + row.point + " · " + row.status]),
    ),
  );
  const hint = el("p", { class: "muted rel-hint", "data-relation-hint": "" }, "选择同点位原案卷后，按发现时点与旧整改验收时点预览关联形态。");
  function updateHint() {
    const predecessor = cases.find((row) => row.id === linkTo.value);
    if (!predecessor) {
      hint.textContent = "未选择关联：本线索将作为独立案卷受理，不进入复发计数。";
      hint.dataset.kind = "";
      return;
    }
    const preview = classifyHint(observed.value, registeredAt.value, predecessor);
    hint.textContent = preview.text;
    hint.dataset.kind = preview.kind;
  }
  for (const control of [observed, registeredAt]) control.addEventListener("input", updateHint);
  linkTo.addEventListener("change", updateHint);
  updateHint();
  return form(
    [
      field("线索来源", source),
      field("虚构风险点", point),
      field("发现时点（线索实际被观察到的时间，可早于登记）", observed),
      field("登记时点（提交入库的办案时钟）", registeredAt),
      field("线索说明", summary),
      field("关联同点位原处置周期（可选）", linkTo),
      hint,
      field("首条证据名称", evidenceName),
      field("证据类型", kind),
      field("证据摘要", evidenceBody),
    ],
    "登记线索",
    (values) =>
      send({
        action: "observe",
        actor: "ranger",
        revision,
        minute: Number(values.registeredAt),
        source: values.source,
        point: values.point,
        observed: Number(values.observed),
        summary: values.summary,
        evidence: { name: values.name, kind: values.kind, body: values.body },
        ...(values.linkTo ? { linkTo: values.linkTo } : {}),
      }),
  );
}

function tableRows(data) {
  return table(
    "待处理治理线索",
    ["案号", "风险点", "复发关联", "阶段", "证据数", "发现时点", "登记时点", "线索"],
    data.cases.map((row) => [
      link(row.id, "/case?id=" + row.id),
      row.point,
      row.recurrence
        ? el("span", { class: "rel-cell" }, relationBadge(row.recurrence), " ", statusBadge(row.recurrence.status))
        : "独立线索",
      row.status,
      row.evidenceCount,
      minute(row.observed),
      minute(row.created),
      row.summary,
    ]),
  );
}
export async function show(root, signal) {
  const feedback = el("div", { "aria-live": "polite" }),
    content = el("div");
  let serial = 0;
  const writer = submitter({ feedback, signal, onSuccess: refresh });
  async function refresh() {
    const index = ++serial;
    const [cases, departments] = await Promise.all([get("cases", { signal }), get("departments", { signal })]);
    if (signal.aborted || index !== serial) return;
    content.dataset.revision = cases.revision;
    content.replaceChildren(
      metrics([
        ["案卷数量", cases.cases.length],
        ["当前办案时点", minute(cases.minute)],
        ["待核查相似关联", cases.cases.filter((row) => row.recurrence && row.recurrence.status === "pending").length],
        ["已核实复发", cases.cases.filter((row) => row.recurrence?.verdict === "recurrence").length],
        ["线索来源", departments.departments.find((row) => row.id === "ranger").name],
      ]),
      panel(el("h2", {}, "巡护线索登记"), newSignal(cases.revision, cases.minute, writer.send, cases.cases)),
      tableRows(cases),
    );
  }
  root.replaceChildren(el("h1", {}, "巡护线索"), feedback, content);
  await refresh();
}
