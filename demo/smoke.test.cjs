"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { FIXTURES, calculate, parseScores, sampleReport } = require("./audit.js");

const demo = sampleReport();
assert.equal(demo.cases, 6);
assert.deepEqual(demo.overall, {
  expected: 12, paired: 11,
  coverageA: 12, coverageB: 11,
  errorSumA: 4, errorSumB: 4, maeA: 4/11, maeB: 4/11,
  exactA: 8, exactB: 9, severeA: 1, severeB: 2, regressions: 2, unknownBaselineSevereB: 0,
});
const evidence = demo.criteria.find((r) => r.criterion === "evidence");
assert.deepEqual([evidence.severeA, evidence.severeB, evidence.regressions], [0, 2, 2]);
assert.deepEqual(demo.rows.filter((r) => r.newSevere).map((r) => r.caseId), ["E01", "E02"]);
const scoreZero = demo.rows.find((r) => r.caseId === "E01" && r.criterion === "evidence");
assert.equal(scoreZero.b, 0);
assert.ok(scoreZero.paired);
const missing = demo.rows.find((r) => r.caseId === "E06" && r.criterion === "coherence");
assert.deepEqual([missing.b, missing.errorB, missing.paired, missing.severeB], [null, null, false, false]);

const h = "case_id,criterion,score\n";
assert.throws(() => parseScores(h + "E01,evidence,1\nE01,evidence,2"), /повтор/u);
assert.throws(() => parseScores(h + "E01,evidence,"), /целым/u);
assert.throws(() => parseScores(h + "E01,evidence,3"), /целым/u);
assert.throws(() => parseScores(h + "Е01,invalid,3"), /критерий/u);
const teacher = parseScores(h + "E01,evidence,2");
assert.throws(() => calculate(teacher, parseScores(h + "E02,evidence,1"), new Map()), /без оценки учителя/u);
const noPaired = calculate(teacher, new Map(), parseScores(h + "E01,evidence,0"));
assert.equal(noPaired.overall.maeB, null);
assert.equal(noPaired.overall.regressions, 0);
assert.equal(noPaired.overall.unknownBaselineSevereB, 1);
const csvs = ["teacher.csv", "version-a.csv", "version-b.csv"].map((file) => fs.readFileSync(path.join(__dirname, file), "utf8"));
assert.deepEqual(csvs, [FIXTURES.teacher, FIXTURES.a, FIXTURES.b]);
const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
const js = fs.readFileSync(path.join(__dirname, "audit.js"), "utf8");
assert.match(html, /connect-src 'none'/u);
assert.doesNotMatch(html, /\b(?:href|src)="https?:/iu);
assert.doesNotMatch(js, /\b(?:fetch|XMLHttpRequest|sendBeacon|WebSocket|localStorage|sessionStorage|innerHTML)\b/u);
console.log("Audit smoke: exact 4/11 and 8/11→9/11, coverage 12→11, evidence severe 0→2, validation and offline checks passed.");
