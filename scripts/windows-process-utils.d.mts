export interface WindowsExecutableResolution {
  executable: string;
  kind: "direct" | "batch" | "unsupported";
  extension: string;
}

export interface WindowsExecutableProbe {
  isFile?: (filePath: string) => boolean;
}

export interface CrossPlatformProcessOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  input?: string;
  timeout?: number;
}

export function resolveScriptWindowsExecutable(
  executable: string,
  cwd: string,
  env?: NodeJS.ProcessEnv,
  probe?: WindowsExecutableProbe,
): WindowsExecutableResolution | undefined;
export function quoteScriptWindowsBatchCommand(value: string): string;
export function quoteScriptWindowsBatchArgument(value: string): string;
export function windowsBatchCommandLine(executable: string, args: string[]): string;
export function runCrossPlatformProcess(
  command: string,
  args: string[],
  options?: CrossPlatformProcessOptions,
): string;
export function runNpmProcess(args: string[], options?: CrossPlatformProcessOptions): string;
