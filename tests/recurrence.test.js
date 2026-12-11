import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harness } from "./scenario.js";
import { dashboard } from "../casework/report.js";
import { pointView } from "../casework/points.js";
import { integrity } from "../casework/integrity.js";
import { createApp } from "../casework/server.js";

// 构造一个已完成警示整改、复查通过并闭环的 M-A 旧周期；验收时点固定为 545。
function seedOldCycle(app, point = "M-A") {
  const created = app.observe({
    point,
    minute: 480,
    observed: 470,
    summary: "雾松岭步道边界原有踩踏与警示整改问题",
    evidence: { name: "旧周期现场记录", kind: "field-note", body: "旧周期合成证据：边界踩踏痕迹与警示标志" },
  });
  const id = created.id;
  app.step("investigate", { actor: "county", id, minute: 485, summary: "旧周期启动调查" });
  app.step("assess", {
    actor: "county",
    id,
    minute: 490,
    outcome: "substantiated",
    summary: "旧周期核对属实",
    evidenceIds: [app.state().cases[id].evidence[0].id],
  });
  app.step("fine", { actor: "county", id, minute: 495, amount: 800, reference: "SYN-RULE-1" });
  app.step("cost", { actor: "rescue", id, minute: 500, amount: 9200, operationId: "RES-OLD-" + id, minutes: 90 });
  app.step("recommend", {
    actor: "oversight",
    id,
    minute: 505,
    deadline: 560,
    requirements: "设置虚构风险标记并完成巡查整改",
  });
  app.step("remedy", { actor: "county", id, minute: 540, percent: 100, note: "旧整改完成，警示与步道修复到位" });
  app.step("verify", { actor: "oversight", id, minute: 545, passed: true, summary: "旧整改复查通过" });
  app.step("close", { actor: "oversight", id, minute: 550, summary: "旧周期监督闭环" });
  return { id, verifiedMinute: 545 };
}

function observeLinked(app, fields) {
  return app.step("observe", {
    actor: "ranger",
    source: "合成巡护",
    point: "M-A",
    summary: "同点位相似线索",
    evidence: { name: "新线索记录", kind: "field-note", body: "新的合成证据摘要" },
    ...fields,
  });
}

test("发现早于验收但登记晚 → 周期遗留；验收后发现 → 复发；待确认不增加已核实复发", () => {
  const app = harness();
  const old = seedOldCycle(app);
  const oldBefore = structuredClone(app.state().cases[old.id]);

  const late = observeLinked(app, {
    minute: 610,
    observed: 520,
    summary: "复查验收前已可见的同类踩踏，延迟补登",
    evidence: { name: "延迟线索记录", kind: "field-note", body: "验收前时段的同类痕迹摘要" },
    linkTo: old.id,
  });
  const lateId = late.id;
  const lateLink = app.state().cases[lateId].recurrence;
  assert.equal(lateId, "C0002");
  assert.equal(lateLink.linkId, "R0001");
  assert.equal(lateLink.kind, "cycle-late");
  assert.equal(lateLink.verifiedMinute, 545);
  assert.equal(lateLink.registeredAfterAcceptance, true);
  assert.equal(lateLink.status, "pending");
  assert.match(lateLink.basis, /早于/);

  const recur = observeLinked(app, {
    minute: 660,
    observed: 650,
    summary: "验收之后再次出现同类踩踏",
    evidence: { name: "复发线索记录", kind: "photo-note", body: "验收后新拍摄的同类痕迹" },
    linkTo: old.id,
  });
  const recurId = recur.id;
  assert.equal(recurId, "C0003");
  const recurLink = app.state().cases[recurId].recurrence;
  assert.equal(recurLink.linkId, "R0002");
  assert.equal(recurLink.kind, "post-verify");
  assert.equal(recurLink.status, "pending");

  let report = dashboard(app.state());
  assert.equal(report.total, 3);
  assert.equal(report.recurrence.links, 2);
  assert.equal(report.recurrence.pending, 2);
  assert.equal(report.recurrence.verifiedRecurrence, 0, "待确认相似线索不得计入已核实复发");
  assert.equal(report.recurrence.cycleContinuation, 0);
  const pointRow = report.points.find((row) => row.point === "M-A");
  assert.equal(pointRow.count, 3);
  assert.equal(pointRow.open, 2);
  assert.ok(pointRow.todoLabels.some((text) => text.includes("C0002") && text.includes("相似关联待核查")));
  assert.ok(pointRow.todoLabels.some((text) => text.includes("C0003")));

  // 调查岗位按原周期事实核查 C0002：确认属同一原周期。办理时钟只增不减，
  // 因此两次核查都安排在两条线索登记之后。
  app.step("reviewLink", {
    actor: "county",
    id: lateId,
    minute: 670,
    verdict: "same-cycle",
    summary: "时点与旧周期材料吻合，确属原周期同一问题，转随访",
  });
  report = dashboard(app.state());
  assert.equal(report.recurrence.cycleContinuation, 1);
  assert.equal(report.recurrence.verifiedRecurrence, 0, "周期遗留确认也不算验收后复发");
  assert.equal(report.recurrence.pending, 1);
  const view = pointView(app.state(), "M-A");
  assert.ok(view.todos.some((todo) => todo.kind === "followup" && todo.caseId === old.id), "总览应提示哪次原整改需要随访");

  // 与时点形态不相容的结论被拒绝，且状态不被污染。
  app.reject(
    "reviewLink",
    { actor: "county", id: recurId, minute: 671, verdict: "same-cycle", summary: "错误结论" },
    "verdict",
  );
  app.step("reviewLink", {
    actor: "county",
    id: recurId,
    minute: 672,
    verdict: "recurrence",
    summary: "证据显示验收后再次发生，确认复发",
  });
  // 重复核查同一关联被拒绝，不能覆盖第一次结论。
  app.reject(
    "reviewLink",
    { actor: "county", id: lateId, minute: 673, verdict: "independent", summary: "试图改判" },
    "relation",
  );
  report = dashboard(app.state());
  assert.equal(report.recurrence.verifiedRecurrence, 1);
  assert.equal(report.recurrence.pending, 0);
  assert.equal(report.recurrence.cycleContinuation, 1);
  assert.equal(app.state().cases[recurId].recurrence.verdict, "recurrence");

  // 监督岗位在原点位记录随访判定（追加到原案卷），原已确认结论保持不变。
  app.step("followUp", {
    actor: "oversight",
    id: old.id,
    minute: 680,
    linkId: "R0001",
    needed: true,
    note: "旧整改验收前已有痕迹，安排回访并加密巡护",
  });
  const oldRecord = app.state().cases[old.id];
  assert.equal(oldRecord.followUps.length, 1);
  assert.equal(oldRecord.followUps[0].id, "FU-C0001-1");
  assert.equal(oldRecord.followUps[0].needed, true);
  assert.deepEqual(oldRecord.assessment, oldBefore.assessment, "新记录不得覆盖原调查结论");
  assert.deepEqual(oldRecord.remedy.verified, oldBefore.remedy.verified, "新记录不得覆盖原复查验收结论");
  assert.deepEqual(oldRecord.review, oldBefore.review, "新记录不得覆盖原闭环结论");
  assert.equal(oldRecord.remedy.verified.minute, 545);

  const afterFollow = pointView(app.state(), "M-A");
  assert.equal(
    afterFollow.todos.some((todo) => todo.kind === "followup" && todo.caseId === old.id),
    false,
    "已记录随访判定后不再提示待判定",
  );
  assert.equal(integrity(app.state()).failed, 0, "关联与时点事实应通过账本核验");
});

test("事后补建关联受同点位、自身、重复、角色和存在性约束", () => {
  const app = harness();
  const old = seedOldCycle(app);
  const other = app.observe({ point: "M-B", minute: 605, observed: 600, summary: "另一点位线索" });
  const fresh = observeLinked(app, { minute: 610, observed: 520, summary: "先登记未关联的线索" });
  const freshId = fresh.id;

  app.reject(
    "associate",
    { actor: "ranger", id: freshId, linkTo: freshId, minute: 611 },
    "relation",
  );
  app.reject(
    "associate",
    { actor: "ranger", id: freshId, linkTo: other.id, minute: 612 },
    "relation",
  );
  app.reject(
    "associate",
    { actor: "rescue", id: freshId, linkTo: old.id, minute: 613 },
    "role",
  );
  app.reject(
    "associate",
    { actor: "ranger", id: freshId, linkTo: "C9999", minute: 614 },
    "relation",
  );
  app.step("associate", { actor: "ranger", id: freshId, linkTo: old.id, minute: 615 });
  assert.equal(app.state().cases[freshId].recurrence.kind, "cycle-late");
  app.reject(
    "associate",
    { actor: "ranger", id: freshId, linkTo: old.id, minute: 616 },
    "relation",
  );
  // 随访必须指向属于该原周期的关联。
  app.reject(
    "followUp",
    { actor: "oversight", id: old.id, linkId: "R9999", needed: false, note: "x", minute: 620 },
    "relation",
  );
  app.reject(
    "followUp",
    { actor: "county", id: old.id, needed: false, note: "x", minute: 621 },
    "role",
  );
});

test("验收后复发的新案卷保留自己的证据与完整责任办理，原周期金额结论不变", () => {
  const app = harness();
  const old = seedOldCycle(app);
  const recur = observeLinked(app, {
    minute: 660,
    observed: 650,
    summary: "验收后复发，需要独立立案办理",
    evidence: { name: "复发现场照片说明", kind: "photo-note", body: "新证据摘要 E-NEW" },
    linkTo: old.id,
  });
  const newId = recur.id;
  app.step("reviewLink", {
    actor: "county",
    id: newId,
    minute: 665,
    verdict: "recurrence",
    summary: "确认验收后复发",
  });
  app.step("investigate", { actor: "county", id: newId, minute: 670, summary: "对复发线索独立调查" });
  app.step("assess", {
    actor: "county",
    id: newId,
    minute: 675,
    outcome: "substantiated",
    summary: "复发属实，引用本案自己的证据",
    evidenceIds: [app.state().cases[newId].evidence[0].id],
  });
  app.step("fine", { actor: "county", id: newId, minute: 700, amount: 1200, reference: "SYN-RULE-2" });
  app.step("cost", {
    actor: "rescue",
    id: newId,
    minute: 710,
    amount: 5000,
    operationId: "RES-NEW-" + newId,
    minutes: 60,
  });
  app.step("recommend", {
    actor: "oversight",
    id: newId,
    minute: 720,
    deadline: 760,
    requirements: "针对复发点位重新警示与整改",
  });
  app.step("remedy", { actor: "county", id: newId, minute: 740, percent: 100, note: "复发整改完成" });
  app.step("verify", { actor: "oversight", id: newId, minute: 750, passed: true, summary: "复发整改复查通过" });
  app.step("close", { actor: "oversight", id: newId, minute: 755, summary: "复发案卷独立闭环" });

  const state = app.state();
  assert.equal(state.cases[newId].stage, "closed");
  assert.equal(state.cases[newId].fine.amount, 1200);
  assert.equal(state.cases[newId].rescue.amount, 5000);
  assert.equal(state.cases[newId].recurrence.verdict, "recurrence");
  // 原周期结论与金额不被新记录覆盖。
  assert.equal(state.cases[old.id].stage, "closed");
  assert.equal(state.cases[old.id].fine.amount, 800);
  assert.equal(state.cases[old.id].rescue.amount, 9200);
  assert.equal(state.cases[old.id].remedy.verified.minute, 545);

  const report = dashboard(state);
  assert.equal(report.total, 2);
  assert.equal(report.recurrence.verifiedRecurrence, 1);
  assert.equal(report.dual.administrative, 2000);
  assert.equal(report.dual.rescue, 14200);
  assert.equal(report.byStage.find((row) => row.id === "closed").count, 2);
  assert.equal(integrity(state).failed, 0);

  const view = pointView(state, "M-A");
  const observeEvent = view.events.find((event) => event.action === "observe" && event.id === newId);
  assert.equal(observeEvent.linkId, "R0001");
  assert.equal(observeEvent.relation, "post-verify");
  // 其它点位的事件不进入本点位投影。
  assert.equal(view.events.every((event) => event.id === old.id || event.id === newId), true);
});

test("旧整改尚未通过验收时关联为在办周期，不冒充已核实复发", () => {
  const app = harness();
  const first = app.observe({ minute: 480, observed: 470 });
  const oldId = first.id;
  app.assess(oldId);
  app.fine(oldId);
  app.cost(oldId);
  app.recommend(oldId, { deadline: 620 });
  // 仅登记部分进度，尚未复查通过。
  app.remedy(oldId, 40);
  const late = observeLinked(app, { minute: 560, observed: 500, linkTo: oldId });
  const link = app.state().cases[late.id].recurrence;
  assert.equal(link.kind, "open-cycle");
  assert.equal(link.verifiedMinute, null);
  app.step("reviewLink", {
    actor: "county",
    id: late.id,
    minute: 565,
    verdict: "same-cycle",
    summary: "并入在办整改周期",
  });
  const report = dashboard(app.state());
  assert.equal(report.recurrence.verifiedRecurrence, 0);
  assert.equal(report.recurrence.cycleContinuation, 0);
  assert.equal(report.recurrence.pending, 0);
  const view = pointView(app.state(), "M-A");
  assert.ok(view.todos.some((todo) => todo.caseId === oldId && todo.kind === "remedy"));
});

test("HTTP 点位投影只返回所选点位，缺少点位参数被拒绝", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "mountain-point-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = createApp(root);
  await new Promise((resolve, reject) => {
    app.once("error", reject);
    app.listen(0, "127.0.0.1", resolve);
  });
  t.after(async () => {
    await new Promise((resolve) => app.close(resolve));
  });
  const base = "http://127.0.0.1:" + app.address().port;
  const post = async (payload, key) => {
    const response = await fetch(base + "/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Operation-Id": key },
      body: JSON.stringify(payload),
    });
    assert.equal(response.status, 201);
    return response.json();
  };
  const seed = {
    action: "observe",
    actor: "ranger",
    revision: 0,
    minute: 480,
    source: "合成巡护",
    point: "M-A",
    observed: 470,
    summary: "点位 A 旧周期",
    evidence: { name: "记录", kind: "field-note", body: "正文" },
  };
  const oldReceipt = await post(seed, "point-seed-operation-0001");
  await post(
    { ...seed, action: "assess", actor: "county", id: oldReceipt.id, revision: 1, minute: 490, outcome: "substantiated", summary: "属实", evidenceIds: ["E0001"] },
    "point-seed-operation-0002",
  );
  await post(
    {
      action: "observe",
      actor: "ranger",
      revision: 2,
      minute: 600,
      source: "合成巡护",
      point: "M-A",
      observed: 520,
      summary: "A 点延迟线索",
      evidence: { name: "记录2", kind: "field-note", body: "正文2" },
      linkTo: oldReceipt.id,
    },
    "point-seed-operation-0003",
  );
  const a = await (await fetch(base + "/api/point?point=M-A")).json();
  assert.equal(a.point, "M-A");
  assert.equal(a.total, 2);
  assert.equal(a.cycles.length, 1);
  assert.equal(a.cycles[0].id, "C0001");
  assert.equal(a.cycles[0].links[0].caseId, "C0002");
  // HTTP 种子里 C0001 只走到调查属实、尚未整改验收，因此形态为在办周期。
  assert.equal(a.cycles[0].links[0].kind, "open-cycle");
  assert.ok(a.todos.some((todo) => todo.caseId === "C0002" && todo.kind === "relation"));
  const b = await (await fetch(base + "/api/point?point=M-B")).json();
  assert.equal(b.total, 0);
  assert.equal(b.cycles.length, 0);
  const missing = await fetch(base + "/api/point");
  assert.equal(missing.status, 422);
  assert.equal((await missing.json()).code, "text");
});
