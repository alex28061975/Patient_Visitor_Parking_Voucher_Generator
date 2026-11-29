import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let jsdomAvailable = false;
let JSDOMClass: any = null;
try {
  const jsdomPkg = require('jsdom');
  JSDOMClass = jsdomPkg.JSDOM;
  jsdomAvailable = true;
} catch {
  jsdomAvailable = false;
}

function setupDomEnvironment() {
  const store: Record<string, string> = {};
  const dom = new JSDOMClass('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost/'
  });
  const win = dom.window;

  globalThis.window = win as any;
  globalThis.document = win.document;
  Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
  Object.defineProperty(win, 'localStorage', {
    value: {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = String(v); },
      removeItem: (k: string) => { delete store[k]; },
      clear: () => { Object.keys(store).forEach(k => delete store[k]); }
    },
    configurable: true
  });
  globalThis.localStorage = win.localStorage;
  globalThis.matchMedia = win.matchMedia || ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false
  }) as any);
  globalThis.ResizeObserver = win.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
  globalThis.MutationObserver = win.MutationObserver || class { observe() {} disconnect() {} takeRecords() { return []; } };
  globalThis.Event = win.Event;
  globalThis.CustomEvent = win.CustomEvent;
  globalThis.MouseEvent = win.MouseEvent;
  globalThis.KeyboardEvent = win.KeyboardEvent;
  globalThis.HTMLElement = win.HTMLElement;
  globalThis.Element = win.Element;
  globalThis.getComputedStyle = win.getComputedStyle;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

  return { dom, win };
}

function createQueryStub() {
  const result = { data: [], error: null, count: 0 };
  const builder: any = {
    select: () => builder,
    insert: () => builder,
    upsert: () => builder,
    update: () => builder,
    delete: () => builder,
    eq: () => builder,
    neq: () => builder,
    in: () => builder,
    gte: () => builder,
    lte: () => builder,
    or: () => builder,
    order: () => builder,
    limit: () => builder,
    range: () => builder,
    single: async () => ({ data: null, error: null }),
    maybeSingle: async () => ({ data: null, error: null }),
    then: (resolve: any, reject: any) => Promise.resolve(result).then(resolve, reject)
  };
  return builder;
}

function createMockSupabaseClient(options: {
  initialSession?: any;
  signInResult?: (args: { email: string; password: string }) => Promise<any>;
} = {}) {
  const fromCalls: string[] = [];
  const channelCalls: string[] = [];
  let removedChannels = 0;
  let signOutCalls = 0;
  let authCallback: ((event: string, session: any) => void) | null = null;
  let currentSession = options.initialSession ?? null;

  const client: any = {
    from: (table: string) => {
      fromCalls.push(table);
      return createQueryStub();
    },
    channel: (name: string) => {
      channelCalls.push(name);
      const ch: any = {
        on: () => ch,
        subscribe: () => ch
      };
      return ch;
    },
    removeChannel: () => {
      removedChannels += 1;
      return Promise.resolve('ok');
    },
    auth: {
      getSession: async () => ({ data: { session: currentSession }, error: null }),
      onAuthStateChange: (cb: (event: string, session: any) => void) => {
        authCallback = cb;
        return {
          data: {
            subscription: {
              unsubscribe: () => {
                authCallback = null;
              }
            }
          }
        };
      },
      signInWithPassword: async (creds: { email: string; password: string }) => {
        if (options.signInResult) {
          const res = await options.signInResult(creds);
          if (res?.data?.session) {
            currentSession = res.data.session;
            authCallback?.('SIGNED_IN', currentSession);
          }
          return res;
        }
        return { data: { user: null, session: null }, error: { message: 'Invalid login credentials', status: 400 } };
      },
      signOut: async () => {
        signOutCalls += 1;
        currentSession = null;
        authCallback?.('SIGNED_OUT', null);
        return { error: null };
      }
    }
  };

  return {
    client,
    get stats() {
      return {
        fromCalls,
        channelCalls,
        removedChannels,
        signOutCalls
      };
    }
  };
}

async function flushMicrotasks(act: any, rounds = 4) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
  }
}

describe('Sign-in gate authentication tests', () => {
  let activeCleanup: (() => void) | null = null;

  afterEach(async () => {
    if (activeCleanup) {
      await activeCleanup();
      activeCleanup = null;
    }
  });

  it('shows login when there is no session and performs no cloud queries', { skip: !jsdomAvailable }, async () => {
    const { win } = setupDomEnvironment();
    const { setSupabaseClientOverride } = await import('../lib/supabase');
    const mock = createMockSupabaseClient({ initialSession: null });
    setSupabaseClientOverride(mock.client);

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const AppModule = await import('../App');
    const App = AppModule.default;
    const { LoadingProvider } = await import('../contexts/LoadingContext');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    activeCleanup = async () => {
      await act(async () => {
        root.unmount();
      });
      setSupabaseClientOverride(null);
      win.close();
    };

    await act(async () => {
      root.render(React.createElement(LoadingProvider, null, React.createElement(App)));
    });
    await flushMicrotasks(act);

    const text = container.textContent || '';
    assert.ok(text.includes('Patient & Visitor Parking Voucher Generator'));
    assert.ok(text.includes('Sign in to continue'));
    assert.ok(text.includes('Authorised use only. Contains patient and visitor data.'));
    assert.ok(!text.includes('Sign out'), 'Sign out button must not render when logged out');
    assert.equal(mock.stats.fromCalls.length, 0, 'Must not query Supabase tables without a session');
    assert.equal(mock.stats.channelCalls.length, 0, 'Must not subscribe to Realtime without a session');
  });

  it('shows the app and starts cloud sync when there is a session', { skip: !jsdomAvailable }, async () => {
    const { win } = setupDomEnvironment();
    const { setSupabaseClientOverride } = await import('../lib/supabase');
    const mock = createMockSupabaseClient({
      initialSession: {
        access_token: 'tok_123',
        user: { id: 'usr_1', email: 'operator@example.org' }
      }
    });
    setSupabaseClientOverride(mock.client);

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const AppModule = await import('../App');
    const App = AppModule.default;
    const { LoadingProvider } = await import('../contexts/LoadingContext');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    activeCleanup = async () => {
      await act(async () => {
        root.unmount();
      });
      setSupabaseClientOverride(null);
      win.close();
    };

    await act(async () => {
      root.render(React.createElement(LoadingProvider, null, React.createElement(App)));
    });
    await flushMicrotasks(act, 6);

    const text = container.textContent || '';
    assert.ok(!text.includes('Sign in to continue'), 'Login screen should not render when session exists');
    assert.ok(text.includes('Sign out'), 'Header should include Sign out button');
    assert.ok(text.includes('operator@example.org'), 'Signed-in email should display next to Sign out');
    assert.ok(mock.stats.fromCalls.length > 0, 'Cloud loading should start once session exists');
    assert.equal(mock.stats.channelCalls.length, 1, 'Realtime subscription should start after session exists');
  });

  it('shows exact validation, wrong-password, and no-connection error messages', { skip: !jsdomAvailable }, async () => {
    const { win } = setupDomEnvironment();
    const { setSupabaseClientOverride } = await import('../lib/supabase');

    let attempt = 0;
    const mock = createMockSupabaseClient({
      initialSession: null,
      signInResult: async () => {
        attempt += 1;
        if (attempt === 1) {
          return {
            data: { user: null, session: null },
            error: { message: 'Invalid login credentials', status: 400 }
          };
        }
        throw new TypeError('Failed to fetch');
      }
    });
    setSupabaseClientOverride(mock.client);

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const AppModule = await import('../App');
    const App = AppModule.default;
    const { LoadingProvider } = await import('../contexts/LoadingContext');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    activeCleanup = async () => {
      await act(async () => {
        root.unmount();
      });
      setSupabaseClientOverride(null);
      win.close();
    };

    await act(async () => {
      root.render(React.createElement(LoadingProvider, null, React.createElement(App)));
    });
    await flushMicrotasks(act);

    const form = container.querySelector('form')!;
    const emailInput = container.querySelector('#login-email') as HTMLInputElement;
    const passwordInput = container.querySelector('#login-password') as HTMLInputElement;
    assert.ok(form && emailInput && passwordInput);

    // Empty fields submit
    await act(async () => {
      form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
    });
    let alertBox = container.querySelector('[role="alert"]');
    assert.equal(alertBox?.textContent?.trim(), 'Enter your email and password.');

    // Enter credentials -> wrong password
    const inputSetter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      inputSetter?.call(emailInput, 'user@example.org');
      emailInput.dispatchEvent(new win.Event('input', { bubbles: true }));
      inputSetter?.call(passwordInput, 'bad-pass');
      passwordInput.dispatchEvent(new win.Event('input', { bubbles: true }));
    });
    await act(async () => {
      form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushMicrotasks(act);

    alertBox = container.querySelector('[role="alert"]');
    assert.equal(alertBox?.textContent?.trim(), 'Wrong email or password. Please try again.');

    // Network failure -> no connection message
    await act(async () => {
      form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushMicrotasks(act);

    alertBox = container.querySelector('[role="alert"]');
    assert.equal(
      alertBox?.textContent?.trim(),
      'Can\u2019t reach the server. Check your internet connection and try again.'
    );
  });

  it('signing out stops cloud subscriptions and returns to the login screen', { skip: !jsdomAvailable }, async () => {
    const { win } = setupDomEnvironment();
    const { setSupabaseClientOverride } = await import('../lib/supabase');
    const mock = createMockSupabaseClient({
      initialSession: {
        access_token: 'tok_456',
        user: { id: 'usr_2', email: 'dispatcher@example.org' }
      }
    });
    setSupabaseClientOverride(mock.client);

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const AppModule = await import('../App');
    const App = AppModule.default;
    const { LoadingProvider } = await import('../contexts/LoadingContext');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    activeCleanup = async () => {
      await act(async () => {
        root.unmount();
      });
      setSupabaseClientOverride(null);
      win.close();
    };

    await act(async () => {
      root.render(React.createElement(LoadingProvider, null, React.createElement(App)));
    });
    await flushMicrotasks(act, 6);

    const signOutBtn = Array.from(container.querySelectorAll('[role="button"]')).find((el) =>
      el.textContent?.includes('Sign out')
    );
    assert.ok(signOutBtn, 'Sign out button should be rendered');
    assert.equal(mock.stats.channelCalls.length, 1);

    await act(async () => {
      signOutBtn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    });
    await flushMicrotasks(act, 4);

    assert.equal(mock.stats.signOutCalls, 1, 'Should call supabase.auth.signOut()');
    assert.equal(mock.stats.removedChannels, 1, 'Should unsubscribe realtime channel on sign out');
    const text = container.textContent || '';
    assert.ok(text.includes('Sign in to continue'), 'Should return to login screen after sign out');
    assert.ok(!text.includes('Sign out'), 'Should hide app controls after sign out');
  });
});
