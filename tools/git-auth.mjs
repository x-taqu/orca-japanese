// Shared helpers for passing a GitHub token to git without putting it on the command line.
// execFileSync embeds argv in error.message when a command fails, and that message ends up in
// Action logs and public Issues. The header therefore travels through git's environment config.
export function authHeader(token) {
  return 'AUTHORIZATION: basic ' + Buffer.from('x-access-token:' + token).toString('base64');
}

export function authEnv(token) {
  return {
    GIT_CONFIG_COUNT: '1',
    // Scope the header to github.com instead of every http remote.
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: authHeader(token),
  };
}

// Everything that may be remembered from the authentication, for ::add-mask:: and redaction.
export function secretValues(token) {
  if (!token) return [];
  const header = authHeader(token);
  return [...new Set([token, header, header.slice('AUTHORIZATION: basic '.length)])].filter(Boolean);
}

// `::add-mask::` is only meaningful inside GitHub Actions. On a normal terminal it would print
// the raw token and its Base64 form to stdout, so it is emitted only there.
export function maskCommands(token) {
  if (process.env.GITHUB_ACTIONS !== 'true') return [];
  return secretValues(token).map((value) => '::add-mask::' + value);
}

export function redactSecrets(text, secrets = []) {
  let out = String(text ?? '');
  for (const secret of [...secrets].filter(Boolean).sort((a, b) => b.length - a.length)) {
    out = out.split(secret).join('[REDACTED]');
  }
  return out
    .replace(/AUTHORIZATION:\s*basic\s+\S+/gi, 'AUTHORIZATION: basic [REDACTED]')
    .replace(/x-access-token:\S+/gi, 'x-access-token:[REDACTED]')
    .replace(/https?:\/\/[^\s/@]+:[^\s/@]+@/g, 'https://[REDACTED]@')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[REDACTED]');
}
