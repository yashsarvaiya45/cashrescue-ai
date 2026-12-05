import { spawn } from 'node:child_process';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Isolated browser profile and loopback debugging only. No user browser profile,
// dependency download, certificate bypass, or protocol logging.
export async function openAccountBrowser({ origin, output }) {
  if (new URL(origin).hostname !== '127.0.0.1') throw new Error('Loopback browser origin required.');
  const executable = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  await access(executable);
  const profile = join(output, 'browser-profile');
  await mkdir(profile, { recursive: true });
  const child = spawn(executable, [
    '--headless', '--disable-gpu', '--no-first-run', '--hide-scrollbars', '--window-size=1440,1000',
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    '--user-data-dir=' + profile, 'about:blank',
  ], { windowsHide: true, stdio: 'ignore' });
  child.on('error', () => {});
  const delay = () => new Promise(resolve => setTimeout(resolve, 100));
  let socket;
  const pending = new Map();
  const apiRequests = [];
  let id = 0;
  function command(method, params = {}) {
    return new Promise((resolve, reject) => {
      const requestId = ++id;
      const timeout = setTimeout(() => { pending.delete(requestId); reject(new Error('Browser command timeout.')); }, 20_000);
      pending.set(requestId, { resolve, reject, timeout });
      socket.send(JSON.stringify({ id: requestId, method, params }));
    });
  }
  async function evaluate(expression) {
    const response = await command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (response.exceptionDetails) throw new Error('Browser evaluation failed.');
    return response.result.value;
  }
  async function waitFor(expression) {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (await evaluate(expression)) return;
      await delay();
    }
    throw new Error('Browser state did not become ready.');
  }
  async function close() {
    try { if (socket?.readyState === WebSocket.OPEN) await command('Browser.close'); }
    finally {
      for (const request of pending.values()) { clearTimeout(request.timeout); request.reject(new Error('Browser closed.')); }
      pending.clear(); socket?.close();
      if (child.exitCode === null) child.kill();
    }
  }
  try {
    let port;
    for (let attempt = 0; attempt < 100; attempt++) {
      try { port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; break; }
      catch { await delay(); }
    }
    if (!port || !/^\d+$/.test(port)) throw new Error('Browser startup failed.');
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('Browser connection failed.')); });
    socket.onclose = () => {
      for (const request of pending.values()) { clearTimeout(request.timeout); request.reject(new Error('Browser connection closed.')); }
      pending.clear();
    };
    socket.onmessage = event => {
      const message = JSON.parse(event.data), request = pending.get(message.id);
      if (message.method === 'Network.requestWillBeSent') {
        const url = new URL(message.params.request.url);
        if (url.origin === origin && url.pathname.startsWith('/api/')) apiRequests.push({ path: url.pathname, method: message.params.request.method });
      }
      if (!request) return;
      pending.delete(message.id); clearTimeout(request.timeout);
      if (message.error) request.reject(new Error('Browser command failed.'));
      else request.resolve(message.result);
    };
    await command('Page.enable'); await command('Network.enable');
    // Model one foreground browser window. Headless OS focus changes can
    // otherwise pause the protected React tree between mouse-down and mouse-up.
    await command('Emulation.setFocusEmulationEnabled', { enabled: true });
    await command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    async function goto(hash = '') {
      await command('Page.navigate', { url: origin + '/' + (hash ? '#' + hash : '') });
    }
    async function click(selector) {
      const point = await evaluate(`(() => { const element=document.querySelector(${JSON.stringify(selector)}); if(!element) return null; element.scrollIntoView({block:'center',behavior:'instant'}); const r=element.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
      if (!point) throw new Error('Browser control unavailable.');
      for (const type of ['mousePressed', 'mouseReleased']) await command('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    }
    async function fill(selector, value) {
      if (await evaluate(`document.querySelector(${JSON.stringify(selector)}).type === 'date'`)) {
        // Date inputs use the native calendar value, as browser automation
        // fill implementations do, then notify the ordinary React form.
        await evaluate(`(() => {const input=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
        return;
      }
      await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
      for (const type of ['keyDown', 'keyUp']) await command('Input.dispatchKeyEvent', { type, key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 });
      await command('Input.insertText', { text: value });
    }
    async function button(text) {
      const point = await evaluate(`(() => { const element=Array.from(document.querySelectorAll('button')).find(item=>item.textContent.trim()===${JSON.stringify(text)} && item.getClientRects().length); if(!element)return null; element.scrollIntoView({block:'center',behavior:'instant'}); const r=element.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
      if (!point) throw new Error('Browser button unavailable.');
      const target = await evaluate(`document.elementFromPoint(${point.x},${point.y})?.closest('button')?.textContent.trim()`);
      if (target !== text) throw new Error('Browser button is obscured.');
      await command('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
      for (const type of ['mousePressed', 'mouseReleased']) await command('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    }
    async function screenshot(name) {
      if (!/^[a-z0-9-]+$/.test(name)) throw new Error('Invalid screenshot label.');
      await evaluate('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))');
      const image = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const path = join(output, name + '.png');
      await writeFile(path, Buffer.from(image.data, 'base64')); return path;
    }
    // Fetches originate in the real browser session. Tokens remain in the
    // renderer and are never included in the returned result or logs.
    async function api(path, { method = 'GET', body, revision, csrf = true } = {}) {
      if (!/^[a-z0-9/?=&_.-]+$/i.test(path)) throw new Error('Invalid test API path.');
      return evaluate(`(async () => {
        const options=${JSON.stringify({ method, body, revision, csrf })};
        const headers={};
        if(options.csrf && options.method!=='GET') {
          const token=await fetch('/api/v1/auth/csrf',{credentials:'same-origin',cache:'no-store'}).then(r=>r.json());
          headers['X-CSRF-Token']=token.csrfToken;
        }
        if(options.revision) headers['X-Ledger-Revision']=options.revision;
        if(options.body!==undefined)headers['Content-Type']='application/json';
        const response=await fetch('/api/v1/'+${JSON.stringify(path)},{method:options.method,headers,credentials:'same-origin',cache:'no-store',body:options.body===undefined?undefined:JSON.stringify(options.body)});
        return {status:response.status,data:response.status===204?null:await response.json()};
      })()`);
    }
    return { goto, waitFor, click, fill, button, evaluate, screenshot, api, close,
      get diagnostics() { return apiRequests.slice(-15); },
      reload: () => command('Page.reload', { ignoreCache: true }),
      async sessionCookie() {
        const { cookies } = await command('Network.getCookies', { urls: [origin] });
        const cookie = cookies.find(item => item.name === 'cashrescue.sid.dev');
        if (!cookie?.httpOnly) throw new Error('Expected HttpOnly session cookie.');
        return cookie.name + '=' + cookie.value;
      },
    };
  } catch (error) { await close(); throw error; }
}
