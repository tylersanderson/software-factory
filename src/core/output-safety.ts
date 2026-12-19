/* eslint-disable no-control-regex -- sanitization intentionally matches terminal control characters. */
const ANSI_PATTERN = /\u001B\[[0-?]*[ -/]*[@-~]/g;
const OSC_PATTERN = /\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)/g;
const CONTROL_PATTERN =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\u200E\u200F]/g;
const TOKEN_PATTERNS: RegExp[] = [
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{16,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{16,}\b/g,
  /\bnpm_[A-Za-z0-9]{20,}\b/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bxox[a-z]-[A-Za-z0-9-]{10,}\b/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY(?: BLOCK)?-----/g,
];

export function sanitizeProcessOutput(value: string, maxLength = 4000): string {
  let sanitized = value
    .replace(OSC_PATTERN, "")
    .replace(ANSI_PATTERN, "")
    .replace(CONTROL_PATTERN, "");
  for (const pattern of TOKEN_PATTERNS) sanitized = sanitized.replace(pattern, "[redacted]");
  sanitized = sanitized.replace(
    /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{10,}/gi,
    (_match, prefix: string) => `${prefix}[redacted]`,
  );
  sanitized = sanitized.replace(
    /\b([A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|PRIVATE_KEY)[A-Za-z0-9_]*\s*[=:]\s*)([^\s]+)/gi,
    (_match, prefix: string) => `${prefix}[redacted]`,
  );
  if (sanitized.length > maxLength) {
    return `[truncated ${sanitized.length - maxLength} characters]\n${sanitized.slice(-maxLength)}`;
  }
  return sanitized;
}
