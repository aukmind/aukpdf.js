import { mean, welchTTest } from "./welch_ttest.js";
import fs from "fs";
import { parseArgs } from "node:util";

const VALID_GROUP_BYS = ["browser", "pdf", "page", "round", "stat"];

function parseOptions() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      groupBy: { type: "string", default: "browser,stat" },
    },
  });

  const groupBy = values.groupBy.split(/[;, ]+/);
  if (
    positionals.length < 2 ||
    !groupBy.every(field => VALID_GROUP_BYS.includes(field))
  ) {
    console.error(
      "Compare the results of two stats files.\n" +
        "Usage:\n  statcmp.js <BASELINE> <CURRENT> [--groupBy=<fields>]\n\n" +
        `  --groupBy    How statistics should be grouped. Valid options: ${VALID_GROUP_BYS.join(" ")}. [browser,stat]`
    );
    process.exit(1);
  }

  return {
    baseline: positionals[0],
    current: positionals[1],
    groupBy,
  };
}

function group(stats, groupBy) {
  const vals = Object.create(null);
  for (const curStat of stats) {
    const keyArr = [];
    for (const entry of groupBy) {
      keyArr.push(curStat[entry]);
    }
    const key = keyArr.join(",");
    (vals[key] ||= []).push(curStat.time);
  }
  return vals;
}

/*
 * Flatten the stats so that there's one row per stats entry.
 * Also, if results are not grouped by 'stat', keep only 'Overall' results.
 */
function flatten(stats) {
  let rows = [];
  stats.forEach(curStat => {
    curStat.stats.forEach(s => {
      rows.push({
        browser: curStat.browser,
        page: curStat.page,
        pdf: curStat.pdf,
        round: curStat.round,
        stat: s.name,
        time: s.end - s.start,
      });
    });
  });
  // Use only overall results if not grouped by 'stat'
  if (!options.groupBy.includes("stat")) {
    rows = rows.filter(s => s.stat === "Overall");
  }
  return rows;
}

/* Comparator for row key sorting. */
function compareRow(a, b) {
  a = a.split(",");
  b = b.split(",");
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = a[i].localeCompare(b[i], "en", { numeric: true });
    if (order !== 0) {
      return order;
    }
  }
  return 0;
}

/*
 * Compare timings; label changes when the two-sided Welch p-value is < 0.05.
 */
function stat(baseline, current) {
  const baselineGroup = group(baseline, options.groupBy);
  const currentGroup = group(current, options.groupBy);

  const keys = Object.keys({ ...baselineGroup, ...currentGroup });
  keys.sort(compareRow);

  const labels = options.groupBy.slice(0);
  labels.push(
    "Count",
    "Baseline(ms)",
    "Current(ms)",
    "+/-",
    "% ",
    "Result(P<.05)"
  );
  const rows = [];
  // collect rows and measure column widths
  const width = labels.map(s => s.length);
  rows.push(labels);
  for (const key of keys) {
    const baselineTimes = baselineGroup[key] || [];
    const currentTimes = currentGroup[key] || [];
    const baselineMean = mean(baselineTimes);
    const currentMean = mean(currentTimes);
    const percent = (100 * (currentMean - baselineMean)) / baselineMean;
    const format = value => (isNaN(value) ? "n/a" : "" + Math.round(value));
    const row = key.split(",");
    row.push(
      `${baselineTimes.length}/${currentTimes.length}`,
      format(baselineMean),
      format(currentMean),
      format(currentMean - baselineMean),
      Number.isFinite(percent) ? percent.toFixed(2) : "n/a"
    );
    // NaN when a sample is too small, or when both are constant.
    const p = welchTTest(baselineTimes, currentTimes);
    if (!baselineTimes.length || !currentTimes.length) {
      row.push("missing");
    } else if (isNaN(p)) {
      row.push("n/a");
    } else if (p < 0.05) {
      row.push(currentMean < baselineMean ? "faster" : "slower");
    } else {
      row.push("");
    }
    for (let i = 0; i < row.length; i++) {
      width[i] = Math.max(width[i], row[i].length);
    }
    rows.push(row);
  }

  // add horizontal line
  const hline = width.map(w => "-".repeat(w));
  rows.splice(1, 0, hline);

  // print output
  console.log("-- Grouped By " + options.groupBy.join(", ") + " --");
  const groupCount = options.groupBy.length;
  for (const row of rows) {
    for (let i = 0; i < row.length; i++) {
      row[i] =
        i < groupCount ? row[i].padEnd(width[i]) : row[i].padStart(width[i]);
    }
    console.log(row.join(" | "));
  }
}

function main() {
  let baseline, current;
  try {
    const baselineFile = fs.readFileSync(options.baseline).toString();
    baseline = flatten(JSON.parse(baselineFile));
  } catch (e) {
    console.error('Error reading file "' + options.baseline + '": ' + e);
    process.exit(1);
  }
  try {
    const currentFile = fs.readFileSync(options.current).toString();
    current = flatten(JSON.parse(currentFile));
  } catch (e) {
    console.error('Error reading file "' + options.current + '": ' + e);
    process.exit(1);
  }
  stat(baseline, current);
}

const options = parseOptions();
main();
