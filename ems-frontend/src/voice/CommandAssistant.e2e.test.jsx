// End-to-end test of the REAL chat panel + speech hook, driven by a fake SpeechRecognition (no microphone needed).
//
// NOT run by `npm run test:voice` (that one is dependency-free). To run this one, add the dev packages once:
//     npm i -D vitest jsdom @testing-library/react @testing-library/dom
// and a vitest.config.js:
//     import { defineConfig } from 'vitest/config';
//     import react from '@vitejs/plugin-react';
//     export default defineConfig({ plugins: [react()], test: { environment: 'jsdom', include: ['src/**/*.e2e.test.jsx'] } });
// then:  npx vitest run
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';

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
  constructor() { this.stopped = false; this.aborted = false; instances.push(this); }
  start() { queueMicrotask(() => this.onstart?.()); }
  stop() { this.stopped = true; queueMicrotask(() => this.onend?.()); }
  abort() { this.aborted = true; queueMicrotask(() => { this.onerror?.({ error: 'aborted' }); this.onend?.(); }); }
  say(preview, finals) {
    if (preview) this.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: preview }], { isFinal: false })] });
    if (finals) {
      this.onresult({ resultIndex: 0, results: [Object.assign(finals.map((t) => ({ transcript: t })), { isFinal: true })] });
      this.onend();
    }
  }
}

async function load({ speech = true } = {}) {
  vi.resetModules();
  instances = [];
  delete window.SpeechRecognition; delete window.webkitSpeechRecognition;
  if (speech) window.webkitSpeechRecognition = FakeRecognition;
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  return (await import('../components/CommandAssistant.jsx')).default;
}

const flush = () => act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); });
const trigger = () => screen.getByRole('button', { name: 'Command assistant' });
const box = () => screen.getByLabelText('Command');
const openPanel = async () => { fireEvent.click(trigger()); await flush(); };
const type = (text) => fireEvent.change(box(), { target: { value: text } });
const send = async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); await flush(); };
const typeAndSend = async (text) => { type(text); await send(); };
const mic = () => screen.getByRole('button', { name: /Speak a command|Stop listening/ });
const startListening = async () => { fireEvent.click(mic()); await flush(); };
const say = async (finals, preview = null) => { await act(async () => { instances[0].say(preview, finals); }); await flush(); };

beforeEach(() => {
  navigateSpy.mockClear();
  roles = ['ADMIN'];
  hiringMe = { staff: false, canRaiseRequisition: false, pendingApprovals: 0 };
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('typing', () => {
  it('"all employees" opens All Employees and the conversation shows it', async () => {
    const V = await load(); render(<V />); await openPanel();
    await typeAndSend('all employees');
    expect(navigateSpy).toHaveBeenCalledWith('/all-employees');
    expect(screen.getByText('all employees')).toBeTruthy();                  // the user's bubble
    expect(screen.getByText('Opening All Employees.')).toBeTruthy();         // the reply
    expect(box().value).toBe('');                                           // input cleared
  });

  it('the panel gets out of the way shortly after opening a screen', async () => {
    vi.useFakeTimers();
    const V = await load(); render(<V />);
    fireEvent.click(trigger()); await flush();
    fireEvent.change(box(), { target: { value: 'dashboard' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' })); await flush();
    expect(screen.getByRole('dialog')).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('wake words and polite words are ignored', async () => {
    const V = await load(); render(<V />); await openPanel();
    await typeAndSend('Hey Rat, please show me all employees');
    expect(navigateSpy).toHaveBeenCalledWith('/all-employees');
  });

  it('Enter in the box sends (form submit)', async () => {
    const V = await load(); render(<V />); await openPanel();
    type('my leaves');
    fireEvent.submit(box().closest('form')); await flush();
    expect(navigateSpy).toHaveBeenCalledWith('/leaves');
  });

  it('an empty box sends nothing', async () => {
    const V = await load(); render(<V />); await openPanel();
    expect(screen.getByRole('button', { name: 'Send' }).disabled).toBe(true);
    fireEvent.submit(box().closest('form')); await flush();
    type('   ');
    fireEvent.submit(box().closest('form')); await flush();
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it('"go back" goes back', async () => {
    const V = await load(); render(<V />); await openPanel();
    await typeAndSend('go back');
    expect(navigateSpy).toHaveBeenCalledWith(-1);
  });
});

describe('suggestions and quick picks', () => {
  it('suggests screens while typing, and clicking one opens it', async () => {
    const V = await load(); render(<V />); await openPanel();
    type('emp'); await flush();
    const list = screen.getByRole('list', { name: 'Suggestions' });
    expect(list.textContent).toContain('Employees');
    expect(list.textContent).toContain('All Employees');
    expect(list.textContent).toContain('Employee Type');
    fireEvent.click(within(list).getByRole('button', { name: /All Employees/ })); await flush(); // the suggestion, not the greeting chip
    expect(navigateSpy).toHaveBeenCalledWith('/all-employees');
  });

  it('the greeting offers quick picks that open screens', async () => {
    const V = await load(); render(<V />); await openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' })); await flush();
    expect(navigateSpy).toHaveBeenCalledWith('/dashboard');
  });

  it('quick picks only include what this person may open', async () => {
    roles = ['USER'];
    const V = await load(); render(<V />); await openPanel();
    expect(screen.queryByRole('button', { name: 'All Employees' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Leave' })).toBeTruthy();
  });

  it('an unfinished word still gets helpful chips', async () => {
    const V = await load(); render(<V />); await openPanel();
    await typeAndSend('empl');
    expect(screen.getByText(/I can only open screens, so I did not understand “empl”/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Employees' }).pop()); await flush();
    expect(navigateSpy).toHaveBeenCalledWith('/employees');
  });
});

describe('what it refuses', () => {
  it('a plain user is told no, and nothing opens', async () => {
    roles = ['USER'];
    const V = await load(); render(<V />); await openPanel();
    await typeAndSend('all employees');
    expect(navigateSpy).not.toHaveBeenCalled();
    expect(screen.getByText('You do not have access to All Employees.')).toBeTruthy();
  });

  it('ordinary talk does nothing', async () => {
    const V = await load(); render(<V />); await openPanel();
    await typeAndSend('what is the weather today');
    expect(navigateSpy).not.toHaveBeenCalled();
    expect(screen.getByText(/did not understand/)).toBeTruthy();
  });

  it('action words do nothing: it can only open screens', async () => {
    const V = await load(); render(<V />); await openPanel();
    await typeAndSend('approve all requisitions and delete employees');
    expect(navigateSpy).not.toHaveBeenCalled();
    expect(screen.getByText('It only opens screens. It cannot answer questions or change data.')).toBeTruthy();
  });

  it('hiring screens: staff may, non-staff may not (checks /api/hiring/me)', async () => {
    roles = ['USER']; hiringMe = { staff: true, canRaiseRequisition: true, pendingApprovals: 0 };
    let V = await load(); render(<V />); await openPanel();
    await typeAndSend('candidates');
    expect(navigateSpy).toHaveBeenCalledWith('/hiring/candidates');
    cleanup(); navigateSpy.mockClear();

    hiringMe = { staff: false, canRaiseRequisition: false, pendingApprovals: 0 };
    V = await load(); render(<V />); await openPanel();
    await typeAndSend('candidates');
    expect(navigateSpy).not.toHaveBeenCalled();
    expect(screen.getByText('You do not have access to Candidates.')).toBeTruthy();
  });

  it('help lists only what this person may open', async () => {
    roles = ['USER'];
    const V = await load(); render(<V />); await openPanel();
    await typeAndSend('help');
    expect(screen.getByText(/Here is everything you can open/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Leave' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Users' })).toBeNull();
    expect(navigateSpy).not.toHaveBeenCalled();
  });
});

describe('speaking (the mic writes into the same box)', () => {
  it('shows live words in the box, then opens the screen', async () => {
    const V = await load(); render(<V />); await openPanel();
    await startListening();
    expect(instances[0].lang).toBe('en-IN');
    expect(instances[0].continuous).toBe(false);
    expect(box().placeholder).toMatch(/Listening/);
    await act(async () => { instances[0].say('show all', null); });
    expect(box().value).toBe('show all');                                    // live preview in the input
    await say(['show all employees']);
    expect(navigateSpy).toHaveBeenCalledWith('/all-employees');
    expect(screen.getByText('spoken')).toBeTruthy();
    expect(box().value).toBe('');
  });

  it('if it did not understand, the words stay in the box so the user can fix them', async () => {
    const V = await load(); render(<V />); await openPanel();
    await startListening();
    await say(['all emp']);
    expect(navigateSpy).not.toHaveBeenCalled();
    expect(box().value).toBe('all emp');                                     // restored for editing
    type('all employees'); await send();
    expect(navigateSpy).toHaveBeenCalledWith('/all-employees');
  });

  it('uses the next alternative when the first guess is not a command', async () => {
    const V = await load(); render(<V />); await openPanel();
    await startListening();
    await say(['all and players', 'show departments']);
    expect(navigateSpy).toHaveBeenCalledWith('/departments');
  });

  it('a blocked microphone is explained in the chat, and typing still works', async () => {
    const V = await load(); render(<V />); await openPanel();
    await startListening();
    await act(async () => { instances[0].onerror({ error: 'not-allowed' }); instances[0].onend(); }); await flush();
    expect(screen.getByText(/Microphone access is blocked.*You can still type/)).toBeTruthy();
    await typeAndSend('dashboard');
    expect(navigateSpy).toHaveBeenCalledWith('/dashboard');
  });

  it('silence gives a clear message', async () => {
    const V = await load(); render(<V />); await openPanel();
    await startListening();
    await act(async () => { instances[0].onerror({ error: 'no-speech' }); instances[0].onend(); }); await flush();
    expect(screen.getByText(/did not hear anything/)).toBeTruthy();
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it('pressing the mic again finishes listening', async () => {
    const V = await load(); render(<V />); await openPanel();
    await startListening();
    fireEvent.click(mic()); await flush();
    expect(instances[0].stopped).toBe(true);
  });

  it('safety timeout stops listening after 8 seconds', async () => {
    vi.useFakeTimers();
    const V = await load(); render(<V />);
    fireEvent.click(trigger()); await flush();
    fireEvent.click(mic()); await act(async () => { await Promise.resolve(); });
    expect(instances[0].stopped).toBe(false);
    await act(async () => { vi.advanceTimersByTime(8100); });
    expect(instances[0].stopped).toBe(true);
  });

  it('no speech support (e.g. Firefox): no mic button, but typing works', async () => {
    const V = await load({ speech: false }); render(<V />); await openPanel();
    expect(screen.queryByRole('button', { name: /Speak a command/ })).toBeNull();
    await typeAndSend('all employees');
    expect(navigateSpy).toHaveBeenCalledWith('/all-employees');
  });
});

describe('opening, closing and the microphone', () => {
  it('Ctrl+K opens the assistant and focuses the box', async () => {
    const V = await load(); render(<V />);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.keyDown(document, { key: 'k', ctrlKey: true }); await flush();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(document.activeElement).toBe(box());
  });

  it('Esc closes the panel', async () => {
    const V = await load(); render(<V />); await openPanel();
    fireEvent.keyDown(document, { key: 'Escape' }); await flush();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Esc while listening only stops the microphone; a second Esc closes', async () => {
    const V = await load(); render(<V />); await openPanel();
    await startListening();
    fireEvent.keyDown(document, { key: 'Escape' }); await flush();
    expect(instances[0].aborted).toBe(true);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(navigateSpy).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' }); await flush();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('clicking outside closes it', async () => {
    const V = await load(); render(<div><V /><p>elsewhere</p></div>); await openPanel();
    fireEvent.mouseDown(screen.getByText('elsewhere')); await flush();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closing while listening releases the microphone', async () => {
    const V = await load(); render(<V />); await openPanel();
    await startListening();
    fireEvent.click(screen.getByRole('button', { name: 'Close assistant' })); await flush();
    expect(instances[0].aborted).toBe(true);
  });

  it('leaving the page (unmount) never leaves the microphone open', async () => {
    const V = await load(); const { unmount } = render(<V />); await openPanel();
    await startListening();
    unmount(); await flush();
    expect(instances[0].aborted).toBe(true);
  });

  it('the conversation is still there when the panel is reopened', async () => {
    const V = await load(); render(<V />); await openPanel();
    await typeAndSend('my leaves');
    fireEvent.click(screen.getByRole('button', { name: 'Close assistant' })); await flush();
    expect(screen.queryByRole('dialog')).toBeNull();
    await openPanel();
    expect(screen.getByText('Opening Leave.')).toBeTruthy();
  });
});
