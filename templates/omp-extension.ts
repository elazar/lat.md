import type { ExtensionAPI } from '@oh-my-pi/pi-coding-agent';

const PREVIEW_LINES = 4;

function collapsibleResult(
  result: { content: Array<{ type: string; text?: string }> },
  options: { expanded: boolean; isPartial: boolean },
) {
  const text =
    result.content?.[0]?.type === 'text'
      ? (result.content[0] as { type: 'text'; text: string }).text
      : '';
  if (!text) return { render: () => ['(empty)'] };
  if (options.isPartial) return { render: () => ['…'] };
  const lines = text.split('\n');
  if (lines.length <= PREVIEW_LINES) return { render: () => lines };
  const preview = lines.slice(0, PREVIEW_LINES).join('\n');
  const remaining = lines.length - PREVIEW_LINES;
  return {
    render: () => [preview, `… ${remaining} more lines`],
  };
}

/** Executable and prefix arguments, injected by `lat init`. */
const LAT = __LAT_INVOCATION__;
const SEARCH_TIMEOUT_MS = 120_000;

/**
 * Error thrown when a lat CLI invocation fails. Carries the CLI's own captured
 * stdout/stderr so handlers can surface real diagnostics instead of a generic failure.
 */
class LatCliError extends Error {
  readonly stdout: string;
  readonly stderr: string;

  constructor(message: string, stdout: string, stderr: string) {
    super(message);
    this.name = 'LatCliError';
    this.stdout = stdout;
    this.stderr = stderr;
  }
}

export default function (pi: ExtensionAPI) {
  // ── Tools ──────────────────────────────────────────────────────────

  /** Run a lat query through omp's extension API. Failures reject with the CLI's
   * own message, so a timeout or a rejected key is never reported as "no results". */
  async function query(args: string[], signal?: AbortSignal, timeout = 30_000): Promise<string> {
    const result = await pi.exec(LAT.command, [...LAT.args, ...args], {
      cwd: process.cwd(),
      signal,
      timeout,
    });
    if (signal?.aborted) throw new Error(`lat ${args[0]} was cancelled.`);
    if (result.code !== 0) {
      throw new LatCliError(result.stderr || result.stdout || `lat ${args[0]}`, result.stdout, result.stderr);
    }
    return result.stdout;
  }

  /** Run `lat check` synchronously enough for a lifecycle hook. */
  async function runCheck(): Promise<string> {
    const result = await pi.exec(LAT.command, [...LAT.args, 'check'], {
      cwd: process.cwd(),
      timeout: 30_000,
    });
    if (result.code !== 0) throw new LatCliError(result.stderr || 'lat check failed', result.stdout, result.stderr);
    return result.stdout;
  }

  pi.registerTool({
    name: 'lat_search',
    label: 'lat search',
    description: 'Semantic search across lat.md sections using embeddings',
    promptSnippet: 'Search lat.md documentation by meaning',
    promptGuidelines: [
      'Use before starting any task to find relevant design context',
      'Search results include section IDs you can pass to lat_section',
    ],
    parameters: pi.zod.object({
      query: pi.zod.string().describe('Search query in natural language'),
      limit: pi.zod.number().optional().default(5).describe('Max results (default 5)'),
    }),
    async execute(_id, params, signal) {
      const args = ['search', params.query];
      if (params.limit) args.push('--limit', String(params.limit));
      const output = await query(args, signal, SEARCH_TIMEOUT_MS);
      return { content: [{ type: 'text', text: output || 'No results found.' }] };
    },
    renderResult: collapsibleResult,
  });

  pi.registerTool({
    name: 'lat_section',
    label: 'lat section',
    description:
      'Show full content of a lat.md section with outgoing/incoming refs',
    promptSnippet: 'Read a specific lat.md section',
    parameters: pi.zod.object({
      query: pi.zod.string({
        description: 'Section ID or name (e.g. "cli#init", "Tests#User login")',
      }),
    }),
    async execute(_id, params, signal) {
      const output = await query(['section', params.query], signal);
      return {
        content: [{ type: 'text', text: output || 'Section not found.' }],
      };
    },
    renderResult: collapsibleResult,
  });

  pi.registerTool({
    name: 'lat_locate',
    label: 'lat locate',
    description:
      'Find a section by name (exact, subsection tail, or fuzzy match)',
    promptSnippet: 'Find a lat.md section by name',
    parameters: pi.zod.object({
      query: pi.zod.string().describe('Section name to locate'),
    }),
    async execute(_id, params, signal) {
      const output = await query(['locate', params.query], signal);
      return {
        content: [
          { type: 'text', text: output || 'No sections matching query.' },
        ],
      };
    },
    renderResult: collapsibleResult,
  });

  pi.registerTool({
    name: 'lat_check',
    label: 'lat check',
    description:
      "Run full lat.md validation. Returns errors or 'All checks passed'",
    promptSnippet: 'Run full lat.md validation',
    parameters: pi.zod.object({}),
    async execute() {
      try {
        const output = await runCheck();
        return { content: [{ type: 'text', text: output }] };
      } catch (err: unknown) {
        const e = err instanceof LatCliError ? err : null;
        return {
          content: [
            { type: 'text', text: e?.stdout || e?.stderr || 'Check failed' },
          ],
          isError: true,
        };
      }
    },
  });

  pi.registerTool({
    name: 'lat_expand',
    label: 'lat expand',
    description: 'Expand [[refs]] in text to resolved file locations and context',
    promptSnippet: 'Resolve [[wiki links]] in text',
    parameters: pi.zod.object({
      text: pi.zod.string({ description: 'Text containing [[refs]] to expand' }),
    }),
    async execute(_id, params, signal) {
      const output = await query(['expand', params.text], signal);
      return {
        content: [{ type: 'text', text: output || params.text }],
      };
    },
    renderResult: collapsibleResult,
  });

  pi.registerTool({
    name: 'lat_refs',
    label: 'lat refs',
    description: 'Find what references a given section',
    promptSnippet: 'Find incoming references to a lat.md section',
    parameters: pi.zod.object({
      query: pi.zod.string({
        description: 'Section ID (e.g. "cli#init", "file#Section")',
      }),
    }),
    async execute(_id, params, signal) {
      const output = await query(['refs', params.query], signal);
      return {
        content: [{ type: 'text', text: output || 'No references found.' }],
      };
    },
    renderResult: collapsibleResult,
  });

  // ── Message renderers ────────────────────────────────────────────

  pi.registerMessageRenderer('lat-reminder', (_message, { expanded }) => {
    if (expanded) {
      return {
        render: () => [
          'lat.md',
          '',
          "Before starting work, run `lat_search` with one or more queries describing the user's intent.",
          'ALWAYS do this, even when the task seems straightforward — search results may reveal critical design details, protocols, or constraints.',
          'Use `lat_section` to read the full content of relevant matches.',
          'Do not read files, write code, or run commands until you have searched.',
          '',
          'Remember: `lat.md/` must stay in sync with meaningful codebase state. If you change implemented behavior, architecture, or tests,',
          'update the relevant current-state sections and run `lat_check` before finishing. Plans may be drafted in `lat.md/` alongside implementation, with the intent that by commit time they describe what was implemented. Otherwise, keep proposals, hypothetical designs, and future work outside `lat.md/` unless the user explicitly requests them there. Do not use `lat.md/` as a journal/changelog or add notes for insignificant details.',
        ],
      };
    }
    return {
      render: () => [
        'lat.md — Search lat.md before starting work. Keep lat.md/ focused.',
      ],
    };
  });

  pi.registerMessageRenderer('lat-check', (_message, { expanded }) => {
    if (expanded) {
      return {
        render: () => [
          'lat check',
          '',
          'Run `lat_check` to validate lat.md/ before finishing.',
        ],
      };
    }
    return {
      render: () => ['lat check — validate lat.md/ before finishing.'],
    };
  });

  // ── Lifecycle hooks ────────────────────────────────────────────────

  // Guard to prevent agent_end from firing twice per prompt (infinite loop)
  let agentEndFired = false;

  pi.on('before_agent_start', async () => {
    agentEndFired = false;
    return {
      message: {
        customType: 'lat-reminder',
        content:
          "Before starting work, run `lat_search` with one or more queries describing the user's intent. " +
          'ALWAYS do this, even when the task seems straightforward — search results may reveal critical design details, protocols, or constraints. Use `lat_section` to read the full content of relevant matches. ' +
          'Do not read files, write code, or run commands until we have searched.\n\n' +
          'Remember: `lat.md/` must stay in sync with meaningful codebase state. If you change implemented behavior, architecture, or tests, ' +
        'update the relevant current-state sections and run `lat_check` before finishing. Plans may be drafted in `lat.md/` alongside implementation, with the intent that by commit time they describe what was implemented. Otherwise, keep proposals, hypothetical designs, and future work outside `lat.md/` unless the user explicitly requests them there. Do not use `lat.md/` as a journal/changelog or add notes for insignificant details.',
      },
    };
  });

  pi.on('agent_end', async () => {
    // Don't fire twice per prompt — prevents infinite loop
    if (agentEndFired) return;
    agentEndFired = true;

    // Run lat check
    let checkOutput: string;
    let checkFailed = false;
    try {
      checkOutput = await runCheck();
    } catch (err: unknown) {
      checkFailed = true;
      const e = err instanceof LatCliError ? err : null;
      checkOutput = e?.stdout || e?.stderr || '';
    }

    // Run git diff --numstat to check if lat.md/ is in sync
    let needsSync = false;
    let codeLines = 0;
    try {
      const numstat = await pi.exec('git', ['diff', 'HEAD', '--numstat'], {
        cwd: process.cwd(),
      });
      let latMdLines = 0;
      for (const line of numstat.stdout.split('\n')) {
        const parts = line.split('\t');
        if (parts.length < 3) continue;
        const added = parseInt(parts[0], 10) || 0;
        const removed = parseInt(parts[1], 10) || 0;
        const file = parts[2];
        const changed = added + removed;
        if (file.startsWith('lat.md/')) {
          latMdLines += changed;
        } else if (/\.(ts|tsx|js|jsx|py|rs|go|c|h)$/.test(file)) {
          codeLines += changed;
        }
      }

      if (codeLines >= 5) {
        const effectiveLatMd = latMdLines === 0 ? 0 : Math.max(latMdLines, 1);
        needsSync = effectiveLatMd < codeLines * 0.05;
      }
    } catch {
      // git not available or no HEAD — skip diff check
    }

    if (!checkFailed && !needsSync) return;

    const parts: string[] = [];
    if (checkFailed && needsSync) {
      parts.push(
        `\`lat check\` found errors AND the codebase has changes (${codeLines} lines) with no updates to \`lat.md/\`. Before finishing:`,
        '',
        '1. Update relevant current-state `lat.md/` sections if the changes affect behavior, architecture, tests, or plans; do not add journal/changelog notes.',
        '2. Run `lat_check` until it passes.',
      );
    } else if (checkFailed) {
      parts.push(
        '`lat check` failed. Run `lat_check`, fix the errors, and repeat until it passes.\n' +
          checkOutput,
      );
    } else {
      parts.push(
        `The codebase has changes (${codeLines} lines) but \`lat.md/\` was not updated. Review whether current-state \`lat.md/` +
          ` sections need updates; do not add journal/changelog notes just to satisfy this reminder. Run \`lat_search\` to find relevant sections and \`lat_check\` at the end.`,
      );
    }

    pi.sendMessage(
      { customType: 'lat-check', content: parts.join('\n') },
      { deliverAs: 'followUp', triggerTurn: true },
    );
  });
}
