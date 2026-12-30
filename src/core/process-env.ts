const BASE_ENV_NAMES = new Set(
  [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TERM",
    "TMPDIR",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "LOCALAPPDATA",
    "PROGRAMDATA",
    "SYSTEMROOT",
    "SYSTEMDRIVE",
    "COMSPEC",
    "PATHEXT",
    "CI",
    "XDG_CACHE_HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "npm_config_cache",
  ].map((name) => name.toLowerCase()),
);

export function looksSensitiveEnvName(name: string): boolean {
  return /token|secret|password|credential|private[_-]?key|api[_-]?key|auth|cookie|session/i.test(
    name,
  );
}

const AGENT_CONNECTOR_ENV_NAMES = new Set(["ssh_auth_sock", "dbus_session_bus_address"]);

export function isAgentConnectorEnvName(name: string): boolean {
  return AGENT_CONNECTOR_ENV_NAMES.has(name.toLowerCase());
}

export function buildSetupEnvironment(
  passEnv: string[],
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  const explicit = new Set(passEnv);

  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (BASE_ENV_NAMES.has(key.toLowerCase()) || explicit.has(key)) env[key] = value;
  }
  return env;
}
