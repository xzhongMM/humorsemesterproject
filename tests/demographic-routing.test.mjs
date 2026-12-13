import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);

// Exercise the real server pages and survey loader with controlled auth/data.
// Transpilation keeps this test independent of a running Next.js server or DB.
function loadModule(path, imports = {}) {
  const { outputText } = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
    fileName: path,
  });
  const loadedModule = { exports: {} };
  new Function("require", "module", "exports", outputText)(
    (name) => Object.hasOwn(imports, name) ? imports[name] : require(name),
    loadedModule,
    loadedModule.exports
  );
  return loadedModule.exports;
}

const settingsModule = loadModule("src/lib/account-settings.ts");
const skips = loadModule("src/lib/demographic-skips.ts");
const urls = loadModule("src/lib/url.ts");
const captionOrderModule = loadModule("src/lib/study-caption-order.ts");
const studiesModule = loadModule("src/lib/studies.ts", {
  "@/lib/study-caption-order": captionOrderModule,
});
const participationModule = loadModule("src/lib/study-participation.ts");
const statsModule = loadModule("src/lib/study-stats.ts");
const completionStats = { likedCount: 1, viewedCount: 3, medianVoteTimeMs: 1200, medianNavigationTimeMs: 2000 };
const profileId = "participant-a";
const NullComponent = () => null;

function captionId(index) {
  return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

function createCaptionScenario(count = 1205) {
  const mappings = Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    study_id: 1,
    caption_id: captionId(index + 1),
    studies: studyRow(1, { is_private: true }),
    captions: { id: captionId(index + 1), content: `Caption ${index + 1}`, images: null },
  }));
  const requests = [];
  let failTable = null;
  let signedIn = true;
  const tables = {
    study_caption_mappings: mappings,
    caption_votes: [{ profile_id: profileId, caption_id: captionId(1), is_from_study: true, vote_value: 1 }],
    caption_saves: [{ profile_id: profileId, caption_id: captionId(2) }],
    study_caption_decisions: [{ profile_id: profileId, study_caption_mapping_id: 3, decision: "passed" }],
  };
  const valueAt = (row, key) => key.split(".").reduce((value, part) => value?.[part], row);
  const client = {
    auth: { getUser: async () => ({ data: { user: signedIn ? { id: profileId } : null } }) },
    from(table) {
      const request = { table, selection: "", captionIds: null, from: 0, to: 999 };
      requests.push(request);
      const filters = [];
      const order = [];
      const query = {
        select(selection) {
          request.selection = selection;
          if (selection.includes("captions!inner")) filters.push((row) => Boolean(row.captions));
          return query;
        },
        eq(key, value) { filters.push((row) => valueAt(row, key) === value); return query; },
        gt(key, value) { filters.push((row) => valueAt(row, key) > value); return query; },
        in(key, values) {
          if (key === "caption_id") request.captionIds = [...values];
          filters.push((row) => values.includes(valueAt(row, key)));
          return query;
        },
        or(expression, { referencedTable }) {
          const alternatives = expression.split(",").map((condition) => {
            const [, key, operator, value] = condition.match(/^([^.]+)\.(lte|gte|is)\.(.+)$/);
            return (row) => {
              const actual = row[referencedTable][key];
              return operator === "is" ? actual === null : actual !== null &&
                (operator === "lte" ? actual <= value : actual >= value);
            };
          });
          filters.push((row) => alternatives.some((filter) => filter(row)));
          return query;
        },
        order(key) { order.push(key); return query; },
        range(from, to) { request.from = from; request.to = to; return query; },
        then(resolve, reject) {
          const data = tables[table].filter((row) => filters.every((filter) => filter(row)))
            .sort((a, b) => {
              for (const key of order) {
                if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
              }
              return 0;
            }).slice(request.from, request.to + 1);
          return Promise.resolve(failTable === table
            ? { data: null, error: { message: "Unavailable table" } }
            : { data, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
  const actions = loadModule("src/app/actions.ts", {
    "@/lib/studies": studiesModule,
    "@/lib/study-caption-order": captionOrderModule,
    "@/lib/supabase/server": { createClient: async () => client },
    "@/lib/caption-images": { resolveStudyCaptionImageUrl: () => null },
    "@/lib/caption-votes": loadModule("src/lib/caption-votes.ts"),
    "@/lib/study-vote-history": {},
  });
  return {
    client, mappings, requests, actions,
    fail(table) { failTable = table; },
    signOut() { signedIn = false; },
    initial(options = {}) {
      return studiesModule.fetchInitialActiveStudyCaptions(client, profileId, {
        includePrivateStudies: true, studyId: 1,
        ...options,
      });
    },
    next(captionIds, studyId = 1) {
      return actions.loadMoreCaptionVoteCaptions({ captionIds, includePrivateStudies: true, studyId });
    },
  };
}

test("the full study is shuffled before batching, with every caption delivered once and likes preserved", async (t) => {
  t.mock.method(Math, "random", () => 0.5);
  const scenario = createCaptionScenario();
  // Duplicate mappings must neither duplicate captions nor inflate progress.
  scenario.mappings.push({ ...scenario.mappings[0], id: 2000 });
  const initial = await scenario.initial();
  assert.equal(initial.error, null);
  assert.equal(initial.captionOrder.length, 1205);
  assert.equal(initial.captions.length, 60);
  assert.equal(initial.nextOffset, 60);
  assert.equal(scenario.requests.filter((request) => request.selection.includes("content")).length, 1);
  assert.equal(scenario.requests.find((request) => request.selection.includes("content")).captionIds.length, 60);
  assert.ok(initial.captions.some((caption) => Number(caption.id.slice(-12)) > 1000), "first batch draws from the entire study");
  assert.deepEqual(initial.captions.map((caption) => caption.id), initial.captionOrder.slice(0, 60));

  const allCaptions = [...initial.captions];
  for (let offset = initial.nextOffset; offset < initial.captionOrder.length; offset += 200) {
    const ids = initial.captionOrder.slice(offset, offset + 200);
    const page = await scenario.next(ids);
    assert.equal(page.success, true);
    assert.deepEqual(page.captions.map((caption) => caption.id), ids);
    assert.deepEqual(await scenario.next(ids), page, "retrying a batch keeps its order");
    allCaptions.push(...page.captions.map((caption) => ({
      ...caption, is_liked: caption.isLiked, is_saved: caption.isSaved,
    })));
  }
  assert.deepEqual(allCaptions.map((caption) => caption.id), initial.captionOrder);
  assert.equal(new Set(allCaptions.map((caption) => caption.id)).size, 1205);
  assert.equal(allCaptions.find((caption) => caption.id === captionId(1)).is_liked, true);
  assert.equal(allCaptions.find((caption) => caption.id === captionId(2)).is_saved, true);
  assert.equal(allCaptions.find((caption) => caption.id === captionId(3)).decision, "passed");
  assert.equal(allCaptions.find((caption) => caption.id === captionId(3)).is_liked, false);

  t.mock.method(Math, "random", () => 0.25);
  const reopened = await scenario.initial();
  assert.notDeepEqual(reopened.captionOrder, initial.captionOrder);
  assert.deepEqual([...reopened.captionOrder].sort(), [...initial.captionOrder].sort());
});

test("resuming a study preserves its saved order and starts the lazy batch at its cursor", async (t) => {
  t.mock.method(Math, "random", () => 0.5);
  const scenario = createCaptionScenario(450);
  const initial = await scenario.initial();
  const resumeIndex = 240;
  const resumed = await scenario.initial({
    savedCaptionOrder: initial.captionOrder,
    savedCurrentCaptionId: initial.captionOrder[resumeIndex],
    savedCurrentCaptionIndex: resumeIndex,
  });

  assert.deepEqual(resumed.captionOrder, initial.captionOrder);
  assert.equal(resumed.initialStartOffset, resumeIndex);
  assert.equal(resumed.captions.length, 60);
  assert.deepEqual(
    resumed.captions.map((caption) => caption.id),
    initial.captionOrder.slice(resumeIndex, resumeIndex + 60)
  );
  assert.equal(resumed.nextOffset, resumeIndex + 60);

  const restoredOrder = captionOrderModule.restoreStudyCaptionOrder(
    [captionId(1), captionId(3), captionId(4)],
    [captionId(1), captionId(2), captionId(3)]
  );
  assert.deepEqual(restoredOrder, [
    captionId(1), captionId(3), captionId(4),
  ]);
  assert.equal(
    captionOrderModule.resolveStudyCaptionIndex(
      restoredOrder,
      captionId(3),
      1
    ),
    1
  );
  assert.equal(
    captionOrderModule.resolveStudyCaptionIndex(
      restoredOrder,
      captionId(99),
      2
    ),
    2
  );
});

test("randomized batch loading stays scoped and keeps its snapshot when mappings change", async (t) => {
  t.mock.method(Math, "random", () => 0.5);
  const scenario = createCaptionScenario(65);
  const initial = await scenario.initial();
  const remaining = initial.captionOrder.slice(initial.nextOffset);
  scenario.mappings.splice(scenario.mappings.findIndex((row) => row.caption_id === remaining[0]), 1);
  scenario.mappings.push({
    ...scenario.mappings[0], id: 3000, caption_id: captionId(3000),
    captions: { id: captionId(3000), content: "Added after entry", images: null },
  });
  const page = await scenario.next(remaining);
  assert.deepEqual(page.captions.map((caption) => caption.id), remaining.slice(1));
  assert.deepEqual((await scenario.next(remaining, 2)).captions, []);
  scenario.mappings.forEach((row) => { row.studies.end_datetime_utc = "2000-01-01T00:00:00Z"; });
  assert.deepEqual((await scenario.next(remaining)).captions, []);
});

test("empty and small shuffled studies terminate, and load failures remain errors", async (t) => {
  const empty = await createCaptionScenario(0).initial();
  assert.deepEqual(empty, {
    captionOrder: [],
    captions: [],
    error: null,
    initialStartOffset: 0,
    nextOffset: null,
  });
  const small = await createCaptionScenario(3).initial();
  assert.equal(small.captions.length, 3);
  assert.equal(small.nextOffset, null);
  const scenario = createCaptionScenario(3);
  scenario.fail("study_caption_mappings");
  assert.ok((await scenario.initial()).error);
  scenario.fail("caption_votes");
  assert.ok((await scenario.initial()).error);
  t.mock.method(console, "error", () => {});
  assert.equal((await scenario.next([captionId(1)])).success, false);
});

test("batch actions reject invalid requests and signed-out users before querying captions", async () => {
  const scenario = createCaptionScenario(3);
  for (const ids of [[], null, [null], ["bad-id"], Array(201).fill(captionId(1))]) {
    assert.equal((await scenario.next(ids)).success, false);
  }
  assert.equal((await scenario.next([captionId(1)], null)).success, false);
  scenario.signOut();
  assert.equal((await scenario.next([captionId(1)])).success, false);
  assert.deepEqual(scenario.requests, []);
});

class Redirect extends Error {
  constructor(path) {
    super(path);
    this.path = path;
  }
}

function createScenario({
  answered = [], skipped, user = true, loadError = false,
  studies = [], studyLoadError = false,
  participations = [], participationLoadError = false, profileNames = {}, userMetadata = {},
  notificationPreferences = {}, notificationSkips, profileLoadError = false, exchangeError = false,
} = {}) {
  const cookieValues = new Map();
  if (notificationSkips) cookieValues.set("notification_skips", notificationSkips);
  if (skipped) cookieValues.set(skips.DEMOGRAPHIC_SKIPS_COOKIE, skipped);
  const cookieStore = {
    get: (name) => cookieValues.has(name) ? { value: cookieValues.get(name) } : undefined,
    delete: (name) => cookieValues.delete(name),
  };
  const rows = {
    studies,
    study_participations: participations,
    profiles: [{ id: profileId, first_name: "Test", last_name: "Participant", is_superadmin: false, account_setup_completed: false, notify_new_study_email: false, notify_new_study_sms: false, notify_new_study_phone_call: false, ...profileNames, ...notificationPreferences }],
    demographic_questions: [{ id: 1, question: "First question" }, { id: 2, question: "Second question" }],
    demographic_answers: [{ id: 1, answer: "First answer" }, { id: 2, answer: "Second answer" }],
    demographic_answer_question_mapping: [
      { id: 1, question_id: 1, answer_id: 1, display_order: 0, is_deleted: false },
      { id: 2, question_id: 2, answer_id: 2, display_order: 0, is_deleted: false },
    ],
    demographic_user_responses: answered.map((id) => ({
      user_id: profileId, answer_question_mapping_id: id,
    })),
  };
  let studyLoads = 0;
  const captionLoads = [];
  const studyViewProps = [];
  const client = {
    auth: {
      getUser: async () => ({ data: { user: user ? { id: profileId, user_metadata: userMetadata } : null } }),
      exchangeCodeForSession: async () => ({ error: exchangeError ? { message: "Failed login" } : null }),
    },
    from(table) {
      if (table === "studies") studyLoads += 1;
      const filters = [];
      const filterKeys = new Set();
      let updateValues = null;
      let orderBy;
      const result = () => {
        if (!rows[table] || (profileLoadError && table === "profiles") || (loadError && table.startsWith("demographic")) || (studyLoadError && table === "studies") || (participationLoadError && table === "study_participations")) {
          return { data: null, error: { message: "Unavailable table" } };
        }
        if (table === "demographic_user_responses" && filterKeys.has("profile_id")) {
          return { data: null, error: { message: "Unknown column" } };
        }
        const data = rows[table].filter((row) => filters.every((filter) => filter(row)));
        if (updateValues) data.forEach((row) => Object.assign(row, updateValues));
        if (orderBy) data.sort((a, b) => a[orderBy] - b[orderBy]);
        return {
          data,
          error: null,
        };
      };
      const query = {
        select: () => query,
        update: (values) => { updateValues = values; return query; },
        in: (key, values) => { filters.push((row) => values.includes(row[key])); return query; },
        not: (key, operator, value) => {
          if (operator === "is" && value === null) filters.push((row) => row[key] !== null && row[key] !== undefined);
          return query;
        },
        limit: () => query,
        eq: (key, value) => {
          filterKeys.add(key);
          filters.push((row) => row[key] === value);
          return query;
        },
        or: (expression) => {
          const alternatives = expression.split(",").map((condition) => {
            const [, key, operator, value] = condition.match(/^([^.]+)\.(lte|gte|is)\.(.+)$/);
            if (operator === "is") return (row) => row[key] === null;
            return (row) => row[key] !== null && (operator === "lte" ? row[key] <= value : row[key] >= value);
          });
          filters.push((row) => alternatives.some((filter) => filter(row)));
          return query;
        },
        order: (key) => { orderBy = key; return query; },
        single: async () => {
          const response = result();
          return { ...response, data: response.data?.[0] ?? null };
        },
        maybeSingle: async () => {
          const response = result();
          return { ...response, data: response.data?.[0] ?? null };
        },
        then: (resolve, reject) => Promise.resolve(result()).then(resolve, reject),
      };
      return query;
    },
  };
  const imports = {
    "next/headers": { cookies: async () => cookieStore },
    "next/navigation": { redirect: (path) => { throw new Redirect(path); } },
    "next/server": { NextResponse: { redirect: (url, status) => ({ url, status, cookies: { set() {} } }) } },
    "@/lib/supabase/server": { createClient: async () => client },
    "@/lib/account-setup": loadModule("src/lib/account-setup.ts"),
    "@/lib/study-participation": participationModule,
    "@/lib/url": urls,
    "@/lib/account-settings": settingsModule,
    "@/lib/demographic-skips": skips,
    "@/app/profile-actions": { signOut: async () => {} },
    "@/components/AccountMenu": { AccountMenu: NullComponent },
    "@/components/LocalDateTime": loadModule("src/components/LocalDateTime.tsx"),
    "@/components/CompleteProfileForm": { CompleteProfileForm: NullComponent },
    "@/components/StudyEasterEgg": { StudyEasterEgg: NullComponent },
    "@/components/PrivateStudyDisclaimer": loadModule("src/components/PrivateStudyDisclaimer.tsx"),
    "@/components/SubmitButton": loadModule("src/components/SubmitButton.tsx"),
    "@/components/theme/ThemeMenu": { ThemeMenu: NullComponent },
    "@/components/DemographicQuestionCard": { DemographicQuestionCard: NullComponent },
    "@/lib/caption-images": { resolveStudyCaptionImageUrl: () => null },
  };
  const captionVoteSection = loadModule("src/components/CaptionVoteSection.tsx", {
    "./CaptionVoteFlow": { CaptionVoteFlow: NullComponent },
    "@/lib/study-participation": participationModule,
    "@/components/CompletedStudy": loadModule("src/components/CompletedStudy.tsx", {
      "@/lib/study-stats": statsModule,
    }),
  });
  imports["@/components/CaptionVoteSection"] = {
    CaptionVoteSection: (props) => {
      studyViewProps.push(props);
      return require("react").createElement(captionVoteSection.CaptionVoteSection, props);
    },
  };
  imports["@/lib/studies"] = {
    ...studiesModule,
    fetchInitialActiveStudyCaptions: async (_client, _profileId, scope) => {
      captionLoads.push(scope);
      return {
        captionOrder: scope.savedCaptionOrder ?? [],
        captions: [],
        error: null,
        initialStartOffset: scope.savedCurrentCaptionIndex ?? 0,
        nextOffset: null,
      };
    },
  };
  imports["@/lib/notification-preferences"] = loadModule("src/lib/notification-preferences.ts", imports);
  const demographics = loadModule("src/lib/demographics.ts", imports);
  imports["@/lib/demographics"] = demographics;
  return {
    home: loadModule("src/app/page.tsx", imports).default,
    study: loadModule("src/app/study/[studyId]/page.tsx", imports).default,
    activeStudies: (now) => studiesModule.fetchPublicActiveStudyIdentities(client, now),
    survey: loadModule("src/app/demographics/page.tsx", imports).default,
    callback: loadModule("src/app/auth/callback/route.ts", imports).GET,
    get studyLoads() { return studyLoads; },
    captionLoads,
    studyViewProps,
    rows,
    cookieValues,
  };
}

test("an existing signed-in session with unanswered questions enters the survey before study loading", async () => {
  const scenario = createScenario();
  await assert.rejects(scenario.home({}), (error) => error instanceof Redirect && error.path === "/demographics?next=%2F");
  assert.equal(scenario.studyLoads, 0);
});

test("signed-out users still go to login", async () => {
  const scenario = createScenario({ user: false });
  await assert.rejects(scenario.home({}), (error) => error instanceof Redirect && error.path === "/login");
  assert.equal(scenario.studyLoads, 0);
});

test("only unanswered questions appear when no study is active", async () => {
  const scenario = createScenario({ answered: [1] });
  const page = await scenario.survey({});
  assert.deepEqual(page.props.children.props.questions.map((question) => question.id), ["2"]);
});

test("completed demographics lead to the no-studies state instead of stats", async () => {
  const scenario = createScenario({ answered: [1, 2] });
  const html = renderToStaticMarkup(await scenario.home({}));
  assert.match(html, /No active studies/);
  assert.doesNotMatch(html, /Your Study Stats/);
});

test("answering one question and skipping the other does not create a redirect loop", async () => {
  const scenario = createScenario({ answered: [1], skipped: skips.encodeDemographicSkips(profileId, ["2"]) });
  await assert.rejects(scenario.survey({}), (error) => error instanceof Redirect && error.path === "/");
  assert.match(renderToStaticMarkup(await scenario.home({})), /No active studies/);
});

test("skipping some questions still prompts for other unanswered questions", async () => {
  const scenario = createScenario({ skipped: skips.encodeDemographicSkips(profileId, ["1"]) });
  await assert.rejects(scenario.home({}), (error) => {
    if (!(error instanceof Redirect)) return false;
    const target = new URL(error.path, "https://example.test");
    return target.pathname === "/demographics" && target.searchParams.get("skipped") === "1";
  });
  const page = await scenario.survey({});
  assert.deepEqual(page.props.children.props.questions.map((question) => question.id), ["2"]);
});

test("another account's skip preferences do not hide this user's questions", async () => {
  const scenario = createScenario({ skipped: skips.encodeDemographicSkips("different-participant", ["1", "2"]) });
  await assert.rejects(scenario.home({}), (error) => error instanceof Redirect && error.path.startsWith("/demographics?"));
});

test("first login clears session skips and asks setup questions once", async () => {
  const scenario = createScenario({ skipped: skips.encodeDemographicSkips(profileId, ["1", "2"]) });
  const response = await scenario.callback(new Request("https://example.test/auth/callback?code=test-code"));
  assert.equal(response.url.pathname, "/demographics");
  assert.equal(scenario.cookieValues.has(skips.DEMOGRAPHIC_SKIPS_COOKIE), false);
  assert.equal(scenario.rows.profiles[0].account_setup_completed, true);

  const secondLogin = await scenario.callback(new Request("https://example.test/auth/callback?code=test-code"));
  assert.equal(secondLogin.url.pathname, "/");
});

test("Google profile names fill missing profile fields without replacing saved names", async () => {
  const metadata = { given_name: "Ada", family_name: "Lovelace" };
  const blankProfile = createScenario({
    answered: [1, 2],
    profileNames: { first_name: null, last_name: null },
    userMetadata: metadata,
  });
  await blankProfile.callback(new Request("https://example.test/auth/callback?code=test-code"));
  assert.equal(blankProfile.rows.profiles[0].first_name, "Ada");
  assert.equal(blankProfile.rows.profiles[0].last_name, "Lovelace");

  const savedProfile = createScenario({ answered: [1, 2], userMetadata: metadata });
  await savedProfile.callback(new Request("https://example.test/auth/callback?code=test-code"));
  assert.equal(savedProfile.rows.profiles[0].first_name, "Test");
  assert.equal(savedProfile.rows.profiles[0].last_name, "Participant");
});

test("login prompts NULL notifications before demographics and preserves a direct study destination", async () => {
  const scenario = createScenario({ notificationPreferences: { notify_new_study_sms: null } });
  const response = await scenario.callback(new Request("https://example.test/auth/callback?code=test-code&next=/study/42"));
  assert.equal(response.url.pathname, "/notification-preferences");
  assert.equal(response.url.searchParams.get("next"), "/study/42");
  assert.equal(response.status, 303);
  assert.equal(scenario.studyLoads, 0);
});

test("first login clears notification skips and prompts only once", async () => {
  const cookie = encodeURIComponent(JSON.stringify({ profileId, preferences: ["notify_new_study_email"] }));
  const scenario = createScenario({ answered: [1, 2], notificationSkips: cookie, notificationPreferences: { notify_new_study_email: null } });
  const response = await scenario.callback(new Request("https://example.test/auth/callback?code=test-code"));
  assert.equal(response.url.pathname, "/notification-preferences");
  assert.equal(scenario.cookieValues.has("notification_skips"), false);
  assert.equal(scenario.rows.profiles[0].account_setup_completed, true);
  assert.equal(scenario.rows.profiles[0].notify_new_study_email, null, "skipping must not grant or record notification consent");
  const secondLogin = await scenario.callback(new Request("https://example.test/auth/callback?code=test-code"));
  assert.equal(secondLogin.url.pathname, "/");
});

test("home prompts unanswered setup questions once, then remembers completion", async () => {
  const scenario = createScenario({ answered: [1, 2], notificationPreferences: { notify_new_study_phone_call: null } });
  await assert.rejects(scenario.home({}), (error) => error.path === "/notification-preferences?next=%2F");
  assert.equal(scenario.studyLoads, 0);

  scenario.rows.profiles[0].account_setup_completed = true;
  assert.match(renderToStaticMarkup(await scenario.home({})), /No active studies/);
});

test("failed login retains notification skips and unavailable preference data fails open", async (t) => {
  t.mock.method(console, "error", () => {});
  const cookie = encodeURIComponent(JSON.stringify({ profileId, preferences: ["notify_new_study_email"] }));
  const failed = createScenario({ exchangeError: true, notificationSkips: cookie });
  assert.equal((await failed.callback(new Request("https://example.test/auth/callback?code=invalid"))).url.pathname, "/login");
  assert.equal(failed.cookieValues.get("notification_skips"), cookie);
  const unavailable = createScenario({ answered: [1, 2], profileLoadError: true });
  assert.equal((await unavailable.callback(new Request("https://example.test/auth/callback?code=test-code"))).url.pathname, "/");
});

test("the login callback keeps unsafe or recursive next paths on the application", async () => {
  const scenario = createScenario({ answered: [1, 2] });
  for (const next of ["//evil.test", "/\\evil.test", "/notification-preferences/"]) {
    const response = await scenario.callback(new Request(`https://example.test/auth/callback?code=test-code&next=${encodeURIComponent(next)}`));
    assert.equal(response.url.pathname, "/");
    assert.notEqual(response.url.hostname, "evil.test");
  }
});

test("unavailable survey data fails open without a survey/home redirect loop", async (t) => {
  t.mock.method(console, "error", () => {});
  const scenario = createScenario({ loadError: true });
  assert.match(renderToStaticMarkup(await scenario.home({})), /No active studies/);
});

function studyRow(id, overrides = {}) {
  return {
    id, slug: `study-${id}`, description: `Description for study ${id}`,
    is_private: false, start_datetime_utc: null, end_datetime_utc: null,
    ...overrides,
  };
}

test("banner remains after Skip all and relaunches skipped questions in resume mode", async () => {
  const scenario = createScenario({
    answered: [],
    skipped: skips.encodeDemographicSkips(profileId, ["1", "2"]),
    studies: [studyRow(1)],
  });
  scenario.rows.profiles[0].account_setup_completed = true;

  const html = renderToStaticMarkup(await scenario.home({}));
  assert.match(html, /Complete your participant survey/);
  assert.match(html, /Complete survey/);
  assert.match(html, /resume=1/);

  const resumed = await scenario.survey({
    searchParams: Promise.resolve({ next: "/", resume: "1" }),
  });
  assert.deepEqual(
    resumed.props.children.props.questions.map((question) => question.id),
    ["1", "2"]
  );
});

test("unfinished demographics show a complete-survey banner above active studies", async () => {
  const scenario = createScenario({
    answered: [],
    studies: [studyRow(1)],
  });
  scenario.rows.profiles[0].account_setup_completed = true;
  const html = renderToStaticMarkup(await scenario.home({}));
  assert.match(html, /Complete your participant survey/);
  assert.match(html, /resume=1/);
  assert.match(html, /Complete survey/);
  assert.match(html, /Active studies/);
});

test("home lists public active studies after demographics and links to each study's caption route", async () => {
  const past = new Date(Date.now() - 86_400_000).toISOString();
  const future = new Date(Date.now() + 86_400_000).toISOString();
  const scenario = createScenario({
    answered: [1, 2],
    studies: [
      studyRow(1, { start_datetime_utc: past, end_datetime_utc: future }),
      studyRow(2, { is_private: true }),
      studyRow(3, { start_datetime_utc: future }),
      studyRow(4, { end_datetime_utc: past }),
      studyRow(5, { slug: " ", description: null }),
      studyRow(6, { is_private: null }),
    ],
  });
  const html = renderToStaticMarkup(await scenario.home({}));
  assert.match(html, /Active studies/);
  assert.match(html, /Study (?:<!-- -->)?1</);
  assert.match(html, /Study (?:<!-- -->)?5</);
  assert.doesNotMatch(html, /study-1|Description for study 1/);
  assert.deepEqual([...html.matchAll(/dateTime="([^"]+)"/g)].map((match) => match[1]), [past, future]);
  assert.match(html, /UTC<\/time>/);
  assert.match(html, /No start date/);
  assert.match(html, /No end date/);
  assert.deepEqual([...html.matchAll(/href="(\/study\/\d+)"/g)].map((match) => match[1]), ["/study/1", "/study/5"]);
  assert.equal(scenario.studyLoads, 1);
  assert.deepEqual(scenario.captionLoads, [], "captions only load after choosing a study");

  const page = await scenario.study({ params: Promise.resolve({ studyId: "1" }) });
  const studyContent = page.props.children.find((child) => child?.props?.id === "numeric-study-content");
  assert.equal(studyContent.props.children.props.studyId, 1);
  assert.equal(scenario.captionLoads.length, 1);
  assert.ok(scenario.captionLoads.every((scope) => scope.studyId === 1));
  const studyHtml = renderToStaticMarkup(page);
  assert.match(studyHtml, /No captions available for this study/);
  assert.match(studyHtml, /href="\/"[^>]*>Back to studies<\/a>/);
  assert.doesNotMatch(studyHtml, /No studies available|No active studies/);
});

test("the study route passes the participant checkpoint to the lazy caption loader", async () => {
  const captionOrder = [captionId(1), captionId(2), captionId(3)];
  const currentCaptionIndex = 2;
  const scenario = createScenario({
    studies: [studyRow(1)],
    participations: [{
      profile_id: profileId,
      study_id: 1,
      started_at: "2026-10-01T12:00:00Z",
      ended_at: null,
      completion_stats: null,
      caption_order: captionOrder,
      current_caption_index: currentCaptionIndex,
      current_caption_id: captionOrder[currentCaptionIndex],
    }],
  });

  const page = await scenario.study({ params: Promise.resolve({ studyId: "1" }) });
  const studyContent = page.props.children.find((child) => child?.props?.id === "numeric-study-content");
  const voteSection = studyContent.props.children;
  assert.deepEqual(scenario.captionLoads[0].savedCaptionOrder, captionOrder);
  assert.equal(scenario.captionLoads[0].savedCurrentCaptionId, captionOrder[2]);
  assert.equal(voteSection.props.initialStartOffset, currentCaptionIndex);
});

test("only private, upcoming, or expired studies produce the exact empty-state copy", async () => {
  const scenario = createScenario({
    answered: [1, 2],
    studies: [
      studyRow(1, { is_private: true }),
      studyRow(2, { start_datetime_utc: new Date(Date.now() + 86_400_000).toISOString() }),
      studyRow(3, { end_datetime_utc: new Date(Date.now() - 86_400_000).toISOString() }),
    ],
  });
  const html = renderToStaticMarkup(await scenario.home({}));
  assert.match(html, />No active studies<\/h1>/);
  assert.doesNotMatch(html, /href="\/study\//);
});

test("active study windows include their boundaries and allow an open start or end", async () => {
  const now = new Date("2026-09-25T12:00:00.000Z");
  const atBoundary = now.toISOString();
  const scenario = createScenario({ studies: [
    studyRow(1, { start_datetime_utc: atBoundary, end_datetime_utc: atBoundary }),
    studyRow(2, { start_datetime_utc: atBoundary }),
    studyRow(3, { end_datetime_utc: atBoundary }),
    studyRow(4),
    studyRow(5, { start_datetime_utc: "2026-09-25T12:00:00.001Z" }),
    studyRow(6, { end_datetime_utc: "2026-09-25T11:59:59.999Z" }),
  ] });
  const result = await scenario.activeStudies(now);
  assert.equal(result.error, null);
  assert.deepEqual(result.studies.map((study) => study.id), [1, 2, 3, 4]);
});

test("a failed study lookup shows a load error instead of claiming there are no active studies", async (t) => {
  t.mock.method(console, "error", () => {});
  const scenario = createScenario({ answered: [1, 2], studyLoadError: true });
  const html = renderToStaticMarkup(await scenario.home({}));
  assert.match(html, /couldn&#x27;t load studies/);
  assert.doesNotMatch(html, /No active studies/);
});

test("malformed skip cookies are ignored", () => {
  for (const value of [undefined, "not-json", "%", "null", '{"questionIds":[]}']) {
    assert.deepEqual(skips.readDemographicSkips(value, profileId), []);
  }
});

test("demographic survey shows accessible question progress", () => {
  const card = loadModule("src/components/DemographicQuestionCard.tsx", {
    "next/navigation": { useRouter: () => ({ push() {} }) },
    "@/app/demographics/actions": { saveDemographicQuestionAnswerSelection: async () => ({ success: true }) },
    "@/lib/demographic-skips": {
      DEMOGRAPHIC_SKIPS_COOKIE: "demographic_skips",
      encodeDemographicSkips: () => "",
    },
  }).DemographicQuestionCard;
  const html = renderToStaticMarkup(require("react").createElement(card, {
    message: null,
    next: "/",
    profileId,
    skipped: [],
    questions: [
      { id: "1", prompt: "First question", description: null, inputType: "choice", options: [] },
      { id: "2", prompt: "Second question", description: null, inputType: "choice", options: [] },
    ],
  }));
  assert.match(html, /Account setup · Participant survey/);
  assert.match(html, /Question 1 of 2/);
  assert.match(html, /Skip all for now/);
  assert.match(html, /Skip for now/);
  assert.match(html, /role="progressbar"/);
  assert.match(html, /aria-valuemax="2"/);
});

test("home marks only the current user's started-and-ended studies Completed", async () => {
  const scenario = createScenario({
    answered: [1, 2], studies: [studyRow(1), studyRow(2), studyRow(3)],
    participations: [
      { profile_id: profileId, study_id: 1, started_at: "2026-10-01T12:00:00Z", ended_at: "2026-10-01T13:00:00Z" },
      { profile_id: profileId, study_id: 2, started_at: "2026-10-01T12:00:00Z", ended_at: null },
      { profile_id: "someone-else", study_id: 3, started_at: "2026-10-01T12:00:00Z", ended_at: "2026-10-01T13:00:00Z" },
    ],
  });
  const html = renderToStaticMarkup(await scenario.home({}));
  const cards = [...html.matchAll(/<li>(.*?)<\/li>/g)].map((match) => match[1]);
  assert.match(cards[0], /Completed/);
  assert.match(cards[1], /In progress/);
  assert.doesNotMatch(cards[1], /Completed/);
  assert.doesNotMatch(cards[2], /Completed|In progress/);
});

test("reopening a completed study shows saved stats without loading captions or offering start/end", async () => {
  const scenario = createScenario({
    studies: [studyRow(1)],
    participations: [{ profile_id: profileId, study_id: 1, started_at: "2026-10-01T12:00:00Z", ended_at: "2026-10-01T13:00:00Z", completion_stats: completionStats }],
  });
  const html = renderToStaticMarkup(await scenario.study({ params: Promise.resolve({ studyId: "1" }) }));
  assert.match(html, /Study Completed/);
  assert.match(html, /Study Stats/);
  assert.match(html, /33.3%/);
  assert.match(html, /1,200 ms/);
  assert.match(html, /2,000 ms/);
  assert.doesNotMatch(html, /Start Study|Continue Study|End Study|No captions/);
  assert.deepEqual(scenario.captionLoads, []);
});

test("study start pages do not receive instruction state", async () => {
  const newParticipant = createScenario({ studies: [studyRow(1)] });
  renderToStaticMarkup(await newParticipant.study({ params: Promise.resolve({ studyId: "1" }) }));
  assert.equal(newParticipant.studyViewProps[0].hasSeenStudyInstructions, undefined);

  const returningParticipant = createScenario({
    studies: [studyRow(1), studyRow(2)],
    participations: [{
      profile_id: profileId,
      study_id: 2,
      started_at: "2026-10-01T12:00:00Z",
      ended_at: null,
    }],
  });
  renderToStaticMarkup(await returningParticipant.study({ params: Promise.resolve({ studyId: "1" }) }));
  assert.equal(returningParticipant.studyViewProps[0].hasSeenStudyInstructions, undefined);
});

test("study start page hides the full instructions for returning participants", () => {
  const MockSwipeVoteCard = ({ captionId }) =>
    require("react").createElement("div", { "data-caption-id": captionId });
  const flow = loadModule("src/components/CaptionVoteFlow.tsx", {
    "@/app/study/actions": { endStudy() {}, saveStudyProgress() {}, startStudy() {} },
    "@/components/CompletedStudy": { CompletedStudy: NullComponent },
    "@/lib/study-caption-order": { STUDY_CAPTION_BATCH_SIZE: 60 },
    "@/app/actions": {
      loadMoreCaptionVoteCaptions() {},
      removeCaptionVote() {},
      saveCaptionNavigationEvent() {},
      saveCaptionVote() {},
    },
    "@/lib/caption-votes": { HEART_VOTE_VALUE: "funny" },
    "./SwipeVoteCard": { SwipeVoteCard: MockSwipeVoteCard },
  }).CaptionVoteFlow;
  const props = {
    captionOrder: [captionId(1)],
    captions: [{
      id: captionId(1), isLiked: false, isSaved: false, decision: null, content: "Caption",
      imageSrc: null, studyCaptionMappingId: 1,
    }],
    initialStartOffset: 0,
    initialNextOffset: null,
    initialTotalCaptionCount: 1,
    initialParticipation: null,
    studyId: 1,
  };
  const render = (hasSeenStudyInstructions, decision = null) => renderToStaticMarkup(
    require("react").createElement(flow, {
      ...props,
      captions: props.captions.map((caption) => ({ ...caption, decision })),
      hasSeenStudyInstructions,
    })
  );
  const firstVisit = render(false);
  assert.match(firstVisit, /data-caption-id=/);
  assert.match(firstVisit, /Skip this caption/);
  assert.doesNotMatch(firstVisit, /Ready to begin\?|Start Study|Continue Study|Welcome To/);
  const returnVisit = render(true);
  assert.match(returnVisit, /data-caption-id=/);
  assert.doesNotMatch(returnVisit, /Ready to begin\?|Start Study|Continue Study|Welcome To/);
  const resumedStudy = renderToStaticMarkup(require("react").createElement(flow, {
    ...props,
    hasSeenStudyInstructions: true,
    initialParticipation: {
      profile_id: profileId,
      study_id: 1,
      started_at: "2026-10-01T12:00:00Z",
      ended_at: null,
    },
  }));
  assert.match(resumedStudy, /data-caption-id=/);
  assert.match(resumedStudy, /Skip this caption/);
  assert.match(resumedStudy, /Nah/);
  assert.match(resumedStudy, /LOL/);
  assert.match(resumedStudy, /h-12 w-12[^\"]*rounded-full/);
  assert.doesNotMatch(resumedStudy, /Continue Study|Your study is ready to continue/);
  const renderCaptionDecision = (decision) => renderToStaticMarkup(
    require("react").createElement(flow, {
      ...props,
      captions: props.captions.map((caption) => ({ ...caption, decision })),
      hasSeenStudyInstructions: true,
      initialParticipation: {
        profile_id: profileId,
        study_id: 1,
        started_at: "2026-10-01T12:00:00Z",
        ended_at: null,
      },
    })
  );
  const liked = renderCaptionDecision("liked");
  const passed = renderCaptionDecision("passed");
  const skipped = renderCaptionDecision("skipped");
  assert.match(liked, /bg-emerald-400\/20/);
  assert.match(passed, /bg-rose-400\/20/);
  assert.doesNotMatch(skipped, /bg-(?:emerald|rose)-400\/20/);
  assert.doesNotMatch(liked, /Previous meme: swipe down|Skip to next meme: swipe up/);
});

test("completed studies still show stats after expiration; unfinished studies stay expired", async () => {
  const studies = [studyRow(1, { end_datetime_utc: new Date(Date.now() - 86_400_000).toISOString() })];
  const completed = createScenario({ studies, participations: [
    { profile_id: profileId, study_id: 1, started_at: "2026-01-01T12:00:00Z", ended_at: "2026-01-01T13:00:00Z", completion_stats: completionStats },
  ] });
  const html = renderToStaticMarkup(await completed.study({ params: Promise.resolve({ studyId: "1" }) }));
  assert.match(html, /Study Stats/);
  assert.doesNotMatch(html, /expired|Start Study|End Study/);
  assert.deepEqual(completed.captionLoads, []);
  const unfinished = createScenario({ studies });
  assert.match(renderToStaticMarkup(await unfinished.study({ params: Promise.resolve({ studyId: "1" }) })), /this study is expired/);
});

test("stats validation rejects incomplete or invalid data and keeps real zero values", () => {
  for (const invalid of [null, {}, [], { ...completionStats, likedCount: 4 },
    { ...completionStats, viewedCount: -1 }, { ...completionStats, medianVoteTimeMs: Infinity },
    { ...completionStats, medianNavigationTimeMs: 1.5 },
    { ...completionStats, likedCaptions: [{ captionId: "x", decision: "passed", content: null, imageSrc: null, mappingId: 1 }], passedCaptions: [], skippedCaptions: [] },
  ]) {
    assert.equal(statsModule.parseStudyStats(invalid), null);
  }
  const zero = { likedCount: 0, viewedCount: 0, medianVoteTimeMs: null, medianNavigationTimeMs: 0 };
  assert.deepEqual(statsModule.parseStudyStats(zero), zero);
  const withDetails = {
    ...zero,
    likedCaptions: [],
    passedCaptions: [{
      captionId: captionId(1),
      content: "A passed caption",
      decision: "passed",
      imageSrc: null,
      mappingId: 1,
    }],
    skippedCaptions: [],
  };
  assert.deepEqual(statsModule.parseStudyStats(withDetails), withDetails);
});

test("completion summary groups Nah and skipped captions together", () => {
  const completedStudy = loadModule("src/components/CompletedStudy.tsx", {
    "@/lib/study-stats": statsModule,
    "next/link": {
      default: ({ children, ...props }) => require("react").createElement("a", props, children),
    },
    "next/image": {
      default: (props) => require("react").createElement("img", props),
    },
  }).CompletedStudy;
  const stats = {
    likedCount: 1,
    viewedCount: 4,
    medianVoteTimeMs: null,
    medianNavigationTimeMs: null,
    likedCaptions: [{
      captionId: captionId(1), content: "Liked", decision: "liked", imageSrc: null, mappingId: 1,
    }],
    passedCaptions: [{
      captionId: captionId(2), content: "Passed", decision: "passed", imageSrc: null, mappingId: 2,
    }],
    skippedCaptions: [{
      captionId: captionId(3), content: "Skipped", decision: "skipped", imageSrc: null, mappingId: 3,
    }],
  };
  const html = renderToStaticMarkup(require("react").createElement(completedStudy, {
    participation: { completion_stats: stats },
  }));
  assert.match(html, /LOL percentage/);
  assert.match(html, /Nah percentage \(including skipped\)/);
  assert.match(html, />50%<\/p>/);
  assert.match(html, /Nah captions \(including skipped\)/);
  assert.match(html, />2<\/p>/);
  assert.match(html, /Nah \(including skipped\)/);
  assert.match(html, /Skipped/);
  assert.doesNotMatch(html, /Skip \/ unsure percentage/);
});

test("progress lookup failures are visible and do not open an untracked study", async (t) => {
  t.mock.method(console, "error", () => {});
  const scenario = createScenario({ answered: [1, 2], studies: [studyRow(1)], participationLoadError: true });
  const home = renderToStaticMarkup(await scenario.home({}));
  assert.match(home, /couldn&#x27;t load your study completion status/);
  assert.match(home, /href="\/study\/1"/);
  const study = renderToStaticMarkup(await scenario.study({ params: Promise.resolve({ studyId: "1" }) }));
  assert.match(study, /couldn&#x27;t load your study progress/);
  assert.deepEqual(scenario.captionLoads, []);
});

test("study participation actions authenticate, validate, propagate failures, and refresh home", async (t) => {
  t.mock.method(console, "error", () => {});
  let signedIn = true;
  let fail = false;
  const calls = [];
  const revalidated = [];
  const completedCaptionId = captionId(1);
  const captionOrder = [captionId(1), captionId(2)];
  const participation = {
    profile_id: profileId,
    study_id: 1,
    started_at: "2026-10-01T12:00:00Z",
    ended_at: null,
    caption_order: captionOrder,
    current_caption_index: 0,
    current_caption_id: captionOrder[0],
  };
  const queryTables = {
    study_caption_mappings: [{
      id: 1,
      caption_id: completedCaptionId,
      study_id: 1,
      captions: { id: completedCaptionId, content: "A completed caption", images: null },
    }],
    study_caption_decisions: [],
    caption_votes: [{
      profile_id: profileId,
      caption_id: completedCaptionId,
      is_from_study: true,
      vote_value: 1,
    }],
  };
  const actions = loadModule("src/app/study/actions.ts", {
    "@/lib/study-stats": statsModule,
    "@/lib/caption-images": { resolveCaptionImageUrl: (url) => url ?? null },
    "next/cache": { revalidatePath: (path) => revalidated.push(path) },
    "@/lib/supabase/server": { createClient: async () => ({
      auth: { getUser: async () => ({ data: { user: signedIn ? { id: profileId } : null } }) },
      from(table) {
        const filters = [];
        let rows = queryTables[table];
        const query = {
          select() { return query; },
          eq(key, value) { filters.push((row) => row[key] === value); return query; },
          gt(key, value) { filters.push((row) => row[key] > value); return query; },
          in(key, values) { filters.push((row) => values.includes(row[key])); return query; },
          order() { return query; },
          range(from, to) { rows = rows.slice(from, to + 1); return query; },
          then(resolve, reject) {
            return Promise.resolve({ data: rows.filter((row) => filters.every((filter) => filter(row))), error: null })
              .then(resolve, reject);
          },
        };
        return query;
      },
      rpc: (name, args) => {
        calls.push({ name, args });
        return { single: async () => fail ? { data: null, error: { message: "offline" } } : { data: participation, error: null } };
      },
    }) },
  });
  for (const id of [0, -1, 1.2, NaN, Infinity, "1"]) {
    assert.equal((await actions.startStudy(id, captionOrder)).success, false);
  }
  assert.equal((await actions.startStudy(1, [])).success, false);
  assert.equal((await actions.startStudy(1, [captionOrder[0], captionOrder[0]])).success, false);
  assert.equal((await actions.saveStudyProgress(1, -1)).success, false);
  signedIn = false;
  assert.equal((await actions.endStudy(1, completionStats)).success, false);
  assert.equal((await actions.saveStudyProgress(1, 1)).success, false);
  assert.deepEqual(calls, []);
  signedIn = true;
  assert.equal((await actions.endStudy(1, { ...completionStats, likedCount: 4 })).success, false);
  assert.deepEqual(calls, []);
  fail = true;
  assert.equal((await actions.startStudy(1, captionOrder)).success, false);
  assert.equal((await actions.saveStudyProgress(1, 1)).success, false);
  assert.deepEqual(revalidated, []);
  fail = false;
  assert.deepEqual(await actions.startStudy(1, captionOrder), { success: true, participation });
  assert.deepEqual(await actions.saveStudyProgress(1, 1), { success: true });
  assert.deepEqual(await actions.endStudy(1, completionStats), { success: true, participation });
  const completionStatsWithDetails = {
    ...completionStats,
    likedCaptions: [{
      captionId: completedCaptionId,
      content: "A completed caption",
      decision: "liked",
      imageSrc: null,
      mappingId: 1,
    }],
    passedCaptions: [],
    skippedCaptions: [],
  };
  assert.deepEqual(calls.slice(1), [
    { name: "save_study_progress", args: { p_caption_index: 1, p_study_id: 1 } },
    { name: "start_study_with_order", args: { p_caption_order: captionOrder, p_study_id: 1 } },
    { name: "save_study_progress", args: { p_caption_index: 1, p_study_id: 1 } },
    { name: "end_study", args: { p_study_id: 1, p_completion_stats: completionStatsWithDetails } },
  ]);
  assert.deepEqual(revalidated, ["/", "/"]);
});
