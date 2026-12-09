// Run with:  npm run test:voice      (plain Node test runner, no extra dependency)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  COMMANDS, MAX_EXTRA_WORDS, normalizeTokens, matchTranscript, matchBest,
  evaluateAccess, listAvailable, needsHiringInfo, suggestCommands,
} from './voiceCommands.js';

const idOf = (text) => {
  const r = matchTranscript(text);
  return r.status === 'matched' ? r.command.id : r.status;
};

// ------------------------------------------------------------------ what people will really say
test('understands the main phrases', () => {
  const cases = {
    'show all employees': 'all-employees',
    'Hey Rat, show all employees': 'all-employees',      // wake words are ignored, never required
    'open all employee list': 'all-employees',
    'show me all the employees': 'all-employees',
    'every employee': 'all-employees',
    'employees': 'employees',
    'show employee list': 'employees',
    'active employees': 'employees',
    'take me to departments': 'departments',
    'designation': 'designations',
    'employee type': 'employee-type',
    'employee types': 'employee-type',
    'open locations': 'locations',
    'my leaves': 'leaves',
    'leave': 'leaves',
    'attendance': 'attendance',
    'my tickets': 'tickets',
    'ticket setup': 'ticket-setup',
    'dashboard': 'dashboard',
    'go home': 'dashboard',
    'my profile': 'profile',
    'resignation': 'resignation',
    'users': 'users',
    'workflow setup': 'workflow-setup',
    'hiring': 'hiring',
    'hiring dashboard': 'hiring',
    'job requisitions': 'requisitions',
    'candidates': 'candidates',
    'job offers': 'offers',
    'my interviews': 'interviews',
    'pending hiring approvals': 'hiring-approvals',
    'help': 'help',
    'what can I say': 'help',
    'go back': 'back',
  };
  for (const [said, expected] of Object.entries(cases)) {
    assert.equal(idOf(said), expected, `"${said}"`);
  }
});

test('the longer, more specific phrase wins', () => {
  assert.equal(idOf('all employees'), 'all-employees');   // not "employees"
  assert.equal(idOf('employees'), 'employees');
  assert.equal(idOf('employee type'), 'employee-type');   // not "employees"
  assert.equal(idOf('ticket setup'), 'ticket-setup');     // not "tickets"
  assert.equal(idOf('hiring approvals'), 'hiring-approvals'); // not "hiring"
});

test('tolerates a small recognition slip in long words', () => {
  assert.equal(idOf('employes'), 'employees');
  assert.equal(idOf('departmant list'), 'departments');
  assert.equal(idOf('desgnation'), 'designations'); // one letter missing
});

test('an exact word always beats a near-miss (designation vs resignation differ by one letter)', () => {
  assert.equal(idOf('designation'), 'designations');
  assert.equal(idOf('designations'), 'designations');
  assert.equal(idOf('resignation'), 'resignation');
  assert.equal(idOf('my resignation'), 'resignation');
  assert.equal(idOf('resignations'), 'resignation');
});

// ------------------------------------------------------------------ what must NOT trigger
test('ordinary conversation does not open pages', () => {
  assert.equal(idOf('what is the weather today'), 'none');
  assert.equal(idOf(''), 'none');
  assert.equal(idOf('   '), 'none');
  assert.equal(idOf('yesterday she said the leaves were falling from the trees'), 'none');
  assert.equal(idOf('approve the requisition and delete everything'), 'none'); // voice never performs actions
  assert.equal(idOf('open'), 'none');
  assert.equal(idOf('show me'), 'none');
});

test('voice has no action commands (navigation only)', () => {
  const types = new Set(COMMANDS.map((c) => c.type ?? 'navigate'));
  assert.deepEqual([...types].sort(), ['back', 'help', 'navigate']);
  for (const c of COMMANDS.filter((x) => (x.type ?? 'navigate') === 'navigate')) {
    assert.ok(c.path.startsWith('/'), `${c.id} has a path`);
  }
});

test('extra words limit is enforced', () => {
  const ok = 'all employees ' + 'please now'.split(' ').slice(0, MAX_EXTRA_WORDS - 2).join(' ');
  assert.equal(idOf(ok.trim()), 'all-employees');
  assert.equal(idOf('all employees in the sales department right now'), 'none');
});

// ------------------------------------------------------------------ alternatives from the recogniser
test('uses the first alternative that matches', () => {
  assert.equal(matchBest(['blah blah', 'show all employees']).command.id, 'all-employees');
  assert.equal(matchBest(['show all employees', 'dashboard']).command.id, 'all-employees');
  assert.equal(matchBest([]).status, 'none');
  assert.equal(matchBest(null).status, 'none');
  assert.equal(matchBest(['unrelated words here']).status, 'none');
});

// ------------------------------------------------------------------ access
const roles = (...held) => (needed) => needed.some((r) => held.includes(r));
const byId = (id) => COMMANDS.find((c) => c.id === id);

test('role access mirrors the route guards', () => {
  const admin = { hasAnyRole: roles('ADMIN'), hiringMe: null };
  const manager = { hasAnyRole: roles('MANAGER'), hiringMe: null };
  const user = { hasAnyRole: roles('USER'), hiringMe: null };

  assert.equal(evaluateAccess(byId('all-employees'), admin), 'allowed');
  assert.equal(evaluateAccess(byId('all-employees'), manager), 'allowed');
  assert.equal(evaluateAccess(byId('all-employees'), user), 'denied');
  assert.equal(evaluateAccess(byId('users'), admin), 'allowed');
  assert.equal(evaluateAccess(byId('users'), manager), 'denied');
  assert.equal(evaluateAccess(byId('leaves'), user), 'allowed');
  assert.equal(evaluateAccess(byId('help'), user), 'allowed');
});

test('hiring access needs /api/hiring/me, and fails safe', () => {
  const none = { hasAnyRole: roles('USER'), hiringMe: null };
  assert.equal(needsHiringInfo(byId('candidates')), true);
  assert.equal(needsHiringInfo(byId('leaves')), false);
  assert.equal(evaluateAccess(byId('candidates'), none), 'unknown');

  const staff = { hasAnyRole: roles('USER'), hiringMe: { staff: true, canRaiseRequisition: true, pendingApprovals: 0 } };
  const plain = { hasAnyRole: roles('USER'), hiringMe: { staff: false, canRaiseRequisition: false, pendingApprovals: 0 } };
  assert.equal(evaluateAccess(byId('candidates'), staff), 'allowed');
  assert.equal(evaluateAccess(byId('candidates'), plain), 'denied');
  assert.equal(evaluateAccess(byId('interviews'), plain), 'allowed'); // everyone has "My Interviews"

  assert.equal(evaluateAccess({ access: { something: 'new' } }, staff), 'denied'); // unknown rule => closed
  assert.equal(evaluateAccess({}, staff), 'denied');
});

test('help list only contains what the person may use', () => {
  const user = { hasAnyRole: roles('USER'), hiringMe: { staff: false, canRaiseRequisition: false, pendingApprovals: 0 } };
  const ids = listAvailable(user).map((c) => c.id);
  assert.ok(ids.includes('leaves'));
  assert.ok(ids.includes('interviews'));
  assert.ok(!ids.includes('all-employees'));
  assert.ok(!ids.includes('users'));
  assert.ok(!ids.includes('candidates'));
  assert.ok(!ids.includes('help'), 'non-navigation commands are not listed');
});

// ------------------------------------------------------------------ registry guards (catch mistakes when someone edits it)
test('registry: ids unique and every phrase says something', () => {
  const ids = COMMANDS.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate command id');
  for (const c of COMMANDS) {
    assert.ok(c.phrases.length > 0, `${c.id} has phrases`);
    for (const p of c.phrases) {
      assert.ok(normalizeTokens(p).length > 0, `phrase "${p}" of ${c.id} is only filler words`);
    }
  }
});

test('registry: no two commands share the same phrase (that would make it ambiguous)', () => {
  const seen = new Map();
  for (const c of COMMANDS) {
    for (const p of c.phrases) {
      const key = normalizeTokens(p).join(' ');
      assert.ok(!seen.has(key) || seen.get(key) === c.id, `"${p}" (${c.id}) collides with ${seen.get(key)}`);
      seen.set(key, c.id);
    }
  }
});

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('registry: every path is a real route in App.jsx', () => {
  const app = read('../App.jsx');
  for (const c of COMMANDS.filter((x) => (x.type ?? 'navigate') === 'navigate')) {
    assert.ok(app.includes(`path="${c.path}"`), `${c.id}: route ${c.path} not found in App.jsx`);
  }
});

test('registry: access rules agree with the sidebar (Layout.jsx NAV_ITEMS)', () => {
  const layout = read('../components/Layout.jsx');
  const items = [...layout.matchAll(/\{\s*to:\s*'([^']+)'[^}]*\}/g)].map((m) => {
    const text = m[0];
    const roles = text.match(/roles:\s*\[([^\]]*)\]/);
    const hiring = text.match(/hiring:\s*'([^']+)'/);
    return {
      path: m[1],
      roles: roles ? roles[1].split(',').map((s) => s.trim().replace(/'/g, '')).filter(Boolean) : null,
      hiring: hiring ? hiring[1] : null,
    };
  });
  assert.ok(items.length > 15, 'could not read NAV_ITEMS from Layout.jsx');

  for (const c of COMMANDS.filter((x) => (x.type ?? 'navigate') === 'navigate')) {
    const nav = items.find((i) => i.path === c.path);
    if (!nav) continue; // e.g. /profile is not a sidebar item
    if (nav.roles) assert.deepEqual(c.access.roles, nav.roles, `${c.id}: roles differ from the sidebar`);
    else if (nav.hiring) assert.equal(c.access.hiring, nav.hiring, `${c.id}: hiring rule differs from the sidebar`);
    else assert.equal(c.access, 'all', `${c.id}: sidebar shows it to everyone`);
  }
});

// ------------------------------------------------------------------ live suggestions while typing
test('typing suggests the screens this person may open', () => {
  const admin = { hasAnyRole: roles('ADMIN'), hiringMe: null };
  const ids = (text, ctx, limit) => suggestCommands(text, ctx, limit).map((c) => c.id);

  assert.deepEqual(ids('emp', admin), ['employees', 'employee-type', 'all-employees']);
  assert.equal(ids('all e', admin)[0], 'all-employees');
  assert.equal(ids('all', admin)[0], 'all-employees');
  assert.deepEqual(ids('show', admin), []);   // only filler words typed so far
  assert.deepEqual(ids('', admin), []);
  assert.deepEqual(ids('   ', admin), []);
  assert.equal(ids('emp', admin, 2).length, 2, 'limit is respected');
});

test('suggestions never show what the person may not open, nor non-navigation commands', () => {
  const user = { hasAnyRole: roles('USER'), hiringMe: null };
  const manager = { hasAnyRole: roles('MANAGER'), hiringMe: null };
  assert.deepEqual(suggestCommands('emp', user).map((c) => c.id), []);          // staff-only screens
  assert.deepEqual(suggestCommands('le', user).map((c) => c.id), ['leaves']);
  assert.deepEqual(suggestCommands('user', manager).map((c) => c.id), []);      // admin-only
  for (const text of ['he', 'go', 'ba', 'help', 'back', 'comm']) {
    for (const c of suggestCommands(text, { hasAnyRole: roles('ADMIN'), hiringMe: null }, 20)) {
      assert.equal(c.type ?? 'navigate', 'navigate', `"${text}" must not suggest ${c.id}`);
    }
  }
});

test('hiring suggestions wait for /api/hiring/me, then follow the same rule as the sidebar', () => {
  const unknown = { hasAnyRole: roles('USER'), hiringMe: null };
  const staff = { hasAnyRole: roles('USER'), hiringMe: { staff: true, canRaiseRequisition: true, pendingApprovals: 0 } };
  const plain = { hasAnyRole: roles('USER'), hiringMe: { staff: false, canRaiseRequisition: false, pendingApprovals: 0 } };
  assert.deepEqual(suggestCommands('cand', unknown).map((c) => c.id), []);
  assert.deepEqual(suggestCommands('cand', staff).map((c) => c.id), ['candidates']);
  assert.deepEqual(suggestCommands('cand', plain).map((c) => c.id), []);
});
