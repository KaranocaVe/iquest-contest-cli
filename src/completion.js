const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'"
const description = value => value.replace(/\s+/g, ' ').replace(/[\\:\[\]]/g, '\\$&')

function optionSpecs(option) {
  const flags = [option.short, option.long].filter(Boolean)
  const exclude = flags.length > 1 ? '(' + flags.join(' ') + ')' : ''
  const label = option.flags.match(/[<\[]([^>\]]+)[>\]]/)?.[1]
  let action = ''
  if (option.argChoices) action = '(' + option.argChoices.join(' ') + ')'
  else if (option.long === '--edge-executable') action = '_files'
  else if (option.long === '--gpu') action = '(' + option.defaultValue + ')'

  return flags.map(flag => {
    const value = label && flag.startsWith('--') ? '=' : ''
    const argument = label ? (option.optional ? '::' : ':') + label + ':' + action : ''
    return exclude + flag + value + '[' + description(option.description) + ']' + argument
  })
}

function argumentSpec(argument, index) {
  const name = argument.name()
  const position = argument.variadic ? '*' : index + 1
  const action = name === 'file' || name === 'json-file' ? '_files' : '_nothing'
  return position + (argument.required || argument.variadic ? ':' : '::') + name + ':' + action
}

export function zshCompletion(program) {
  const functions = []

  function generate(command, name, inherited = []) {
    const help = command.createHelp()
    const localOptions = help.visibleOptions(command)
    const options = [...new Set([...localOptions, ...inherited].flatMap(optionSpecs))]
    const children = help.visibleCommands(command)
    const actual = children.filter(child => command.commands.includes(child))
    const lines = [name + '() {']
    const args = options.map(shellQuote).join(' ')
    if (children.length === 0) {
      const positionals = command.registeredArguments.map(argumentSpec).map(shellQuote)
      lines.push('  _arguments -s -S ' + [args, ...positionals].filter(Boolean).join(' '))
    } else {
      const entries = children.flatMap(child =>
        [child.name(), ...child.aliases()].map(alias => shellQuote(alias + ':' + description(child.description()))))
      lines.push(
        '  local curcontext="$curcontext" state state_descr line',
        '  local -A opt_args',
        '  local -a commands=(' + entries.join(' ') + ')',
        '  _arguments -C -s -S ' + args + " '*::subcommand:->subcommand' && return 0",
        '  [[ $state == subcommand ]] || return 1',
        '  if (( CURRENT == 1 )); then',
        "    _describe 'subcommand' commands",
        '    return',
        '  fi',
        '  case $words[1] in',
      )
      const globals = [...command.options.filter(option => !option.hidden), ...inherited]
      for (const child of actual) {
        const childName = name + '_' + child.name().replaceAll('-', '_')
        generate(child, childName, globals)
        lines.push('    ' + [child.name(), ...child.aliases()].join('|') + ') ' + childName + ' ;;')
      }
      if (children.length > actual.length) {
        const topics = actual.flatMap(child => [child.name(), ...child.aliases()]).join(' ')
        lines.push("    help) _arguments '1:subcommand:(" + topics + ")' ;;")
      }
      lines.push('    *) return 1 ;;', '  esac')
    }
    functions.push(lines.concat('}').join('\n'))
  }

  generate(program, '_iquest')
  const registration = [
    'if [[ ${funcstack[1]} == _iquest ]]; then',
    '  _iquest "$@"',
    'elif (( $+functions[compdef] )); then',
    '  compdef _iquest iquest',
    'fi',
    '',
  ].join('\n')
  return ['#compdef iquest', ...functions, registration].join('\n\n')
}
