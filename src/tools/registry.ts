import type { McpBridgeSettings } from "../types";
import { getFileIndex } from "../workspace/paths";
import {
	toolCloseFile,
	toolEditorInsert,
	toolGetActiveEditor,
	toolGetOpenFiles,
	toolGotoLine,
	toolListAcodeCommands,
	toolOpenFile,
	toolRunAcodeCommand,
	toolSaveFile,
	toolShowNotification,
} from "./editor";
import {
	type ToolContext,
	toolCopyPath,
	toolCreateDirectory,
	toolDeletePath,
	toolEditFile,
	toolFindFiles,
	toolListDirectory,
	toolMovePath,
	toolReadFile,
	toolSearchFiles,
	toolStatPath,
	toolWorkspaceInfo,
	toolWriteFile,
} from "./files";
import {
	getTerminalModule,
	ShellManager,
	toolTerminalList,
	toolTerminalOpen,
	toolTerminalWrite,
} from "./shell";

export class ToolRegistry {
	readonly shell: ShellManager;
	private readonly ctx: ToolContext;

	constructor(private getSettings: () => McpBridgeSettings) {
		this.shell = new ShellManager(() => this.getSettings().commandBackend);
		this.ctx = {
			confirmAction: async (title: string, message: string) => {
				if (!this.getSettings().confirmDestructive) return true;
				try {
					const confirmFn = acode.require("confirm") as Acode.Confirm;
					return Boolean(await confirmFn(title, message));
				} catch {
					return false;
				}
			},
			checkCapabilities: () => this.getCapabilities(),
		};
	}

	async getCapabilities() {
		const alpineInstalled = await this.shell.isAlpineInstalled();
		return {
			executor: this.shell.hasExecutor(),
			alpineInstalled,
			terminal: Boolean(getTerminalModule()),
			fileIndex: Boolean(getFileIndex()),
			allowShellCommands: this.getSettings().allowShellCommands,
		};
	}

	async dispatch(
		name: string,
		args: Record<string, unknown> = {},
	): Promise<unknown> {
		const allowShell = this.getSettings().allowShellCommands;

		switch (name) {
			case "workspace_info":
				return toolWorkspaceInfo(this.ctx);
			case "list_directory":
				return toolListDirectory(args);
			case "read_file":
				return toolReadFile(args);
			case "write_file":
				return toolWriteFile(args);
			case "edit_file":
				return toolEditFile(args);
			case "delete_path":
				return toolDeletePath(args, this.ctx);
			case "move_path":
				return toolMovePath(args);
			case "copy_path":
				return toolCopyPath(args);
			case "create_directory":
				return toolCreateDirectory(args);
			case "stat_path":
				return toolStatPath(args);
			case "search_files":
				return toolSearchFiles(args);
			case "find_files":
				return toolFindFiles(args);
			case "get_open_files":
				return toolGetOpenFiles();
			case "get_active_editor":
				return toolGetActiveEditor(args);
			case "open_file":
				return toolOpenFile(args);
			case "save_file":
				return toolSaveFile(args);
			case "close_file":
				return toolCloseFile(args);
			case "editor_insert":
				return toolEditorInsert(args);
			case "goto_line":
				return toolGotoLine(args);
			case "list_acode_commands":
				return toolListAcodeCommands(args);
			case "run_acode_command":
				return toolRunAcodeCommand(args);
			case "show_notification":
				return toolShowNotification(args);
			case "run_command":
				return this.shell.runCommand(args, this.ctx, allowShell);
			case "start_process":
				return this.shell.startProcess(args, this.ctx, allowShell);
			case "process_output":
				return this.shell.readProcessOutput(args);
			case "process_write":
				return this.shell.writeProcessInput(args);
			case "process_stop":
				return this.shell.stopProcess(args);
			case "process_list":
				return this.shell.listProcesses();
			case "terminal_list":
				return toolTerminalList();
			case "terminal_open":
				return toolTerminalOpen(args, this.ctx, allowShell);
			case "terminal_write":
				return toolTerminalWrite(args, this.ctx, allowShell);
			default:
				throw new Error(`Unknown MCP tool: ${name}`);
		}
	}

	async dispose(): Promise<void> {
		await this.shell.stopAll();
	}
}
