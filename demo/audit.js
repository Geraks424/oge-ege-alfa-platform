"use strict";

const CRITERIA = Object.freeze({
  evidence: "Аргументация: опора на текст",
  coherence: "Логика и связность",
});

const REFERENCE = [["E01",2,2],["E02",0,1],["E03",2,2],["E04",1,1],["E05",2,0],["E06",0,1]];
const VERSION_A = [["E01",2,0],["E02",0,2],["E03",1,2],["E04",1,1],["E05",2,0],["E06",0,1]];
const VERSION_B = [["E01",0,2],["E02",2,1],["E03",2,2],["E04",1,1],["E05",2,0],["E06",0,null]];
const SEVERE = 2;
const KEY_HEADER = "case_id,criterion,score";
const FILE_LIMIT = 1024 * 64;
const CASE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/;

function fixtureToCSV(cases) {
  return KEY_HEADER + "\n" + cases.flatMap(([id, evidence, coherence]) => [
    ["evidence", evidence], ["coherence", coherence],
  ].filter(([, value]) => value !== null).map(([criterion, value]) => [id, criterion, value].join(","))).join("\n") + "\n";
}

const FIXTURES = Object.freeze({
  teacher: fixtureToCSV(REFERENCE),
  a: fixtureToCSV(VERSION_A),
  b: fixtureToCSV(VERSION_B),
});

function parseScores(input, label = "Таблица") {
  if (typeof input !== "string" || input.length > FILE_LIMIT) throw new Error(label + ": файл пустой или слишком большой.");
  const [header, ...lines] = input.replace(/^\uFEFF/u, "").trim().split(/\r?\n/u);
  if (header !== KEY_HEADER) throw new Error(label + ": ожидается заголовок " + KEY_HEADER + ".");
  const parsed = new Map();
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    const columns = line.split(",");
    const [caseId, criterion, rawScore] = columns;
    const lineLabel = label + ", строка " + (i + 2);
    if (columns.length !== 3 || !CASE.test(caseId) || !Object.hasOwn(CRITERIA, criterion)) {
      throw new Error(lineLabel + ": нужен обезличенный ID дела и критерий evidence либо coherence.");
    }
    if (!/^[012]$/u.test(rawScore)) throw new Error(lineLabel + ": балл должен быть целым числом 0, 1 или 2.");
    const key = caseId + ":" + criterion;
    if (parsed.has(key)) throw new Error(lineLabel + ": есть повтор пары работа × критерий.");
    parsed.set(key, { caseId, criterion, score: Number(rawScore) });
  });
  return parsed;
}

function calculate(teacher, versionA, versionB) {
  if (teacher.size === 0) throw new Error("Эталон учителя должен содержать хотя бы одну строку.");
  for (const [label, scores] of [["Версия A", versionA], ["Версия B", versionB]]) {
    for (const key of scores.keys()) if (!teacher.has(key)) throw new Error(label + ": в файле есть пара работа × критерий без оценки учителя.");
  }
  const rows = [...teacher].map(([key, { caseId, criterion, score: truth }]) => {
    const a = versionA.get(key)?.score ?? null;
    const b = versionB.get(key)?.score ?? null;
    const errorA = a === null ? null : Math.abs(a - truth);
    const errorB = b === null ? null : Math.abs(b - truth);
    return {
      caseId, criterion, truth, a, b, errorA, errorB,
      paired: a !== null && b !== null,
      severeA: errorA !== null && errorA >= SEVERE,
      severeB: errorB !== null && errorB >= SEVERE,
      newSevere: errorA !== null && errorA < SEVERE && errorB !== null && errorB >= SEVERE,
    };
  });
  function aggregate(part) {
    const paired = part.filter((r) => r.paired);
    const errorSumA = paired.reduce((sum, r) => sum + r.errorA, 0);
    const errorSumB = paired.reduce((sum, r) => sum + r.errorB, 0);
    return {
      expected: part.length,
      paired: paired.length,
      coverageA: part.filter((r) => r.a !== null).length,
      coverageB: part.filter((r) => r.b !== null).length,
      errorSumA, errorSumB,
      maeA: paired.length ? errorSumA / paired.length : null,
      maeB: paired.length ? errorSumB / paired.length : null,
      exactA: paired.filter((r) => r.errorA === 0).length,
      exactB: paired.filter((r) => r.errorB === 0).length,
      severeA: part.filter((r) => r.severeA).length,
      severeB: part.filter((r) => r.severeB).length,
      regressions: part.filter((r) => r.newSevere).length,
      unknownBaselineSevereB: part.filter((r) => r.severeB && r.a === null).length,
    };
  }
  return {
    rows,
    cases: new Set(rows.map((r) => r.caseId)).size,
    overall: aggregate(rows),
    criteria: Object.keys(CRITERIA).map((criterion) => ({ criterion, ...aggregate(rows.filter((r) => r.criterion === criterion)) })),
  };
}

function sampleReport() {
  return calculate(parseScores(FIXTURES.teacher), parseScores(FIXTURES.a), parseScores(FIXTURES.b));
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { CRITERIA, FIXTURES, calculate, parseScores, sampleReport };
}

function initAudit(document) {
  const $ = (id) => document.getElementById(id);
  const el = (tag, text, cls) => {
    const item = document.createElement(tag);
    if (text !== undefined) item.textContent = text;
    if (cls) item.className = cls;
    return item;
  };
  const display = (score) => score === null ? "Нет оценки" : String(score);
  const pair = (a, b) => a + " → " + b;
  const fraction = (n, d) => n + "/" + d;
  const dashes = "—";
  const decimal = (n) => n === null ? dashes : new Intl.NumberFormat("ru-RU", {minimumFractionDigits: 3, maximumFractionDigits: 3}).format(n);
  let report = sampleReport();
  let selected = "flagged";
  let requestNo = 0;

  function renderRows() {
    const flagged = (r) => r.severeB || r.b === null;
    const visible = selected === "flagged" ? report.rows.filter(flagged) : report.rows;
    const list = $("details-body");
    list.replaceChildren(...visible.map((r) => {
      const row = el("tr");
      row.append(
        el("th", r.caseId),
        el("td", CRITERIA[r.criterion]),
        el("td", display(r.truth)),
        el("td", display(r.a), r.a === null ? "missing" : ""),
        el("td", display(r.b), r.b === null ? "missing" : ""),
        el("td", r.b === null ? "Пропуск в B" : r.newSevere ? "Новая ошибка на " + r.errorB + " балла" : r.severeB ? "Ошибка на " + r.errorB + " балла" : r.a === null ? "Пропуск в A" : dashes, flagged(r) ? "flag" : ""),
      );
      row.firstElementChild.setAttribute("scope", "row");
      return row;
    }));
    $("empty").hidden = visible.length > 0;
    $("details-caption").textContent = "Показано " + visible.length + " из " + report.rows.length + " строк.";
    $("only-problems").setAttribute("aria-pressed", String(selected === "flagged"));
    $("all-rows").setAttribute("aria-pressed", String(selected === "all"));
  }

  function render(source) {
    const g = report.overall;
    $("report-source").textContent = source;
    $("scope").textContent = report.cases + " работ · " + g.expected + " ожидаемых оценок";
    $("coverage").textContent = pair(fraction(g.coverageA, g.expected), fraction(g.coverageB, g.expected));
    $("mae").textContent = pair(decimal(g.maeA), decimal(g.maeB));
    $("mae-note").textContent = g.paired ? "Общие строки: " + g.paired + ". Точно: " + fraction(g.errorSumA, g.paired) + " → " + fraction(g.errorSumB, g.paired) + "." : "Нет строк с оценкой обеих версий.";
    $("exact").textContent = g.paired ? pair(fraction(g.exactA, g.paired), fraction(g.exactB, g.paired)) : dashes;
    $("severe").textContent = pair(g.severeA, g.severeB);
    $("flag-note").textContent = "Новые грубые: " + g.regressions + ". Пропуски в B: " + (g.expected - g.coverageB) + "." +
      (g.unknownBaselineSevereB ? " Грубые в B без A: " + g.unknownBaselineSevereB + "." : "");
    $("criterion-body").replaceChildren(...report.criteria.map((c) => {
      const row = el("tr");
      row.append(el("th", CRITERIA[c.criterion]), el("td", pair(fraction(c.coverageA, c.expected), fraction(c.coverageB, c.expected))),
        el("td", pair(c.severeA, c.severeB), c.regressions > 0 ? "flag" : ""), el("td", String(c.regressions)),
        el("td", c.paired ? pair(decimal(c.maeA), decimal(c.maeB)) : dashes));
      row.firstElementChild.setAttribute("scope", "row");
      return row;
    }));
    renderRows();
  }

  $("only-problems").addEventListener("click", () => { selected = "flagged"; renderRows(); });
  $("all-rows").addEventListener("click", () => { selected = "all"; renderRows(); });
  $("restore-example").addEventListener("click", () => {
    requestNo += 1;
    ["teacher-file", "a-file", "b-file"].forEach((id) => { $(id).value = ""; });
    $("input-status").textContent = "Синтетический пример восстановлен.";
    report = sampleReport();
    selected = "flagged";
    render("Синтетический пример");
  });
  $("scores-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const token = ++requestNo;
    const files = ["teacher-file", "a-file", "b-file"].map((id) => $(id).files[0]);
    try {
      if (files.some((f) => !f || f.size > FILE_LIMIT)) throw new Error("Нужны три CSV-файла размером не более 64 КБ каждый.");
      const texts = await Promise.all(files.map((file) => file.text()));
      if (token !== requestNo) return;
      const updated = calculate(...texts.map((csv, i) => parseScores(csv, ["Учитель", "Версия A", "Версия B"][i])));
      report = updated;
      selected = "flagged";
      render("Локальные тестовые CSV");
      $("input-status").textContent = "Три таблицы проверены. Отчёт обновлён.";
    } catch (error) {
      if (token === requestNo) $("input-status").textContent = error.message + " Предыдущий отчёт не изменён.";
    }
  });

  render("Синтетический пример");
}

if (typeof document !== "undefined") initAudit(document);
