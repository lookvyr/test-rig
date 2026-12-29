const CLOSE_COMMAND = /\bgh\s+(?:pr\s+(?:merge|close)|stack\s+merge)\b/u;

/** A GitHub CLI command that can merge or close a pull request. */
export const isChangeRequestCloseCommand = (command: string) => CLOSE_COMMAND.test(command);

// A quoted or bare shell word. An unclosed quote, as `cd x && /bin/zsh -lc "gh pr merge 19"`
// leaves after the match, runs to the end. A closed one right after `=` stays in that word and is
// unquoted before matching, so `--subject="20"` names no PR, while the
// wrapper's closing quote in `-lc "gh pr merge 19" > "log"` still ends the word `19`.
const SHELL_WORD =
  /"((?:\\[\s\S]|[^"\\])*)"?|'([^']*)'?|((?:\\[\s\S]|[^\s"'\\])+(?:(?<==)(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'))?)/gu;
// Only a whole argument can identify a pull request. --subject=2026 and --body=<URL> are text.
const NAMED_CHANGE_REQUEST = /^#?(\d+)$|^(?!-)\S*\/pulls?\/(\d+)\/?$/u;
// Codex runs a command as `<shell> -lc <script>`, quoting the script in pieces such as
// `"gh pr merge --body \"it's done"'!"'`, so the words are read from the script the shell gets.
const SHELL_WRAPPER = /^\S+ -l?c ((?:"(?:\\[\s\S]|[^"\\])*"|'[^']*')+)$/u;

/**
 * The change request numbers a merge or close command names, or "any" when one names none, as a
 * bare `gh pr merge` on the checked-out branch or `gh stack merge` does.
 */
export function changeRequestsClosedBy(input: string): ReadonlySet<number> | "any" {
  const [, script] = SHELL_WRAPPER.exec(input) ?? [];
  const command =
    script === undefined
      ? input
      : Array.from(
          script.matchAll(SHELL_WORD),
          ([, double, single]) => double?.replace(/\\([\\"$`])/gu, "$1") ?? single,
        ).join("");
  const named = new Set<number>();
  for (const match of command.matchAll(new RegExp(CLOSE_COMMAND.source, "gu"))) {
    const args = command.slice(match.index).split(/[;&|\n]/u, 1)[0] ?? "";
    // GitHub accepts one pull request argument per merge or close command.
    let target: string | undefined;
    let end = -1;
    let optionValue = false;
    for (const { 0: fragment, 1: double, 2: single, 3: bare, index } of args.matchAll(SHELL_WORD)) {
      // The tail of a word such as `"Fix for "19` is not a whole word.
      const continues = index === end;
      end = index + fragment.length;
      if (continues) continue;
      // A comment ends the command.
      if (bare !== undefined && /^#(?!\d+$)/u.test(bare)) break;
      const word = double ?? single ?? bare?.replace(/\\([\s\S])|["']/gu, "$1") ?? "";
      if (optionValue) {
        optionValue = false;
        continue;
      }
      if (
        /^(?:--(?:subject|body|body-file|author-email|match-head-commit|repo|comment)|-[tFbRc])$/u.test(
          word,
        )
      ) {
        optionValue = true;
        continue;
      }
      const [, number, url] = NAMED_CHANGE_REQUEST.exec(word) ?? [];
      target = number ?? url;
      if (target !== undefined) break;
    }
    if (target === undefined) return "any";
    named.add(Number(target));
  }
  return named.size === 0 ? "any" : named;
}
