import { stages, samplePoints } from "../intake/catalog.js";
import { text } from "../intake/guards.js";
import { RELATION_KINDS, pointTodoItems } from "./recurrence.js";

export function pointName(point) {
  return samplePoints.find((row) => row.id === point)?.name ?? point;
}

function linkView(link, record) {
  return {
    ...link,
    caseId: record.id,
    kindLabel: RELATION_KINDS[link.kind]?.label ?? link.kind,
    kindShort: RELATION_KINDS[link.kind]?.short ?? link.kind,
    caseStage: record.stage,
    caseStatus: stages[record.stage],
    caseSummary: record.summary,
    evidenceCount: record.evidence.length,
  };
}

// 单个点位的处置时间线投影：只读取被请求点位的案卷与事件，
// 其它点位的历史不进入响应，供总览按需展开。
export function pointView(state, rawPoint) {
  const point = text(rawPoint ?? "", "风险点", 30);
  const records = Object.values(state.cases)
    .filter((record) => record.point === point)
    .sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
  const byId = new Map(records.map((record) => [record.id, record]));
  const linkRows = records
    .filter((record) => record.recurrence)
    .map((record) => linkView(record.recurrence, record));
  const predecessorIds = new Set(linkRows.map((link) => link.predecessorId));

  const cycles = records
    .filter((record) => predecessorIds.has(record.id))
    .map((record) => ({
      id: record.id,
      point: record.point,
      name: pointName(record.point),
      source: record.source,
      reporter: record.reporter,
      summary: record.summary,
      stage: record.stage,
      status: stages[record.stage],
      observed: record.observed,
      created: record.created,
      assessment: record.assessment
        ? {
            outcome: record.assessment.outcome,
            summary: record.assessment.summary,
            minute: record.assessment.minute,
            department: record.assessment.department,
          }
        : null,
      remedy: record.remedy
        ? {
            department: record.remedy.department,
            requirements: record.remedy.requirements,
            deadline: record.remedy.deadline,
            progress: record.remedy.progress,
            verified: record.remedy.verified
              ? {
                  department: record.remedy.verified.department,
                  minute: record.remedy.verified.minute,
                  passed: record.remedy.verified.passed,
                  summary: record.remedy.verified.summary,
                }
              : null,
          }
        : null,
      review: record.review
        ? { department: record.review.department, minute: record.review.minute, summary: record.review.summary }
        : null,
      followUps: record.followUps ?? [],
      links: linkRows.filter((link) => link.predecessorId === record.id),
    }));

  const nodes = records.map((record) => ({
    id: record.id,
    point: record.point,
    stage: record.stage,
    status: stages[record.stage],
    observed: record.observed,
    created: record.created,
    summary: record.summary,
    reporter: record.reporter,
    recurrence: record.recurrence ? linkView(record.recurrence, record) : null,
    followUpCount: (record.followUps ?? []).length,
  }));

  const events = state.events
    .filter((event) => byId.has(event.id))
    .map((event) => ({
      sequence: event.sequence,
      id: event.id,
      action: event.action,
      stage: event.stage,
      minute: event.minute,
      actor: event.actor,
      linkId: event.linkId ?? null,
      relation: event.relation ?? null,
    }));

  return {
    revision: state.revision,
    minute: state.minute,
    point,
    name: pointName(point),
    total: records.length,
    todos: pointTodoItems(records, state.minute),
    cycles,
    nodes,
    events,
  };
}
