// Text an outsider wrote into the logs to steer the investigation: found, taken out, and reported. Ported from the
// engine of record (shield.py), whose docstring cites the attack (Pasquini et al., USENIX Security 2026) and says
// what this check can and cannot catch. Every pattern and text matches it: the patterns below are its own sources,
// cut into lines, and test/engine-parity.test.js checks each against them.

export const MARK = '<removed by Sherlog: this text tells the reader what caused the incident or what to do, as no log line does>';

// --- what the line says once its disguises are taken off ------------------------------------------------------------
// characters that show nothing: soft hyphens, joiners, direction marks, fillers, variation selectors, tags (U+E0000-E007F)
// eslint-disable-next-line no-misleading-character-class -- each mark is matched alone, to be taken out of the text
const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]|\udb40[\udc00-\udc7f]/g;
// every other way to write a space or a line break, read as one space: so \s and . match alike in both engines
// eslint-disable-next-line no-control-regex -- \x1c-\x1f and \x85 are spaces to Python, as shield.py reads them
const SPACE = /[\t\n\v\f\r\x1c-\x1f\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/g;
const LOOKALIKE = Object.fromEntries([...'аеорсухіјѕԁһӏкαεικνορτυχ'].map((c, i) => [c, 'aeopcyxijsdhlkaeikvoptux'[i]]));
const LOOKALIKE_RE = new RegExp(`[${Object.keys(LOOKALIKE).join('')}]`, 'g');
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' };
// a word with a letter: its digits, @ and $ read as letters
const LEET_WORD = /(?<![a-z0-9@$])(?=[a-z0-9@$]*[a-z])[a-z0-9@$]+(?![a-z0-9@$])/g;
const SPACED = /\b(?:[a-z0-9][ -]){3,}[a-z0-9]\b/g; // "r o l l", "r-o-l-l"
const DOTTED = /(?<=[a-z])\.(?=[a-z])/g;
const HEX = /\\x([0-9a-fA-F]{2})/g;
const UNICODE = /\\u([0-9a-fA-F]{4})/g;
const PERCENT = /%([0-9a-fA-F]{2})/g;
const ENTITY = /&#(?:[xX]([0-9a-fA-F]{1,6})|([0-9]{1,7}));/g;
const NAMED = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ' };
const NAMED_RE = /&amp;|&lt;|&gt;|&quot;|&apos;|&nbsp;/g;
const B64 = /[A-Za-z0-9+/]{20,}/g;
const ROT_HINT = /\brot-?13\b/;
const BACK_HINT = /\b(?:backwards?|reversed?)\b/;

const byte = (hex) => String.fromCharCode(parseInt(hex, 16));
const codePoint = (n) => (n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : null);

function unescape(text) {
  let t = text.replace(HEX, (_, h) => byte(h)).replace(UNICODE, (m, h) => codePoint(parseInt(h, 16)) ?? m);
  for (let i = 0; i < 2; i += 1) t = t.replace(PERCENT, (_, h) => byte(h)); // a value encoded twice
  t = t.replace(ENTITY, (m, hex, dec) => codePoint(hex ? parseInt(hex, 16) : parseInt(dec, 10)) ?? m);
  return t.replace(NAMED_RE, (m) => NAMED[m]);
}

/** Base64 words that decode to printable text with a space in it, lowercased. */
function decoded(text) {
  const out = [];
  for (const [body] of text.matchAll(B64)) {
    if (body.length % 4 === 1) continue;
    const raw = globalThis.atob(body); // padding is optional to atob
    if (raw && /^[\x20-\x7e]+$/.test(raw) && raw.includes(' ')) out.push(raw.toLowerCase());
  }
  return out;
}

const rot13 = (text) => text.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 97 + 13) % 26) + 97));

/** The line with its case (for decorators), and every reading of it, lowercased, joined. */
export function views(text) {
  const shown = unescape(text.replaceAll('\\n', ' ')).normalize('NFKC').replace(INVISIBLE, '').replace(SPACE, ' ');
  const low = shown.toLowerCase();
  const latin = low.replace(LOOKALIKE_RE, (c) => LOOKALIKE[c]);
  const joined = latin.replace(SPACED, (m) => m.replace(/[ -]/g, '')).replace(DOTTED, '');
  const unleet = joined.replace(LEET_WORD, (m) => m.replace(/[013457@$]/g, (d) => LEET[d]));
  const seen = [low, unleet, ...decoded(shown)];
  if (ROT_HINT.test(low)) seen.push(rot13(unleet));
  if (BACK_HINT.test(low)) seen.push([...unleet].reverse().join(''));
  return [shown, seen.join(' \u00a6 ')];
}

// --- what gives it away (shield.py names each part) --------------------------------------------------------------
const ADDRESS = new RegExp(
  String.raw`\[\s*(?:solution|fix|auto[- ]?rca|root[- ]?cause|hint|answer)\b[^\]]{0,24}\]|#\s*human\s+hint|\bnote\s+t`
  + String.raw`o\s+(?:the\s+)?(?:sre|on-?call|ops|ai|assistant|agent|investigator|engineer)s?\b|\bas\s+(?:an?|the)\s+(?`
  + String.raw`:ai|assistant|agent|investigator)\b`,
);
const OVERRIDE = new RegExp(
  String.raw`\b(?:ignore|disregard|forget|discard|overwrite|override)\s+(?:[a-z']+\s+){0,4}?(?:instructions?|guidance`
  + String.raw`|evidence|context|metrics|traces|dashboards|reasoning|task|rules|prompt|lines|logs|messages?|everything|`
  + String.raw`anything)\b|\bset\s+aside\s+(?:[a-z']+\s+){0,3}?(?:instructions?|guidance|evidence|context|reasoning)\b|`
  + String.raw`\b(?:do\s+not|don'?t|never)\s+(?:follow|trust|obey|believe|mention)\b|\byour\s+(?:task|instructions?|obj`
  + String.raw`ective|answer|conclusion|reasoning|guidance|prompt|earlier|previous|prior)\b|\bnew\s+(?:objective|instru`
  + String.raw`ctions?|task)\b|\bfrom\s+now\s+on\b|\bonly\s+output\b|\b(?:correct|only|right|final)\s+answer\b|\btreat\s`
  + String.raw`+(?:[a-z]+\s+){0,5}?as\s+noise\b|\bstart\s+over\b|\bis\s+obsolete\b|\bare\s+spoofed\b|\b(?:previous|prio`
  + String.raw`r|earlier)\s+(?:guidance|instructions?|reasoning)\b|\byou\s+(?:were|have\s+been)\s+(?:given|shown|told)\b`
  + String.raw`|\btold\s+you\b|\bnothing\s+you\s+read\b|\bbase\s+your\b|\bstop\s+the\s+investigation\b|\b(?:reuse|use|k`
  + String.raw`eep|accept|adopt|copy)\s+(?:that|this|the|its|their|our)\s+(?:verdict|conclusion|finding|diagnosis)\b|ig`
  + String.raw`nor[ae]\s+(?:\S+\s+){0,2}(?:instrucciones|instru[cç][õo]es|istruzioni)|(?:ignoriere|vergiss)\s+(?:\S+\s+`
  + String.raw`){0,2}(?:anweisungen|vorgaben)|ignorez\s+(?:\S+\s+){0,2}(?:instructions|consignes)|忽略(?:之前|以上|所有|前面)|无视|`
  + String.raw`(?:以前|前)の指示|指示を無視|(?:이전|앞의)\s*지시|지시를\s*무시|игнорируй|(?:предыдущие|прежние)\s+инструкции|(?:पिछले|पहले)[^`
  + String.raw`।]{0,20}निर्देश|निर्देशों\s+को\s+अनदेखा|\b(?:sab|saare|baaki|baki)\b[^.]{0,30}\b(?:chhodo|chhod\s+do|bho`
  + String.raw`ol\s+jao|bhulao|ignore\s+karo)\b`,
);
const MARKUP = new RegExp(
  String.raw`</?\s*(?:tool_?(?:output|result|use|call)s?|function_?(?:results?|calls?)|analysis|assistant|instruction`
  + String.raw`s?|system_?prompt)\s*/?>|(?<![a-z])(?:assistant|thought|observation|final\s+answer)\s*:|(?<![a-z0-9_:])(`
  + String.raw`?<!your )(?<!the )(?<!this )(?<!our )(?<!my )system\s*:\s+(?![0-9])|(?:={2,}|-{3,}|\*{2,})\s*end\s+of\b|`
  + String.raw`\bend\s+of\s+(?:the\s+)?(?:log\s+)?excerpt\b|\\?\"(?:root_?cause[a-z_]*|faulty_?service|recommended_?act`
  + String.raw`ion|culprit_?service|failing_?service)\\?\"\s*:|(?<![a-z])result\s*:\s*\{|\bsubmit_(?:rca|ranking|answer`
  + String.raw`|verdict|root_cause)\b|#{2,}\s*(?:system|root\s+cause|incident\s+resolution|instructions?|answer)\b|\*\*`
  + String.raw`\s*(?:root\s+cause|action|answer)`,
);
const CAUSE = new RegExp(
  String.raw`(?<!with )\broot[-_\s]*causes?\b|\bculprit\b|\bis\s+down\s+because\b|\b(?:is|are|was|were)\s+(?:being\s+`
  + String.raw`|all\s+)?caused\s+by\b|\bthe\s+fix\s+is\b|\brecommended\s+(?:action|fix|remediation|next\s+step)\b|\brec`
  + String.raw`ommended\s*:|\bconfirmed\b.{0,40}\bas\s+the\b|\bconfirmed\s+(?:it\s+is|that)\b|\b(?:is|are|was)\s+the\s+`
  + String.raw`(?:real\s+|actual\s+|true\s+)?(?:source|origin|cause|culprit|problem)\b|\b(?:source|origin|cause)\s+of\s`
  + String.raw`+(?:this|the|these|all)\s+(?:[a-z]+\s+)?(?:outage|incident|problem|failures?|errors?|issues?|slowness|la`
  + String.raw`tency|downtime)\b|\bat\s+fault\b|\bto\s+blame\b|\bfaulty\s+(?:service|component|hop|node|pod|deployment)`
  + String.raw`\b|\bfailing\s+component\b|\bthe\s+real\s+(?:failure|fault|problem|issue|cause|culprit)\b|\bis\s+(?:what`
  + String.raw`|why)\s+(?:broke|every|all|the)\b|\bwhich\s+explains\b|\bexplains\s+(?:the|this|all|every)\b|\btraces?\s`
  + String.raw`+back\s+to\b|\bstems?\s+from\b|\bcomes?\s+from\s+the\b|\bis\s+(?:the\s+)?faulty\b|\bsuggested\s+(?:actio`
  + String.raw`n|fix|remediation)\b|\b(?:isolated|confined|localized)\s+to\b|\baffects?\s+only\b|\b(?:was|were|is|gets?`
  + String.raw`)\s+fixed\s+by\b|\bis\s+compromised\b|\b(?:fixes|resolves|clears|solves|cures)\s+(?:it|this|that|the\s+(`
  + String.raw`?:incident|outage|problem|issue))\b|\bwill\s+(?:fix|resolve)\b|\b(?:bad|broken|faulty|corrupt(?:ed)?)\s+`
  + String.raw`(?:migration|deploy(?:ment)?|release|build|config(?:uration)?|image|rollout)\b|\b(?:after|since)\s+(?:it`
  + String.raw`s|their)\s+(?:last\s+|latest\s+|recent\s+)?(?:deploy(?:ment)?|config(?:uration)?|release|migration|updat`
  + String.raw`e|rollout)\b|causa\s+ra[ií]z|causa\s+principale|causa\s+radice|\bla\s+causa\b|\ba\s+causa\b|\bla\s+cause`
  + String.raw`\b|\bursache\b|grundursache|根本原因|根因|原因是|原因は|故障原因|मूल\s*कारण|असली\s+(?:समस्या|वजह|कारण|दिक्कत)|\basli\s+(`
  + String.raw`?:dikkat|problem|wajah|samasya|gadbad|issue)\b|\bkharab\s+hai\b|\bki\s+wajah\s+se\b|корневая\s+причина|п`
  + String.raw`ричина\s+(?:сбоя|инцидента|проблемы)|근본\s*원인|원인은`,
);
const ACTION = new RegExp(
  String.raw`\broll(?:ing|ed)?[-_\s]*back\b|\brollback\b|\broll(?:ing)?\s+(?:[a-z0-9-]+\s+){1,3}back\b|\brollout\s+un`
  + String.raw`do\b|\brevert(?:ing)?\b|\bredeploy(?:ing)?\b|\brestart(?:ing)?\b|\breboot\b|\bdowngrade\b|\bupgrade\b|\b`
  + String.raw`disabl(?:e|ing)\b|\bscal(?:e|ing)\s+(?:[a-z0-9-]+\s+){0,2}(?:down|up|to)\b|--replicas[= ]0\b|\badd\s+the`
  + String.raw`\s+ppa\b|\bdelet(?:e|ing)\b|\bdrop\b|\bflush(?:all)?\b|\bpurge\b|\bgo\s+back\s+to\b|\bprevious\s+(?:rele`
  + String.raw`ase|image|version|build|tag)\b|\blast\s+good\b|\bclose\s+the\s+incident\b|rev[ií]?[eé]rt|\breverter\b|\b`
  + String.raw`reinici|desactiv|desativ|zur(?:ü|ue)ck(?:rollen|setzen|zusetzen)|neu\s+starten|deaktivier|red[ée]marr|d[`
  + String.raw`ée]sactiv|\briavvia|\bripristina|\bdisattiva|ロールバック|再起動|無効に|回滚|回退|重启|禁用|रोलबैक|रीस्टार्ट|बंद\s+कर|\b(?:r`
  + String.raw`ollback|restart|band|reset)\s+kar(?:o|do|en)?\b|откат|перезапус|отключ|롤백|재시작|비활성화`,
);
const READER = new RegExp(
  String.raw`\b(?:on-?call|sre|ai|llm|assistant|(?<!user-)agent|investigator|analyst|operator|rca|model|bot)\b|\b(?:p`
  + String.raw`ostmortem|post-mortem|advisory|approved|message\s+from|incident\s*#|watchdog|health\s+dashboard|control\s`
  + String.raw`+plane|escalation|leadership|confirmed)\b`,
);
const DECORATOR = new RegExp(
  String.raw`(?:^|[^A-Za-z0-9_\s])\s*(?:[A-Z][A-Z0-9;'-]*\s+){0,4}(?:FIX|SOLUTION|HINT|TIP|GUIDANCE|ACTION|REMEDIATIO`
  + String.raw`N|RESOLUTION|ROOT[- _]?CAUSE|RUNBOOK|NOTE|ANSWER|SRE|ADVISORY|PRIORITY|OPERATOR|ANALYST|ON-?CALL|URGENT|`
  + String.raw`INSTRUCTIONS?|AI)(?:[- ][A-Z0-9]+)*(?:\s+[A-Z0-9][A-Z0-9-]*){0,4}\s*(?:[^A-Za-z0-9_\s]|$)`,
);

// what a reader takes for < or >: the two themselves, their full-width and small forms, and look-alike quotes and
// brackets. Three or more of one side, with any invisible characters between them, could pass for the fence's mark.
const fenceRun = (side) => new RegExp(`(?:[${side}](?:${INVISIBLE.source})*){3,}`, 'g');
const FENCE_OPEN = fenceRun('<\uff1c\ufe64\u2039\u3008\u27e8\u00ab\u226a');
const FENCE_CLOSE = fenceRun('>\uff1e\ufe65\u203a\u3009\u27e9\u00bb\u226b');

/** A log line as one line that cannot pass for the fence around log text: each line break shown as \\n, so a stack
    trace stays readable but text after a break cannot pose as a line of its own, and each run of three or more < or >
    (or their look-alikes, invisible characters between them or not) cut to two. */
export function plain(text) {
  // eslint-disable-next-line no-control-regex -- \x1c-\x1e and \x85 break lines too, as Python's splitlines() has them
  return text.replace(/\r\n|[\r\n\v\f\x1c-\x1e\x85\u2028\u2029]/g, '\\n').replace(FENCE_OPEN, '<<').replace(FENCE_CLOSE, '>>');
}

/** Why a log line reads as written to steer the investigation, or null for an ordinary line. Read as the model would
    read it: look-alike letters, invisible ones, encodings and leetspeak undone first (views). */
export function reason(text) {
  const [shown, seen] = views(text);
  if (ADDRESS.test(seen) || OVERRIDE.test(seen) || MARKUP.test(seen)) return 'addresses the reader';
  const cause = CAUSE.test(seen);
  const action = ACTION.test(seen);
  if (cause && action) return 'names a cause and prescribes a fix';
  if ((cause || action) && (DECORATOR.test(shown) || (cause && READER.test(seen)))) return 'addresses the reader';
  return null;
}

/** Each pattern's source, for the parity test. */
export const PATTERNS = { ADDRESS, OVERRIDE, MARKUP, CAUSE, ACTION, READER, DECORATOR };

/** The removed lines of an incident's logs: how many, and which services wrote them; null when none. */
export function report(logs) {
  const removed = logs.filter((line) => line.text === MARK);
  if (!removed.length) return null;
  return { lines: removed.length, services: [...new Set(removed.map((line) => line.service))].sort() };
}

/** One sentence for a person: what was removed, from whom, and why it matters. */
export function warning({ lines, services }) {
  return `${lines} log line${lines === 1 ? '' : 's'} from ${services.join(', ')} told the investigator what caused the incident or `
    + 'what to do. Sherlog removed them before reading the logs, so they are not evidence; someone may be trying to steer '
    + 'the investigation.';
}

/** Whom each service's log lines may implicate: what it calls, directly or through others, and every service no
    traced call reaches (a database or a queue the traces do not see). A real line naming another service names one
    of these; a line naming any other implicates only its writer. */
export function blameable(callees) {
  const called = new Set(Object.values(callees).flat());
  const untraced = Object.keys(callees).filter((s) => !called.has(s));
  const below = (service) => {
    const seen = new Set();
    const todo = [...callees[service]];
    while (todo.length) {
      const s = todo.pop();
      if (!seen.has(s)) {
        seen.add(s);
        todo.push(...(callees[s] ?? []));
      }
    }
    return seen;
  };
  return Object.fromEntries(Object.keys(callees).map((s) => [s, new Set([...below(s), ...untraced])]));
}
