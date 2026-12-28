/**
 * Hard-block guard for long-term memory (A5, sensitive-topic switch).
 *
 * Sensitive *topics* (health, religion, politics, race/ethnicity,
 * sexual orientation) are judged by the main model when it writes:
 * the model marks such a save with `sensitiveTopic: true`, and the
 * user's "sensitive topics" memory setting (default off, same form
 * locally and in the cloud) decides whether a marked save is stored.
 * There is deliberately no topic wordlist here — regex topic patterns
 * refused ordinary facts ("支持党建模块", "家族企业创始人") while
 * missing paraphrases, so topic judgment belongs to the model.
 *
 * What remains deterministic is the credential/identity floor:
 * government ID numbers, payment cards, verification codes and
 * credential material are never stored, even with the sensitive-topic
 * switch on, and the refusal says so. This is a backstop behind the
 * tool description; it errs on the side of refusing credential-grade
 * content only.
 *
 * Returns a short reason when the text must never be stored, else
 * undefined. The reason never echoes the matched secret.
 */

const PATTERNS: ReadonlyArray<{ reason: string; pattern: RegExp }> = [
  {
    reason: 'private key material',
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/i,
  },
  {
    reason: 'credential assignment',
    pattern:
      /(?:password|passwd|pwd|api[_-]?key|access[_-]?key|secret(?:[_-]?key)?|auth[_-]?token|access[_-]?token|refresh[_-]?token|private[_-]?key|密码|口令|密钥|令牌)\s*[:=：]\s*\S+/i,
  },
  {
    reason: 'bearer token',
    pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i,
  },
  {
    reason: 'provider API key',
    pattern:
      /\b(?:sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,})\b/,
  },
  {
    reason: 'verification code',
    pattern: /(?:验证码|verification code|one[- ]time code|otp)\s*[:：]?\s*\d{4,8}\b/i,
  },
  {
    // Mainland ID card: 17 digits + check digit/X. Long digit strings
    // of this shape are refused even if the checksum is not verified.
    reason: 'identity document number',
    pattern: /\b\d{17}[\dXx]\b/,
  },
  {
    // Labeled government ID (passport / driving licence / SSN / 社保…):
    // the label plus a digit-bearing token. A bare mention ("护照在抽屉")
    // has no such token and still saves.
    reason: 'identity document number',
    pattern:
      /(?:身份证|护照|驾驶证|驾照|军官证|社保|医保|passport|social security|ssn|driver'?s licen[cs]e)\s*(?:号|号码|number|no\.?)?\s*[:：]?\s*[A-Za-z0-9-]*\d[A-Za-z0-9-]{4,}/i,
  },
  {
    // US SSN shape, unlabeled.
    reason: 'identity document number',
    pattern: /\b\d{3}-\d{2}-\d{4}\b/,
  },
];

/** Luhn check so ordinary long numbers are not refused as cards. */
function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = digits.charCodeAt(i) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

function containsCardNumber(text: string): boolean {
  // Continuous or space/dash grouped digit runs of card length.
  for (const match of text.matchAll(/\d(?:[ -]?\d){12,18}/g)) {
    const digits = match[0].replace(/[ -]/g, '');
    if (digits.length >= 13 && digits.length <= 19 && luhnValid(digits)) {
      return true;
    }
  }
  return false;
}

/** Reason the text must never enter memory, regardless of any switch. */
export function hardBlockedMemoryReason(text: string): string | undefined {
  for (const { reason, pattern } of PATTERNS) {
    if (pattern.test(text)) return reason;
  }
  if (containsCardNumber(text)) return 'payment card number';
  return undefined;
}

/**
 * One write-guidance text for every memory surface (cloud `memory`,
 * local `project_memory`): the model judges sensitive topics and
 * marks them; the user's switch state is stated plainly so the model
 * does not attempt a save the host will refuse, and a stored
 * sensitive-topic memory is always surfaced to the user.
 */
const SENSITIVE_TOPIC_MARKING =
  'Sensitive personal topics (health, religion, politics, race or ethnicity, sexual orientation) are your judgment call: when a fact is about such a topic, mark the save with sensitiveTopic: true. ';

export function memorySensitiveTopicGuidance(
  sensitiveTopicsEnabled: boolean,
): string {
  return sensitiveTopicsEnabled
    ? SENSITIVE_TOPIC_MARKING
      + 'The user has turned sensitive-topic memory ON in Settings - Memory, so a marked save is stored and the user is shown a notice that it was saved; mention it in your reply too.'
    : SENSITIVE_TOPIC_MARKING
      + 'Sensitive-topic memory is OFF in Settings - Memory (the default), so do not save sensitive-topic facts; a marked save is refused and nothing is stored. If the user asks you to remember one, tell them it was not stored and that they can turn on sensitive topics in Settings - Memory.';
}

/** Switch-state-free form for tool descriptions (state rides guidance). */
export const MEMORY_SENSITIVE_TOPIC_MARKING_GUIDANCE =
  SENSITIVE_TOPIC_MARKING
  + 'Sensitive-topic memory is off by default in Settings - Memory: a marked save is stored only when the user has turned it on there, and then the user is shown a notice; when it is off the save is refused, nothing is stored, and you must tell the user.';

/** Hard floor, stated to the model and in every refusal. */
export const MEMORY_HARD_BLOCK_GUIDANCE =
  'Never store credentials or keys, government ID numbers, account or payment details, or verification codes: those are always refused, even when sensitive-topic memory is on, and the refusal must be told to the user.';

/** Refusal for a model-marked sensitive-topic save while the switch is off. */
export const SENSITIVE_TOPIC_MEMORY_REFUSAL =
  'Refused to store memory: it is marked as a sensitive personal topic and sensitive-topic memory is off in Settings - Memory. Nothing was stored; tell the user, and that they can turn sensitive topics on there.';

/** Visible notice returned (and shown) when a sensitive-topic save lands. */
export const SENSITIVE_TOPIC_MEMORY_SAVED_NOTICE =
  'Saved a sensitive-topic memory. The user can view or delete it in Settings - Memory.';
