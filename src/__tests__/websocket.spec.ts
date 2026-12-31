import { JupyterFrontEnd } from '@jupyterlab/application';
import { CommandRegistry } from '@lumino/commands';

import { ITool, MCPToolsWidget } from '../components/MCPToolsWidget';
import { MCPToolsWebSocket } from '../websocket';

/**
 * Minimal WebSocket stand-in that records what the extension sends.
 */
class FakeWebSocket {
  static readonly OPEN = 1;
  static last: FakeWebSocket;

  readyState = FakeWebSocket.OPEN;
  sent: any[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;

  constructor() {
    FakeWebSocket.last = this;
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
}

const flush = () => new Promise(resolve => setTimeout(resolve, 50));

describe('MCPToolsWebSocket', () => {
  const originalWebSocket = window.WebSocket;
  let commands: CommandRegistry;
  let executed: { id: string; args: any }[];
  let messages: { type: string; data: any }[];
  let executeLocal: (toolId: string, parameters: any) => void;

  beforeEach(async () => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    window.WebSocket = FakeWebSocket as any;

    executed = [];
    commands = new CommandRegistry();
    for (const id of [
      'console:create',
      'my_extension:do-thing',
      'my_extension:do_thing',
      'no_namespace'
    ]) {
      commands.addCommand(id, {
        execute: args => {
          executed.push({ id, args });
          return id;
        }
      });
    }

    let tools: ITool[] = [];
    messages = [];
    const widget = {
      setTools: (value: ITool[]) => {
        tools = value;
      },
      getTools: () => tools,
      addMessage: (direction: string, type: string, data: any) => {
        messages.push({ type, data });
      },
      setExecuteCallbackLocal: (callback: typeof executeLocal) => {
        executeLocal = callback;
      },
      setExecuteCallbackRemote: () => undefined
    } as unknown as MCPToolsWidget;

    new MCPToolsWebSocket(
      { commands } as unknown as JupyterFrontEnd,
      widget
    ).connect();
    FakeWebSocket.last.onopen!();
    await flush();
  });

  afterEach(() => {
    window.WebSocket = originalWebSocket;
    jest.restoreAllMocks();
  });

  const cases = [
    ['console_create', 'console:create'],
    ['my_extension_do-thing', 'my_extension:do-thing'],
    ['my_extension_do_thing', 'my_extension:do_thing'],
    ['no_namespace', 'no_namespace']
  ];

  it.each(cases)('registers %s for command %s', (toolId, commandId) => {
    const { type, tools } = FakeWebSocket.last.sent[0];
    expect(type).toBe('register_tools');
    expect(tools).toContainEqual(
      expect.objectContaining({ id: toolId, commandId })
    );
  });

  // The server resolves the tool ID and sends the original command ID.
  it.each(cases)('runs %s from the server as %s', async (_, commandId) => {
    FakeWebSocket.last.onmessage!({
      data: JSON.stringify({
        type: 'apply_tool',
        tool_id: commandId,
        parameters: { a: 1 },
        execution_id: 'test'
      })
    });
    await flush();

    expect(executed).toEqual([{ id: commandId, args: { a: 1 } }]);
    expect(FakeWebSocket.last.sent.pop()).toEqual({
      type: 'tool_result',
      tool_id: commandId,
      execution_id: 'test',
      success: true,
      result: commandId
    });
  });

  it.each(cases)('runs %s locally as %s', async (toolId, commandId) => {
    executeLocal(toolId, { a: 1 });
    await flush();

    expect(executed).toEqual([{ id: commandId, args: { a: 1 } }]);
    expect(messages.pop()).toEqual({
      type: 'local_execute',
      data: {
        tool_id: toolId,
        parameters: { a: 1 },
        result: commandId,
        success: true
      }
    });
  });

  it('reports an unknown command', async () => {
    FakeWebSocket.last.onmessage!({
      data: JSON.stringify({ type: 'apply_tool', tool_id: 'my_ext:missing' })
    });
    executeLocal('my_ext_missing', {});
    await flush();

    expect(executed).toEqual([]);
    expect(FakeWebSocket.last.sent.pop()).toMatchObject({
      success: false,
      error: 'Command not found: my_ext:missing'
    });
    expect(messages.pop()!.data).toMatchObject({
      success: false,
      error: 'Command not found: my_ext_missing'
    });
  });
});
