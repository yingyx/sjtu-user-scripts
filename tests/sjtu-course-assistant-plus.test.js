"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const script = fs.readFileSync(
  path.join(root, "scripts", "sjtu-course-assistant-plus", "sjtu-course-assistant-plus.user.js"),
  "utf8",
);
const fixture = fs.readFileSync(
  path.join(root, "tests", "fixtures", "sjtu-course-assistant-plus-page.html"),
  "utf8",
);

test("course assistant keeps DeepSeek built in while supporting custom LLM sources", () => {
  assert.match(script, /const BUILT_IN_PROVIDER = \{[\s\S]*id: "deepseek"[\s\S]*builtIn: true/);
  assert.match(script, /function addProviderCard\(/);
  assert.match(script, /function parseProviderCards\(/);
  assert.match(script, /OpenAI Chat Completions API/);
  assert.match(script, /provider\.builtIn \? '<span class="jcp-provider-tag">内置<\/span>' : '<button type="button" class="jcp-delete-provider">删除<\/button>'/);
});

test("course assistant preserves legacy DeepSeek settings and validates custom endpoints", () => {
  assert.match(script, /saved\.providerKeys/);
  assert.match(script, /saved\.providerModels/);
  assert.match(script, /url\.protocol === "https:"/);
  assert.match(script, /url\.hostname === "localhost"/);
  assert.match(script, /@connect\s+\*/);
});

test("course assistant keeps background diagnostics out of the page", () => {
  assert.doesNotMatch(script, /jcp-clear-errors/);
  assert.doesNotMatch(script, /class="jcp-errors"/);
  assert.match(script, /setStatus\("等待课程列表"\)/);
  assert.match(script, /jcp-notice-error/);
});

test("course assistant gives each teaching class an independent summary card", () => {
  assert.match(script, /function hasMultipleTeachingClasses\(/);
  assert.match(script, /jcp-row-summary-detail/);
  assert.match(script, /function ensureSummaryResult\(/);
  assert.match(script, /function summaryGridHtml\(/);
  assert.match(script, /button\.textContent = "总结评价"/);
  assert.match(script, />交大选课助手\+<\/strong>/);
  assert.match(script, /<h4>交大选课助手\+ 设置<\/h4>/);
  assert.match(script, /if \(rowEntry && rowEntry\.row\)/);
  assert.match(script, /jcp-summary-loading-dots/);
  assert.doesNotMatch(script, /jcp-summary-spinner/);
  assert.match(script, /target\.classList\.add\("jcp-action-cell"\)/);
  assert.doesNotMatch(script, /metaChipHtml\("LLM"/);
  assert.doesNotMatch(script, /metaChipHtml\("社区教师"/);
  assert.match(script, /metaChipHtml\("教师", teacherText/);
});

test("course assistant uses direct model entry without model-list requests", () => {
  assert.doesNotMatch(script, /jcp-refresh-models/);
  assert.doesNotMatch(script, /jcp-provider-models-endpoint/);
  assert.doesNotMatch(script, /function refreshProviderModels\(/);
  assert.match(script, /jcp-provider-endpoint/);
  assert.match(script, /jcp-provider-model-field/);
});

test("course assistant allows multiple native course panels to stay expanded", () => {
  assert.match(script, /function preserveOtherExpandedCourses\(/);
  assert.match(script, /if \(panels\[i\] === clickedPanel\) continue/);
  assert.match(script, /expanded\[i\]\.body\.style\.display = "block"/);
  assert.doesNotMatch(script, /jcp-expand-all/);
  assert.doesNotMatch(script, /展开全部|收起全部/);
});

test("course assistant groups settings and keeps list behavior out of the toolbar", () => {
  assert.doesNotMatch(script, /class="jcp-hide-toggle"/);
  assert.match(script, /<h5>课程列表<\/h5>/);
  assert.match(script, /<h5>评价数据<\/h5>/);
  assert.match(script, /<h5>LLM 来源<\/h5>/);
  assert.match(script, /<h5>总结维度<\/h5>/);
  assert.match(script, /<h5>本地数据<\/h5>/);
  assert.match(script, /\.jcp-section \+ \.jcp-section/);
  assert.match(script, /class="jcp-auto-load-more"/);
  assert.match(script, /class="jcp-review-limit"/);
  assert.match(script, /class="jcp-reset-dims"/);
  assert.match(script, /autoLoadMore: saved\.autoLoadMore !== false/);
  assert.match(script, /summaryReviewLimit: normalizeReviewLimit/);
  assert.match(script, /!state\.settings\.autoLoadMore/);
  assert.match(script, /Math\.min\(reviewLimit, reviews\.length\)/);
  assert.match(script, /page_size=\$\{pageSize\}/);
});

test("course assistant loads more courses when the native control reaches the viewport", () => {
  assert.match(script, /function findLoadMoreControl\(/);
  assert.match(script, /#more, #contentBox, \.tjxk_list/);
  assert.match(script, /点此/);
  assert.match(script, /new IntersectionObserver\(/);
  assert.match(script, /function triggerAutoLoadMore\(/);
  assert.match(script, /state\.loadMorePending/);
  assert.match(script, /candidatePanelNodes\(\)\.length > beforeCount/);
  assert.match(fixture, /id="more"/);
  assert.match(fixture, /点此查看更多/);
});

test("course assistant identifies the selected courses behind each conflict", () => {
  assert.match(script, /function findConflictMatches\(/);
  assert.match(script, /function addConflictStatus\(/);
  assert.match(script, /与以下已选课程冲突/);
  assert.match(script, /jcp-conflict-popover/);
  assert.match(script, /function positionConflictPopover\(/);
  assert.match(script, /jcp-popover-up/);
  assert.match(script, /\.panel-body\.table-responsive \{ overflow: visible; \}/);
  assert.match(script, /`冲突 \$\{rowConflictMatches\.length\} 门`/);
  assert.match(script, /`\$\{text\} · \$\{conflictMatches\.length\}门`/);
});

test("course assistant saves and applies reusable native filter conditions", () => {
  assert.match(script, /function captureCurrentPreset\(/);
  assert.match(script, /function applyPreset\(/);
  assert.match(script, /button\[name='reset'\]/);
  assert.match(script, /button\[name='query'\]/);
  assert.match(script, /state\.settings\.presets/);
  assert.match(script, />筛选条件<\/button>/);
});

test("course assistant exposes saved conditions between the native search actions", () => {
  assert.match(script, /function ensurePresetQuickSelect\(/);
  assert.match(script, /className = "jcp-preset-quick-select"/);
  assert.match(script, /query\.insertAdjacentElement\("afterend", wrapper\)/);
  assert.match(script, /new Option\("添加……", "\+"\)/);
  assert.match(script, /select\.addEventListener\("change", async \(\) =>/);
  assert.match(script, /await applyPreset\(preset\)/);
  assert.match(script, /syncPresetQuickSelect\(\)/);
  assert.match(script, /new ResizeObserver\(sync\)/);
  assert.match(script, /select\.style\.height = `\$\{height\}px`/);
  assert.match(script, /function ensureResetAutoQuery\(/);
  assert.match(script, /if \(!event\.isTrusted\) return/);
});

test("course assistant recommends filter conditions from same-origin general education gaps", () => {
  assert.match(script, /ACADEMIC_PROGRESS_API/);
  assert.match(script, /credentials: "same-origin"/);
  assert.match(script, /method: "POST"/);
  assert.match(script, /academicProgressRows\(data\)/);
  assert.match(script, /GENERAL_EDUCATION_SECTION = "通识核心类模块"/);
  assert.match(script, /if \(section\) activeSection = section/);
  assert.match(script, /if \(!recognizedCategories\) throw new Error\("未识别到通识核心类别数据"\)/);
  assert.match(script, /function buildGeneralEducationRecommendation\(/);
  assert.match(script, /required <= earned \+ exempt/);
  assert.match(script, /jcp-create-recommendation/);
  assert.match(fixture, /JSON\.stringify\(\{ items: \[/);
  assert.match(fixture, /String\(options\.method \|\| "GET"\)\.toUpperCase\(\) !== "POST"/);
});

test("curriculum labels preserve merged groups and reject ambiguous timetable names", () => {
  const ctx = { GM_getValue: (_, fallback) => fallback };
  vm.runInNewContext(script.replace("injectStyles();\n  init();",
    "globalThis.api = { planGroups, indexPlanRows, planMark };"), ctx);
  const { planGroups, indexPlanRows, planMark } = ctx.api;
  const groups = planGroups([
    { level3: "专业核心类(20 / 15)", level3_id: "core", level4: "必修", level4_id: "req" },
    { level4: "限选", level4_id: "lim" },
    { level3: "基础类", level4: "数学选修", level5: "数学一", level5_id: "m1" },
    { level5: "数学二", level5_id: "m2" },
    { level3: "交叉模块", level3_id: "cross" },
  ]);
  assert.deepEqual(Array.from(groups, g => g.label), [
    "专业核心类 · 必修", "专业核心类 · 限选", "基础类 · 数学选修 · 数学一", "基础类 · 数学选修 · 数学二", "交叉模块",
  ]);
  const plan = { byCode: new Map(), byName: new Map() };
  indexPlanRows(plan, groups[0], [{ kch: "CS01", kcmc: "课程 A", xdzt: "1" }]);
  assert.equal(planMark(plan, "", "课程Ａ").short, "必");
  assert.equal(planMark(plan, "CS02", "课程 A"), null);
  indexPlanRows(plan, groups[1], [{ kch: "CS02", kcmc: "课程A" }]);
  assert.equal(planMark(plan, "", "课程 A"), null);
  assert.equal(planMark(plan, "cs02", "").short, "限");
  indexPlanRows(plan, groups[1], [{ kch: "CS01", kcmc: "课程 A" }]);
  assert.equal(planMark(plan, "CS01", "").short, "多");
  assert.match(planMark(plan, "CS01", "").title, /必修（在修）/);
  const partial = { byCode: new Map(), byName: new Map(), failed: true };
  indexPlanRows(partial, groups[1], [{ kch: "X", kcmc: "B" }]);
  assert.equal(planMark(partial, "", "B"), null);
  assert.equal(planMark(partial, "X", "").short, "限");
});

test("module projections count each course once and distinguish pending, future and ambiguous credits", () => {
  const ctx = { GM_getValue: (_, fallback) => fallback };
  vm.runInNewContext(script.replace("injectStyles();\n  init();",
    "globalThis.api = { planGroups, indexPlanRows, planMark, planCredits, previousPlanTerm };"), ctx);
  const { planGroups, indexPlanRows, planMark, planCredits, previousPlanTerm } = ctx.api;
  const [core, cross] = planGroups([
    { level3: "专业核心类", level4: "必修", level4_id: "a", yqzdxf: 10, hdxf: 4, hmxf: 1 },
    { level3: "电子信息科学类交叉模块", level3_id: "b", yqzdxf: 0 },
  ]);
  const plan = { term: "2026-2027_1", previous: new Set(["A"]), byCode: new Map(), byName: new Map() };
  assert.equal(previousPlanTerm(plan.term), "2025-2026_2");
  assert.equal(previousPlanTerm("2026-2027_2"), "2026-2027_1");
  const enrollment = { complete: true, selected: new Map([["B", { pending: true }]]) };
  const study = (kch, year, semester, xf) => ({ kch, jyxdxnmc: year, jyxdxqmc: semester, xf, xdzt: "1" });
  indexPlanRows(plan, core, [
    study("A", "2025-2026", "2", 2), study("B", "2026-2027", "1", 3),
    study("B", "2026-2027", "1", 3), study("C", "2026-2027", "2", 5),
  ]);
  const projection = () => planCredits(core, plan, enrollment);
  assert.match(projection().label, /预计.*0/);
  assert.match(projection().detail, /待筛选 3/);
  enrollment.selected.clear();
  assert.match(projection().label, /差 3 学分/);
  indexPlanRows(plan, cross, [{ kch: "D" }, { kch: "A" }]);
  assert.equal(planMark(plan, "D", "").short, "交叉");
  assert.match(planCredits(cross, plan, enrollment).label, /无最低要求/);
  assert.match(projection().label, /差 5 学分.*教务/);
});

function sectionStatuses(sections, withSidebar = true) {
  const time = "星期二第3-4节{1-16周}";
  const group = { querySelector: () => ({ textContent: "(PHY1221)大学物理实验 (1) - 1 学分" }) };
  const item = {
    innerHTML: `张老师 实验室<p class="time">${time}</p>`,
    closest: selector => selector === ".outer_xkxx_list" ? group : null,
    querySelector: () => ({ innerHTML: time }),
  };
  const context = {
    GM_getValue: (_, fallback) => fallback,
    document: { querySelectorAll: selector => withSidebar && selector.includes("li.list-group-item") ? [item] : [] },
  };
  vm.runInNewContext(script.replace("injectStyles();\n  init();", `
    state.selectedCourses = collectSelectedCourses();
    ensureHeadingRight = course => course.heading;
    normalizeHeadingRatingPosition = () => {};
    setPlainStatus = addConflictStatus = (target, text) => { target.status = text; };
    globalThis.api = { parseScheduleText, applyConflictState };
  `), context);
  const classList = { toggle() {} };
  const rows = sections.map(({ action, teacher = "张老师", schedule = time }) => {
    const cell = {};
    const row = {
      classList,
      querySelector: selector => selector === ".an" ? cell : null,
      querySelectorAll: selector => action && selector.includes(".an button") ? [{ textContent: action }] : [],
    };
    return { row, teacher, timeText: schedule, slots: context.api.parseScheduleText(schedule) };
  });
  const heading = {};
  context.api.applyConflictState({ code: "PHY1221", courseName: "大学物理实验 (1)", panel: { classList }, heading, rows });
  return { heading: heading.status, rows: rows.map(entry => entry.row.querySelector(".an").status) };
}

test("a course identified only by its sidebar heading does not conflict with itself", () => {
  assert.deepEqual(sectionStatuses([{}]), { heading: "已选", rows: ["已选"] });
});

test("a native drop button identifies a selected section even before the sidebar loads", () => {
  assert.deepEqual(sectionStatuses([{ action: "退选" }], false), { heading: "已选", rows: ["已选"] });
});

test("only the selected section is exempt from conflicts with its own course", () => {
  const expected = { heading: "已选 1 班 · 1门", rows: ["已选", "冲突 1 门"] };
  assert.deepEqual(sectionStatuses([{ action: "退选" }, { action: "选课" }]), expected);
  assert.deepEqual(sectionStatuses([{}, { teacher: "李老师" }]), expected);
  assert.deepEqual(sectionStatuses([{}, { schedule: "星期二第4-5节{1-16周}" }]), expected);
  assert.deepEqual(sectionStatuses([{}, { schedule: "星期三第3-4节{1-16周}" }]), {
    heading: "已选 1 班", rows: ["已选", undefined],
  });
  assert.deepEqual(sectionStatuses([{}, {}]).rows, ["冲突 1 门", "冲突 1 门"]);
});

test("timetable conflicts respect the weeks of each meeting", () => {
  const context = {
    GM_getValue: (_, fallback) => fallback,
    document: {
      createElement() {
        return {
          set innerHTML(value) { this.value = value; this.textContent = value; },
        };
      },
    },
  };
  vm.runInNewContext(script.replace("injectStyles();\n  init();", "globalThis.api = { normalizeFinderClasses, parseScheduleText, hasConflict, inProgressCredits };"), context);
  const { normalizeFinderClasses, parseScheduleText, hasConflict, inProgressCredits } = context.api;
  const classes = normalizeFinderClasses([
    { jxb_id: "one", kch: "TEST1", kcmc: "Demo", kcxzmc: "通识核心课程", sksj: "星期二第2-4节{9-16周}" },
    { jxb_id: "one", kch: "TEST1", kcmc: "Demo", kcxzmc: "通识核心课程", sksj: "星期五第1-2节{1-16周}" },
  ]);
  assert.equal(classes.length, 1);
  assert.equal(classes[0].slots.length, 2);
  assert.equal(hasConflict(classes[0].slots, parseScheduleText("星期二第3-4节{1-8周}")), false);
  assert.equal(hasConflict(classes[0].slots, parseScheduleText("星期五第1节{8周}")), true);
  const splitMeeting = parseScheduleText("星期二第1-2节,第11-12节(单){1-16周}");
  assert.equal(hasConflict(splitMeeting, parseScheduleText("星期二第11节{3周}")), true);
  assert.equal(hasConflict(splitMeeting, parseScheduleText("星期二第11节{4周}")), false);
  assert.equal(hasConflict(splitMeeting, parseScheduleText("星期二第4节{3周}")), false);
  const credits = inProgressCredits([
    { kch: "TEST1", jyxdxnmc: "2026-2027", jyxdxqmc: "1", xdzt: "1", xf: "2" },
    { kch: "TEST1", jyxdxnmc: "2026-2027", jyxdxqmc: "2", xdzt: "1", xf: "2" },
    { kch: "TEST2", jyxdxnmc: "2026-2027", jyxdxqmc: "2", bzxx: "在修", xf: "3" },
  ], "2026-2027_1");
  assert.equal(credits.inProgress, 2);
  assert.equal(credits.later, 3);
});

test("SJTU Chat uses the site session and extracts streamed answer text", async () => {
  const requests = [];
  const progress = [];
  const context = {
    URL,
    AbortSignal,
    AbortController,
    TextDecoder,
    setTimeout,
    clearTimeout,
    document: {
      createElement() {
        return { set innerHTML(value) { this.value = value; } };
      },
    },
    GM_getValue: (_, fallback) => fallback,
    GM_setValue() {},
    async fetch(url, options) {
      requests.push({ url, ...options });
      if (options.method === "POST") {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode('da'));
            controller.enqueue(encoder.encode('ta: {"choices":[{"delta":{"reasoning_content":"ignored"}}]}data: {"choices":[{"delta":'));
            controller.enqueue(encoder.encode('{"content":"{\\"是否点名\\":\\"是\\"}"}}]}data: {"choices":[{"finish_reason":"stop","delta":{}}]}'));
          },
        });
        return new Response(stream, { headers: { "content-type": "text/event-stream" } });
      }
      return Response.json(url.endsWith("/api/config")
        ? { default_models: "removed-model" }
        : { data: [{ id: "auto" }] });
    },
  };
  vm.runInNewContext(script.replace("injectStyles();\n  init();",
    "globalThis.summarize = (onProgress) => summarizeReviews(CAMPUS_CHAT_PROVIDER, [], [], onProgress);"), context);
  assert.match(await context.summarize((stage) => progress.push(stage)), /点名:是/);
  assert.deepEqual(progress, ["reasoning", "answer"]);
  assert.equal(requests.length, 3);
  assert.equal(requests[0].credentials, "include");
  assert.equal(requests[2].headers.Authorization, undefined);
  assert.equal(JSON.parse(requests[2].body).model, "auto");
});

test("finder rating filters include the categories used by jCourse", () => {
  const context = { GM_getValue: (_, fallback) => fallback };
  vm.runInNewContext(script.replace("injectStyles();\n  init();",
    "globalThis.matches = isFinderRatingCategory;"), context);
  for (const name of ["自然科学（2022）", "人文社科（致远2025）", "艺术修养", "通选"]) assert.equal(context.matches(name), true);
  assert.equal(context.matches("研究生"), false);
});

test("the update guide distinguishes clean installs, existing users and repeat visits", () => {
  const storage = new Map();
  let shown = 0;
  const context = {
    GM_info: { script: { version: "1.0.0" } },
    GM_getValue: (key, fallback) => storage.get(key) ?? fallback,
    GM_setValue: (key, value) => storage.set(key, value),
    document: {
      body: { appendChild() {} },
      createElement: () => ({ setAttribute() {}, addEventListener() {}, showModal() { shown += 1; } }),
    },
  };
  vm.runInNewContext(script.replace("injectStyles();\n  init();", "globalThis.show = showUpdateGuide;"), context);
  context.show();
  assert.equal(shown, 0);
  context.GM_info.script.version = "1.0.1";
  context.show();
  context.show();
  assert.equal(shown, 1);
  storage.clear();
  storage.set("sjtuCoursePlus.settings.v2", "{}");
  context.show();
  context.show();
  assert.equal(shown, 2);
  context.GM_info.script.version = "1.0.2";
  context.show(true);
  context.show(true);
  assert.equal(shown, 4);
  context.show();
  context.show();
  assert.equal(shown, 5);
});

test("community matching includes same-name aliases and keeps teacher-specific reviews separate", () => {
  const context = {
    GM_getValue: (_, fallback) => fallback,
    document: { createElement: () => ({ set innerHTML(value) { this.value = value; } }) },
  };
  vm.runInNewContext(script.replace("injectStyles();\n  init();",
    "globalThis.matchCourses = pickJCourseMatches; globalThis.link = communitySearchUrl;"), context);
  const records = [
    { id: 1, code: "MSE1112", name: "材料美学", department: "材料学院", main_teacher: { name: "甲" } },
    { id: 2, code: "MT903", name: "材料 美学", department: "材料学院", main_teacher: { name: "甲" } },
    { id: 3, code: "MSE1112", name: "材料美学", department: "材料学院", main_teacher: { name: "乙" } },
    { id: 4, code: "XX1001", name: "材料美学", department: "其他学院", main_teacher: { name: "甲" } },
    { id: 5, code: "XX1002", name: "材料美学导论", department: "材料学院", main_teacher: { name: "甲" } },
  ].map((course) => ({ course }));
  const course = { code: "MSE1112", courseName: "材料美学" };
  assert.deepEqual(Array.from(context.matchCourses(records, course, "", ""), ({ course }) => course.id), [1, 3, 2]);
  assert.deepEqual(Array.from(context.matchCourses(records, course, "甲", ""), ({ course }) => course.id), [1, 2]);
  assert.equal(new URL(context.link(course.code, course.courseName, "甲")).searchParams.get("q"), "材料美学 甲");
  assert.equal(new URL(context.link(course.code, course.courseName, "甲；乙")).searchParams.get("q"), "材料美学");
  assert.deepEqual(Array.from(context.matchCourses(records, course, "甲、乙；", ""), ({ course }) => course.id), [1, 3, 2]);
  assert.equal(context.matchCourses(records, { ...course, code: "NEW" }, "", "").length, 0);
  assert.equal(context.matchCourses(records, { ...course, code: "NEW" }, "", "材料学院").length, 3);
  const languages = ["C", "C#", "C++"].map((name) => ({ course: { name } }));
  assert.equal(context.matchCourses(languages, { courseName: "Ｃ＃" }, "", "").length, 1);
});

test("finder ranks the shown average ahead of review count within each conflict group", () => {
  const context = { GM_getValue: (_, fallback) => fallback };
  vm.runInNewContext(script.replace("injectStyles();\n  init();",
    "globalThis.compare = compareFinderCourses;"), context);
  const courses = [
    { name: "A", conflict: false, rating: { avg: 4.5, count: 12, score: 4.4 } },
    { name: "B", conflict: true, rating: { avg: 5, count: 30 } },
    { name: "C", conflict: false, rating: { avg: 5, count: 3, score: 4.1 } },
    { name: "D", conflict: false, rating: { avg: 4.49, count: 15 } },
    { name: "E", conflict: false },
  ];
  assert.deepEqual(courses.sort(context.compare).map((course) => course.name), ["C", "D", "A", "E", "B"]);
});

test("recent rating warnings require substantial differences and enough ratings in both periods", () => {
  const context = { GM_getValue: (_, fallback) => fallback };
  vm.runInNewContext(script.replace("injectStyles();\n  init();",
    "globalThis.difference = recentRatingDifference;"), context);
  const strong = Array(8).fill(2);
  assert.equal(context.difference(strong, { avg: 3.5, count: 20 }).avg, 2);
  assert.equal(context.difference(Array(8).fill(5), { avg: 3.5, count: 20 }).avg, 5);
  assert.equal(context.difference(strong.slice(1), { avg: 3.5, count: 20 }), null);
  assert.equal(context.difference(strong, { avg: 3.5, count: 15 }), null);
  assert.equal(context.difference(strong, { avg: 2.9, count: 20 }), null);
  assert.equal(context.difference([1, 1, 1, 1, 5, 5, 5, 5], { avg: 4, count: 40 }), null);
});

test("offline course fixture is sanitized and blocks network requests", () => {
  assert.match(fixture, /离线脱敏测试页/);
  assert.match(fixture, /TEST2001/);
  assert.match(fixture, /GM_xmlhttpRequest/);
  assert.match(fixture, /options\.onerror/);
  assert.match(fixture, /fixture-student/);
  assert.match(fixture, /通识核心类模块/);
  assert.match(fixture, /\.\.\/\.\.\/scripts\/sjtu-course-assistant-plus\/sjtu-course-assistant-plus\.user\.js/);
  assert.doesNotMatch(fixture, /i\.sjtu\.edu\.cn/);
});
