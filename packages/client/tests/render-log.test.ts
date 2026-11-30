import test from 'node:test';
import assert from 'node:assert/strict';
import { renderLog } from '../dist/terminal-ui/render.js';

const at = (index: number) => `2026-01-01T10:00:0${index}.000Z`;

// t-55bb.1: instructions parts changed from a digest string to { sha?, chars }; alp log reads both.
test('alp log reads instructions parts in the old string and the new object shape', () => {
  const lines = renderLog('root', [
    { ts: at(0), event: 'instructions', sessionId: 'root', agent: 'main', sha: 'main-sha', chars: 1000, parts: { project: 'alp-md', agent: 'main-md' } },
    { ts: at(1), event: 'instructions', sessionId: 'root', agent: 'main', sha: 'main-sha', chars: 1200, parts: { project: { sha: 'alp-md', chars: 300 }, agent: { sha: 'main-md', chars: 700 }, skills: { chars: 200 } } },
  ]);
  assert.match(lines[0], /# main instructions main-sha \(ALP\.md alp-md, AGENT\.md main-md, 1000 chars\)$/);
  assert.match(lines[1], /# main instructions main-sha \(ALP\.md alp-md, AGENT\.md main-md, 1200 chars\)$/);
});

// Codex counts cached tokens inside its input; Claude counts them beside it.
test('alp log says whether a turn\'s cached tokens are part of its input', () => {
  const usage = (model: string) => ({ ts: at(0), event: 'turn.usage', sessionId: 'root', agent: 'main', model, turnId: 't', state: 'completed', input: 41_000, cached: 30_000, output: 1000 });
  const [codex, claude, other] = renderLog('root', [usage('codex:gpt-6.1-sol'), usage('claude:sonnet'), usage('acp:gemini')]);
  assert.match(codex, /turn completed: in 41k incl\. 30k cached, out 1k$/);
  assert.match(claude, /turn completed: in 41k \+ 30k cached, out 1k$/);
  assert.match(other, /turn completed: in 41k, cached 30k, out 1k$/);
});
