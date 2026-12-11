// Node.js unit tests for src/quota-parser.js
"use strict";

const assert = require("assert");
const Parser = require("../src/quota-parser.js");

const NOW = 1_796_970_000_000; // ms
const sec = (deltaMs) => [Math.floor((NOW + deltaMs) / 1000), 0];

// 1. Classify both 5-hour and weekly compute rows
{
  const rawRows = [
    [[1, 2], 1, 42, sec(2 * 3600 * 1000 + 11 * 60 * 1000), null, null],
    [[1, 2], 2, 87, sec(3 * 24 * 3600 * 1000 + 4 * 3600 * 1000), null, null]
  ];
  const merged = Parser.mergeUsage(null, rawRows, { authIndex: 3, full: true, source: "active" }, NOW);
  assert.strictEqual(merged.authIndex, 3);
  assert.strictEqual(merged.kind, "compute");
  assert.strictEqual(merged.compute.short.pct, 42);
  assert.strictEqual(merged.compute.weekly.pct, 87);

  const primary = Parser.getPrimaryWindow(merged, "max");
  assert.strictEqual(primary.key, "weekly");
  assert.strictEqual(primary.pct, 87);
  assert.strictEqual(Parser.getSeverity(87), "warn");
  assert.strictEqual(Parser.getSeverity(95), "danger");
  assert.strictEqual(Parser.getSeverity(42), "ok");
}

// 2. Single window classified by reset distance (>6h = weekly, <=6h = short)
{
  const onlyWeekly = [[[1, 2], 99, 65, sec(48 * 3600 * 1000), null, null]];
  const m1 = Parser.mergeUsage(null, onlyWeekly, { authIndex: 0, full: true }, NOW);
  assert.strictEqual(m1.compute.short, null);
  assert.strictEqual(m1.compute.weekly.pct, 65);

  const onlyShort = [[[1, 2], 99, 15, sec(3 * 3600 * 1000), null, null]];
  const m2 = Parser.mergeUsage(null, onlyShort, { authIndex: 0, full: true }, NOW);
  assert.strictEqual(m2.compute.short.pct, 15);
  assert.strictEqual(m2.compute.weekly, null);
}

// 3. Expired window automatically resets to 0% stale
{
  const expired = [[[1, 2], 1, 99, sec(-60 * 1000), null, null]];
  const m = Parser.mergeUsage(null, expired, { authIndex: 0, full: true }, NOW);
  assert.strictEqual(m.compute.short.pct, 0);
  assert.strictEqual(m.compute.short.stale, true);
}

// 4. Partial sniff preserves existing weekly window on same authIndex, but never leaks across accounts
{
  const initial = Parser.mergeUsage(
    null,
    [
      [[1, 2], 1, 30, sec(2 * 3600 * 1000), null, null],
      [[1, 2], 2, 80, sec(5 * 24 * 3600 * 1000), null, null]
    ],
    { authIndex: 3, full: true },
    NOW
  );
  const partialSame = Parser.mergeUsage(
    initial,
    [[[1, 2], 1, 55, sec(2 * 3600 * 1000), null, null]],
    { authIndex: 3, full: false, source: "sniff" },
    NOW
  );
  assert.strictEqual(partialSame.compute.short.pct, 55);
  assert.strictEqual(partialSame.compute.weekly.pct, 80);

  const diffAccount = Parser.mergeUsage(
    initial,
    [[[1, 2], 1, 10, sec(4 * 3600 * 1000), null, null]],
    { authIndex: 0, full: false, source: "sniff" },
    NOW
  );
  assert.strictEqual(diffAccount.authIndex, 0);
  assert.strictEqual(diffAccount.compute.short.pct, 10);
  assert.strictEqual(diffAccount.compute.weekly, null);
}

// 5. Traditional Chinese countdown formatting & URL authIndex parsing
{
  assert.strictEqual(Parser.formatCountdown(NOW + 45 * 60 * 1000, NOW), "45 分");
  assert.strictEqual(Parser.formatCountdown(NOW + (2 * 60 + 11) * 60 * 1000, NOW), "2 小時 11 分");
  assert.strictEqual(Parser.formatCountdown(NOW + (2 * 24 + 5) * 3600 * 1000, NOW), "2 天 5 小時");
  assert.strictEqual(Parser.formatCountdown(NOW - 1000, NOW), "即將重設");

  assert.strictEqual(Parser.authIndexFromUrl("https://gemini.google.com/u/3/app/abc"), 3);
  assert.strictEqual(Parser.authIndexFromUrl("/u/1/app"), 1);
  assert.strictEqual(Parser.authIndexFromUrl("/app"), 0);
}

// 6. Real Gemini Ultra qpEbW payload (mode=null, action=2, unit=2, pct=7, limit=12000, remaining=11141)
{
  const realRow = [[[null, 2], 2, 7, [Math.floor((NOW + 3 * 3600 * 1000 + 21 * 60 * 1000) / 1000), 532323000], 12000, 11141]];
  const m = Parser.mergeUsage(null, realRow, { authIndex: 3, full: true, source: "active" }, NOW);
  assert.strictEqual(m.kind, "compute");
  assert.strictEqual(m.compute.short.pct, 7);
  assert.strictEqual(m.compute.short.limit, 12000);
  assert.strictEqual(m.compute.short.remaining, 11141);
  assert.strictEqual(m.compute.weekly, null);
}

// 7. Primary jSf9Qc payload (both 5-hour and weekly windows + Ultra 5x tier inference)
{
  const jsfData = [
    "ultra_plan",
    [
      [11141, 0.07158, 1, [sec(3 * 3600 * 1000 + 15 * 60 * 1000)]],
      [239500, 0.01, 2, [sec(5 * 24 * 3600 * 1000 + 8 * 3600 * 1000)]]
    ],
    false
  ];
  const m = Parser.mergeUsage(null, [], { authIndex: 3, jsfData, full: true, source: "active" }, NOW);
  assert.strictEqual(m.kind, "compute");
  assert.strictEqual(m.compute.short.pct, 7);
  assert.strictEqual(m.compute.weekly.pct, 1);
  assert.strictEqual(m.tierLabel, "Ultra 5x");
  const primary = Parser.getPrimaryWindow(m, "max");
  assert.strictEqual(primary.key, "short");
  assert.strictEqual(primary.pct, 7);
}

console.log("All quota-parser tests passed!");
