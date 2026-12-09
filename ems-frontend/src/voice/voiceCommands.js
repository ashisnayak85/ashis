// =============================================================================
// Voice and typed commands: the registry + the matcher.
//
// PURE MODULE: no React, no browser APIs. That is deliberate - it can be unit-tested with
// plain Node (see voiceCommands.test.js) and it is the ONLY place that decides what a
// sentence means - whether it was spoken or typed. The browser hook (useSpeechRecognition.js)
// only turns sound into text; CommandAssistant.jsx (the chat panel) shows the conversation,
// checks access and calls navigate().
//
// SCOPE (a security decision, see the guide): voice AND typing can only NAVIGATE to
// screens (plus "help" and "go back"). They never approve, delete, download or change
// data, and they cannot answer questions. The backend still authorises every request
// exactly as when you click.
// =============================================================================
import { hiringVisible } from '../components/hiring/hiringUtils.js';

// ---- Access rules (what a command needs) ------------------------------------------------
//   'all'                      any signed-in user
//   { roles: ['ADMIN', ...] }  one of these authentication roles. Mirrors <ProtectedRoute> in App.jsx.
//   { hiring: 'staff' | ... }  decided by GET /api/hiring/me, same rule as the sidebar (hiringVisible).
// These checks only give a FRIENDLY message. Real enforcement is the route guard + the backend.
const ALL = 'all';
const STAFF = { roles: ['ADMIN', 'MANAGER'] };
const ADMIN = { roles: ['ADMIN'] };

// type 'navigate' (default) opens `path`; 'help' lists what can be said; 'back' goes back one page.
// `phrases` are alternative ways to say it. Keep them short; the matcher ignores filler words
// (show, open, go to, please, the, my ...) and plural endings, so you do not need to list those variants.
export const COMMANDS = [
  { id: 'dashboard', label: 'Dashboard', path: '/dashboard', access: ALL,
    phrases: ['dashboard', 'home', 'home page', 'main page'] },

  { id: 'employees', label: 'Employees', path: '/employees', access: STAFF,
    phrases: ['employees', 'employee list', 'active employees', 'staff list'] },
  { id: 'all-employees', label: 'All Employees', path: '/all-employees', access: STAFF,
    phrases: ['all employees', 'all employee list', 'every employee', 'complete employee list'] },
  { id: 'departments', label: 'Departments', path: '/departments', access: STAFF,
    phrases: ['departments', 'department list'] },
  { id: 'designations', label: 'Designations', path: '/designations', access: STAFF,
    phrases: ['designations', 'designation list'] },
  { id: 'employee-type', label: 'Employee Type', path: '/employee-type', access: STAFF,
    phrases: ['employee type', 'employee types', 'type of employee'] },
  { id: 'locations', label: 'Locations', path: '/locations', access: STAFF,
    phrases: ['locations', 'location list', 'offices'] },

  { id: 'attendance', label: 'Attendance', path: '/attendance', access: ALL,
    phrases: ['attendance', 'my attendance'] },
  { id: 'leaves', label: 'Leave', path: '/leaves', access: ALL,
    phrases: ['leave', 'leaves', 'my leaves', 'leave requests'] },
  { id: 'resignation', label: 'Resignation', path: '/resignations', access: ALL,
    phrases: ['resignation', 'resignations', 'my resignation'] },
  { id: 'tickets', label: 'Tickets', path: '/tickets', access: ALL,
    phrases: ['tickets', 'my tickets', 'support tickets'] },
  { id: 'ticket-setup', label: 'Ticket Setup', path: '/ticket-setup', access: STAFF,
    phrases: ['ticket setup', 'ticket settings'] },
  { id: 'profile', label: 'My Profile', path: '/profile', access: ALL,
    phrases: ['profile', 'my profile'] },

  { id: 'users', label: 'Users', path: '/admin/users', access: ADMIN,
    phrases: ['users', 'user management'] },
  { id: 'workflow-setup', label: 'Workflow Setup', path: '/admin/workflow-setup', access: ADMIN,
    phrases: ['workflow setup', 'approval workflow', 'workflow settings'] },

  { id: 'hiring', label: 'Hiring Dashboard', path: '/hiring', access: { hiring: 'staff' },
    phrases: ['hiring', 'hiring dashboard', 'recruitment'] },
  { id: 'requisitions', label: 'Requisitions', path: '/hiring/requisitions', access: { hiring: 'requisitions' },
    phrases: ['requisitions', 'job requisitions', 'requisition list'] },
  { id: 'candidates', label: 'Candidates', path: '/hiring/candidates', access: { hiring: 'staff' },
    phrases: ['candidates', 'candidate list'] },
  { id: 'offers', label: 'Offers', path: '/hiring/offers', access: { hiring: 'staff' },
    phrases: ['offers', 'job offers', 'offer list'] },
  { id: 'interviews', label: 'My Interviews', path: '/hiring/interviews', access: { hiring: 'all' },
    phrases: ['interviews', 'my interviews', 'interview list'] },
  { id: 'hiring-approvals', label: 'Hiring Approvals', path: '/hiring/approvals', access: { hiring: 'approvals' },
    phrases: ['hiring approvals', 'pending hiring approvals'] },

  { id: 'help', type: 'help', label: 'Help', access: ALL,
    phrases: ['help', 'what can i say', 'what can you do', 'commands', 'voice commands'] },
  { id: 'back', type: 'back', label: 'Go back', access: ALL,
    phrases: ['back', 'go back', 'previous page'] },
];

// ---- Normalisation -----------------------------------------------------------------------
// Words that carry no meaning for navigation. NOTE: 'all' is deliberately NOT here
// ('all employees' and 'employees' are different screens). 'hey' / 'rat' are ignored so that
// someone who says "Hey Rat, show all employees" still works - but there is NO wake word: the
// microphone is only ever opened by pressing the button.
const FILLER = new Set([
  'hey', 'hi', 'hello', 'ok', 'okay', 'rat', 'rap',
  'please', 'kindly', 'can', 'could', 'would', 'you', 'me', 'my', 'i', 'we', 'want', 'to', 'like', 'need',
  'show', 'open', 'go', 'take', 'navigate', 'display', 'see', 'view', 'list',
  'the', 'a', 'an', 'page', 'screen', 'tab', 'of', 'for', 'in', 'on',
]);

// 'employees' -> 'employee', 'leaves' -> 'leave'. Applied to BOTH what was said and the registry
// phrases, so they always meet in the middle (the result does not need to be a real word).
function stem(word) {
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us')) {
    return word.slice(0, -1);
  }
  return word;
}

export function normalizeTokens(text) {
  const words = String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ') // English-only for now (recognition language is en-IN)
    .split(/\s+/)
    .filter(Boolean);
  const tokens = [];
  for (const word of words) {
    if (!FILLER.has(word)) tokens.push(stem(word));
  }
  return tokens;
}

// ---- Matching ----------------------------------------------------------------------------
// If a sentence has more than this many words besides the command, it is treated as ordinary
// conversation, not a command. This is what stops background talk ("... the leaves were falling ...")
// from opening pages by accident.
export const MAX_EXTRA_WORDS = 2;

// Speech recognisers often get one letter wrong in a long word ("employes"). Words of 6+ letters
// may differ by one edit; shorter words must match exactly (otherwise 'offer'/'other' would clash).
function editDistance(a, b) {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d = Array.from({ length: rows }, (_, i) => [i, ...Array(cols - 1).fill(0)]);
  for (let j = 0; j < cols; j += 1) d[0][j] = j;
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
    }
  }
  return d[rows - 1][cols - 1];
}

// 0 = identical, 1 = one slip away (long words only), null = different.
function tokenDistance(a, b) {
  if (a === b) return 0;
  if (a.length < 6 || b.length < 6) return null;
  return editDistance(a, b) <= 1 ? 1 : null;
}

// Each slip costs a little, so an EXACT word always beats a near-miss. This matters because two real
// commands can be one letter apart ('designation' vs 'resignation'): saying either one must give that
// one, and typo tolerance may only help when nothing matches exactly.
const FUZZY_PENALTY = 3;

// How well do the spoken tokens match one phrase? 0 = not at all.
//   exactly the phrase              -> 100 + phrase length
//   phrase inside a longer sentence -> 50 + 10 * phrase length - extra words   (longer phrase wins)
//   minus FUZZY_PENALTY for every word that was only a near-miss
function scorePhrase(tokens, phrase) {
  const n = phrase.length;
  const m = tokens.length;
  if (n === 0 || m < n) return 0;
  const extra = m - n;
  if (extra > MAX_EXTRA_WORDS) return 0;
  let best = 0;
  for (let start = 0; start + n <= m; start += 1) {
    let slips = 0;
    let ok = true;
    for (let j = 0; j < n; j += 1) {
      const dist = tokenDistance(tokens[start + j], phrase[j]);
      if (dist === null) { ok = false; break; }
      slips += dist;
    }
    if (ok) {
      const base = extra === 0 ? 100 + n : 50 + n * 10 - extra;
      best = Math.max(best, base - slips * FUZZY_PENALTY);
    }
  }
  return best;
}

const PREPARED = COMMANDS.map((command) => ({
  command,
  phraseTokens: command.phrases.map(normalizeTokens),
}));

/**
 * Decide what ONE sentence means.
 * @returns {{status:'matched', command, heard:string}
 *          |{status:'ambiguous', options:Array, heard:string}
 *          |{status:'none', heard:string}}
 */
export function matchTranscript(text) {
  const heard = String(text ?? '');
  const tokens = normalizeTokens(heard);
  if (tokens.length === 0) return { status: 'none', heard };

  const ranked = [];
  for (const { command, phraseTokens } of PREPARED) {
    let best = 0;
    for (const phrase of phraseTokens) best = Math.max(best, scorePhrase(tokens, phrase));
    if (best > 0) ranked.push({ command, score: best });
  }
  ranked.sort((x, y) => y.score - x.score);

  if (ranked.length === 0) return { status: 'none', heard };
  if (ranked.length > 1 && ranked[0].score === ranked[1].score) {
    // Two different screens fit equally well: ask instead of guessing.
    return {
      status: 'ambiguous',
      options: ranked.filter((r) => r.score === ranked[0].score).map((r) => r.command),
      heard,
    };
  }
  return { status: 'matched', command: ranked[0].command, heard };
}

/**
 * The recogniser returns several alternatives for one utterance, best guess first.
 * Use the first alternative that matches a command; otherwise report the first "ambiguous"; else "none".
 */
export function matchBest(alternatives) {
  const list = (alternatives || []).filter((a) => typeof a === 'string' && a.trim());
  if (list.length === 0) return { status: 'none', heard: '' };
  let ambiguous = null;
  for (const alt of list) {
    const result = matchTranscript(alt);
    if (result.status === 'matched') return result;
    if (result.status === 'ambiguous' && !ambiguous) ambiguous = result;
  }
  return ambiguous || { status: 'none', heard: list[0] };
}

// ---- Access --------------------------------------------------------------------------------
export function needsHiringInfo(command) {
  return !!command.access && typeof command.access === 'object' && 'hiring' in command.access;
}

/**
 * @param ctx { hasAnyRole: (roles:string[]) => boolean, hiringMe: object|null }
 * @returns 'allowed' | 'denied' | 'unknown'   ('unknown' = needs GET /api/hiring/me first)
 */
export function evaluateAccess(command, ctx) {
  const rule = command.access;
  if (rule === 'all') return 'allowed';
  if (rule && Array.isArray(rule.roles)) return ctx.hasAnyRole(rule.roles) ? 'allowed' : 'denied';
  if (rule && rule.hiring) {
    if (!ctx.hiringMe) return 'unknown';
    return hiringVisible(rule.hiring, ctx.hiringMe) ? 'allowed' : 'denied';
  }
  return 'denied'; // unknown rule shape: fail closed
}

/** Commands this person may use, for the help list. 'unknown' (hiring info unavailable) is left out. */
export function listAvailable(ctx) {
  return COMMANDS
    .filter((c) => (c.type ?? 'navigate') === 'navigate')
    .filter((c) => evaluateAccess(c, ctx) === 'allowed')
    .map((c) => ({ id: c.id, label: c.label, say: c.phrases[0] }));
}

/**
 * Live suggestions while the user TYPES: the screens this person may open whose phrases START with
 * what has been typed ("emp" -> Employees, All Employees, Employee Type). Pure, like everything here.
 * Hiring commands appear only once GET /api/hiring/me is known ('unknown' access is left out).
 */
export function suggestCommands(text, ctx, limit = 5) {
  const typed = normalizeTokens(text);
  if (typed.length === 0) return [];
  const scored = [];
  PREPARED.forEach(({ command, phraseTokens }, order) => {
    if ((command.type ?? 'navigate') !== 'navigate') return;
    if (evaluateAccess(command, ctx) !== 'allowed') return;
    let best = 0;
    for (const phrase of phraseTokens) {
      const allTypedFit = typed.every((word) => phrase.some((token) => token.startsWith(word)));
      if (!allTypedFit) continue;
      const fromTheStart = typed.every((word, i) => phrase[i] !== undefined && phrase[i].startsWith(word));
      best = Math.max(best, (fromTheStart ? 100 : 50) - phrase.length); // shorter, earlier matches first
    }
    if (best > 0) scored.push({ command, best, order });
  });
  scored.sort((a, b) => b.best - a.best || a.order - b.order);
  return scored.slice(0, limit).map((entry) => entry.command);
}
