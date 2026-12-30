#!/usr/bin/env node
'use strict';
const readline = require('node:readline');
const nation = require('./index');

const HELP = `Usage:
  nationai ask <question>
  nationai chat`;

const [cmd, ...rest] = process.argv.slice(2);

async function chat() {
  const session = nation.createChat();
  const input = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'you> ' });
  try {
    console.log('Ctrl+D to leave.');
    input.prompt();
    for await (const line of input) {
      if (line.trim()) {
        try { console.log(`ai > ${await session.ask(line)}`); } catch (e) { console.error(`Error: ${e.message}`); }
      }
      input.prompt();
    }
  } finally {
    session.close();
  }
}

(async () => {
  if (cmd === 'ask' && rest.length) console.log(await nation.ask(rest.join(' ')));
  else if (cmd === 'chat') await chat();
  else {
    console.log(HELP);
    process.exitCode = cmd && cmd !== '--help' ? 1 : 0;
  }
})().catch((e) => { console.error(`Error: ${e.message}`); process.exitCode = 1; });
