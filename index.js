'use strict';

const { WebSocket, ProxyAgent, fetch } = require('undici');

const PAGE = 'https://nation.ai/free-ai/';
// The chat widget that nation.ai embeds. Both ids are public and written in its page.
const WIDGET = {
  url: 'https://chatbox.botnation.ai',
  appKey: 'e9f7a4c2-2e1e-4f8d-bf68-a2d64a096819',
  websiteId: 'mi6aYtriOMtio0s2auZc6',
};
const USER_AGENT = 'nation-ai-js/1.0';
const MIN_INTERVAL_MS = 3000;
const CONNECT_TIMEOUT_MS = 15000;
const WELCOME_MS = 8000;
const SETTLE_MS = 1200;
const PING_MS = 25000;
const MAX_RECONNECTS = 4;

class NationError extends Error {
  constructor(message, { status, code, cause } = {}) {
    super(message, { cause });
    this.name = 'NationError';
    this.status = status;
    this.code = code;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let nextSlot = 0;
async function waitForSlot(interval) {
  const now = Date.now();
  const slot = Math.max(now, nextSlot);
  nextSlot = slot + interval;
  if (slot > now) await sleep(slot - now);
}

/** One conversation. Prompts go out by HTTP, and replies come back over a socket that stays open between prompts. */
class Chat {
  #session;
  #widget;
  #dispatcher;
  #timeout;
  #interval;
  #socket = null;
  #ids = null;
  #messages = [];
  #typing = false;
  #changedAt = 0;
  #queue = Promise.resolve();
  #closed = false;

  constructor({ session = null, timeout = 60000, proxy = process.env.HTTPS_PROXY || process.env.https_proxy, _widget = WIDGET, _interval = MIN_INTERVAL_MS } = {}) {
    if (session !== null && typeof session?.token !== 'string') throw new NationError('session must be a value saved from chat.session', { code: 'BAD_INPUT' });
    this.#session = session && { token: session.token, cookies: { ...session.cookies } };
    this.#timeout = timeout;
    this.#widget = _widget;
    this.#interval = _interval;
    this.#dispatcher = proxy ? new ProxyAgent(proxy) : undefined;
  }

  /** What is needed to continue this chat later. Plain JSON; keep it private. Null until the first reply. */
  get session() {
    return this.#session && { token: this.#session.token, cookies: { ...this.#session.cookies } };
  }

  /** Send a message and wait for the whole reply. Messages sent at the same time are answered in order. */
  ask(message) {
    const text = typeof message === 'string' ? message.trim() : '';
    if (!text) return Promise.reject(new NationError('Give a message to send', { code: 'BAD_INPUT' }));
    const answer = this.#queue.then(() => this.#ask(text));
    this.#queue = answer.catch(() => {});
    return answer;
  }

  /** Close the connection. The process cannot exit cleanly while a chat is open. */
  close() {
    this.#closed = true;
    this.#socket?.close();
    this.#socket = null;
    // Lets a request that is still running finish first.
    this.#dispatcher?.close().catch(() => {});
  }

  async #call(path, { method = 'GET', params, body, headers } = {}) {
    const cookie = Object.entries(this.#session?.cookies || {}).map(([k, v]) => `${k}=${v}`).join('; ');
    const query = params ? `?${new URLSearchParams(params)}` : '';
    let res;
    let raw;
    try {
      res = await fetch(this.#widget.url + path + query, {
        method,
        headers: {
          accept: 'application/json', 'user-agent': USER_AGENT, referer: PAGE,
          ...(body && { 'content-type': 'application/json' }), ...(cookie && { cookie }), ...headers,
        },
        body: body && JSON.stringify(body),
        dispatcher: this.#dispatcher,
        signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
      });
      raw = await res.text();
    } catch (cause) {
      const timedOut = cause.name === 'TimeoutError';
      throw new NationError(timedOut ? 'Nation AI did not answer in time' : 'Could not connect to Nation AI', { code: timedOut ? 'TIMEOUT' : 'NETWORK', cause });
    }
    if (res.status === 429) throw new NationError('Nation AI rate limit reached, try again later', { status: 429, code: 'RATE_LIMITED' });
    if (!res.ok) throw new NationError(`Nation AI answered HTTP ${res.status}`, { status: res.status, code: 'HTTP' });
    let data;
    try { data = JSON.parse(raw); } catch (cause) { throw new NationError('Nation AI returned an unexpected answer', { status: res.status, code: 'BAD_RESPONSE', cause }); }
    const cookies = Object.fromEntries(res.headers.getSetCookie().map((line) => /^([^=;]+)=([^;]*)/.exec(line)?.slice(1)).filter(Boolean));
    return { data, cookies };
  }

  async #open() {
    const { data, cookies } = await this.#call('/oauth/init', {
      method: 'POST',
      params: { appKey: this.#widget.appKey, website_id: this.#widget.websiteId },
      body: {
        pluginUser: { externalDatas: [], internalDatas: [{ name: 'BN_INT_URL', value: PAGE }], language: 'en' },
        userToken: this.#session?.token ?? null, lang: 'en', buttonTitle: 'Start', refererUrl: PAGE,
      },
    });
    const ids = { user: data.user?.id, discussion: data.discussion?.id, bot: data.bot?.id };
    if (!data.user_access_token || !ids.user || !ids.discussion || !ids.bot) throw new NationError('Nation AI did not open a chat', { code: 'BAD_RESPONSE' });
    this.#session = { token: data.user_access_token, cookies: { ...this.#session?.cookies, ...cookies } };
    await this.#connect(ids);
    // A new chat starts with a welcome message. Wait for it, or it could be taken for the reply.
    if (data.isNewDiscussion) {
      const deadline = Date.now() + WELCOME_MS;
      while (!this.#messages.length && Date.now() < deadline) await sleep(100);
    }
    this.#ids = ids;
  }

  #connect(ids) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`${this.#widget.url.replace(/^http/, 'ws')}/ws/websocket`, {
        dispatcher: this.#dispatcher, headers: { 'user-agent': USER_AGENT, origin: this.#widget.url },
      });
      let ping;
      const stop = (error) => {
        clearTimeout(timer);
        clearInterval(ping);
        if (this.#socket === socket) this.#socket = null;
        try { socket.close(); } catch { /* it never opened */ }
        reject(error);
      };
      const timer = setTimeout(() => stop(new NationError('Nation AI did not open its connection in time', { code: 'TIMEOUT' })), CONNECT_TIMEOUT_MS);
      socket.addEventListener('close', () => stop(new NationError('Nation AI closed the connection', { code: 'NETWORK' })));
      socket.addEventListener('error', () => stop(new NationError('Could not connect to Nation AI', { code: 'NETWORK' })));
      socket.addEventListener('message', ({ data }) => {
        let frame;
        try { frame = JSON.parse(data); } catch { return; }
        if (frame?.type === 'auth') {
          if (frame.required) socket.send(JSON.stringify({ type: 'auth', token: this.#session.token, userId: ids.user }));
          else if (!frame.datas?.success) stop(new NationError('Nation AI did not accept this chat session', { code: 'SESSION' }));
          else if (this.#closed) stop(new NationError('This chat is closed', { code: 'CLOSED' }));
          else {
            clearTimeout(timer);
            ping = setInterval(() => socket.send('"0x9"'), PING_MS); // the page's own keep-alive
            this.#socket = socket;
            resolve();
          }
        } else if (frame?.type === 'messenger') this.#receive(frame.datas);
      });
    });
  }

  #receive(event) {
    if (event?.sender_action) this.#typing = event.sender_action === 'typing_on';
    if (event?.message && !this.#messages.some((m) => m.message.mid === event.message.mid)) this.#messages.push(event);
    this.#changedAt = Date.now();
  }

  /** Connect again after a lost connection, waiting longer each time, and fetch what was missed. */
  async #reconnect() {
    for (let attempt = 1; ; attempt++) {
      await sleep(500 * 2 ** (attempt - 1));
      this.#checkOpen();
      try {
        await this.#connect(this.#ids);
        const { data } = await this.#call(`/api/talk/${this.#ids.discussion}/messages`, {
          params: { last_date: 'null', countPerPage: 25, page: 0 }, headers: { authorization: `Bearer ${this.#session.token}` },
        });
        (data?.result?.list || []).forEach((event) => this.#receive(event));
        this.#messages.sort((a, b) => a.timestamp - b.timestamp);
        this.#typing = false;
        return;
      } catch (error) {
        if (attempt >= MAX_RECONNECTS || !['NETWORK', 'TIMEOUT'].includes(error.code)) throw error;
      }
    }
  }

  #checkOpen() {
    if (this.#closed) throw new NationError('This chat is closed', { code: 'CLOSED' });
  }

  /** Bot messages after our own message `mid`. */
  #replies(mid) {
    const start = this.#messages.findIndex(({ message }) => message.mid === mid);
    return start < 0 ? [] : this.#messages.slice(start + 1).filter(({ sender }) => sender?.id === this.#ids.bot)
      .map(({ message }) => message.text?.trim() || message.attachment?.payload?.url).filter(Boolean);
  }

  async #ask(text) {
    this.#checkOpen();
    await waitForSlot(this.#interval);
    this.#checkOpen();
    if (!this.#ids) {
      // Nothing has been sent yet, so opening can safely be tried once more.
      await this.#open().catch(async (error) => {
        if (!['NETWORK', 'TIMEOUT'].includes(error.code) && !(error.status >= 500)) throw error;
        await sleep(1000);
        this.#checkOpen();
        return this.#open();
      });
    } else if (!this.#socket) await this.#reconnect();

    this.#messages = [];
    this.#typing = false;
    // Sent once and never repeated, so a message cannot arrive twice.
    const { data } = await this.#call('/api/messages/', {
      method: 'POST',
      body: { access_token: this.#session.token, recipient: { id: this.#ids.discussion }, message: { text, user_input: 'multiple' } },
    });
    if (!data?.message_id) throw new NationError('Nation AI did not accept the message', { code: 'BAD_RESPONSE' });

    const deadline = Date.now() + this.#timeout;
    while (Date.now() < deadline) {
      this.#checkOpen();
      if (!this.#socket) await this.#reconnect();
      const replies = this.#replies(data.message_id);
      // Done when the bot has answered, is not typing, and nothing new came for a moment.
      if (replies.length && !this.#typing && Date.now() - this.#changedAt >= SETTLE_MS) return replies.join('\n\n');
      await sleep(100);
    }
    throw new NationError(`Nation AI did not finish its reply within ${this.#timeout} ms`, { code: 'TIMEOUT' });
  }
}

/** Start a chat that remembers earlier messages, or continue a saved one with `{ session }`. */
const createChat = (options) => new Chat(options);

/** Ask one question in a new chat. */
async function ask(message, options) {
  const chat = createChat(options);
  try {
    return await chat.ask(message);
  } finally {
    chat.close();
  }
}

module.exports = { ask, createChat, NationError };
