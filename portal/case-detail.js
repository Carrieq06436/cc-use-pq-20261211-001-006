import { button, el, field, form, input, metrics, panel, status, table, minute, link } from "./ui.js";
import { get, query } from "./api.js";
import { relationBadge, statusBadge, relationFacts, reviewedLinkBlock, followUpList } from "./relation.js";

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
};

export async function openEvidence(target, id, version, signal) {
  const page = await get("evidence?" + query({ id, version, size: 5 }), {
    signal,
  });
  const list = el("div");
  for (const file of page.items) {
    const reveal = button("展开 " + file.name),
      body = el("div");
    reveal.addEventListener("click", async () => {
      reveal.disabled = true;
      try {
        const content = await get("evidence-body?" + query({ id, version, evidence: file.id }), { signal });
        if (signal.aborted) return;
        body.replaceChildren(el("p", {}, content.body), el("p", { class: "muted" }, content.digest));
        reveal.hidden = true;
      } catch (error) {
        if (!signal.aborted) body.replaceChildren(status(error.message, true));
      } finally {
        reveal.disabled = false;
      }
    });
    list.append(panel(el("h3", {}, file.name + " · " + file.kind), el("p", {}, "来源 " + file.author + " · " + minute(file.created)), reveal, body));
  }
  target.replaceChildren(el("h2", {}, "原始证据 · 第 " + version + " 版"), list);
}
export async function detail(root, signal) {
  const id = new URLSearchParams(location.search).get("id");
  const data = await get("case?" + query({ id }), { signal });
  if (signal.aborted) return;
  const evidence = el("div"),
    show = button("按需查阅证据摘要");
  show.addEventListener("click", async () => {
    show.disabled = true;
    try {
      await openEvidence(evidence, id, data.revision, signal);
      show.hidden = true;
    } catch (error) {
      if (!signal.aborted) evidence.replaceChildren(status(error.message, true));
    } finally {
      show.disabled = false;
    }
  });
  const events = table(
    "案卷状态事件",
    ["版次", "时点", "办理", "阶段", "部门"],
    data.events.map((row) => [row.sequence, minute(row.minute), ACTION_LABELS[row.action] ?? row.action, row.stage, row.actor]),
  );
  const assessment = data.assessment ? panel(el("h2", {}, "调查结论"), el("p", {}, data.assessment.summary), el("p", {}, data.assessment.outcome), el("p", { class: "muted" }, "引用证据封印 " + data.assessment.seal)) : null;
  const recurrencePanel = data.recurrence
    ? panel(
        el("h2", {}, "复发关联 · " + data.recurrence.linkId),
        el("p", { class: "rel-head" }, relationBadge(data.recurrence), " ", statusBadge(data.recurrence.status), " ", data.recurrence.kindLabel),
        relationFacts(data.recurrence),
        el("p", { class: "muted rel-basis" }, data.recurrence.basis),
        el("p", {}, "原周期案卷：", link(data.recurrence.predecessorId, "/case?id=" + data.recurrence.predecessorId)),
        reviewedLinkBlock(data),
      )
    : null;
  const followUpPanel = data.followUps?.length
    ? panel(el("h2", {}, "本点位原周期随访判定（追加记录）"), followUpList(data))
    : null;
  root.replaceChildren(
    el("h1", {}, data.id + " · " + data.status),
    panel(
      el("p", {}, data.source + " · " + data.point + " ", link("在运营总览查看该点位时间线", "/?point=" + encodeURIComponent(data.point))),
      metrics([
        ["发现", minute(data.observed)],
        ["登记", minute(data.created)],
        ["证据条数", data.evidenceCount],
        ["证据封印", data.evidenceSeal?.slice(0, 12)],
      ]),
      el("p", {}, data.summary),
    ),
    recurrencePanel,
    followUpPanel,
    assessment,
    panel(show, evidence),
    events,
  );
}
