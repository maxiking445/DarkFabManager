// Launch format of a project's finished application, shared by the setup form and the server.
export const launchFormats = [
  ['desktop', 'Desktop executable'],
  ['web', 'Web app'],
  ['cli', 'Command-line tool (CLI)'],
  ['other', 'Other'],
  ['undecided', 'Undecided'],
] as const;

export type LaunchFormat = (typeof launchFormats)[number][0];

export type Launch = {
  format: LaunchFormat;
  /** Requested operating system; null when none was specified. */
  platform: string | null;
  /** Requested CPU architecture; null when none was specified. */
  architecture: string | null;
  notes: string;
};

export type LaunchRuntime = { platform: string; architecture: string };

export function normalizeArchitecture(value: string) {
  const name = value.trim().toLowerCase();
  if (name === 'x64' || name === 'amd64') return 'x86_64';
  if (name === 'aarch64') return 'arm64';
  return name;
}

/** Explains in plain language why the requested target cannot be built here; '' when it can. */
export function launchLimitation(launch: Pick<Launch, 'format' | 'platform' | 'architecture'>, runtime: LaunchRuntime): string {
  if (launch.format === 'undecided') return '';
  const supported = runtime.platform === 'linux' && ['x86_64', 'arm64'].includes(runtime.architecture);
  if (!supported) {
    return `DarkFab can only build on Linux x86_64 or arm64. This installation runs on ${runtime.platform} ${runtime.architecture}, so no build target is supported here.`;
  }
  const platform = launch.platform || runtime.platform;
  const architecture = launch.architecture || runtime.architecture;
  if (platform === runtime.platform && architecture === runtime.architecture) return '';
  return `A build for ${platform} ${architecture} is not supported. DarkFab can only build for the system it runs on: Linux ${runtime.architecture}. Choose that target, or wait until ${platform} ${architecture} builds are available.`;
}
