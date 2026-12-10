const MAX_NOTE = 500;

function ensurePlanForStudent(db, studentId) {
  let plan = db.prepare('SELECT id FROM study_plans WHERE student_id = ?').get(studentId);
  if (plan) return plan.id;
  return db
    .prepare('INSERT INTO study_plans (student_id) VALUES (?)')
    .run(studentId).lastInsertRowid;
}

function buildCompletionMaps(db, studentId, topicIds) {
  if (topicIds.length === 0) {
    return { hwCountByTopic: new Map(), allSubmittedByTopic: new Map() };
  }

  const placeholders = topicIds.map(() => '?').join(',');
  const assignedRows = db
    .prepare(
      `
    SELECT h.id AS homework_id, h.topic_id
    FROM homeworks h
    JOIN homework_assignments ha ON ha.homework_id = h.id AND ha.student_id = ?
    WHERE h.topic_id IN (${placeholders})
  `
    )
    .all(studentId, ...topicIds);

  const hwIdsByTopic = new Map();
  const allHwIds = [];
  for (const row of assignedRows) {
    if (!hwIdsByTopic.has(row.topic_id)) {
      hwIdsByTopic.set(row.topic_id, []);
    }
    hwIdsByTopic.get(row.topic_id).push(row.homework_id);
    allHwIds.push(row.homework_id);
  }

  const submittedHwIds = new Set();
  if (allHwIds.length > 0) {
    const subPlaceholders = allHwIds.map(() => '?').join(',');
    const subRows = db
      .prepare(
        `
      SELECT homework_id FROM submissions
      WHERE student_id = ? AND homework_id IN (${subPlaceholders})
    `
      )
      .all(studentId, ...allHwIds);
    for (const row of subRows) {
      submittedHwIds.add(row.homework_id);
    }
  }

  const hwCountByTopic = new Map();
  const allSubmittedByTopic = new Map();
  for (const topicId of topicIds) {
    const ids = hwIdsByTopic.get(topicId) || [];
    hwCountByTopic.set(topicId, ids.length);
    allSubmittedByTopic.set(
      topicId,
      ids.length > 0 && ids.every((id) => submittedHwIds.has(id))
    );
  }

  return { hwCountByTopic, allSubmittedByTopic };
}

function computeItemCompletionFromMaps(item, hwCountByTopic, allSubmittedByTopic) {
  const assignedCount = hwCountByTopic.get(item.topic_id) || 0;
  const hasAssignedHw = assignedCount > 0;
  const allSubmitted = allSubmittedByTopic.get(item.topic_id) || false;
  const teacherPassed = item.teacher_passed === 1;

  let completed;
  if (!hasAssignedHw) {
    completed = teacherPassed;
  } else {
    completed = teacherPassed;
  }

  const reasons = [];
  if (teacherPassed) reasons.push('отметил репетитор');
  if (hasAssignedHw && allSubmitted) reasons.push('сданы задания');

  return {
    id: item.id,
    topicId: item.topic_id,
    topicTitle: item.topic_title,
    examType: item.exam_type,
    sortOrder: item.sort_order,
    note: item.note || '',
    teacherPassed,
    homeworksComplete: hasAssignedHw && allSubmitted,
    hasAssignedHw,
    completed,
    reasons,
    teacherPassedAt: item.teacher_passed_at || null,
  };
}

function computeItemCompletion(db, studentId, item) {
  const { hwCountByTopic, allSubmittedByTopic } = buildCompletionMaps(db, studentId, [
    item.topic_id,
  ]);
  return computeItemCompletionFromMaps(item, hwCountByTopic, allSubmittedByTopic);
}

function getPlanProgress(db, studentId) {
  const plan = db.prepare('SELECT id FROM study_plans WHERE student_id = ?').get(studentId);
  if (!plan) {
    return {
      planId: null,
      percent: 0,
      completedCount: 0,
      totalCount: 0,
      items: [],
    };
  }

  const rows = db
    .prepare(
      `
    SELECT spi.id, spi.topic_id, spi.sort_order, spi.note, spi.teacher_passed, spi.teacher_passed_at,
      t.title AS topic_title, t.exam_type
    FROM study_plan_items spi
    JOIN topics t ON t.id = spi.topic_id
    WHERE spi.plan_id = ?
    ORDER BY spi.sort_order, spi.id
  `
    )
    .all(plan.id);

  const topicIds = rows.map((row) => row.topic_id);
  const { hwCountByTopic, allSubmittedByTopic } = buildCompletionMaps(db, studentId, topicIds);
  const items = rows.map((row) =>
    computeItemCompletionFromMaps(row, hwCountByTopic, allSubmittedByTopic)
  );
  const totalCount = items.length;
  const completedCount = items.filter((i) => i.completed).length;
  const percent = totalCount === 0 ? 0 : Math.round((100 * completedCount) / totalCount);

  return {
    planId: plan.id,
    percent,
    completedCount,
    totalCount,
    items,
  };
}

function planProgressToJson(progress) {
  return {
    percent: progress.percent,
    completedCount: progress.completedCount,
    totalCount: progress.totalCount,
    items: progress.items.map((item) => ({
      id: item.id,
      topicTitle: item.topicTitle,
      completed: item.completed,
      teacherPassed: item.teacherPassed,
      homeworksComplete: item.homeworksComplete,
      reasons: item.reasons,
    })),
  };
}

function getStudentOrNull(db, studentId) {
  return db
    .prepare("SELECT id, login, display_name FROM users WHERE id = ? AND role = 'student'")
    .get(studentId);
}

function getPlanItemForStudent(db, itemId, studentId) {
  return db
    .prepare(
      `
    SELECT spi.* FROM study_plan_items spi
    JOIN study_plans sp ON sp.id = spi.plan_id
    WHERE spi.id = ? AND sp.student_id = ?
  `
    )
    .get(itemId, studentId);
}

module.exports = {
  MAX_NOTE,
  ensurePlanForStudent,
  getPlanProgress,
  planProgressToJson,
  getStudentOrNull,
  getPlanItemForStudent,
  computeItemCompletion,
};
