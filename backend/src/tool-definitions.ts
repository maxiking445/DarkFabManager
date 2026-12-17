// The fixed catalog of MCP tools. Data only, so that everything can import it.
// A new tool is one more entry; arbitrary installation is not supported.

/** Where the image build (docker/mcp/install.sh) puts the integrations. */
export const TOOLS_DIR = '/opt/darkfab-tools';

export type Tool = {
  id: string; server: string; name: string; description: string;
  /** Built in: served by this app and enabled by default. Others are opt-in. */
  builtIn: boolean;
  /** Stdio server installed in the image. Without it the tool is this app's own HTTP endpoint. */
  stdio?: {
    command: string;
    /** Files the image must contain. */
    requires: string[];
    /** Harmless tool call that proves the server works end to end. */
    smoke: { name: string; arguments: Record<string, unknown> };
    /** Long-running process the server talks to. It runs only while a provider is linked. */
    process?: { command: string; args: string[]; port: number };
  };
};

export const TOOL_CATALOG: readonly Tool[] = [{
  id: 'darkfab',
  server: 'darkfab-manager',
  name: 'DarkFab',
  description: 'Lets agents read and change projects, tickets, schedules, agents and roles of this app.',
  builtIn: true,
}, {
  id: 'blender',
  server: 'darkfab-blender',
  name: 'Blender',
  description: 'Lets agents inspect and script a headless Blender (ahujasid/blender-mcp). Viewport screenshots are not available.',
  builtIn: false,
  stdio: {
    command: `${TOOLS_DIR}/bin/blender-mcp`,
    requires: [`${TOOLS_DIR}/bin/blender-mcp`, `${TOOLS_DIR}/blender/blender`, `${TOOLS_DIR}/addon.py`],
    smoke: { name: 'get_scene_info', arguments: {} },
    process: { command: `${TOOLS_DIR}/blender/blender`, args: ['--background', '--factory-startup', '--python', `${TOOLS_DIR}/headless.py`], port: 9876 },
  },
}, {
  id: 'browser',
  server: 'darkfab-browser',
  name: 'Browser (Chromium)',
  description: 'Lets agents drive a headless Chromium (Microsoft Playwright MCP).',
  builtIn: false,
  stdio: {
    command: `${TOOLS_DIR}/bin/browser-mcp`,
    requires: [`${TOOLS_DIR}/bin/browser-mcp`, `${TOOLS_DIR}/chromium`],
    smoke: { name: 'browser_navigate', arguments: { url: 'about:blank' } },
  },
}];
export const findTool = (id: string) => TOOL_CATALOG.find(tool => tool.id === id);
