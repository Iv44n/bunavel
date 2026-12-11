import type {
  ArgumentSpec,
  Command,
  CommandGroup,
  CommandHeader,
  OptionSpec,
} from '../interfaces/command.interface';
import { c, outputColumns } from '../utils/logger';
import { paragraph, section, table, wrap } from './help.layout';

/** `--help`, which every command accepts. */
export const HELP_OPTION: OptionSpec = {
  type: 'boolean',
  short: 'h',
  description: 'Show help for this command',
};

/** The options of `bunavel` itself, before a command. */
export const ROOT_OPTIONS: Record<string, OptionSpec> = {
  help: { type: 'boolean', short: 'h', description: 'Show this help' },
  version: { type: 'boolean', short: 'v', description: 'Print the CLI version' },
};

export const GROUP_TITLES: Record<CommandGroup, string> = {
  create: 'Create',
  run: 'Run',
  other: 'Other',
};

/** `<schematic>`, `[project]`, `[names...]`. */
export function argumentTerm(arg: ArgumentSpec): string {
  const name = arg.variadic ? `${arg.name}...` : arg.name;

  return arg.required ? `<${name}>` : `[${name}]`;
}

/** `bunavel generate <schematic> <name> [options]`. */
export function usageLine(command: Command): string {
  const args = (command.arguments ?? []).map(argumentTerm);
  const visible = Object.values(command.options).some((o) => !o.hidden);

  return ['bunavel', command.name, ...args, visible ? '[options]' : '', command.usageSuffix ?? '']
    .filter(Boolean)
    .join(' ');
}

/** `Usage: <line>`, wrapped under itself when the terminal is narrow. */
function usageBlock(line: string, width: number): string {
  const indent = 'Usage: '.length;
  const lines = wrap(line, Math.max(10, width - indent));

  return `${c.bold('Usage:')} ${lines.join(`\n${' '.repeat(indent)}`)}`;
}

/** `-c, --config <file>`, `    --[no-]spec`, `-d, --debug[=<host:port>]`. */
export function optionTerm(name: string, spec: OptionSpec, optionalValue = false): string {
  const short = spec.short ? `-${spec.short}, ` : '    ';
  const long = spec.negatable ? `--[no-]${name}` : `--${name}`;
  const value = `<${spec.valueName ?? 'value'}>`;

  if (spec.type === 'boolean') return short + long;

  return short + long + (optionalValue ? `[=${value}]` : ` ${value}`);
}

/** The description with `(choices: ...; default: ...; repeatable)` appended. */
export function optionDescription(spec: OptionSpec): string {
  const extras: string[] = [];

  if (spec.choices?.length) extras.push(`choices: ${spec.choices.join(', ')}`);

  if (spec.default !== undefined) extras.push(`default: ${String(spec.default)}`);

  if (spec.multiple) extras.push('repeatable');

  return extras.length ? `${spec.description} (${extras.join('; ')})` : spec.description;
}

/** The option rows of a command's help, `--help` last. */
export function optionRows(command: Command): [string, string][] {
  const bare = command.bareValues ?? {};
  const entries = Object.entries(command.options).filter(([, spec]) => !spec.hidden);

  return [...entries, ['help', HELP_OPTION] as const].map(([name, spec]) => [
    optionTerm(name, spec, name in bare),
    optionDescription(spec),
  ]);
}

/** `bunavel <command> --help`. */
export function formatCommandHelp(command: Command, width = outputColumns()): string {
  const blocks: string[] = [];

  if (command.helpText?.before) blocks.push(paragraph(command.helpText.before, width));

  blocks.push(usageBlock(usageLine(command), width));
  blocks.push(paragraph(command.description ?? command.summary, width));
  const args = (command.arguments ?? []).map(
    (a) => [argumentTerm(a), a.description] as [string, string],
  );

  blocks.push(section('Arguments', table(args, width)));
  blocks.push(section('Options', table(optionRows(command), width)));

  if (command.aliases.length) blocks.push(`${c.bold('Aliases:')} ${command.aliases.join(', ')}`);

  for (const extra of command.sections?.() ?? [])
    blocks.push(section(extra.title, table(extra.rows, width)));

  const examples = (command.examples ?? []).map(
    (e) =>
      `${paragraph(e.description, width, 2)}\n${c.cyan(paragraph(`$ ${e.command}`, width, 4))}`,
  );

  blocks.push(section('Examples', examples.join('\n')));

  if (command.helpText?.after) blocks.push(paragraph(command.helpText.after, width));

  return blocks.filter(Boolean).join('\n\n');
}

/** `bunavel --help`: the commands by group, then the global options. */
export function formatRootHelp(
  headers: CommandHeader[],
  version: string,
  width = outputColumns(),
): string {
  const visible = headers.filter((h) => !h.hidden);
  const names = (h: CommandHeader) => [h.name, ...h.aliases].join(', ');
  // One column width for every group, so the tables line up.
  const longest = Math.max(...visible.map((h) => names(h).length));
  const groups = (Object.keys(GROUP_TITLES) as CommandGroup[]).map((group) => {
    const rows = visible
      .filter((h) => h.group === group)
      .map((h) => [names(h).padEnd(longest), h.summary] as [string, string]);

    return section(GROUP_TITLES[group], table(rows, width));
  });
  const options = Object.entries(ROOT_OPTIONS).map(
    ([name, spec]) => [optionTerm(name, spec), spec.description] as [string, string],
  );

  return [
    `${c.bold('bunavel')} ${version}: modular TypeScript apps on Bun`,
    usageBlock('bunavel <command> [options]', width),
    ...groups,
    section('Options', table(options, width)),
    paragraph(
      'Run "bunavel help <command>" (or "bunavel <command> --help") for its arguments and ' +
        'options. Shell completion: "bunavel completion --help".',
      width,
    ),
  ]
    .filter(Boolean)
    .join('\n\n');
}
