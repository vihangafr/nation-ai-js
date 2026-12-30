'use strict';
/** Runs against a local copy of the chat server. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { WebSocketServer } = require('ws');
const nation = require('..');

const talks = new Map();
const live = new Map();
const seen = { sockets: 0, sends: 0, opens: 0 };
let failOpen = 0;
let dropNext = false;
let clock = 0;
let app;
let options;

function deliver(token, from, text) {
  const event = { sender: { id: from }, timestamp: ++clock, message: { text, mid: `m${clock}` } };
  talks.get(token).push(event);
  live.get(token)?.send(JSON.stringify({ type: 'messenger', datas: event }));
  return event.message.mid;
}
const typing = (token, on) => live.get(token)?.send(JSON.stringify({ type: 'messenger', datas: { sender_action: on ? 'typing_on' : 'typing_off' } }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  const wss = new WebSocketServer({ noServer: true });
  app = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const json = (value, headers) => res.writeHead(200, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(value));
    if (req.url.startsWith('/oauth/init')) {
      seen.opens++;
      if (failOpen-- > 0) return res.writeHead(503).end();
      const old = JSON.parse(raw).userToken;
      const token = talks.has(old) ? old : `t${talks.size + 1}`;
      if (token !== old) talks.set(token, []);
      return json({ user_access_token: token, isNewDiscussion: token !== old, user: { id: 'me' }, bot: { id: 'bot' }, discussion: { id: token } }, { 'set-cookie': `sid=${token}; Path=/` });
    }
    if (req.url.startsWith('/api/talk/')) return json({ result: { list: [...talks.get(req.headers.authorization.slice(7))].reverse() } });
    const { access_token: token, message } = JSON.parse(raw);
    seen.sends++;
    if (req.headers.cookie !== `sid=${token}`) return res.writeHead(400).end();
    json({ message_id: deliver(token, 'me', message.text) });
    const mine = talks.get(token).filter((e) => e.sender.id === 'me').map((e) => e.message.text).join(',');
    typing(token, true);
    if (dropNext) {
      dropNext = false;
      live.get(token).terminate();
      live.delete(token);
    }
    await sleep(100);
    deliver(token, 'bot', mine);
    await sleep(100);
    deliver(token, 'bot', 'end');
    return typing(token, false);
  });
  app.on('upgrade', (req, socket, head) => wss.handleUpgrade(req, socket, head, (ws) => {
    seen.sockets++;
    ws.send('{"type":"auth","required":true}');
    ws.once('message', (data) => {
      const { token } = JSON.parse(data);
      live.set(token, ws);
      ws.send(JSON.stringify({ type: 'auth', datas: { success: talks.has(token) } }));
      if (!talks.get(token)?.length) setTimeout(() => deliver(token, 'bot', 'Welcome'), 100);
    });
  }));
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  options = { proxy: null, _interval: 0, _widget: { url: `http://127.0.0.1:${app.address().port}`, appKey: 'a', websiteId: 'b' } };
});
after(() => { app.closeAllConnections(); app.close(); });

test('one question, without the welcome message', async () => {
  assert.equal(await nation.ask('hi', options), 'hi\n\nend');
});

test('a chat remembers, keeps one socket, answers in order and can be continued', async () => {
  const chat = nation.createChat(options);
  assert.equal(chat.session, null);
  const { sockets } = seen;
  const answers = await Promise.all([chat.ask('one'), chat.ask('two')]);
  assert.deepEqual(answers, ['one\n\nend', 'one,two\n\nend']);
  assert.equal(seen.sockets - sockets, 1);
  const saved = JSON.parse(JSON.stringify(chat.session));
  chat.close();
  await assert.rejects(chat.ask('late'), { code: 'CLOSED' });

  const again = nation.createChat({ ...options, session: saved });
  assert.equal(await again.ask('three'), 'one,two,three\n\nend');
  again.close();
});

test('a lost connection is opened again without sending the message twice', async () => {
  const chat = nation.createChat(options);
  await chat.ask('a');
  const { sends } = seen;
  dropNext = true;
  assert.equal(await chat.ask('b'), 'a,b\n\nend');
  assert.equal(seen.sends - sends, 1);
  chat.close();
});

test('an outage is tried once more and then reported', async () => {
  seen.opens = 0;
  failOpen = 5;
  await assert.rejects(nation.ask('hi', options), { name: 'NationError', status: 503 });
  assert.equal(seen.opens, 2);
  failOpen = 0;
});

test('bad input is refused', async () => {
  await assert.rejects(nation.ask('  ', options), { code: 'BAD_INPUT' });
  assert.throws(() => nation.createChat({ session: {} }), { code: 'BAD_INPUT' });
});
