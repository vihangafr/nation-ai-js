# @vihangayt_npm/nation-ai.js

Unofficial [Nation AI](https://nation.ai/free-ai/) chat client for Node.js 18.17+. No API key, no login, no browser.

```bash
npm i @vihangayt_npm/nation-ai.js
```

```js
const nation = require('@vihangayt_npm/nation-ai.js');

// One question
console.log(await nation.ask('What is the capital of Japan?'));

// A chat that remembers
const chat = nation.createChat();
await chat.ask('My name is Sam.');
console.log(await chat.ask('What is my name?'));

const saved = chat.session;   // plain JSON, keep it private
chat.close();

// Continue it later
const again = nation.createChat({ session: saved });
```

## Functions

| Function | Returns |
| --- | --- |
| `ask(message, options)` | the reply to one question, in a new chat |
| `createChat(options)` | a chat with `ask(message)`, `session` and `close()` |

Options: `timeout` (ms, default 60000), `proxy` (HTTP proxy URL, default the `HTTPS_PROXY` variable), and `session` for `createChat`.

Always call `chat.close()` when you are done, or the process stays open.

Errors are `NationError` with a `code`: `BAD_INPUT`, `NETWORK`, `TIMEOUT`, `RATE_LIMITED`, `HTTP`, `BAD_RESPONSE`, `SESSION` or `CLOSED`.

## Command line

```bash
npx @vihangayt_npm/nation-ai.js ask "Tell me a joke"
```

```bash
npx @vihangayt_npm/nation-ai.js chat
```

## Notes

- Not made or supported by Nation AI. It uses the public chat on their page, so it can break when they change it.
- Messages are sent at least 3 seconds apart. Keep use light and respect Nation AI's terms.
- Messages go to Nation AI's servers. Do not send private information.
- A message is never sent twice. If a reply is lost, you get an error and can decide to ask again.

## Links

- GitHub: [vihangafr/nation-ai-js](https://github.com/vihangafr/nation-ai-js)
- Website: [vihangayt.com](https://vihangayt.com)

MIT licensed.
