/**
 * The child gets an allowlisted environment, so a developer API key, proxy provider or
 * alternate base URL on the operator's machine can never redirect or bill a request.
 */
const ALLOWED = new Set([
  'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'HOME',
  'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA',
  'USERNAME', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS',
  'CODEX_HOME', 'CODEX_CA_CERTIFICATE', 'SSL_CERT_FILE', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY',
]);

export function childEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && ALLOWED.has(name.toUpperCase())) env[name] = value;
  }
  const root = source.SystemRoot ?? source.SYSTEMROOT;
  if (root) env.PATH = `${root}\\System32;${root}`;
  return env;
}
