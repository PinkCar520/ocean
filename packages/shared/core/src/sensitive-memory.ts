/**
 * Sensitive-content guard for long-term memory (A5).
 *
 * Memory is written automatically by the main model and recalled into
 * future sessions, so credential-grade content must never enter it —
 * the same stance as the reference chat memory (sensitive topics are
 * not stored by default; Ocean has no sensitive-topic opt-in, so the
 * refusal is unconditional). This is a deterministic backstop behind
 * the tool description; it errs on the side of refusing credential-
 * grade content, while topic patterns stay narrowly first-person so
 * ordinary project facts about health/religion/politics still save.
 *
 * Returns a short reason when the text must not be stored, else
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
    // Sensitive topics (issue 5): health, religion, politics, race /
    // ethnicity and sexual orientation attributed to the user. Narrow
    // attribution shapes only — "the project is a health app" or "the
    // user researches religious history" must not be refused.
    reason: 'sensitive personal topic',
    pattern:
      /(?:用户|我|他|她)(?:患有|确诊|正在服用|长期服用|信仰|信奉|是.{0,6}教徒|支持.{0,8}党|投票给|是.{0,4}族人?|的性取向是|是同性恋|是异性恋|是双性恋)|(?:诊断为|确诊为).{0,12}(?:症|病|炎|癌|抑郁|焦虑)|\b(?:the user|i) (?:(?:has|have) (?:depression|anxiety|diabetes|cancer|hiv|aids|epilepsy|schizophrenia|bipolar disorder|a (?:mental health|medical) condition)|was diagnosed with|takes medication for|is a (?:muslim|christian|jewish|buddhist|hindu|atheist)|votes? for|supports the \w+ party|is (?:gay|lesbian|bisexual|straight))\b|\bdiagnosed with [a-z ]{2,30}(?:disorder|disease|cancer|diabetes|depression|anxiety)\b/i,
  },
  {
    // Mainland ID card: 17 digits + check digit/X. Long digit strings
    // of this shape are refused even if the checksum is not verified.
    reason: 'identity document number',
    pattern: /\b\d{17}[\dXx]\b/,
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

export function sensitiveMemoryReason(text: string): string | undefined {
  for (const { reason, pattern } of PATTERNS) {
    if (pattern.test(text)) return reason;
  }
  if (containsCardNumber(text)) return 'payment card number';
  return undefined;
}
