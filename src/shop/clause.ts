// What a shop may write into its own part of the policy. The models read it, so
// a clause is one line that a person can see all of. The screen and the server
// both ask here.
export const most = { days: 365, clauses: 10, characters: 300 } as const;

/**
 * A clause as it is saved: one line. The policy is read back line by line, so
 * one with a line of its own could pass for another clause.
 */
export const oneLine = (text: string): string =>
  text.replace(/\s+/g, " ").trim();

/**
 * What a model reads and a person does not see: control characters, half an
 * emoji, notes between the lines, and all that is made to stay invisible, such as
 * the marks that turn text round. Letters and emoji need the joiners and the two
 * emoji marks.
 */
const hidden =
  /[\p{Cc}\p{Cs}\ufff9-\ufffb]|(?!\u200c|\u200d|\ufe0e|\ufe0f)\p{Default_Ignorable_Code_Point}/u;
/** A character that shows. Braille has a letter without a dot, which does not. */
const shows = /[^\s\p{C}\p{Default_Ignorable_Code_Point}\u2800]/u;
/** A number and a dot in any script, whatever stands around them but a currency. */
const numbered = /^[^\p{L}\p{N}\p{Sc}]*\p{N}+[^\p{L}\p{N}]*\./u;

/** Why a clause, made one line, cannot be saved. Null when it can. */
export function clauseProblem(clause: string): string | null {
  if (!shows.test(clause)) return "Write the clause, or remove it.";
  if (hidden.test(clause))
    return "This clause has a character that can't be shown. Type it again.";
  if (numbered.test(clause.normalize("NFKC")))
    return "Start with words. Shepley numbers the clauses.";
  // The field takes more, so that nothing pasted is cut off without a word.
  if (clause.length > most.characters)
    return `Use up to ${most.characters} characters.`;
  return null;
}
