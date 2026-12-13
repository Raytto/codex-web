import { randomUUID } from 'node:crypto';
import { choiceQuestions, type ChoiceQuestion } from '../remote-worker/src/conversation-choices.js';
import { engineForModel } from './agent-engine.js';
import type { AppDatabase, ConversationRow, MessageRow, StoredAgentSelection } from './db.js';

type Question = Pick<ChoiceQuestion, 'title' | 'options'>;
type Stage = { detail?: string; finalChoiceEligible?: boolean; questions?: unknown; finalQuestions?: unknown };
const statusBadge = /^\[([^\]\n]+)\]\(#pp-status-(?:pending|success|failure)\)[ \t]*/;
const excludedContext = /(?:举例|示例|例如|原话|引用|之前问|此前问|已选择|已选定|无需回复|不必回复|不用回复|无需选择|我会自行|for example|already (?:answered|selected))/i;
const choicePrompt = /^(?:请(?:你|您)?(?:先|直接)?(?:回复|选择|选|决定|确认)|(?:你|您)(?:是否|想|希望|要|会|更|决定|选|打算|愿意|倾向)|(?:二|三)选一|which\b|would you\b|do you (?:want|prefer)\b|please (?:choose|select|reply)\b|choose one\b)/i;

function plainLabel(text: string) {
  return /^\*\*([^*]+)\*\*$/.exec(text)?.[1] ?? text;
}

function markedAlternatives(text: string): string[] {
  const label = /^(?:“([^“”]+)”|「([^「」]+)」|"([^"]+)"|\*\*([^*]+)\*\*)/;
  const separator = /^\s*(?:[、，,]\s*(?:或者|还是|或|or\b)?|或者|还是|或|or\b)\s*/i;
  const options: string[] = [];
  let rest = text.trim().replace(/[？?。.!！]$/, '').trimEnd();
  while (rest && options.length < 64) {
    const match = label.exec(rest);
    if (!match) return [];
    options.push(match.slice(1).find(value => value !== undefined)!);
    rest = rest.slice(match[0].length);
    if (!rest) return options;
    const gap = separator.exec(rest);
    if (!gap) return [];
    rest = rest.slice(gap[0].length);
  }
  return [];
}

export function finalQuestionsFromText(content: string): Question[] {
  const body = content.trim().replace(statusBadge, '').trim();
  if (!body || body.length > 100_000 || /^(?:[ \t]*(?:`{3,}|~{3,}|>|<)| {4}\S)/m.test(body)) return [];
  const lines = body.split(/\r?\n/);
  const last = lines.at(-1)!.trim();
  const bullet = /^(?:[-*+] |\d+[.)] )/;
  // Parse only the concluding choice. Explanations, examples and earlier lists
  // cannot attach actions to a later paragraph reporting the actual result.
  if (bullet.test(last)) {
    let first = lines.length - 1;
    while (first > 0 && bullet.test(lines[first - 1])) first--;
    let q = first - 1;
    while (q >= 0 && !lines[q].trim()) q--;
    if (q < 0 || excludedContext.test(lines.slice(Math.max(0, q - 2), q + 1).join('\n'))) return [];
    const line = plainLabel(lines[q]);
    const title = line.replace(/([？?])\s*(?:请)?(?:直接)?(?:回复|选择)(?:其中)?(?:一项|一个|一种)(?:选项)?(?:即可)?[。.]?$/, '$1');
    const addressed = title.replace(/^[^。？?！!]{1,48}[，,]\s*(?=[你您])/, '');
    const options = lines.slice(first).map(line => plainLabel(line.replace(bullet, '')));
    if (/步骤|清单|多选|同时选择|select all|checklist|`/i.test(title) ||
      options.some(option => /^\[[ xX]\]|^\s|[<`]|\]\(/.test(option))) return [];
    const askToChoose = /^(?:请(?:你|您)?(?:先)?选(?:择)?|(?:二|三)选一|(?:please )?(?:choose|select) (?:one|an? option))/i.test(title);
    const asksWhich = choicePrompt.test(addressed) && /哪|还是|二选一|which|prefer|choose|\bor\b/i.test(title) && /[？?]$/.test(title);
    // A yes/no question can introduce supporting facts or a checklist. Treat
    // its list as choices only when both sides are actually offered as answers.
    const decision = /(?:是否|吗[？?]$|要不要|可否|do you approve)/i.test(title) && options.length === 2 &&
      options.some(o => /^(?:是(?:$|[，,。])|同意|批准|确认|接受|yes\b|approve\b)/i.test(o)) &&
      options.some(o => /^(?:否|不|驳回|暂不|拒绝|取消|no\b|reject\b|decline\b)/i.test(o));
    if (!askToChoose && !asksWhich && !decision) return [];
    return choiceQuestions([{ title, options }]);
  }
  if (excludedContext.test(lines.slice(-3).join('\n'))) return [];
  const instruction = /(?:^|[？?。！!]\s*)(?:请(?:你|您)?(?:直接|先)?(?:回复|选择|选)|(?:你|您)可以(?:回复|选择)|please (?:choose|select|reply))\s*[：:]?\s*/ig;
  const ask = [...last.matchAll(instruction)].at(-1);
  if (ask) {
    const labels = last.slice(ask.index! + ask[0].length);
    let options = markedAlternatives(labels);
    if (!options.length) {
      const pair = labels.trim().replace(/[。？.?!]$/, '').split(/\s*(?:或者|还是|或|\bor\b)\s*/i);
      if (pair.length === 2 && pair.every(o => /^[\p{L}\p{N}]{1,16}$/u.test(o))) options = pair;
    }
    const question = last.slice(0, ask.index! + 1).trim();
    if (options.length) return choiceQuestions([{ title: /[？?]$/.test(question) ? question : last, options }]);
  }
  if (choicePrompt.test(last) && /[？?]$/.test(last)) {
    const firstMark = last.search(/[“「"]|\*\*/);
    if (firstMark >= 0) {
      const options = markedAlternatives(last.slice(firstMark));
      if (options.length > 1) return choiceQuestions([{ title: last, options }]);
    }
  }
  const alternatives = /^(?:你|您)(?:选择|选|更倾向于|更喜欢)([^，。？！?、：:\n]{1,32})[，,]?还是([^，。？！?、：:\n]{1,32})[？?]$/.exec(last);
  if (!alternatives) return [];
  return choiceQuestions([{ title: last, options: [alternatives[1], alternatives[2]] }]);
}

// Compare the confirmed proposition, keeping the original labels for delivery.
function confirmsYesNo(question: Question, proposal: string, preamble: string, body: string, previewMatches: (kind: string, name: string) => boolean): boolean {
  const affirmative = question.options.map(label => /^(?:是的?|对|确认|同意)[，,：:]\s*(.+)$/u.exec(label)?.[1]?.trim()).filter(Boolean);
  if (affirmative.length !== 1) return false;
  const action = affirmative[0]!;
  const title = question.title.trim().replace(/\*\*([^*\n]+)\*\*/g, '$1');
  const native = /^([\s\S]*[。！!])?([^。！!？?\n]+)[？?]$/u.exec(title);
  if (!native) return false;
  const original = native[2].replace(/[吗么]$/, '');
  if (original === native[2] && !/(?:是否|是不是|要不要)/.test(original)) return false;
  if (!original.endsWith(action)) return false;
  // A parenthesized handle is an identity claim. Only discard that annotation
  // when the same name/handle pair was actually present in the native question.
  const annotated = /[（(]([A-Za-z0-9][A-Za-z0-9_.@-]{0,63})[）)]$/u.exec(proposal);
  if (annotated) {
    const recipient = /(?:给|交由|由|联系|委托|邀请)\s*([\p{L}\p{N}·_-]+)$/u.exec(action)?.[1];
    const context = title.replaceAll('（', '(').replaceAll('）', ')');
    if (!recipient) return false;
    const pair = context.indexOf(recipient + '(' + annotated[1] + ')');
    if (pair < 0 || (pair > 0 && !/(?:[^\p{L}\p{N}·_-]|查到|找到|搜到|指派给|交给|名为|是)$/u.test(context.slice(0, pair)))) return false;
    const claim = proposal.slice(0, annotated.index).trimEnd();
    if (!claim.endsWith(recipient)) return false;
    proposal = claim.slice(0, -recipient.length).trimEnd() + recipient;
  }
  if (!proposal.endsWith(action)) return false;
  const subject = (claim: string) => claim.slice(0, -action.length).trimEnd().replace(/(?:是不是|是否|要不要|是要|是|要)$/, '').trim();
  const previous = subject(original), current = subject(proposal);
  if (!previous) return false;
  const context = (native[1] ?? '').trim().replace(/[。！!]$/, '');
  const shared = preamble.replace(/[。！!]$/, '');
  // The final may repeat just the first clause of the original lookup.
  const sameContext = !!shared && (context === shared ||
    (context.startsWith(shared) && /^[，,；;。]/.test(context.slice(shared.length))));
  if (shared && !sameContext) return false;
  if (current && current !== previous) return false;
  // With an omitted subject, require both the lookup context and the subject
  // of the named preview. A matching recipient alone could concern another item.
  const scope = previous.replace(/^(?:这|本)(?:条|份|项|个|件|张|本)?/u, '');
  const preview = body.trim().split(/\n\s*\n/, 2)[1]?.trim();
  const namedPreview = /^([^。！？\n《]{1,64})《([^》\n]{1,160})》/u.exec(preview ?? '');
  if (!namedPreview) return !!current;
  const [, kind, name] = namedPreview;
  if (scope && scope !== kind && scope !== kind + '《' + name + '》') return false;
  const item = kind + '《' + name + '》';
  if (title.includes(kind + '《') ? !title.includes(item) : !previewMatches(kind, name)) return false;
  return !!current || (!!scope && sameContext);
}

// Recover a reformulated decision only when the result asks about the same
// subject and uses an actual option as its proposed action. A name shared by
// two questions, or the pending badge alone, cannot identify the decision.
function confirmsNativeOption(body: string, question: Question, previewMatches: (kind: string, name: string) => boolean): boolean {
  if (body.length > 24_000 || question.options.length !== 2 || /^(?:[ \t]*(?:`{3,}|~{3,}|>|<)| {4}\S)/m.test(body)) return false;
  const withdrawn = /撤[回销]|作废|取消|忽略|不再|改(?:问|为|成)|先搁置|(?:不用|无需|不需要|不必)(?:你|您)?(?:再)?(?:选|答|回复|确认)/;
  const resolved = /已(?:经)?(?:指派|分配|交给|选择|办结|建单|提交|处理|决定|解决|确认|完成|答复)|我会(?:继续|直接|自动)|自行(?:处理|决定)/;
  if (withdrawn.test(body) || resolved.test(body)) return false;
  const first = body.trim().split(/\n\s*\n/, 1)[0].replace(/\*\*([^*\n]+)\*\*/g, '$1');
  if (body.match(/[？?]/g)?.length !== 1 || !/[？?]/.test(first)) return false;
  const [before, after] = first.split(/[？?]/);
  const native = question.title.trim().match(/^([\s\S]*[。！!])?([^。！!？?\n]+?)(?:谁|哪(?:一?[位个种项份天版套本张])(?:[\p{L}\p{N}]{0,8})?)[？?]$/u);
  const cut = Math.max(before.lastIndexOf('。'), before.lastIndexOf('！'), before.lastIndexOf('!')) + 1;
  const preamble = before.slice(0, cut).trim();
  const ask = before.slice(cut).trim().replace(/^(?:请(?:你|您)?确认一下[，,：:]?\s*|请确认[，,：:]?\s*)/, '');
  const proposal = ask.replace(/(?:[，,]\s*(?:对吗|是吗|可以吗)|吗|么)$/, '');
  if (proposal === ask && !/(?:是否|是不是|要不要)/.test(ask)) return false;
  if (!native) return !after.trim() && confirmsYesNo(question, proposal, preamble, body, previewMatches);
  const candidates = question.options.filter(option => proposal.endsWith(option));
  if (candidates.length !== 1) return false;
  const option = candidates[0];
  const currentSubject = proposal.slice(0, -option.length).replace(/(?:是不是|是否|是要|要不要|是|要|应该|应当)$/, '');
  // Split at the action shared by the open question ("交给谁") and its
  // literal answer ("交给…"). Keep the specific target in the comparison.
  let action = option.slice(0, 16);
  while (action.length >= 2 && !native[2].endsWith(action)) action = action.slice(0, -1);
  if (action.length < 2 || action === option) return false;
  if (after.trim()) {
    const alternate = /^(?:如果|如若|若|倘若)(?:确实还|确实|仍然|还是|仍|实际)?(?:指的是|是|选)?[「“]?([\p{L}\p{N}·_-]{2,32})[」”]?[，,。]/u.exec(after.trim());
    const other = question.options.find(label => label !== option)!.split(/[，,。]/, 1)[0];
    const target = other.startsWith(action) ? other.slice(action.length) : other.replace(/^(?:仍然是|仍是|还是|选)/, '');
    if (!alternate || alternate[1] !== target) return false;
  }
  const previousSubject = native[2].slice(0, -action.length).replace(/(?:应该|应当|需要|要|应)$/, '').trim();
  if (!previousSubject || !currentSubject) return false;
  const context = native[1]?.trim();
  const sameContext = !!context && (preamble === context || preamble.replace(/^[A-Za-z0-9_-]{1,32}\s+/, '') === context);
  if ((preamble || (context && !after.trim())) && !sameContext) return false;
  if (currentSubject === previousSubject) return true;
  // A shortened demonstrative ("这条缺陷") needs corroboration from the
  // original context as well as the same classifier and subject type.
  const short = /^(这[条份项个件张本])([\p{Script=Han}]{2,6})$/u.exec(currentSubject);
  return !!short && sameContext && previousSubject.startsWith(short[1]) && previousSubject.endsWith(short[2]);
}

function feedback(db: AppDatabase, jobId: string) {
  return db.sqlite.prepare(`SELECT seq,payload,created_at FROM job_events WHERE job_id=? AND event_type='progress'
    AND json_extract(payload,'$.kind')='update' AND json_extract(payload,'$.label')='阶段反馈'
    ORDER BY seq DESC LIMIT 2`).all(jobId).map(row => ({ stage: JSON.parse(String(row.payload)) as Stage, seq: Number(row.seq), at: String(row.created_at) }));
}

export function currentFinalChoices(db: AppDatabase, conversation: ConversationRow) {
  if (!conversation.latest_reply_message_id || conversation.archived_at || conversation.deleted_at ||
    conversation.status !== 'idle' || conversation.external_status === 'running' || conversation.has_pending_work || conversation.active_wake_count ||
    conversation.workflow_state === 'queued' || conversation.workflow_state === 'closing') return null;
  const job = db.getLatestJobForConversation(conversation.id);
  if (job?.status !== 'completed' || engineForModel(job.agent_model) !== 'codex') return null;
  const message = db.sqlite.prepare(`SELECT id,role,content,created_at,final_choice_json FROM messages
    WHERE conversation_id=? AND is_internal=0 ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(conversation.id);
  if (message?.role !== 'assistant' || message.id !== conversation.latest_reply_message_id || String(message.created_at) < job.created_at) return null;
  const content = String(message.content).trim();
  const badge = statusBadge.exec(content);
  if (badge && ['处理中','已中断'].includes(badge[1])) return null;
  const done = db.sqlite.prepare("SELECT json_extract(payload,'$.messageId') AS id FROM job_events WHERE job_id=? AND event_type='done' ORDER BY seq DESC LIMIT 1").get(job.id);
  if (done?.id && done.id !== message.id) return null;
  if (db.getActiveJobForConversation(conversation.id) ||
    db.sqlite.prepare('SELECT 1 FROM pending_prompts WHERE conversation_id=? LIMIT 1').get(conversation.id)) return null;
  if (message.final_choice_json) {
    const binding = JSON.parse(String(message.final_choice_json));
    const questions = choiceQuestions([binding.question]);
    if (binding.jobId !== job.id || binding.state !== 'pending' || !questions.length) return null;
    return { jobId: job.id, messageId: String(message.id), questions };
  }
  const [last, prior] = feedback(db, job.id);
  const matching = last?.stage.detail?.trim() === content ? last.stage : null;
  // Older published jobs have no result ID in the done event. Their cached
  // final reply and job interval still identify plain text if the journal is absent.
  if ((!done?.id && !matching && (last || !job.message_id || String(message.created_at) > job.updated_at)) ||
    last?.stage.finalChoiceEligible === false ||
    (matching?.finalChoiceEligible === undefined && matching?.questions)) return null;
  let questions = choiceQuestions(matching?.finalQuestions);
  if (!questions.length) {
    const parsed = finalQuestionsFromText(content);
    questions = parsed;
    if (matching && prior && !excludedContext.test(content)) {
      // An async request lives only in the running panel unless the genuine
      // final reply repeats its question or explicitly offers the same choice.
      const finalBody = content.replace(statusBadge, '').trim();
      const restated = choiceQuestions(prior.stage.questions).filter(q =>
        finalBody === q.title || (parsed.length === 1 &&
          (finalBody.includes(q.title) || /^(?:请选择|请回复|please (?:choose|reply))/i.test(finalBody)) &&
          parsed[0].options.length === q.options.length && q.options.every((o, i) => o === parsed[0].options[i])));
      if (!restated.length && !parsed.length && done?.id === message.id && matching.finalChoiceEligible === true &&
        prior.stage.finalChoiceEligible === false && (!badge || ['待你确认','待你反馈'].includes(badge[1]))) {
        const native = choiceQuestions(prior.stage.questions);
        // An abbreviated subject with a named preview must refer to the
        // work item in this job. The final text cannot corroborate itself.
        const previewMatches = (kind: string, name: string) => {
          const evidence = db.sqlite.prepare(`SELECT
            EXISTS (SELECT 1 FROM messages WHERE id=? AND conversation_id=? AND role='user' AND instr(content,?)>0) AS requested,
            (SELECT json_extract(payload,'$.detail') FROM job_events WHERE job_id=? AND seq>? AND seq<? AND event_type='progress'
             AND json_extract(payload,'$.label')='本机处理步骤完成' ORDER BY seq DESC LIMIT 1) AS step`
          ).get(job.message_id ?? null, conversation.id, kind + '《' + name + '》', job.id, prior.seq, last.seq)!;
          if (evidence.requested) return true;
          const step = String(evidence.step ?? '');
          const index = step.indexOf(name);
          const word = /[\p{L}\p{N}_]/u;
          return index >= 0 && !word.test(step.charAt(index - 1)) && !word.test(step.charAt(index + name.length));
        };
        if (native.length === 1 && confirmsNativeOption(finalBody, native[0], previewMatches)) restated.push(native[0]);
      }
      if (restated.length) {
        const answered = db.sqlite.prepare("SELECT 1 FROM messages WHERE conversation_id=? AND role='user' AND is_internal=0 AND created_at>=? LIMIT 1").get(conversation.id, prior.at);
        questions = answered ? [] : restated;
      }
    }
  }
  if (!questions.length) return null;
  return { jobId: job.id, messageId: String(message.id), questions };
}

export class FinalChoiceExpired extends Error {}
export function sendFinalChoice(db: AppDatabase, conversation: ConversationRow, selection: StoredAgentSelection,
  input: { jobId?: unknown; messageId?: unknown; question?: unknown; option?: unknown }) {
  if (typeof input.jobId !== 'string' || typeof input.messageId !== 'string' || !Number.isSafeInteger(input.question) || typeof input.option !== 'string') throw new FinalChoiceExpired();
  const id = `choice-final-${input.jobId}-${input.messageId}`;
  const receipt = db.getMessage(id);
  if (receipt?.conversation_id === conversation.id && receipt.content === input.option) return { message: receipt, created: false };
  const message: MessageRow = { id, conversation_id: conversation.id, role: 'user', content: input.option, created_at: new Date().toISOString() };
  db.createJobWithMessageAndFiles(randomUUID(), message, [], selection, conversation.user_id, undefined, () => {
    const fresh = db.getConversationForUser(conversation.id, conversation.user_id);
    const source = fresh && currentFinalChoices(db, fresh);
    if (!source || source.jobId !== input.jobId || source.messageId !== input.messageId ||
      !source.questions[input.question as number]?.options.includes(message.content)) throw new FinalChoiceExpired();
  });
  return { message, created: true };
}
