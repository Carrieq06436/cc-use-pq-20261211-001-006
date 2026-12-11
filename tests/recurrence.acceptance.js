import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { createApp } from "../casework/server.js";
import { session } from "./browser-profile.js";

const KIB = 1024;
const FIRST_SCREEN_LIMIT = 15 * KIB;
const POINT_A = "M-A";
const POINT_B = "M-B";
const CONFIRMED = /已确认 · 第 \d+ 版/;

async function startServer() {
  const server = createApp(resolve("dist", "split"));
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { server, url: "http://127.0.0.1:" + server.address().port };
}

// 播种：M-A 旧周期在 545 复查通过、550 闭环；M-B 另有一个完整旧周期，
// 用于验证“其他点位巡护历史按需读取”。所有动作时点单调递增。
async function seed(url) {
  let revision = 0;
  let seq = 0;
  async function act(payload, key) {
    const response = await fetch(url + "/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Operation-Id": key },
      body: JSON.stringify({ revision, ...payload }),
    });
    const data = await response.json();
    assert.equal(response.status, 201, key + " " + JSON.stringify(data));
    revision = data.revision;
    return data;
  }
  const k = (name) => "rec-acc-" + name + "-" + String(++seq).padStart(3, "0");
  await act(
    {
      action: "observe", actor: "ranger", minute: 480, source: "合成巡护", point: POINT_A,
      observed: 470, summary: "雾松岭旧周期：步道边界踩踏痕迹与警示问题",
      evidence: { name: "旧周期巡护记录", kind: "field-note", body: "旧周期合成证据正文：边界踩踏与警示标志" },
    },
    k("seedA-observe"),
  );
  await act({ action: "investigate", actor: "county", id: "C0001", minute: 485, summary: "旧周期启动调查" }, k("seedA-investigate"));
  await act(
    { action: "assess", actor: "county", id: "C0001", minute: 490, outcome: "substantiated", summary: "旧周期核对属实", evidenceIds: ["E0001"] },
    k("seedA-assess"),
  );
  await act({ action: "fine", actor: "county", id: "C0001", minute: 495, amount: 800, reference: "SYN-RULE-1" }, k("seedA-fine"));
  await act(
    { action: "cost", actor: "rescue", id: "C0001", minute: 500, amount: 9200, operationId: "RES-REC-OLD-A", minutes: 90 },
    k("seedA-cost"),
  );
  await act(
    { action: "recommend", actor: "oversight", id: "C0001", minute: 505, deadline: 560, requirements: "设置虚构风险标记并完成巡查整改" },
    k("seedA-recommend"),
  );
  await act({ action: "remedy", actor: "county", id: "C0001", minute: 540, percent: 100, note: "旧整改完成" }, k("seedA-remedy"));
  await act(
    { action: "verify", actor: "oversight", id: "C0001", minute: 545, passed: true, summary: "旧整改复查通过" },
    k("seedA-verify"),
  );
  await act({ action: "close", actor: "oversight", id: "C0001", minute: 550, summary: "旧周期监督闭环" }, k("seedA-close"));
  await act(
    {
      action: "observe", actor: "ranger", minute: 560, source: "合成巡护", point: POINT_B,
      observed: 550, summary: "石门坳旧周期线索",
      evidence: { name: "石门坳记录", kind: "field-note", body: "M-B 旧周期合成证据" },
    },
    k("seedB-observe"),
  );
  await act(
    { action: "assess", actor: "county", id: "C0002", minute: 565, outcome: "substantiated", summary: "M-B 核对属实", evidenceIds: ["E0002"] },
    k("seedB-assess"),
  );
  await act({ action: "fine", actor: "county", id: "C0002", minute: 570, amount: 300, reference: "SYN-RULE-B" }, k("seedB-fine"));
  await act(
    { action: "cost", actor: "rescue", id: "C0002", minute: 575, amount: 1200, operationId: "RES-REC-OLD-B", minutes: 40 },
    k("seedB-cost"),
  );
  await act(
    { action: "recommend", actor: "oversight", id: "C0002", minute: 580, deadline: 640, requirements: "M-B 整改要求" },
    k("seedB-recommend"),
  );
  await act({ action: "remedy", actor: "county", id: "C0002", minute: 590, percent: 100, note: "M-B 整改完成" }, k("seedB-remedy"));
  await act(
    { action: "verify", actor: "oversight", id: "C0002", minute: 595, passed: true, summary: "M-B 复查通过" },
    k("seedB-verify"),
  );
  await act({ action: "close", actor: "oversight", id: "C0002", minute: 600, summary: "M-B 闭环" }, k("seedB-close"));
  return { revision };
}

async function json(url, path) {
  const response = await fetch(url + "/api/" + path);
  assert.equal(response.ok, true, path + " " + response.status);
  return response.json();
}

function scriptRows(step) {
  return step.scripts.rows.map((row) => ({ path: row.path, bytes: row.bytes, wire: row.wire }));
}

// 每组：同一地点 M-A，仅改变新线索的“发现/登记”顺序与核查办理路径。
async function runGroup(browser, group) {
  const isLate = group === "cycle-late";
  const scenario = isLate
    ? { observed: "520", registered: "610", kindShort: "周期遗留", verdict: "same-cycle", followNote: "随访判定-A：发现早于验收，确认旧整改需回访" }
    : { observed: "650", registered: "660", kindShort: "验收后复发", verdict: "recurrence", followNote: "随访判定-B：验收后复发已另案独立办理，原点位维持结论并加密随访" };
  const { server, url } = await startServer();
  const pointCalls = [];
  const actionCalls = [];
  try {
    await seed(url);

    // —— 办理会话：真实 Chromium 在登记页选择关联，再在调查页完成核查/独立办理 ——
    const desk = await session(browser, false);
    desk.page.on("request", (req) => {
      const u = req.url();
      if (u.includes("/api/point")) pointCalls.push(u.split("/api/")[1]);
      if (u.endsWith("/api/action")) actionCalls.push(req.method());
    });
    const wSteps = [];
    wSteps.push(
      await desk.step("登记页冷开（含分离的发现/登记时点与关联选择）", async (page) => {
        await page.goto(url + "/field");
        await page.getByRole("heading", { name: "巡护线索", exact: true }).waitFor();
        await page.getByRole("button", { name: "登记线索", exact: true }).waitFor();
      }, true),
    );
    wSteps.push(
      await desk.step("登记两组顺序之一并选择 C0001 原周期关联", async (page) => {
        await page.getByLabel("线索来源").fill("合成巡护");
        await page.getByLabel("虚构风险点").fill(POINT_A);
        await page.getByLabel("发现时点").fill(scenario.observed);
        await page.getByLabel("登记时点").fill(scenario.registered);
        await page.locator('select[name="linkTo"]').selectOption("C0001");
        await page.getByLabel("线索说明").fill(
          isLate ? "验收前已可见的同类踩踏，登记较晚，请求辨别是否属原周期" : "旧整改验收之后再次出现同类踩踏，疑似新复发",
        );
        await page.getByRole("button", { name: "登记线索", exact: true }).click();
        await page.getByText(CONFIRMED).waitFor();
        const table = page.getByRole("table", { name: "待处理治理线索" });
        await table.getByText(scenario.kindShort, { exact: true }).first().waitFor();
        await table.getByText("待核查", { exact: true }).first().waitFor();
      }),
    );

    // 调查页：打开 C0003 的办理面板，完成关联核查结论。
    wSteps.push(
      await desk.step("调查页核查复发关联并记录结论", async (page) => {
        await page.goto(url + "/county");
        await page.getByRole("button", { name: "办理 C0003", exact: true }).click();
        await page.getByRole("heading", { name: /复发关联 · R0001/ }).waitFor();
        await page.locator('select[name="verdict"]').selectOption(scenario.verdict);
        await page.locator('textarea[name="summary"]').first().fill(
          isLate ? "时点事实与旧周期材料一致，确认属原周期同一问题" : "证据与验收时点核对一致，确认验收后复发",
        );
        await page.getByRole("button", { name: "核查关联并记录结论", exact: true }).click();
        await page.getByText(CONFIRMED).waitFor();
      }, true),
    );

    if (isLate) {
      // 周期遗留组：再启动一次正常调查，案卷仍作为独立线索在办，关联结论指向原周期随访。
      wSteps.push(
        await desk.step("周期遗留线索启动调查（符合原周期事实的核查）", async (page) => {
          await page.getByRole("button", { name: "办理 C0003", exact: true }).click();
          await page.getByRole("heading", { name: "关联核查结论 · R0001" }).waitFor();
          await page.getByRole("button", { name: "启动调查", exact: true }).click();
          await page.getByText(CONFIRMED).waitFor();
        }),
      );
    } else {
      // 复发组：C0003 保留自己的证据，走完独立的双责任、整改、复查、闭环。
      wSteps.push(
        await desk.step("复发案卷独立调查属实并引用本案证据", async (page) => {
          await page.getByRole("button", { name: "办理 C0003", exact: true }).click();
          await page.locator('input[name="evidenceIds"]').first().check();
          await page.getByLabel("结论说明").fill("复发线索自身证据核对属实");
          await page.getByRole("button", { name: "确认调查", exact: true }).click();
          await page.getByText(CONFIRMED).waitFor();
        }),
      );
      wSteps.push(
        await desk.step("复发案卷核定行政处理 800", async (page) => {
          await page.getByRole("button", { name: "办理 C0003", exact: true }).click();
          await page.getByLabel("行政处理金额").fill("800");
          await page.getByRole("button", { name: "核定行政处理", exact: true }).click();
          await page.getByText(CONFIRMED).waitFor();
        }),
      );
      wSteps.push(
        await desk.step("复发案卷在救援岗位独立核定费用 5000", async (page) => {
          await page.goto(url + "/rescue");
          await page.getByRole("button", { name: "核算 C0003", exact: true }).click();
          await page.getByLabel("合成救援行动编号").fill("RES-REC-NEW-C0003");
          await page.getByLabel("核定费用").fill("5000");
          await page.getByRole("button", { name: "确认救援核算", exact: true }).click();
          await page.getByText(CONFIRMED).waitFor();
        }, true),
      );
      wSteps.push(
        await desk.step("复发案卷发出整改要求", async (page) => {
          await page.goto(url + "/oversight");
          await page.getByRole("button", { name: "发出整改要求", exact: true }).click();
          await page.getByText(CONFIRMED).waitFor();
        }, true),
      );
      wSteps.push(
        await desk.step("复发案卷登记 100% 整改进度", async (page) => {
          await page.goto(url + "/county");
          await page.getByRole("button", { name: "办理 C0003", exact: true }).click();
          await page.getByLabel("完成比例").fill("100");
          await page.getByLabel("进度说明").fill("复发点位警示与巡查已重新完成");
          await page.getByRole("button", { name: "登记整改进度", exact: true }).click();
          await page.getByText(CONFIRMED).waitFor();
        }, true),
      );
      wSteps.push(
        await desk.step("复发案卷复查通过并闭环", async (page) => {
          await page.goto(url + "/oversight");
          await page.getByLabel("复查结论").fill("复发整改现场复核通过");
          await page.getByLabel("确认整改通过").check();
          await page.getByRole("button", { name: "复查整改", exact: true }).click();
          await page.getByText(CONFIRMED).waitFor();
          await page.getByRole("button", { name: "确认闭环", exact: true }).click();
          await page.getByText(CONFIRMED).waitFor();
        }, true),
      );
    }
    const deskProfile = await desk.finish();
    await desk.close();

    // —— 计量会话：全新浏览器上下文真实冷开总览，展开同一点位时间线 ——
    const view = await session(browser, false);
    view.page.on("request", (req) => {
      const u = req.url();
      if (u.includes("/api/point")) pointCalls.push(u.split("/api/")[1]);
    });
    const vSteps = [];
    vSteps.push(
      await view.step("真实 Chromium 冷开运营总览（首屏脚本计量）", async (page) => {
        await page.goto(url + "/");
        await page.getByRole("heading", { name: "运营总览", exact: true }).waitFor();
        await page.getByRole("button", { name: "展开同一点位处置时间线", exact: true }).waitFor();
        await page.getByRole("table", { name: "合成风险点 · 先读当前待办" }).waitFor();
        const row = page.locator("tr").filter({ hasText: POINT_A }).first();
        if (isLate) {
          await row.getByText("原整改可能需要随访").waitFor();
        } else {
          await row.getByText("1 / 0 / 0").waitFor();
        }
      }, true),
    );
    vSteps.push(
      await view.step("展开 M-A 处置时间线（懒加载模块 + 单点数据）", async (page) => {
        const responsePromise = page.waitForResponse((r) => r.url().includes("/api/point?point=M-A"));
        await page.getByRole("button", { name: "展开同一点位处置时间线", exact: true }).click();
        const response = await responsePromise;
        assert.equal(response.ok(), true);
        await page.getByRole("heading", { name: /点位处置时间线/ }).waitFor();
        await page.getByRole("heading", { name: /原处置周期 · C0001/ }).waitFor();
        await page.getByText(scenario.kindShort, { exact: true }).first().waitFor();
      }),
    );
    vSteps.push(
      await view.step("切换读取 M-B 巡护历史（其它点位按需）", async (page) => {
        const responsePromise = page.waitForResponse((r) => r.url().includes("/api/point?point=M-B"));
        await page.locator('select[name="timelinePoint"]').selectOption(POINT_B);
        await responsePromise;
        await page.getByRole("heading", { name: "未关联案卷 · C0002 · 已闭环" }).waitFor();
      }),
    );
    vSteps.push(
      await view.step("回到 M-A 并记录原点位随访判定", async (page) => {
        const responsePromise = page.waitForResponse((r) => r.url().includes("/api/point?point=M-A"));
        await page.locator('select[name="timelinePoint"]').selectOption(POINT_A);
        await responsePromise;
        await page.getByRole("heading", { name: /原处置周期 · C0001/ }).waitFor();
        await page.locator('input[name="needed"]').check();
        await page.locator('textarea[name="note"]').fill(scenario.followNote);
        await page.getByRole("button", { name: "记录随访判定", exact: true }).click();
        await page.getByText(CONFIRMED).waitFor();
        await page.getByText(scenario.followNote).waitFor();
      }),
    );
    const viewProfile = await view.finish();
    await view.close();
    const [cold, expand] = viewProfile.steps;

    // 移动端冷开 + 展开，检查窄屏不横向溢出且首屏预算同样达标（仅 A 组做一次）。
    let mobile = null;
    if (isLate) {
      mobile = await session(browser, true);
      await mobile.step("移动慢网冷开运营总览（首屏计量）", async (page) => {
        await page.goto(url + "/");
        await page.getByRole("heading", { name: "运营总览", exact: true }).waitFor();
        await page.getByRole("button", { name: "展开同一点位处置时间线", exact: true }).waitFor();
      }, true);
      await mobile.step("移动展开 M-A 时间线", async (page) => {
        await page.getByRole("button", { name: "展开同一点位处置时间线", exact: true }).click();
        await page.getByRole("heading", { name: /原处置周期 · C0001/ }).waitFor();
      });
      mobile.profile = await mobile.finish();
      await mobile.close();
    }

    const dashboardData = await json(url, "dashboard");
    const pointA = await json(url, "point?point=M-A");
    const events = await json(url, "events");
    const c0001 = await json(url, "case?id=C0001");
    const c0003 = await json(url, "case?id=C0003");

    // —— 硬性业务断言：两种顺序的办理状态 ——
    const expectedKind = isLate ? "cycle-late" : "post-verify";
    assert.equal(
      c0003.recurrence.kind,
      expectedKind,
      "kind mismatch " + JSON.stringify({
        link: c0003.recurrence,
        c0003Stage: c0003.stage,
        c0003Events: events.events.filter((e) => e.id === "C0003").map((e) => ({ action: e.action, minute: e.minute, relation: e.relation, linkId: e.linkId })),
        pointCalls,
      }),
    );
    assert.equal(c0003.recurrence.status, "confirmed");
    assert.equal(c0003.recurrence.verdict, scenario.verdict);
    assert.equal(c0001.remedy.verified.passed, true);
    assert.equal(c0001.remedy.verified.minute, 545, "原验收结论时点不得被新记录改写");
    assert.equal(c0001.review.summary, "旧周期监督闭环");
    assert.equal(c0001.followUps.length, 1);
    assert.equal(c0001.followUps[0].needed, true);
    assert.equal(dashboardData.recurrence.verifiedRecurrence, isLate ? 0 : 1);
    assert.equal(dashboardData.recurrence.cycleContinuation, isLate ? 1 : 0);
    assert.equal(dashboardData.recurrence.pending, 0);
    if (isLate) {
      assert.equal(c0003.stage, "investigating");
      assert.equal(c0003.fine, null, "周期遗留线索不另起处罚责任");
    } else {
      assert.equal(c0003.stage, "closed");
      assert.equal(c0003.fine.amount, 800);
      assert.equal(c0003.rescue.amount, 5000);
      assert.equal(c0003.remedy.verified.passed, true);
      assert.equal(c0001.fine.amount, 800, "原案行政金额保持不变");
      assert.equal(c0001.rescue.amount, 9200, "原案救援金额保持不变");
    }
    assert.deepEqual(deskProfile.errors, []);
    assert.deepEqual(viewProfile.errors, []);
    for (const step of [...deskProfile.steps, ...viewProfile.steps])
      assert.equal(step.overflow, false, step.title + " 横向溢出");
    assert.ok(cold.scripts.bytes <= FIRST_SCREEN_LIMIT, "首屏脚本 " + cold.scripts.bytes + " 超过 15 KiB");
    assert.ok(!cold.scripts.rows.some((row) => row.path.includes("point-timeline") || row.path.includes("relation-")), "首屏不得加载时间线/关联模块");
    assert.ok(expand.scripts.rows.some((row) => row.path.includes("point-timeline")), "展开时应按需加载时间线模块");
    assert.ok(pointCalls.some((call) => call.startsWith("point?point=M-A")), "应读取 M-A 点位数据");
    const mBCalls = pointCalls.filter((call) => call.includes("point=M-B")).length;
    assert.ok(mBCalls >= 1, "切换后才读取 M-B");
    // 第一次展开 M-A 时不得顺带读取 M-B。
    const firstMB = pointCalls.findIndex((call) => call.includes("point=M-B"));
    const firstMAExpand = pointCalls.findIndex((call) => call.startsWith("point?point=M-A"));
    assert.ok(firstMAExpand >= 0 && (firstMB === -1 || firstMAExpand < firstMB));
    const mobileCold = mobile ? mobile.profile.steps[0] : null;
    const mobileExpand = mobile ? mobile.profile.steps[1] : null;
    if (mobile) {
      assert.equal(mobileCold.overflow, false);
      assert.equal(mobileExpand.overflow, false);
      assert.ok(mobileCold.scripts.bytes <= FIRST_SCREEN_LIMIT, "移动首屏脚本超 15 KiB: " + mobileCold.scripts.bytes);
      assert.ok(!mobileCold.scripts.rows.some((row) => row.path.includes("point-timeline") || row.path.includes("relation-")));
      assert.deepEqual(mobile.profile.errors, []);
    }

    const sumBytes = (steps, groupName) =>
      steps.reduce(
        (acc, step) => {
          acc.scripts += step.scripts.bytes;
          acc.api += step.api.bytes;
          acc.apiRequests += step.api.count;
          acc.ms += step.ms;
          acc.longTasks += step.long.length;
          acc.cls = Math.max(acc.cls, step.cls);
          return acc;
        },
        { scripts: 0, api: 0, apiRequests: 0, ms: 0, longTasks: 0, cls: 0 },
      );

    const measurement = {
      group,
      order: isLate ? "发现 08:40(520) 早于验收 09:05(545)；登记 10:10(610) 晚于验收" : "发现 10:50(650) 晚于验收 09:05(545)；登记 11:00(660)",
      finalState: {
        c0003Stage: c0003.stage,
        linkKind: c0003.recurrence.kind,
        linkStatus: c0003.recurrence.status,
        verdict: c0003.recurrence.verdict,
        dashboardRecurrence: dashboardData.recurrence,
        pointATodos: pointA.todos.map((todo) => todo.text),
        c0001FollowUps: c0001.followUps.length,
        actionEvents: events.events.filter((e) => e.id === "C0003").map((e) => e.action),
      },
      budget: {
        limitBytes: FIRST_SCREEN_LIMIT,
        coldFirstScreenScriptBytes: cold.scripts.bytes,
        coldFirstScreenKiB: Number((cold.scripts.bytes / KIB).toFixed(2)),
        coldScriptRows: scriptRows(cold),
        coldApiBytes: cold.api.bytes,
        coldApiRows: cold.api.rows.map((r) => ({ path: r.path, bytes: r.bytes })),
      },
      timelineExpand: {
        scriptBytes: expand.scripts.bytes,
        scriptRows: scriptRows(expand),
        apiBytes: expand.api.bytes,
        apiRows: expand.api.rows.map((r) => ({ path: r.path, bytes: r.bytes })),
      },
      pointRequests: pointCalls,
      actionPostCount: actionCalls.length,
      handlingSession: sumBytes(deskProfile.steps, "desk"),
      overviewSession: sumBytes(viewProfile.steps, "view"),
      mobile: mobileCold
        ? {
            firstScreenScriptBytes: mobileCold.scripts.bytes,
            kiB: Number((mobileCold.scripts.bytes / KIB).toFixed(2)),
            coldOverflow: mobileCold.overflow,
            expandOverflow: mobileExpand.overflow,
            expandScriptBytes: mobileExpand.scripts.bytes,
            ms: mobileCold.ms,
          }
        : null,
      pageErrors: [...deskProfile.errors, ...viewProfile.errors, ...(mobile ? mobile.profile.errors : [])],
    };
    await mkdir("var", { recursive: true });
    await writeFile("var/recurrence-group-" + group + ".json", JSON.stringify(measurement, null, 2) + "\n");
    return measurement;
  } finally {
    await new Promise((done) => server.close(done));
  }
}

// 第三组：线索先以独立案卷登记（无关联），随后完全在“点位运营页”时间线里
// 补建关联并完成核查，验证点位页本身就是可办理入口。
async function runTimelineAssociation(browser) {
  const { server, url } = await startServer();
  try {
    const seeded = await seed(url); // C0001=M-A 旧闭环，C0002=M-B 旧闭环
    // 经 API 补登一件未关联的 M-A 延迟线索 C0003（发现 520 < 验收 545）。
    const response = await fetch(url + "/api/action", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Operation-Id": "rec-acc-timeline-unlinked-001" },
      body: JSON.stringify({
        revision: seeded.revision,
        action: "observe",
        actor: "ranger",
        minute: 610,
        source: "合成巡护",
        point: POINT_A,
        observed: 520,
        summary: "先按独立线索登记、随后在点位时间线补关联的延迟线索",
        evidence: { name: "补关联线索记录", kind: "field-note", body: "点位页关联演练证据" },
      }),
    });
    assert.equal(response.status, 201);
    const session1 = await session(browser, false);
    const steps = [];
    steps.push(
      await session1.step("点位页冷开并展开 M-A 时间线", async (page) => {
        await page.goto(url + "/");
        await page.getByRole("heading", { name: "运营总览", exact: true }).waitFor();
        await page.getByRole("button", { name: "展开同一点位处置时间线", exact: true }).click();
        await page.getByRole("heading", { name: /点位处置时间线/ }).waitFor();
        // 尚未补关联时，C0001 与 C0003 都以未关联案卷卡片呈现。
        await page.getByRole("heading", { name: "未关联案卷 · C0003 · 待核线索" }).waitFor();
        await page.getByRole("heading", { name: "未关联案卷 · C0001 · 已闭环" }).waitFor();
      }, true),
    );
    steps.push(
      await session1.step("在点位时间线为 C0003 补建到 C0001 的关联", async (page) => {
        const card = page.locator('section[data-case-id="C0003"]');
        await card.locator('select[name="linkTo"]').selectOption("C0001");
        await card.getByRole("button", { name: "建立复发关联", exact: true }).click();
        await page.getByText(CONFIRMED).waitFor();
        await page.getByRole("heading", { name: /复发关联核查 · R0001/ }).waitFor();
      }),
    );
    steps.push(
      await session1.step("在点位时间线直接核查关联为原周期同一问题", async (page) => {
        await page.locator('select[name="verdict"]').selectOption("same-cycle");
        await page.locator('textarea[name="summary"]').first().fill("点位页核查：时点符合原周期遗留，转随访");
        await page.getByRole("button", { name: "核查关联并记录结论", exact: true }).click();
        await page.getByText(CONFIRMED).waitFor();
        await page.getByRole("heading", { name: "关联核查结论 · R0001" }).waitFor();
        await page.getByText("确认属原周期同一问题").waitFor();
      }),
    );
    const profile = await session1.finish();
    await session1.close();
    assert.deepEqual(profile.errors, []);
    for (const step of profile.steps) assert.equal(step.overflow, false, step.title + " 横向溢出");
    const c0003 = await json(url, "case?id=C0003");
    const dashboardData = await json(url, "dashboard");
    assert.equal(c0003.recurrence.kind, "cycle-late");
    assert.equal(c0003.recurrence.status, "confirmed");
    assert.equal(c0003.recurrence.verdict, "same-cycle");
    assert.equal(dashboardData.recurrence.cycleContinuation, 1);
    assert.equal(dashboardData.recurrence.verifiedRecurrence, 0);
    return {
      result: "timeline-association-ok",
      navAndExpandScriptsBytes: profile.steps[0].scripts.bytes,
      steps: profile.steps.map((step) => ({ title: step.title, scriptsBytes: step.scripts.bytes, apiBytes: step.api.bytes, overflow: step.overflow })),
      errors: profile.errors,
    };
  } finally {
    await new Promise((done) => server.close(done));
  }
}

const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
try {
  const report = {
    generatedAt: new Date().toISOString(),
    chromium: browser.version(),
    requirement: "冷开总览首屏脚本正文 ≤ 15 KiB；同点位时间线按需展开；其它点位历史按需读取；两组顺序实测办理状态与资源开销",
    groups: {},
  };
  report.groups["cycle-late"] = await runGroup(browser, "cycle-late");
  report.groups["post-verify"] = await runGroup(browser, "post-verify");
  report.timelineAssociation = await runTimelineAssociation(browser);
  report.comparison = {
    cycleLateFirstScreenKiB: report.groups["cycle-late"].budget.coldFirstScreenKiB,
    postVerifyFirstScreenKiB: report.groups["post-verify"].budget.coldFirstScreenKiB,
    cycleLateExpandScriptBytes: report.groups["cycle-late"].timelineExpand.scriptBytes,
    postVerifyExpandScriptBytes: report.groups["post-verify"].timelineExpand.scriptBytes,
    cycleLateHandlingApiBytes: report.groups["cycle-late"].handlingSession.api,
    postVerifyHandlingApiBytes: report.groups["post-verify"].handlingSession.api,
    cycleLateActionPosts: report.groups["cycle-late"].actionPostCount,
    postVerifyActionPosts: report.groups["post-verify"].actionPostCount,
  };
  await mkdir("var", { recursive: true });
  await writeFile("var/recurrence-measure.json", JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
  console.log("\n=== 复发关联两组实测对照 ===");
  for (const key of ["cycle-late", "post-verify"]) {
    const g = report.groups[key];
    console.log(
      `[${key}] 首屏脚本 ${g.budget.coldFirstScreenKiB} KiB（上限 15）｜展开时间线新增脚本 ${g.timelineExpand.scriptBytes} B / API ${g.timelineExpand.apiBytes} B｜办理 POST ${g.actionPostCount} 次、办理会话 API 正文 ${g.handlingSession.api} B｜C0003 终态 ${g.finalState.c0003Stage} / ${g.finalState.verdict}`,
    );
  }
  console.log(
    `[timeline-page] 点位时间线内补建关联并核查：${report.timelineAssociation.result}（导航+展开脚本 ${report.timelineAssociation.navAndExpandScriptsBytes} B，页面错误 ${report.timelineAssociation.errors.length}）`,
  );
  console.log("测量明细已写入 var/recurrence-measure.json");
} finally {
  await browser.close();
}
