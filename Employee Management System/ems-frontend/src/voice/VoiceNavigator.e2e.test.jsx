// End-to-end test of the REAL hook + component, driven by a fake SpeechRecognition (no microphone needed).
//
// NOT run by `npm run test:voice` (that one is dependency-free). To run this one, add the dev packages once:
//     npm i -D vitest jsdom @testing-library/react @testing-library/dom
// and a vitest.config.js:
//     import { defineConfig } from 'vitest/config';
//     import react from '@vitejs/plugin-react';
//     export default defineConfig({ plugins: [react()], test: { environment: 'jsdom', include: ['src/**/*.e2e.test.jsx'] } });
// then:  npx vitest run
// It covers: opening a screen by voice, access denial, hiring access, help, unrelated speech, blocked microphone,
// silence, Esc, unmount (microphone released), the 8 s safety stop, unsupported browsers and auto-dismiss.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';

const navigateSpy = vi.fn();
let roles = ['ADMIN'];
let hiringMe = { staff: false, canRaiseRequisition: false, pendingApprovals: 0 };

vi.mock('react-router-dom', () => ({ useNavigate: () => navigateSpy }));
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ hasAnyRole: (needed) => needed.some((r) => roles.includes(r)) }),
}));
vi.mock('../api/hiring', () => ({ getHiringMe: vi.fn(async () => ({ data: hiringMe })) }));

let instances = [];
class FakeRecognition {
  constructor() { this.started = false; this.aborted = false; this.stopped = false; instances.push(this); }
  start() { this.started = true; queueMicrotask(() => this.onstart?.()); }
  stop() { this.stopped = true; queueMicrotask(() => this.onend?.()); }
  abort() { this.aborted = true; queueMicrotask(() => { this.onerror?.({ error: 'aborted' }); this.onend?.(); }); }
  // helpers used by the tests
  say(preview, finals) {
    if (preview) this.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: preview }], { isFinal: false })] });
    if (finals) {
      this.onresult({ resultIndex: 0, results: [Object.assign(finals.map((t) => ({ transcript: t })), { isFinal: true })] });
      this.onend();
    }
  }
}

async function load({ supported = true } = {}) {
  vi.resetModules();
  instances = [];
  delete window.SpeechRecognition; delete window.webkitSpeechRecognition;
  if (supported) window.webkitSpeechRecognition = FakeRecognition;
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  const mod = await import('../components/VoiceNavigator.jsx');
  return mod.default;
}
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const press = async () => { fireEvent.click(screen.getByRole('button')); await flush(); };

beforeEach(() => { navigateSpy.mockClear(); roles = ['ADMIN']; hiringMe = { staff: false, canRaiseRequisition: false, pendingApprovals: 0 }; });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('VoiceNavigator', () => {
  it('admin: "show all employees" opens All Employees', async () => {
    const V = await load(); render(<V />);
    await press();
    expect(screen.getByText('Listening…')).toBeTruthy();
    expect(instances[0].lang).toBe('en-IN');
    expect(instances[0].continuous).toBe(false);
    await act(async () => { instances[0].say('show all', null); });
    expect(screen.getByText('show all')).toBeTruthy();                       // live preview
    await act(async () => { instances[0].say(null, ['show all employees']); await Promise.resolve(); });
    await flush();
    expect(navigateSpy).toHaveBeenCalledWith('/all-employees');
    expect(screen.getByText('Opening All Employees')).toBeTruthy();
  });

  it('"Hey Rat, show all employees" also works (wake words ignored)', async () => {
    const V = await load(); render(<V />); await press();
    await act(async () => { instances[0].say(null, ['Hey Rat, show all employees']); }); await flush();
    expect(navigateSpy).toHaveBeenCalledWith('/all-employees');
  });

  it('a plain user is told no, and nothing opens', async () => {
    roles = ['USER'];
    const V = await load(); render(<V />); await press();
    await act(async () => { instances[0].say(null, ['all employees']); }); await flush();
    expect(navigateSpy).not.toHaveBeenCalled();
    expect(screen.getByText('You do not have access to All Employees.')).toBeTruthy();
  });

  it('a plain user can open their own leaves', async () => {
    roles = ['USER'];
    const V = await load(); render(<V />); await press();
    await act(async () => { instances[0].say(null, ['my leaves']); }); await flush();
    expect(navigateSpy).toHaveBeenCalledWith('/leaves');
  });

  it('uses the next alternative when the first is not a command', async () => {
    const V = await load(); render(<V />); await press();
    await act(async () => { instances[0].say(null, ['all and players', 'show departments']); }); await flush();
    expect(navigateSpy).toHaveBeenCalledWith('/departments');
  });

  it('hiring command: staff allowed, non-staff denied (checks /api/hiring/me)', async () => {
    roles = ['USER']; hiringMe = { staff: true, canRaiseRequisition: true, pendingApprovals: 0 };
    let V = await load(); render(<V />); await press();
    await act(async () => { instances[0].say(null, ['candidates']); }); await flush();
    expect(navigateSpy).toHaveBeenCalledWith('/hiring/candidates');
    cleanup(); navigateSpy.mockClear();

    hiringMe = { staff: false, canRaiseRequisition: false, pendingApprovals: 0 };
    V = await load(); render(<V />); await press();
    await act(async () => { instances[0].say(null, ['candidates']); }); await flush();
    expect(navigateSpy).not.toHaveBeenCalled();
    expect(screen.getByText('You do not have access to Candidates.')).toBeTruthy();
  });

  it('help lists only what this person may use', async () => {
    roles = ['USER'];
    const V = await load(); render(<V />); await press();
    await act(async () => { instances[0].say(null, ['help']); }); await flush();
    expect(screen.getByText('You can say')).toBeTruthy();
    expect(screen.getByText('Leave')).toBeTruthy();
    expect(screen.queryByText('All Employees')).toBeNull();
    expect(screen.queryByText('Users')).toBeNull();
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it('unrelated speech does nothing', async () => {
    const V = await load(); render(<V />); await press();
    await act(async () => { instances[0].say(null, ['what is the weather today']); }); await flush();
    expect(navigateSpy).not.toHaveBeenCalled();
    expect(screen.getByText('I did not understand that.')).toBeTruthy();
  });

  it('"approve everything" is not a command (voice never acts)', async () => {
    const V = await load(); render(<V />); await press();
    await act(async () => { instances[0].say(null, ['approve all requisitions and delete employees']); }); await flush();
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it('microphone blocked and silence give clear messages', async () => {
    let V = await load(); render(<V />); await press();
    await act(async () => { instances[0].onerror({ error: 'not-allowed' }); instances[0].onend(); }); await flush();
    expect(screen.getByText(/Microphone access is blocked/)).toBeTruthy();
    cleanup();

    V = await load(); render(<V />); await press();
    await act(async () => { instances[0].onerror({ error: 'no-speech' }); instances[0].onend(); }); await flush();
    expect(screen.getByText(/did not hear anything/)).toBeTruthy();
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it('pressing the mic again finishes; with no speech it reports silence', async () => {
    const V = await load(); render(<V />); await press();
    await press(); // second press = stop
    expect(instances[0].stopped).toBe(true);
    await flush();
    expect(screen.getByText(/did not hear anything/)).toBeTruthy();
  });

  it('Esc cancels: aborts the recogniser, closes the panel, navigates nowhere', async () => {
    const V = await load(); render(<V />); await press();
    fireEvent.keyDown(document, { key: 'Escape' }); await flush();
    expect(instances[0].aborted).toBe(true);
    expect(screen.queryByText('Listening…')).toBeNull();
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it('leaving the page (unmount) never leaves the microphone open', async () => {
    const V = await load(); const { unmount } = render(<V />); await press();
    unmount(); await flush();
    expect(instances[0].aborted).toBe(true);
  });

  it('safety timeout stops listening after 8 seconds', async () => {
    vi.useFakeTimers();
    const V = await load(); render(<V />);
    fireEvent.click(screen.getByRole('button')); await act(async () => { await Promise.resolve(); });
    expect(instances[0].stopped).toBe(false);
    await act(async () => { vi.advanceTimersByTime(8100); });
    expect(instances[0].stopped).toBe(true);
  });

  it('unsupported browser (e.g. Firefox): nothing is rendered', async () => {
    const V = await load({ supported: false }); const { container } = render(<V />);
    expect(container.innerHTML).toBe('');
  });

  it('success message disappears by itself after a few seconds', async () => {
    vi.useFakeTimers();
    const V = await load(); render(<V />);
    fireEvent.click(screen.getByRole('button')); await act(async () => { await Promise.resolve(); });
    await act(async () => { instances[0].say(null, ['dashboard']); await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByText('Opening Dashboard')).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(screen.getByText('Opening Dashboard')).toBeTruthy();   // still there at 3.0 s
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(screen.queryByText('Opening Dashboard')).toBeNull();   // gone after 3.5 s
  });
});
